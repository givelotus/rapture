/** @jest-environment node */
import {
  CASHWEB_SIGN_IN_ASSERTION,
  CASHWEB_SIGN_IN_REQUEST,
} from '@frank/codec/cashweb-sign-in'
import { installCashWebSignInBackground } from './cashweb-sign-in-background'
import {
  SIGN_IN_APPROVAL_PAGE,
  SIGN_IN_APPROVAL_PORT,
  SIGN_IN_DOCUMENT_PORT,
  type SignInPort,
} from './cashweb-sign-in-channel'

function event<T extends unknown[]>() {
  const listeners = new Set<(...values: T) => void>()
  return {
    addListener: (listener: (...values: T) => void) => listeners.add(listener),
    removeListener: (listener: (...values: T) => void) =>
      listeners.delete(listener),
    fire: (...values: T) => listeners.forEach(listener => listener(...values)),
  }
}
const walletOrigin = 'chrome-extension://cashweb-extension'
const runtimeId = 'cashweb-extension'
const origin = 'https://shop.example'
const now = 1_800_000_010
const id = '6ecbe945-2f8a-47f1-a966-8629812eb1b2'
const nonce = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const request = {
  type: CASHWEB_SIGN_IN_REQUEST,
  origin,
  nonce,
  issuedAt: now,
  expiresAt: now + 180,
}
const assertion = {
  type: CASHWEB_SIGN_IN_ASSERTION,
  nonce,
  publicKey: 'jcy1GKko8H63y3RM1uVjshAD0G8M_SGI81DWeayHLRs',
  signature:
    'pYUsd1f7htQP-1VLlnh7YnmbduRVmq4ryYH9gvJ_rMTqM6SWRu0HSlmQDNwtpn32AavzHBgPtogP-e9SlzOqBw',
}

function fixture() {
  const tabs = {
    onUpdated: event<[number, { status?: string; url?: string }]>(),
    onRemoved: event<[number]>(),
    onReplaced: event<[number, number]>(),
  }
  const runtime = {
    id: runtimeId,
    getURL: (path: string) => walletOrigin + '/' + path,
    onConnect: event<[SignInPort]>(),
  }
  const windowRemoved = event<[number]>()
  const windows = {
    onRemoved: windowRemoved,
    create: jest.fn(async () => ({ id: 71 })),
    remove: jest.fn(async (id: number) => windowRemoved.fire(id)),
    update: jest.fn(async () => undefined),
  }
  const dispose = installCashWebSignInBackground({
    chrome: { windows, runtime, tabs },
  })
  const document = {
    frameId: 0,
    id: runtimeId,
    url: origin + '/cart',
    origin,
    documentId: 'original-document',
    documentLifecycle: 'active',
    tab: { id: 10, windowId: 70 },
  }
  const popup = {
    frameId: 0,
    id: runtimeId,
    url: runtime.getURL(SIGN_IN_APPROVAL_PAGE),
    documentId: 'wallet-approval',
    documentLifecycle: 'active',
    tab: { id: 11, windowId: 71 },
  }
  function port(name: string, sender: SignInPort['sender']) {
    const onMessage = event<[unknown]>()
    const onDisconnect = event<[]>()
    const channel = {
      name,
      sender,
      onMessage,
      onDisconnect,
      postMessage: jest.fn(),
      disconnect: jest.fn(() => onDisconnect.fire()),
    }
    runtime.onConnect.fire(channel)
    return channel
  }
  return {
    tabs,
    windows,
    dispose,
    document: (changes?: Partial<typeof document>) =>
      port(SIGN_IN_DOCUMENT_PORT, { ...document, ...changes }),
    popup: (changes?: Partial<typeof popup>) =>
      port(SIGN_IN_APPROVAL_PORT, { ...popup, ...changes }),
  }
}
const settled = () => new Promise<void>(resolve => setImmediate(resolve))
beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(now * 1000))
afterEach(() => jest.restoreAllMocks())

