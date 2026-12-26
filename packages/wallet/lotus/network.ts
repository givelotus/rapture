/**
 * The wallet's boundary to the Lotus chain objects in `@frank/nakamoto`.
 *
 * Nakamoto owns every Lotus byte: addresses, the keyhash template, v7 framing, TxID and
 * BIP340 signing. This module adds only what is the wallet's: hex at the
 * storage and indexer boundaries, the supported-network boundary, and the node's JSON-RPC
 * id order. The commissioned testnet has a distinct signing identity from regtest.
 *
 * Hex conventions: a transaction id here is the BLAKE3 output in wire order, as the node's
 * Chronik `/v2/*` routes print it. The older regtest node's JSON-RPC prints ids byte-reversed (Bitcoin
 * display order; a node bug, see {@link LOTUS_RPC_REVERSES_HASHES}) and so do the legacy
 * Chronik routes; convert with {@link rpcTxid} and {@link legacyChronikTxid} only at those
 * boundaries.
 */
import { reverseHex32 } from '@givelotus/chronik-client'
import {
  defaultLotusTransactionSigner,
  keyhashTransactionSize,
  LOTUS_MAINNET as SDK_LOTUS_MAINNET,
  LOTUS_REGTEST as SDK_LOTUS_REGTEST,
  LOTUS_TESTNET as SDK_LOTUS_TESTNET,
  LotusUnsupportedNetworkError,
  type KeyhashSpend,
  type LotusChainDescriptor as WalletLotusChainDescriptor,
  type LotusOutputSpec,
  type NativeBurnOutput,
  type NativeOutput,
  type SignedNativeTransaction,
} from '@givelotus/lotus-wallet'

import { privateKeyFromSecretBytes, publicFromPrivate } from '@frank/nakamoto'
import {
  blake3Hash,
  decodeLotusAddress,
  decodeLotusPaymentCodeAddress,
  encodeLotusKeyhashAddress,
  LOTUS_ADDRESS_PREFIXES,
  LOTUS_MAX_MONEY,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  lotusBranchLeaf,
  lotusKeyhash,
  lotusKeyhashTemplate,
  lotusMoneyRange,
  lotusTemplatePaymentSize,
  type LotusChainDescriptor,
  type LotusOutput,
} from '@frank/nakamoto/lotus'
import type { LotusPaymentCode } from '@frank/nakamoto/lotus'
import { getChainRegistryEntry } from '../chain/chains-registry'

export {
  keyhashTransactionSize,
  LotusUnsupportedNetworkError,
  type KeyhashSpend,
  type LotusOutputSpec,
  type NativeBurnOutput,
  type NativeOutput,
  type SignedNativeTransaction,
}

export type LotusNetwork = 'mainnet' | 'testnet' | 'regtest'

/** Accepts either a short Lotus network tag (`mainnet`) or canonical chain identifier (`lotus-mainnet`). */
export type LotusNetworkName =
  LotusNetwork | 'lotus-mainnet' | 'lotus-testnet' | 'lotus-regtest'

/** Boundary check for any network value that reaches the wallet from outside it. */
export function requireLotusNetwork(network: string): LotusNetwork {
  if (network !== 'mainnet' && network !== 'testnet' && network !== 'regtest')
    throw new LotusUnsupportedNetworkError(network)
  return network
}

/** Normalize a short Lotus network tag or canonical `lotus-*` chain identifier to `LotusNetwork`. */
export function normalizeLotusNetwork(network: string): LotusNetwork {
  if (network === 'lotus-mainnet') return 'mainnet'
  if (network === 'lotus-testnet') return 'testnet'
  if (network === 'lotus-regtest') return 'regtest'
  return requireLotusNetwork(network)
}

/** The pinned genesis in digest (wire) order for the Chronik status binding and payment codes. */
export function lotusTestnetGenesis(): string {
  return lotusChain('testnet').genesisHash
}

