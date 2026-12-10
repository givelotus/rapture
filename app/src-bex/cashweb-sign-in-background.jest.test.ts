import { installCashWebSignInBackground } from './cashweb-sign-in-background'
import { installCashWebSignInContent } from './cashweb-sign-in-content'
import {
  CONNECT_APPROVAL_PAGE,
  CONNECT_APPROVAL_PORT,
  CONNECT_DOCUMENT_PORT,
  CONNECT_GRANT_STORAGE_PREFIX,
  connectWalletId,
  type ConnectRuntimePort,
} from './cashweb-sign-in-channel'

function createMockPort(name: string, sender?: ConnectRuntimePort['sender']) {
  const messageListeners: Array<(msg: unknown) => void> = []
  const disconnectListeners: Array<() => void> = []
  const posted: unknown[] = []
  let disconnected = false
  const port: ConnectRuntimePort & {
    posted: unknown[]
    emitMessage: (msg: unknown) => void
    emitDisconnect: () => void
    isDisconnected: () => boolean
  } = {
    name,
    sender,
    posted,
    postMessage(msg: unknown) {
      posted.push(msg)
    },
    disconnect() {
      disconnected = true
      for (const fn of [...disconnectListeners]) fn()
    },
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn)
      },
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListeners.push(fn)
      },
    },
    emitMessage(msg: unknown) {
      for (const fn of [...messageListeners]) fn(msg)
    },
    emitDisconnect() {
      disconnected = true
      for (const fn of [...disconnectListeners]) fn()
    },
    isDisconnected: () => disconnected,
  }
  return port
}

function createMockExtensionScope() {
  const onConnectListeners: Array<(port: ConnectRuntimePort) => void> = []
  const onRemovedListeners: Array<(tabId: number) => void> = []
  const onUpdatedListeners: Array<
    (tabId: number, changes: { status?: string; url?: string }) => void
  > = []
  const onReplacedListeners: Array<(added: number, removed: number) => void> =
    []
  const storageMap = new Map<string, unknown>()
  const createdWindows: Array<{ id: number; url: string }> = []
  const removedWindowIds: number[] = []
  let nextWinId = 100

  const api = {
    runtime: {
      id: 'ext-test-id',
      getURL: (p: string) => `chrome-extension://ext-test-id/${p}`,
      onConnect: {
        addListener: (fn: (port: ConnectRuntimePort) => void) =>
          onConnectListeners.push(fn),
        removeListener: (fn: (port: ConnectRuntimePort) => void) => {
          const idx = onConnectListeners.indexOf(fn)
          if (idx >= 0) onConnectListeners.splice(idx, 1)
        },
      },
    },
    storage: {
      local: {
        async get(keys?: string | string[] | null) {
          if (keys === null || keys === undefined) {
            return Object.fromEntries(storageMap.entries())
          }
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const k of list) {
            if (storageMap.has(k)) out[k] = storageMap.get(k)
          }
          return out
        },
        async set(items: Record<string, unknown>) {
          for (const [k, v] of Object.entries(items)) storageMap.set(k, v)
        },
        async remove(keys: string | string[]) {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const k of list) storageMap.delete(k)
        },
      },
    },
    windows: {
      async create(opts: { url: string }) {
        const id = ++nextWinId
        createdWindows.push({ id, url: opts.url })
        return { id, tabs: [{ id: id + 1000, windowId: id }] }
      },
      async remove(id: number) {
        removedWindowIds.push(id)
      },
      async update(id: number) {
        return { id }
      },
      onRemoved: {
        addListener: jest.fn(),
        removeListener: jest.fn(),
      },
    },
    tabs: {
      onRemoved: {
        addListener: (fn: (tabId: number) => void) =>
          onRemovedListeners.push(fn),
        removeListener: jest.fn(),
      },
      onUpdated: {
        addListener: (
          fn: (
            tabId: number,
            changes: { status?: string; url?: string },
          ) => void,
        ) => onUpdatedListeners.push(fn),
        removeListener: jest.fn(),
      },
      onReplaced: {
        addListener: (fn: (added: number, removed: number) => void) =>
          onReplacedListeners.push(fn),
        removeListener: jest.fn(),
      },
    },
  }

  return {
    scope: { chrome: api },
    api,
    storageMap,
    createdWindows,
    removedWindowIds,
    connect: (port: ConnectRuntimePort) => {
      for (const fn of [...onConnectListeners]) fn(port)
    },
    emitTabUpdated: (
      tabId: number,
      changes: { status?: string; url?: string },
    ) => {
      for (const fn of [...onUpdatedListeners]) fn(tabId, changes)
    },
  }
}

