//! Pure Rust Lotus (P01/P02) native version-7 transaction decoder, BLAKE3 TxID/TxHash
//! calculator, keyhash branch-root derivation, and relay payment/burn verifiers.
//!
//! Matches `@frank/nakamoto` Lotus encoding and Lotus P01 (`encoding-and-signatures.md`) / P02
//! (`commitments-and-state.md`) byte-for-byte:
//!
//! - `Tx = version:u32(7) || lock:u64 || input_count:u16 || output_count:u16 || Input[n] || Output[m]`
//! - Domain-tagged BLAKE3: `H_name(x) = BLAKE3("Lotus/" || name || 0x00 || x)`
//! - `TxID = H_txid(ChainID || TxHeaderCore || InputsRoot || OutputsRoot)`
//! - `TxHash = H_txhash(ChainID || TxHeaderCore || FullInputsRoot || OutputsRoot)`
//! - Keyhash branch root from 32-byte x-only pubkey:
//!   `keyhash = BLAKE3(x_only_pubkey)`,
//!   `program = 0x7a || 0xba || 0x20 || keyhash || 0x92 || 0xbb` (37 bytes),
//!   `branch_root = H_branch(0x00 || 0x25 || program)`
//!
//! ## Frozen `IS_BURN` Relay Commitment Format (v1)
//!
//! In Lotus P01/P02 (`C05`, `C09`, `C14`, `C17`), a native burn / commitment output has:
//! - `flags = 0x02` (`IS_BURN` only; no `HAS_TOKEN`, no `HAS_STATE`)
//! - `paths = []` (`path_count == 0`, pruned from `UtxoRoot` forever)
//! - `branches = Vec<[u8; 32]>` (`1..=4` pairwise distinct 32-byte words)
//! - `value: u64` (100% permanently burned; `0` is valid for pure data commitments)
//!
//! Relay protocols use native `IS_BURN` outputs with the following frozen branch layouts:
//!
//! 1. **Forum topic post & vote burn (`TopicPostSubmission` / `TopicVoteSubmission`):**
//!    - Must carry `value > 0` (the burned atoms are the vote weight).
//!    - **Up-vote / Post burn:** `branches == [t7_commitment]` (1 branch, 43-byte output),
//!      where `t7_commitment = frank_cbor::topic_vote_commitment(network, target_hash)`.
//!    - **Down-vote:** `branches == [t7_commitment, LOTUS_TOPIC_VOTE_DOWN_TAG]` (2 branches,
//!      75-byte output), where `LOTUS_TOPIC_VOTE_DOWN_TAG = BLAKE3("frank/lotus-topic-vote/v1\0down")`.
//!    - Both layouts place `t7_commitment` at `branches[0]` so Chronik `/branches/outputs` can
//!      index burns directly by `t7_commitment`, while preserving unambiguous vote direction.
//!
//! 2. **Group write burn commitment (`PUT /groups/:group_id/messages`, `#1842`):**
//!    - Protocol-level validity is a relay-agnostic native `IS_BURN` output (`flags == 0x02`,
//!      `paths == []`, `branches == [burn_commitment]`) burning `value >= min_burn_atoms`, where
//!      `burn_commitment = group_write_burn_commitment(network, target)` (no `host_origin` and no
//!      relay-specific payee).
//!    - Separately, an operator may optionally require a direct-`PUT` relay admission stamp
//!      transaction paying `payee_branch_root` (`value >= min_stamp_atoms`) with a 0-value
//!      `IS_BURN` output committing to `group_write_relay_stamp_commitment(network, host_origin, target)`.

use std::sync::OnceLock;

pub use lotus_core::hash::{branch_leaf, keyhash, keyhash_program};
pub use lotus_core::tx::OutPoint;
use lotus_core::tx::{InputAuth, Transaction, TxError};
use thiserror::Error;

use crate::evm_topic_verify::VoteDirection;

/// P01 native transaction version.
pub const LOTUS_VERSION: u32 = lotus_core::tx::TX_VERSION_V7;
/// C06 hard cap on inputs per transaction.
pub const LOTUS_MAX_INPUTS: usize = lotus_core::tx::MAX_INPUTS;
/// C06 hard cap on outputs per transaction.
pub const LOTUS_MAX_OUTPUTS: usize = lotus_core::tx::MAX_OUTPUTS;
/// C09 hard cap on branch roots per output.
pub const LOTUS_MAX_OUTPUT_BRANCHES: usize = lotus_core::tx::MAX_OUTPUT_BRANCHES;
/// C09 hard cap on authorization paths per output.
pub const LOTUS_MAX_OUTPUT_PATHS: usize = lotus_core::tx::MAX_OUTPUT_PATHS;
/// C06 hard cap on coinbase data bytes.
pub const LOTUS_MAX_COINBASE_DATA: usize = lotus_core::tx::MAX_ARG_BYTES;
/// Consensus framing cap on witness script bytes.
pub const LOTUS_MAX_SCRIPT_BYTES: usize = lotus_core::tx::MAX_SCRIPT_BYTES;
/// Consensus framing cap on witness argument count.
pub const LOTUS_MAX_ARGUMENTS: usize = lotus_core::tx::MAX_WITNESS_ARGS;
/// Consensus framing cap on individual witness argument bytes.
pub const LOTUS_MAX_ARGUMENT_BYTES: usize = lotus_core::tx::MAX_ARG_BYTES;
/// Consensus framing cap on branch membership proof depth.
pub const LOTUS_MAX_PROOF_DEPTH: usize = lotus_core::tx::MAX_SIBLINGS;
/// Default relay admission cap on raw Lotus v7 transaction size (128 KiB, matching EVM).
pub const LOTUS_MAX_TX_BYTES: usize = 128 * 1024;
/// C16a per-amount limit (`2^62` atoms).
pub const LOTUS_MAX_MONEY: u64 = lotus_core::tx::MAX_MONEY_ATOMS;
/// Final input sequence disabling relative locks.
pub const LOTUS_SEQUENCE_FINAL: u32 = u32::MAX;
/// Minimum dust output value in Lotus atoms.
pub const LOTUS_DUST_ATOMS: u64 = 546;

