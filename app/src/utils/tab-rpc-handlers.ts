/**
 * Leader RPC server handlers and follower RPC client lifecycle for same-browser
 * multi-tab coordination.
 *
 * Followers forward state-mutating store actions over `BroadcastChannel` using
 * the singleton client registered here. The leader runs `startLeaderRpcServer`
 * and executes each method against the real Pinia stores and custody wallet
 * handles without ever serializing wallet handles or callbacks across tabs.
 */
import { getActivePinia } from 'pinia'
import type { WalletHandle } from '@frank/wallet/chain'
import { accountSession } from '../accounts/session'
import { PasswordVaultError } from '../accounts/password-vault'
import { useAccountWallet } from '../composables/useAccountWallet'
import { useBalance } from '../composables/useBalance'
import { fetchChainBalance } from '../composables/useChainBalance'
import { useChatStore } from '../stores/chats'
import { useContactStore } from '../stores/contacts'
import { useLeaderStore } from '../stores/leader'
import { useProfileStore } from '../stores/my-profile'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'
import { useMonadWallet } from './clients'
import {
  createTabRpcServer,
  TabRpcError,
  type TabRpcClientHandle,
  type TabRpcHandler,
  type TabRpcMethod,
  type TabRpcServerHandle,
} from './tab-rpc'

export type TabRpcClient = TabRpcClientHandle
export type TabRpcServer = TabRpcServerHandle

let activeFollowerRpcClient: TabRpcClientHandle | null = null
let activeLeaderRpcServer: TabRpcServerHandle | null = null

export function registerFollowerRpcClient(
  client: TabRpcClientHandle | null,
): void {
  activeFollowerRpcClient = client
}

export function getFollowerRpcClient(): TabRpcClientHandle | null {
  return activeFollowerRpcClient
}

export function requireFollowerRpcClient(): TabRpcClientHandle {
  if (!activeFollowerRpcClient) {
    throw new TabRpcError(
      'RPC_UNAVAILABLE',
      'Leader RPC client is not connected',
      { retryable: true },
    )
  }
  return activeFollowerRpcClient
}

export function isFollowerTab(): boolean {
  if (!getActivePinia()) return false
  try {
    return useTabCoordinatorStore().isFollower
  } catch {
    return false
  }
}

let idempotencyCounter = 0

export function generateRpcIdempotencyKey(): string {
  idempotencyCounter += 1
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `rpc-${Date.now().toString(36)}-${idempotencyCounter}`
}

export function getLeaderRpcServer(): TabRpcServerHandle | null {
  return activeLeaderRpcServer
}

export function stopLeaderRpcServer(): void {
  if (activeLeaderRpcServer) {
    const server = activeLeaderRpcServer
    activeLeaderRpcServer = null
    server.close()
  }
}

export interface StartLeaderRpcServerOptions {
  readonly tabId: string
  readonly getEpoch: () => number
  readonly isLeader?: () => boolean
  readonly channelName?: string
  readonly onBalanceRefresh?: () => unknown | Promise<unknown>
  readonly onChainBalanceRefresh?: (chain: string) => unknown | Promise<unknown>
  readonly onActivity?: () => unknown | Promise<unknown>
  readonly onSendPayment?: (params: unknown) => unknown | Promise<unknown>
}

function asRecord(params: unknown): Record<string, unknown> {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new TabRpcError(
      'INVALID_PARAMS',
      'RPC parameters must be an object',
      {
        retryable: false,
      },
    )
  }
  return params as Record<string, unknown>
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length) {
    throw new TabRpcError(
      'INVALID_PARAMS',
      `Missing or invalid "${field}" parameter`,
      { retryable: false },
    )
  }
  return value
}

function extractStringParam(params: unknown, keys: readonly string[]): string {
  if (typeof params === 'string' && params.length > 0) {
    return params
  }
  const record = asRecord(params)
  for (const key of keys) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate
    }
  }
  throw new TabRpcError(
    'INVALID_PARAMS',
    `Missing required string parameter (${keys.join(' | ')})`,
    { retryable: false },
  )
}

async function resolveLeaderWallet(): Promise<WalletHandle> {
  try {
    return useMonadWallet()
  } catch {
    return (await useAccountWallet()) as unknown as WalletHandle
  }
}

