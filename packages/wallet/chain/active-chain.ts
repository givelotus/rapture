/**
 * Compatibility re-export shim for shared protocol/messaging/wallet domain types.
 *
 * Canonical definitions live in `./protocol-types.ts`. This module is retained so that
 * SHA-256-frozen `packages/wallet/evm-identity.ts` (locked by `@frank/role-keys` CI) and
 * legacy downstream imports continue to resolve without modification.
 */
export * from './protocol-types'
