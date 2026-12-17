import {
  isWalletConnectErrorCode,
  WalletConnectError,
  type ApprovalDecision,
  type AuthApproval,
  type WalletConnectErrorCode,
  type WalletKeyAccess,
} from '@givelotus/browser-connect/wallet'
import {
  ACCOUNT_CHANGED_CHANNEL,
  openLocalAccountCustody,
  type AccountCustody,
} from '../accounts/custody'
import { getActiveBrand } from '../config/brand'
import { formatConnectLocale } from '../i18n/cashweb-sign-in'
import { renderTradePreviewCard, type TradePreview } from './trade-preview'

export function activeConnectBrandName(): string {
  return getActiveBrand().productName
}

export function connectLocaleFor(doc: Document, brandName?: string) {
  const language = doc.defaultView?.navigator?.language ?? ''
  const resolvedBrand = brandName ?? activeConnectBrandName()
  doc.documentElement.lang = language.toLowerCase().startsWith('fr')
    ? 'fr'
    : 'en'
  return formatConnectLocale(language, resolvedBrand)
}

export function renderConnectStatus(
  root: HTMLElement,
  status: string,
  options: {
    readonly origin?: string
    readonly statement?: string
    readonly brandName?: string
  } = {},
): HTMLElement {
  const doc = root.ownerDocument
  const locale = connectLocaleFor(doc, options.brandName)
  doc.title = locale.title
  const title = doc.createElement('h1')
  title.textContent = locale.title
  root.replaceChildren(title)
  if (options.origin) {
    const site = doc.createElement('p')
    site.className = 'connect-origin'
    site.dir = 'ltr'
    site.textContent = options.origin
    root.append(site)
  }
  if (options.statement) {
    const stmt = doc.createElement('p')
    stmt.className = 'connect-statement'
    stmt.textContent = options.statement
    root.append(stmt)
  }
  const message = doc.createElement('p')
  message.textContent = status
  message.setAttribute('role', 'status')
  root.append(message)
  return message
}

export function renderConnectError(
  root: HTMLElement,
  error: WalletConnectErrorCode,
  options: {
    readonly walletHref: string
    readonly brandName?: string
    readonly keepOpen?: boolean
    readonly onClose?: () => void
  },
): void {
  const doc = root.ownerDocument
  const locale = connectLocaleFor(doc, options.brandName)
  renderConnectStatus(root, locale[error], { brandName: options.brandName })
  const footer = doc.createElement('footer')
  let hasAction = false
  if (
    error === 'unavailable' ||
    error === 'account_unsupported' ||
    error === 'wallet_locked'
  ) {
    const link = doc.createElement('a')
    link.href = options.walletHref
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.className = 'connect-open-wallet'
    link.dataset.testid = 'connect-open-wallet'
    link.textContent = locale.open_wallet
    footer.append(link)
    hasAction = true
  }
  if (options.keepOpen || options.onClose) {
    const closeBtn = doc.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'connect-cancel'
    closeBtn.dataset.testid = 'connect-close'
    closeBtn.textContent = locale.close
    closeBtn.addEventListener('click', event => {
      if (!event.isTrusted) return
      options.onClose?.()
    })
    footer.append(closeBtn)
    hasAction = true
  }
  if (hasAction) {
    root.append(footer)
  }
}

export function connectErrorCode(error: unknown): WalletConnectErrorCode {
  if (error instanceof WalletConnectError) return error.code
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    isWalletConnectErrorCode((error as { code?: unknown }).code)
  ) {
    return (error as { code: WalletConnectErrorCode }).code
  }
  return 'unavailable'
}

