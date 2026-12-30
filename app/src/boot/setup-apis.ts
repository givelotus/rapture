import { reactive, watch } from 'vue'
import type { BootContext } from './types'
import { setStartupRestoration } from './startup-state'
import { store as messageStore } from '../adapters/level-message-store'
import { applyLocale } from '../utils/apply-locale'
import { getActiveBrand } from '../config/brand'
import { applyTheme } from '../utils/theme'
import { defaultLocale, messages } from '../i18n'
import { useWalletStore } from '../stores/wallet'
import { useProfileStore } from '../stores/my-profile'
import { useContactStore } from '../stores/contacts'
import { useAppearanceStore } from '../stores/appearance'
import { useForumStore } from '../stores/forum'
import { useTopicStore } from '../stores/topics'
import {
  getCustomRelayBaseUrl,
  setCustomRelayBaseUrl,
} from '@frank/wallet/chain'
import { useSettingsStore } from '../stores/settings'
import { applyNetworkMode, loadRelayBaseWallet } from '../accounts/base-wallet'
import {
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
} from '../accounts/identity-profiles'
import { useChatStore } from '../stores/chats'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'
import { accountSession, accountStatus } from '../accounts/session'
import { preloadAppRuntime } from '../App.vue'
import { hasOtherExtensionViews } from '../../src-bex/runtime-adapter'
import {
  isExtensionSurface as detectExtensionSurface,
  startFollowerRuntime,
  startLeaderRuntime,
} from './multi-tab'

const EXTENSION_PEER_PING_TIMEOUT_MS = 300
const FOLLOWER_INITIAL_SNAPSHOT_TIMEOUT_MS = 2_000

/**
 * Names which saved record stopped startup. Logs only the store name and the error's name and
 * code: a parse error's message can quote the stored text, which may be private.
 */
function reportRestoreFailure(store: string, error: unknown) {
  let detail: string = typeof error
  try {
    if (error instanceof Error) detail = error.name
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as { code: unknown }).code
        : undefined
    // Only plain string or number codes: anything else could throw or carry stored data.
    if (typeof code === 'string' || typeof code === 'number')
      detail += ` (${code})`
  } catch {
    // An unusual error object must never stop the failure screen from showing.
  }
  console.error(`[startup] ${store} could not be restored: ${detail}`)
}