/// Output flag bit 0: output carries a 32-byte nonzero `token_id`.
pub const OUTPUT_FLAG_HAS_TOKEN: u8 = lotus_core::tx::OUTPUT_FLAG_HAS_TOKEN;
/// Output flag bit 1: provably unspendable burn / commitment output (`paths` MUST be empty).
pub const OUTPUT_FLAG_IS_BURN: u8 = lotus_core::tx::OUTPUT_FLAG_IS_BURN;
/// Output flag bit 2: output carries a 32-byte nonzero `state_root`.
pub const OUTPUT_FLAG_HAS_STATE: u8 = lotus_core::tx::OUTPUT_FLAG_HAS_STATE;

/// Derive the canonical signing ID of Lotus regtest from its network name.
pub(crate) fn regtest_chain_id() -> [u8; 32] {
    static CHAIN_ID: OnceLock<[u8; 32]> = OnceLock::new();
    *CHAIN_ID.get_or_init(|| lotus_core::hash::chain_id_from_name("Lotus regtest"))
}

pub(crate) fn mainnet_chain_id() -> [u8; 32] {
    static CHAIN_ID: OnceLock<[u8; 32]> = OnceLock::new();
    *CHAIN_ID.get_or_init(|| {
        let expected = cashweb_config::protocol_chain("lotus-mainnet")
            .and_then(|chain| chain.lotus_signing_chain_id.as_deref())
            .expect("the protocol registry pins the Lotus mainnet signing chain ID");
        let mut chain_id = [0; 32];
        hex::decode_to_slice(expected, &mut chain_id).expect("validated signing chain ID");
        chain_id
    })
}

pub(crate) fn testnet_chain_id() -> [u8; 32] {
    static CHAIN_ID: OnceLock<[u8; 32]> = OnceLock::new();
    *CHAIN_ID.get_or_init(|| {
        let expected = cashweb_config::protocol_chain("lotus-testnet")
            .and_then(|chain| chain.lotus_signing_chain_id.as_deref())
            .expect("the protocol registry pins the Lotus testnet signing chain ID");
        let mut chain_id = [0; 32];
        hex::decode_to_slice(expected, &mut chain_id).expect("validated signing chain ID");
        chain_id
    })
}

/// Domain-tagged 32-byte marker placed as `branches[1]` on a Lotus v7 Forum `IS_BURN` output
/// to mark a Down-vote (`BLAKE3("frank/lotus-topic-vote/v1\0down")`).
pub fn lotus_topic_vote_down_tag() -> [u8; 32] {
    *blake3::hash(b"frank/lotus-topic-vote/v1\0down").as_bytes()
}

/// Domain-tagged 32-byte enrollment burn commitment (`v1`) binding `(network, subject_pubkey)`:
/// `BLAKE3("frank/lotus-account-enrollment/v1\0" || network || "\0" || subject_pubkey_33b)`.
///
/// Placed as the sole branch (`branches == [commitment]`) of a native `IS_BURN` output
/// (`flags == 0x02`, `paths == []`) with `value >= min_enrollment_burn_atoms`.
pub fn account_enrollment_burn_commitment(network: &str, subject_pubkey: &[u8; 33]) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"frank/lotus-account-enrollment/v1\0");
    hasher.update(network.as_bytes());
    hasher.update(b"\0");
    hasher.update(subject_pubkey);
    *hasher.finalize().as_bytes()
}

/// Return the 32-byte P01 `ChainID` for a supported canonical Lotus network identifier, or
/// `None` for any other network.
pub fn chain_id_for_network(network: &str) -> Option<[u8; 32]> {
    match network {
        "lotus-mainnet" => Some(mainnet_chain_id()),
        "lotus-regtest" => Some(regtest_chain_id()),
        "lotus-testnet" => Some(testnet_chain_id()),
        _ => None,
    }
}

/// Whether `network` is a supported canonical Lotus network identifier.
pub fn is_lotus_network(network: &str) -> bool {
    chain_id_for_network(network).is_some()
}

