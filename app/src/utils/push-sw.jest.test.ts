import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'

type SwListener = (event: Record<string, unknown>) => void

interface MockSwClient {
  focused: boolean
  visibilityState?: 'visible' | 'hidden'
  postMessage: jest.Mock
  focus?: jest.Mock
}

function loadPushSw(clients: MockSwClient[]) {
  const listeners = new Map<string, SwListener>()
  const showNotification = jest.fn(async () => undefined)
  const sw = {
    addEventListener: (type: string, fn: SwListener) => {
      listeners.set(type, fn)
    },
    clients: {
      matchAll: jest.fn(async () => clients),
      openWindow: jest.fn(async () => undefined),
    },
    registration: {
      showNotification,
    },
  }
  const source = readFileSync(
    resolve(__dirname, '../../src-pwa/push-sw.js'),
    'utf8',
  )
  const context = vm.createContext({
    self: sw,
    appProductName: 'Rapture',
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    JSON,
    String,
    encodeURIComponent,
  })
  vm.runInContext(source, context)

  async function firePush(rawText: string | null) {
    const pushHandler = listeners.get('push')
    if (!pushHandler) throw new Error('push listener not registered')
    let waitPromise: Promise<unknown> | undefined
    pushHandler({
      data: rawText === null ? null : { text: () => rawText },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p
      },
    })
    if (waitPromise) {
      await waitPromise
    }
  }

  function fireMessage(data: Record<string, unknown>) {
    const msgHandler = listeners.get('message')
    if (!msgHandler) throw new Error('message listener not registered')
    msgHandler({ data })
  }

  return { sw, showNotification, firePush, fireMessage }
}

describe('push-sw.js iOS/WebKit userVisibleOnly: true compliance (C8)', () => {
  it('shows full visible notification when no client windows are open', async () => {
    const { showNotification, firePush } = loadPushSw([])
    await firePush(JSON.stringify({ type: 'sync' }))

    expect(showNotification).toHaveBeenCalledTimes(1)
    expect(showNotification).toHaveBeenCalledWith(
      'Rapture',
      expect.objectContaining({
        tag: 'frank-blind-wakeup-sync',
        renotify: false,
        silent: false,
      }),
    )
  })

  it('unconditionally calls showNotification with silent: true when a visible foreground client handles sync', async () => {
    const client: MockSwClient = {
      focused: true,
      visibilityState: 'visible',
      postMessage: jest.fn(),
    }
    const { showNotification, firePush } = loadPushSw([client])
    await firePush(JSON.stringify({ type: 'sync' }))

    expect(client.postMessage).toHaveBeenCalledTimes(1)
    expect(showNotification).toHaveBeenCalledTimes(1)
    expect(showNotification).toHaveBeenCalledWith(
      'Rapture',
      expect.objectContaining({
        tag: 'frank-blind-wakeup-sync',
        renotify: false,
        silent: true,
      }),
    )
  })

  it('calls showNotification with silent: true when a background client acknowledges within the grace window', async () => {
    const client: MockSwClient = {
      focused: false,
      visibilityState: 'hidden',
      postMessage: jest.fn(),
    }
    const { showNotification, firePush, fireMessage } = loadPushSw([client])
    client.postMessage.mockImplementation(() => {
      fireMessage({ type: 'FRANK_BLIND_WAKEUP_HANDLED' })
    })
    await firePush(JSON.stringify({ type: 'sync' }))

    expect(showNotification).toHaveBeenCalledTimes(1)
    expect(showNotification).toHaveBeenCalledWith(
      'Rapture',
      expect.objectContaining({
        tag: 'frank-blind-wakeup-sync',
        renotify: false,
        silent: true,
      }),
    )
  })

  it('still calls showNotification silently on malformed/unknown payloads to satisfy userVisibleOnly: true', async () => {
    const { showNotification, firePush } = loadPushSw([])
    await firePush('{"unexpected":true}')

    expect(showNotification).toHaveBeenCalledTimes(1)
    expect(showNotification).toHaveBeenCalledWith(
      'Rapture',
      expect.objectContaining({
        tag: 'frank-blind-wakeup-sync',
        renotify: false,
        silent: true,
      }),
    )
  })
})
