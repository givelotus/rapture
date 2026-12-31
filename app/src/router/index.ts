import {
  createRouter,
  createMemoryHistory,
  createWebHashHistory,
} from 'vue-router'
import type { RouteLocationNormalized } from 'vue-router'
import { getActivePinia } from 'pinia'
import { createRoutes } from './routes'
import { NOT_FOUND_ROUTE } from './not-found'
import { startupRestoration } from '../boot/startup-state'
import { useContactStore } from 'src/stores/contacts'
import {
  hasConversationIdSalt,
  resolveConversation,
  useChatStore,
} from 'src/stores/chats'
import { isChainAddress } from 'src/utils/chain-address'
import { accountSession, accountStatus } from '../accounts/session'
import { notePendingChatRoute, takeInterruptedChatRoute } from './pending-chat'
import { checkDebouncedAppUpdate } from 'src/utils/pwa'
import { START_TAB, installNavigation } from 'src/utils/navigation'
import { installScrollMemory } from 'src/utils/scroll-memory'
import { isNarrowWidth } from 'src/utils/layout'
import { getEffectiveScreenWidth } from 'src/utils/mobile-viewport-scale'
import {
  EXT_LAST_ROUTE_STORAGE_KEY,
  isExtensionContext,
  isPersistableExtensionRoute,
  resolveSavedExtensionRoute,
} from './extension-route-persistence'

export {
  EXT_LAST_ROUTE_STORAGE_KEY,
  isExtensionContext,
  isPersistableExtensionRoute,
  resolveSavedExtensionRoute,
}

async function ensureChatState(
  address: string | undefined,
  stillCurrent: () => boolean,
) {
  const chatStore = useChatStore()
  if (!address) {
    chatStore.setActiveConversation(null)
    return
  }
  try {
    // Also a conversation that was dropped for the peer's own: the one that replaced it.
    if (resolveConversation(chatStore.conversations, address)) {
      chatStore.setActiveConversation(address)
      return
    }
    if (isChainAddress(address)) {
      const contactsStore = useContactStore()
      // Opening a chat looks the peer up; only the user makes them a contact.
      void contactsStore.refreshPeerProfiles([address]).catch(err => {
        console.debug('refreshPeerProfiles suppressed error:', err)
      })
      // Opening a chat allocates its ID from the account's salt. At launch a route can be
      // followed before the wallet is at hand: wait for it then.
      if (!hasConversationIdSalt()) {
        const { ensureConversationIdSalt } =
          await import('../utils/identity-session')
        await ensureConversationIdSalt()
        // The user may have gone elsewhere while the wallet opened.
        if (!stillCurrent()) return
      }
      chatStore.setActiveChat(address)
    }
  } catch (ex) {
    console.error('addContactFromNavigation error:', ex)
  }
}

