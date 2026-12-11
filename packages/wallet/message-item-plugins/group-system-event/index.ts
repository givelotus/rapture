/**
 * `group-system-event`: a signed notice of a membership/admin/metadata change in a group.
 * Application item (Type-27, CBOR map `{0: kind, 1?: targetAddress, 2?: summary, 3?: epoch}`)
 * plus the authorization helper receivers run against verified roster facts.
 */
import {
  int,
  oneOf,
  opt,
  req,
  str,
} from '@frank/cashweb/message-items/cbor-fields'
import type { ApplicationItemPlugin } from '@frank/cashweb/message-items/registry'
import { applicationPayloadPlugin } from '../shared/application-payload'
import type { ActionEvent, GroupAuthority } from '../shared/action-order'

export const GROUP_SYSTEM_EVENT_ITEM_TYPE = 'group-system-event' as const
export const GROUP_SYSTEM_EVENT_KINDS = [
  'member-joined',
  'member-removed',
  'member-left',
  'admin-promoted',
  'admin-demoted',
  'metadata-updated',
  'message-pinned',
] as const
export type GroupSystemEventKind = (typeof GROUP_SYSTEM_EVENT_KINDS)[number]

/** Kinds that only an admin of the action's own epoch may emit. */
export const PRIVILEGED_GROUP_SYSTEM_EVENT_KINDS: readonly GroupSystemEventKind[] = [
  'admin-promoted',
  'admin-demoted',
  'member-removed',
  'metadata-updated',
  'message-pinned',
]

/** Kinds that name the member they concern. */
const TARGETED_KINDS: readonly GroupSystemEventKind[] = [
  'member-joined',
  'member-removed',
  'member-left',
  'admin-promoted',
  'admin-demoted',
]

export interface GroupSystemEventPayload {
  kind: GroupSystemEventKind
  targetAddress?: string
  summary?: string
  /** The group epoch the event describes (informational; authorization uses the receiver's
   * authenticated `e_action`). */
  epoch?: number
}

const inner = applicationPayloadPlugin<GroupSystemEventPayload>(
  GROUP_SYSTEM_EVENT_ITEM_TYPE,
  {
    kind: req(0, oneOf(...GROUP_SYSTEM_EVENT_KINDS)),
    targetAddress: opt(1, str(256, 1)),
    summary: opt(2, str(512, 1)),
    epoch: opt(3, int(0, 0xffff_ffff)),
  },
  value => value.summary ?? value.kind,
)

function requireShape(value: GroupSystemEventPayload): GroupSystemEventPayload {
  if (TARGETED_KINDS.includes(value.kind) && value.targetAddress === undefined)
    throw new Error(`${value.kind} requires targetAddress`)
  return value
}

export const groupSystemEventPlugin: ApplicationItemPlugin<GroupSystemEventPayload> = {
  itemType: GROUP_SYSTEM_EVENT_ITEM_TYPE,
  read: value => requireShape(inner.read(value)),
  encode: value => inner.encode(requireShape(value)),
  decode: (bytes, context) => requireShape(inner.decode(bytes, context)),
  previewText: inner.previewText,
}

export function createGroupSystemEventPlugin(): ApplicationItemPlugin<GroupSystemEventPayload> {
  return groupSystemEventPlugin
}

export interface GroupSystemEventContext {
  authority: GroupAuthority
  /** For `message-pinned`: the epoch the pinned message was sent in (`e_target`). */
  targetEpoch?: number
}

/** Whether the sender may emit this event, judged only on `event.epoch` (`e_action`). */
export function isGroupSystemEventAuthorized(
  event: ActionEvent<GroupSystemEventPayload>,
  context: GroupSystemEventContext,
): boolean {
  const { kind, targetAddress } = event.item
  const actionEpoch = event.epoch
  if (actionEpoch === undefined) return false
  const role = context.authority.roleAt(event.senderAddress, actionEpoch)
  const isAdmin = role === 'admin'
  switch (kind) {
    case 'admin-promoted':
    case 'admin-demoted':
    case 'member-removed':
      return targetAddress !== undefined && isAdmin
    case 'metadata-updated':
      return isAdmin
    case 'message-pinned':
      return (
        isAdmin &&
        context.targetEpoch !== undefined &&
        actionEpoch >= context.targetEpoch
      )
    case 'member-joined':
      return (
        targetAddress !== undefined &&
        (isAdmin || (role !== undefined && event.senderAddress === targetAddress))
      )
    case 'member-left':
      return (
        targetAddress !== undefined &&
        (event.senderAddress === targetAddress || isAdmin)
      )
  }
}
