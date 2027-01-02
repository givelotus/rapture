<template>
  <UiBanner
    v-if="isOffline"
    role="status"
    aria-live="polite"
    class="bg-warning text-dark"
    style="
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 9999;
      text-align: center;
    "
    data-test="offline-banner"
  >
    {{ $t('accountRecovery.offline_reconnecting') }}
  </UiBanner>
  <UiBanner
    v-if="dappRecoveryError"
    class="bg-negative text-white"
    data-test="dapp-recovery-error"
  >
    {{ $t('dappRecovery.pending') }} {{ dappRecoveryError }}
    <template #action>
      <UiButton
        flat
        :label="$t('dappRecovery.retry')"
        @click="retryDappRecovery"
      />
    </template>
  </UiBanner>
  <UiDialog v-model:open="contactBookOpen" hide-header>
    <contact-book-dialog
      :contact-click="contactClicked"
      @close="contactBookOpen = false"
    />
  </UiDialog>

  <!-- Session Lock Overlay -->
  <session-lock-overlay />

  <UiBanner
    v-if="tabCoordinator.isMultiTabEnabled && tabCoordinator.isPromoting"
    role="status"
    aria-live="polite"
    class="bg-primary text-white"
    style="
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 9998;
      text-align: center;
    "
    data-test="tab-promoting-banner"
  >
    {{ $t('accountRecovery.offline_reconnecting') }}
  </UiBanner>

  <!-- Yielded Standby Overlay -->
  <UiDialog
    :open="!tabCoordinator.isMultiTabEnabled && tabCoordinator.isYielded"
    persistent
    hide-header
  >
    <UiCard class="full-width q-pa-md">
      <UiCardSection class="row items-center q-pb-none">
        <UiAvatar icon="tab" color="primary" text-color="white" />
        <div class="text-h6 q-ml-md">
          {{ $t('accountRecovery.frank_is_open_in_another_tab') }}
        </div>
      </UiCardSection>
      <UiCardSection class="q-pt-md">
        <p class="text-body2 text-grey-8">
          {{ $t('accountRecovery.tab_yielded_notice') }}
        </p>
        <p class="text-body2 text-grey-8">
          {{ $t('accountRecovery.multi_tab_notice') }}
        </p>
      </UiCardSection>
      <UiCardActions align="right">
        <UiButton
          color="primary"
          no-caps
          :loading="tabCoordinator.isTakingOver"
          :label="$t('accountRecovery.use_frank_here')"
          data-test="overlay-use-frank-here"
          @click="takeoverHere"
        />
      </UiCardActions>
    </UiCard>
  </UiDialog>

  <router-view @setupCompleted="setupConnections" />
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  getCurrentInstance,
  onBeforeUnmount,
  provide,
  ref,
  watch,
} from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'

import { useCuratedContactDiscovery } from './composables/useCuratedContactDiscovery'
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain/evm-chain'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { getActiveBrand } from 'src/config/brand'
import { applyLocale } from 'src/utils/apply-locale'
import { useRelayClientStore } from 'src/stores/relay-client'
import { useAppearanceStore } from 'src/stores/appearance'
import { useProfileStore } from 'src/stores/my-profile'
import { useContactStore } from 'src/stores/contacts'
import { useChatStore } from 'src/stores/chats'
import { useSettingsStore } from 'src/stores/settings'
import { usePersistentStorageStore } from 'src/stores/persistent-storage'
import { applyTheme } from 'src/utils/theme'
import { applyViewportScaleAndMetrics } from 'src/utils/mobile-viewport-scale'
import { invokeNotificationClickCallback } from 'src/utils/notifications'
import { updateAppIconBadge } from 'src/utils/app-badge'
import { openChat } from 'src/utils/routes'
import { hasOpenOverlay, navigationPending } from 'src/utils/navigation'
import { isChainAddress, toChainDisplayAddress } from 'src/utils/chain-address'

