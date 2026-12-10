import {
  memoryGrantStore,
  type AuthGrant,
  type BrowserConnectResponse,
  type GrantStore,
  type WalletAuthenticateRequest,
} from '@givelotus/browser-connect/wallet'
import { getActiveBrand } from '../src/config/brand'

export const CONNECT_DOCUMENT_PORT = 'frank-browser-connect-document-v1'
export const CONNECT_APPROVAL_PORT = 'frank-browser-connect-approval-v1'
export const CONNECT_APPROVAL_PAGE = 'approval.html?browser-connect=1'
export const CONNECT_GRANT_STORAGE_PREFIX = 'frank:browser-connect:grant:1:'

export function connectWalletId(): string {
  return `${getActiveBrand().id}-extension`
}

export interface ConnectPortSender {
  readonly id?: string
  readonly frameId?: number
  readonly url?: string
  readonly origin?: string
  readonly documentLifecycle?: string
  readonly tab?: { readonly id?: number; readonly windowId?: number }
}

export interface ConnectRuntimePort {
  readonly name: string
  readonly sender?: ConnectPortSender
  postMessage(message: unknown): void
  disconnect(): void
  readonly onMessage: {
    addListener(listener: (message: unknown) => void): void
  }
  readonly onDisconnect: {
    addListener(listener: () => void): void
  }
}

export interface ConnectApprovalPayload {
  readonly origin: string
  readonly request: WalletAuthenticateRequest
}

export type ConnectApprovalReply = BrowserConnectResponse

export interface ExtensionStorageArea {
  get(
    keys?: string | string[] | null,
  ): Promise<Record<string, unknown>> | Record<string, unknown>
  set(items: Record<string, unknown>): Promise<void> | void
  remove(keys: string | string[]): Promise<void> | void
}

function isStoredGrant(value: unknown): value is AuthGrant {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const g = value as AuthGrant
  return (
    typeof g.origin === 'string' &&
    typeof g.pubkey === 'string' &&
    /^[0-9a-f]{64}$/.test(g.pubkey) &&
    typeof g.createdAt === 'string' &&
    typeof g.expiresAt === 'string'
  )
}

/**
 * Per-origin keyed `chrome.storage.local` GrantStore for MV3 Service Workers (C6).
 * Each origin has its own storage key to avoid read-modify-write races across tabs.
 */
export function createExtensionGrantStore(
  storage: ExtensionStorageArea | undefined,
): GrantStore {
  if (
    !storage ||
    typeof storage.get !== 'function' ||
    typeof storage.set !== 'function' ||
    typeof storage.remove !== 'function'
  ) {
    return memoryGrantStore()
  }
  const keyFor = (origin: string) => `${CONNECT_GRANT_STORAGE_PREFIX}${origin}`
  return {
    async get(origin: string): Promise<AuthGrant | undefined> {
      const key = keyFor(origin)
      const data = await Promise.resolve(storage.get(key))
      const raw = data?.[key]
      return isStoredGrant(raw) && raw.origin === origin ? raw : undefined
    },
    async put(grant: AuthGrant): Promise<void> {
      await Promise.resolve(storage.set({ [keyFor(grant.origin)]: grant }))
    },
    async delete(origin: string): Promise<void> {
      await Promise.resolve(storage.remove(keyFor(origin)))
    },
    async list(): Promise<readonly AuthGrant[]> {
      const all = await Promise.resolve(storage.get(null))
      const out: AuthGrant[] = []
      if (all && typeof all === 'object') {
        for (const [key, value] of Object.entries(all)) {
          if (
            key.startsWith(CONNECT_GRANT_STORAGE_PREFIX) &&
            isStoredGrant(value)
          ) {
            out.push(value)
          }
        }
      }
      return out
    },
  }
}
