/** @jest-environment jsdom */

import {
  memoryGrantStore,
  WalletConnectError,
  type WalletAuthenticateResult,
} from '@givelotus/browser-connect/wallet'
import { runWebConnect } from './web'
import type { LiveCustodySession } from './approval'

function createMockPortPair() {
  let leftHandler: ((event: MessageEvent) => void) | null = null
  let rightHandler: ((event: MessageEvent) => void) | null = null
  let leftClosed = false
  let rightClosed = false
  const leftReceived: unknown[] = []
  const rightReceived: unknown[] = []

  const makePort = (side: 'left' | 'right') => {
    const port: any = {
      start() {
        // MessagePort.start() no-op for mock port
      },
      close() {
        if (side === 'left') leftClosed = true
        else rightClosed = true
      },
      postMessage(data: unknown) {
        queueMicrotask(() => {
          const event = { data, isTrusted: true } as MessageEvent
          if (side === 'left') {
            if (rightClosed) return
            rightReceived.push(data)
            rightHandler?.(event)
          } else {
            if (leftClosed) return
            leftReceived.push(data)
            leftHandler?.(event)
          }
        })
      },
      set onmessage(fn: ((event: MessageEvent) => void) | null) {
        if (side === 'left') leftHandler = fn
        else rightHandler = fn
      },
      get onmessage() {
        return side === 'left' ? leftHandler : rightHandler
      },
      onmessageerror: null,
    }
    return port as MessagePort
  }

  return {
    clientPort: makePort('left'),
    walletPort: makePort('right'),
    clientReceived: leftReceived,
    isClientClosed: () => leftClosed,
    isWalletClosed: () => rightClosed,
  }
}

const clickHandlers = new WeakMap<EventTarget, Array<(event: Event) => void>>()
const origAddEventListener = EventTarget.prototype.addEventListener
beforeAll(() => {
  EventTarget.prototype.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type === 'click' && typeof listener === 'function') {
      const list = clickHandlers.get(this) ?? []
      list.push(listener as (event: Event) => void)
      clickHandlers.set(this, list)
    }
    return origAddEventListener.call(this, type, listener, options)
  }
})
afterAll(() => {
  EventTarget.prototype.addEventListener = origAddEventListener
})

function dispatchTrustedClick(button: HTMLButtonElement) {
  const handlers = clickHandlers.get(button) ?? []
  expect(handlers.length).toBeGreaterThan(0)
  for (const fn of [...handlers]) {
    fn({ isTrusted: true } as unknown as MouseEvent)
  }
}

