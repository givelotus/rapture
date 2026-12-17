import { getActiveBrand } from '../src/config/brand'
import { createApprovalWindow, type ApprovalWindow } from './approval-window'
import {
  FRANK_NOSTR_APPROVALS_CHANGED,
  FRANK_NOSTR_BRIDGE_CHANNEL,
  NOSTR_ORIGIN_GRANTS_STORAGE_KEY,
  isValidNostrKeyMode,
  normalizeNostrWebOrigin,
  validateNostrEventForBridge,
  type NostrKeyMode,
  type NostrOriginGrant,
  type NostrPendingApproval,
  type NostrSignedEventOutput,
  type NostrUnsignedEventInput,
} from './nostr-channel'
import {
  getRawExtensionApi,
  onRuntimeMessage,
  sendRuntimeMessage,
  type ExtensionMessageSender,
  type ExtensionRuntimeScope,
} from './runtime-adapter'

function extractNostrError(
  error: unknown,
  fallbackCode: number,
  fallbackMessage: string,
): { code: number; message: string } {
  const errObj =
    error && typeof error === 'object'
      ? (error as { code?: unknown; message?: unknown })
      : null
  return {
    code: typeof errObj?.code === 'number' ? errObj.code : fallbackCode,
    message:
      typeof errObj?.message === 'string' ? errObj.message : fallbackMessage,
  }
}

interface PendingNostrWaiter {
  resolve: (value: unknown) => void
  reject: (error: { code: number; message: string }) => void
}

export interface NostrBackgroundState {
  grants: Record<string, NostrOriginGrant>
  pendingApprovals: Map<string, NostrPendingApproval>
  pendingWaiters: Map<string, PendingNostrWaiter>
  approvalWindow?: ApprovalWindow
}

function getStorageLocal(runtimeScope?: ExtensionRuntimeScope) {
  const api = getRawExtensionApi(runtimeScope)
  return api?.storage?.local
}

async function loadNostrGrants(
  runtimeScope?: ExtensionRuntimeScope,
): Promise<Record<string, NostrOriginGrant>> {
  const storage = getStorageLocal(runtimeScope)
  if (typeof storage?.get !== 'function') return {}
  try {
    const raw = await storage.get(NOSTR_ORIGIN_GRANTS_STORAGE_KEY)
    const stored = raw?.[NOSTR_ORIGIN_GRANTS_STORAGE_KEY]
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
      return {}
    }
    const clean: Record<string, NostrOriginGrant> = {}
    for (const [origin, value] of Object.entries(stored)) {
      const norm = normalizeNostrWebOrigin(origin)
      if (!norm || !value || typeof value !== 'object') continue
      const row = value as Record<string, unknown>
      if (!isValidNostrKeyMode(row.mode)) continue
      clean[norm] = {
        mode: row.mode,
        ...(typeof row.pubkey === 'string' && /^[0-9a-f]{64}$/.test(row.pubkey)
          ? { pubkey: row.pubkey }
          : {}),
        grantedAt:
          typeof row.grantedAt === 'number' && Number.isFinite(row.grantedAt)
            ? row.grantedAt
            : Date.now(),
      }
    }
    return clean
  } catch {
    return {}
  }
}

async function persistNostrGrants(
  grants: Record<string, NostrOriginGrant>,
  runtimeScope?: ExtensionRuntimeScope,
): Promise<void> {
  const storage = getStorageLocal(runtimeScope)
  if (typeof storage?.set !== 'function') return
  try {
    await storage.set({ [NOSTR_ORIGIN_GRANTS_STORAGE_KEY]: { ...grants } })
  } catch {
    // Ignore storage write errors in restricted test environments.
  }
}

