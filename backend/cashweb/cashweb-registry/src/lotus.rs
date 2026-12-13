//! Pure Rust Lotus (P01/P02) native version-7 transaction decoder, BLAKE3 TxID/TxHash
//! calculator, keyhash branch-root derivation, and relay payment/burn verifiers.
//!
//! Matches `@frank/nakamoto` Lotus encoding and Lotus P01 (`encoding-and-signatures.md`) / P02
//! (`commitments-and-state.md`) byte-for-byte:
//!
//! - `Tx = version:u32(7) || lock:u64 || input_count:u16 || output_count:u16 || Input[n] || Output[m]`
//! - Domain-tagged BLAKE3: `H_name(x) = BLAKE3("Lotus/v2/" || name || 0x00 || x)`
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
//! - `branches = Vec<[u8; 32]>` (one to four distinct 32-byte words)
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

use std::collections::HashSet;

use thiserror::Error;

use crate::evm_topic_verify::VoteDirection;

/// P01 native transaction version.
pub const LOTUS_VERSION: u32 = 7;
/// C06 hard cap on inputs per transaction.
pub const LOTUS_MAX_INPUTS: usize = 256;
/// C06 hard cap on outputs per transaction.
pub const LOTUS_MAX_OUTPUTS: usize = 256;
/// C09 hard cap on branch roots per output.
pub const LOTUS_MAX_OUTPUT_BRANCHES: usize = 4;
/// C09 hard cap on authorization paths per output.
pub const LOTUS_MAX_OUTPUT_PATHS: usize = 6;
/// C06 hard cap on coinbase data bytes.
pub const LOTUS_MAX_COINBASE_DATA: usize = 8_192;
/// `lotusd DefaultTxProfile` framing cap on witness script bytes.
pub const LOTUS_MAX_SCRIPT_BYTES: usize = 10_000;
/// `lotusd DefaultTxProfile` framing cap on witness argument count.
pub const LOTUS_MAX_ARGUMENTS: usize = 65_535;
/// `lotusd DefaultTxProfile` framing cap on individual witness argument bytes.
pub const LOTUS_MAX_ARGUMENT_BYTES: usize = 8_192;
/// `lotusd DefaultTxProfile` framing cap on branch membership proof depth.
pub const LOTUS_MAX_PROOF_DEPTH: usize = 64;
/// Default relay admission cap on raw Lotus v7 transaction size (128 KiB, matching EVM).
pub const LOTUS_MAX_TX_BYTES: usize = 128 * 1024;
/// C16a per-amount limit (`2^62` atoms).
pub const LOTUS_MAX_MONEY: u64 = 1u64 << 62;
/// Final input sequence disabling relative locks.
pub const LOTUS_SEQUENCE_FINAL: u32 = 0xffff_ffff;
/// Minimum dust output value in Lotus atoms.
pub const LOTUS_DUST_ATOMS: u64 = 546;

/// Output flag bit 0: output carries a 32-byte nonzero `token_id`.
pub const OUTPUT_FLAG_HAS_TOKEN: u8 = 0x01;
/// Output flag bit 1: provably unspendable burn / commitment output (`paths` MUST be empty).
pub const OUTPUT_FLAG_IS_BURN: u8 = 0x02;
/// Output flag bit 2: output carries a 32-byte nonzero `state_root`.
pub const OUTPUT_FLAG_HAS_STATE: u8 = 0x04;

/// Canonical chain ID for `lotus-regtest` (32 zero bytes).
pub const LOTUS_REGTEST_CHAIN_ID: [u8; 32] = [0u8; 32];

/// Canonical chain ID for `lotus-testnet` (commissioned testnet digest v1).
pub const LOTUS_TESTNET_CHAIN_ID: [u8; 32] = [
    0x5f, 0x5e, 0x90, 0x4c, 0xc5, 0xdf, 0xab, 0x62, 0xa8, 0xb6, 0x2e, 0xe2, 0x25, 0x51, 0xbc, 0xa0,
    0x2e, 0x47, 0xa6, 0xd9, 0x2d, 0x0d, 0xe1, 0xf7, 0x3c, 0x15, 0x0e, 0x90, 0x6b, 0xc3, 0x85, 0x1b,
];