import ContactBookDialog from 'src/components/dialogs/ContactBookDialog.vue'
import SessionLockOverlay from 'src/components/dialogs/SessionLockOverlay.vue'
import {
  UiAvatar,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
} from 'src/components/ui'
import { useTabCoordinatorStore } from 'src/stores/tab-coordinator'
import {
  getRelayClient,
  onMessagingChainChange,
} from './composables/useRelayClient'
import { accountSession, accountStatus } from './accounts/session'
import {
  createIdleAutoLockController,
  onAutoLockMinutesChange,
} from './accounts/auto-lock'
import {
  createEnrollmentFundingWatcher,
  type EnrollmentFundingWatcher,
} from './accounts/enrollment-watcher'
import { totalInactiveIdentityUnread } from './accounts/identity-unread-poller'
import { messagingState, messagingWallet } from 'src/utils/identity-session'
import { onCustomRelayChange } from '@frank/wallet/chain'
import {
  CHAT_SEARCH_SHORTCUT,
  createChatSearchShortcut,
} from './composables/useChatSearchShortcut'
import { useAppOracleFeed } from 'src/composables/useOracleFeed'
import { FRANK_DAPP_BRIDGE_CHANNEL } from '../src-bex/inpage'
import { FRANK_NOSTR_BRIDGE_CHANNEL } from '../src-bex/nostr-channel'
import {
  FRANK_DAPP_APPROVALS_CHANGED,
  FRANK_DAPP_PROVISION_SITE_PERSONAS,
  getRawExtensionApi,
  isBrowserExtensionRuntime,
  onRuntimeMessage,
  sendRuntimeMessage,
} from '../src-bex/runtime-adapter'
import type { PendingDappApproval } from '../src-bex/background'
import {
  executeApprovedDappRequest,
  fundDappPersona,
  recoverPriorDappAttemptsOnUnlock,
  type ApprovedDappRequest,
} from './accounts/dapp-request-executor'
import { openEvmWallet } from './accounts/evm-wallets'
import type { EvmChainWalletHandle } from '@frank/wallet/chain'
import {
  handlePageSyncNavigationRequest,
  handlePageSyncPairingRequest,
} from 'src/utils/extension-account-sync'

function isExtensionSurface(): boolean {
  if (typeof window === 'undefined') return false
  if (window.location?.search?.includes('extMode=')) return true
  const protocol = window.location?.protocol || ''
  return (
    protocol === 'chrome-extension:' ||
    protocol === 'moz-extension:' ||
    protocol === 'safari-web-extension:'
  )
}

async function syncActivePersonaToExtension() {
  if (!isBrowserExtensionRuntime()) return
  try {
    const wallet = (await accountSession.getWallet()) as
      | {
          chainIdentifier?: string
          getBalanceObservation?: () => Promise<{ value?: bigint } | undefined>
          getBalance?: () => Promise<bigint | undefined>
        }
      | undefined
    // The default shared persona is a hardened custody derivation; only its address leaves.
    const personas = await accountSession.createDappPersonaSigner()
    const [address] = await personas.addresses([{ kind: 'shared', slot: 0 }])

    let poolBalanceWeiHex = '0x0'
    try {
      if (typeof wallet?.getBalanceObservation === 'function') {
        const obs = await wallet.getBalanceObservation()
        const val = obs?.value
        if (typeof val === 'bigint' && val >= 0n) {
          poolBalanceWeiHex = `0x${val.toString(16)}`
        }
      } else if (typeof wallet?.getBalance === 'function') {
        const val = await wallet.getBalance()
        if (typeof val === 'bigint' && val >= 0n) {
          poolBalanceWeiHex = `0x${val.toString(16)}`
        }
      }
    } catch {
      // Ignore balance observation failure during initial boot
    }

    const chainIdentifier = wallet?.chainIdentifier
    const entry = chainIdentifier
      ? getChainRegistryEntry(chainIdentifier)
      : undefined
    const chainIdHex =
      entry?.family === 'evm' && entry.nativeChainId !== undefined
        ? '0x' + BigInt(entry.nativeChainId).toString(16)
        : undefined
    void sendRuntimeMessage({
      channel: FRANK_DAPP_BRIDGE_CHANNEL,
      type: 'update-persona-state',
      address,
      poolBalanceWeiHex,
      chainIdentifier,
      chainIdHex,
      payload: {
        activePersonaAddress: address,
        poolBalanceWei: poolBalanceWeiHex,
        poolBalanceWeiHex,
        chainIdentifier,
        chainIdHex,
      },
    })
    const extApi = getRawExtensionApi()
    if (extApi?.storage?.local?.set) {
      void Promise.resolve(
        extApi.storage.local.set({
          frankDappPersonaAddress: address,
        }),
      ).catch(() => undefined)
    }
  } catch {
    // Wallet not unlocked or mocked in unit tests
  }
  await provideSitePersonasToExtension()
}

