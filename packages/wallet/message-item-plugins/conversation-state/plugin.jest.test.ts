import { encodeCanonical } from '@frank/codec'
import type { ConversationStateItem } from '@frank/cashweb/types/messages'

import {
  MessageItemDecodeError,
  MessageItemEncodeError,
} from '@frank/cashweb/message-items/registry'
import {
  describePluginContract,
  registryWith,
  standaloneDecodeContext,
} from '../shared/plugin-contract.testutil'
import { initConversationStatePlugin } from './plugin'

const CONVERSATION = '123e4567-e89b-52d3-a456-426614174000'
const PEER = '0x' + 'b2'.repeat(20)
const GROUP_ID = 'ab'.repeat(32)

describePluginContract({
  type: 'conversation-state',
  init: initConversationStatePlugin,
  samples: [
    {
      item: {
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        peer: PEER,
        clearedBefore: 1760000000000,
      },
      preview: 'Conversation state',
    },
    {
      item: {
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        peer: PEER,
        readUpTo: 1760000000001,
      },
      preview: 'Conversation state',
    },
    {
      item: {
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        peer: PEER,
        subject: 'Audit thread',
        subjectSetAt: 1760000000002,
      },
      preview: 'Conversation state',
    },
    {
      // A removed subject, with mute and other facts beside it.
      item: {
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        peer: PEER,
        clearedBefore: 1760000000000,
        readUpTo: 1760000000001,
        subject: '',
        subjectSetAt: 1760000000002,
        mutedUntil: 1760003600000,
        mutedSetAt: 1760000000003,
      },
      preview: 'Conversation state',
    },
    {
      item: {
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'group',
        groupId: GROUP_ID,
        readUpTo: 1760000000005,
        mutedUntil: 0,
        mutedSetAt: 1760000000006,
        membershipStatus: 'left',
        membershipStatusSetAt: 1760000000007,
      },
      preview: 'Conversation state',
    },
  ],
})

describe('a conversation-state note must state a fact and obey kind invariants', () => {
  const registry = registryWith(
    'conversation-state',
    initConversationStatePlugin,
  )

  it('is not encoded without a fact', () => {
    expect(() =>
      registry.encodeItem({
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        peer: PEER,
      } as ConversationStateItem),
    ).toThrow(MessageItemEncodeError)
  })

  it('is refused on receive without a fact', () => {
    const bytes = encodeCanonical(
      new Map<bigint, string>([
        [0n, CONVERSATION],
        [1n, 'direct'],
        [2n, PEER],
      ]),
    )
    expect(() =>
      registry.decodeItem(
        'conversation-state',
        bytes,
        standaloneDecodeContext(),
      ),
    ).toThrow(MessageItemDecodeError)
  })

  it('carries a subject only with the time it was set, and a time only with a subject', () => {
    for (const half of [{ subject: 'Audit thread' }, { subjectSetAt: 5 }]) {
      expect(() =>
        registry.encodeItem({
          type: 'conversation-state',
          conversationId: CONVERSATION,
          kind: 'direct',
          peer: PEER,
          ...half,
        } as ConversationStateItem),
      ).toThrow(MessageItemEncodeError)
    }
    const bytes = encodeCanonical(
      new Map<bigint, string>([
        [0n, CONVERSATION],
        [1n, 'direct'],
        [2n, PEER],
        [6n, 'Audit thread'],
      ]),
    )
    expect(() =>
      registry.decodeItem(
        'conversation-state',
        bytes,
        standaloneDecodeContext(),
      ),
    ).toThrow(MessageItemDecodeError)
  })

  it('pairs mutedUntil with mutedSetAt and membershipStatus with membershipStatusSetAt', () => {
    for (const half of [{ mutedUntil: 100 }, { mutedSetAt: 5 }]) {
      expect(() =>
        registry.encodeItem({
          type: 'conversation-state',
          conversationId: CONVERSATION,
          kind: 'direct',
          peer: PEER,
          ...half,
        } as ConversationStateItem),
      ).toThrow(MessageItemEncodeError)
    }
    for (const half of [
      { membershipStatus: 'left' as const },
      { membershipStatusSetAt: 5 },
    ]) {
      expect(() =>
        registry.encodeItem({
          type: 'conversation-state',
          conversationId: CONVERSATION,
          kind: 'group',
          groupId: GROUP_ID,
          ...half,
        } as ConversationStateItem),
      ).toThrow(MessageItemEncodeError)
    }
  })

  it('enforces direct vs group field exclusivity', () => {
    expect(() =>
      registry.encodeItem({
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        groupId: GROUP_ID,
        readUpTo: 10,
      } as ConversationStateItem),
    ).toThrow(MessageItemEncodeError)

    expect(() =>
      registry.encodeItem({
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'direct',
        peer: PEER,
        membershipStatus: 'left',
        membershipStatusSetAt: 10,
      } as ConversationStateItem),
    ).toThrow(MessageItemEncodeError)

    expect(() =>
      registry.encodeItem({
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'group',
        peer: PEER,
        readUpTo: 10,
      } as ConversationStateItem),
    ).toThrow(MessageItemEncodeError)

    expect(() =>
      registry.encodeItem({
        type: 'conversation-state',
        conversationId: CONVERSATION,
        kind: 'group',
        groupId: GROUP_ID,
        subject: 'Nope',
        subjectSetAt: 10,
      } as ConversationStateItem),
    ).toThrow(MessageItemEncodeError)
  })
})
