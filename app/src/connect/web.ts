import {
  acceptOpenerHandshake,
  parseOriginDeliveryHint,
  serveAuthPort,
  storageGrantStore,
  type GrantStore,
} from '@givelotus/browser-connect/wallet'
import { getActiveBrand } from '../config/brand'
import {
  connectLocaleFor,
  openLiveCustodySession,
  promptConnectApproval,
  renderConnectError,
  renderConnectStatus,
  type LiveCustodySession,
} from './approval'
import type { RaptureCrossChainRpcHandler } from './cross-chain-swaps'

export interface RunWebConnectOptions {
  readonly openSession?: () => Promise<LiveCustodySession>
  readonly grants?: GrantStore
  readonly brandName?: string
  readonly brandId?: string
  readonly closeWindow?: () => void
  /** Optional cross-chain atomic swap / SessionAllowance RPC handler mounted alongside auth. */
  readonly crossChainHandler?: RaptureCrossChainRpcHandler
}

export function runWebConnect(
  root: HTMLElement,
  win: Window,
  options: RunWebConnectOptions = {},
): () => void {
  const brand = getActiveBrand()
  const brandName = options.brandName ?? brand.productName
  const brandId = options.brandId ?? brand.id
  const closeWindow = options.closeWindow ?? (() => win.close())
  const locale = connectLocaleFor(root.ownerDocument, brandName)

  const failNoOpener = () => {
    renderConnectStatus(root, locale.no_opener, { brandName })
    const doc = root.ownerDocument
    const footer = doc.createElement('footer')
    const link = doc.createElement('a')
    link.href = '/'
    link.className = 'connect-open-wallet'
    link.dataset.testid = 'connect-open-wallet'
    link.textContent = locale.open_wallet
    const closeBtn = doc.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'connect-cancel'
    closeBtn.dataset.testid = 'connect-close'
    closeBtn.textContent = locale.close
    closeBtn.addEventListener('click', event => {
      if (!event.isTrusted) return
      closeWindow()
    })
    footer.append(link, closeBtn)
    root.append(footer)
  }

  if (
    win.top !== win ||
    !win.opener ||
    !parseOriginDeliveryHint(win.location?.hash)
  ) {
    failNoOpener()
    return () => undefined
  }

  renderConnectStatus(root, locale.waiting, { brandName })

  let stopPort: (() => void) | undefined
  let stopCrossChainPort: (() => void) | undefined
  let session: LiveCustodySession | undefined
  let disposed = false

  const cleanup = () => {
    if (disposed) return
    disposed = true
    win.removeEventListener('pagehide', cleanup)
    stopHandshake()
    stopCrossChainPort?.()
    stopPort?.()
    session?.close()
  }

  const stopHandshake = acceptOpenerHandshake(win, ({ origin, port }) => {
    void (async () => {
      try {
        renderConnectStatus(root, locale.working, { origin, brandName })
        session = await (options.openSession ?? openLiveCustodySession)()
        if (disposed) {
          session.close()
          port.close()
          return
        }
        const grants =
          options.grants ?? storageGrantStore(win.localStorage, brandId)
        stopCrossChainPort = options.crossChainHandler?.attachToPort(port)
        stopPort = serveAuthPort(port, {
          verifiedOrigin: origin,
          grants,
          keys: session.keys,
          assertLive: session.assertLive,
          walletName: brandName,
          single: true,
          ackOptions: {
            walletId: `web:${brandId}`,
            name: brandName,
          },
          approve: (approval, signal) =>
            promptConnectApproval(root, approval, signal, {
              allowRememberOrigin: true,
              brandName,
            }),
          onAccountUnsupported: () => {
            renderConnectError(root, 'account_unsupported', {
              walletHref: '/',
              brandName,
              keepOpen: true,
              onClose: closeWindow,
            })
          },
          onClose: info => {
            session?.close()
            if (info?.keepWindowOpen) {
              return
            }
            closeWindow()
          },
        })
      } catch {
        port.close()
        renderConnectError(root, 'unavailable', {
          walletHref: '/',
          brandName,
          keepOpen: true,
          onClose: closeWindow,
        })
      }
    })()
  })

  win.addEventListener('pagehide', cleanup, { once: true })
  return cleanup
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('frank-connect')
  if (root) {
    runWebConnect(root, window)
  }
}
