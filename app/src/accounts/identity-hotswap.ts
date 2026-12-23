/**
 * In-place multi-identity hot-swap orchestrator.
 *
 * Switches between identities derived from the same master seed without reloading the page:
 * 1. Tears down live messaging (mailbox polling, reconcile, directory, active device, swaps).
 * 2. Clears transient in-memory stores so nothing from Identity A leaks into Identity B.
 * 3. Flushes, closes, resets, and rehydrates identity-scoped Pinia + LevelMessageStore DBs.
 * 4. Updates the active identity pointer, fixed network mode, and relay URL.
 * 5. Switches custody/session to the target identity slot and restarts messaging.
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

function syncSettingsNetworkMode(networkMode: IdentityNetworkMode): void {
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
let inFlightProfileId: string | null = null

async function executeHotSwap(profileId: string): Promise<IdentityProfile> {
  const profiles = listIdentityProfiles()
  const targetProfile = profiles.find(profile => profile.id === profileId)
  if (!targetProfile) {
    throw new Error(`Identity profile not found: ${profileId}`)
  }

  const currentProfile = getActiveIdentityProfile()
  if (
    currentProfile.id === targetProfile.id &&
    accountStatus.slotIndex === targetProfile.slotIndex
  ) {
    return targetProfile
  }

  swapStateOwner.swapping = true
  swapStateOwner.targetProfileId = targetProfile.id
  swapStateOwner.error = null

  let guardReleased = false
  setIdentitySwapInProgress(true)
  try {
    // 1. Tear down live messaging before mutating storage or custody.
    await stopMessaging()

    // 2. Clear non-persisted in-memory stores.
    clearTransientIdentityStores()

    // 3. Switch LevelMessageStore BEFORE Pinia so `chats.storage.restore()` reads
    //    the target identity's message database instead of the previous identity's.
    await switchMessageStoreIdentity(targetProfile)
    await switchPiniaIdentityStorage(targetProfile)

    // 4. Apply target identity's fixed networkMode and relay URL.
    applyNetworkMode(targetProfile.networkMode)
    setCustomRelayBaseUrl(resolveRelayUrlForIdentity(targetProfile))
    syncSettingsNetworkMode(targetProfile.networkMode)

    // 5. Switch custody/session to the target identity slot.
    await accountSession.switchIdentitySlot(targetProfile.slotIndex)

    // 6. Persist active profile pointer only after custody slot switch succeeds.
    setActiveIdentityProfileId(targetProfile.id)

    // 7. Release swap guard and bring messaging live for the target identity.
    setIdentitySwapInProgress(false)
    guardReleased = true
    bumpIdentityProfilesVersion()
    await startMessaging()

    return targetProfile
  } catch (error) {
    // Roll back storage, network mode, relay URL, and session to the previous identity.
    await switchMessageStoreIdentity(currentProfile).catch(() => undefined)
    await switchPiniaIdentityStorage(currentProfile).catch(() => undefined)
    applyNetworkMode(currentProfile.networkMode)
    setCustomRelayBaseUrl(resolveRelayUrlForIdentity(currentProfile))
    syncSettingsNetworkMode(currentProfile.networkMode)
    if (accountStatus.status !== 'ready') {
      await accountSession.retry?.().catch(() => undefined)
    }
    setIdentitySwapInProgress(false)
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
    }
    swapStateOwner.swapping = false
    swapStateOwner.targetProfileId = null
  }
}

/**
 * Hot-swaps the running app to `profileId` in place without reloading the page.
 * Serialized so rapid clicks never interleave teardown/rehydration steps.
 */
export function hotSwapIdentity(profileId: string): Promise<IdentityProfile> {
  if (inFlightSwap && inFlightProfileId === profileId) {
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
  ).then(() => executeHotSwap(profileId))

  inFlightSwap = run
  inFlightProfileId = profileId

  void run.finally(() => {
    if (inFlightSwap === run) {
      inFlightSwap = null
      inFlightProfileId = null
    }
  })

  return run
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
