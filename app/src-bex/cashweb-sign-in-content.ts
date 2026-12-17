import {
  BROWSER_CONNECT_PROTOCOL,
  createWalletConnectMessages,
  errorResponse,
  handshakeAck,
  handshakeOffer,
  isHandshakeDiscover,
  isHandshakeInit,
  isTrustedPortEvent,
  normalizeOrigin,
  WalletConnectError,
} from '@givelotus/browser-connect/wallet'
import { getActiveBrand } from '../src/config/brand'
import {
  CONNECT_DOCUMENT_PORT,
  connectWalletId,
  type ConnectRuntimePort,
} from './cashweb-sign-in-channel'

const CONTENT_GUARD_KEY = '__FRANK_BROWSER_CONNECT_CONTENT_CLEANUP__'

export function installCashWebSignInContent(
  win: Window & Record<string, unknown>,
  runtime:
    { connect?: (options: { name: string }) => ConnectRuntimePort } | undefined,
): () => void {
  const existingCleanup = win?.[CONTENT_GUARD_KEY]
  if (typeof existingCleanup === 'function') {
    try {
      ;(existingCleanup as () => void)()
    } catch {
      // Ignore cleanup errors from prior injection.
    }
  }
  if (
    !win ||
    win.top !== win ||
    !runtime ||
    typeof runtime.connect !== 'function'
  ) {
    return () => undefined
  }
  let origin: string
  try {
    origin = normalizeOrigin(win.location?.origin)
  } catch {
    return () => undefined
  }

  const brand = getActiveBrand()
  const walletId = connectWalletId()
  const walletName = brand.productName
  const messages = createWalletConnectMessages(walletName)
  const activePorts = new Set<() => void>()

  const closeAll = () => {
    for (const stop of Array.from(activePorts)) {
      stop()
    }
    activePorts.clear()
  }

  // Click-only cancelable DOM probe (C5): zero passive fingerprinting.
  const onProbe = (event: Event) => {
    if (!event.cancelable) return
    if (!win.navigator?.userActivation?.isActive) return
    event.preventDefault()
  }

  const onMessage = (event: MessageEvent) => {
    if (event.isTrusted !== true) return
    if (event.source !== win) return
    let eventOrigin: string
    try {
      eventOrigin = normalizeOrigin(event.origin)
    } catch {
      return
    }
    if (eventOrigin !== origin) return

    if (isHandshakeDiscover(event.data)) {
      if (!win.navigator?.userActivation?.isActive) return
      win.postMessage(
        handshakeOffer({
          discoveryId: event.data.discoveryId,
          walletId,
          name: walletName,
        }),
        origin,
      )
      return
    }

    if (!isHandshakeInit(event.data, walletId)) return
    if (!event.ports || event.ports.length !== 1) return
    if (!win.navigator?.userActivation?.isActive) return

    const pagePort = event.ports[0]!
    let bgPort: ConnectRuntimePort | undefined
    let closed = false

    const stop = () => {
      if (closed) return
      closed = true
      activePorts.delete(stop)
      try {
        pagePort.close()
      } catch {
        // already closed
      }
      try {
        bgPort?.disconnect()
      } catch {
        // already disconnected
      }
    }

    try {
      bgPort = runtime.connect({ name: CONNECT_DOCUMENT_PORT })
    } catch {
      try {
        pagePort.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          type: 'handshake-error',
          error: { code: 'unavailable', message: messages.unavailable },
        })
      } finally {
        stop()
      }
      return
    }

    activePorts.add(stop)

    bgPort.onDisconnect.addListener(() => {
      stop()
    })

    bgPort.onMessage.addListener(reply => {
      if (closed) return
      try {
        pagePort.postMessage(reply)
      } catch {
        stop()
      }
    })

    pagePort.onmessage = (portEvent: MessageEvent) => {
      if (closed) return
      if (!isTrustedPortEvent(portEvent)) return
      try {
        bgPort!.postMessage(portEvent.data)
      } catch {
        const id =
          typeof portEvent.data === 'object' &&
          portEvent.data !== null &&
          typeof (portEvent.data as { id?: unknown }).id === 'string'
            ? (portEvent.data as { id: string }).id
            : ''
        try {
          pagePort.postMessage(
            errorResponse(
              id,
              new WalletConnectError('disconnected', messages.disconnected),
              walletName,
            ),
          )
        } catch {
          // ignore
        }
        stop()
      }
    }
    pagePort.onmessageerror = () => stop()
    pagePort.start()
    pagePort.postMessage(
      handshakeAck({
        walletId,
        name: walletName,
      }),
    )
  }

  win.addEventListener('browser-connect:probe', onProbe)
  win.addEventListener('message', onMessage)
  win.addEventListener('pagehide', closeAll)
  win.addEventListener('popstate', closeAll)
  win.addEventListener('hashchange', closeAll)

  const cleanup = () => {
    closeAll()
    win.removeEventListener('browser-connect:probe', onProbe)
    win.removeEventListener('message', onMessage)
    win.removeEventListener('pagehide', closeAll)
    win.removeEventListener('popstate', closeAll)
    win.removeEventListener('hashchange', closeAll)
    if (win[CONTENT_GUARD_KEY] === cleanup) {
      delete win[CONTENT_GUARD_KEY]
    }
  }
  win[CONTENT_GUARD_KEY] = cleanup
  return cleanup
}
