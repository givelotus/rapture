import {
  getMessagingChain,
  getRelayClient,
  onMessagingChainChange,
} from '../composables/useRelayClient'
import {
  identityLotusAddress,
  isLotusKeyhashAddress,
  parseLotusKeyhashAddress,
  type LotusNetworkName,
} from '@frank/wallet/lotus/network'
import {
  getStampChainId,
  onNetworkModeChange,
  onStampChainIdChange,
} from '../accounts/base-wallet'
import { getActiveIdentityProfile } from '../accounts/identity-profiles'
import { sameIdentityKey } from './pubkey-identity'
import {
  effectScope,
  getCurrentScope,
  onScopeDispose,
  readonly,
  ref,
  watch,
  type DeepReadonly,
  type Ref,
} from 'vue'

export type OwnAddressResult =
  | { address: string; error?: undefined }
  // `error` is set for an unexpected failure (e.g. a wallet handle of the wrong shape) and is
  // undefined when the wallet is simply not set up yet.
  | { address: null; error?: unknown }

/**
 * The current identity's canonical address (the same `formatAddress` form used as the
 * contact/chat store key), or `address: null` when it cannot be determined. Callers use it to
 * refuse adding the user as their own contact, so it fails open rather than blocking every add;
 * unexpected failures are additionally reported through `error` and `console.error`.
 */
export async function resolveOwnAddress(): Promise<OwnAddressResult> {
  try {
    // Loaded lazily: the wallet store opens its persistent UTXO database on import, which the
    // contact store (imported everywhere) must not do as a side effect.
    const { useAccountWallet } =
      await import('src/composables/useAccountWallet')
    let wallet
    try {
      wallet = await useAccountWallet()
    } catch {
      return { address: null } // wallet not initialized (no seed phrase yet)
    }
    return { address: getRelayClient().formatAddress(wallet.identity.address) }
  } catch (error) {
    console.error('Could not determine the own address:', error)
    return { address: null, error }
  }
}

export async function getOwnCanonicalAddress(): Promise<string | null> {
  return (await resolveOwnAddress()).address
}

export type PubKeyInput =
  string | Uint8Array | { toBuffer(): Uint8Array } | null | undefined

function isLotusNetworkName(value: unknown): value is LotusNetworkName {
  return (
    value === 'lotus-mainnet' ||
    value === 'lotus-testnet' ||
    value === 'lotus-regtest' ||
    value === 'mainnet' ||
    value === 'testnet' ||
    value === 'regtest'
  )
}

/**
 * Determine the active Lotus network (`lotus-mainnet`, `lotus-testnet`, or `lotus-regtest`)
 * from an explicit chain identifier, the active stamp chain, or the active identity/chain mode.
 */
export function resolveActiveLotusNetwork(
  chainIdentifier?: string | null,
): LotusNetworkName {
  if (isLotusNetworkName(chainIdentifier)) {
    return chainIdentifier
  }
  try {
    const stampId =
      typeof getStampChainId === 'function' ? getStampChainId() : undefined
    if (isLotusNetworkName(stampId)) {
      return stampId
    }
  } catch {
    // ignore
  }
  const messagingChain = getMessagingChain()
  const activeId = messagingChain?.chainIdentifier
  if (isLotusNetworkName(activeId)) {
    return activeId
  }
  if (typeof messagingChain?.isTestnet === 'boolean') {
    return messagingChain.isTestnet ? 'lotus-testnet' : 'lotus-mainnet'
  }
  try {
    if (typeof getActiveIdentityProfile === 'function') {
      return getActiveIdentityProfile().networkMode === 'testnet'
        ? 'lotus-testnet'
        : 'lotus-mainnet'
    }
  } catch {
    // ignore
  }
  return 'lotus-mainnet'
}