function validAuthRequest(id = 'req-1') {
  const now = Date.now()
  return {
    protocol: 'browser-connect/1',
    id,
    method: 'wallet_authenticate',
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expiresAt: new Date(now + 120_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    action: 'login',
  }
}

describe('browser-connect/1 extension background & content', () => {
  it('handles wallet_disconnect via per-origin storage key without opening approval window', async () => {
    const env = createMockExtensionScope()
    env.storageMap.set(`${CONNECT_GRANT_STORAGE_PREFIX}https://shop.example`, {
      origin: 'https://shop.example',
      pubkey: 'a'.repeat(64),
      createdAt: '2026-12-08T00:00:00Z',
      expiresAt: '2027-01-07T00:00:00Z',
    })
    const dispose = installCashWebSignInBackground(env.scope)

    const docPort = createMockPort(CONNECT_DOCUMENT_PORT, {
      id: 'ext-test-id',
      frameId: 0,
      url: 'https://shop.example/account',
      // sender.origin omitted intentionally (Safari/Firefox compat)
      tab: { id: 7 },
    })
    env.connect(docPort)
    docPort.emitMessage({
      protocol: 'browser-connect/1',
      id: 'disc-1',
      method: 'wallet_disconnect',
    })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(env.createdWindows).toHaveLength(0)
    expect(
      env.storageMap.has(`${CONNECT_GRANT_STORAGE_PREFIX}https://shop.example`),
    ).toBe(false)
    expect(docPort.posted[0]).toMatchObject({
      protocol: 'browser-connect/1',
      id: 'disc-1',
      result: { disconnected: true },
    })
    dispose()
  })

  it('enforces single-pending-approval mutex (busy) and keeps approval window open on account_unsupported', async () => {
    const env = createMockExtensionScope()
    const dispose = installCashWebSignInBackground(env.scope)

    const docPort1 = createMockPort(CONNECT_DOCUMENT_PORT, {
      id: 'ext-test-id',
      frameId: 0,
      url: 'https://shop.example/login',
      origin: 'https://shop.example',
      documentLifecycle: 'active',
      tab: { id: 11 },
    })
    env.connect(docPort1)
    docPort1.emitMessage(validAuthRequest('req-1'))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(env.createdWindows).toHaveLength(1)
    expect(env.createdWindows[0]!.url).toContain(CONNECT_APPROVAL_PAGE)

    // Second concurrent request gets structured 'busy' error
    const docPort2 = createMockPort(CONNECT_DOCUMENT_PORT, {
      id: 'ext-test-id',
      frameId: 0,
      url: 'https://other.example/login',
      tab: { id: 12 },
    })
    env.connect(docPort2)
    docPort2.emitMessage(validAuthRequest('req-2'))
    expect(docPort2.posted[0]).toMatchObject({
      protocol: 'browser-connect/1',
      id: 'req-2',
      error: { code: 'busy' },
    })

    // Approval window connects and returns account_unsupported
    const winId = env.createdWindows[0]!.id
    const approvalPort = createMockPort(CONNECT_APPROVAL_PORT, {
      id: 'ext-test-id',
      frameId: 0,
      url: `chrome-extension://ext-test-id/${CONNECT_APPROVAL_PAGE}`,
      tab: { id: winId + 1000, windowId: winId },
    })
    env.connect(approvalPort)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(approvalPort.posted[0]).toMatchObject({
      origin: 'https://shop.example',
    })

    approvalPort.emitMessage({
      protocol: 'browser-connect/1',
      id: 'req-1',
      error: {
        code: 'account_unsupported',
        message: 'Restore your account from backup.',
      },
    })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(docPort1.posted[0]).toMatchObject({
      protocol: 'browser-connect/1',
      id: 'req-1',
      error: { code: 'account_unsupported' },
    })
    // Approval window MUST stay open on account_unsupported
    expect(env.removedWindowIds).toHaveLength(0)
    dispose()
  })

  it('cancels pending approval on tab navigation', async () => {
    const env = createMockExtensionScope()
    const dispose = installCashWebSignInBackground(env.scope)
    const docPort = createMockPort(CONNECT_DOCUMENT_PORT, {
      id: 'ext-test-id',
      frameId: 0,
      url: 'https://shop.example/login',
      tab: { id: 42 },
    })
    env.connect(docPort)
    docPort.emitMessage(validAuthRequest('req-nav'))
    await new Promise(resolve => setTimeout(resolve, 10))

    env.emitTabUpdated(42, { status: 'loading' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(docPort.posted[0]).toMatchObject({
      protocol: 'browser-connect/1',
      id: 'req-nav',
      error: { code: 'disconnected' },
    })
    expect(env.removedWindowIds).toHaveLength(1)
    dispose()
  })

  it('content script enforces click-only probe and targeted handshake-discover/handshake-init', () => {
    const listeners = new Map<string, Set<(e: any) => void>>()
    const postMessage = jest.fn()
    let userActive = false
    const fakeWin: any = {
      location: { origin: 'https://shop.example' },
      navigator: {
        get userActivation() {
          return { isActive: userActive }
        },
      },
      postMessage,
      addEventListener(type: string, fn: (e: any) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: (e: any) => void) {
        listeners.get(type)?.delete(fn)
      },
    }
    fakeWin.top = fakeWin

    const bgPort = createMockPort(CONNECT_DOCUMENT_PORT)
    const runtime = { connect: jest.fn(() => bgPort) }
    const cleanup = installCashWebSignInContent(fakeWin, runtime)

    // Probe without user activation is NOT canceled (zero passive fingerprint)
    const passiveProbe = {
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
    }
    for (const fn of listeners.get('browser-connect:probe') ?? [])
      fn(passiveProbe)
    expect(passiveProbe.defaultPrevented).toBe(false)

    // Probe with user activation IS canceled
    userActive = true
    const activeProbe = {
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
    }
    for (const fn of listeners.get('browser-connect:probe') ?? [])
      fn(activeProbe)
    expect(activeProbe.defaultPrevented).toBe(true)

    // handshake-discover replies with handshake-offer
    for (const fn of listeners.get('message') ?? []) {
      fn({
        isTrusted: true,
        source: fakeWin,
        origin: 'https://shop.example',
        data: {
          protocol: 'browser-connect/1',
          type: 'handshake-discover',
          discoveryId: 'disc-abc',
        },
      })
    }
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'browser-connect/1',
        type: 'handshake-offer',
        discoveryId: 'disc-abc',
        walletId: connectWalletId(),
      }),
      'https://shop.example',
    )

    // handshake-init targeted at a DIFFERENT wallet is ignored
    const portOther: any = {
      start: jest.fn(),
      postMessage: jest.fn(),
      close: jest.fn(),
    }
    for (const fn of listeners.get('message') ?? []) {
      fn({
        isTrusted: true,
        source: fakeWin,
        origin: 'https://shop.example',
        ports: [portOther],
        data: {
          protocol: 'browser-connect/1',
          type: 'handshake-init',
          targetWalletId: 'vase-extension',
        },
      })
    }
    expect(runtime.connect).not.toHaveBeenCalled()

    // handshake-init targeted at this wallet connects and sends handshake-ack
    const portSelf: any = {
      start: jest.fn(),
      postMessage: jest.fn(),
      close: jest.fn(),
    }
    for (const fn of listeners.get('message') ?? []) {
      fn({
        isTrusted: true,
        source: fakeWin,
        origin: 'https://shop.example',
        ports: [portSelf],
        data: {
          protocol: 'browser-connect/1',
          type: 'handshake-init',
          targetWalletId: connectWalletId(),
        },
      })
    }
    expect(runtime.connect).toHaveBeenCalledWith({
      name: CONNECT_DOCUMENT_PORT,
    })
    expect(portSelf.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'browser-connect/1',
        type: 'handshake-ack',
        walletId: connectWalletId(),
      }),
    )
    cleanup()
  })
})