async function requestNostrPubkeyFromApp(
  mode: NostrKeyMode,
  origin: string,
  runtimeScope?: ExtensionRuntimeScope,
): Promise<string> {
  const { productName } = getActiveBrand()
  const response = (await sendRuntimeMessage(
    {
      channel: FRANK_NOSTR_BRIDGE_CHANNEL,
      type: 'nostr-get-public-key',
      scope: mode === 'shared' ? { mode: 'shared' } : { mode: 'site', origin },
    },
    runtimeScope,
  )) as
    | {
        ok?: boolean
        pubkey?: string
        error?: { code?: number; message?: string }
      }
    | undefined
  if (
    response?.ok === true &&
    typeof response.pubkey === 'string' &&
    /^[0-9a-f]{64}$/.test(response.pubkey)
  ) {
    return response.pubkey
  }
  throw {
    code: response?.error?.code ?? 4900,
    message:
      response?.error?.message ??
      `Unlock ${productName} first to access your Nostr key.`,
  }
}

async function requestNostrSignFromApp(
  mode: NostrKeyMode,
  origin: string,
  event: NostrUnsignedEventInput,
  runtimeScope?: ExtensionRuntimeScope,
): Promise<NostrSignedEventOutput> {
  const { productName } = getActiveBrand()
  const response = (await sendRuntimeMessage(
    {
      channel: FRANK_NOSTR_BRIDGE_CHANNEL,
      type: 'nostr-sign-event',
      scope: mode === 'shared' ? { mode: 'shared' } : { mode: 'site', origin },
      event,
    },
    runtimeScope,
  )) as
    | {
        ok?: boolean
        signedEvent?: NostrSignedEventOutput
        error?: { code?: number; message?: string }
      }
    | undefined
  if (response?.ok === true && response.signedEvent) {
    return response.signedEvent
  }
  throw {
    code: response?.error?.code ?? 4900,
    message:
      response?.error?.message ??
      `Unlock ${productName} first to sign this Nostr event.`,
  }
}

async function tryPreviewPubkey(
  mode: NostrKeyMode,
  origin: string,
  runtimeScope?: ExtensionRuntimeScope,
): Promise<string | undefined> {
  try {
    return await requestNostrPubkeyFromApp(mode, origin, runtimeScope)
  } catch {
    return undefined
  }
}

