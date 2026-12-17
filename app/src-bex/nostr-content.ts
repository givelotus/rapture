import { FRANK_NOSTR_BRIDGE_CHANNEL } from './nostr-channel'
import {
  sendRuntimeMessage,
  type ExtensionRuntimeScope,
} from './runtime-adapter'

export function installNostrContentBridge(
  win: Window & Record<string, unknown>,
  runtimeScope?: ExtensionRuntimeScope,
): () => void {
  if (!win || typeof win.addEventListener !== 'function') {
    return () => {
      // No bridge installed in non-window context.
    }
  }

  const postResponse = (
    id: string,
    payload: { result?: unknown; error?: { code?: number; message: string } },
  ) => {
    const targetOrigin =
      win.location?.origin && win.location.origin !== 'null'
        ? win.location.origin
        : '*'
    win.postMessage(
      {
        channel: FRANK_NOSTR_BRIDGE_CHANNEL,
        direction: 'to-inpage',
        type: 'nostr-response',
        id,
        ...payload,
      },
      targetOrigin,
    )
  }

  const handleWindowMessage = async (event: MessageEvent) => {
    if (event.source !== win) return
    const data = event.data
    if (
      !data ||
      typeof data !== 'object' ||
      data.channel !== FRANK_NOSTR_BRIDGE_CHANNEL ||
      data.direction !== 'to-content' ||
      data.type !== 'nostr-request' ||
      typeof data.id !== 'string'
    ) {
      return
    }

    // Only top-level documents may request NIP-07 Nostr signing or public keys.
    if (win.top && win.top !== win) {
      postResponse(data.id, {
        error: {
          code: 4100,
          message: 'Nostr sign-in is only available in top-level pages.',
        },
      })
      return
    }

    if (data.method !== 'getPublicKey' && data.method !== 'signEvent') {
      postResponse(data.id, {
        error: {
          code: -32601,
          message: 'Unsupported Nostr method.',
        },
      })
      return
    }

    try {
      const response = (await sendRuntimeMessage(
        {
          channel: FRANK_NOSTR_BRIDGE_CHANNEL,
          type: 'nostr-request',
          method: data.method,
          ...(data.event !== undefined ? { event: data.event } : {}),
        },
        runtimeScope,
      )) as
        | {
            ok?: boolean
            result?: unknown
            error?: { code?: number; message: string }
          }
        | undefined

      if (response?.ok) {
        postResponse(data.id, { result: response.result })
      } else {
        postResponse(data.id, {
          error: response?.error ?? {
            code: -32603,
            message: 'Nostr request failed.',
          },
        })
      }
    } catch (error) {
      postResponse(data.id, {
        error: {
          code: -32603,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'Extension connection unavailable. Reload the page and try again.',
        },
      })
    }
  }

  win.addEventListener('message', handleWindowMessage)
  return () => {
    win.removeEventListener?.('message', handleWindowMessage)
  }
}
