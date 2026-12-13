//! Bitcoin-family (UTXO) chain adapter: one per configured `[[registry.bitcoin_proxy.chains]]`
//! row.

use std::{fmt, time::Duration};

use bitcoinsuite_chronik_client::proto;
use cashweb_config::{BitcoinProxyChainConf, ProtocolChainDescriptor, ProtocolProxyCapability};
use prost::Message;
use serde_json::json;
use url::Url;

use super::{
    get_startup_bytes, post_startup_json, startup_response,
    upstreams::{resolve_urls, ChronikHashOrder, UpstreamSet},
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
    /// Blocks the registry pins for Chronik besides the checkpoint (the Lotus testnet's genesis
    /// block), as `(height, lowercase conventional hash)`. A Chronik upstream must have them too.
    chronik_pinned_blocks: Vec<(u64, String)>,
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
        // A registry-pinned block is taken from the registry; only an operator-owned block comes
        // from the row (`BitcoinProxyChainConf::checkpoint`).
        let (checkpoint_height, checkpoint_hash) = row
            .checkpoint()
            .map_err(|error| ChainsStartError::InvalidConfig(error.to_string()))?;
        let chronik_pinned_blocks = descriptor
            .pinned_blocks(ProtocolProxyCapability::Chronik)
            .map(|(height, hash)| (height, hash.to_ascii_lowercase()))
            .filter(|block| *block != (checkpoint_height, checkpoint_hash.clone()))
            .collect();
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
            checkpoint_height,
            checkpoint_hash,
            chronik_pinned_blocks,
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
            chronik_pinned_blocks: Vec::new(),
            client: reqwest::Client::new(),
            timeout: Duration::from_secs(10),
        };
        adapter.rpc.assume_verified();
        for upstream in adapter.chronik.pending() {
            upstream.mark_chronik_verified(ChronikHashOrder::Reversed);
        }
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
            self.record(self.probe_rpc(upstream.url()).await, |()| {
                upstream.mark_verified()
            });
        });
        let chronik = self.chronik.pending().map(|upstream| async move {
            self.record(self.probe_chronik(upstream.url()).await, |order| {
                upstream.mark_chronik_verified(order)
            });
        });
        tokio::join!(
            futures::future::join_all(rpc),
            futures::future::join_all(chronik)
        );
        self.rpc.all_verified() && self.chronik.all_verified()
    }

    fn record<T>(&self, outcome: Result<T, IdentityError>, verified: impl FnOnce(T)) {
        match outcome {
            Ok(value) => verified(value),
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

    /// Verify every admitted block by height before determining the Lotus URL selector order.
    async fn probe_chronik(&self, base: &Url) -> Result<ChronikHashOrder, IdentityError> {
        let lotus = crate::lotus::is_lotus_network(self.id());
        let mut selector_checkpoint = None;
        let pins = std::iter::once((self.checkpoint_height, self.checkpoint_hash.as_str())).chain(
            self.chronik_pinned_blocks
                .iter()
                .map(|(height, hash)| (*height, hash.as_str())),
        );
        for (height, hash) in pins {
            let (actual_height, digest) = self.probe_chronik_block(base, height, hash).await?;
            if lotus {
                if u64::try_from(actual_height) != Ok(height) {
                    return Err(IdentityError::CheckpointMismatch(self.id().to_string()));
                }
                if selector_checkpoint.is_none() && digest.iter().ne(digest.iter().rev()) {
                    selector_checkpoint = Some((height, digest));
                }
            }
        }
        if !lotus {
            return Ok(ChronikHashOrder::Reversed);
        }
        let (height, digest) = selector_checkpoint
            .ok_or_else(|| IdentityError::ChronikSelectorUnproven(self.id().to_string()))?;
        self.probe_chronik_hash_order(base, height, digest).await
    }

    async fn probe_chronik_block(
        &self,
        base: &Url,
        height: u64,
        expected: &str,
    ) -> Result<(i32, [u8; 32]), IdentityError> {
        let unavailable = || IdentityError::Unavailable(self.id().to_string());
        let url = crate::http::bitcoin_proxy::chronik_endpoint_url(
            base,
            &format!("block/{height}"),
            None,
        )
        .map_err(|_| unavailable())?;
        let bytes = get_startup_bytes(&self.client, url, self.timeout)
            .await
            .ok_or_else(unavailable)?;
        let block = proto::Block::decode(bytes.as_ref())
            .ok()
            .and_then(|block| block.block_info)
            .ok_or_else(unavailable)?;
        let digest = block.hash.try_into().map_err(|_| unavailable())?;
        if ChronikHashOrder::Reversed.selector(digest) != expected {
            return Err(IdentityError::CheckpointMismatch(self.id().to_string()));
        }
        Ok((block.height, digest))
    }

    async fn probe_chronik_hash_order(
        &self,
        base: &Url,
        height: u64,
        digest: [u8; 32],
    ) -> Result<ChronikHashOrder, IdentityError> {
        let native = ChronikHashOrder::Digest.selector(digest);
        let reversed = ChronikHashOrder::Reversed.selector(digest);
        // The native Chronik core uses the same hash parser for /block and /tx.
        let (native, reversed) = tokio::join!(
            self.probe_chronik_selector(base, height, &digest, &native),
            self.probe_chronik_selector(base, height, &digest, &reversed),
        );
        match (native?, reversed?) {
            (true, false) => Ok(ChronikHashOrder::Digest),
            (false, true) => Ok(ChronikHashOrder::Reversed),
            _ => Err(IdentityError::ChronikSelectorUnproven(
                self.id().to_string(),
            )),
        }
    }

    /// A successful exact block or a Chronik miss for this selector are the only useful answers.
    async fn probe_chronik_selector(
        &self,
        base: &Url,
        height: u64,
        digest: &[u8; 32],
        selector: &str,
    ) -> Result<bool, IdentityError> {
        let unavailable = || IdentityError::Unavailable(self.id().to_string());
        let url = crate::http::bitcoin_proxy::chronik_endpoint_url(
            base,
            &format!("block/{selector}"),
            None,
        )
        .map_err(|_| unavailable())?;
        let (status, bytes) = startup_response(self.client.get(url), self.timeout, |response| {
            (response.status().is_success() || response.status() == reqwest::StatusCode::NOT_FOUND)
                && is_chronik_protobuf(response)
        })
        .await
        .ok_or_else(unavailable)?;
        if status == reqwest::StatusCode::NOT_FOUND {
            let error = proto::Error::decode(bytes).map_err(|_| unavailable())?;
            return if error.msg == format!("404: Block not found: {selector}") {
                Ok(false)
            } else {
                Err(unavailable())
            };
        }
        let block = proto::Block::decode(bytes)
            .ok()
            .and_then(|block| block.block_info)
            .ok_or_else(unavailable)?;
        if u64::try_from(block.height) != Ok(height) || block.hash.as_slice() != digest {
            return Err(IdentityError::CheckpointMismatch(self.id().to_string()));
        }
        Ok(true)
    }

    /// Broadcast a validated transaction via a verified Chronik upstream's `POST /broadcast-tx`.
    /// An accepted response must identify the expected transaction in wire byte order.
    ///
    /// Treats `txn-already-known`, `txn-already-in-mempool`, and `transaction already in block chain`
    /// idempotently as [`ChronikBroadcastOutcome::AlreadyKnown`], and flags `txn-mempool-conflict`
    /// as a definitive conflict refusal.
    pub async fn chronik_broadcast_tx(
        &self,
        raw_tx: &[u8],
        expected_txid: [u8; 32],
    ) -> ChronikBroadcastOutcome {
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
                        if decoded.txid.as_slice() != expected_txid {
                            return ChronikBroadcastOutcome::Unavailable(
                                "Chronik returned a different transaction ID".to_owned(),
                            );
                        }
                        return ChronikBroadcastOutcome::Accepted {
                            txid: expected_txid,
                        };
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
    /// `txid` and the returned `proto::Tx.txid` stay in wire order. Only the URL uses the
    /// selector order admitted for the upstream.
    pub async fn chronik_tx_status(&self, txid: &[u8; 32]) -> Result<ChronikTxStatus, String> {
        let mut upstreams = self.chronik.verified_chronik().peekable();
        if upstreams.peek().is_none() {
            return Err(format!("chain {}: no verified Chronik upstream", self.id()));
        }
        let mut last_err = String::from("no verified Chronik upstream answered");
        for (base, order) in upstreams {
            let path = format!("tx/{}", order.selector(*txid));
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
            if status == reqwest::StatusCode::NOT_FOUND && is_chronik_protobuf(&response) {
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

    /// Query confirmed unspent outputs locked to `branch_root` via Lotus Chronik
    /// `POST /branches/utxos` (binary Protobuf).
    pub async fn chronik_v2_branch_utxos(
        &self,
        branch_root: &[u8; 32],
        page_size: u32,
    ) -> Result<Vec<ChronikV2BranchOutput>, String> {
        let urls = self.chronik.verified_urls();
        if urls.is_empty() {
            return Err(format!("chain {}: no verified Chronik upstream", self.id()));
        }
        let body = crate::lotus_index_proto::BranchQueryRequest {
            any_branch: vec![branch_root.to_vec()],
            page_size: Some(page_size.clamp(1, 100)),
            ..Default::default()
        }
        .encode_to_vec();
        let mut last_err = String::from("no verified Chronik upstream answered");
        for base in &urls {
            let Ok(url) =
                crate::http::bitcoin_proxy::chronik_endpoint_url(base, "branches/utxos", None)
            else {
                last_err = "invalid Chronik branches/utxos URL".to_owned();
                continue;
            };
            let response = match self
                .client
                .post(url)
                .timeout(self.timeout)
                .header(reqwest::header::CONTENT_TYPE, "application/x-protobuf")
                .header(reqwest::header::ACCEPT, "application/x-protobuf")
                .body(body.clone())
                .send()
                .await
            {
                Ok(resp) => resp,
                Err(_) => {
                    last_err = "Chronik branches/utxos request failed".to_owned();
                    continue;
                }
            };
            if !response.status().is_success() {
                last_err = format!("Chronik branches/utxos HTTP {}", response.status().as_u16());
                continue;
            }
            let Ok(bytes) = response.bytes().await else {
                last_err = "Chronik branches/utxos body read failed".to_owned();
                continue;
            };
            let Ok(parsed) = crate::lotus_index_proto::BranchQueryResponse::decode(bytes.as_ref())
            else {
                last_err = "Chronik branches/utxos returned malformed Protobuf".to_owned();
                continue;
            };
            let mut outputs = Vec::with_capacity(parsed.items.len());
            for entry in parsed.items {
                let Some(rec) = entry.record else {
                    continue;
                };
                if rec.spend.is_some() {
                    continue;
                }
                let Ok(txid) = <[u8; 32]>::try_from(rec.txid) else {
                    continue;
                };
                let Ok(flags) = u8::try_from(rec.flags) else {
                    continue;
                };
                let Some(creation) = rec.creation else {
                    continue;
                };
                let mut branches = Vec::with_capacity(rec.branches.len());
                for b in rec.branches {
                    if let Ok(arr) = <[u8; 32]>::try_from(b) {
                        branches.push(arr);
                    }
                }
                let paths = rec
                    .paths
                    .into_iter()
                    .map(|p| {
                        p.indices
                            .into_iter()
                            .filter_map(|i| u8::try_from(i).ok())
                            .collect()
                    })
                    .collect();
                outputs.push(ChronikV2BranchOutput {
                    txid,
                    out_idx: rec.out_idx,
                    flags,
                    value: rec.value,
                    branches,
                    paths,
                    height: creation.height,
                });
            }
            return Ok(outputs);
        }
        Err(last_err)
    }
}

fn is_chronik_protobuf(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/x-protobuf"))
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
    /// Submission result could not be established (retryable).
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

/// One confirmed unspent output returned by Lotus Chronik `POST /branches/utxos`.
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
