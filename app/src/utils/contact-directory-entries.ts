import {
  isBlankName,
  pendingRelayData,
  type ContactState,
} from '../stores/contacts'
import type { Conversation } from '../stores/chats'
import { confirmedRelayUsernameOf } from './contact-username'
import {
  formatContactDisplayAddress,
  resolveActiveLotusNetwork,
  sameCanonicalAddress,
} from './own-address'
import { sameIdentityKey } from './pubkey-identity'
import { isRawEvmAddress, profilePubKey, shortAddress } from './short-address'

export interface ContactDirectoryEntry {
  /** Canonical/store key address used for selection, invites, and deduplication. */
  address: string
  /** Display name (empty string when unnamed). */
  name: string
  /** Verified or known username without leading `@` (empty string when unknown). */
  username: string
  /** Formatted display address (prefers Lotus `xpi1p...` when pubkey is known). */
  displayAddress: string
  /** Shortened display address for compact UI rows. */
  shortDisplay: string
  /** Optional avatar data URL / image URL. */
  avatar?: string
  /** Whether this contact/peer is a bot. */
  isBot: boolean
}

function isSamePeer(first: string, second: string): boolean {
  if (!first || !second) return false
  if (first.toLowerCase() === second.toLowerCase()) return true
  try {
    if (
      typeof sameIdentityKey === 'function' &&
      sameIdentityKey(first, second)
    ) {
      return true
    }
  } catch {
    // ignore
  }
  try {
    if (
      typeof sameCanonicalAddress === 'function' &&
      sameCanonicalAddress(first, second)
    ) {
      return true
    }
  } catch {
    // ignore
  }
  return false
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (typeof isBlankName === 'function' && isBlankName(trimmed)) return ''
  if (
    pendingRelayData?.profile?.name &&
    trimmed === pendingRelayData.profile.name
  ) {
    return ''
  }
  return trimmed
}

function cleanUsername(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^@+/, '')
}

function buildDisplayAddress(address: string, contact?: ContactState): string {
  const pubKey = profilePubKey(contact?.profile)
  try {
    if (typeof formatContactDisplayAddress === 'function') {
      const formatted = formatContactDisplayAddress(address, pubKey)
      if (formatted) return formatted
    }
  } catch {
    // fall back to raw address
  }
  return address
}

function buildShortDisplay(displayAddress: string): string {
  if (!displayAddress) return ''
  if (isRawEvmAddress(displayAddress)) {
    return shortAddress(displayAddress)
  }
  try {
    return shortAddress(displayAddress)
  } catch {
    return displayAddress
  }
}

/**
 * Returns the active stamp chain's human-readable address prefix (`xpi1...`, `txpi1...`,
 * or `rxpi1...`) without importing `activeChain`.
 */
export function getActiveStampAddressPrefix(): string {
  try {
    const network =
      typeof resolveActiveLotusNetwork === 'function'
        ? resolveActiveLotusNetwork()
        : 'lotus-mainnet'
    if (network === 'lotus-testnet' || network === 'testnet') return 'txpi1...'
    if (network === 'lotus-regtest' || network === 'regtest') return 'rxpi1...'
  } catch {
    // fall back to mainnet prefix
  }
  return 'xpi1...'
}

/**
 * Merges saved contacts (`contactStore`) and active 1:1 DM peers (`chatStore.conversations`),
 * deduplicates via `sameIdentityKey` / `sameCanonicalAddress`, and sorts human contacts/peers
 * before bots (alphabetically within each group).
 */
