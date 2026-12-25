/**
 * In-place multi-identity hot-swap orchestrator.
 *
 * Switches between identities derived from the same master seed without reloading the page:
 * 1. Tears down live messaging (mailbox polling, reconcile, directory, active device, swaps).
 * 2. Clears transient in-memory stores so nothing from Identity A leaks into Identity B.
 * 3. Flushes, closes, resets, and rehydrates identity-scoped Pinia + LevelMessageStore DBs.
 * 4. Updates the active identity pointer, network mode, and relay URL.
 * 5. Switches custody/session to the target identity slot (or reopens wallets on the
 *    new network) and restarts messaging.
 */
import { reactive, readonly, ref } from 'vue'
import { setCustomRelayBaseUrl } from '@frank/wallet/chain'
import { getActiveBrand } from '../config/brand'
import { applyNetworkMode } from './base-wallet'
import {
  createIdentityProfile,
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
  listIdentityProfiles,
  onIdentityProfilesChange,
  renameIdentityProfile,
  setActiveIdentityProfileId,
  setIdentityNetworkMode,
  type IdentityNetworkMode,
  type IdentityProfile,
} from './identity-profiles'
import { accountSession, accountStatus } from './session'
import { switchPiniaIdentityStorage } from '../boot/pinia'
import { switchMessageStoreIdentity } from '../adapters/level-message-store'
import {
  setIdentitySwapInProgress,
  startMessaging,
  stopMessaging,
} from '../utils/identity-session'
import {
  clearInactiveIdentityUnread,
  markIdentitySeen,
  setInactiveUnreadSwapInProgress,
} from './identity-unread-poller'
import { ownProfileCheck } from '../utils/own-profile'
import { useSwapStore } from '../stores/swaps'
import { useTableLockStore } from '../stores/table-locks'
import { useMailboxStatusStore } from '../stores/mailbox-status'
import { useSettingsStore } from '../stores/settings'

export interface IdentitySwapState {
  swapping: boolean
  targetProfileId: string | null
  error: string | null
}

const swapStateOwner = reactive<IdentitySwapState>({
  swapping: false,
  targetProfileId: null,
  error: null,
})

export const identitySwapState = readonly(swapStateOwner)

/**
 * Reactive version counter incremented whenever the identity profile registry
 * or active identity changes, so UI components stay in sync without polling.
 */
export const identityProfilesVersion = ref(0)

export function bumpIdentityProfilesVersion(): void {
  identityProfilesVersion.value += 1
}

onIdentityProfilesChange(bumpIdentityProfilesVersion)

export function resolveRelayUrlForIdentity(
  profile: Pick<IdentityProfile, 'networkMode' | 'relayUrl'>,
  brandId: string = getActiveBrand().id,
): string {
  return (
    profile.relayUrl ?? defaultRelayUrlForNetwork(profile.networkMode, brandId)
  )
}

function clearTransientIdentityStores(): void {
  ownProfileCheck.unchecked = null
  try {
    useSwapStore().$patch({ records: [], outcomes: {} })
  } catch {
    // Pinia may not be installed in isolated unit tests.
  }
  try {
    useTableLockStore().$patch({ records: [] })
  } catch {
    // Pinia may not be installed in isolated unit tests.
  }
  try {
    useMailboxStatusStore().$reset()
  } catch {
    // Pinia may not be installed in isolated unit tests.
  }
}

export function syncSettingsNetworkMode(
  networkMode: IdentityNetworkMode,
): void {
  try {
    const settings = useSettingsStore()
    if (settings.networkMode !== networkMode) {
      settings.networkMode = networkMode
    }
  } catch {
    // Pinia may not be installed in isolated unit tests.
  }
}

let inFlightSwap: Promise<IdentityProfile> | null = null
let inFlightKey: string | null = null

