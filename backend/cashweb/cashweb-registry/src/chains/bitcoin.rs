//! Bitcoin-family (UTXO) chain adapter: one per configured `[[registry.bitcoin_proxy.chains]]`
//! row.

use std::{fmt, time::Duration};

use bitcoinsuite_chronik_client::proto;
use cashweb_config::{BitcoinProxyChainConf, ProtocolChainDescriptor, ProtocolProxyCapability};
use prost::Message;
use serde::Deserialize;
use serde_json::json;
use url::Url;

use super::{
    get_startup_bytes, post_startup_json,
    upstreams::{resolve_urls, UpstreamSet},
    ChainsStartError, IdentityError,
};
use crate::http::json_rpc::JsonRpcVersion;

/// One Bitcoin-family network the relay is configured for: node JSON-RPC and Chronik upstreams,
/// each verified at the chain's checkpoint before it carries traffic, and Electrum upstreams,
/// which are verified on every connection instead (`http/electrum_proxy.rs`).
pub struct BitcoinChainAdapter {
    descriptor: &'static ProtocolChainDescriptor,
    rpc: UpstreamSet,
    chronik: UpstreamSet,
    electrum_urls: Vec<Url>,
    checkpoint_height: u64,
    /// Lowercase conventional (big-endian) block hash.
    checkpoint_hash: String,
    client: reqwest::Client,
    timeout: Duration,
}