export function buildContactDirectoryEntries(options: {
  contacts?: Record<string, ContactState | undefined> | null
  conversations?: Record<string, Conversation | undefined> | null
  getContact?: ((address: string) => ContactState | undefined) | null
  ownAddress?: string | null
}): ContactDirectoryEntry[] {
  const entries: ContactDirectoryEntry[] = []

  const addOrMerge = (address: string, contact?: ContactState) => {
    const trimmed = address.trim()
    if (!trimmed) return
    if (options.ownAddress && isSamePeer(trimmed, options.ownAddress)) return

    const resolvedContact =
      contact ??
      (typeof options.getContact === 'function'
        ? options.getContact(trimmed)
        : undefined)

    const name = cleanName(resolvedContact?.profile?.name)
    let confirmedHandle: string | null | undefined
    try {
      confirmedHandle =
        typeof confirmedRelayUsernameOf === 'function'
          ? confirmedRelayUsernameOf(trimmed)
          : undefined
    } catch {
      confirmedHandle = undefined
    }
    const username = cleanUsername(
      confirmedHandle ?? resolvedContact?.profile?.username,
    )
    const displayAddress = buildDisplayAddress(trimmed, resolvedContact)
    const shortDisplay = buildShortDisplay(displayAddress)
    const avatar =
      typeof resolvedContact?.profile?.avatar === 'string' &&
      resolvedContact.profile.avatar.trim()
        ? resolvedContact.profile.avatar
        : undefined
    const isBot = Boolean(resolvedContact?.profile?.isBot)

    const existing = entries.find(entry => isSamePeer(entry.address, trimmed))
    if (existing) {
      if (!existing.name && name) existing.name = name
      if (!existing.username && username) existing.username = username
      if (
        (!existing.displayAddress ||
          isRawEvmAddress(existing.displayAddress)) &&
        displayAddress &&
        !isRawEvmAddress(displayAddress)
      ) {
        existing.displayAddress = displayAddress
        existing.shortDisplay = shortDisplay
      }
      if (!existing.avatar && avatar) existing.avatar = avatar
      if (isBot) existing.isBot = true
      return
    }

    entries.push({
      address: trimmed,
      name,
      username,
      displayAddress,
      shortDisplay,
      avatar,
      isBot,
    })
  }

  // 1. Saved contacts
  if (options.contacts && typeof options.contacts === 'object') {
    for (const [address, contact] of Object.entries(options.contacts)) {
      if (!contact) continue
      addOrMerge(address, contact)
    }
  }

  // 2. Active 1:1 DM peers from conversations
  if (options.conversations && typeof options.conversations === 'object') {
    for (const conv of Object.values(options.conversations)) {
      if (!conv) continue
      if (conv.kind === 'group' || conv.deletedAt || conv.emailRecipient)
        continue
      const peerAddress =
        (typeof conv.address === 'string' && conv.address.trim()) ||
        (Array.isArray(conv.participants) && conv.participants.length === 1
          ? conv.participants[0]
          : '')
      if (!peerAddress) continue
      addOrMerge(peerAddress)
    }
  }

  // 3. Sort humans before bots, alphabetically within each group
  entries.sort((a, b) => {
    if (a.isBot !== b.isBot) return a.isBot ? 1 : -1
    const aKey = (
      a.name ||
      a.username ||
      a.displayAddress ||
      a.address
    ).toLowerCase()
    const bKey = (
      b.name ||
      b.username ||
      b.displayAddress ||
      b.address
    ).toLowerCase()
    return aKey.localeCompare(bKey)
  })

  return entries
}

/**
 * Filters directory entries against name, `@username`, formatted Lotus `xpi1...` address,
 * and raw address key.
 */
export function filterContactDirectoryEntries(
  entries: readonly ContactDirectoryEntry[],
  query: string,
  excludeAddresses?: readonly string[],
): ContactDirectoryEntry[] {
  const excluded = excludeAddresses ?? []
  const available = excluded.length
    ? entries.filter(
        entry => !excluded.some(addr => isSamePeer(entry.address, addr)),
      )
    : [...entries]

  const q = query.trim().toLowerCase()
  if (!q) return available
  const qNoAt = q.replace(/^@+/, '')

  return available.filter(entry => {
    if (entry.name.toLowerCase().includes(q)) return true
    if (entry.address.toLowerCase().includes(q)) return true
    if (entry.displayAddress.toLowerCase().includes(q)) return true
    if (entry.username) {
      const u = entry.username.toLowerCase()
      if (
        u.includes(q) ||
        (qNoAt && u.includes(qNoAt)) ||
        `@${u}`.includes(q)
      ) {
        return true
      }
    }
    return false
  })
}