function configuredTestnetChain(): LotusChainDescriptor {
  const entry = getChainRegistryEntry(LOTUS_TESTNET.protocolId)
  if (!entry?.lotusSigningChainId)
    throw new Error(
      'The chain registry does not pin the Lotus testnet signing chain ID',
    )
  const identityProbes = Object.freeze(
    entry.identityProbes.filter(probe => probe.kind === 'block-hash'),
  )
  const genesis = identityProbes.find(
    probe => probe.capability === 'chronik' && probe.height === 0,
  )
  if (!genesis)
    throw new Error(
      'The chain registry does not pin the Lotus testnet genesis block',
    )
  // The registry's legacy block probe uses display order. Signing uses the native digest order.
  return Object.freeze({
    ...LOTUS_TESTNET,
    chainId: entry.lotusSigningChainId,
    genesisHash: toHex(fromHex(genesis.expected.toLowerCase(), 32).reverse()),
    allowedProxyCapabilities: entry.allowedProxyCapabilities,
    identityProbes,
  })
}

function configuredMainnetChain(): LotusChainDescriptor {
  const entry = getChainRegistryEntry('lotus-mainnet')
  if (!entry?.lotusSigningChainId)
    throw new Error(
      'The chain registry does not pin the Lotus mainnet signing chain ID',
    )
  const identityProbes = Object.freeze(
    entry.identityProbes.filter(probe => probe.kind === 'block-hash'),
  )
  const genesis = identityProbes.find(
    probe => probe.capability === 'chronik' && probe.height === 0,
  )
  if (!genesis)
    throw new Error(
      'The chain registry does not pin the Lotus mainnet genesis block',
    )
  // The registry's legacy block probe uses display order. Signing uses the native digest order.
  return Object.freeze({
    ...LOTUS_TESTNET,
    protocolId: 'lotus-mainnet',
    network: 'mainnet' as const,
    chainId: entry.lotusSigningChainId,
    genesisHash: toHex(fromHex(genesis.expected.toLowerCase(), 32).reverse()),
    allowedProxyCapabilities: entry.allowedProxyCapabilities,
    identityProbes,
    address: Object.freeze({
      ...LOTUS_TESTNET.address,
      hrp: 'xpi' as const,
      checksumConstant: LOTUS_ADDRESS_PREFIXES.xpi.checksumConstant,
    }),
  })
}

let mainnetChain: LotusChainDescriptor | undefined
let testnetChain: LotusChainDescriptor | undefined

/** The nakamoto descriptor of a network the wallet supports. */
export function lotusChain(network: LotusNetwork): LotusChainDescriptor {
  requireLotusNetwork(network)
  if (network === 'regtest') return LOTUS_REGTEST
  if (network === 'mainnet') {
    mainnetChain ??= configuredMainnetChain()
    return mainnetChain
  }
  testnetChain ??= configuredTestnetChain()
  return testnetChain
}

export interface LotusChainBinding {
  readonly chainId: string
  readonly genesis: string
}

