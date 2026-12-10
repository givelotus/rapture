# Burn-Based Paid Group Writes (`#1842`)

Status: normative specification for Lotus burn-based paid group writes and the optional direct-`PUT` relay admission stamp escape hatch.

## 1. Design Principles

1. **Protocol-level validity is an on-chain burn commitment only.**
   - Every Lotus paid group write is backed by a native Lotus v7 `IS_BURN` output committing to `(network, group_id, epoch, signing_digest)` with burned value `>= min_burn_atoms`.
   - Zero relay-specific origin or payment destination is baked into the burn commitment or burn transaction.
   - Any relay or client can independently verify the burn proof on-chain (or via Chronik) against its own configurable `min_burn_atoms` floor. Popular groups can be mirrored freely across relays with zero revenue-split disputes.
2. **Optional relay-level admission stamp (direct `PUT` escape hatch only).**
   - Completely separate from the protocol-level burn proof, a relay operator MAY optionally configure a relay-level admission stamp (`group_writes_stamp_payee_branch_root` + `group_writes_stamp_min_atoms`) for **direct `PUT`** submissions only.
   - This stamp is **off by default** (when `group_writes_stamp_payee_branch_root` is unset).
   - This stamp is **never required** when mirroring or ingesting already-burned writes from peer relays.
3. **Canonical chain identifiers only.**
   - `network` MUST be a canonical chain identifier from [`docs/protocol/chains/v1.json`](../chains/v1.json) (`lotus-testnet` or `lotus-regtest`; never non-canonical aliases).

## 2. Protocol-Level Burn Commitment

### 2.1 Commitment Preimage

```text
burn_commitment = SHA256(
    lp("frank/group-write-burn/v1")
 || lp(network)
 || group_id[32]
 || epoch_be[8]
 || signing_digest[32]
)
lp(x) = u16_be(len(x)) || x
```

Where:
- `"frank/group-write-burn/v1"` is the ASCII domain separator (`GROUP_WRITE_BURN_COMMITMENT_DOMAIN`).
- `network` is the canonical Lotus chain identifier (`lotus-testnet` or `lotus-regtest`).
- `group_id[32]` is the 32-byte group identifier.
- `epoch_be[8]` is the 64-bit big-endian epoch of the `GroupMessageEnvelope`.
- `signing_digest[32]` is `GroupMessageEnvelope::signing_digest` (`computeOuterWriteSigningHash`), which commits to `(group_id, epoch, nonce, SHA256(ciphertext))`.

Note: `host_origin` is deliberately excluded so the burn proof is portable across every hosting and mirroring relay.

### 2.2 Lotus v7 Burn Transaction Layout

A valid Lotus v7 group write burn transaction MUST:
- Decode strictly as a non-coinbase Lotus v7 transaction for `network`'s P01 `ChainID`, at most 128 KiB (`MAX_GROUP_PAYMENT_BYTES`), with no trailing bytes.
- Contain one or more native `IS_BURN` outputs (`flags == 0x02`, `paths == []`, no token, no state) whose `branches` equals `[burn_commitment]` (1 branch, 32 bytes).
- Burn a total across matching `IS_BURN` outputs of at least `min_burn_atoms` (and `> 0`, `<= LOTUS_MAX_MONEY`).
- Carry no relay-specific payee requirement.

### 2.3 Verification Rules (Direct `PUT` and Mirrored Ingestion)

Any hosting relay, mirror relay, or client verifies a burn proof by checking:
1. `payment.network == expected_network` (canonical chain ID).
2. Strict Lotus v7 decoding against `expected_network`'s `ChainID` and non-coinbase check.
3. At least one native `IS_BURN` output has `branches == [burn_commitment]` for `(network, group_id, epoch, signing_digest)`. Otherwise reject with `wrong_commitment`.
4. Total burned atoms across matching `IS_BURN` outputs `>= min_burn_atoms`. Otherwise reject with `underpaid`.
5. For direct `PUT` admission, the relay submits/checks the transaction via its verified Chronik upstream (`Accepted` or `AlreadyKnown` passes; mempool conflict -> `402 stale_nonce`; non-conflict refusal -> `503 payment_refused`; upstream unavailable -> `503 node_unavailable`).
6. Deduplication: each burn transaction (`txid`) and its first-input outpoint dedup key (`first_outpoint_dedup_key`) can fund at most one write in the store. Retries of an already-accepted envelope return its original receipt (`existing`) idempotently without re-checking or re-broadcasting.

