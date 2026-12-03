/** @jest-environment jsdom */
import {
  getNostrPublicKeyFromMaterial,
  signNostrEventWithMaterial,
  verifySignedNostrEvent,
  type NostrMaterial,
} from '../src/accounts/custody/nostr'
import { mountNostrApprovalPage } from './nostr-approval'
import { installNostrBackground } from './nostr-background'
import { FRANK_NOSTR_BRIDGE_CHANNEL } from './nostr-channel'
import { installNostrContentBridge } from './nostr-content'
import { installNostrInpageProvider } from './nostr-inpage'

function createTestRuntime(material: NostrMaterial) {
  const listeners = new Set<(message: any, sender: any) => any>()
  const storageData: Record<string, any> = {}
  const tabRemovedListeners = new Set<(tabId: number) => void>()
  const tabUpdatedListeners = new Set<
    (tabId: number, changeInfo: { url?: string }) => void
  >()
  const windowRemovedListeners = new Set<(windowId: number) => void>()
  let nextWindowId = 100
  let openWindowId: number | null = null

  const runtime = {
    id: 'test-ext-id',
    getURL: (rel: string) => `chrome-extension://test-ext-id/${rel}`,
    onMessage: {
      addListener(fn: (msg: any, sender: any, sendResponse: any) => any) {
        listeners.add(fn)
      },
      removeListener(fn: (msg: any, sender: any, sendResponse: any) => any) {
        listeners.delete(fn)
      },
    },
    sendMessage(message: any, secondArg?: any) {
      const callback = typeof secondArg === 'function' ? secondArg : undefined
      const sender =
        secondArg && typeof secondArg === 'object'
          ? secondArg
          : {
              id: 'test-ext-id',
              url: 'chrome-extension://test-ext-id/approval.html?nostr=1',
            }

      const finish = (promise: Promise<any>) => {
        if (callback) {
          void promise.then(res => callback(res))
          return undefined
        }
        return promise
      }

      // Simulate app-view custody handler for background->app Nostr requests
      if (
        message?.channel === FRANK_NOSTR_BRIDGE_CHANNEL &&
        message?.type === 'nostr-get-public-key'
      ) {
        const pubkey = getNostrPublicKeyFromMaterial(material, message.scope)
        return finish(Promise.resolve({ ok: true, pubkey }))
      }
      if (
        message?.channel === FRANK_NOSTR_BRIDGE_CHANNEL &&
        message?.type === 'nostr-sign-event'
      ) {
        const signedEvent = signNostrEventWithMaterial(
          material,
          message.scope,
          message.event,
        )
        return finish(Promise.resolve({ ok: true, signedEvent }))
      }

      return finish(
        new Promise(resolve => {
          let responded = false
          for (const fn of [...listeners]) {
            const ret = (fn as any)(message, sender, (reply: any) => {
              if (!responded) {
                responded = true
                resolve(reply)
              }
            })
            if (ret && typeof ret.then === 'function') {
              ret.then((val: any) => {
                if (!responded) {
                  responded = true
                  resolve(val)
                }
              })
              return
            }
            if (ret === true) return
          }
          if (!responded) resolve(undefined)
        }),
      )
    },
  }

  const chromeApi = {
    runtime,
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storageData[key] }),
        set: async (obj: Record<string, any>) => {
          Object.assign(storageData, obj)
        },
      },
    },
    windows: {
      create: async () => {
        openWindowId = ++nextWindowId
        return { id: openWindowId }
      },
      update: async () => ({ id: openWindowId }),
      remove: async (id: number) => {
        if (openWindowId === id) openWindowId = null
      },
      onRemoved: {
        addListener: (fn: (id: number) => void) =>
          windowRemovedListeners.add(fn),
        removeListener: (fn: (id: number) => void) =>
          windowRemovedListeners.delete(fn),
      },
    },
    tabs: {
      onRemoved: {
        addListener: (fn: (tabId: number) => void) =>
          tabRemovedListeners.add(fn),
        removeListener: (fn: (tabId: number) => void) =>
          tabRemovedListeners.delete(fn),
      },
      onUpdated: {
        addListener: (fn: (tabId: number, info: { url?: string }) => void) =>
          tabUpdatedListeners.add(fn),
        removeListener: (fn: (tabId: number, info: { url?: string }) => void) =>
          tabUpdatedListeners.delete(fn),
      },
    },
  }

  return {
    scope: { chrome: chromeApi },
    storageData,
    closeApprovalWindow() {
      if (openWindowId !== null) {
        const closedId = openWindowId
        openWindowId = null
        for (const fn of windowRemovedListeners) fn(closedId)
      }
    },
    closeTab(tabId: number) {
      for (const fn of tabRemovedListeners) fn(tabId)
    },
    createPage(origin: string, tabId: number, isIframe = false) {
      const msgListeners = new Set<(ev: MessageEvent) => void>()
      const pageWin: any = {
        location: { origin },
        addEventListener(type: string, fn: any) {
          if (type === 'message') msgListeners.add(fn)
        },
        removeEventListener(type: string, fn: any) {
          if (type === 'message') msgListeners.delete(fn)
        },
        postMessage(data: any) {
          queueMicrotask(() => {
            for (const fn of [...msgListeners]) {
              fn({ source: pageWin, data } as MessageEvent)
            }
          })
        },
      }
      pageWin.top = isIframe ? {} : pageWin

      const pageScope = {
        chrome: {
          ...chromeApi,
          runtime: {
            ...runtime,
            sendMessage: (msg: any, cb?: any) => {
              const p = runtime.sendMessage(msg, {
                id: 'test-ext-id',
                frameId: isIframe ? 1 : 0,
                tab: { id: tabId, url: `${origin}/` },
              })
              if (typeof cb === 'function') {
                void Promise.resolve(p).then(res => cb(res))
                return undefined
              }
              return p
            },
          },
        },
      }

      const { provider, dispose: disposeInpage } =
        installNostrInpageProvider(pageWin)
      const disposeContent = installNostrContentBridge(pageWin, pageScope)
      return {
        win: pageWin,
        provider,
        dispose() {
          disposeContent()
          disposeInpage()
        },
      }
    },
  }
}