impl BitcoinChainAdapter {
    /// Build the adapter for `row`, resolving its secret upstream URLs from `env`. A capability
    /// that is configured but whose variables are all unset is a startup error.
    pub(crate) fn from_row(
        row: &BitcoinProxyChainConf,
        timeout: Duration,
        env: &impl Fn(&str) -> Option<String>,
    ) -> Result<Self, ChainsStartError> {
        let resolve = |primary: &Option<String>, extras: &[String], schemes: &[&str]| {
            let names = primary
                .iter()
                .chain(extras.iter())
                .map(String::as_str)
                .collect::<Vec<_>>();
            let Some(first) = names.first() else {
                return Ok(Vec::new());
            };
            let urls = resolve_urls(names.iter().copied(), schemes, env)
                .map_err(ChainsStartError::InvalidUpstream)?;
            if urls.is_empty() {
                return Err(ChainsStartError::MissingUpstream(first.to_string()));
            }
            Ok(urls)
        };
        let http = ["http", "https"];
        let descriptor = cashweb_config::protocol_chain(&row.id).ok_or_else(|| {
            ChainsStartError::InvalidConfig(format!("{} is not a registry chain", row.id))
        })?;
        Ok(Self {
            descriptor,
            rpc: UpstreamSet::new(resolve(
                &row.rpc_upstream_env,
                &row.rpc_upstream_envs,
                &http,
            )?),
            chronik: UpstreamSet::new(resolve(
                &row.chronik_upstream_env,
                &row.chronik_upstream_envs,
                &http,
            )?),
            electrum_urls: resolve(
                &row.electrum_upstream_env,
                &row.electrum_upstream_envs,
                &["tcp", "ssl", "ws", "wss"],
            )?,
            checkpoint_height: row.checkpoint_height,
            checkpoint_hash: row.checkpoint_hash.to_ascii_lowercase(),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| ChainsStartError::InvalidConfig("HTTP client".to_string()))?,
            timeout,
        })
    }

    /// An adapter for local test endpoints whose identity the test is not about: its node and
    /// Chronik upstreams count as verified. The checkpoint is a placeholder.
    #[cfg(test)]
    pub(crate) fn assume_verified(id: &str, rpc: Vec<Url>, chronik: Vec<Url>) -> Self {
        let adapter = Self {
            descriptor: cashweb_config::protocol_chain(id).expect("registry chain"),
            rpc: UpstreamSet::new(rpc),
            chronik: UpstreamSet::new(chronik),
            electrum_urls: Vec::new(),
            checkpoint_height: 1,
            checkpoint_hash: "00".repeat(32),
            client: reqwest::Client::new(),
            timeout: Duration::from_secs(10),
        };
        adapter.rpc.assume_verified();
        adapter.chronik.assume_verified();
        adapter
    }

    /// Canonical chain identifier, e.g. `xec-testnet`.
    pub fn id(&self) -> &'static str {
        self.descriptor.id.as_str()
    }

    /// The chain's row in `docs/protocol/chains/v1.json`.
    pub fn descriptor(&self) -> &'static ProtocolChainDescriptor {
        self.descriptor
    }

    /// Node JSON-RPC upstreams and their identity verdicts.
    pub fn rpc_upstreams(&self) -> &UpstreamSet {
        &self.rpc
    }

    /// Chronik upstreams and their identity verdicts.
    pub fn chronik_upstreams(&self) -> &UpstreamSet {
        &self.chronik
    }

    /// Electrum upstreams. Each connection proves the chain's identity before carrying a frame.
    pub fn electrum_urls(&self) -> &[Url] {
        &self.electrum_urls
    }

    /// The block `(height, lowercase hash)` every upstream must have.
    pub fn checkpoint(&self) -> (u64, &str) {
        (self.checkpoint_height, self.checkpoint_hash.as_str())
    }

    /// Proxy capabilities backed by a configured upstream.
    pub fn configured_capabilities(&self) -> Vec<ProtocolProxyCapability> {
        [
            self.rpc
                .is_configured()
                .then_some(ProtocolProxyCapability::JsonRpc),
            self.chronik
                .is_configured()
                .then_some(ProtocolProxyCapability::Chronik),
            (!self.electrum_urls.is_empty()).then_some(ProtocolProxyCapability::Electrum),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    /// Probe every node and Chronik upstream not yet verified; mark those that pass. Returns
    /// whether all are now verified.
    pub(crate) async fn verify_pending(&self) -> bool {
        let rpc = self.rpc.pending().map(|upstream| async move {
            self.record(self.probe_rpc(upstream.url()).await, || {
                upstream.mark_verified()
            });
        });
        let chronik = self.chronik.pending().map(|upstream| async move {
            self.record(self.probe_chronik(upstream.url()).await, || {
                upstream.mark_verified()
            });
        });
        tokio::join!(
            futures::future::join_all(rpc),
            futures::future::join_all(chronik)
        );
        self.rpc.all_verified() && self.chronik.all_verified()
    }

    fn record(&self, outcome: Result<(), IdentityError>, verified: impl FnOnce()) {
        match outcome {
            Ok(()) => verified(),
            Err(error) => tracing::error!(
                chain = %self.id(),
                error = %error,
                "A Bitcoin-family upstream is NOT used: it did not pass the checkpoint check. It \
                 is checked again until it passes; the chain's verified upstreams carry on"
            ),
        }
    }

    /// Check that the node at `url` has the checkpoint block.
    pub(crate) async fn probe_rpc(&self, url: &Url) -> Result<(), IdentityError> {
        let unavailable = || IdentityError::Unavailable(self.id().to_string());
        let body = json!({
            "jsonrpc": "1.0",
            "id": "startup",
            "method": "getblockhash",
            "params": [self.checkpoint_height]
        });
        let bytes = post_startup_json(&self.client, url, &body, self.timeout)
            .await
            .ok_or_else(unavailable)?;
        let actual = crate::http::json_rpc::startup_result(
            &bytes,
            JsonRpcVersion::Legacy,
            &json!("startup"),
        )
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(unavailable)?;
        if !actual.eq_ignore_ascii_case(&self.checkpoint_hash) {
            return Err(IdentityError::CheckpointMismatch(self.id().to_string()));
        }
        Ok(())
    }

    /// Check that the Chronik indexer at `base` has the checkpoint block.
    pub(crate) async fn probe_chronik(&self, base: &Url) -> Result<(), IdentityError> {
        let unavailable = || IdentityError::Unavailable(self.id().to_string());
        let url = crate::http::bitcoin_proxy::chronik_endpoint_url(
            base,
            &format!("block/{}", self.checkpoint_height),
            None,
        )
        .map_err(|_| unavailable())?;
        let bytes = get_startup_bytes(&self.client, url, self.timeout)
            .await
            .ok_or_else(unavailable)?;
        let mut hash = proto::Block::decode(bytes.as_ref())
            .ok()
            .and_then(|block| block.block_info)
            .ok_or_else(unavailable)?
            .hash;
        hash.reverse();
        if hex::encode(hash) != self.checkpoint_hash {
            return Err(IdentityError::CheckpointMismatch(self.id().to_string()));
        }
        Ok(())
    }

    /// Broadcast a raw transaction via the first verified Chronik upstream's `POST /broadcast-tx`.
    ///
    /// Treats `txn-already-known`, `txn-already-in-mempool`, and `transaction already in block chain`
    /// idempotently as [`ChronikBroadcastOutcome::AlreadyKnown`], and flags `txn-mempool-conflict`
    /// as a definitive conflict refusal.
    pub async fn chronik_broadcast_tx(&self, raw_tx: &[u8]) -> ChronikBroadcastOutcome {
        let urls = self.chronik.verified_urls();
        if urls.is_empty() {
            return ChronikBroadcastOutcome::Unavailable(format!(
                "chain {}: no verified Chronik upstream",
                self.id()
            ));
        }
        let payload = proto::BroadcastTxRequest {
            raw_tx: raw_tx.to_vec(),
            skip_token_checks: false,
        }
        .encode_to_vec();
        let mut last_err = String::from("no verified Chronik upstream answered");
        for base in &urls {
            let Ok(url) =
                crate::http::bitcoin_proxy::chronik_endpoint_url(base, "broadcast-tx", None)
            else {
                last_err = "invalid Chronik broadcast-tx URL".to_owned();
                continue;
            };
            let response = match self
                .client
                .post(url)
                .timeout(self.timeout)
                .header(reqwest::header::CONTENT_TYPE, "application/x-protobuf")
                .body(payload.clone())
                .send()
                .await
            {
                Ok(resp) => resp,
                Err(_) => {
                    last_err = "Chronik broadcast-tx request failed".to_owned();
                    continue;
                }
            };
            let status = response.status();
            let is_protobuf = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|ct| {
                    ct.split(';')
                        .next()
                        .is_some_and(|mt| mt.trim().eq_ignore_ascii_case("application/x-protobuf"))
                });
            let Ok(bytes) = response.bytes().await else {
                last_err = "Chronik broadcast-tx body read failed".to_owned();
                continue;
            };
            if status.is_success() {
                match proto::BroadcastTxResponse::decode(bytes.as_ref()) {
                    Ok(decoded) if decoded.txid.len() == 32 => {
                        let mut txid = [0u8; 32];
                        txid.copy_from_slice(&decoded.txid);
                        return ChronikBroadcastOutcome::Accepted { txid };
                    }
                    _ => {
                        last_err = "Chronik returned malformed BroadcastTxResponse".to_owned();
                        continue;
                    }
                }
            }
            if status == reqwest::StatusCode::BAD_REQUEST && is_protobuf {
                if let Ok(err) = proto::Error::decode(bytes.as_ref()) {
                    let reason = normalize_chronik_broadcast_reason(&err.msg);
                    if is_chronik_already_known(&reason) {
                        return ChronikBroadcastOutcome::AlreadyKnown;
                    }
                    if !reason.is_empty() && !reason.eq_ignore_ascii_case("upstream Chronik error")
                    {
                        let is_conflict = is_chronik_mempool_conflict(&reason);
                        return ChronikBroadcastOutcome::Refused {
                            reason,
                            is_conflict,
                        };
                    }
                }
            }
            last_err = format!("Chronik broadcast-tx HTTP {}", status.as_u16());
        }
        ChronikBroadcastOutcome::Unavailable(last_err)
    }

    /// Query a transaction's mempool/confirmed state via verified Chronik `GET /tx/:id`.
    ///
    /// `txid` is in wire (digest) order; legacy Chronik's `/tx/:id` URL uses byte-reversed
    /// Bitcoin display hex, while the returned `proto::Tx.txid` is wire order.
    pub async fn chronik_tx_status(&self, txid: &[u8; 32]) -> Result<ChronikTxStatus, String> {
        let urls = self.chronik.verified_urls();
        if urls.is_empty() {
            return Err(format!("chain {}: no verified Chronik upstream", self.id()));
        }
        let mut reversed = *txid;
        reversed.reverse();
        let path = format!("tx/{}", hex::encode(reversed));
        let mut last_err = String::from("no verified Chronik upstream answered");
        for base in &urls {
            let Ok(url) = crate::http::bitcoin_proxy::chronik_endpoint_url(base, &path, None)
            else {
                last_err = "invalid Chronik tx URL".to_owned();
                continue;
            };
            let response = match self.client.get(url).timeout(self.timeout).send().await {
                Ok(resp) => resp,
                Err(_) => {
                    last_err = "Chronik tx request failed".to_owned();
                    continue;
                }
            };
            let status = response.status();
            let is_protobuf = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|ct| {
                    ct.split(';')
                        .next()
                        .is_some_and(|mt| mt.trim().eq_ignore_ascii_case("application/x-protobuf"))
                });
            if status == reqwest::StatusCode::NOT_FOUND && is_protobuf {
                return Ok(ChronikTxStatus::Unknown);
            }
            if !status.is_success() {
                last_err = format!("Chronik /tx HTTP {}", status.as_u16());
                continue;
            }
            let Ok(bytes) = response.bytes().await else {
                last_err = "Chronik /tx body read failed".to_owned();
                continue;
            };
            let Ok(tx) = proto::Tx::decode(bytes.as_ref()) else {
                last_err = "Chronik returned malformed Tx protobuf".to_owned();
                continue;
            };
            if tx.txid.as_slice() != txid {
                last_err = "Chronik returned a different transaction".to_owned();
                continue;
            }
            if let Some(block) = tx.block {
                let block_hash: [u8; 32] = block
                    .hash
                    .try_into()
                    .map_err(|_| "Chronik block hash was not 32 bytes".to_owned())?;
                return Ok(ChronikTxStatus::Confirmed {
                    block_height: block.height,
                    block_hash,
                });
            }
            return Ok(ChronikTxStatus::Mempool);
        }
        Err(last_err)
    }

    /// Query confirmed unspent outputs locked to `branch_root` via Lotus v2 Chronik
    /// `POST /v2/branches/utxos`.
    pub async fn chronik_v2_branch_utxos(
        &self,
        branch_root: &[u8; 32],
        page_size: u32,
    ) -> Result<Vec<ChronikV2BranchOutput>, String> {
        let urls = self.chronik.verified_urls();
        if urls.is_empty() {
            return Err(format!("chain {}: no verified Chronik upstream", self.id()));
        }
        let body = json!({
            "any_branch": [hex::encode(branch_root)],
            "page_size": page_size.clamp(1, 100),
        });
        let mut last_err = String::from("no verified Chronik upstream answered");
        for base in &urls {
            let Ok(url) =
                crate::http::bitcoin_proxy::chronik_endpoint_url(base, "v2/branches/utxos", None)
            else {
                last_err = "invalid Chronik v2/branches/utxos URL".to_owned();
                continue;
            };
            let response = match self
                .client
                .post(url)
                .timeout(self.timeout)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(body.to_string())
                .send()
                .await
            {
                Ok(resp) => resp,
                Err(_) => {
                    last_err = "Chronik v2/branches/utxos request failed".to_owned();
                    continue;
                }
            };
            if !response.status().is_success() {
                last_err = format!(
                    "Chronik v2/branches/utxos HTTP {}",
                    response.status().as_u16()
                );
                continue;
            }
            let Ok(bytes) = response.bytes().await else {
                last_err = "Chronik v2/branches/utxos body read failed".to_owned();
                continue;
            };
            let Ok(parsed) = serde_json::from_slice::<ChronikV2OutputsResponse>(&bytes) else {
                last_err = "Chronik v2/branches/utxos returned malformed JSON".to_owned();
                continue;
            };
            let mut outputs = Vec::with_capacity(parsed.outputs.len());
            for entry in parsed.outputs {
                let rec = entry.record;
                if rec.spend.is_some() {
                    continue;
                }
                let Ok(txid_vec) = hex::decode(&rec.txid) else {
                    continue;
                };
                let Ok(txid) = <[u8; 32]>::try_from(txid_vec) else {
                    continue;
                };
                let Ok(value) = rec.value.parse::<u64>() else {
                    continue;
                };
                let Ok(height) = rec.creation.height.parse::<u64>() else {
                    continue;
                };
                let mut branches = Vec::with_capacity(rec.branches.len());
                for b in &rec.branches {
                    if let Ok(decoded) = hex::decode(b) {
                        if let Ok(arr) = <[u8; 32]>::try_from(decoded) {
                            branches.push(arr);
                        }
                    }
                }
                outputs.push(ChronikV2BranchOutput {
                    txid,
                    out_idx: rec.out_idx,
                    flags: rec.flags,
                    value,
                    branches,
                    paths: rec.paths,
                    height,
                });
            }
            return Ok(outputs);
        }
        Err(last_err)
    }
}

