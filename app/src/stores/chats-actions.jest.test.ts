/** @jest-environment node */
import {
  isSilentActionOnlyMessage,
  projectConversationActions,
  type ChatMessage,
  type Conversation,
} from './chats'

const ALICE = '0x1111111111111111111111111111111111111111'
const BOB = '0x2222222222222222222222222222222222222222'
const EX_ADMIN = '0x3333333333333333333333333333333333333333'
const D = (n: number) => n.toString(16).padStart(64, '0')

function msg(
  n: number,
  senderAddress: string,
  serverTime: number,
  items: ChatMessage['items'],
  epoch?: number,
): ChatMessage {
  return {
    payloadDigest: D(n),
    senderAddress,
    destinationAddress: BOB,
    outbound: senderAddress === ALICE,
    status: 'confirmed',
    serverTime,
    timestamp: serverTime,
    outpoints: [],
    items,
    ...(epoch !== undefined
      ? {
          groupEnvelope: {
            epoch,
            ciphertext: '00',
            nonce: '00',
            writeSignature: '00',
          },
        }
      : {}),
  }
}

describe('projectConversationActions (Wave 4 C4/C5/C6)', () => {
  it('aggregates reactions, pins, edits, and author recalls deterministically in direct chats', () => {
    const conv = {
      id: 'conv-dm',
      kind: 'direct',
      address: BOB,
      participants: [ALICE, BOB],
      messages: [
        msg(1, ALICE, 100, [{ type: 'text', text: 'Original draft' }]),
        msg(2, BOB, 120, [{ type: 'text', text: 'Bob reply' }]),
        msg(3, BOB, 130, [
          { type: 'reaction', targetDigest: D(1), emoji: '👍', action: 'add' },
        ]),
        msg(4, ALICE, 130, [
          { type: 'reaction', targetDigest: D(1), emoji: '👍', action: 'add' },
        ]),
        msg(5, ALICE, 140, [
          { type: 'message-edit', targetDigest: D(1), text: 'Edited draft v2' },
        ]),
        // Unauthorized edit from Bob on Alice's message is rejected
        msg(6, BOB, 150, [
          { type: 'message-edit', targetDigest: D(1), text: 'Hijacked' },
        ]),
        msg(7, BOB, 160, [
          { type: 'message-pin', targetDigest: D(1), action: 'pin' },
        ]),
        msg(8, BOB, 170, [
          {
            type: 'message-recall',
            targetDigest: D(2),
            reason: 'author-delete',
          },
        ]),
      ],
      totalUnreadMessages: 0,
      totalUnreadValue: 0,
      totalValue: 0,
      lastReceived: 170,
      lastRead: 170,
    } as unknown as Conversation

    const projected = projectConversationActions(conv)
    expect(projected.reactions.get(D(1))).toEqual([
      {
        emoji: '👍',
        senders: [ALICE.toLowerCase(), BOB.toLowerCase()].sort(),
      },
    ])
    expect(projected.edits.get(D(1))?.map(e => e.text)).toEqual([
      'Edited draft v2',
    ])
    expect(projected.pinnedDigests).toEqual([D(1)])
    expect(projected.recalls.get(D(2))).toMatchObject({
      reason: 'author-delete',
      recalledBy: BOB.toLowerCase(),
    })
    expect(projected.hiddenActionDigests.has(D(3))).toBe(true)
    expect(projected.hiddenActionDigests.has(D(5))).toBe(true)
    expect(projected.hiddenActionDigests.has(D(7))).toBe(true)
    expect(projected.hiddenActionDigests.has(D(8))).toBe(true)
    expect(projected.hiddenActionDigests.has(D(1))).toBe(false)
    expect(isSilentActionOnlyMessage([{ type: 'text', text: 'hi' }])).toBe(
      false,
    )
  })

  it('enforces group admin e_action >= e_target on pins, admin-deletes, and group-system-event', () => {
    const conv = {
      id: 'conv-group',
      kind: 'group',
      address: 'group:' + 'ab'.repeat(32),
      participants: [ALICE, BOB, EX_ADMIN],
      groupState: {
        epoch: 5,
        roster: [
          {
            address: ALICE,
            role: 'admin',
            index: 0,
            epochSigningPubKeyHex: '02',
          },
          {
            address: BOB,
            role: 'member',
            index: 1,
            epochSigningPubKeyHex: '02',
          },
          {
            address: EX_ADMIN,
            role: 'member',
            index: 2,
            epochSigningPubKeyHex: '02',
          },
        ],
        epochHistory: {
          3: {
            epochSecretHex: '11'.repeat(32),
            epochFrame: {} as never,
            roster: [
              {
                address: ALICE,
                role: 'admin',
                index: 0,
                epochSigningPubKeyHex: '02',
              },
              {
                address: BOB,
                role: 'member',
                index: 1,
                epochSigningPubKeyHex: '02',
              },
              {
                address: EX_ADMIN,
                role: 'admin',
                index: 2,
                epochSigningPubKeyHex: '02',
              },
            ],
          },
          4: {
            epochSecretHex: '22'.repeat(32),
            epochFrame: {} as never,
            roster: [
              {
                address: ALICE,
                role: 'admin',
                index: 0,
                epochSigningPubKeyHex: '02',
              },
              {
                address: BOB,
                role: 'member',
                index: 1,
                epochSigningPubKeyHex: '02',
              },
              {
                address: EX_ADMIN,
                role: 'member',
                index: 2,
                epochSigningPubKeyHex: '02',
              },
            ],
          },
        },
      },
      messages: [
        msg(1, BOB, 100, [{ type: 'text', text: 'Epoch 4 message' }], 4),
        // Demoted ex-admin tries to pin & delete in epoch 5 -> rejected
        msg(
          2,
          EX_ADMIN,
          110,
          [{ type: 'message-pin', targetDigest: D(1), action: 'pin' }],
          5,
        ),
        msg(
          3,
          EX_ADMIN,
          115,
          [
            {
              type: 'message-recall',
              targetDigest: D(1),
              reason: 'admin-delete',
            },
          ],
          5,
        ),
        // Replay from older epoch 3 against epoch 4 target -> rejected (e_action < e_target)
        msg(
          4,
          EX_ADMIN,
          120,
          [{ type: 'message-pin', targetDigest: D(1), action: 'pin' }],
          3,
        ),
        // Current admin in epoch 5 pins -> accepted
        msg(
          5,
          ALICE,
          130,
          [
            { type: 'message-pin', targetDigest: D(1), action: 'pin' },
            { type: 'group-system-event', kind: 'message-pinned', epoch: 5 },
          ],
          5,
        ),
        // Forged admin-promoted system event from non-admin Bob -> rejected
        msg(
          6,
          BOB,
          140,
          [
            {
              type: 'group-system-event',
              kind: 'admin-promoted',
              targetAddress: BOB,
              epoch: 5,
            },
          ],
          5,
        ),
        // Valid metadata-updated system event from admin Alice -> accepted
        msg(
          7,
          ALICE,
          150,
          [{ type: 'group-system-event', kind: 'metadata-updated', epoch: 5 }],
          5,
        ),
      ],
      totalUnreadMessages: 0,
      totalUnreadValue: 0,
      totalValue: 0,
      lastReceived: 150,
      lastRead: 150,
    } as unknown as Conversation

    const projected = projectConversationActions(conv)
    expect(projected.pinnedDigests).toEqual([D(1)])
    expect(projected.recalls.size).toBe(0)
    expect(projected.authorizedSystemEvents.has(D(5))).toBe(true)
    expect(projected.authorizedSystemEvents.has(D(6))).toBe(false)
    expect(projected.authorizedSystemEvents.has(D(7))).toBe(true)
    // Message 5 carries both message-pin and group-system-event, so it renders its system event pill
    expect(projected.hiddenActionDigests.has(D(5))).toBe(false)
  })

  it('suppresses internal group-control membership-change envelopes in 1:1 DMs while preserving invitations and removal notices', () => {
    const conv = {
      id: 'dm-group-control-cleanup',
      kind: 'direct',
      address: BOB,
      participants: [ALICE, BOB],
      messages: [
        msg(1, BOB, 100, [{ type: 'text', text: 'hello' }]),
        msg(2, ALICE, 110, [
          {
            type: 'group-control',
            groupId: 'ab'.repeat(32),
            action: 'add-member',
            epoch: 2,
            prevEpochHash: '00'.repeat(32),
            epochSecretHex: '22'.repeat(32),
            authoritySigHex: '11'.repeat(64),
          } as never,
        ]),
        msg(3, ALICE, 120, [
          {
            type: 'group-control',
            groupId: 'ab'.repeat(32),
            action: 'rotate-epoch',
            epoch: 3,
            prevEpochHash: '00'.repeat(32),
            epochSecretHex: '33'.repeat(32),
            authoritySigHex: '11'.repeat(64),
          } as never,
        ]),
        msg(4, ALICE, 130, [
          {
            type: 'group-welcome',
            groupId: 'ab'.repeat(32),
            groupName: 'XPI Kyngz',
          } as never,
        ]),
        msg(5, BOB, 140, [
          {
            type: 'group-control',
            groupId: 'ab'.repeat(32),
            action: 'remove-member',
            epoch: 4,
            prevEpochHash: '00'.repeat(32),
            authoritySigHex: '11'.repeat(64),
          } as never,
        ]),
      ],
    } as unknown as Conversation

    const projected = projectConversationActions(conv)
    expect(projected.hiddenActionDigests.has(D(1))).toBe(false)
    // Membership/epoch rotation control packets are hidden from 1:1 DMs
    expect(projected.hiddenActionDigests.has(D(2))).toBe(true)
    expect(projected.hiddenActionDigests.has(D(3))).toBe(true)
    // Invitations and removal notices without epochSecretHex stay visible
    expect(projected.hiddenActionDigests.has(D(4))).toBe(false)
    expect(projected.hiddenActionDigests.has(D(5))).toBe(false)
  })
})