/// Why decoding or verifying a Lotus v7 transaction failed.
#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum LotusError {
    /// Raw transaction exceeds the configured byte cap.
    #[error("lotus v7 transaction exceeds size cap ({actual} > {max} bytes)")]
    Oversized {
        /// Actual byte length.
        actual: usize,
        /// Configured cap.
        max: usize,
    },
    /// Unexpected end of buffer while decoding.
    #[error("lotus v7 transaction truncated while reading {0}")]
    Truncated(&'static str),
    /// Bytes remain after the final output.
    #[error("lotus v7 transaction has {0} trailing byte(s)")]
    TrailingBytes(usize),
    /// CompactSize integer was not encoded in its shortest canonical form.
    #[error("non-canonical CompactSize encoding")]
    NonCanonicalVarint,
    /// Unsupported transaction version (must be 7).
    #[error("unsupported lotus transaction version {0} (expected 7)")]
    UnsupportedVersion(u32),
    /// Invalid lock_kind or non-zero lock_value with lock_kind 0.
    #[error("invalid transaction lock field")]
    InvalidLock,
    /// Input or output count out of C06 bounds.
    #[error("invalid transaction input/output count")]
    InvalidCount,
    /// Unknown or invalid input flags byte.
    #[error("invalid input flags 0x{0:02x}")]
    InvalidInputFlags(u8),
    /// Malformed spend, coinbase, or mint input.
    #[error("malformed input: {0}")]
    MalformedInput(&'static str),
    /// Duplicate `(prev_txid, prev_index)` outpoint across inputs.
    #[error("duplicate input outpoint")]
    DuplicateOutpoint,
    /// Invalid coinbase or ordinary transaction shape.
    #[error("invalid transaction shape: {0}")]
    InvalidShape(&'static str),
    /// Malformed output flags, value, branches, or paths.
    #[error("malformed output: {0}")]
    MalformedOutput(&'static str),
    /// Invalid compressed public key when deriving a keyhash branch root.
    #[error("invalid compressed secp256k1 public key")]
    InvalidPublicKey,
}

/// Derive the 32-byte keyhash branch root from a 32-byte BIP340 x-only public key.
pub fn keyhash_branch_root(x_only_pubkey: &[u8; 32]) -> [u8; 32] {
    branch_leaf(&keyhash_program(&keyhash(x_only_pubkey)))
}

/// Derive the 32-byte keyhash branch root from a 33-byte compressed secp256k1 public key
/// (such as a T3a-derived DM stamp child public key).
pub fn keyhash_branch_root_from_compressed(
    compressed_pubkey: &[u8; 33],
) -> Result<[u8; 32], LotusError> {
    if !matches!(compressed_pubkey[0], 0x02 | 0x03) {
        return Err(LotusError::InvalidPublicKey);
    }
    let mut x_only = [0u8; 32];
    x_only.copy_from_slice(&compressed_pubkey[1..33]);
    Ok(keyhash_branch_root(&x_only))
}

/// Decoded Lotus v7 input kind.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LotusInputKind {
    /// Consuming spend input (`flags = 0x01`).
    Spend {
        /// Selected path index in `0..6`.
        path_index: u8,
        /// Number of positional branch witnesses (`1..=4`).
        witness_count: usize,
    },
    /// Coinbase input (`flags = 0x02`).
    Coinbase {
        /// Optional opaque coinbase data (`1..=8192` bytes when present).
        data_len: Option<usize>,
    },
    /// Token mint input (`flags = 0x03`).
    Mint,
    /// Expired coin claim (`flags = 0x04`).
    ExpiredSpend,
}

/// One decoded Lotus v7 transaction input.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LotusInput {
    /// Previous txid (spend), parent BlockID (coinbase), or token ID (mint).
    pub prev_txid: [u8; 32],
    /// Previous output index (spend), derived height (coinbase), or 0 (mint).
    pub prev_index: u32,
    /// Relative lock sequence (`0xffffffff` disables relative locks).
    pub sequence: u32,
    /// Input kind and authorization summary.
    pub kind: LotusInputKind,
}

/// One decoded Lotus v7 transaction output.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LotusOutput {
    /// Zero-based output index (`vout`).
    pub vout: u32,
    /// Raw output flags byte (`0x00..=0x05`).
    pub flags: u8,
    /// Value in native atoms (or token units when `HAS_TOKEN` is set).
    pub value: u64,
    /// Nonzero 32-byte token ID when `HAS_TOKEN` is set.
    pub token_id: Option<[u8; 32]>,
    /// Nonzero 32-byte contract state root when `HAS_STATE` is set.
    pub state_root: Option<[u8; 32]>,
    /// Pairwise distinct 32-byte branch roots (`1..=4`).
    pub branches: Vec<[u8; 32]>,
    /// Strictly ordered authorization paths (`0` iff `IS_BURN`, else `1..=6`).
    pub paths: Vec<Vec<u8>>,
}

impl LotusOutput {
    /// Whether this output is a native `IS_BURN` commitment output (`flags == 0x02`, no token, no state).
    pub fn is_native_burn(&self) -> bool {
        self.flags == OUTPUT_FLAG_IS_BURN
    }

    /// Whether this output is a plain single-branch spendable native output
    /// (`flags == 0x00`, `branches.len() == 1`, `paths == [[0]]`).
    pub fn is_plain_spendable_native(&self) -> bool {
        self.flags == 0x00 && self.branches.len() == 1 && self.paths.as_slice() == [vec![0u8]]
    }

    /// If this output is a plain single-branch spendable native output, return its
    /// `(vout, value_atoms, branch_root)`.
    pub fn as_spendable_native(&self) -> Option<SpendableNativeOutput> {
        if !self.is_plain_spendable_native() {
            return None;
        }
        Some(SpendableNativeOutput {
            vout: self.vout,
            value_atoms: self.value,
            branch_root: self.branches[0],
        })
    }

    /// If this output is a native `IS_BURN` commitment output, return its view.
    pub fn as_native_burn(&self) -> Option<BurnCommitmentOutput<'_>> {
        if !self.is_native_burn() {
            return None;
        }
        Some(BurnCommitmentOutput {
            vout: self.vout,
            value_atoms: self.value,
            branches: &self.branches,
        })
    }
}

/// Extracted plain spendable native output (`flags == 0x00`, 1 branch, `paths == [[0]]`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SpendableNativeOutput {
    /// Zero-based output index.
    pub vout: u32,
    /// Value in Lotus atoms.
    pub value_atoms: u64,
    /// 32-byte branch root locking this output.
    pub branch_root: [u8; 32],
}

/// Extracted native `IS_BURN` commitment output (`flags == 0x02`, `paths == []`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BurnCommitmentOutput<'a> {
    /// Zero-based output index.
    pub vout: u32,
    /// Permanently burned value in Lotus atoms.
    pub value_atoms: u64,
    /// Committed 32-byte words (`1..=4`).
    pub branches: &'a [[u8; 32]],
}

/// A strictly decoded and identity-computed Lotus v7 transaction.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DecodedLotusTx {
    /// P01 `ChainID` used to compute `txid` and `txhash`.
    pub chain_id: [u8; 32],
    /// 32-byte BLAKE3 `TxID` in wire (digest) order.
    pub txid: [u8; 32],
    /// 32-byte BLAKE3 `TxHash` in wire (digest) order.
    pub txhash: [u8; 32],
    /// Lock kind (`0`, `1`, or `2`).
    pub lock_kind: u8,
    /// 56-bit lock value.
    pub lock_value: u64,
    /// Decoded consuming/coinbase/mint inputs (`1..=256`).
    pub inputs: Vec<LotusInput>,
    /// Decoded read-only inputs (`flags = 0x05`, `0..=255`).
    pub reads: Vec<OutPoint>,
    /// Decoded outputs (`0..=256`).
    pub outputs: Vec<LotusOutput>,
}

impl DecodedLotusTx {
    /// Whether this transaction is a coinbase transaction.
    pub fn is_coinbase(&self) -> bool {
        self.inputs
            .iter()
            .any(|i| matches!(i.kind, LotusInputKind::Coinbase { .. }))
    }