async function flushUi() {
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

describe('NIP-07 extension bridge and visible approval UI', () => {
  const accountRoot = new Uint8Array(32).map((_, i) => (i + 11) & 0xff)
  const material: NostrMaterial = { kind: 'account-root', accountRoot }

  test('exposes window.nostr with getPublicKey and signEvent only (no nip04) and gates access behind approval', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)
    const page = rt.createPage('https://client-a.example', 1)

    expect(page.win.nostr).toBeDefined()
    expect(typeof page.win.nostr.getPublicKey).toBe('function')
    expect(typeof page.win.nostr.signEvent).toBe('function')
    expect((page.win.nostr as any).nip04).toBeUndefined()

    // Request public key — must NOT resolve before approval
    let settled = false
    const pubkeyPromise = page.win.nostr.getPublicKey().then(
      (v: string) => {
        settled = true
        return v
      },
      (e: Error) => {
        settled = true
        throw e
      },
    )
    await flushUi()
    expect(settled).toBe(false)
    expect(bg.state.pendingApprovals.size).toBe(1)

    // Mount approval UI and reject first
    const root = document.createElement('div')
    const approval = mountNostrApprovalPage(root, rt.scope)
    await flushUi()

    expect(root.textContent).toContain('https://client-a.example')
    expect(root.querySelector('[data-testid="nostr-mode-site"]')).not.toBeNull()
    expect(
      root.querySelector('[data-testid="nostr-mode-shared"]'),
    ).not.toBeNull()

    const rejectBtn = root.querySelector(
      '[data-testid="nostr-reject"]',
    ) as HTMLButtonElement
    rejectBtn.click()
    await expect(pubkeyPromise).rejects.toThrow(/rejected/i)
    expect(bg.state.grants['https://client-a.example']).toBeUndefined()

    approval.dispose()
    page.dispose()
    bg.dispose()
  })

  test('site-specific mode grants unlinkable per-origin keys and locks signEvent to the approved mode', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)
    const pageA = rt.createPage('https://site-a.example', 10)
    const pageB = rt.createPage('https://site-b.example', 11)
    const root = document.createElement('div')
    const approval = mountNostrApprovalPage(root, rt.scope)

    // Approve site-a with default site-specific key mode
    const pubAPromise = pageA.win.nostr.getPublicKey()
    await flushUi()
    const siteRadio = root.querySelector(
      '[data-testid="nostr-mode-site"]',
    ) as HTMLInputElement
    expect(siteRadio.checked).toBe(true)
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()
    const pubA = await pubAPromise

    // Subsequent getPublicKey on site-a returns cached/granted mode without re-prompting
    const pubAAgain = await pageA.win.nostr.getPublicKey()
    expect(pubAAgain).toBe(pubA)

    // Approve site-b with site-specific key mode
    const pubBPromise = pageB.win.nostr.getPublicKey()
    await flushUi()
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()
    const pubB = await pubBPromise

    expect(pubA).not.toBe(pubB)
    expect(pubA).toBe(
      getNostrPublicKeyFromMaterial(material, {
        mode: 'site',
        origin: 'https://site-a.example',
      }),
    )

    // signEvent on site-a shows preview and locked mode, then signs with site-a key
    const signPromise = pageA.win.nostr.signEvent({
      created_at: 1_735_000_123,
      kind: 1,
      tags: [['t', 'test']],
      content: 'Site-scoped note',
    })
    await flushUi()

    expect(root.querySelector('[data-testid="nostr-mode-shared"]')).toBeNull()
    expect(
      root.querySelector('[data-testid="nostr-event-preview"]')?.textContent,
    ).toContain('Short text note')
    expect(
      root.querySelector('[data-testid="nostr-event-preview"]')?.textContent,
    ).toContain('Site-scoped note')
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()

    const signed = await signPromise
    expect(signed.pubkey).toBe(pubA)
    expect(verifySignedNostrEvent(signed)).toBe(true)

    approval.dispose()
    pageA.dispose()
    pageB.dispose()
    bg.dispose()
  })

  test('shared Nostr identity mode yields the same pubkey across origins and supports revocation', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)
    const page1 = rt.createPage('https://social-1.example', 20)
    const page2 = rt.createPage('https://social-2.example', 21)
    const root = document.createElement('div')
    const approval = mountNostrApprovalPage(root, rt.scope)

    // Choose Shared Nostr identity on social-1
    const pub1Promise = page1.win.nostr.getPublicKey()
    await flushUi()
    const sharedRadio1 = root.querySelector(
      '[data-testid="nostr-mode-shared"]',
    ) as HTMLInputElement
    sharedRadio1.checked = true
    sharedRadio1.dispatchEvent(new Event('change'))
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()
    const pub1 = await pub1Promise

    // Choose Shared Nostr identity on social-2
    const pub2Promise = page2.win.nostr.getPublicKey()
    await flushUi()
    const sharedRadio2 = root.querySelector(
      '[data-testid="nostr-mode-shared"]',
    ) as HTMLInputElement
    sharedRadio2.checked = true
    sharedRadio2.dispatchEvent(new Event('change'))
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()
    const pub2 = await pub2Promise

    const expectedShared = getNostrPublicKeyFromMaterial(material, {
      mode: 'shared',
    })
    expect(pub1).toBe(expectedShared)
    expect(pub2).toBe(expectedShared)

    // Revoke social-1 grant -> next getPublicKey must prompt again
    await rt.scope.chrome.runtime.sendMessage({
      channel: FRANK_NOSTR_BRIDGE_CHANNEL,
      type: 'nostr-revoke-origin',
      origin: 'https://social-1.example',
    })
    expect(bg.state.grants['https://social-1.example']).toBeUndefined()

    const reprompt = page1.win.nostr.getPublicKey()
    await flushUi()
    expect(bg.state.pendingApprovals.size).toBe(1)
    rt.closeApprovalWindow()
    await expect(reprompt).rejects.toThrow(/rejected/i)

    approval.dispose()
    page1.dispose()
    page2.dispose()
    bg.dispose()
  })

  test('fails closed for iframes, invalid events, and closed tabs', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)

    // Iframe is rejected without opening approval
    const iframePage = rt.createPage('https://embed.example', 30, true)
    await expect(iframePage.win.nostr.getPublicKey()).rejects.toThrow(
      /top-level/i,
    )
    expect(bg.state.pendingApprovals.size).toBe(0)

    // Invalid event is rejected without opening approval
    const page = rt.createPage('https://valid.example', 31)
    await expect(
      page.win.nostr.signEvent({
        created_at: -5,
        kind: 1,
        tags: [],
        content: 'bad',
      }),
    ).rejects.toThrow(/Invalid Nostr event/i)
    expect(bg.state.pendingApprovals.size).toBe(0)

    // Closing tab cancels pending approval
    const pendingPromise = page.win.nostr.getPublicKey()
    await flushUi()
    expect(bg.state.pendingApprovals.size).toBe(1)
    rt.closeTab(31)
    await expect(pendingPromise).rejects.toThrow(/closed/i)

    iframePage.dispose()
    page.dispose()
    bg.dispose()
  })

  test('projects live grant onto concurrent queued requests and rejects conflicting mode decisions', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)
    const page = rt.createPage('https://race.example', 40)
    const root = document.createElement('div')
    const approval = mountNostrApprovalPage(root, rt.scope)

    // Queue two unapproved requests concurrently from the same origin
    const pubPromise = page.win.nostr.getPublicKey()
    const signPromise = page.win.nostr.signEvent({
      created_at: 1_735_000_500,
      kind: 1,
      tags: [],
      content: 'Concurrent queued event',
    })
    await flushUi()
    expect(bg.state.pendingApprovals.size).toBe(2)

    // Approve the first request with Shared Nostr identity
    const sharedRadio = root.querySelector(
      '[data-testid="nostr-mode-shared"]',
    ) as HTMLInputElement
    sharedRadio.checked = true
    sharedRadio.dispatchEvent(new Event('change'))
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()
    const pubkey = await pubPromise
    expect(pubkey).toBe(
      getNostrPublicKeyFromMaterial(material, { mode: 'shared' }),
    )
    await flushUi()

    // The second queued request must now project lockedMode === 'shared'
    const pendingRes = (await rt.scope.chrome.runtime.sendMessage({
      channel: FRANK_NOSTR_BRIDGE_CHANNEL,
      type: 'nostr-get-pending-approvals',
    })) as { ok: boolean; approvals: any[] }
    expect(pendingRes.approvals).toHaveLength(1)
    expect(pendingRes.approvals[0].lockedMode).toBe('shared')
    expect(root.querySelector('[data-testid="nostr-mode-site"]')).toBeNull()

    // A stale decision attempting to approve with conflicting mode 'site' must be rejected
    const conflictRes = (await rt.scope.chrome.runtime.sendMessage({
      channel: FRANK_NOSTR_BRIDGE_CHANNEL,
      type: 'nostr-decide-approval',
      requestId: pendingRes.approvals[0].id,
      approved: true,
      mode: 'site',
    })) as { ok: boolean; error?: { message: string } }
    expect(conflictRes.ok).toBe(false)
    expect(conflictRes.error?.message).toMatch(/shared/i)
    expect(bg.state.pendingApprovals.size).toBe(1)

    // Approving through the refreshed UI succeeds with the shared key
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()
    const signed = await signPromise
    expect(signed.pubkey).toBe(pubkey)
    expect(verifySignedNostrEvent(signed)).toBe(true)

    approval.dispose()
    page.dispose()
    bg.dispose()
  })

  test('fails closed on privileged Nostr messages when sender.url is missing or non-extension', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)
    const page = rt.createPage('https://victim.example', 50)
    const pendingPromise = page.win.nostr.getPublicKey()
    await flushUi()
    const [requestId] = [...bg.state.pendingApprovals.keys()]
    expect(requestId).toBeDefined()

    // Missing sender.url must be ignored (fail closed)
    const missingUrl = await rt.scope.chrome.runtime.sendMessage(
      {
        channel: FRANK_NOSTR_BRIDGE_CHANNEL,
        type: 'nostr-decide-approval',
        requestId,
        approved: true,
        mode: 'shared',
      },
      { id: 'test-ext-id' },
    )
    expect(missingUrl).toBeUndefined()
    expect(bg.state.pendingApprovals.size).toBe(1)

    // Non-extension sender.url must be ignored (fail closed)
    const webOriginSender = await rt.scope.chrome.runtime.sendMessage(
      {
        channel: FRANK_NOSTR_BRIDGE_CHANNEL,
        type: 'nostr-get-grants',
      },
      { id: 'test-ext-id', url: 'https://evil.example/page.html' },
    )
    expect(webOriginSender).toBeUndefined()

    rt.closeApprovalWindow()
    await expect(pendingPromise).rejects.toThrow(/rejected/i)

    page.dispose()
    bg.dispose()
  })

  test('formats out-of-range Date created_at timestamps safely without crashing approval UI', async () => {
    const rt = createTestRuntime(material)
    const bg = installNostrBackground(rt.scope)
    const page = rt.createPage('https://future.example', 60)
    const root = document.createElement('div')
    const approval = mountNostrApprovalPage(root, rt.scope)

    const hugeTimestamp = Number.MAX_SAFE_INTEGER
    const signPromise = page.win.nostr.signEvent({
      created_at: hugeTimestamp,
      kind: 1,
      tags: [],
      content: 'Far future timestamp',
    })
    await flushUi()

    const preview = root.querySelector('[data-testid="nostr-event-preview"]')
    expect(preview).not.toBeNull()
    expect(preview?.textContent).toContain(`${hugeTimestamp} (Unix timestamp)`)
    ;(
      root.querySelector('[data-testid="nostr-approve"]') as HTMLButtonElement
    ).click()

    const signed = await signPromise
    expect(signed.created_at).toBe(hugeTimestamp)
    expect(verifySignedNostrEvent(signed)).toBe(true)

    approval.dispose()
    page.dispose()
    bg.dispose()
  })
})
