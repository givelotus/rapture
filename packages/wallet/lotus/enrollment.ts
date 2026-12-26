/**
 * Lotus v7 paid account enrollment burn builder & relay policy discovery.
 *
 * Matches `backend/cashweb/cashweb-registry/src/enrollment.rs` byte-for-byte:
 * - Commitment (`v1`):
 *     `BLAKE3("frank/lotus-account-enrollment/v1\0" || network || "\0" || subject_pubkey_33b)`
 * - Output: native Lotus v7 `IS_BURN` output (`flags = 0x02`, `paths = []`,
 *   `branches = [commitment]`, `value >= minEnrollmentBurnAtoms`)
 * - HTTP header: `x-lotus-enrollment-tx: <hex-encoded signed raw Lotus v7 tx>`
 * - Discovery: `GET /api/v1/relay/info` advertises `minEnrollmentBurnAtoms` and
 *   `lotusPaymentNetwork` when paid enrollment is enabled (`0` or absent means free).
 */
import { blake3 } from '@noble/hashes/blake3'

import { lotusCommitmentOutput } from './commitment'
import { toHex, type LotusOutputSpec } from './network'
import { type LotusWallet } from './wallet'

export const LOTUS_ACCOUNT_ENROLLMENT_DOMAIN =
  'frank/lotus-account-enrollment/v1'
export const LOTUS_ENROLLMENT_TX_HEADER = 'x-lotus-enrollment-tx'

const utf8 = new TextEncoder()

/** Paid account enrollment policy discovered from `GET /api/v1/relay/info`. */
export interface RelayEnrollmentPolicy {
  /** Minimum burn amount in Lotus atoms (`0n` when enrollment is free). */
  readonly minEnrollmentBurnAtoms: bigint
  /** Canonical Lotus payment network advertised by the relay (e.g. `lotus-mainnet`). */
  readonly lotusPaymentNetwork?: string
}

/**
 * Compute the 32-byte v1 Lotus account enrollment burn commitment:
 *   `BLAKE3("frank/lotus-account-enrollment/v1\0" || network || "\0" || subject_pubkey_33b)`
 */
export function computeEnrollmentBurnCommitment(
  network: string,
  compressedPubKey33: Uint8Array,
): Uint8Array {
  const cleanNetwork = network.trim()
  if (!cleanNetwork) {
    throw new RangeError('Enrollment commitment network must be non-empty')
  }
  if (
    !(compressedPubKey33 instanceof Uint8Array) ||
    compressedPubKey33.length !== 33 ||
    (compressedPubKey33[0] !== 0x02 && compressedPubKey33[0] !== 0x03)
  ) {
    throw new RangeError(
      'Enrollment commitment subject public key must be a 33-byte compressed secp256k1 key',
    )
  }

  const domainBytes = utf8.encode(LOTUS_ACCOUNT_ENROLLMENT_DOMAIN)
  const networkBytes = utf8.encode(cleanNetwork)
  const preimage = new Uint8Array(
    domainBytes.length +
      1 +
      networkBytes.length +
      1 +
      compressedPubKey33.length,
  )
  let offset = 0
  preimage.set(domainBytes, offset)
  offset += domainBytes.length
  preimage[offset++] = 0x00
  preimage.set(networkBytes, offset)
  offset += networkBytes.length
  preimage[offset++] = 0x00
  preimage.set(compressedPubKey33, offset)

  return blake3(preimage)
}

function parseNonNegativeAtoms(raw: unknown): bigint {
  if (typeof raw === 'bigint') return raw > 0n ? raw : 0n
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) return 0n
    return BigInt(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^[0-9]+$/.test(trimmed)) return 0n
    const parsed = BigInt(trimmed)
    return parsed > 0n ? parsed : 0n
  }
  return 0n
}

