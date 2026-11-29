import { regtestProfile } from './lotus-v2-regtest.generated.js'
import { LOTUS_V2_ADDRESS_PREFIXES } from '../lotus-v2/address.js'
import type { LotusV2ChainDescriptor } from './types.js'

// Regtest is the only built-in profile. A host with a qualified testnet can
// bind the common v7 rules to the identity it selected from its registry.

const SPEC =
  'Lotus repository docs/lotus-v2/ (read 2026-11-19): decisions/encoding-and-signatures.md (P01), decisions/commitments-and-state.md (P02), addresses.md'

export const LOTUS_V2_REGTEST: LotusV2ChainDescriptor = Object.freeze({
  format: 'lotus-v2' as const,
  protocolId: 'lotus-v2-regtest',
  proxyFamily: 'bitcoin' as const,
  allowedProxyCapabilities: Object.freeze([
    'json-rpc' as const,
    'chronik' as const,
  ]),
  identityProbes: Object.freeze([
    Object.freeze({
      kind: 'operator-block-checkpoint' as const,
      capability: 'json-rpc' as const,
    }),
    Object.freeze({
      kind: 'operator-block-checkpoint' as const,
      capability: 'chronik' as const,
    }),
  ]),
  network: regtestProfile.network,
  chainId: regtestProfile.chainId,
  transactionVersion: regtestProfile.transactionVersion,
  hash: Object.freeze({
    kind: 'blake3-tagged' as const,
    tagPrefix: 'Lotus/v2/' as const,
  }),
  merkle: Object.freeze({
    kind: 'indexed-tagged' as const,
    oddRule: 'pad-zero' as const,
  }),
  address: Object.freeze({
    kind: 'lotus-v2-typed' as const,
    hrp: regtestProfile.hrp,
    checksumConstant: regtestProfile.checksumConstant,
    types: Object.freeze([0 as const, 1 as const]),
  }),
  signature: Object.freeze({
    kind: 'bip340-x-only' as const,
    modes: Object.freeze([0 as const, 1 as const, 2 as const]),
  }),
  sources: Object.freeze([
    SPEC,
    'Regtest ChainID is 32 zero bytes: addresses.md "Adding a network" (regtest chain_id 00..00) and lotusd kernel/chainparams.cpp V2_REGTEST_CHAIN_ID{}',
    'Checksum constant K["rxpi"] = 0x8172b45d63: addresses.md "Checksum"',
  ]),
})

/** Construct the payment codec's descriptor after the host has admitted a testnet profile. */
export function lotusV2TestnetDescriptor(id: string, chainId: string): LotusV2ChainDescriptor {
  if (typeof id !== 'string' || !/^lotus-v2-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)
      || id === LOTUS_V2_REGTEST.protocolId
      || typeof chainId !== 'string' || !/^[0-9a-f]{64}$/.test(chainId) || chainId === regtestProfile.chainId) {
    throw new Error('Select a distinct Lotus V2 testnet signing identity')
  }
  const hrp = 'txpi'
  const { network, checksumConstant } = LOTUS_V2_ADDRESS_PREFIXES[hrp]
  return Object.freeze({
    ...LOTUS_V2_REGTEST,
    protocolId: id,
    network,
    chainId,
    address: Object.freeze({ ...LOTUS_V2_REGTEST.address, hrp, checksumConstant }),
    sources: Object.freeze([SPEC, 'Host-selected Lotus V2 testnet profile']),
  })
}

export const LOTUS_V2_CHAINS: readonly LotusV2ChainDescriptor[] = Object.freeze(
  [LOTUS_V2_REGTEST],
)
