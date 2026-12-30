/**
 * Lightweight follower-mode RPC client singleton & role check helpers.
 *
 * Kept intentionally free of store, balance, session, and i18n imports so
 * Pinia stores (`chats`, `contacts`, `my-profile`) and UI overlays can delegate
 * writes in follower mode without pulling in leader-only dependency graphs.
 */
import { getActivePinia } from 'pinia'
import { TabRpcError, type TabRpcClientHandle } from './tab-rpc'

export type TabRpcClient = TabRpcClientHandle

let activeFollowerRpcClient: TabRpcClientHandle | null = null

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
  const pinia = getActivePinia()
  if (!pinia) return false
  const tabCoordinatorState = pinia.state.value?.tabCoordinator as
    { readonly role?: string } | undefined
  return tabCoordinatorState?.role === 'follower'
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