/**
 * Query `GET /api/v1/relay/info` for paid account enrollment terms.
 * Gracefully returns `{ minEnrollmentBurnAtoms: 0n }` if the relay is older,
 * omits the fields, or cannot be reached.
 */
export async function fetchRelayEnrollmentPolicy(
  relayBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RelayEnrollmentPolicy> {
  const base = relayBaseUrl.trim().replace(/\/+$/, '')
  if (!base) return { minEnrollmentBurnAtoms: 0n }
  try {
    const response = await fetchImpl(`${base}/api/v1/relay/info`, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'ngrok-skip-browser-warning': '1',
      },
    })
    if (!response.ok) return { minEnrollmentBurnAtoms: 0n }
    const data = (await response.json()) as Record<string, unknown> | null
    if (!data || typeof data !== 'object') {
      return { minEnrollmentBurnAtoms: 0n }
    }
    const minEnrollmentBurnAtoms = parseNonNegativeAtoms(
      data.minEnrollmentBurnAtoms,
    )
    const rawNetwork =
      typeof data.lotusPaymentNetwork === 'string'
        ? data.lotusPaymentNetwork.trim()
        : ''
    return {
      minEnrollmentBurnAtoms,
      ...(rawNetwork ? { lotusPaymentNetwork: rawNetwork } : {}),
    }
  } catch {
    return { minEnrollmentBurnAtoms: 0n }
  }
}

export interface BuildLotusEnrollmentBurnParams {
  readonly wallet: LotusWallet
  /** 33-byte compressed secp256k1 subject public key. */
  readonly subjectPubKey33: Uint8Array
  /** Burn amount in Lotus atoms (must be `> 0n`). */
  readonly burnAtoms: bigint
  /** Optional maximum network fee in atoms. */
  readonly maxFeeAtoms?: bigint
  /** Whether to broadcast immediately via Chronik (default `false`; relay verifies & broadcasts). */
  readonly broadcast?: boolean
  /** Skip pre-sync when chaining right after a claim sweep off local unconfirmed change. */
  readonly skipSync?: boolean
}

export interface LotusEnrollmentBurnResult {
  readonly network: string
  readonly txid: string
  readonly txhash: string
  readonly raw: string
  readonly rawBytes: Uint8Array
  readonly feeAtoms: bigint
  readonly commitment: Uint8Array
  readonly commitmentHex: string
  readonly burnAtoms: bigint
}

/**
 * Build and sign a native Lotus v7 `IS_BURN` account enrollment transaction carrying
 * `commitment = computeEnrollmentBurnCommitment(network, subjectPubKey33)` and
 * `value = burnAtoms`.
 */
export async function buildLotusEnrollmentBurn(
  params: BuildLotusEnrollmentBurnParams,
): Promise<LotusEnrollmentBurnResult> {
  if (params.burnAtoms <= 0n) {
    throw new RangeError(
      `Lotus enrollment burn ${params.burnAtoms} must be positive`,
    )
  }

  const network = params.wallet.chainIdentifier
  const commitment = computeEnrollmentBurnCommitment(
    network,
    params.subjectPubKey33,
  )
  const commitmentHex = toHex(commitment)

  const burnOutput: LotusOutputSpec = {
    ...lotusCommitmentOutput(commitment),
    value: params.burnAtoms,
  }

  const signed = await params.wallet.signCustomTransaction({
    outputs: [burnOutput],
    label: 'account-enrollment-burn',
    recordValue: params.burnAtoms,
    broadcast: params.broadcast ?? false,
    ...(params.maxFeeAtoms !== undefined ? { maxFee: params.maxFeeAtoms } : {}),
    ...(params.skipSync ? { skipSync: true } : {}),
  })

  return {
    network,
    txid: signed.txid,
    txhash: signed.txhash,
    raw: signed.raw,
    rawBytes: signed.rawBytes,
    feeAtoms: signed.fee,
    commitment,
    commitmentHex,
    burnAtoms: params.burnAtoms,
  }
}
