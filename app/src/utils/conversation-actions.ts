import { isWakeupCapabilitySidecar } from '@frank/wallet/message-item-plugins/contact-card/plugin'
import {
  reduceReactions,
  type ReactionPayload,
  type ReactionTally,
} from '@frank/wallet/message-item-plugins/reaction'
import {
  reducePins,
  type MessagePinPayload,
} from '@frank/wallet/message-item-plugins/message-pin'
import {
  reduceEdits,
  type MessageEditPayload,
  type MessageRevision,
} from '@frank/wallet/message-item-plugins/message-edit'
import {
  reduceRecalls,
  type MessageRecall,
  type MessageRecallPayload,
} from '@frank/wallet/message-item-plugins/message-recall'
import {
  isGroupSystemEventAuthorized,
  type GroupSystemEventPayload,
} from '@frank/wallet/message-item-plugins/group-system-event'
import type {
  ActionEvent,
  ActionScope,
  ActionTarget,
  GroupAuthority,
  GroupRole,
} from '@frank/wallet/message-item-plugins/shared/action-order'
import type { MessageItem } from '@frank/cashweb/types/messages'
import type {
  GroupRosterMember,
  SealedGroupMessageEnvelope,
} from '@frank/cashweb/groups/group-crypto'
import { safeChainDisplayAddress } from './chain-address'
import { sameCanonicalAddress } from './own-address'

export interface ConversationActionProjection {
  reactions: Map<string, ReactionTally[]>
  pinnedDigests: string[]
  edits: Map<string, MessageRevision[]>
  recalls: Map<string, MessageRecall>
  authorizedSystemEvents: Set<string>
  hiddenActionDigests: Set<string>
}

export interface ProjectableActionMessage {
  payloadDigest: string
  senderAddress?: string
  outbound?: boolean
  status?: string
  serverTime?: number
  groupEnvelope?: SealedGroupMessageEnvelope
  items?: readonly MessageItem[]
}

export interface ProjectableActionConversation {
  kind?: string
  messages?: readonly ProjectableActionMessage[]
  groupState?: {
    epoch: number
    roster?: readonly GroupRosterMember[]
    epochHistory?: Record<
      number,
      { roster?: readonly GroupRosterMember[] } | undefined
    >
  }
}

const EMPTY_CONVERSATION_ACTIONS: ConversationActionProjection = {
  reactions: new Map(),
  pinnedDigests: [],
  edits: new Map(),
  recalls: new Map(),
  authorizedSystemEvents: new Set(),
  hiddenActionDigests: new Set(),
}

const ACTION_ONLY_ITEM_TYPES = new Set<string>([
  'reaction',
  'message-pin',
  'message-edit',
  'message-recall',
])

/**
 * True for internal group epoch/roster rotation control items (`add-member`, `rotate-epoch`,
 * or `remove-member` carrying the rotated epoch secret to remaining members).
 * Removal notices without `epochSecretHex` (delivered to the removed member) remain visible.
 */
export function isSilentGroupControlItem(item: MessageItem): boolean {
  return (
    item.type === 'group-control' &&
    !(item.action === 'remove-member' && !item.epochSecretHex)
  )
}

/** True when a message carries only internal group membership/epoch rotation control envelopes. */
export function isSilentGroupControlMessage(
  items: readonly MessageItem[] | undefined,
): boolean {
  if (!items || items.length === 0) return false
  const meaningful = items.filter(item => !isWakeupCapabilitySidecar(item))
  return (
    meaningful.length > 0 &&
    meaningful.every(item => isSilentGroupControlItem(item))
  )
}

export function isSilentActionOnlyMessage(
  items: readonly MessageItem[] | undefined,
): boolean {
  if (!items || items.length === 0) return false
  const meaningful = items.filter(item => !isWakeupCapabilitySidecar(item))
  return (
    meaningful.length > 0 &&
    meaningful.every(
      item =>
        ACTION_ONLY_ITEM_TYPES.has(item.type) || isSilentGroupControlItem(item),
    )
  )
}

function normalizeActionSender(address: string | undefined): string {
  if (!address) return ''
  const canonical = safeChainDisplayAddress(address)
  return (canonical || address).toLowerCase()
}

function buildGroupAuthority(
  conv: ProjectableActionConversation,
): GroupAuthority {
  return {
    roleAt(address: string, epoch: number): GroupRole | undefined {
      const state = conv.groupState
      if (!state) return undefined
      const record = epoch === state.epoch ? state : state.epochHistory?.[epoch]
      const roster = record?.roster
      if (!roster) return undefined
      const member = roster.find(m => sameCanonicalAddress(m.address, address))
      return member?.role
    },
  }
}