/// Domain-tagged 32-byte marker placed as `branches[1]` on a Lotus v7 Forum `IS_BURN` output
/// to mark a Down-vote (`BLAKE3("frank/lotus-topic-vote/v1\0down")`).
pub fn lotus_topic_vote_down_tag() -> [u8; 32] {
    *blake3::hash(b"frank/lotus-topic-vote/v1\0down").as_bytes()
}

/// Return the 32-byte P01 `ChainID` for a supported canonical Lotus network identifier, or
/// `None` for any other network.
pub fn chain_id_for_network(network: &str) -> Option<[u8; 32]> {
    match network {
        "lotus-regtest" => Some(LOTUS_REGTEST_CHAIN_ID),
        "lotus-testnet" => Some(LOTUS_TESTNET_CHAIN_ID),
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

/// Compute P02 domain-tagged BLAKE3: `BLAKE3("Lotus/v2/" || name || 0x00 || payload)`.
pub fn tagged_hash(name: &str, payload: &[u8]) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"Lotus/v2/");
    hasher.update(name.as_bytes());
    hasher.update(&[0x00]);
    hasher.update(payload);
    *hasher.finalize().as_bytes()
}

/// Append a canonical shortest CompactSize encoding of `n` to `out`.
pub fn push_compact_size(out: &mut Vec<u8>, n: u64) {
    if n < 253 {
        out.push(n as u8);
    } else if n <= u16::MAX as u64 {
        out.push(0xfd);
        out.extend_from_slice(&(n as u16).to_le_bytes());
    } else if n <= u32::MAX as u64 {
        out.push(0xfe);
        out.extend_from_slice(&(n as u32).to_le_bytes());
    } else {
        out.push(0xff);
        out.extend_from_slice(&n.to_le_bytes());
    }
}

/// Encode `Bytes(x) = CS(len(x)) || x`.
pub fn length_prefixed(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len() + 9);
    push_compact_size(&mut out, bytes.len() as u64);
    out.extend_from_slice(bytes);
    out
}

/// P02 `IndexedTreeRoot`: empty -> `H_merkleidx(0x02)`; 1 leaf -> `leaves[0]`;
/// otherwise bottom-up layers `s = 0, 1, ...` of `H_merkleidx(0x01 || u16_le(s) || l || r)`,
/// padding odd layers on the right with 32 zero bytes.
pub fn indexed_tree_root(leaves: &[[u8; 32]]) -> [u8; 32] {
    if leaves.is_empty() {
        return tagged_hash("merkleidx", &[0x02]);
    }
    if leaves.len() == 1 {
        return leaves[0];
    }
    let mut layer = leaves.to_vec();
    let mut s: u16 = 0;
    let mut preimage = [0u8; 1 + 2 + 32 + 32];
    preimage[0] = 0x01;
    while layer.len() > 1 {
        if layer.len() % 2 == 1 {
            layer.push([0u8; 32]);
        }
        preimage[1..3].copy_from_slice(&s.to_le_bytes());
        let mut next = Vec::with_capacity(layer.len() / 2);
        for pair in layer.chunks_exact(2) {
            preimage[3..35].copy_from_slice(&pair[0]);
            preimage[35..67].copy_from_slice(&pair[1]);
            next.push(tagged_hash("merkleidx", &preimage));
        }
        layer = next;
        s = s.wrapping_add(1);
    }
    layer[0]
}

/// P02 `Leaf(script) = H_branch(0x00 || Bytes(script))`.
pub fn branch_leaf(script: &[u8]) -> [u8; 32] {
    let mut payload = Vec::with_capacity(1 + 9 + script.len());
    payload.push(0x00);
    push_compact_size(&mut payload, script.len() as u64);
    payload.extend_from_slice(script);
    tagged_hash("branch", &payload)
}

/// Type-1 keyhash payload: unkeyed `BLAKE3(x_only_pubkey)`.
pub fn keyhash(x_only_pubkey: &[u8; 32]) -> [u8; 32] {
    *blake3::hash(x_only_pubkey).as_bytes()
}