/// Outcome of broadcasting a transaction through Chronik `POST /broadcast-tx`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChronikBroadcastOutcome {
    /// Accepted by the node; `txid` is the 32-byte transaction id returned by Chronik.
    Accepted {
        /// Returned 32-byte txid.
        txid: [u8; 32],
    },
    /// Already in mempool or confirmed on chain (idempotent success).
    AlreadyKnown,
    /// Definitively refused by the node.
    Refused {
        /// Normalized node rejection reason.
        reason: String,
        /// True when the refusal indicates a mempool conflict or missing/spent input.
        is_conflict: bool,
    },
    /// Upstream unavailable or timed out (retryable).
    Unavailable(String),
}

/// Transaction state reported by Chronik `GET /tx/:id`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChronikTxStatus {
    /// Mined in a block.
    Confirmed {
        /// Confirmed block height.
        block_height: i32,
        /// Confirmed block hash.
        block_hash: [u8; 32],
    },
    /// Present in the node's mempool.
    Mempool,
    /// Not known to the node (404).
    Unknown,
}

/// One confirmed unspent output returned by Lotus v2 Chronik `POST /v2/branches/utxos`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChronikV2BranchOutput {
    /// Wire-order BLAKE3 txid.
    pub txid: [u8; 32],
    /// Output index (`vout`).
    pub out_idx: u32,
    /// Output flags byte.
    pub flags: u8,
    /// Output value in atoms.
    pub value: u64,
    /// Branch roots on this output.
    pub branches: Vec<[u8; 32]>,
    /// Authorization paths on this output.
    pub paths: Vec<Vec<u8>>,
    /// Creation block height.
    pub height: u64,
}