    /// Iterate all plain spendable native outputs (`flags == 0x00`, 1 branch, `paths == [[0]]`).
    pub fn spendable_native_outputs(&self) -> impl Iterator<Item = SpendableNativeOutput> + '_ {
        self.outputs
            .iter()
            .filter_map(LotusOutput::as_spendable_native)
    }

    /// Iterate all native `IS_BURN` commitment outputs (`flags == 0x02`, `paths == []`).
    pub fn native_burn_outputs(&self) -> impl Iterator<Item = BurnCommitmentOutput<'_>> + '_ {
        self.outputs.iter().filter_map(LotusOutput::as_native_burn)
    }

    /// Sum the value of all plain spendable native outputs paying `branch_root`, and return
    /// `(first_vout, total_atoms)` when at least one output matches.
    pub fn value_paid_to_branch_root(&self, branch_root: &[u8; 32]) -> Option<(u32, u64)> {
        let mut first_vout = None;
        let mut total: u64 = 0;
        for out in self.spendable_native_outputs() {
            if &out.branch_root == branch_root {
                first_vout.get_or_insert(out.vout);
                total = total.checked_add(out.value_atoms)?;
            }
        }
        first_vout.map(|vout| (vout, total))
    }

    /// Extract the Forum burn direction and total burned atoms matching `t7_commitment` from
    /// native `IS_BURN` outputs using the frozen v1 commitment format:
    /// - `branches == [t7_commitment]` -> `VoteDirection::Up`
    /// - `branches == [t7_commitment, lotus_topic_vote_down_tag()]` -> `VoteDirection::Down`
    ///
    /// Returns `None` if no matching `IS_BURN` output exists, or `Err` if multiple matching
    /// outputs disagree on direction or overflow `u64`.
    pub fn extract_forum_burn(
        &self,
        t7_commitment: &[u8; 32],
    ) -> Result<Option<(VoteDirection, u64)>, LotusError> {
        let down_tag = lotus_topic_vote_down_tag();
        let mut found_direction: Option<VoteDirection> = None;
        let mut total_atoms: u64 = 0;
        for burn in self.native_burn_outputs() {
            let dir = if burn.branches.len() == 1 && &burn.branches[0] == t7_commitment {
                VoteDirection::Up
            } else if burn.branches.len() == 2
                && &burn.branches[0] == t7_commitment
                && burn.branches[1] == down_tag
            {
                VoteDirection::Down
            } else {
                continue;
            };
            if let Some(prev) = found_direction {
                if prev != dir {
                    return Err(LotusError::MalformedOutput(
                        "conflicting forum burn directions in one transaction",
                    ));
                }
            } else {
                found_direction = Some(dir);
            }
            total_atoms = total_atoms
                .checked_add(burn.value_atoms)
                .ok_or(LotusError::MalformedOutput("burn value overflow"))?;
        }
        Ok(found_direction.map(|dir| (dir, total_atoms)))
    }

    /// Whether this transaction contains a native `IS_BURN` output carrying `branches == [commitment]`.
    pub fn has_burn_commitment(&self, commitment: &[u8; 32]) -> bool {
        self.native_burn_outputs()
            .any(|burn| burn.branches.len() == 1 && &burn.branches[0] == commitment)
    }

    /// Sum the burned value across all native `IS_BURN` outputs carrying `branches == [commitment]`.
    /// Returns `Ok(None)` when no matching `IS_BURN` output exists, or `Err` on `u64` overflow.
    pub fn burn_commitment_value(&self, commitment: &[u8; 32]) -> Result<Option<u64>, LotusError> {
        let mut found = false;
        let mut total: u64 = 0;
        for burn in self.native_burn_outputs() {
            if burn.branches.len() == 1 && &burn.branches[0] == commitment {
                found = true;
                total = total
                    .checked_add(burn.value_atoms)
                    .ok_or(LotusError::MalformedOutput("burn value overflow"))?;
            }
        }
        Ok(found.then_some(total))
    }

    /// Derive a deterministic `(payer[20], nonce: u64)` dedup key from the first input outpoint
    /// so UTXO double-spends map cleanly onto existing `(network, payer, nonce)` store uniqueness.
    pub fn first_outpoint_dedup_key(&self) -> ([u8; 20], u64) {
        let first = &self.inputs[0];
        let mut hasher = blake3::Hasher::new();
        hasher.update(b"frank/lotus-outpoint-dedup/v1\0");
        hasher.update(&first.prev_txid);
        hasher.update(&first.prev_index.to_le_bytes());
        let digest = *hasher.finalize().as_bytes();
        let mut payer = [0u8; 20];
        payer.copy_from_slice(&digest[..20]);
        let nonce = u64::from_be_bytes(digest[20..28].try_into().expect("8 bytes"));
        (payer, nonce)
    }
}

/// Strictly decode a Lotus v7 transaction for `network` (`"lotus-testnet"` or
/// `"lotus-regtest"`), rejecting non-canonical encodings, trailing bytes, and oversized inputs.
pub fn decode_lotus_tx_for_network(
    raw: &[u8],
    network: &str,
) -> Result<DecodedLotusTx, LotusError> {
    let chain_id = chain_id_for_network(network)
        .ok_or(LotusError::InvalidShape("unsupported lotus network"))?;
    decode_lotus_tx(raw, chain_id)
}

/// Strictly decode a Lotus v7 transaction with `chain_id` and the default relay size cap
/// (`LOTUS_MAX_TX_BYTES`).
pub fn decode_lotus_tx(raw: &[u8], chain_id: [u8; 32]) -> Result<DecodedLotusTx, LotusError> {
    decode_lotus_tx_with_limit(raw, chain_id, LOTUS_MAX_TX_BYTES)
}