export function lotusChainBinding(
  chain: LotusChainDescriptor,
): LotusChainBinding {
  return { chainId: chain.chainId, genesis: chain.genesisHash }
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function fromHex(text: string, length?: number): Uint8Array {
  if (
    !/^(?:[0-9a-f]{2})*$/.test(text) ||
    (length !== undefined && text.length !== length * 2)
  )
    throw new Error(
      `Expected lowercase hex${length === undefined ? '' : ` of ${length} bytes`}`,
    )
  return Uint8Array.from(text.match(/../g) ?? [], b => parseInt(b, 16))
}

/**
 * The one switch for the node's JSON-RPC hash order. The spec (C04, P01) displays digests in
 * digest order; current lotusd JSON-RPC prints them byte-reversed, a node bug the Lotus
 * coordinator has queued a fix for (2026-11-19). Set this to `false`, and delete it with
 * {@link rpcTxid}'s reversal, once the node binary in use carries the fix.
 */
export const LOTUS_RPC_REVERSES_HASHES = true

/**
 * Legacy Chronik routes (`GET /tx/:id`, `POST /broadcast-tx` replies) use Bitcoin display order
 * (byte-reversed); `/v2/*` uses digest order. This is not covered by the JSON-RPC fix above.
 */
export function legacyChronikTxid(txid: string): string {
  return reverseHex32(txid)
}

/** Node JSON-RPC order <-> wire (digest) order; its own inverse. */
export function rpcTxid(
  txid: string,
  reversesHashes = LOTUS_RPC_REVERSES_HASHES,
): string {
  const bytes = fromHex(txid, 32)
  return toHex(reversesHashes ? bytes.reverse() : bytes)
}

/** Check before case folding can turn a non-ASCII character into an address character. */
export function assertAsciiLotusAddress(address: string): void {
  if (/[\u0080-\uffff]/.test(address))
    throw new Error('Invalid character in Lotus address')
}

/**
 * The 32-byte branch root an address locks coins to, hex. Throws the spec's rejection reason
 * (`mixed case`, `bad checksum`, …) for a malformed address, and
 * {@link LotusUnsupportedNetworkError} for a well-formed address of another network.
 */
export function lotusAddressRoot(
  network: LotusNetwork,
  address: string,
): string {
  assertAsciiLotusAddress(address)
  const decoded = decodeLotusAddress(lotusChain(network), address)
  if (decoded.ok) {
    if (decoded.value.type === 1) return toHex(decoded.value.root)
    throw new Error('payment-code address is not a spend destination')
  }
  const { code, network: other } = decoded.error
  if ((code === 'network-not-defined' || code === 'wrong-network') && other)
    throw new LotusUnsupportedNetworkError(other)
  throw new Error(code.replace(/-/g, ' '))
}

/** Validate either a spendable type-1 address or a non-spendable type-2 payment code. */
export function parseLotusRecipient(
  network: LotusNetwork,
  address: string,
): {
  readonly raw: string
  readonly root?: string
  readonly paymentCode?: LotusPaymentCode
} {
  const input = address.trim()
  assertAsciiLotusAddress(input)
  try {
    return { raw: input.toLowerCase(), root: lotusAddressRoot(network, input) }
  } catch (addressError) {
    if (addressError instanceof LotusUnsupportedNetworkError) throw addressError
    try {
      const paymentCode = decodeLotusPaymentCodeAddress(
        lotusChain(network),
        input,
      )
      return { raw: input.toLowerCase(), paymentCode }
    } catch {
      throw addressError
    }
  }
}

/** The x-only BIP340 key of a 32-byte secret. */
export function lotusXOnlyKey(secret: Uint8Array): Uint8Array {
  const key = privateKeyFromSecretBytes(secret, true)
  if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`)
  const point = publicFromPrivate(key.value)
  key.value.bytes.fill(0)
  if (!point.ok) throw new Error(`Invalid Lotus key: ${point.error.code}`)
  return Uint8Array.from(point.value.xOnly)
}

/** The type-1 keyhash address, branch root and spend template of an x-only key. */
export function lotusKeyhashDestination(
  network: LotusNetwork,
  xOnlyPublicKey: Uint8Array,
) {
  const chain = lotusChain(network)
  const template = lotusKeyhashTemplate(xOnlyPublicKey)
  return {
    address: encodeLotusKeyhashAddress(chain, lotusKeyhash(xOnlyPublicKey)),
    root: toHex(lotusBranchLeaf(chain, template.script)),
    template,
  }
}

/**
 * Derive the 32-byte keyhash branch root (lowercase hex) from a 33-byte compressed secp256k1
 * public key (such as a T3a-derived DM stamp child public key).
 * Matches `backend/cashweb/cashweb-registry/src/lotus.rs::keyhash_branch_root_from_compressed`.
 */
export function lotusKeyhashBranchRootFromCompressed(
  network: LotusNetwork,
  compressedPubkey: Uint8Array,
): string {
  if (
    !(compressedPubkey instanceof Uint8Array) ||
    compressedPubkey.length !== 33 ||
    (compressedPubkey[0] !== 0x02 && compressedPubkey[0] !== 0x03)
  ) {
    throw new Error('Invalid compressed secp256k1 public key')
  }
  return lotusKeyhashDestination(network, compressedPubkey.subarray(1, 33)).root
}

/**
 * Derive the Lotus v2 Type-1 keyhash address (`xpi1p…` / `txpi1p…` / `rxpi1p…`) from a 33-byte
 * compressed secp256k1 identity public key.
 */
export function identityLotusAddress(
  compressedPubKey: Uint8Array,
  network: LotusNetworkName,
): string {
  if (
    !(compressedPubKey instanceof Uint8Array) ||
    compressedPubKey.length !== 33 ||
    (compressedPubKey[0] !== 0x02 && compressedPubKey[0] !== 0x03)
  ) {
    throw new Error('Invalid compressed secp256k1 public key')
  }
  return lotusKeyhashDestination(
    normalizeLotusNetwork(network),
    compressedPubKey.subarray(1, 33),
  ).address
}

export interface ParsedLotusKeyhashAddress {
  readonly address: string
  readonly network: LotusNetwork
  readonly chainIdentifier: `lotus-${LotusNetwork}`
  readonly root: string
}

const ALL_LOTUS_NETWORKS: readonly LotusNetwork[] = [
  'mainnet',
  'testnet',
  'regtest',
]

/**
 * Parse a Lotus v2 Type-1 keyhash address (`xpi1p…`, `txpi1p…`, or `rxpi1p…`).
 * When `network` is provided, only addresses for that network are accepted.
 * Returns `undefined` for non-Type-1 (e.g. payment-code) or malformed addresses.
 */
export function parseLotusKeyhashAddress(
  raw: string,
  network?: LotusNetworkName,
): ParsedLotusKeyhashAddress | undefined {
  if (typeof raw !== 'string') return undefined
  const input = raw.trim()
  if (!input || /[\u0080-\uffff]/.test(input)) return undefined
  const candidates: readonly LotusNetwork[] =
    network !== undefined
      ? [normalizeLotusNetwork(network)]
      : ALL_LOTUS_NETWORKS
  for (const candidate of candidates) {
    const decoded = decodeLotusAddress(lotusChain(candidate), input)
    if (decoded.ok && decoded.value.type === 1) {
      return {
        address: input.toLowerCase(),
        network: candidate,
        chainIdentifier: `lotus-${candidate}`,
        root: toHex(decoded.value.root),
      }
    }
  }
  return undefined
}

/** Whether `raw` is a valid Lotus v2 Type-1 keyhash address (`xpi1p…` / `txpi1p…` / `rxpi1p…`). */
export function isLotusKeyhashAddress(
  raw: string,
  network?: LotusNetworkName,
): boolean {
  return parseLotusKeyhashAddress(raw, network) !== undefined
}

/**
 * Domain-tagged 32-byte marker placed as `branches[1]` on a Lotus v7 Forum `IS_BURN` output
 * to mark a Down-vote (`BLAKE3("frank/lotus-topic-vote/v1\0down")`).
 * Matches `backend/cashweb/cashweb-registry/src/lotus.rs::lotus_topic_vote_down_tag`.
 */
export const LOTUS_TOPIC_VOTE_DOWN_TAG: Uint8Array = blake3Hash(
  new TextEncoder().encode('frank/lotus-topic-vote/v1\0down'),
)

export const LOTUS_TOPIC_VOTE_DOWN_TAG_HEX: string = toHex(
  LOTUS_TOPIC_VOTE_DOWN_TAG,
)

/** C16a applies independently to the native amounts on each side of a transaction. */
export function sumLotusNativeAmounts(
  amounts: readonly { readonly value: bigint }[],
  side: 'input' | 'output',
): bigint {
  let total = 0n
  for (const { value } of amounts) {
    if (!lotusMoneyRange(value) || value > LOTUS_MAX_MONEY - total) {
      throw new RangeError(
        side === 'input'
          ? 'The selected coins exceed the allowed amount for one payment'
          : 'The requested amount exceeds the allowed range for one payment',
      )
    }
    total += value
  }
  return total
}

const ANY_KEYHASH_TEMPLATE = lotusKeyhashTemplate(new Uint8Array(32))

/** Exact signed size of an ordinary keyhash payment, known before signing (FULL signatures). */
export function keyhashPaymentSize(
  inputCount: number,
  outputCount: number,
): number {
  return lotusTemplatePaymentSize(ANY_KEYHASH_TEMPLATE, inputCount, outputCount)
}

const oneBranch = (value: bigint, root: string): LotusOutput => ({
  value,
  branches: [fromHex(root, 32)],
  paths: [[0]],
})

/** Convert a wallet-level output spec into nakamoto's `LotusOutput`. */
export function toLotusOutput(spec: LotusOutputSpec): LotusOutput {
  if (spec.kind === 'burn') {
    if (spec.branches.length === 0 || spec.branches.length > 4)
      throw new RangeError(
        'Lotus commitment outputs require one to four branch roots',
      )
    return {
      value: spec.value,
      burn: true,
      branches: spec.branches.map(branch => fromHex(branch, 32)),
      paths: [],
    }
  }
  return oneBranch(spec.value, spec.root)
}

function walletDescriptorFor(
  network: LotusNetwork,
): WalletLotusChainDescriptor {
  requireLotusNetwork(network)
  if (network === 'regtest') return SDK_LOTUS_REGTEST
  if (network === 'mainnet') {
    const { chainId, genesisHash } = lotusChain('mainnet')
    const { caip2 } = getChainRegistryEntry('lotus-mainnet')!
    return Object.freeze({ ...SDK_LOTUS_MAINNET, chainId, genesisHash, caip2 })
  }
  const { chainId, genesisHash } = lotusChain('testnet')
  const { caip2 } = getChainRegistryEntry(LOTUS_TESTNET.protocolId)!
  return Object.freeze({ ...SDK_LOTUS_TESTNET, chainId, genesisHash, caip2 })
}

/**
 * Build and sign a Lotus v7 transaction through `@givelotus/lotus-wallet`: every input is a type-1
 * keyhash coin (FULL signatures), and outputs may mix plain spendable outputs and `IS_BURN`
 * commitment outputs.
 */
export function signKeyhashTransaction(params: {
  readonly network: LotusNetwork
  readonly inputs: readonly KeyhashSpend[]
  readonly outputs: readonly LotusOutputSpec[]
}): SignedNativeTransaction {
  const descriptor = walletDescriptorFor(params.network)
  if (params.inputs.length === 0 || params.outputs.length === 0)
    throw new Error('A transaction needs an input and an output')
  const totalIn = sumLotusNativeAmounts(params.inputs, 'input')
  const totalOut = sumLotusNativeAmounts(params.outputs, 'output')
  if (totalOut > totalIn) throw new Error('Outputs exceed inputs')
  for (const spend of params.inputs) fromHex(spend.txid, 32)
  for (const spec of params.outputs) toLotusOutput(spec)
  return defaultLotusTransactionSigner({
    descriptor,
    inputs: params.inputs,
    outputs: params.outputs,
  })
}

/**
 * Build and sign one ordinary payment through nakamoto: every input a type-1 keyhash coin,
 * every output native spendable, FULL signatures. The fee is the input total minus the output
 * total.
 */
export function signKeyhashPayment(params: {
  readonly network: LotusNetwork
  readonly inputs: readonly KeyhashSpend[]
  readonly outputs: readonly NativeOutput[]
}): SignedNativeTransaction {
  return signKeyhashTransaction(params)
}