async function runHotSwapSequence(
  currentProfile: IdentityProfile,
  targetProfile: IdentityProfile,
  options: {
    forceSlotReopen: boolean
    commit: () => IdentityProfile
  },
): Promise<IdentityProfile> {
  swapStateOwner.swapping = true
  swapStateOwner.targetProfileId = targetProfile.id
  swapStateOwner.error = null

  let guardReleased = false
  setIdentitySwapInProgress(true)
  setInactiveUnreadSwapInProgress(true)
  try {
    // 0. Record the identity we are leaving as seen up to now so messages already
    //    observed while active do not immediately appear as inactive unread.
    markIdentitySeen(currentProfile)

    // 1. Tear down live messaging before mutating storage or custody.
    await stopMessaging()

    // 2. Clear non-persisted in-memory stores.
    clearTransientIdentityStores()

    // 3. Switch LevelMessageStore BEFORE Pinia so `chats.storage.restore()` reads
    //    the target identity's (slot, network) message database instead of the previous one.
    await switchMessageStoreIdentity(targetProfile)
    await switchPiniaIdentityStorage(targetProfile)

    // 4. Apply target identity's networkMode and relay URL.
    applyNetworkMode(targetProfile.networkMode)
    setCustomRelayBaseUrl(resolveRelayUrlForIdentity(targetProfile))
    syncSettingsNetworkMode(targetProfile.networkMode)

    // 5. Switch custody/session to the target identity slot (or force-reopen wallets
    //    when switching network on the same slot so primary + secondary wallets reopen
    //    on the newly applied network).
    if (options.forceSlotReopen) {
      await accountSession.switchIdentitySlot(targetProfile.slotIndex, {
        force: true,
      })
    } else {
      await accountSession.switchIdentitySlot(targetProfile.slotIndex)
    }

    // 6. Persist registry update only after custody/wallet switch succeeds,
    //    and clear any inactive unread badge on the target identity/network immediately.
    const committed = options.commit()
    markIdentitySeen(committed)

    // 7. Release swap guard and bring messaging live for the target identity/network.
    setIdentitySwapInProgress(false)
    setInactiveUnreadSwapInProgress(false)
    guardReleased = true
    bumpIdentityProfilesVersion()
    await startMessaging()

    return committed
  } catch (error) {
    // Roll back storage, network mode, relay URL, and session to the previous state.
    await switchMessageStoreIdentity(currentProfile).catch(() => undefined)
    await switchPiniaIdentityStorage(currentProfile).catch(() => undefined)
    applyNetworkMode(currentProfile.networkMode)
    setCustomRelayBaseUrl(resolveRelayUrlForIdentity(currentProfile))
    syncSettingsNetworkMode(currentProfile.networkMode)
    if (accountStatus.status !== 'ready') {
      await accountSession.retry?.().catch(() => undefined)
    }
    setIdentitySwapInProgress(false)
    setInactiveUnreadSwapInProgress(false)
    guardReleased = true
    if (accountStatus.status === 'ready') {
      await startMessaging().catch(() => undefined)
    }
    swapStateOwner.error =
      error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    if (!guardReleased) {
      setIdentitySwapInProgress(false)
      setInactiveUnreadSwapInProgress(false)
    }
    swapStateOwner.swapping = false
    swapStateOwner.targetProfileId = null
  }
}

async function executeHotSwap(profileId: string): Promise<IdentityProfile> {
  const profiles = listIdentityProfiles()
  const targetProfile = profiles.find(profile => profile.id === profileId)
  if (!targetProfile) {
    throw new Error(`Identity profile not found: ${profileId}`)
  }

  const currentProfile = getActiveIdentityProfile()
  if (
    currentProfile.id === targetProfile.id &&
    currentProfile.networkMode === targetProfile.networkMode &&
    accountStatus.slotIndex === targetProfile.slotIndex
  ) {
    return targetProfile
  }

  return await runHotSwapSequence(currentProfile, targetProfile, {
    forceSlotReopen: currentProfile.slotIndex === targetProfile.slotIndex,
    commit: () => setActiveIdentityProfileId(targetProfile.id),
  })
}