it('opens the extension-owned prompt and delivers once only to the requesting document', async () => {
  const f = fixture()
  const caller = f.document()
  const uninvolved = f.document({ documentId: 'other-document' })
  expect(f.windows.create).not.toHaveBeenCalled()
  caller.onMessage.fire({ id, request })
  const unownedPopup = f.popup({ tab: { id: 22, windowId: 99 } })
  const approval = f.popup()
  await settled()
  expect(unownedPopup.disconnect).toHaveBeenCalled()
  expect(f.windows.create.mock.calls).toHaveLength(1)
  expect(approval.postMessage).toHaveBeenCalledWith({ id, request })
  expect(caller.postMessage).not.toHaveBeenCalled()
  approval.onMessage.fire({ id, assertion })
  approval.onMessage.fire({ id, assertion })
  expect(caller.postMessage.mock.calls).toEqual([[{ id, assertion }]])
  expect(uninvolved.postMessage).not.toHaveBeenCalled()
  await settled()
  expect(f.windows.remove).toHaveBeenCalledWith(71)
  f.dispose()
})

it('refuses subframes, opaque documents, mismatched origins and inactive documents', async () => {
  const f = fixture()
  for (const changes of [
    { frameId: 1 },
    { id: 'other-extension' },
    { origin: 'null' },
    { url: 'blob:https://shop.example/a' },
    { origin: 'https://wrong.example' },
    { documentLifecycle: 'cached' },
  ]) {
    const caller = f.document(changes)
    caller.onMessage.fire({ id, request })
    expect(caller.postMessage).toHaveBeenCalledWith({
      id,
      error: 'invalid_request',
    })
  }
  const foreign = f.document()
  foreign.onMessage.fire({
    id,
    request: { ...request, origin: 'https://wrong.example' },
  })
  expect(foreign.postMessage).toHaveBeenCalledWith({
    id,
    error: 'invalid_request',
  })
  expect(f.windows.create).not.toHaveBeenCalled()
  f.dispose()
})

it.each(['disconnect', 'navigation', 'replace', 'close', 'deny', 'restart'])(
  'revokes approval on %s and discards any later response',
  async cause => {
    const f = fixture()
    const caller = f.document()
    caller.onMessage.fire({ id, request })
    const approval = f.popup()
    await settled()
    if (cause === 'disconnect') caller.disconnect()
    if (cause === 'navigation') f.tabs.onUpdated.fire(10, { status: 'loading' })
    if (cause === 'replace') f.tabs.onReplaced.fire(12, 10)
    if (cause === 'close') f.windows.onRemoved.fire(71)
    if (cause === 'deny') approval.onMessage.fire({ id, error: 'denied' })
    if (cause === 'restart') f.dispose()
    approval.onMessage.fire({ id, assertion })
    const reusedTab = f.document({ documentId: 'replacement-document' })
    expect(reusedTab.postMessage).not.toHaveBeenCalled()
    if (cause === 'disconnect')
      expect(caller.postMessage).not.toHaveBeenCalled()
    else
      expect(caller.postMessage.mock.calls).toEqual([
        [{ id, error: cause === 'deny' ? 'denied' : 'cancelled' }],
      ])
    if (cause !== 'restart') f.dispose()
  },
)

it('checks expiry again when the wallet answers and never approves a competing click', async () => {
  const f = fixture()
  const caller = f.document()
  caller.onMessage.fire({ id, request })
  const duplicateClick = f.document()
  duplicateClick.onMessage.fire({ id, request })
  expect(duplicateClick.postMessage).toHaveBeenCalledWith({
    id,
    error: 'unavailable',
  })
  const approval = f.popup()
  await settled()
  jest.spyOn(Date, 'now').mockReturnValue(request.expiresAt * 1000)
  approval.onMessage.fire({ id, assertion })
  expect(caller.postMessage.mock.calls).toEqual([[{ id, error: 'expired' }]])
  f.dispose()
})
