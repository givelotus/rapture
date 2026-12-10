/**
 * Deterministic ordering and authorization for "action" items that refer to an earlier message
 * (reaction, pin, edit, recall, group system event). Pure: callers supply authenticated facts
 * (relay `serverTime`, `payloadDigest`, sender, group epoch/role); nothing here reads a clock,
 * a store or a transport. Sender clocks are never consulted.
 */

/** One received action with the facts the receiver authenticated. */
export interface ActionEvent<T> {
  /** Relay-assigned time; the only clock used for ordering. */
  serverTime: number
  /** Lowercase hex payload digest of the action message; breaks `serverTime` ties. */
  payloadDigest: string
  senderAddress: string
  /** Group epoch the action itself was authenticated in (`e_action`). Absent in direct chats. */
  epoch?: number
  item: T
}

/** Strict total order: `serverTime`, then `payloadDigest` (code-unit lexicographic). */
export function compareActionOrder(
  a: Pick<ActionEvent<unknown>, 'serverTime' | 'payloadDigest'>,
  b: Pick<ActionEvent<unknown>, 'serverTime' | 'payloadDigest'>,
): number {
  if (a.serverTime !== b.serverTime) return a.serverTime < b.serverTime ? -1 : 1
  if (a.payloadDigest === b.payloadDigest) return 0
  return a.payloadDigest < b.payloadDigest ? -1 : 1
}

/** A copy of `events` in canonical order, independent of arrival order. Identical
 * `(serverTime, payloadDigest)` pairs are one action delivered twice and are applied once. */
export function orderActions<T>(
  events: readonly ActionEvent<T>[],
): ActionEvent<T>[] {
  const sorted = [...events].sort(compareActionOrder)
  return sorted.filter(
    (event, i) => i === 0 || compareActionOrder(sorted[i - 1], event) !== 0,
  )
}

export type GroupRole = 'admin' | 'member'

/** Verified group roster facts. `roleAt` answers from the roster of the given authenticated
 * epoch and returns `undefined` when the address is not a member there. */
export interface GroupAuthority {
  roleAt(address: string, epoch: number): GroupRole | undefined
}

/** The message an action refers to, as the receiver already holds it. */
export interface ActionTarget {
  senderAddress: string
  /** Epoch the target was sent in (`e_target`); absent in direct chats. */
  epoch?: number
}

export type ActionScope =
  | { mode: 'direct' }
  | { mode: 'group'; authority: GroupAuthority }

/** Group admin authorization: `sender` is `admin` in the action's own epoch and the action's
 * epoch is not older than the target's. A demoted ex-admin fails (not admin in `e_action`);
 * historical backfill passes (the check uses the epoch each action was sent in). */
export function isAdminForTarget(
  authority: GroupAuthority,
  event: Pick<ActionEvent<unknown>, 'senderAddress' | 'epoch'>,
  target: Pick<ActionTarget, 'epoch'>,
): boolean {
  if (event.epoch === undefined || target.epoch === undefined) return false
  if (event.epoch < target.epoch) return false
  return authority.roleAt(event.senderAddress, event.epoch) === 'admin'
}