/// The 37-byte type-1 spending program: `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`.
pub fn keyhash_program(keyhash: &[u8; 32]) -> [u8; 37] {
    let mut program = [0u8; 37];
    program[0] = 0x7a; // OP_DUP
    program[1] = 0xba; // OP_BLAKE3
    program[2] = 0x20; // PUSH32
    program[3..35].copy_from_slice(keyhash);
    program[35] = 0x92; // OP_EQUALVERIFY
    program[36] = 0xbb; // OP_CHECKSIG
    program
}

/// Derive the 32-byte keyhash branch root from a 32-byte BIP340 x-only public key.
pub fn keyhash_branch_root(x_only_pubkey: &[u8; 32]) -> [u8; 32] {
    let program = keyhash_program(&keyhash(x_only_pubkey));
    branch_leaf(&program)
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
        /// Selected path index in `0..LOTUS_MAX_OUTPUT_PATHS`.
        path_index: u8,
        /// Between one and four positional branch witnesses.
        witness_count: usize,
    },
    /// Coinbase input (`flags = 0x02`).
    Coinbase {
        /// Optional opaque coinbase data (`1..=8192` bytes when present).
        data_len: Option<usize>,
    },
    /// Token mint input (`flags = 0x03`).
    Mint,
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
    /// One to four distinct 32-byte branch roots.
    pub branches: Vec<[u8; 32]>,
    /// Strictly ordered authorization paths, empty for a burn and one to six otherwise.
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
    /// One to four committed 32-byte words.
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
    /// Decoded inputs (`1..=256`).
    pub inputs: Vec<LotusInput>,
    /// Decoded outputs (`0..=256`).
    pub outputs: Vec<LotusOutput>,
}