describe('/connect web popup', () => {
  it('renders no_opener guidance when opened without opener or #origin hint', () => {
    const root = document.createElement('main')
    const closeWindow = jest.fn()
    const fakeWin = {
      top: null as any,
      opener: null,
      location: { hash: '' },
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      close: closeWindow,
    } as unknown as Window
    ;(fakeWin as any).top = fakeWin

    runWebConnect(root, fakeWin, {
      brandName: 'Rapture',
      brandId: 'rapture',
      closeWindow,
    })

    expect(root.textContent).toContain('Rapture')
    const closeBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="connect-close"]',
    )
    expect(closeBtn).not.toBeNull()
    dispatchTrustedClick(closeBtn!)
    expect(closeWindow).toHaveBeenCalledTimes(1)
  })

  it('ignores untrusted handshake messages and keeps popup open on account_unsupported', async () => {
    const root = document.createElement('main')
    const closeWindow = jest.fn()
    const listeners = new Map<string, Set<(e: any) => void>>()
    const openerPostMessage = jest.fn()
    const opener = { postMessage: openerPostMessage }
    const fakeWin: any = {
      opener,
      location: { hash: '#origin=https%3A%2F%2Fshop.example' },
      localStorage: window.localStorage,
      addEventListener(type: string, fn: (e: any) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: (e: any) => void) {
        listeners.get(type)?.delete(fn)
      },
      close: closeWindow,
    }
    fakeWin.top = fakeWin

    const session: LiveCustodySession = {
      keys: {
        isUnlocked: async () => true,
        derivePublicKey: async () => {
          throw new WalletConnectError(
            'account_unsupported',
            'Rootless account',
          )
        },
        signChallenge: async () => {
          throw new WalletConnectError(
            'account_unsupported',
            'Rootless account',
          )
        },
      },
      assertLive: async () => undefined,
      close: jest.fn(),
    }

    const stop = runWebConnect(root, fakeWin as Window, {
      brandName: 'Rapture',
      brandId: 'rapture',
      grants: memoryGrantStore(),
      openSession: async () => session,
      closeWindow,
    })

    expect(openerPostMessage).toHaveBeenCalledWith(
      { protocol: 'browser-connect/1', type: 'wallet-ready' },
      'https://shop.example',
    )

    const { clientPort, walletPort, clientReceived } = createMockPortPair()

    // Untrusted MessageEvent must be ignored
    for (const fn of listeners.get('message') ?? []) {
      fn({
        isTrusted: false,
        source: opener,
        origin: 'https://shop.example',
        ports: [walletPort],
        data: { protocol: 'browser-connect/1', type: 'handshake-init' },
      })
    }
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(clientReceived).toHaveLength(0)

    // Trusted MessageEvent from exact opener + hintOrigin establishes port
    for (const fn of listeners.get('message') ?? []) {
      fn({
        isTrusted: true,
        source: opener,
        origin: 'https://shop.example',
        ports: [walletPort],
        data: { protocol: 'browser-connect/1', type: 'handshake-init' },
      })
    }
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(clientReceived[0]).toMatchObject({
      protocol: 'browser-connect/1',
      type: 'handshake-ack',
    })

    const now = Date.now()
    clientPort.postMessage({
      protocol: 'browser-connect/1',
      id: 'req-unsupported',
      method: 'wallet_authenticate',
      nonce: '0123456789abcdef0123456789abcdef',
      issuedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      expiresAt: new Date(now + 120_000)
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z'),
      action: 'login',
    })

    await new Promise(resolve => setTimeout(resolve, 30))
    const approveBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="connect-approve"]',
    )
    expect(approveBtn).not.toBeNull()
    dispatchTrustedClick(approveBtn!)

    await new Promise(resolve => setTimeout(resolve, 50))
    // RP received structured account_unsupported immediately
    expect(clientReceived[1]).toMatchObject({
      protocol: 'browser-connect/1',
      id: 'req-unsupported',
      error: { code: 'account_unsupported' },
    })
    // Popup MUST stay open with recovery guidance + explicit Close button
    expect(closeWindow).not.toHaveBeenCalled()
    expect(root.textContent).toContain('Rapture')
    const closeBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="connect-close"]',
    )
    expect(closeBtn).not.toBeNull()
    dispatchTrustedClick(closeBtn!)
    expect(closeWindow).toHaveBeenCalledTimes(1)
    stop()
  })

  it('completes auth and closes popup on approval', async () => {
    const root = document.createElement('main')
    const closeWindow = jest.fn()
    const listeners = new Map<string, Set<(e: any) => void>>()
    const opener = { postMessage: jest.fn() }
    const fakeWin: any = {
      opener,
      location: { hash: '#origin=https%3A%2F%2Fshop.example' },
      localStorage: window.localStorage,
      addEventListener(type: string, fn: (e: any) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: (e: any) => void) {
        listeners.get(type)?.delete(fn)
      },
      close: closeWindow,
    }
    fakeWin.top = fakeWin

    const signedResult: WalletAuthenticateResult = {
      scheme: 'browser-connect-auth/1',
      pubkey: 'a'.repeat(64),
      signature: 'b'.repeat(128),
      origin: 'https://shop.example',
      nonce: '0123456789abcdef0123456789abcdef',
      issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      expiresAt: new Date(Date.now() + 120_000)
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z'),
      action: 'login',
    }
    const session: LiveCustodySession = {
      keys: {
        isUnlocked: async () => true,
        derivePublicKey: async () => signedResult.pubkey,
        signChallenge: async () => signedResult,
      },
      assertLive: async () => undefined,
      close: jest.fn(),
    }

    runWebConnect(root, fakeWin as Window, {
      brandName: 'Rapture',
      brandId: 'rapture',
      grants: memoryGrantStore(),
      openSession: async () => session,
      closeWindow,
    })

    const { clientPort, walletPort, clientReceived } = createMockPortPair()
    for (const fn of listeners.get('message') ?? []) {
      fn({
        isTrusted: true,
        source: opener,
        origin: 'https://shop.example',
        ports: [walletPort],
        data: { protocol: 'browser-connect/1', type: 'handshake-init' },
      })
    }
    await new Promise(resolve => setTimeout(resolve, 20))
    clientPort.postMessage({
      protocol: 'browser-connect/1',
      id: 'req-ok',
      method: 'wallet_authenticate',
      nonce: signedResult.nonce,
      issuedAt: signedResult.issuedAt,
      expiresAt: signedResult.expiresAt,
      action: 'login',
    })
    await new Promise(resolve => setTimeout(resolve, 30))
    const approveBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="connect-approve"]',
    )
    expect(approveBtn).not.toBeNull()
    dispatchTrustedClick(approveBtn!)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(clientReceived[1]).toMatchObject({
      protocol: 'browser-connect/1',
      id: 'req-ok',
      result: signedResult,
    })
    expect(closeWindow).toHaveBeenCalledTimes(1)
  })
})