function extractCompressedPubKeyBytes(pubKey: PubKeyInput): Uint8Array | null {
  if (!pubKey) return null
  if (pubKey instanceof Uint8Array) {
    return pubKey.length === 33 && (pubKey[0] === 0x02 || pubKey[0] === 0x03)
      ? pubKey
      : null
  }
  if (typeof pubKey === 'object' && typeof pubKey.toBuffer === 'function') {
    try {
      const buf = pubKey.toBuffer()
      return buf instanceof Uint8Array &&
        buf.length === 33 &&
        (buf[0] === 0x02 || buf[0] === 0x03)
        ? buf
        : null
    } catch {
      return null
    }
  }
  if (typeof pubKey === 'string') {
    const hex = pubKey.trim().replace(/^0x/i, '')
    if (!/^(?:02|03)[0-9a-fA-F]{64}$/.test(hex)) return null
    const bytes = new Uint8Array(33)
    for (let i = 0; i < 33; i++) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    }
    return bytes
  }
  return null
}

/**
 * Format a contact/peer address for display: returns the Lotus v2 keyhash address (`xpi1p…` /
 * `txpi1p…` / `rxpi1p…`) when a 33-byte compressed public key is available, preserves an already
 * Lotus-encoded address as-is, and falls back to `address` when no public key is known yet.
 */
export function formatContactDisplayAddress(
  address: string,
  pubKeyHexOrBytes?: PubKeyInput,
  network?: LotusNetworkName,
): string {
  if (!address || typeof address !== 'string') return ''
  const trimmed = address.trim()
  if (!trimmed) return ''
  if (isLotusKeyhashAddress(trimmed)) {
    return trimmed
  }
  const compressed =
    extractCompressedPubKeyBytes(pubKeyHexOrBytes) ??
    extractCompressedPubKeyBytes(trimmed)
  if (compressed) {
    try {
      return identityLotusAddress(
        compressed,
        network ?? resolveActiveLotusNetwork(),
      )
    } catch {
      // fall back to original address
    }
  }
  return trimmed
}

/**
 * The current identity's Lotus v2 Type-1 keyhash address (`xpi1p…` / `txpi1p…` / `rxpi1p…`)
 * derived from `wallet.identity.compressedPubKey`. Falls back to `getOwnCanonicalAddress()` if
 * the wallet handle lacks `compressedPubKey`, or `null` when no wallet is initialized.
 */
export async function getOwnLotusIdentityAddress(
  network?: LotusNetworkName,
): Promise<string | null> {
  try {
    const { useAccountWallet } =
      await import('src/composables/useAccountWallet')
    let wallet
    try {
      wallet = await useAccountWallet()
    } catch {
      return null
    }
    const compressed = extractCompressedPubKeyBytes(
      (wallet?.identity as { compressedPubKey?: PubKeyInput } | undefined)
        ?.compressedPubKey,
    )
    if (compressed) {
      return identityLotusAddress(
        compressed,
        network ?? resolveActiveLotusNetwork(),
      )
    }
    if (wallet?.identity?.address) {
      return getRelayClient().formatAddress(wallet.identity.address)
    }
    return null
  } catch (error) {
    console.error('Could not determine the own Lotus identity address:', error)
    return null
  }
}

/**
 * Reactive Lotus identity address (`xpi1p…` / `txpi1p…` / `rxpi1p…`) for presentation components.
 * Re-resolves when the active account session, active chain, or stamp chain changes.
 */
export function useReactiveOwnLotusIdentityAddress(): DeepReadonly<
  Ref<string | null>
> {
  const address = ref<string | null>(null)
  const networkTick = ref(0)
  let request = 0
  const scope = effectScope()
  let disposed = false
  const stopStampWatch =
    typeof onStampChainIdChange === 'function'
      ? onStampChainIdChange(() => {
          networkTick.value += 1
        })
      : undefined
  const stopNetworkWatch =
    typeof onNetworkModeChange === 'function'
      ? onNetworkModeChange(() => {
          networkTick.value += 1
        })
      : undefined
  const stopChainWatch = onMessagingChainChange(() => {
    networkTick.value += 1
  })
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      stopStampWatch?.()
      stopNetworkWatch?.()
      stopChainWatch()
      scope.stop()
    })
  }
  void import('../accounts/session').then(({ accountStatus }) => {
    if (disposed) return
    scope.run(() =>
      watch(
        () => [accountStatus.revision, accountStatus.status, networkTick.value],
        async () => {
          const currentRequest = ++request
          address.value = null
          const resolved = await getOwnLotusIdentityAddress()
          if (!disposed && currentRequest === request) address.value = resolved
        },
        { immediate: true, flush: 'sync' },
      ),
    )
  })
  return readonly(address)
}

