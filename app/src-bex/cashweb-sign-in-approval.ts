import {
  errorResponse,
  handleAuthRequest,
  WalletConnectError,
} from '@givelotus/browser-connect/wallet'
import { getActiveBrand } from '../src/config/brand'
import {
  openLiveCustodySession,
  promptConnectApproval,
  renderConnectError,
  renderConnectStatus,
  connectLocaleFor,
} from '../src/connect/approval'
import {
  CONNECT_APPROVAL_PORT,
  createExtensionGrantStore,
  type ConnectApprovalPayload,
  type ConnectRuntimePort,
} from './cashweb-sign-in-channel'
import { getRawExtensionApi } from './runtime-adapter'

export function mountCashWebSignInApproval(
  root: HTMLElement,
  win: Window,
): void {
  root.classList.add('cashweb-sign-in')
  const brandName = getActiveBrand().productName
  const api = getRawExtensionApi()
  const walletHref = api?.runtime?.getURL('index.html') ?? 'index.html'
  const closeWindow = () => win.close()
  const fail = (error: unknown) =>
    renderConnectError(
      root,
      error instanceof WalletConnectError ? error.code : 'unavailable',
      {
        walletHref,
        brandName,
        keepOpen: true,
        onClose: closeWindow,
      },
    )

  if (win.top !== win || !api) {
    fail(new WalletConnectError('disconnected'))
    return
  }

  const locale = connectLocaleFor(root.ownerDocument, brandName)
  renderConnectStatus(root, locale.working, { brandName })

  let port: ConnectRuntimePort
  try {
    port = api.runtime.connect({ name: CONNECT_APPROVAL_PORT })
  } catch {
    fail(new WalletConnectError('disconnected'))
    return
  }

  const abort = new AbortController()
  const stop = () => abort.abort()
  win.addEventListener(
    'pagehide',
    () => {
      stop()
      port.disconnect()
    },
    { once: true },
  )
  port.onDisconnect.addListener(() => {
    stop()
    if (!received) {
      fail(new WalletConnectError('disconnected'))
    }
  })

  let received = false
  port.onMessage.addListener(message => {
    const payload = message as Partial<ConnectApprovalPayload> | null
    if (
      received ||
      !payload ||
      typeof payload.origin !== 'string' ||
      !payload.request
    ) {
      return
    }
    received = true
    const { origin, request } = payload
    void (async () => {
      const session = await openLiveCustodySession()
      try {
        const grants = createExtensionGrantStore(api.storage?.local)
        const response = await handleAuthRequest(
          request,
          { verifiedOrigin: origin, signal: abort.signal },
          {
            grants,
            keys: session.keys,
            assertLive: session.assertLive,
            walletName: brandName,
            approve: (approval, signal) =>
              promptConnectApproval(root, approval, signal, {
                allowRememberOrigin: true,
                brandName,
              }),
          },
        )
        if (!abort.signal.aborted) {
          port.postMessage(response)
        }
        if (
          'error' in response &&
          response.error.code === 'account_unsupported'
        ) {
          // C5/C6/C9: Keep approval window open with recovery guidance + Close button.
          renderConnectError(root, 'account_unsupported', {
            walletHref,
            brandName,
            keepOpen: true,
            onClose: closeWindow,
          })
        } else if ('error' in response) {
          renderConnectError(root, response.error.code, {
            walletHref,
            brandName,
            keepOpen: false,
            onClose: closeWindow,
          })
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          port.postMessage(errorResponse(request.id, error, brandName))
        }
        fail(error)
      } finally {
        session.close()
      }
    })().catch(error => {
      if (!abort.signal.aborted) {
        port.postMessage(errorResponse(request.id, error, brandName))
      }
      fail(error)
    })
  })
}