export function projectConversationActions(
  conv: ProjectableActionConversation | null | undefined,
): ConversationActionProjection {
  if (!conv || !Array.isArray(conv.messages) || conv.messages.length === 0) {
    return EMPTY_CONVERSATION_ACTIONS
  }
  const isGroup = conv.kind === 'group'
  const authority = isGroup ? buildGroupAuthority(conv) : undefined
  const scope: ActionScope =
    isGroup && authority ? { mode: 'group', authority } : { mode: 'direct' }

  const targets = new Map<string, ActionTarget>()
  const reactionEvents: ActionEvent<ReactionPayload>[] = []
  const pinEvents: ActionEvent<MessagePinPayload>[] = []
  const editEvents: ActionEvent<MessageEditPayload>[] = []
  const recallEvents: ActionEvent<MessageRecallPayload>[] = []
  const systemEventRows: Array<{
    digest: string
    event: ActionEvent<GroupSystemEventPayload>
  }> = []
  const hiddenActionDigests = new Set<string>()

  for (const msg of conv.messages) {
    const digest = (msg.payloadDigest || '').toLowerCase()
    if (!digest) continue
    const sender = normalizeActionSender(msg.senderAddress)
    const epoch = isGroup
      ? (msg.groupEnvelope?.epoch ??
        (msg.outbound ? conv.groupState?.epoch : undefined))
      : undefined
    const serverTime =
      typeof msg.serverTime === 'number' && Number.isFinite(msg.serverTime)
        ? msg.serverTime
        : Number.MAX_SAFE_INTEGER

    targets.set(digest, {
      senderAddress: sender,
      ...(epoch !== undefined ? { epoch } : {}),
    })

    if (isSilentActionOnlyMessage(msg.items)) {
      hiddenActionDigests.add(msg.payloadDigest)
    }
    if (msg.status === 'error') continue

    for (const item of msg.items ?? []) {
      switch (item.type) {
        case 'reaction':
          reactionEvents.push({
            serverTime,
            payloadDigest: digest,
            senderAddress: sender,
            epoch,
            item: {
              targetDigest: item.targetDigest.toLowerCase(),
              emoji: item.emoji,
              action: item.action,
            },
          })
          break
        case 'message-pin':
          pinEvents.push({
            serverTime,
            payloadDigest: digest,
            senderAddress: sender,
            epoch,
            item: {
              targetDigest: item.targetDigest.toLowerCase(),
              action: item.action,
            },
          })
          break
        case 'message-edit':
          editEvents.push({
            serverTime,
            payloadDigest: digest,
            senderAddress: sender,
            epoch,
            item: {
              targetDigest: item.targetDigest.toLowerCase(),
              text: item.text,
            },
          })
          break
        case 'message-recall':
          recallEvents.push({
            serverTime,
            payloadDigest: digest,
            senderAddress: sender,
            epoch,
            item: {
              targetDigest: item.targetDigest.toLowerCase(),
              ...(item.reason ? { reason: item.reason } : {}),
            },
          })
          break
        case 'group-system-event':
          systemEventRows.push({
            digest: msg.payloadDigest,
            event: {
              serverTime,
              payloadDigest: digest,
              senderAddress: sender,
              epoch,
              item: {
                kind: item.kind,
                ...(item.targetAddress
                  ? {
                      targetAddress: normalizeActionSender(item.targetAddress),
                    }
                  : {}),
                ...(item.summary ? { summary: item.summary } : {}),
                ...(item.epoch !== undefined ? { epoch: item.epoch } : {}),
              },
            },
          })
          break
      }
    }
  }

  const lookupTarget = (d: string) => targets.get(d.toLowerCase())
  const reactions =
    reactionEvents.length > 0 ? reduceReactions(reactionEvents) : new Map()
  const pinnedDigests =
    pinEvents.length > 0 ? reducePins(pinEvents, lookupTarget, scope) : []
  const edits =
    editEvents.length > 0 ? reduceEdits(editEvents, lookupTarget) : new Map()
  const recalls =
    recallEvents.length > 0
      ? reduceRecalls(recallEvents, lookupTarget, scope)
      : new Map()

  const authorizedSystemEvents = new Set<string>()
  for (const row of systemEventRows) {
    if (!isGroup) {
      if (
        row.event.item.kind === 'member-left' &&
        row.event.item.targetAddress === row.event.senderAddress
      ) {
        authorizedSystemEvents.add(row.digest)
      }
      continue
    }
    if (
      authority &&
      isGroupSystemEventAuthorized(row.event, {
        authority,
        targetEpoch: row.event.epoch,
      })
    ) {
      authorizedSystemEvents.add(row.digest)
    }
  }

  return {
    reactions,
    pinnedDigests,
    edits,
    recalls,
    authorizedSystemEvents,
    hiddenActionDigests,
  }
}