/// Strictly decode a Lotus v7 transaction with `chain_id` and an explicit byte cap.
pub fn decode_lotus_tx_with_limit(
    raw: &[u8],
    chain_id: [u8; 32],
    max_bytes: usize,
) -> Result<DecodedLotusTx, LotusError> {
    if raw.len() > max_bytes {
        return Err(LotusError::Oversized {
            actual: raw.len(),
            max: max_bytes,
        });
    }
    let tx = Transaction::decode(raw).map_err(map_tx_error)?;
    let txid = tx.txid(&chain_id).map_err(map_tx_error)?;
    let txhash = tx.txhash(&chain_id).map_err(map_tx_error)?;
    let lock_kind = (tx.lock & 0xff) as u8;
    let lock_value = tx.lock >> 8;

    let inputs = tx
        .inputs
        .into_iter()
        .map(|inp| LotusInput {
            prev_txid: inp.prev_out.txid,
            prev_index: inp.prev_out.index,
            sequence: inp.sequence,
            kind: match inp.auth {
                InputAuth::Spend {
                    path_index,
                    witnesses,
                } => LotusInputKind::Spend {
                    path_index: path_index as u8,
                    witness_count: witnesses.len(),
                },
                InputAuth::Coinbase { data } => LotusInputKind::Coinbase {
                    data_len: data.map(|d| d.len()),
                },
                InputAuth::Mint { .. } => LotusInputKind::Mint,
                InputAuth::ExpiredSpend => LotusInputKind::ExpiredSpend,
            },
        })
        .collect();

    let outputs = tx
        .outputs
        .into_iter()
        .enumerate()
        .map(|(vout, out)| LotusOutput {
            vout: vout as u32,
            flags: out.flags,
            value: out.value,
            token_id: out.token_id,
            state_root: out.state_root,
            branches: out.branches,
            paths: out.paths,
        })
        .collect();

    Ok(DecodedLotusTx {
        chain_id,
        txid,
        txhash,
        lock_kind,
        lock_value,
        inputs,
        reads: tx.reads,
        outputs,
    })
}

fn map_tx_error(err: TxError) -> LotusError {
    match err {
        TxError::Truncated { .. } => LotusError::Truncated("transaction"),
        TxError::TrailingBytes(n) => LotusError::TrailingBytes(n),
        TxError::NonMinimalCompactSize => LotusError::NonCanonicalVarint,
        TxError::LimitExceeded { .. } => LotusError::InvalidCount,
        TxError::UnsupportedVersion(v) => LotusError::UnsupportedVersion(v),
        TxError::InvalidLock { .. } => LotusError::InvalidLock,
        TxError::InvalidInputCount(_) | TxError::InvalidOutputCount(_) => LotusError::InvalidCount,
        TxError::InvalidInputFlags(flags) => LotusError::InvalidInputFlags(flags),
        TxError::EmptySpendWitnesses => {
            LotusError::MalformedInput("spend input requires at least one witness")
        }
        TxError::InvalidInputSequence { .. } => {
            LotusError::MalformedInput("invalid input sequence")
        }
        TxError::InvalidExpiredSpendSequence => {
            LotusError::MalformedInput("expired spend sequence must be 0xffffffff")
        }
        TxError::InvalidCoinbaseData(msg) => LotusError::MalformedInput(msg),
        TxError::InvalidMintOutpoint => LotusError::MalformedInput("invalid mint pseudo-outpoint"),
        TxError::ReadInputSequence => {
            LotusError::MalformedInput("read input sequence must be 0xffffffff")
        }
        TxError::ReadInputOrder => {
            LotusError::MalformedInput("read inputs must follow all other inputs")
        }
        TxError::RepeatedOutpoint => LotusError::DuplicateOutpoint,
        TxError::CoinbaseShape => LotusError::InvalidShape("invalid coinbase shape"),
        TxError::MissingSpendInput => {
            LotusError::InvalidShape("ordinary transaction requires at least one spend input")
        }
        TxError::InvalidOutputFlags(_) => LotusError::MalformedOutput("invalid output flags"),
        TxError::ZeroOutputCommitment(msg)
        | TxError::InvalidBranches(msg)
        | TxError::InvalidPaths(msg) => LotusError::MalformedOutput(msg),
        TxError::InputIndexOutOfRange { .. }
        | TxError::OutputIndexOutOfRange { .. }
        | TxError::CoinCountMismatch { .. }
        | TxError::MissingResolvedCoin(_)
        | TxError::InvalidSigModeForInput { .. } => {
            LotusError::InvalidShape("unexpected transaction codec error")
        }
    }
}

/// Minimal Lotus v7 transaction builder for tests (and deterministic fixture construction).
#[cfg(test)]
pub(crate) mod test_builder {
    use lotus_core::tx::{BranchWitness, Input, Output};

    use super::*;

