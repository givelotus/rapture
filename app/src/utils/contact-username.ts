/**
 * A contact's @username comes from the relay's name store and nowhere else.
 *
 * A profile can say anything about itself, including a username it does not hold, so nothing a
 * profile declares is ever shown or matched as a handle. The relay gives a name to one account
 * only; these helpers ask it which name an address holds and which address holds a name.
 *
 * A contact is its address. Adding someone by username resolves the name once; afterwards the
 * contact stays that address even if the name later points to another account.
 */
import {
  lookupUsername,
  usernamesOfAddresses,
  usernamesOfSubjects,
} from '@frank/cashweb/relay/username-client'
import {
  loadMonadChainConfigFromEnv,
  onCustomRelayChange,
} from '@frank/wallet/chain'
import { reactive, shallowRef } from 'vue'
import {
  evmAddressFromCompressedPubKeyHex,
  normalizeCompressedPubKeyHex,
  sameIdentityKey,
} from './pubkey-identity'

const relayNameScope = shallowRef<{
  relayBaseUrl?: string
  usernames: Map<string, string | null>
}>()
let watchingRelay = false

function normalizeRelay(relayBaseUrl: string): string {
  return relayBaseUrl.trim().replace(/\/+$/, '')
}

function activeRelayUrl() {
  if (!watchingRelay) {
    watchingRelay = true
    onCustomRelayChange?.(() => {
      relayNameScope.value = undefined
    })
  }
  const relay = loadMonadChainConfigFromEnv?.()?.relayBaseUrl
  return relay ? normalizeRelay(relay) : undefined
}

function activeRelayNameScope() {
  const relayBaseUrl = activeRelayUrl()
  const current = relayNameScope.value
  if (current && current.relayBaseUrl === relayBaseUrl) return current
  const next = {
    relayBaseUrl,
    usernames: reactive(new Map<string, string | null>()),
  }
  relayNameScope.value = next
  return next
}

/** Evidence from the active relay in this app session. A confirmed absence is `null`. */
export function confirmedRelayUsernameOf(
  address: string,
): string | null | undefined {
  const relayBaseUrl = activeRelayUrl()
  const scope = relayNameScope.value
  if (scope?.relayBaseUrl === relayBaseUrl) {
    const lower = address.toLowerCase()
    const direct = scope?.usernames.get(lower)
    if (direct !== undefined) return direct
    const evm = evmAddressFromCompressedPubKeyHex(lower)
    if (evm) return scope?.usernames.get(evm)
  }
}

/** Keep current Directory results available when navigating to a contact's Info. */
export function rememberRelayUsernames(
  relayBaseUrl: string,
  usernames: ReadonlyMap<string, string | null>,
): void {
  if (usernames.size === 0) return
  const scope = activeRelayNameScope()
  if (scope.relayBaseUrl !== normalizeRelay(relayBaseUrl)) return
  for (const [address, username] of usernames) {
    scope.usernames.set(address.toLowerCase(), username)
  }
}

export interface ContactHandle {
  /** The name the relay says this address holds now, or `null` when it holds none. */
  username: string | null
  /** The name this contact was added by is now held by a different account. */
  reassigned: boolean
}

/**
 * What the relay says about `address`: the name it holds, and whether the name the contact was
 * added by (if any) has moved to another account. `undefined` when the relay could not be
 * asked; the caller then keeps what it knew.
 */
export async function relayHandleOf(
  address: string,
  addedByUsername?: string | null,
  subjectPubKeyHex?: string | null,
): Promise<ContactHandle | undefined> {
  try {
    const scope = activeRelayNameScope()
    const { relayBaseUrl } = scope
    if (!relayBaseUrl) return undefined
    const own = address.toLowerCase()
    const subject =
      normalizeCompressedPubKeyHex(subjectPubKeyHex) ??
      normalizeCompressedPubKeyHex(own)
    const held = subject
      ? (await usernamesOfSubjects({ relayBaseUrl, subjects: [subject] })).find(
          user =>
            user.subject.toLowerCase() === subject ||
            sameIdentityKey(user.address, own),
        )
      : (await usernamesOfAddresses({ relayBaseUrl, addresses: [own] })).find(
          user => sameIdentityKey(user.address, own),
        )
    const username = held?.username ?? null
    if (activeRelayNameScope() !== scope) return undefined
    scope.usernames.set(own, username)
    if (subject) {
      scope.usernames.set(subject, username)
      const derivedEvm = evmAddressFromCompressedPubKeyHex(subject)
      if (derivedEvm) scope.usernames.set(derivedEvm, username)
    }
    if (!addedByUsername || addedByUsername === username)
      return { username, reassigned: false }
    const holder = await lookupUsername({
      relayBaseUrl,
      username: addedByUsername,
    })
    if (activeRelayNameScope() !== scope) return undefined
    return {
      username,
      reassigned:
        holder !== undefined &&
        !sameIdentityKey(holder.subject, own) &&
        !sameIdentityKey(holder.address, own),
    }
  } catch {
    return undefined
  }
}

/**
 * The account that holds `username` on the relay right now, or `undefined` when nobody does.
 * Throws when the relay could not be asked.
 */
export async function resolveUsername(
  username: string,
  relayBaseUrl = loadMonadChainConfigFromEnv().relayBaseUrl,
): Promise<{ username: string; address: string } | undefined> {
  const holder = await lookupUsername({
    relayBaseUrl,
    username,
  })
  return holder && { username: holder.username, address: holder.address }
}