/** Reactive presentation identity for long-lived layout/list components. A seed change clears the
 * old address synchronously, then publishes only the newest async resolution. The seed remains in
 * the wallet store and is never exposed as a component key or returned from this helper. */
export function useReactiveOwnCanonicalAddress(): DeepReadonly<
  Ref<string | null>
> {
  const address = ref<string | null>(null)
  let request = 0
  const scope = effectScope()
  let disposed = false
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      scope.stop()
    })
  }
  void import('../accounts/session').then(({ accountStatus }) => {
    if (disposed) return
    scope.run(() =>
      watch(
        () => [accountStatus.revision, accountStatus.status],
        async () => {
          const currentRequest = ++request
          address.value = null
          const resolved = await getOwnCanonicalAddress()
          if (currentRequest === request) address.value = resolved
        },
        { immediate: true, flush: 'sync' },
      ),
    )
  })
  return readonly(address)
}

/** Compares any two accepted spellings at the presentation/storage edge. */
export function sameCanonicalAddress(
  first: string | null | undefined,
  second: string | null | undefined,
): boolean {
  if (!first || !second) return false
  if (sameIdentityKey(first, second)) return true
  const firstLotus = parseLotusKeyhashAddress(first)
  const secondLotus = parseLotusKeyhashAddress(second)
  if (firstLotus && secondLotus) {
    return firstLotus.address === secondLotus.address
  }
  try {
    const relay = getRelayClient()
    const firstParsed = relay.parseAddress(first)
    const secondParsed = relay.parseAddress(second)
    return (
      firstParsed !== undefined &&
      secondParsed !== undefined &&
      relay.formatAddress(firstParsed) === relay.formatAddress(secondParsed)
    )
  } catch {
    return false
  }
}

/** True when `address` (any form the chain parses, or a Lotus keyhash address) is the current identity's own address. */
export async function isOwnAddress(address: string): Promise<boolean> {
  const trimmed = address.trim()
  if (!trimmed) return false
  const parsedLotus = parseLotusKeyhashAddress(trimmed)
  if (parsedLotus) {
    const ownLotus = await getOwnLotusIdentityAddress(parsedLotus.network)
    if (ownLotus && ownLotus.toLowerCase() === parsedLotus.address) {
      return true
    }
  }
  const own = await getOwnCanonicalAddress()
  return sameCanonicalAddress(trimmed, own)
}

/**
 * Resolves all addresses known to belong to the active wallet session:
 * - Identity address (canonical formatted and raw)
 * - Receive address
 * - Sub-account pool records (used for topic post burns and dm stamps)
 * - Change pool records
 * - Registered stealth addresses
 */