export function installNostrBackground(
  runtimeScope?: ExtensionRuntimeScope,
  options: { registerListener?: boolean } = {},
): {
  state: NostrBackgroundState
  handleMessage: (message: unknown, sender: ExtensionMessageSender) => unknown
  dispose: () => void
} {
  const state: NostrBackgroundState = {
    grants: {},
    pendingApprovals: new Map(),
    pendingWaiters: new Map(),
  }

  let grantsLoaded: Promise<void> | null = null
  const ensureGrantsLoaded = async (): Promise<void> => {
    if (!grantsLoaded) {
      grantsLoaded = loadNostrGrants(runtimeScope).then(loaded => {
        state.grants = { ...loaded, ...state.grants }
      })
    }
    await grantsLoaded
  }

  const notifyApprovalsChanged = () => {
    void sendRuntimeMessage(
      {
        channel: FRANK_NOSTR_BRIDGE_CHANNEL,
        type: FRANK_NOSTR_APPROVALS_CHANGED,
      },
      runtimeScope,
    ).catch(() => undefined)
  }

  const rejectRequest = (requestId: string, code: number, message: string) => {
    state.pendingApprovals.delete(requestId)
    const waiter = state.pendingWaiters.get(requestId)
    if (waiter) {
      state.pendingWaiters.delete(requestId)
      waiter.reject({ code, message })
    }
    notifyApprovalsChanged()
    if (state.pendingApprovals.size === 0) {
      void state.approvalWindow?.close()
    }
  }

  const rejectAllPending = () => {
    const ids = [...state.pendingApprovals.keys()]
    for (const id of ids) {
      rejectRequest(id, 4001, 'User rejected the Nostr request.')
    }
  }

  const ensureApprovalWindow = (): ApprovalWindow => {
    if (!state.approvalWindow) {
      state.approvalWindow = createApprovalWindow({
        api: getRawExtensionApi(runtimeScope),
        pagePath: 'approval.html?nostr=1',
        onClosedByUser: rejectAllPending,
      })
    }
    return state.approvalWindow
  }

  let seq = 0
  const inFlightDecisions = new Set<string>()

  const projectPendingApproval = (
    pending: NostrPendingApproval,
  ): NostrPendingApproval => {
    const liveGrant = state.grants[pending.origin]
    if (!liveGrant) return pending
    const livePubkey =
      liveGrant.pubkey ??
      (liveGrant.mode === 'shared'
        ? pending.sharedPubkeyPreview
        : pending.sitePubkeyPreview)
    return {
      ...pending,
      lockedMode: liveGrant.mode,
      ...(livePubkey ? { lockedPubkey: livePubkey } : {}),
    }
  }

  const isExtensionPageSender = (sender: ExtensionMessageSender): boolean => {
    const api = getRawExtensionApi(runtimeScope)
    const extensionId = api?.runtime?.id
    if (extensionId && sender?.id !== extensionId) return false
    const base =
      typeof api?.runtime?.getURL === 'function'
        ? String(api.runtime.getURL(''))
        : ''
    const url = typeof sender?.url === 'string' ? sender.url : ''
    return Boolean(base) && url.startsWith(base)
  }

  const enqueueApproval = async (
    approval: Omit<NostrPendingApproval, 'id' | 'createdAt'>,
  ): Promise<unknown> => {
    const id = `nostr-approval-${Date.now()}-${++seq}`
    const full: NostrPendingApproval = {
      ...approval,
      id,
      createdAt: Date.now(),
    }
    const promise = new Promise<unknown>((resolve, reject) => {
      state.pendingWaiters.set(id, { resolve, reject })
    })
    state.pendingApprovals.set(id, full)
    notifyApprovalsChanged()
    await ensureApprovalWindow().show()
    return promise
  }

  const handlePageRequest = async (
    message: {
      method?: unknown
      event?: unknown
    },
    sender: ExtensionMessageSender,
  ): Promise<
    | { ok: true; result: unknown }
    | { ok: false; error: { code: number; message: string } }
  > => {
    if (sender?.frameId !== undefined && sender.frameId !== 0) {
      return {
        ok: false,
        error: {
          code: 4100,
          message: 'Nostr sign-in is only available in top-level pages.',
        },
      }
    }
    const origin = normalizeNostrWebOrigin(sender?.tab?.url ?? sender?.url)
    if (!origin) {
      return {
        ok: false,
        error: {
          code: 4100,
          message: 'Nostr requests require a valid HTTP(S) origin.',
        },
      }
    }

    await ensureGrantsLoaded()
    const existingGrant = state.grants[origin]
    const tabId =
      typeof sender?.tab?.id === 'number' ? sender.tab.id : undefined

    if (message.method === 'getPublicKey') {
      if (existingGrant) {
        try {
          const pubkey = await requestNostrPubkeyFromApp(
            existingGrant.mode,
            origin,
            runtimeScope,
          )
          if (existingGrant.pubkey !== pubkey) {
            state.grants[origin] = { ...existingGrant, pubkey }
            await persistNostrGrants(state.grants, runtimeScope)
          }
          return { ok: true, result: pubkey }
        } catch (error: unknown) {
          return {
            ok: false,
            error: extractNostrError(
              error,
              4900,
              'Unable to derive Nostr public key.',
            ),
          }
        }
      }

      const [sitePubkeyPreview, sharedPubkeyPreview] = await Promise.all([
        tryPreviewPubkey('site', origin, runtimeScope),
        tryPreviewPubkey('shared', origin, runtimeScope),
      ])

      try {
        const result = await enqueueApproval({
          origin,
          method: 'getPublicKey',
          tabId,
          sitePubkeyPreview,
          sharedPubkeyPreview,
        })
        return { ok: true, result }
      } catch (error: unknown) {
        return {
          ok: false,
          error: extractNostrError(
            error,
            4001,
            'User rejected the Nostr request.',
          ),
        }
      }
    }

    if (message.method === 'signEvent') {
      let validatedEvent: NostrUnsignedEventInput
      try {
        validatedEvent = validateNostrEventForBridge(message.event)
      } catch (error) {
        return {
          ok: false,
          error: {
            code: -32602,
            message:
              error instanceof Error ? error.message : 'Invalid Nostr event.',
          },
        }
      }

      let lockedPubkey: string | undefined
      let sitePubkeyPreview: string | undefined
      let sharedPubkeyPreview: string | undefined
      if (existingGrant) {
        lockedPubkey =
          (await tryPreviewPubkey(existingGrant.mode, origin, runtimeScope)) ??
          existingGrant.pubkey
      } else {
        ;[sitePubkeyPreview, sharedPubkeyPreview] = await Promise.all([
          tryPreviewPubkey('site', origin, runtimeScope),
          tryPreviewPubkey('shared', origin, runtimeScope),
        ])
      }

      try {
        const result = await enqueueApproval({
          origin,
          method: 'signEvent',
          tabId,
          ...(existingGrant
            ? { lockedMode: existingGrant.mode, lockedPubkey }
            : { sitePubkeyPreview, sharedPubkeyPreview }),
          event: validatedEvent,
        })
        return { ok: true, result }
      } catch (error: unknown) {
        return {
          ok: false,
          error: extractNostrError(
            error,
            4001,
            'User rejected the Nostr request.',
          ),
        }
      }
    }

    return {
      ok: false,
      error: { code: -32601, message: 'Unsupported Nostr method.' },
    }
  }

  const handleDecision = async (message: {
    requestId?: unknown
    approved?: unknown
    mode?: unknown
  }): Promise<
    { ok: true } | { ok: false; error: { code: number; message: string } }
  > => {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : ''
    const pending = state.pendingApprovals.get(requestId)
    if (!pending) {
      return {
        ok: false,
        error: { code: -32602, message: 'Approval request no longer pending.' },
      }
    }

    if (inFlightDecisions.has(requestId)) {
      return {
        ok: false,
        error: {
          code: -32602,
          message: 'Approval decision is already in progress.',
        },
      }
    }

    if (message.approved !== true) {
      rejectRequest(requestId, 4001, 'User rejected the Nostr request.')
      return { ok: true }
    }

    inFlightDecisions.add(requestId)
    try {
      await ensureGrantsLoaded()
      const existingGrant = state.grants[pending.origin]
      const effectiveLockedMode = existingGrant?.mode ?? pending.lockedMode
      if (
        effectiveLockedMode &&
        isValidNostrKeyMode(message.mode) &&
        message.mode !== effectiveLockedMode
      ) {
        notifyApprovalsChanged()
        return {
          ok: false,
          error: {
            code: -32602,
            message: `Approved Nostr key mode for ${pending.origin} is ${effectiveLockedMode}; review the updated prompt and retry.`,
          },
        }
      }
      const chosenMode: NostrKeyMode =
        effectiveLockedMode ??
        (isValidNostrKeyMode(message.mode) ? message.mode : 'site')

      let result: unknown
      let pubkey: string
      if (pending.method === 'getPublicKey') {
        pubkey = await requestNostrPubkeyFromApp(
          chosenMode,
          pending.origin,
          runtimeScope,
        )
        result = pubkey
      } else {
        if (!pending.event) {
          throw { code: -32602, message: 'Missing Nostr event payload.' }
        }
        const signed = await requestNostrSignFromApp(
          chosenMode,
          pending.origin,
          pending.event,
          runtimeScope,
        )
        pubkey = signed.pubkey
        result = signed
      }

      // Re-check that the request was not cancelled while awaiting custody signing.
      if (!state.pendingApprovals.has(requestId)) {
        return {
          ok: false,
          error: { code: 4001, message: 'Approval request was cancelled.' },
        }
      }

      // Do not overwrite a newer grant mode set via nostr-set-origin-mode while awaiting custody.
      const currentGrant = state.grants[pending.origin]
      if (!currentGrant || currentGrant.mode === chosenMode) {
        state.grants[pending.origin] = {
          mode: chosenMode,
          pubkey,
          grantedAt: currentGrant?.grantedAt ?? Date.now(),
        }
        await persistNostrGrants(state.grants, runtimeScope)
      }

      state.pendingApprovals.delete(requestId)
      const waiter = state.pendingWaiters.get(requestId)
      if (waiter) {
        state.pendingWaiters.delete(requestId)
        waiter.resolve(result)
      }
      notifyApprovalsChanged()
      if (state.pendingApprovals.size === 0) {
        void state.approvalWindow?.close()
      }
      return { ok: true }
    } catch (error: unknown) {
      return {
        ok: false,
        error: extractNostrError(
          error,
          4900,
          'Unable to complete Nostr request.',
        ),
      }
    } finally {
      inFlightDecisions.delete(requestId)
    }
  }

  const handleMessage = (
    message: unknown,
    sender: ExtensionMessageSender,
  ): unknown => {
    const m = message as Record<string, unknown> | null
    if (!m || m.channel !== FRANK_NOSTR_BRIDGE_CHANNEL) return undefined

    if (m.type === 'nostr-request') {
      return handlePageRequest(m, sender)
    }

    if (
      m.type === 'nostr-get-pending-approvals' &&
      isExtensionPageSender(sender)
    ) {
      return ensureGrantsLoaded().then(() => ({
        ok: true,
        approvals: [...state.pendingApprovals.values()].map(
          projectPendingApproval,
        ),
      }))
    }

    if (m.type === 'nostr-decide-approval' && isExtensionPageSender(sender)) {
      return handleDecision(m)
    }

    if (m.type === 'nostr-get-grants' && isExtensionPageSender(sender)) {
      return ensureGrantsLoaded().then(() => ({
        ok: true,
        grants: { ...state.grants },
      }))
    }

    if (m.type === 'nostr-revoke-origin' && isExtensionPageSender(sender)) {
      const norm = normalizeNostrWebOrigin(m.origin)
      if (!norm) {
        return {
          ok: false,
          error: { code: -32602, message: 'Invalid origin.' },
        }
      }
      return ensureGrantsLoaded().then(async () => {
        delete state.grants[norm]
        await persistNostrGrants(state.grants, runtimeScope)
        notifyApprovalsChanged()
        return { ok: true }
      })
    }

    if (m.type === 'nostr-set-origin-mode' && isExtensionPageSender(sender)) {
      const norm = normalizeNostrWebOrigin(m.origin)
      if (!norm || !isValidNostrKeyMode(m.mode)) {
        return {
          ok: false,
          error: { code: -32602, message: 'Invalid origin or Nostr key mode.' },
        }
      }
      const nextMode = m.mode
      return ensureGrantsLoaded().then(async () => {
        state.grants[norm] = {
          mode: nextMode,
          grantedAt: Date.now(),
        }
        await persistNostrGrants(state.grants, runtimeScope)
        notifyApprovalsChanged()
        return { ok: true }
      })
    }

    return undefined
  }

  const offMessage =
    options.registerListener === false
      ? () => undefined
      : onRuntimeMessage(handleMessage, runtimeScope)

  const api = getRawExtensionApi(runtimeScope)
  const onTabRemoved = (tabId: number) => {
    for (const [id, pending] of state.pendingApprovals.entries()) {
      if (pending.tabId === tabId) {
        rejectRequest(id, 4001, 'Requesting tab was closed.')
      }
    }
  }
  const onTabUpdated = (
    tabId: number,
    changeInfo: { url?: string; status?: string },
  ) => {
    if (!changeInfo?.url) return
    const nextOrigin = normalizeNostrWebOrigin(changeInfo.url)
    for (const [id, pending] of state.pendingApprovals.entries()) {
      if (pending.tabId === tabId && nextOrigin !== pending.origin) {
        rejectRequest(id, 4001, 'Requesting tab navigated away.')
      }
    }
  }

  api?.tabs?.onRemoved?.addListener?.(onTabRemoved)
  api?.tabs?.onUpdated?.addListener?.(onTabUpdated)

  return {
    state,
    handleMessage,
    dispose() {
      offMessage()
      api?.tabs?.onRemoved?.removeListener?.(onTabRemoved)
      api?.tabs?.onUpdated?.removeListener?.(onTabUpdated)
      rejectAllPending()
    },
  }
}