    /// Build a valid ordinary Lotus v7 transaction with one spend input and the given outputs.
    pub(crate) fn build_v7_tx(
        prev_txid: [u8; 32],
        prev_index: u32,
        outputs: &[TestOutput],
    ) -> Vec<u8> {
        let tx = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![Input {
                prev_out: OutPoint {
                    txid: prev_txid,
                    index: prev_index,
                },
                sequence: LOTUS_SEQUENCE_FINAL,
                auth: InputAuth::Spend {
                    path_index: 0,
                    witnesses: vec![BranchWitness {
                        script: keyhash_program(&[0x11; 32]).to_vec(),
                        siblings: vec![],
                        args: vec![vec![0x42; 64], vec![0x24; 32]],
                    }],
                },
            }],
            reads: vec![],
            outputs: outputs
                .iter()
                .map(|o| match o {
                    TestOutput::SpendableNative { value, branch_root } => {
                        Output::native_payment(*value, *branch_root)
                    }
                    TestOutput::NativeBurn { value, branches } => Output {
                        flags: OUTPUT_FLAG_IS_BURN,
                        value: *value,
                        token_id: None,
                        state_root: None,
                        branches: branches.clone(),
                        paths: vec![],
                    },
                })
                .collect(),
        };
        tx.encode().expect("valid test v7 transaction")
    }

    pub(crate) enum TestOutput {
        SpendableNative { value: u64, branch_root: [u8; 32] },
        NativeBurn { value: u64, branches: Vec<[u8; 32]> },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hex_literal::hex;

    #[test]
    fn lotus_mainnet_signing_id_matches_the_network_name() {
        let expected = *blake3::hash(b"Lotus/chain\0Lotus mainnet").as_bytes();
        assert_eq!(chain_id_for_network("lotus-mainnet"), Some(expected));
    }

    #[test]
    fn lotus_testnet_signing_id_matches_the_reset_network_name() {
        let expected = *blake3::hash(b"Lotus/chain\0Lotus testnet").as_bytes();
        assert_eq!(chain_id_for_network("lotus-testnet"), Some(expected));
    }

    #[test]
    fn keyhash_and_branch_root_match_nakamoto_reference_vectors() {
        let x_only = hex!("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
        assert_eq!(
            keyhash(&x_only),
            hex!("f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7")
        );
        assert_eq!(
            keyhash_program(&keyhash(&x_only)),
            hex!("7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb")
        );
        assert_eq!(
            keyhash_branch_root(&x_only),
            hex!("ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48")
        );

        let mut compressed = [0u8; 33];
        compressed[0] = 0x02;
        compressed[1..].copy_from_slice(&x_only);
        assert_eq!(
            keyhash_branch_root_from_compressed(&compressed).unwrap(),
            hex!("ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48")
        );
        compressed[0] = 0x04;
        assert_eq!(
            keyhash_branch_root_from_compressed(&compressed),
            Err(LotusError::InvalidPublicKey)
        );
    }

    #[test]
    fn txid_and_txhash_match_nakamoto_reference_vectors_testnet_and_regtest() {
        let raw = hex::decode(concat!(
            "07000000000000000000000001000200",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00000000ffffffff01000125",
            "7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb0002",
            "4042424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242424242",
            "2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "00102700000000000001ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48010100",
            "02881300000000000001111111111111111111111111111111111111111111111111111111111111111100",
        ))
        .unwrap();
        let testnet = decode_lotus_tx(&raw, testnet_chain_id()).unwrap();
        assert_eq!(
            testnet.txid,
            hex!("f94ed89e8852ba369cf656c69e97327d842c68f5c3727ed91ab7a4ab04db69a2")
        );
        assert_eq!(
            testnet.txhash,
            hex!("c7b730e2853808df6ce81bbaaca76ff49764c23c788557bbc46069c749c7b17d")
        );
        assert_eq!(testnet.outputs.len(), 2);
        let spend = testnet.spendable_native_outputs().collect::<Vec<_>>();
        assert_eq!(spend.len(), 1);
        assert_eq!(spend[0].vout, 0);
        assert_eq!(spend[0].value_atoms, 10_000);
        assert_eq!(
            spend[0].branch_root,
            hex!("ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48")
        );
        let burns = testnet.native_burn_outputs().collect::<Vec<_>>();
        assert_eq!(burns.len(), 1);
        assert_eq!(burns[0].vout, 1);
        assert_eq!(burns[0].value_atoms, 5_000);
        assert_eq!(burns[0].branches, &[[0x11; 32]]);

        let regtest = decode_lotus_tx_for_network(&raw, "lotus-regtest").unwrap();
        assert_eq!(
            regtest.txid,
            hex!("ae1b0a453bcea07aad803d5485b67665185f632703c5db73d2e465e87d5afb0f")
        );
        assert_eq!(
            regtest.txhash,
            hex!("c10ffa05bd0b6efdf0ea889e6438c8dbedb3f17edf5e21401ca966b7cbb7d34f")
        );
        assert_ne!(testnet.txid, regtest.txid);
    }

    #[test]
    fn multi_input_odd_indexed_merkle_tree_matches_nakamoto_vector() {
        let raw3 = hex::decode(concat!(
            "07000000012a00000000000003000300",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb00000000ffffffff01000125",
            "7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb",
            "01cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            "024001010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101",
            "2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb01000000ffffffff01000125",
            "7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb",
            "01cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            "024002020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202020202",
            "2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb02000000ffffffff01000125",
            "7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb",
            "01cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            "024003030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303",
            "2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "00e80300000000000001ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48010100",
            "00d007000000000000012222222222222222222222222222222222222222222222222222222222222222010100",
            "02b80b00000000000001333333333333333333333333333333333333333333333333333333333333333300",
        ))
        .unwrap();
        let decoded = decode_lotus_tx(&raw3, testnet_chain_id()).unwrap();
        assert_eq!(decoded.lock_kind, 1);
        assert_eq!(decoded.lock_value, 42);
        assert_eq!(
            decoded.txid,
            hex!("721cf0e29bc165af104e119333ed47aeb6f5853281018e0f1f5ae66e8cd0d8de")
        );
        assert_eq!(
            decoded.txhash,
            hex!("8fe4cc06cdb40e7f7df9a664bf0e57beba5ceeacf9b95887f5258af0e827cdc2")
        );
    }

    #[test]
    fn p01_worked_example_txid_matches_spec() {
        // From Lotus P01 encoding-and-signatures.md "Worked example" (ChainID = 0).
        let mut raw = Vec::new();
        raw.extend_from_slice(
            &hex::decode(concat!(
                "07000000000000000000000001000100",
                "000000000000000000000000000000000000000000000000000000000000000100000000ffffffff01",
                "000100000240",
            ))
            .unwrap(),
        );
        raw.extend_from_slice(&[0u8; 64]);
        raw.extend_from_slice(
            &hex::decode(concat!(
                "210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
                "00405489000000000001469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100",
            ))
            .unwrap(),
        );
        let decoded = decode_lotus_tx(&raw, [0; 32]).unwrap();
        assert_eq!(
            decoded.txid,
            hex!("01b629e248aa7bfddd4a2137396c09d3e97aefd8322ddcc6cbb6704f013c9b88")
        );
    }

    #[test]
    fn rejects_trailing_bytes_non_canonical_varints_wrong_version_and_oversized() {
        let mut valid = test_builder::build_v7_tx(
            [0xaa; 32],
            0,
            &[test_builder::TestOutput::SpendableNative {
                value: 1000,
                branch_root: [0x11; 32],
            }],
        );
        assert!(decode_lotus_tx(&valid, testnet_chain_id()).is_ok());

        // Trailing byte rejected.
        let mut trailing = valid.clone();
        trailing.push(0x00);
        assert_eq!(
            decode_lotus_tx(&trailing, testnet_chain_id()),
            Err(LotusError::TrailingBytes(1))
        );

        // Wrong version rejected.
        let mut wrong_ver = valid.clone();
        wrong_ver[0] = 2;
        assert_eq!(
            decode_lotus_tx(&wrong_ver, testnet_chain_id()),
            Err(LotusError::UnsupportedVersion(2))
        );

        // Oversized rejected.
        assert_eq!(
            decode_lotus_tx_with_limit(&valid, testnet_chain_id(), valid.len() - 1),
            Err(LotusError::Oversized {
                actual: valid.len(),
                max: valid.len() - 1,
            })
        );

        // Non-canonical CompactSize (0xfd 0x00 0x00 for path_index = 0) rejected.
        // Offset 16 (header) + 32 (prev_txid) + 4 (prev_index) + 4 (seq) + 1 (flags) = 57.
        valid.splice(57..58, [0xfd, 0x00, 0x00]);
        assert_eq!(
            decode_lotus_tx(&valid, testnet_chain_id()),
            Err(LotusError::NonCanonicalVarint)
        );
    }

    #[test]
    fn forum_burn_extraction_handles_up_down_and_mismatch() {
        let commitment = [0xab; 32];
        let down_tag = lotus_topic_vote_down_tag();

        let up_tx = test_builder::build_v7_tx(
            [0x01; 32],
            0,
            &[test_builder::TestOutput::NativeBurn {
                value: 12_345,
                branches: vec![commitment],
            }],
        );
        let decoded_up = decode_lotus_tx(&up_tx, testnet_chain_id()).unwrap();
        assert_eq!(
            decoded_up.extract_forum_burn(&commitment).unwrap(),
            Some((VoteDirection::Up, 12_345))
        );
        assert_eq!(decoded_up.extract_forum_burn(&[0xff; 32]).unwrap(), None);

        let down_tx = test_builder::build_v7_tx(
            [0x02; 32],
            0,
            &[test_builder::TestOutput::NativeBurn {
                value: 6_789,
                branches: vec![commitment, down_tag],
            }],
        );
        let decoded_down = decode_lotus_tx(&down_tx, testnet_chain_id()).unwrap();
        assert_eq!(
            decoded_down.extract_forum_burn(&commitment).unwrap(),
            Some((VoteDirection::Down, 6_789))
        );
    }

    #[test]
    fn burn_commitment_value_sums_rejects_overflow_and_ignores_uncommitted_or_non_native_burns() {
        let commitment = [0x42; 32];
        let other = [0x99; 32];

        // (a) Sums multiple matching IS_BURN outputs.
        let multi_tx = test_builder::build_v7_tx(
            [0x10; 32],
            0,
            &[
                test_builder::TestOutput::NativeBurn {
                    value: 1_200,
                    branches: vec![commitment],
                },
                test_builder::TestOutput::NativeBurn {
                    value: 800,
                    branches: vec![commitment],
                },
            ],
        );
        let decoded_multi = decode_lotus_tx(&multi_tx, testnet_chain_id()).unwrap();
        assert_eq!(
            decoded_multi.burn_commitment_value(&commitment),
            Ok(Some(2_000))
        );

        // (b) Rejects u64 overflow across matching IS_BURN outputs.
        // Construct a DecodedLotusTx directly with values exceeding u64::MAX when summed.
        let mut overflow_tx = decoded_multi.clone();
        overflow_tx.outputs[0].value = u64::MAX - 10;
        overflow_tx.outputs[1].value = 20;
        assert_eq!(
            overflow_tx.burn_commitment_value(&commitment),
            Err(LotusError::MalformedOutput("burn value overflow"))
        );

        // (c) Rejects uncommitted-burn bypass: 0-value committed output + high-value uncommitted burn
        // must report only the committed output's 0 atoms, never the uncommitted 50_000 atoms.
        let bypass_tx = test_builder::build_v7_tx(
            [0x11; 32],
            0,
            &[
                test_builder::TestOutput::NativeBurn {
                    value: 0,
                    branches: vec![commitment],
                },
                test_builder::TestOutput::NativeBurn {
                    value: 50_000,
                    branches: vec![other],
                },
            ],
        );
        let decoded_bypass = decode_lotus_tx(&bypass_tx, testnet_chain_id()).unwrap();
        assert_eq!(
            decoded_bypass.burn_commitment_value(&commitment),
            Ok(Some(0))
        );

        // (d) Ignores HAS_TOKEN (0x03) and HAS_STATE (0x06) burn outputs.
        let mut non_native_tx = decoded_multi.clone();
        non_native_tx.outputs[0].flags = OUTPUT_FLAG_IS_BURN | OUTPUT_FLAG_HAS_TOKEN; // 0x03
        non_native_tx.outputs[0].token_id = Some([0x77; 32]);
        non_native_tx.outputs[1].flags = OUTPUT_FLAG_IS_BURN | OUTPUT_FLAG_HAS_STATE; // 0x06
        non_native_tx.outputs[1].state_root = Some([0x88; 32]);
        assert_eq!(non_native_tx.burn_commitment_value(&commitment), Ok(None));

        // Confirm raw wire-level IS_BURN | HAS_STATE (0x06) is also rejected at decode time.
        let mut raw_state_burn = test_builder::build_v7_tx(
            [0x12; 32],
            0,
            &[test_builder::TestOutput::NativeBurn {
                value: 1_000,
                branches: vec![commitment],
            }],
        );
        // Flip the output's flags byte from 0x02 to 0x06 (last 1 + 8 + 1 + 32 + 1 = 43 bytes).
        let out_flags_idx = raw_state_burn.len() - 43;
        assert_eq!(raw_state_burn[out_flags_idx], OUTPUT_FLAG_IS_BURN);
        raw_state_burn[out_flags_idx] = OUTPUT_FLAG_IS_BURN | OUTPUT_FLAG_HAS_STATE;
        assert_eq!(
            decode_lotus_tx(&raw_state_burn, testnet_chain_id()),
            Err(LotusError::MalformedOutput("invalid output flags"))
        );
    }

    fn raw_wire_unchecked(tx: &Transaction) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&tx.header_core());
        for inp in &tx.inputs {
            inp.encode_full(&mut out);
        }
        for read in &tx.reads {
            lotus_core::tx::encode_read_input(read, &mut out);
        }
        for o in &tx.outputs {
            o.encode(&mut out).unwrap();
        }
        out
    }

    fn dummy_spend(txid_byte: u8, index: u32) -> lotus_core::tx::Input {
        lotus_core::tx::Input {
            prev_out: OutPoint {
                txid: [txid_byte; 32],
                index,
            },
            sequence: LOTUS_SEQUENCE_FINAL,
            auth: InputAuth::Spend {
                path_index: 0,
                witnesses: vec![lotus_core::tx::BranchWitness {
                    script: vec![0x4e],
                    siblings: vec![],
                    args: vec![],
                }],
            },
        }
    }

    #[test]
    fn enforces_duplicate_outpoint_coinbase_and_mint_guards_via_lotus_core() {
        let payment_out = lotus_core::tx::Output::native_payment(1_000, [0x22; 32]);

        // 1. 0-read duplicate input outpoint rejected as DuplicateOutpoint.
        let dup_tx = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![dummy_spend(0x11, 0), dummy_spend(0x11, 0)],
            reads: vec![],
            outputs: vec![payment_out.clone()],
        };
        assert_eq!(
            decode_lotus_tx(&raw_wire_unchecked(&dup_tx), testnet_chain_id()),
            Err(LotusError::DuplicateOutpoint)
        );

        // 2. [Spend, Coinbase] rejected as InvalidShape.
        let spend_then_coinbase = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![
                dummy_spend(0x11, 0),
                lotus_core::tx::Input {
                    prev_out: OutPoint {
                        txid: [0u8; 32],
                        index: 1,
                    },
                    sequence: LOTUS_SEQUENCE_FINAL,
                    auth: InputAuth::Coinbase { data: None },
                },
            ],
            reads: vec![],
            outputs: vec![payment_out.clone()],
        };
        assert_eq!(
            decode_lotus_tx(
                &raw_wire_unchecked(&spend_then_coinbase),
                testnet_chain_id()
            ),
            Err(LotusError::InvalidShape("invalid coinbase shape"))
        );

        // 3. Mint-only transaction rejected as InvalidShape.
        let mint_only = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![lotus_core::tx::Input {
                prev_out: OutPoint {
                    txid: [0x77; 32],
                    index: 0,
                },
                sequence: LOTUS_SEQUENCE_FINAL,
                auth: InputAuth::Mint {
                    witness: lotus_core::tx::BranchWitness {
                        script: vec![0x4e],
                        siblings: vec![],
                        args: vec![],
                    },
                },
            }],
            reads: vec![],
            outputs: vec![payment_out.clone()],
        };
        assert_eq!(
            decode_lotus_tx(&raw_wire_unchecked(&mint_only), testnet_chain_id()),
            Err(LotusError::InvalidShape(
                "ordinary transaction requires at least one spend input",
            ))
        );

        // 4. Zero-prev_txid mint rejected as MalformedInput.
        let zero_mint = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![
                dummy_spend(0x11, 0),
                lotus_core::tx::Input {
                    prev_out: OutPoint {
                        txid: [0u8; 32],
                        index: 0,
                    },
                    sequence: LOTUS_SEQUENCE_FINAL,
                    auth: InputAuth::Mint {
                        witness: lotus_core::tx::BranchWitness {
                            script: vec![0x4e],
                            siblings: vec![],
                            args: vec![],
                        },
                    },
                },
            ],
            reads: vec![],
            outputs: vec![payment_out],
        };
        assert_eq!(
            decode_lotus_tx(&raw_wire_unchecked(&zero_mint), testnet_chain_id()),
            Err(LotusError::MalformedInput("invalid mint pseudo-outpoint"))
        );
    }

    #[test]
    fn enforces_updated_consensus_caps_and_decodes_expired_spend_and_reads() {
        assert_eq!(LOTUS_MAX_OUTPUT_BRANCHES, 4);
        assert_eq!(LOTUS_MAX_OUTPUT_PATHS, 6);
        assert_eq!(LOTUS_MAX_SCRIPT_BYTES, 8_192);

        // 0x04 ExpiredSpend + 0x05 Read input decode cleanly.
        let read_op = OutPoint {
            txid: [0x55; 32],
            index: 3,
        };
        let tx = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![lotus_core::tx::Input {
                prev_out: OutPoint {
                    txid: [0x44; 32],
                    index: 0,
                },
                sequence: LOTUS_SEQUENCE_FINAL,
                auth: InputAuth::ExpiredSpend,
            }],
            reads: vec![read_op],
            outputs: vec![lotus_core::tx::Output::native_payment(1_000, [0x22; 32])],
        };
        let wire = tx.encode().unwrap();
        let decoded = decode_lotus_tx(&wire, testnet_chain_id()).unwrap();
        assert_eq!(decoded.inputs.len(), 1);
        assert_eq!(decoded.inputs[0].kind, LotusInputKind::ExpiredSpend);
        assert_eq!(decoded.reads, vec![read_op]);

        // Output with 5 branches (> 4 cap) rejected.
        let mut five_branch_wire = Vec::new();
        five_branch_wire.extend_from_slice(&LOTUS_VERSION.to_le_bytes());
        five_branch_wire.extend_from_slice(&0u64.to_le_bytes());
        five_branch_wire.extend_from_slice(&1u16.to_le_bytes());
        five_branch_wire.extend_from_slice(&1u16.to_le_bytes());
        dummy_spend(0x11, 0).encode_full(&mut five_branch_wire);
        five_branch_wire.push(OUTPUT_FLAG_IS_BURN);
        five_branch_wire.extend_from_slice(&1_000u64.to_le_bytes());
        five_branch_wire.push(5); // 5 branches > LOTUS_MAX_OUTPUT_BRANCHES (4)
        for i in 1u8..=5 {
            five_branch_wire.extend_from_slice(&[i; 32]);
        }
        five_branch_wire.push(0); // 0 paths
        assert!(decode_lotus_tx(&five_branch_wire, testnet_chain_id()).is_err());

        // Witness script of 8_193 bytes (> 8_192 cap) rejected.
        let oversized_script_tx = Transaction {
            version: LOTUS_VERSION,
            lock: 0,
            inputs: vec![lotus_core::tx::Input {
                prev_out: OutPoint {
                    txid: [0x11; 32],
                    index: 0,
                },
                sequence: LOTUS_SEQUENCE_FINAL,
                auth: InputAuth::Spend {
                    path_index: 0,
                    witnesses: vec![lotus_core::tx::BranchWitness {
                        script: vec![0x4e; LOTUS_MAX_SCRIPT_BYTES + 1],
                        siblings: vec![],
                        args: vec![],
                    }],
                },
            }],
            reads: vec![],
            outputs: vec![lotus_core::tx::Output::native_payment(1_000, [0x22; 32])],
        };
        assert_eq!(
            decode_lotus_tx(
                &raw_wire_unchecked(&oversized_script_tx),
                testnet_chain_id()
            ),
            Err(LotusError::InvalidCount)
        );
    }
}

#[cfg(test)]
#[path = "lotus_admission_tests.rs"]
mod admission_tests;