impl DecodedLotusTx {
    /// Whether this transaction is a coinbase transaction.
    pub fn is_coinbase(&self) -> bool {
        matches!(
            self.inputs.first().map(|i| &i.kind),
            Some(LotusInputKind::Coinbase { .. })
        )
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
    let mut reader = Reader::new(raw);
    let version = reader.read_u32_le("version")?;
    if version != LOTUS_VERSION {
        return Err(LotusError::UnsupportedVersion(version));
    }
    let lock_word = reader.read_u64_le("lock")?;
    let lock_kind = (lock_word & 0xff) as u8;
    let lock_value = lock_word >> 8;
    if lock_kind > 2 || (lock_kind == 0 && lock_value != 0) {
        return Err(LotusError::InvalidLock);
    }
    let input_count = reader.read_u16_le("input_count")? as usize;
    let output_count = reader.read_u16_le("output_count")? as usize;
    if input_count == 0 || input_count > LOTUS_MAX_INPUTS || output_count > LOTUS_MAX_OUTPUTS {
        return Err(LotusError::InvalidCount);
    }
    let header_core = &raw[..16];

    let mut inputs = Vec::with_capacity(input_count);
    let mut input_core_leaves = Vec::with_capacity(input_count);
    let mut input_full_leaves = Vec::with_capacity(input_count);
    let mut seen_outpoints = HashSet::with_capacity(input_count);

    for _ in 0..input_count {
        let input_start = reader.pos;
        let (input, core_bytes) = read_input(&mut reader)?;
        let input_end = reader.pos;
        let full_bytes = &raw[input_start..input_end];

        let outpoint_key = match input.kind {
            LotusInputKind::Mint => (input.prev_txid, 0u32),
            _ => (input.prev_txid, input.prev_index),
        };
        if !seen_outpoints.insert(outpoint_key) {
            return Err(LotusError::DuplicateOutpoint);
        }

        input_core_leaves.push(tagged_hash("inputcore", &core_bytes));
        input_full_leaves.push(tagged_hash("inputfull", full_bytes));
        inputs.push(input);
    }

    let mut outputs = Vec::with_capacity(output_count);
    let mut output_leaves = Vec::with_capacity(output_count);
    for vout in 0..output_count {
        let out_start = reader.pos;
        let output = read_output(&mut reader, vout as u32)?;
        let out_end = reader.pos;
        let out_bytes = &raw[out_start..out_end];
        output_leaves.push(tagged_hash("output", &length_prefixed(out_bytes)));
        outputs.push(output);
    }

    if reader.remaining() != 0 {
        return Err(LotusError::TrailingBytes(reader.remaining()));
    }

    // Validate coinbase vs ordinary transaction shape (P01).
    let has_coinbase = inputs
        .iter()
        .any(|i| matches!(i.kind, LotusInputKind::Coinbase { .. }));
    if has_coinbase {
        if inputs.len() != 1
            || lock_kind != 0
            || outputs.is_empty()
            || outputs
                .iter()
                .any(|o| (o.flags & (OUTPUT_FLAG_HAS_TOKEN | OUTPUT_FLAG_HAS_STATE)) != 0)
        {
            return Err(LotusError::InvalidShape("invalid coinbase shape"));
        }
    } else if !inputs
        .iter()
        .any(|i| matches!(i.kind, LotusInputKind::Spend { .. }))
    {
        return Err(LotusError::InvalidShape(
            "ordinary transaction requires at least one spend input",
        ));
    }

    let inputs_root = indexed_tree_root(&input_core_leaves);
    let full_inputs_root = indexed_tree_root(&input_full_leaves);
    let outputs_root = indexed_tree_root(&output_leaves);

    let mut preimage = [0u8; 112];
    preimage[0..32].copy_from_slice(&chain_id);
    preimage[32..48].copy_from_slice(header_core);
    preimage[48..80].copy_from_slice(&inputs_root);
    preimage[80..112].copy_from_slice(&outputs_root);
    let txid = tagged_hash("txid", &preimage);

    preimage[48..80].copy_from_slice(&full_inputs_root);
    let txhash = tagged_hash("txhash", &preimage);

    Ok(DecodedLotusTx {
        chain_id,
        txid,
        txhash,
        lock_kind,
        lock_value,
        inputs,
        outputs,
    })
}

fn valid_spend_sequence(sequence: u32) -> bool {
    sequence == LOTUS_SEQUENCE_FINAL || (sequence & !0x0040_ffff) == 0
}

fn read_input(reader: &mut Reader<'_>) -> Result<(LotusInput, Vec<u8>), LotusError> {
    let prefix_start = reader.pos;
    let prev_txid = reader.read_h32("prev_txid")?;
    let prev_index = reader.read_u32_le("prev_index")?;
    let sequence = reader.read_u32_le("sequence")?;
    let flags = reader.read_u8("input_flags")?;
    let prefix_end = reader.pos;

    let mut core = Vec::with_capacity(64);
    core.extend_from_slice(&reader.buf[prefix_start..prefix_end]);

    match flags {
        0x01 => {
            if !valid_spend_sequence(sequence) {
                return Err(LotusError::MalformedInput("invalid spend sequence bits"));
            }
            let path_index_start = reader.pos;
            let path_index = reader.read_count(LOTUS_MAX_OUTPUT_PATHS - 1, "path_index")? as u8;
            let witness_count = reader.read_count(LOTUS_MAX_OUTPUT_BRANCHES, "witness_count")?;
            if witness_count == 0 {
                return Err(LotusError::MalformedInput(
                    "spend input requires at least one witness",
                ));
            }
            core.extend_from_slice(&reader.buf[path_index_start..reader.pos]);
            for _ in 0..witness_count {
                read_witness(reader, &mut core)?;
            }
            Ok((
                LotusInput {
                    prev_txid,
                    prev_index,
                    sequence,
                    kind: LotusInputKind::Spend {
                        path_index,
                        witness_count,
                    },
                },
                core,
            ))
        }
        0x02 => {
            if sequence != LOTUS_SEQUENCE_FINAL {
                return Err(LotusError::MalformedInput(
                    "coinbase sequence must be 0xffffffff",
                ));
            }
            let data_start = reader.pos;
            let count = reader.read_count(1, "coinbase_count")?;
            let data_len = if count == 1 {
                let data = reader.read_bytes_prefixed(LOTUS_MAX_COINBASE_DATA, "coinbase_data")?;
                if data.is_empty() {
                    return Err(LotusError::MalformedInput(
                        "present coinbase data must be non-empty",
                    ));
                }
                Some(data.len())
            } else {
                None
            };
            core.extend_from_slice(&reader.buf[data_start..reader.pos]);
            Ok((
                LotusInput {
                    prev_txid,
                    prev_index,
                    sequence,
                    kind: LotusInputKind::Coinbase { data_len },
                },
                core,
            ))
        }
        0x03 => {
            if prev_txid == [0u8; 32] || prev_index != 0 || sequence != LOTUS_SEQUENCE_FINAL {
                return Err(LotusError::MalformedInput("invalid mint pseudo-outpoint"));
            }
            read_witness(reader, &mut core)?;
            Ok((
                LotusInput {
                    prev_txid,
                    prev_index,
                    sequence,
                    kind: LotusInputKind::Mint,
                },
                core,
            ))
        }
        other => Err(LotusError::InvalidInputFlags(other)),
    }
}

fn read_witness(reader: &mut Reader<'_>, core_out: &mut Vec<u8>) -> Result<(), LotusError> {
    let core_start = reader.pos;
    let _script = reader.read_bytes_prefixed(LOTUS_MAX_SCRIPT_BYTES, "witness_script")?;
    let sibling_count = reader.read_count(LOTUS_MAX_PROOF_DEPTH, "sibling_count")?;
    for _ in 0..sibling_count {
        let _ = reader.read_h32("witness_sibling")?;
    }
    // CoreWitness = Bytes(script) || Vec(h32 sibling) (omits Vec(Bytes(arg))).
    core_out.extend_from_slice(&reader.buf[core_start..reader.pos]);

    let arg_count = reader.read_count(LOTUS_MAX_ARGUMENTS, "argument_count")?;
    for _ in 0..arg_count {
        let _arg = reader.read_bytes_prefixed(LOTUS_MAX_ARGUMENT_BYTES, "witness_argument")?;
    }
    Ok(())
}

fn read_output(reader: &mut Reader<'_>, vout: u32) -> Result<LotusOutput, LotusError> {
    let flags = reader.read_u8("output_flags")?;
    if (flags & 0xf8) != 0 || (flags & (OUTPUT_FLAG_IS_BURN | OUTPUT_FLAG_HAS_STATE)) == 0x06 {
        return Err(LotusError::MalformedOutput("invalid output flags"));
    }
    let value = reader.read_u64_le("output_value")?;
    if value > LOTUS_MAX_MONEY {
        return Err(LotusError::MalformedOutput("value exceeds MAX_MONEY"));
    }
    let token_id = if (flags & OUTPUT_FLAG_HAS_TOKEN) != 0 {
        let id = reader.read_h32("output_token_id")?;
        if id == [0u8; 32] {
            return Err(LotusError::MalformedOutput("zero token_id"));
        }
        Some(id)
    } else {
        None
    };
    let state_root = if (flags & OUTPUT_FLAG_HAS_STATE) != 0 {
        let root = reader.read_h32("output_state_root")?;
        if root == [0u8; 32] {
            return Err(LotusError::MalformedOutput("zero state_root"));
        }
        Some(root)
    } else {
        None
    };

    let branch_count = reader.read_count(LOTUS_MAX_OUTPUT_BRANCHES, "branch_count")?;
    if branch_count == 0 {
        return Err(LotusError::MalformedOutput("branch_count must be >= 1"));
    }
    let mut branches = Vec::with_capacity(branch_count);
    for _ in 0..branch_count {
        let branch = reader.read_h32("output_branch")?;
        if branches.iter().any(|existing| existing == &branch) {
            return Err(LotusError::MalformedOutput("duplicate branch root"));
        }
        branches.push(branch);
    }

    let path_count = reader.read_count(LOTUS_MAX_OUTPUT_PATHS, "path_count")?;
    let is_burn = (flags & OUTPUT_FLAG_IS_BURN) != 0;
    if is_burn {
        if path_count != 0 {
            return Err(LotusError::MalformedOutput(
                "IS_BURN output must have path_count == 0",
            ));
        }
    } else if path_count == 0 {
        return Err(LotusError::MalformedOutput(
            "spendable output must have path_count >= 1",
        ));
    }

    let mut paths: Vec<Vec<u8>> = Vec::with_capacity(path_count);
    for p in 0..path_count {
        let path_len = reader.read_count(branch_count, "path_len")?;
        if path_len == 0 {
            return Err(LotusError::MalformedOutput("empty authorization path"));
        }
        let mut path = Vec::with_capacity(path_len);
        for i in 0..path_len {
            let idx = reader.read_count(branch_count - 1, "path_branch_index")? as u8;
            if i > 0 && path[i - 1] >= idx {
                return Err(LotusError::MalformedOutput(
                    "path indices must be strictly increasing",
                ));
            }
            path.push(idx);
        }
        if p > 0 && paths[p - 1] >= path {
            return Err(LotusError::MalformedOutput(
                "paths must be strictly lexicographically increasing",
            ));
        }
        paths.push(path);
    }

    Ok(LotusOutput {
        vout,
        flags,
        value,
        token_id,
        state_root,
        branches,
        paths,
    })
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn read_exact(&mut self, len: usize, what: &'static str) -> Result<&'a [u8], LotusError> {
        let end = self
            .pos
            .checked_add(len)
            .ok_or(LotusError::Truncated(what))?;
        if end > self.buf.len() {
            return Err(LotusError::Truncated(what));
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_u8(&mut self, what: &'static str) -> Result<u8, LotusError> {
        Ok(self.read_exact(1, what)?[0])
    }

    fn read_u16_le(&mut self, what: &'static str) -> Result<u16, LotusError> {
        let bytes = self.read_exact(2, what)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    fn read_u32_le(&mut self, what: &'static str) -> Result<u32, LotusError> {
        let bytes = self.read_exact(4, what)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    fn read_u64_le(&mut self, what: &'static str) -> Result<u64, LotusError> {
        let bytes = self.read_exact(8, what)?;
        Ok(u64::from_le_bytes(bytes.try_into().expect("8 bytes")))
    }

    fn read_h32(&mut self, what: &'static str) -> Result<[u8; 32], LotusError> {
        let bytes = self.read_exact(32, what)?;
        Ok(bytes.try_into().expect("32 bytes"))
    }

    /// Strict shortest CompactSize reader (C04).
    fn read_compact_size(&mut self, what: &'static str) -> Result<u64, LotusError> {
        let first = self.read_u8(what)?;
        match first {
            0..=252 => Ok(first as u64),
            0xfd => {
                let v = self.read_u16_le(what)? as u64;
                if v < 253 {
                    return Err(LotusError::NonCanonicalVarint);
                }
                Ok(v)
            }
            0xfe => {
                let v = self.read_u32_le(what)? as u64;
                if v <= u16::MAX as u64 {
                    return Err(LotusError::NonCanonicalVarint);
                }
                Ok(v)
            }
            0xff => {
                let v = self.read_u64_le(what)?;
                if v <= u32::MAX as u64 {
                    return Err(LotusError::NonCanonicalVarint);
                }
                Ok(v)
            }
        }
    }

    fn read_count(&mut self, cap: usize, what: &'static str) -> Result<usize, LotusError> {
        let v = self.read_compact_size(what)?;
        if v > cap as u64 {
            return Err(LotusError::InvalidCount);
        }
        Ok(v as usize)
    }

    fn read_bytes_prefixed(
        &mut self,
        cap: usize,
        what: &'static str,
    ) -> Result<&'a [u8], LotusError> {
        let len = self.read_count(cap, what)?;
        self.read_exact(len, what)
    }
}

/// Minimal Lotus v7 transaction builder for tests (and deterministic fixture construction).
#[cfg(test)]
pub(crate) mod test_builder {
    use super::*;

    /// Build a valid ordinary Lotus v7 transaction with one spend input and the given outputs.
    pub(crate) fn build_v7_tx(
        prev_txid: [u8; 32],
        prev_index: u32,
        outputs: &[TestOutput],
    ) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&LOTUS_VERSION.to_le_bytes());
        out.extend_from_slice(&0u64.to_le_bytes()); // lock = 0
        out.extend_from_slice(&1u16.to_le_bytes()); // input_count = 1
        out.extend_from_slice(&(outputs.len() as u16).to_le_bytes());

        // Single spend input with a dummy 37-byte keyhash script and 64B+32B witness args.
        out.extend_from_slice(&prev_txid);
        out.extend_from_slice(&prev_index.to_le_bytes());
        out.extend_from_slice(&LOTUS_SEQUENCE_FINAL.to_le_bytes());
        out.push(0x01); // flags = spend
        push_compact_size(&mut out, 0); // path_index = 0
        push_compact_size(&mut out, 1); // witness_count = 1
        let script = keyhash_program(&[0x11; 32]);
        push_compact_size(&mut out, script.len() as u64);
        out.extend_from_slice(&script);
        push_compact_size(&mut out, 0); // siblings = []
        push_compact_size(&mut out, 2); // args = [sig(64), pubkey(32)]
        push_compact_size(&mut out, 64);
        out.extend_from_slice(&[0x42; 64]);
        push_compact_size(&mut out, 32);
        out.extend_from_slice(&[0x24; 32]);

        for o in outputs {
            match o {
                TestOutput::SpendableNative { value, branch_root } => {
                    out.push(0x00);
                    out.extend_from_slice(&value.to_le_bytes());
                    push_compact_size(&mut out, 1);
                    out.extend_from_slice(branch_root);
                    push_compact_size(&mut out, 1);
                    push_compact_size(&mut out, 1);
                    push_compact_size(&mut out, 0);
                }
                TestOutput::NativeBurn { value, branches } => {
                    out.push(OUTPUT_FLAG_IS_BURN);
                    out.extend_from_slice(&value.to_le_bytes());
                    push_compact_size(&mut out, branches.len() as u64);
                    for b in branches {
                        out.extend_from_slice(b);
                    }
                    push_compact_size(&mut out, 0); // paths = []
                }
            }
        }
        out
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
    fn enforces_the_output_branch_and_path_bounds() {
        let paths: [&[u8]; 7] = [
            &[0], &[0, 1], &[0, 1, 2], &[0, 1, 2, 3], &[0, 1, 3], &[0, 2], &[0, 3],
        ];
        let output = |branches: u8, path_count: usize| {
            let mut wire = vec![0; 9]; // flag and amount
            wire.push(branches);
            for branch in 1..=branches {
                wire.extend([branch; 32]);
            }
            wire.push(path_count as u8);
            for path in &paths[..path_count] {
                wire.push(path.len() as u8);
                wire.extend_from_slice(path);
            }
            wire
        };
        assert!(read_output(&mut Reader::new(&output(4, 6)), 0).is_ok());
        assert!(matches!(
            read_output(&mut Reader::new(&output(5, 6)), 0),
            Err(LotusError::InvalidCount)
        ));
        assert!(matches!(
            read_output(&mut Reader::new(&output(4, 7)), 0),
            Err(LotusError::InvalidCount)
        ));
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
            hex!("84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb")
        );

        let mut compressed = [0u8; 33];
        compressed[0] = 0x02;
        compressed[1..].copy_from_slice(&x_only);
        assert_eq!(
            keyhash_branch_root_from_compressed(&compressed).unwrap(),
            hex!("84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb")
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
            "0010270000000000000184f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb010100",
            "02881300000000000001111111111111111111111111111111111111111111111111111111111111111100",
        ))
        .unwrap();
        let testnet = decode_lotus_tx_for_network(&raw, "lotus-testnet").unwrap();
        assert_eq!(
            testnet.txid,
            hex!("fd4dc3315f0e2aa7b172d9fd91ba4f1df1d62e5998c41a285c37defca3aa8470")
        );
        assert_eq!(
            testnet.txhash,
            hex!("77e72ad570542afb80aa02cb72b46e7ce68b465221db776e30de74af172d1e94")
        );
        assert_eq!(testnet.outputs.len(), 2);
        let spend = testnet.spendable_native_outputs().collect::<Vec<_>>();
        assert_eq!(spend.len(), 1);
        assert_eq!(spend[0].vout, 0);
        assert_eq!(spend[0].value_atoms, 10_000);
        assert_eq!(
            spend[0].branch_root,
            hex!("84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb")
        );
        let burns = testnet.native_burn_outputs().collect::<Vec<_>>();
        assert_eq!(burns.len(), 1);
        assert_eq!(burns[0].vout, 1);
        assert_eq!(burns[0].value_atoms, 5_000);
        assert_eq!(burns[0].branches, &[[0x11; 32]]);

        let regtest = decode_lotus_tx_for_network(&raw, "lotus-regtest").unwrap();
        assert_eq!(
            regtest.txid,
            hex!("757c77de129af760292465c1ecfd5ae08ce68f3f3f1900c48cdd29eb6c41efa2")
        );
        assert_eq!(
            regtest.txhash,
            hex!("f8da77df3de416d2a6b3fb970631233687cec8efc920ec7c9c295ce925e2a84f")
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
            "00e8030000000000000184f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb010100",
            "00d007000000000000012222222222222222222222222222222222222222222222222222222222222222010100",
            "02b80b00000000000001333333333333333333333333333333333333333333333333333333333333333300",
        ))
        .unwrap();
        let decoded = decode_lotus_tx_for_network(&raw3, "lotus-testnet").unwrap();
        assert_eq!(decoded.lock_kind, 1);
        assert_eq!(decoded.lock_value, 42);
        assert_eq!(
            decoded.txid,
            hex!("2560d8f05eab2208d4ef9702249dc90d184ab6a19da1a79f6707812d4682badf")
        );
        assert_eq!(
            decoded.txhash,
            hex!("92409d58bf364bd13ee0e87dad5349b8182f0f5f1d3fee44f3435abce407ac8b")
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
                "00405489000000000001a88cef369f758aec3e594eaa4e8d08c9f12ef3f11bea972ec53a416a148f0605010100",
            ))
            .unwrap(),
        );
        let decoded = decode_lotus_tx(&raw, LOTUS_REGTEST_CHAIN_ID).unwrap();
        assert_eq!(
            decoded.txid,
            hex!("3aa542c01ec4dc328791cf2dd5155108ccbac14650ef0b2b5f88acda62aeb657")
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
        assert!(decode_lotus_tx(&valid, LOTUS_TESTNET_CHAIN_ID).is_ok());

        // Trailing byte rejected.
        let mut trailing = valid.clone();
        trailing.push(0x00);
        assert_eq!(
            decode_lotus_tx(&trailing, LOTUS_TESTNET_CHAIN_ID),
            Err(LotusError::TrailingBytes(1))
        );

        // Wrong version rejected.
        let mut wrong_ver = valid.clone();
        wrong_ver[0] = 2;
        assert_eq!(
            decode_lotus_tx(&wrong_ver, LOTUS_TESTNET_CHAIN_ID),
            Err(LotusError::UnsupportedVersion(2))
        );

        // Oversized rejected.
        assert_eq!(
            decode_lotus_tx_with_limit(&valid, LOTUS_TESTNET_CHAIN_ID, valid.len() - 1),
            Err(LotusError::Oversized {
                actual: valid.len(),
                max: valid.len() - 1,
            })
        );

        // Non-canonical CompactSize (0xfd 0x00 0x00 for path_index = 0) rejected.
        // Offset 16 (header) + 32 (prev_txid) + 4 (prev_index) + 4 (seq) + 1 (flags) = 57.
        valid.splice(57..58, [0xfd, 0x00, 0x00]);
        assert_eq!(
            decode_lotus_tx(&valid, LOTUS_TESTNET_CHAIN_ID),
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
        let decoded_up = decode_lotus_tx(&up_tx, LOTUS_TESTNET_CHAIN_ID).unwrap();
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
        let decoded_down = decode_lotus_tx(&down_tx, LOTUS_TESTNET_CHAIN_ID).unwrap();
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
        let decoded_multi = decode_lotus_tx(&multi_tx, LOTUS_TESTNET_CHAIN_ID).unwrap();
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
        let decoded_bypass = decode_lotus_tx(&bypass_tx, LOTUS_TESTNET_CHAIN_ID).unwrap();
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
            decode_lotus_tx(&raw_state_burn, LOTUS_TESTNET_CHAIN_ID),
            Err(LotusError::MalformedOutput("invalid output flags"))
        );
    }
}

#[cfg(test)]
#[path = "lotus_admission_tests.rs"]
mod admission_tests;