/**
 * Gives the extension the per-site persona address of every site waiting on a connect
 * decision. Custody derives them (hardened, keyed by an account-private HMAC of the origin);
 * only the addresses leave this view.
 */
async function provideSitePersonasToExtension() {
  if (!isBrowserExtensionRuntime() || accountStatus.status !== 'ready') return
  try {
    const res = await sendRuntimeMessage<
      unknown,
      { result?: { pendingApprovals?: PendingDappApproval[] } }
    >({ channel: FRANK_DAPP_BRIDGE_CHANNEL, type: 'get-bridge-state' })
    const origins = new Set(
      (res?.result?.pendingApprovals ?? [])
        .filter(
          item =>
            (item.kind === 'connect' || item.kind === 'permissions') &&
            item.chainFamily !== 'solana' &&
            !item.suggestedBurnerAddress,
        )
        .map(item => item.origin),
    )
    if (origins.size === 0) return
    const personas = await accountSession.createDappPersonaSigner()
    const sitePersonas: Record<string, string> = {}
    for (const origin of origins) {
      try {
        ;[sitePersonas[origin]] = await personas.addresses([
          { kind: 'site', origin },
        ])
      } catch {
        // An origin with no site persona (unsupported scheme) keeps only the shared choice.
      }
    }
    await sendRuntimeMessage({
      channel: FRANK_DAPP_BRIDGE_CHANNEL,
      type: FRANK_DAPP_PROVISION_SITE_PERSONAS,
      sitePersonas,
    })
  } catch {
    // Account locked or background unreachable: the approval window says so.
  }
}