export function promptConnectApproval(
  root: HTMLElement,
  approval: AuthApproval,
  signal: AbortSignal,
  options: {
    readonly allowRememberOrigin?: boolean
    readonly brandName?: string
    readonly tradePreview?: TradePreview
  } = {},
): Promise<ApprovalDecision> {
  const doc = root.ownerDocument
  const locale = connectLocaleFor(doc, options.brandName)
  const consentCopy =
    approval.action === 'signup'
      ? locale.consent_signup
      : approval.action === 'link'
      ? locale.consent_link
      : locale.consent
  renderConnectStatus(root, consentCopy, {
    origin: approval.origin,
    statement: approval.statement,
    brandName: options.brandName,
  })
  if (options.tradePreview) {
    root.append(renderTradePreviewCard(doc, options.tradePreview))
  }

  const hasScopeExpansion = Boolean(
    (approval.requestedChains && approval.requestedChains.length > 0) ||
      (approval.requestedCustomerInfo &&
        approval.requestedCustomerInfo.fields.length > 0),
  )
  const canRemember =
    Boolean(options.allowRememberOrigin) &&
    approval.action === 'login' &&
    !hasScopeExpansion

  let rememberCheckbox: HTMLInputElement | undefined
  if (canRemember) {
    const label = doc.createElement('label')
    label.className = 'connect-remember'
    rememberCheckbox = doc.createElement('input')
    rememberCheckbox.type = 'checkbox'
    rememberCheckbox.dataset.testid = 'connect-remember'
    const text = doc.createElement('span')
    text.textContent = locale.remember_origin
    label.append(rememberCheckbox, text)
    root.append(label)
  }

  const actions = doc.createElement('footer')
  const deny = doc.createElement('button')
  const approve = doc.createElement('button')
  deny.type = approve.type = 'button'
  deny.className = 'connect-cancel'
  deny.dataset.testid = 'connect-cancel'
  deny.textContent = locale.cancel
  approve.dataset.testid = 'connect-approve'
  approve.textContent = locale.approve
  actions.append(deny, approve)
  root.append(actions)

  return new Promise<ApprovalDecision>((resolve, reject) => {
    if (signal.aborted) {
      reject(new WalletConnectError('disconnected'))
      return
    }
    const onAbort = () => {
      approve.disabled = deny.disabled = true
      reject(new WalletConnectError('disconnected'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    approve.addEventListener('click', event => {
      if (!event.isTrusted) return
      signal.removeEventListener('abort', onAbort)
      approve.disabled = deny.disabled = true
      resolve({
        approved: true,
        ...(rememberCheckbox?.checked ? { rememberOrigin: true } : {}),
      })
    })
    deny.addEventListener('click', event => {
      if (!event.isTrusted) return
      signal.removeEventListener('abort', onAbort)
      approve.disabled = deny.disabled = true
      resolve({ approved: false })
    })
  })
}

export interface LiveCustodySession {
  readonly keys: WalletKeyAccess
  readonly assertLive: () => Promise<void>
  close(): void
}

/**
 * Opens local IndexedDB account custody and binds liveness checks to both the
 * active custody revision and `ACCOUNT_CHANGED_CHANNEL` broadcasts (C6).
 */
export async function openLiveCustodySession(
  openCustody: () => Promise<AccountCustody> = openLocalAccountCustody,
): Promise<LiveCustodySession> {
  const custody = await openCustody()
  let accountChanged = false
  let closed = false
  const channel =
    typeof BroadcastChannel === 'function'
      ? new BroadcastChannel(ACCOUNT_CHANGED_CHANNEL)
      : undefined
  const onAccountChanged = () => {
    accountChanged = true
  }
  channel?.addEventListener('message', onAccountChanged)

  try {
    const session = await custody.openBrowserConnectSession()
    const assertLive = async () => {
      if (closed || accountChanged) {
        throw new WalletConnectError(
          'disconnected',
          'Active account changed during authentication.',
        )
      }
      await session.assertLive()
    }
    return {
      keys: {
        isUnlocked: async () => {
          if (closed || accountChanged) return false
          return await session.isUnlocked()
        },
        derivePublicKey: async (origin, index) => {
          await assertLive()
          return await session.derivePublicKey(origin, index)
        },
        signChallenge: async input => {
          await assertLive()
          return await session.signChallenge(input)
        },
      },
      assertLive,
      close() {
        if (closed) return
        closed = true
        channel?.removeEventListener('message', onAccountChanged)
        channel?.close()
        custody.close()
      },
    }
  } catch (error) {
    channel?.removeEventListener('message', onAccountChanged)
    channel?.close()
    custody.close()
    throw error
  }
}
