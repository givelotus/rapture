import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { formatBaseUnit } from '@frank/wallet/chain/base-unit'
import type { RelayEnrollmentPolicy } from '@frank/wallet/lotus/enrollment'
import { DEFAULT_INVITE_STARTER_COINS_ATOMS } from '../accounts/lotus-enrollment'
import { tryParseChainAmountAtomic } from './funded-invite'
import { resolveActiveLotusNetwork } from './own-address'

export const LOTUS_DECIMALS = 6

/**
 * Suggested starter coins for approving a group join request when no per-group
 * override is saved: `minEnrollmentBurnAtoms + DEFAULT_INVITE_STARTER_COINS_ATOMS`
 * (e.g. 10 + 5 = 15 XPI on mainnet).
 */
export function defaultJoinRequestFundAtoms(
  policy?: RelayEnrollmentPolicy | null,
): bigint {
  const minBurn =
    policy && policy.minEnrollmentBurnAtoms > 0n
      ? policy.minEnrollmentBurnAtoms
      : 0n
  return minBurn + DEFAULT_INVITE_STARTER_COINS_ATOMS
}

/**
 * Resolve the effective starter-coin amount in atoms for a group:
 * uses the persisted per-group override when valid, otherwise falls back to `defaultAtoms`.
 */
export function resolveGroupJoinFundAtoms(
  storedAtoms: string | undefined,
  defaultAtoms: bigint,
): bigint {
  if (typeof storedAtoms === 'string') {
    const trimmed = storedAtoms.trim()
    if (/^\d+$/.test(trimmed)) {
      return BigInt(trimmed)
    }
  }
  return defaultAtoms
}

/** Format Lotus atoms as a human-readable XPI decimal string (e.g. `"15"`, `"10.5"`). */
export function formatXpiAtoms(atoms: bigint): string {
  return formatBaseUnit(atoms < 0n ? 0n : atoms, LOTUS_DECIMALS)
}

/** Parse a user-entered non-negative XPI decimal string into atoms, or `null` if invalid. */
export function parseNonNegativeXpiAtoms(raw: string): bigint | null {
  const parsed = tryParseChainAmountAtomic(raw, LOTUS_DECIMALS)
  if (parsed === null || parsed < 0n) return null
  return parsed
}

/** Display ticker (`XPI`, `tXPI`, `rXPI`) for the active Lotus network. */
export function activeLotusUnit(): string {
  const network =
    typeof resolveActiveLotusNetwork === 'function'
      ? resolveActiveLotusNetwork()
      : 'lotus-mainnet'
  return (
    getChainRegistryEntry(network)?.unit ??
    (network === 'lotus-mainnet' ? 'XPI' : 'tXPI')
  )
}