function extractClaimReturnTarget(to: RouteLocationNormalized): string | null {
  const hash = typeof to.hash === 'string' ? to.hash : ''
  if (/(?:^|[#&])claim=[A-Za-z0-9\-_]+/.test(hash)) {
    const claimHash = hash.startsWith('#') ? hash : `#${hash}`
    if (to.path === '/onboard' || to.path.startsWith('/onboard/')) {
      return to.fullPath?.includes('#') ? to.fullPath : `${to.path}${claimHash}`
    }
    return `/onboard${claimHash}`
  }
  const fullPath = typeof to.fullPath === 'string' ? to.fullPath : ''
  const hashIndex = fullPath.indexOf('#')
  if (hashIndex !== -1) {
    const fullHash = fullPath.slice(hashIndex)
    if (/(?:^|[#&])claim=[A-Za-z0-9\-_]+/.test(fullHash)) {
      if (to.path === '/onboard' || to.path.startsWith('/onboard/')) {
        return fullPath
      }
      return `/onboard${fullHash}`
    }
  }
  if (to.path.startsWith('/claim=')) {
    const token = to.path.slice('/claim='.length).trim()
    if (token) return `/onboard#claim=${token}`
  }
  return null
}

function setupRedirectLocation(to: RouteLocationNormalized) {
  const claimTarget = extractClaimReturnTarget(to)
  if (claimTarget) {
    const hashIndex = claimTarget.indexOf('#')
    return {
      path: '/setup',
      query: { returnTo: claimTarget },
      ...(hashIndex !== -1 ? { hash: claimTarget.slice(hashIndex) } : {}),
    }
  }
  return '/setup'
}

function isMultiTabActive(): boolean {
  const pinia = getActivePinia()
  if (!pinia) return false
  const tabCoordinatorState = pinia.state.value?.tabCoordinator as
    { readonly isMultiTabEnabled?: boolean } | undefined
  return tabCoordinatorState?.isMultiTabEnabled === true
}

// Note: ssrContext is also available
export default () => {
  // Ticket-adjacent fix (console noise found live throughout tonight's testing): rewritten from
  // the deprecated `next()` callback style to Vue Router 4's own preferred return-value style
  // (see https://router.vuejs.org/guide/advanced/navigation-guards.html#Optional-third-argument-next)
  // -- `next()` becomes `return` (undefined = allow navigation), `next('/setup')` becomes
  // `return '/setup'`. Purely mechanical; the actual gating logic is unchanged.
  async function redirectIfNoProfile(to: RouteLocationNormalized) {
    if (startupRestoration.value.phase !== 'restored') return
    // An address Frank does not have is "Page not found", signed in or not.
    if (to.name === NOT_FOUND_ROUTE) return
    await accountSession.initialize()
    // Standby is an existing account active elsewhere, not a signed-out session.
    // Show the takeover screen before public routes can present signup controls.
    if (
      accountStatus.status === 'standby' &&
      !isMultiTabActive() &&
      to.path !== '/setup' &&
      to.path !== '/changelog' &&
      to.path !== '/about' &&
      to.path !== '/avu' &&
      to.path !== '/docs' &&
      !to.path.startsWith('/docs/')
    ) {
      return setupRedirectLocation(to)
    }
    // A saved account that did not open (its wallet state was refused, or custody is locked or
    // unavailable) is not a signed-out session either. The landing and signup pages would hide
    // the failure behind "Create Account"; Setup says what failed and offers Retry.
    if (
      !accountStatus.locked &&
      (accountStatus.status === 'unavailable' ||
        accountStatus.status === 'locked') &&
      (to.path === '/' ||
        to.path === '/welcome' ||
        to.path === '/onboard' ||
        to.path.startsWith('/onboard/'))
    ) {
      return setupRedirectLocation(to)
    }
    // Release notes, documentation, and legal notices are readable without an account.
    if (
      to.path === '/setup' ||
      to.path === '/onboard' ||
      to.path.startsWith('/onboard/') ||
      to.path.startsWith('/claim=') ||
      to.path.startsWith('/u/') ||
      (to.path.startsWith('/@') && to.path.length > 2) ||
      to.path === '/join-group' ||
      to.path.startsWith('/join-group/') ||
      to.path === '/changelog' ||
      to.path === '/about' ||
      to.path === '/avu' ||
      to.path === '/welcome' ||
      to.path === '/account-sync/receive' ||
      to.path === '/pair-device/receive' ||
      to.path === '/docs' ||
      to.path.startsWith('/docs/') ||
      to.path === '/' ||
      to.path.startsWith('/forum')
    ) {
      if (
        to.path === '/' ||
        (to.path === '/welcome' && to.redirectedFrom?.path === '/')
      ) {
        if (accountStatus.status === 'ready') {
          return resolveSavedExtensionRoute() ?? START_TAB
        }
        return to.path === '/welcome' ? undefined : '/welcome'
      }
      return
    }
    if (accountStatus.status !== 'ready') {
      if (accountStatus.locked) return
      return setupRedirectLocation(to)
    }
  }

  const routes = createRoutes()
  const createHistory =
    typeof window === 'undefined' ? createMemoryHistory : createWebHashHistory

  const history = createHistory()
  const Router = createRouter({
    routes,
    // Pages scroll in their own elements, not the window: `installScrollMemory` keeps each
    // entry's place and starts a new page at the top. Given, so that the browser leaves
    // scrolling to the app (`history.scrollRestoration = 'manual'`).
    scrollBehavior: () => false,
    history,
  })
  // First: it must see a Back before any other guard does (see utils/navigation).
  installNavigation(Router, history, {
    backClosesOverlays: () =>
      typeof window !== 'undefined' &&
      isNarrowWidth(getEffectiveScreenWidth(window.innerWidth)),
  })
  installScrollMemory(Router, history)
  // Read before the first navigation starts: a chat that was being opened when the page was
  // reloaded (see `./pending-chat`).
  const interrupted = takeInterruptedChatRoute()
  let latest: RouteLocationNormalized | undefined
  Router.beforeEach((to, from) => {
    latest = to
    notePendingChatRoute(
      to.path.startsWith('/chat/') ? to.fullPath : null,
      from.fullPath,
    )
  })
  Router.beforeEach(redirectIfNoProfile)
  // A navigation that ended in an error (the page's code could not be loaded) is over too.
  Router.onError((error, to) => {
    notePendingChatRoute(null)
    const msg = error instanceof Error ? error.message : String(error ?? '')
    if (
      typeof window !== 'undefined' &&
      to?.fullPath &&
      /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
        msg,
      )
    ) {
      try {
        const reloadKey = `frank:chunk-reload:${to.fullPath}`
        if (!window.sessionStorage?.getItem(reloadKey)) {
          window.sessionStorage?.setItem(reloadKey, '1')
          window.location.hash = `#${to.fullPath}`
          window.location.reload()
        }
      } catch {
        // Ignore storage/reload errors in restricted contexts
      }
    }
  })
  if (interrupted) {
    void Router.isReady()
      .then(() => {
        // Only from where the click was made; the user may have gone elsewhere on purpose.
        if (Router.currentRoute.value.fullPath === interrupted.from)
          return Router.push(interrupted.to)
      })
      .catch(() => undefined)
  }
  Router.afterEach((to, _from, failure) => {
    // The navigation the user asked for last has ended (committed, or refused): nothing is
    // pending. One that a later navigation replaced ends without touching the later one's note.
    if (to === latest) notePendingChatRoute(null)
    checkDebouncedAppUpdate()
    if (
      !failure &&
      isExtensionContext() &&
      isPersistableExtensionRoute(to.path)
    ) {
      try {
        localStorage.setItem(EXT_LAST_ROUTE_STORAGE_KEY, to.fullPath || to.path)
      } catch {
        // ignore storage errors
      }
    }
    // Only a committed route owns selection/read state. Publishing from beforeEach lets
    // selection observers replace in-flight query navigation or mark canceled targets read.
    if (failure || startupRestoration.value.phase !== 'restored') return
    // Viewing a profile or group Info does not open its conversation or mark messages read.
    if (
      to.name === 'group-info' ||
      (to.path.startsWith('/chat/') && to.query.info === 'true')
    )
      return
    const address =
      to.path.startsWith('/chat/') && typeof to.params.address === 'string'
        ? to.params.address
        : undefined
    void ensureChatState(address, () => {
      const current = Router.currentRoute.value
      return (
        current.path.startsWith('/chat/') &&
        current.params.address === address &&
        current.name !== 'group-info' &&
        current.query.info !== 'true'
      )
    })
  })

  return Router
}