export default async function setupApis({ app }: BootContext): Promise<void> {
  const status = reactive({ loaded: false, setup: false })
  app.config.globalProperties.$status = status
  applyLocale({ locale: defaultLocale })

  const activeProfile = getActiveIdentityProfile()
  const brandId = getActiveBrand().id
  applyNetworkMode(activeProfile.networkMode)
  if (
    activeProfile.relayUrl ||
    activeProfile.slotIndex > 0 ||
    activeProfile.networkMode === 'testnet'
  ) {
    setCustomRelayBaseUrl(
      activeProfile.relayUrl ??
        defaultRelayUrlForNetwork(activeProfile.networkMode, brandId),
    )
  } else if (
    getCustomRelayBaseUrl() === defaultRelayUrlForNetwork('testnet', brandId)
  ) {
    setCustomRelayBaseUrl(defaultRelayUrlForNetwork('mainnet', brandId))
  }

  let tabCoordinator: ReturnType<typeof useTabCoordinatorStore> | undefined
  try {
    tabCoordinator = useTabCoordinatorStore()
  } catch {
    // tab coordinator optional in headless/test environments
  }

  if (tabCoordinator?.isMultiTabEnabled && tabCoordinator.isFollower) {
    watch(
      () => accountStatus.status,
      value => {
        status.setup = value === 'ready'
        status.loaded = value !== 'loading'
      },
      { immediate: true },
    )
    accountSession.enterFollowerMode()
    const { stateSync } = startFollowerRuntime(tabCoordinator)
    const hydrated = await stateSync.waitForInitialSnapshot(
      FOLLOWER_INITIAL_SNAPSHOT_TIMEOUT_MS,
    )
    if (!hydrated && tabCoordinator.isFollower) {
      await tabCoordinator.requestLeadership()
    }
    try {
      const appearance = useAppearanceStore()
      const { locale } = appearance
      if (getActiveBrand().defaultColorScheme) {
        applyTheme(appearance.theme, appearance.darkMode)
      }
      if (Object.prototype.hasOwnProperty.call(messages, locale)) {
        applyLocale({ locale })
      }
    } catch {
      // Appearance store may not be hydrated yet
    }
    setStartupRestoration({ phase: 'restored' })
    if (typeof process === 'undefined' || !process.env?.JEST_WORKER_ID) {
      void preloadAppRuntime().catch(() => undefined)
    }
    return
  }

  try {
    // Wallet inspection remains first and never hydrates secrets.
    await useWalletStore().restored.catch((error: unknown) => {
      reportRestoreFailure('wallet', error)
      throw error
    })
    // Observe every started restoration and wait for siblings to settle before showing failure.
    // The original store promises remain rejected; this only contains the composition failure.
    const results = await Promise.all(
      (
        [
          ['myProfile', () => useProfileStore().restored],
          ['contacts', () => useContactStore().restored],
          ['appearance', () => useAppearanceStore().restored],
          ['forum', () => useForumStore().restored],
          ['chats', () => useChatStore().restored],
          ['topics', () => useTopicStore().restored],
          ['settings', () => useSettingsStore().restored],
          // Chat metadata may skip hydration; required database admission cannot be skipped.
          ['messageStore', () => messageStore],
        ] as const
      ).map(([name, restore]) =>
        Promise.resolve()
          .then(async () => {
            await restore()
          })
          .then(
            () => true,
            (error: unknown) => {
              reportRestoreFailure(name, error)
              return false
            },
          ),
      ),
    )
    if (results[2]) {
      const appearance = useAppearanceStore()
      const { locale } = appearance
      if (getActiveBrand().defaultColorScheme)
        applyTheme(appearance.theme, appearance.darkMode)
      if (Object.prototype.hasOwnProperty.call(messages, locale)) {
        applyLocale({ locale })
      }
    }
    if (results[6]) {
      const settings = useSettingsStore()
      // Active identity's networkMode is fixed at creation time and authoritative.
      applyNetworkMode(activeProfile.networkMode)
      if (settings.networkMode !== activeProfile.networkMode) {
        settings.networkMode = activeProfile.networkMode
      }
      if (activeProfile.slotIndex === 0 && !settings.networkModeUserSet) {
        try {
          await loadRelayBaseWallet()
        } catch (error) {
          console.warn('The relay wallet preference could not be read', error)
        }
      }
    }
    if (results.some(success => !success)) {
      setStartupRestoration({ phase: 'failed', reason: 'state-restore-failed' })
      return
    }
  } catch {
    setStartupRestoration({ phase: 'failed', reason: 'state-restore-failed' })
    return
  }
  setStartupRestoration({ phase: 'restored' })
  if (typeof process === 'undefined' || !process.env?.JEST_WORKER_ID) {
    void preloadAppRuntime().catch(() => undefined)
  }
  watch(
    () => accountStatus.status,
    value => {
      status.setup = value === 'ready'
      status.loaded = value !== 'loading'
    },
    { immediate: true },
  )
  try {
    const coordinator = tabCoordinator ?? useTabCoordinatorStore()
    if (!coordinator.isMultiTabEnabled) {
      const isExtensionSurface = detectExtensionSurface()
      // The popup boots fast when it is the only extension view. With another view open (the
      // pop-out, say) it waits long enough for that view to answer: a late answer would let
      // both views take the account and leave both on the lock screen.
      const otherViews = isExtensionSurface
        ? await hasOtherExtensionViews().catch(() => null)
        : null
      await coordinator.init(
        isExtensionSurface
          ? { pingTimeoutMs: otherViews ? EXTENSION_PEER_PING_TIMEOUT_MS : 4 }
          : undefined,
      )
      if (coordinator.otherTabActive) {
        accountSession.setStandby?.()
        // Clicking the toolbar icon with the pop-out open raises the pop-out; it never
        // lands on the lock screen. The lock screen remains when the holder cannot answer.
        if (
          isExtensionSurface &&
          (await coordinator.deferToActiveExtensionView())
        ) {
          return
        }
      }
    }
  } catch {
    // tab coordinator optional in headless/test environments
  }
  if (activeProfile.slotIndex > 0 && accountStatus.status !== 'standby') {
    await accountSession.switchIdentitySlot?.(activeProfile.slotIndex)
  }
  await accountSession.initialize()
  if (tabCoordinator?.isMultiTabEnabled && tabCoordinator.isLeader) {
    startLeaderRuntime(tabCoordinator)
  }
}