export async function resolveOwnAddresses(): Promise<string[]> {
  try {
    const { useAccountWallet } =
      await import('src/composables/useAccountWallet')
    let wallet: Awaited<ReturnType<typeof useAccountWallet>> & {
      pool?: { records?: () => Iterable<{ address?: unknown }> }
      changePool?: { records?: () => Iterable<{ address?: unknown }> }
    }
    try {
      wallet = await useAccountWallet()
    } catch {
      return []
    }
    const set = new Set<string>()

    const addAddress = (addr: unknown) => {
      if (!addr) return
      if (typeof addr === 'string') {
        const trimmed = addr.trim()
        if (trimmed) {
          set.add(trimmed)
          try {
            const relay = getRelayClient()
            const parsed = relay.parseAddress(trimmed)
            if (parsed) {
              set.add(relay.formatAddress(parsed))
            }
          } catch {
            // ignore
          }
        }
      } else if (typeof addr === 'object' && addr !== null) {
        if (
          'raw' in addr &&
          typeof (addr as { raw?: unknown }).raw === 'string'
        ) {
          addAddress((addr as { raw: string }).raw)
        }
        try {
          const relay = getRelayClient()
          const formatted = relay.formatAddress(
            addr as Parameters<typeof relay.formatAddress>[0],
          )
          if (formatted) set.add(formatted)
        } catch {
          // ignore
        }
      }
    }

    if (wallet?.identity?.address) {
      addAddress(wallet.identity.address)
    }
    const compressedPubKey = extractCompressedPubKeyBytes(
      (wallet?.identity as { compressedPubKey?: PubKeyInput } | undefined)
        ?.compressedPubKey,
    )
    if (compressedPubKey) {
      try {
        addAddress(
          identityLotusAddress(compressedPubKey, resolveActiveLotusNetwork()),
        )
      } catch {
        // ignore
      }
    }

    if (typeof wallet?.getReceiveAddress === 'function') {
      try {
        const recv = await wallet.getReceiveAddress()
        addAddress(recv)
      } catch {
        // ignore
      }
    }

    if (wallet?.pool && typeof wallet.pool.records === 'function') {
      try {
        const records = wallet.pool.records()
        if (Array.isArray(records)) {
          for (const rec of records) {
            if (rec?.address) addAddress(rec.address)
          }
        }
      } catch {
        // ignore
      }
    }

    if (wallet?.changePool && typeof wallet.changePool.records === 'function') {
      try {
        const records = wallet.changePool.records()
        if (Array.isArray(records)) {
          for (const rec of records) {
            if (rec?.address) addAddress(rec.address)
          }
        }
      } catch {
        // ignore
      }
    }

    // One-time accounts money arrived at (stealth payments, stamps): the wallet's coin list.
    if (typeof wallet?.getReceivedPayments === 'function') {
      try {
        for (const payment of wallet.getReceivedPayments()) {
          if (payment?.address) addAddress(payment.address)
        }
      } catch {
        // ignore
      }
    }

    return Array.from(set)
  } catch (error) {
    console.error('Could not determine own addresses:', error)
    return []
  }
}

const ownAddressesRevision = ref(0)

/** Notifies components that the wallet's pool or derived addresses have expanded. */
export function notifyOwnAddressesChanged(): void {
  ownAddressesRevision.value += 1
}

/** Reactive list of all addresses belonging to the active wallet, including sub-account pool. */
export function useReactiveOwnAddresses(): DeepReadonly<Ref<string[]>> {
  const addresses = ref<string[]>([])
  let request = 0
  const scope = effectScope()
  let disposed = false
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      scope.stop()
    })
  }
  void import('../accounts/session').then(({ accountStatus }) => {
    if (disposed) return
    scope.run(() =>
      watch(
        () => [
          accountStatus.revision,
          accountStatus.status,
          ownAddressesRevision.value,
        ],
        async () => {
          const currentRequest = ++request
          addresses.value = []
          const resolved = await resolveOwnAddresses()
          if (currentRequest === request) addresses.value = resolved
        },
        { immediate: true, flush: 'sync' },
      ),
    )
  })
  return readonly(addresses)
}

/** Tests whether a candidate address belongs to the provided list or ref of own addresses. */
export function isKnownOwnAddress(
  candidate: string | null | undefined,
  ownAddresses:
    | string[]
    | readonly string[]
    | Ref<string[]>
    | DeepReadonly<Ref<string[]>>
    | null
    | undefined,
): boolean {
  if (!candidate || typeof candidate !== 'string') return false
  const trimmed = candidate.trim()
  if (!trimmed) return false

  const list =
    typeof ownAddresses === 'object' &&
    ownAddresses !== null &&
    'value' in ownAddresses
      ? (ownAddresses as { value: unknown }).value
      : ownAddresses

  if (!Array.isArray(list)) return false
  const candidateLower = trimmed.toLowerCase()

  for (const addr of list) {
    if (!addr || typeof addr !== 'string') continue
    const addrTrimmed = addr.trim()
    if (
      candidateLower === addrTrimmed.toLowerCase() ||
      sameCanonicalAddress(trimmed, addrTrimmed)
    ) {
      return true
    }
  }
  return false
}