## 3. Optional Relay-Level Admission Stamp (Direct `PUT` Only)

### 3.1 Separation from Protocol Burn

A relay operator MAY optionally configure a direct-`PUT` admission stamp in `[registry.lotus_payment]`:

```toml
[registry.lotus_payment]
network = "lotus-testnet"
group_writes_min_burn_atoms = 1000
# Optional escape hatch (off by default when omitted):
# group_writes_stamp_payee_branch_root = "<64-char hex 32-byte Lotus branch root>"
# group_writes_stamp_min_atoms = 546
```

- When `group_writes_stamp_payee_branch_root` is omitted, direct `PUT` requires **only** the protocol-level burn transaction (`payment`).
- When `group_writes_stamp_payee_branch_root` is configured, **direct `PUT`** submissions to `PUT /api/v1/groups/:group_id/messages` MUST ALSO attach `relay_stamp: { network, raw_transaction }`.
- **Mirrored ingestion** (syncing already-burned writes from upstream/peer relays) **NEVER** requires `relay_stamp`, even when the local relay has `group_writes_stamp_payee_branch_root` configured for direct `PUT`s.

### 3.2 Relay Stamp Commitment & Layout

```text
stamp_commitment = SHA256(
    lp("frank/group-write-relay-stamp/v1")
 || lp(network)
 || lp(host_origin)
 || group_id[32]
 || epoch_be[8]
 || signing_digest[32]
)
```

A valid direct-`PUT` relay admission stamp transaction MUST:
- Decode strictly as a non-coinbase Lotus v7 transaction for `network`'s `ChainID` (`<= 128 KiB`).
- Contain a spendable native output (`flags == 0x00`, `paths == [[0]]`, `branches == [payee_branch_root]`) with `value >= min_stamp_atoms`.
- Contain a native `IS_BURN` output (`flags == 0x02`, `paths == []`, `value >= 0`) with `branches == [stamp_commitment]`.
- Pass Chronik broadcast/admission before the write commits.

### 3.3 Wire & Policy Discovery

- **`GET /api/v1/groups/:group_id/write-policy`**: when `[registry.lotus_payment]` is enabled, includes `lotus_burn`:
  ```json
  {
    "network": "lotus-testnet",
    "min_burn_atoms": 1000,
    "relay_stamp": {
      "host_origin": "https://relay.example",
      "payee_branch_root": "...",
      "min_stamp_atoms": 546
    }
  }
  ```
  `relay_stamp` is omitted when the relay does not require a direct-`PUT` admission stamp.
- **`PUT /api/v1/groups/:group_id/messages`**:
  - `payment`: `{ network, raw_transaction }` — protocol-level burn transaction (required on every new write).
  - `relay_stamp`: `{ network, raw_transaction }` — optional direct-`PUT` relay admission stamp (required only when the hosting relay advertises `lotus_burn.relay_stamp`).
  - Missing required `relay_stamp` returns HTTP `402` with `error: "group_relay_stamp_required"`, `reason: "missing"`.
  - Invalid `relay_stamp` returns HTTP `402` with `error: "group_relay_stamp_invalid"` and the machine-readable `reason` (`wrong_network`, `malformed`, `wrong_commitment`, `wrong_payee`, `underpaid`).

## 4. Reference Implementations

- Rust verifier & runtime: `backend/cashweb/cashweb-registry/src/group_write_payment.rs`, `backend/cashweb/cashweb-registry/src/http/groups/payment.rs`, `backend/cashweb/cashweb-registry/src/http/groups.rs`
- Rust config: `backend/cashweb/cashweb-config/src/lib.rs` (`LotusPaymentConf`)
- TypeScript commitments & wire helpers: `packages/cashweb/groups/group-write-payment.ts`
- TypeScript Lotus wallet builders: `packages/wallet/lotus/group-write-payer.ts` (`buildLotusGroupWriteBurn`, `buildLotusGroupRelayStamp`)