async function executeNetworkModeSwitch(
  profileId: string,
  networkMode: IdentityNetworkMode,
  relayUrl?: string,
): Promise<IdentityProfile> {
  const profiles = listIdentityProfiles()
  const existing = profiles.find(profile => profile.id === profileId)
  if (!existing) {
    throw new Error(`Identity profile not found: ${profileId}`)
  }

  const normalizedRelay =
    relayUrl !== undefined
      ? relayUrl.trim().replace(/\/+$/, '') || undefined
      : undefined
  const activeProfile = getActiveIdentityProfile()

  // Updating an inactive profile only updates the persisted registry.
  if (activeProfile.id !== existing.id) {
    const updated = setIdentityNetworkMode(profileId, networkMode, relayUrl)
    clearInactiveIdentityUnread(profileId)
    bumpIdentityProfilesVersion()
    return updated
  }

  if (
    activeProfile.networkMode === networkMode &&
    (relayUrl === undefined || activeProfile.relayUrl === normalizedRelay)
  ) {
    return activeProfile
  }

  const targetProfile: IdentityProfile = Object.freeze({
    id: activeProfile.id,
    slotIndex: activeProfile.slotIndex,
    label: activeProfile.label,
    networkMode,
    ...(normalizedRelay !== undefined ? { relayUrl: normalizedRelay } : {}),
    createdAt: activeProfile.createdAt,
  })

  return await runHotSwapSequence(activeProfile, targetProfile, {
    forceSlotReopen: true,
    commit: () => setIdentityNetworkMode(profileId, networkMode, relayUrl),
  })
}

function enqueueSwapOperation(
  key: string,
  work: () => Promise<IdentityProfile>,
): Promise<IdentityProfile> {
  if (inFlightSwap && inFlightKey === key) {
    return inFlightSwap
  }
  const previous = inFlightSwap
  const run = (
    previous
      ? previous.then(
          () => undefined,
          () => undefined,
        )
      : Promise.resolve()
  ).then(work)

  inFlightSwap = run
  inFlightKey = key

  void run.finally(() => {
    if (inFlightSwap === run) {
      inFlightSwap = null
      inFlightKey = null
    }
  })

  return run
}

/**
 * Hot-swaps the running app to `profileId` in place without reloading the page.
 * Serialized so rapid clicks never interleave teardown/rehydration steps.
 */
export function hotSwapIdentity(profileId: string): Promise<IdentityProfile> {
  return enqueueSwapOperation(`swap:${profileId}`, () =>
    executeHotSwap(profileId),
  )
}

/**
 * Switches an identity slot (including slot 0 `Default`) between Mainnet and Testnet.
 * Serialized through the same queue as `hotSwapIdentity`. When switching the active
 * identity, swaps to the separate per-`(slot, network)` local DBs, updates relay/network
 * settings, closes and reopens wallets on the target network, and restarts messaging.
 */
export function switchIdentityNetworkMode(
  profileId: string,
  networkMode: IdentityNetworkMode,
  relayUrl?: string,
): Promise<IdentityProfile> {
  return enqueueSwapOperation(
    `network:${profileId}:${networkMode}:${relayUrl ?? ''}`,
    () => executeNetworkModeSwitch(profileId, networkMode, relayUrl),
  )
}

/**
 * Creates a new identity profile derived from the same master seed and immediately
 * hot-swaps into it.
 */
export async function createAndSwitchIdentity(input: {
  label: string
  networkMode: IdentityNetworkMode
  relayUrl?: string
}): Promise<IdentityProfile> {
  const created = createIdentityProfile(input)
  bumpIdentityProfilesVersion()
  return await hotSwapIdentity(created.id)
}

/**
 * Renames an existing identity profile and notifies reactive UI listeners.
 */
export function renameIdentity(id: string, label: string): IdentityProfile {
  const updated = renameIdentityProfile(id, label)
  bumpIdentityProfilesVersion()
  return updated
}