async function tryResolveLeaderWallet(): Promise<WalletHandle | undefined> {
  try {
    return await resolveLeaderWallet()
  } catch {
    return undefined
  }
}

type ChatStore = ReturnType<typeof useChatStore>
type ContactStore = ReturnType<typeof useContactStore>
type ProfileStore = ReturnType<typeof useProfileStore>

export function startLeaderRpcServer(
  options: StartLeaderRpcServerOptions,
): TabRpcServerHandle {
  stopLeaderRpcServer()

  const handlers: Record<TabRpcMethod, TabRpcHandler> = {
    'chats.sendMessage': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['sendMessage']>[0],
        'wallet' | 'onPreparationProgress'
      >
      const wallet = await resolveLeaderWallet()
      return useChatStore().sendMessage({
        ...input,
        wallet,
      })
    },

    'chats.retryOutgoing': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['retryOutgoing']>[0],
        'wallet' | 'onPreparationProgress'
      >
      const wallet = await resolveLeaderWallet()
      return useChatStore().retryOutgoing({
        ...input,
        wallet,
      })
    },

    'chats.discardOutgoing': async params => {
      const input = asRecord(params) as unknown as {
        address: string
        payloadDigest: string
        attemptDigest?: string
      }
      const wallet = await tryResolveLeaderWallet()
      return useChatStore().deleteMessage({
        address: requireString(input.address, 'address'),
        payloadDigest: requireString(input.payloadDigest, 'payloadDigest'),
        ...(input.attemptDigest !== undefined
          ? { attemptDigest: input.attemptDigest }
          : {}),
        wallet,
      })
    },

    'chats.sendReactionAction': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['sendReactionAction']>[0],
        'wallet'
      >
      const wallet = await resolveLeaderWallet()
      return useChatStore().sendReactionAction({
        ...input,
        wallet,
      })
    },

    'chats.sendPinAction': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['sendPinAction']>[0],
        'wallet'
      >
      const wallet = await resolveLeaderWallet()
      return useChatStore().sendPinAction({
        ...input,
        wallet,
      })
    },

    'chats.sendEditAction': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['sendEditAction']>[0],
        'wallet'
      >
      const wallet = await resolveLeaderWallet()
      return useChatStore().sendEditAction({
        ...input,
        wallet,
      })
    },

    'chats.sendRecallAction': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['sendRecallAction']>[0],
        'wallet'
      >
      const wallet = await resolveLeaderWallet()
      return useChatStore().sendRecallAction({
        ...input,
        wallet,
      })
    },

    'chats.deleteMessage': async params => {
      const input = asRecord(params) as unknown as {
        address: string
        payloadDigest: string
        attemptDigest?: string
      }
      const wallet = await tryResolveLeaderWallet()
      return useChatStore().deleteMessage({
        address: requireString(input.address, 'address'),
        payloadDigest: requireString(input.payloadDigest, 'payloadDigest'),
        ...(input.attemptDigest !== undefined
          ? { attemptDigest: input.attemptDigest }
          : {}),
        wallet,
      })
    },

    'chats.clearChat': async params => {
      const address = extractStringParam(params, ['address'])
      return useChatStore().clearChat(address)
    },

    'chats.deleteChat': async params => {
      const addressOrId = extractStringParam(params, ['addressOrId', 'address'])
      return useChatStore().deleteChat(addressOrId)
    },

    'chats.deleteConversation': async params => {
      const conversationId = extractStringParam(params, ['conversationId'])
      return useChatStore().deleteConversation(conversationId)
    },

    'chats.markConversationRead': params => {
      const target = extractStringParam(params, [
        'addressOrId',
        'conversationId',
      ])
      return useChatStore().readAll(target)
    },

    'chats.createGroupConversation': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['createGroupConversation']>[0],
        'wallet' | 'relayClient'
      >
      const wallet = await tryResolveLeaderWallet()
      return useChatStore().createGroupConversation({
        ...input,
        wallet,
      })
    },

    'chats.sendGroupMessage': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['sendGroupMessage']>[0],
        'wallet' | 'relayClient'
      >
      const wallet = await tryResolveLeaderWallet()
      return useChatStore().sendGroupMessage({
        ...input,
        wallet,
      })
    },

    'chats.retryGroupMessage': async params => {
      const input = asRecord(params)
      const conversationId = requireString(
        input.conversationId,
        'conversationId',
      )
      const payloadDigest = requireString(input.payloadDigest, 'payloadDigest')
      const acceptShownPrice =
        typeof input.acceptShownPrice === 'boolean'
          ? input.acceptShownPrice
          : false
      return useChatStore().retryGroupMessage(
        conversationId,
        payloadDigest,
        undefined,
        undefined,
        acceptShownPrice,
      )
    },

    'chats.discardGroupMessage': async params => {
      const input = asRecord(params)
      const conversationId = requireString(
        input.conversationId,
        'conversationId',
      )
      const payloadDigest = requireString(input.payloadDigest, 'payloadDigest')
      return useChatStore().discardGroupMessage(conversationId, payloadDigest)
    },

    'chats.leaveGroupConversation': async params => {
      const conversationId = extractStringParam(params, ['conversationId'])
      return useChatStore().leaveGroupConversation(conversationId)
    },

    'chats.updateGroupProfile': async params => {
      const input = asRecord(params) as unknown as Omit<
        Parameters<ChatStore['updateGroupProfile']>[0],
        'wallet' | 'relayClient'
      >
      const wallet = await tryResolveLeaderWallet()
      return useChatStore().updateGroupProfile({
        ...input,
        wallet,
      })
    },

    'contacts.addContact': params => {
      const input = asRecord(params) as unknown as Parameters<
        ContactStore['addContact']
      >[0]
      return useContactStore().addContact(input)
    },

    'contacts.addContactByHandle': params => {
      const input = asRecord(params) as unknown as Parameters<
        ContactStore['addContactByHandle']
      >[0]
      return useContactStore().addContactByHandle(input)
    },

    'contacts.updateContact': params => {
      const input = asRecord(params) as unknown as Parameters<
        ContactStore['updateContact']
      >[0]
      return useContactStore().updateContact(input)
    },

    'contacts.deleteContact': async params => {
      const address = extractStringParam(params, ['address'])
      return useContactStore().deleteContact(address)
    },

    'myProfile.setRelayData': params => {
      const input = asRecord(params) as unknown as Parameters<
        ProfileStore['setRelayData']
      >[0]
      return useProfileStore().setRelayData(input)
    },

    'balance.refresh': async () => {
      if (options.onBalanceRefresh) {
        return options.onBalanceRefresh()
      }
      return useBalance().refresh()
    },

    'balance.refreshChain': async params => {
      const chain = extractStringParam(params, ['chain'])
      if (options.onChainBalanceRefresh) {
        return options.onChainBalanceRefresh(chain)
      }
      return fetchChainBalance(chain)
    },

    'wallet.sendPayment': async params => {
      if (options.onSendPayment) {
        return options.onSendPayment(params)
      }
      throw new TabRpcError(
        'UNSUPPORTED_OPERATION',
        'Direct wallet payment RPC is not supported on this leader',
        { retryable: false },
      )
    },

    'session.lock': async () => {
      return accountSession.lock()
    },

    'session.unlockPassword': async params => {
      const record = asRecord(params)
      const password = requireString(record.password, 'password')
      try {
        await accountSession.unlock({ method: 'password', password })
      } catch (err) {
        if (err instanceof PasswordVaultError) {
          throw new TabRpcError(err.code, err.message, {
            retryable: false,
            cause: err,
          })
        }
        throw err
      }
    },

    'leader.noteUserActivity': async () => {
      if (options.onActivity) {
        return options.onActivity()
      }
      return useLeaderStore().noteUserActivity()
    },
  }

  const rawServer = createTabRpcServer({
    tabId: options.tabId,
    getCurrentEpoch: options.getEpoch,
    isLeader: options.isLeader,
    channelName: options.channelName,
    handlers,
  })

  const wrapped: TabRpcServerHandle = {
    close() {
      if (activeLeaderRpcServer === wrapped) {
        activeLeaderRpcServer = null
      }
      rawServer.close()
    },
  }

  activeLeaderRpcServer = wrapped
  return wrapped
}
