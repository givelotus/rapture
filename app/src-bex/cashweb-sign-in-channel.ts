import type {
  CashWebSignInAssertion,
  CashWebSignInFailureCode,
} from '@frank/codec/cashweb-sign-in'

export const SIGN_IN_PAGE_MESSAGE = 'cashweb-sign-in:v1'
export const SIGN_IN_DOCUMENT_PORT = 'cashweb-sign-in:document:v1'
export const SIGN_IN_APPROVAL_PORT = 'cashweb-sign-in:approval:v1'
export const SIGN_IN_APPROVAL_PAGE = 'approval.html?cashweb-sign-in=1'

type Listener<T extends unknown[]> = (...args: T) => void

export interface SignInPort {
  readonly name: string
  readonly sender?: {
    readonly id?: string
    readonly frameId?: number
    readonly url?: string
    readonly origin?: string
    readonly documentId?: string
    readonly documentLifecycle?: string
    readonly tab?: { readonly id?: number; readonly windowId?: number }
  }
  readonly onMessage: { addListener(listener: Listener<[unknown]>): void }
  readonly onDisconnect: { addListener(listener: Listener<[]>): void }
  postMessage(value: unknown): void
  disconnect(): void
}

export type SignInReply =
  | { readonly id: string; readonly assertion: CashWebSignInAssertion }
  | { readonly id: string; readonly error: CashWebSignInFailureCode }

export function isSignInCallId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)
}