#[derive(Deserialize)]
struct ChronikV2OutputsResponse {
    outputs: Vec<ChronikV2OutputEntry>,
}

#[derive(Deserialize)]
struct ChronikV2OutputEntry {
    record: ChronikV2Record,
}

#[derive(Deserialize)]
struct ChronikV2Record {
    txid: String,
    out_idx: u32,
    flags: u8,
    value: String,
    branches: Vec<String>,
    paths: Vec<Vec<u8>>,
    creation: ChronikV2Creation,
    spend: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct ChronikV2Creation {
    height: String,
}

fn normalize_chronik_broadcast_reason(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_code = trimmed
        .strip_prefix("400:")
        .map(str::trim)
        .unwrap_or(trimmed);
    let lower = without_code.to_ascii_lowercase();
    if lower.starts_with("broadcast failed:") {
        without_code["broadcast failed:".len()..].trim().to_owned()
    } else {
        without_code.to_owned()
    }
}

fn is_chronik_already_known(reason: &str) -> bool {
    let lower = reason.to_ascii_lowercase();
    lower.starts_with("txn-already-known")
        || lower.starts_with("txn-already-in-mempool")
        || lower.starts_with("transaction already in block chain")
        || lower.starts_with("transaction already in the block chain")
        || lower.starts_with("transaction already in blockchain")
        || lower.starts_with("transaction already in the blockchain")
}

fn is_chronik_mempool_conflict(reason: &str) -> bool {
    let lower = reason.to_ascii_lowercase();
    lower.contains("txn-mempool-conflict")
        || lower.contains("bad-txns-inputs-missingorspent")
        || lower.contains("missing-inputs")
}

impl fmt::Debug for BitcoinChainAdapter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BitcoinChainAdapter")
            .field("id", &self.id())
            .field("rpc", &self.rpc)
            .field("chronik", &self.chronik)
            .field("electrum_urls_count", &self.electrum_urls.len())
            .field("checkpoint_height", &self.checkpoint_height)
            .finish()
    }
}