export default defineComponent({
  components: {
    ContactBookDialog,
    SessionLockOverlay,
    UiAvatar,
    UiBanner,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiDialog,
  },
  setup() {
    // AVU values stand beside balances and amounts on every screen: the oracle feed is
    // held here, once, for the life of the app (and paused while the window is hidden).
    useAppOracleFeed()
    // Setup chats, contacts, etc.
    const chatStore = useChatStore()
    const relayClient = useRelayClientStore()
    const contacts = useContactStore()
    const appearanceStore = useAppearanceStore()
    const { darkMode, locale, theme, uiScale } = storeToRefs(appearanceStore)
    const myProfile = useProfileStore()
    const settings = useSettingsStore()
    const tabCoordinator = useTabCoordinatorStore()

    const takeoverHere = async () => {
      await tabCoordinator.requestTakeover()
    }

    const {
      getLastReceived: lastReceived,
      totalUnread,
      activeConversationId,
    } = storeToRefs(chatStore)

    const combinedUnreadBadgeCount = computed(() => {
      const active =
        typeof totalUnread.value === 'number' &&
        Number.isFinite(totalUnread.value) &&
        totalUnread.value > 0
          ? Math.floor(totalUnread.value)
          : 0
      const inactive =
        typeof totalInactiveIdentityUnread.value === 'number' &&
        Number.isFinite(totalInactiveIdentityUnread.value) &&
        totalInactiveIdentityUnread.value > 0
          ? Math.floor(totalInactiveIdentityUnread.value)
          : 0
      return active + inactive
    })

    const runtimeInstance = getCurrentInstance()
    watch(
      combinedUnreadBadgeCount,
      count => {
        updateAppIconBadge(
          count,
          runtimeInstance?.appContext.config.globalProperties.updateBadge,
        )
      },
      { immediate: true },
    )

    const router = useRouter()
    const dappRecoveryError = ref('')
    const retryDappRecovery = async () => {
      if (!isBrowserExtensionRuntime() || accountStatus.status !== 'ready')
        return
      try {
        await recoverPriorDappAttemptsOnUnlock()
        dappRecoveryError.value = ''
      } catch (error) {
        dappRecoveryError.value =
          error instanceof Error ? error.message : String(error)
      }
    }
    // A site waiting on a connect decision gets its custody-derived persona address.
    const offApprovalsChanged = isBrowserExtensionRuntime()
      ? onRuntimeMessage<unknown>((message, sender) => {
          const m = message as {
            channel?: unknown
            type?: unknown
            request?: ApprovedDappRequest
          } | null
          if (
            m?.channel === FRANK_NOSTR_BRIDGE_CHANNEL &&
            (m?.type === 'nostr-get-public-key' ||
              m?.type === 'nostr-sign-event')
          ) {
            const extensionApi = getRawExtensionApi()
            const backgroundUrl =
              extensionApi?.runtime?.getURL?.('background.js')
            if (
              !backgroundUrl ||
              sender?.id !== extensionApi?.runtime?.id ||
              sender?.url !== backgroundUrl
            )
              return undefined
            if (accountStatus.status !== 'ready') {
              return {
                ok: false,
                error: {
                  code: 4900,
                  message: `Unlock ${
                    getActiveBrand().productName
                  } before using Nostr sign-in.`,
                },
              }
            }
            const nostrMsg = m as {
              type: 'nostr-get-public-key' | 'nostr-sign-event'
              scope?: { mode: 'shared' } | { mode: 'site'; origin: string }
              event?: Parameters<typeof accountSession.signNostrEvent>[1]
            }
            if (!nostrMsg.scope) {
              return {
                ok: false,
                error: { code: -32602, message: 'Invalid Nostr key scope.' },
              }
            }
            if (nostrMsg.type === 'nostr-get-public-key') {
              return accountSession
                .getNostrPublicKey(nostrMsg.scope)
                .then(pubkey => ({ ok: true, pubkey }))
                .catch(error => ({
                  ok: false,
                  error: {
                    code: 4900,
                    message:
                      error instanceof Error ? error.message : String(error),
                  },
                }))
            }
            if (!nostrMsg.event) {
              return {
                ok: false,
                error: { code: -32602, message: 'Missing Nostr event.' },
              }
            }
            return accountSession
              .signNostrEvent(nostrMsg.scope, nostrMsg.event)
              .then(signedEvent => ({ ok: true, signedEvent }))
              .catch(error => ({
                ok: false,
                error: {
                  code: 4200,
                  message:
                    error instanceof Error ? error.message : String(error),
                },
              }))
          }
          if (
            m?.channel === FRANK_DAPP_BRIDGE_CHANNEL &&
            m?.type === 'preview-dapp-account'
          ) {
            const extensionApi = getRawExtensionApi()
            const backgroundUrl =
              extensionApi?.runtime?.getURL?.('background.js')
            if (
              !backgroundUrl ||
              sender?.id !== extensionApi?.runtime?.id ||
              sender?.url !== backgroundUrl ||
              (m as { family?: unknown }).family !== 'solana' ||
              accountStatus.status !== 'ready'
            )
              return { ok: false }
            return (async () => {
              try {
                const signer = await accountSession.createDappSolanaSigner()
                return { ok: true, account: { address: signer.publicKey } }
              } catch {
                return { ok: false }
              }
            })()
          }
          if (
            m?.channel === FRANK_DAPP_BRIDGE_CHANNEL &&
            m?.type === 'execute-approved-dapp-request'
          ) {
            const extensionApi = getRawExtensionApi()
            const backgroundUrl =
              extensionApi?.runtime?.getURL?.('background.js')
            if (
              !backgroundUrl ||
              sender?.id !== extensionApi?.runtime?.id ||
              sender?.url !== backgroundUrl
            )
              return undefined
            const request = m.request
            if (!request)
              return {
                ok: false,
                error: {
                  code: -32600,
                  message: 'Invalid approved dApp request.',
                },
              }
            if (accountStatus.status !== 'ready') {
              return {
                ok: false,
                error: {
                  code: 4900,
                  message: `Unlock ${
                    getActiveBrand().productName
                  } before signing.`,
                },
              }
            }
            return executeApprovedDappRequest(request, accountSession)
              .then(result => ({ ok: true, result }))
              .catch(error => ({
                ok: false,
                error: {
                  code: 4200,
                  message:
                    error instanceof Error ? error.message : String(error),
                },
              }))
          }
          if (
            m?.channel === FRANK_DAPP_BRIDGE_CHANNEL &&
            m?.type === 'fund-dapp-persona'
          ) {
            const extensionApi = getRawExtensionApi()
            const backgroundUrl =
              extensionApi?.runtime?.getURL?.('background.js')
            if (
              !backgroundUrl ||
              sender?.id !== extensionApi?.runtime?.id ||
              sender?.url !== backgroundUrl
            )
              return undefined
            if (accountStatus.status !== 'ready')
              return {
                ok: false,
                error: {
                  code: 4900,
                  message: `Unlock ${
                    getActiveBrand().productName
                  } before funding this address.`,
                },
              }
            return (async () => {
              try {
                const funding = m as {
                  chainIdentifier?: unknown
                  origin?: unknown
                  useBurnerPersona?: unknown
                  address?: unknown
                  amountAtomic?: unknown
                }
                if (
                  typeof funding.chainIdentifier !== 'string' ||
                  typeof funding.origin !== 'string' ||
                  typeof funding.address !== 'string' ||
                  typeof funding.amountAtomic !== 'string' ||
                  !/^(?:0|[1-9][0-9]*)$/.test(funding.amountAtomic)
                )
                  throw new Error('Invalid dApp funding request')
                const source =
                  funding.useBurnerPersona === false
                    ? { kind: 'shared' as const, slot: 0 }
                    : { kind: 'site' as const, origin: funding.origin }
                const result = await fundDappPersona({
                  chainIdentifier: funding.chainIdentifier,
                  source,
                  expectedAddress: funding.address,
                  amountAtomic: BigInt(funding.amountAtomic),
                })
                return { ok: true, result }
              } catch (error) {
                return {
                  ok: false,
                  error: {
                    code: -32603,
                    message:
                      error instanceof Error ? error.message : String(error),
                  },
                }
              }
            })()
          }
          if (
            m?.channel === FRANK_DAPP_BRIDGE_CHANNEL &&
            m?.type === 'read-only-evm-rpc'
          ) {
            const extensionApi = getRawExtensionApi()
            const backgroundUrl =
              extensionApi?.runtime?.getURL?.('background.js')
            if (
              !backgroundUrl ||
              sender?.id !== extensionApi?.runtime?.id ||
              sender?.url !== backgroundUrl
            )
              return undefined
            if (accountStatus.status !== 'ready')
              return {
                ok: false,
                error: {
                  code: 4900,
                  message: `Unlock ${
                    getActiveBrand().productName
                  } to read this chain.`,
                },
              }
            return (async () => {
              try {
                const request = m as {
                  chainIdentifier?: unknown
                  method?: unknown
                  params?: unknown
                }
                if (
                  typeof request.chainIdentifier !== 'string' ||
                  typeof request.method !== 'string' ||
                  !Array.isArray(request.params)
                )
                  throw new Error('Invalid read-only RPC request')
                const { wallet } = await openEvmWallet(request.chainIdentifier)
                const provider = (wallet as EvmChainWalletHandle)
                  .provider as unknown as {
                  send?: (method: string, params: unknown[]) => Promise<unknown>
                }
                if (typeof provider.send !== 'function')
                  throw new Error('Wallet relay RPC is unavailable')
                const result = await provider.send(
                  request.method,
                  request.params,
                )
                return { ok: true, result }
              } catch (error) {
                return {
                  ok: false,
                  error: {
                    code: -32603,
                    message:
                      error instanceof Error ? error.message : String(error),
                  },
                }
              }
            })()
          }
          if (
            m?.channel === FRANK_DAPP_BRIDGE_CHANNEL &&
            m?.type === FRANK_DAPP_APPROVALS_CHANGED
          )
            void provideSitePersonasToExtension()
          return undefined
        })
      : undefined
    onBeforeUnmount(() => offApprovalsChanged?.())
    const chatSearchShortcut = createChatSearchShortcut()
    provide(CHAT_SEARCH_SHORTCUT, chatSearchShortcut)

    watch(activeConversationId, conversationId => {
      // Selection follows the committed route (router afterEach). The one thing this corrects
      // is the open conversation's route when its thread is replaced by another (the peer's
      // own): a redirect, so it replaces. It never navigates from another screen or while a
      // navigation (a Back, a pick) is still being decided; notification clicks open their
      // thread through `composeFocusRequest` below.
      if (!conversationId || navigationPending()) return
      const current = router.currentRoute.value
      if (
        !current.path.startsWith('/chat/') ||
        current.query.info === 'true' ||
        current.name === 'group-info'
      )
        return
      const routeAddress = current.params.address
      const routedDefault =
        typeof routeAddress === 'string' && isChainAddress(routeAddress)
          ? chatStore.chats[toChainDisplayAddress(routeAddress)]
          : undefined
      // A committed peer route already identifies its default thread, including profile
      // queries. Other selections (such as notifications) open their exact independent ID.
      if (
        routeAddress !== conversationId &&
        routedDefault?.id !== conversationId
      ) {
        void openChat(router, conversationId, { replace: true })
      }
    })

    // When a notification click invokes `setActiveConversation(id, { requestFocus: true })`,
    // `activeConversationId` may already equal `id` (e.g. restored from storage while viewing
    // `/forum` or `/wallet`, or a second message in the same thread). Watching
    // `composeFocusRequest.nonce` ensures notification clicks always navigate to the chat.
    watch(
      () => chatStore.composeFocusRequest?.nonce,
      nonce => {
        if (!nonce) return
        const conversationId =
          chatStore.composeFocusRequest?.conversationId ||
          activeConversationId.value
        if (!conversationId) return
        const currentRoute = router.currentRoute.value
        const routeAddress = currentRoute.params.address
        const routedDefault =
          typeof routeAddress === 'string' && isChainAddress(routeAddress)
            ? chatStore.chats[toChainDisplayAddress(routeAddress)]
            : undefined
        const isAlreadyOnChatView =
          currentRoute.path.startsWith('/chat/') &&
          currentRoute.query.info !== 'true' &&
          currentRoute.name !== 'group-info' &&
          (routeAddress === conversationId ||
            routedDefault?.id === conversationId)
        if (!isAlreadyOnChatView) {
          void openChat(router, conversationId)
        }
      },
    )

    let pendingNotificationClickUntilMs = 0

    const routeToNewestNotificationConversation = (): boolean => {
      const sorted = Array.isArray(chatStore.getSortedChatOrder)
        ? chatStore.getSortedChatOrder
        : Object.values(chatStore.conversations ?? {})
      const unreadConv = sorted.find(
        (conv: { totalUnreadMessages?: number; id?: string } | undefined) =>
          conv && (conv.totalUnreadMessages ?? 0) > 0 && conv.id,
      )
      const targetId = unreadConv?.id || sorted[0]?.id
      if (targetId && typeof chatStore.setActiveConversation === 'function') {
        chatStore.setActiveConversation(targetId, { requestFocus: true })
        void openChat(router, targetId)
        return true
      }
      return false
    }

    watch(lastReceived, () => {
      if (
        pendingNotificationClickUntilMs > 0 &&
        Date.now() <= pendingNotificationClickUntilMs
      ) {
        if (routeToNewestNotificationConversation()) {
          pendingNotificationClickUntilMs = 0
        }
      }
    })

    const handleBlindWakeupSyncEvent = (event: Event) => {
      const detail = (event as CustomEvent)?.detail
      const payload = detail?.payload
      if (!payload || !payload.notificationClick) return

      const tag = typeof payload.tag === 'string' ? payload.tag : undefined
      const explicitConvId =
        typeof payload.conversationId === 'string' && payload.conversationId
          ? payload.conversationId
          : tag && tag !== 'frank-blind-wakeup-sync'
            ? chatStore.messages?.[tag]?.conversationId
            : undefined

      if (
        tag &&
        tag !== 'frank-blind-wakeup-sync' &&
        typeof invokeNotificationClickCallback === 'function' &&
        invokeNotificationClickCallback(tag)
      ) {
        return
      }

      if (
        explicitConvId &&
        typeof chatStore.setActiveConversation === 'function'
      ) {
        chatStore.setActiveConversation(explicitConvId, { requestFocus: true })
        void openChat(router, explicitConvId)
        return
      }

      pendingNotificationClickUntilMs = Date.now() + 15_000
      routeToNewestNotificationConversation()
    }

    const consumeInitialNotificationClickParam = () => {
      if (typeof window === 'undefined') return
      if (window.location?.search?.includes('notificationClick=1')) {
        pendingNotificationClickUntilMs = Date.now() + 15_000
        routeToNewestNotificationConversation()
      }
    }

    const contactClicked = (newAddress: string) => {
      openChat(router, newAddress)
    }
    const contactBookOpen = ref(false)
    watch(
      [darkMode, theme, uiScale],
      ([isDark, currentTheme, currentScale]) => {
        applyTheme(currentTheme, isDark)
        applyViewportScaleAndMetrics(currentScale)
      },
      { immediate: true },
    )

    const deferContactDiscovery = () =>
      isExtensionSurface() && Object.keys(contacts.contacts ?? {}).length > 0
    useCuratedContactDiscovery(deferContactDiscovery)

    watch(
      () => [accountStatus.status, accountStatus.revision] as const,
      ([status], _, onCleanup) => {
        if (status === 'ready') {
          void syncActivePersonaToExtension()
          void retryDappRecovery()
          const refreshContacts = () =>
            void Promise.resolve(contacts.refreshContacts()).catch(
              console.error,
            )
          if (deferContactDiscovery()) {
            const timer = setTimeout(refreshContacts, 5_000)
            onCleanup(() => clearTimeout(timer))
          } else {
            refreshContacts()
          }
        }
      },
      { immediate: true },
    )

    let gatewayDiscoveryWasActive = false
    const gatewayRefreshEpoch = ref(0)
    const bumpGatewayRefresh = () => {
      gatewayRefreshEpoch.value += 1
    }
    const offGatewayChainChange = onMessagingChainChange(bumpGatewayRefresh)
    const offGatewayRelayChange = onCustomRelayChange?.(bumpGatewayRefresh)
    const autoLock = createIdleAutoLockController({
      onLock: () => accountSession.lock(),
      onActivity: timestamp => accountSession.recordActivity?.(timestamp),
      isBusy: () => {
        const path = router.currentRoute.value.path
        return (
          path === '/setup' ||
          path.startsWith('/backup') ||
          path.startsWith('/pair-device') ||
          path.startsWith('/account-sync')
        )
      },
    })
    const offRemoteActivity = accountSession.onRemoteActivity?.(timestamp => {
      autoLock.recordRemoteActivity(timestamp)
    })
    const offAutoLockMinutes = onAutoLockMinutesChange(minutes => {
      autoLock.setMinutes(minutes)
    })
    watch(
      () => accountStatus.status,
      status => {
        if (status === 'ready') {
          autoLock.start()
        } else {
          autoLock.stop()
        }
      },
      { immediate: true },
    )
    let enrollmentWatcher: EnrollmentFundingWatcher | null = null
    const stopEnrollmentWatcher = () => {
      if (enrollmentWatcher) {
        enrollmentWatcher.stop()
        enrollmentWatcher = null
      }
    }
    watch(
      [
        () => accountStatus.status,
        () => accountStatus.revision,
        () => messagingState.status,
        () => messagingState.reason,
      ],
      ([account, _revision, messaging, reason]) => {
        if (
          account === 'ready' &&
          messaging !== 'ready' &&
          reason === 'enrollment-required'
        ) {
          stopEnrollmentWatcher()
          enrollmentWatcher = createEnrollmentFundingWatcher()
          enrollmentWatcher.start()
        } else {
          stopEnrollmentWatcher()
        }
      },
      { immediate: true },
    )
    onBeforeUnmount(() => {
      stopEnrollmentWatcher()
      autoLock.stop()
      offRemoteActivity?.()
      offAutoLockMinutes()
      offGatewayChainChange?.()
      offGatewayRelayChange?.()
    })
    watch(
      [
        () => accountStatus.status,
        () => accountStatus.revision,
        () => messagingState.status,
        () => gatewayRefreshEpoch.value,
      ],
      ([account, _revision, messaging]) => {
        const wallet = messaging === 'ready' ? messagingWallet() : undefined
        if (account !== 'ready' || !wallet) {
          // Initial hydration is read-only. Only clear a discovery that this
          // runtime actually started after an active session ends.
          if (gatewayDiscoveryWasActive) {
            settings.clearEmailGatewayDiscovery()
            gatewayDiscoveryWasActive = false
          }
          return
        }
        gatewayDiscoveryWasActive = true
        const relayBaseUrl =
          (wallet as { relayBaseUrl?: string }).relayBaseUrl ??
          loadMonadChainConfigFromEnv().relayBaseUrl
        void settings
          .refreshEmailGateway(relayBaseUrl, getRelayClient().chainIdentifier)
          .then(() => {
            if (settings.emailGatewayAddress) {
              chatStore.reverifyEmailGateways(settings.emailGatewayAddress)
            }
          })
      },
      { immediate: true },
    )

    return {
      // FIXME: Some kind of race condition here where if this is computed,
      // it won't be set yet by the time the setupConnections function is called
      // after signing up or logging in.
      relayToken: () => relayClient.token,
      contactClicked,
      darkMode,
      theme,
      locale,
      lastReceived,
      totalUnread,
      getRelayData: myProfile,
      tabCoordinator,
      dappRecoveryError,
      retryDappRecovery,
      takeoverHere,
      handleBlindWakeupSyncEvent,
      consumeInitialNotificationClickParam,
      shortcutKeyListener(e: KeyboardEvent) {
        if (
          !(e.metaKey || e.ctrlKey) ||
          e.key.toLowerCase() !== 'k' ||
          e.altKey
        )
          return
        if (e.defaultPrevented || e.isComposing) return
        if (
          accountStatus.status !== 'ready' ||
          contactBookOpen.value ||
          (!tabCoordinator.isMultiTabEnabled && tabCoordinator.isYielded) ||
          hasOpenOverlay()
        )
          return
        e.preventDefault()
        if (e.repeat) return
        const path = router.currentRoute.value.path
        if (path === '/chat' || path.startsWith('/chat/')) {
          chatSearchShortcut.search()
        } else {
          contactBookOpen.value = true
        }
      },
      contactBookOpen,
      isOffline: ref(
        typeof navigator !== 'undefined' ? !navigator.onLine : false,
      ),
    }
  },
  methods: {
    handleOfflineEvent() {
      this.isOffline = true
    },
    handleOnlineEvent() {
      this.isOffline = false
    },
    setupConnections() {
      this.$status.setup = accountStatus.status === 'ready'
      if (this.$status.setup) {
        void syncActivePersonaToExtension()
      }
    },
    handleGlobalExtensionSyncMessage(event: MessageEvent) {
      // The extension pairing with the account this web app offered (Sync
      // account in the profile dialog). The PIN pairing itself decides.
      handlePageSyncPairingRequest(event)
      void handlePageSyncNavigationRequest(event, async () => {
        const revision = accountStatus.revision
        const account = accountStatus.account
        if (this.$route.path !== '/account-sync/send')
          await this.$router.push('/account-sync/send')
        return (
          this.$route.path === '/account-sync/send' &&
          accountStatus.status === 'ready' &&
          accountStatus.revision === revision &&
          accountStatus.account === account
        )
      })
    },
  },
  created() {
    applyTheme(this.theme, this.darkMode)
    // Restores the persisted locale (ticket #156) -- `appearanceStore.restored` is already
    // awaited by boot/setup-apis.ts before the app ever mounts, so `this.locale` here is already
    // the real saved value, not the store's just-initialized default.
    void applyLocale({
      setI18nLocale: value => {
        if (this.$i18n) {
          this.$i18n.locale = value
        }
      },
      locale: this.locale,
    })
    this.setupConnections()
  },
  beforeUnmount() {
    document.removeEventListener('keydown', this.shortcutKeyListener)
    if (typeof window !== 'undefined') {
      window.removeEventListener(
        'message',
        this.handleGlobalExtensionSyncMessage,
      )
      window.removeEventListener(
        'frank:blind-wakeup-sync',
        this.handleBlindWakeupSyncEvent,
      )
      window.removeEventListener('offline', this.handleOfflineEvent)
      window.removeEventListener('online', this.handleOnlineEvent)
    }
  },
  mounted() {
    document.addEventListener('keydown', this.shortcutKeyListener)
    if (typeof window !== 'undefined') {
      window.addEventListener('message', this.handleGlobalExtensionSyncMessage)
      window.addEventListener(
        'frank:blind-wakeup-sync',
        this.handleBlindWakeupSyncEvent,
      )
      window.addEventListener('offline', this.handleOfflineEvent)
      window.addEventListener('online', this.handleOnlineEvent)
      this.consumeInitialNotificationClickParam()
    }
    // Ticket #370: a returning user's stored seed should survive browser storage cleanup. Fails
    // soft (never throws) and does nothing without an account.
    void usePersistentStorageStore().ensureForAccount()
  },
})
</script>
