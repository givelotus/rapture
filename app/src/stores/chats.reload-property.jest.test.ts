/**
 * Fixed cases of the reload property: the sequences it was written for, and ones worth naming.
 * The property, and what these use, are in `testing/reload-property.ts`; the seeded sequences
 * run in `chats.reload-property-<n>.jest.test.ts`.
 */
import {
  ME,
  PEER_1,
  PEER_2,
  PEER_OF,
  STRANGER,
  STRANGER_THREAD,
  UNKNOWN,
  UNOPENED,
  WITH_PEER_1,
  WITH_PEER_2,
  digestsShown,
  expectReloadShowsTheSession,
  fixtureThreadId,
  message,
  mockDisk,
  openStore,
  projectedRow,
  quietly,
  row,
  visible,
} from './testing/reload-property'
import { collidedMessageId } from './chats'
import type { ReceivedMessageWrapper } from '@frank/cashweb/types/user-interface'

describe('the sequences this was written for', () => {
  const CONVERSATION_D = WITH_PEER_2
  const digestOfM = 'triple-m'

  it("a peer's old message after a deletion, then two messages built to collide: nothing of it stops a reload", async () => {
    await quietly(async () => {
      const { chats, session } = await expectReloadShowsTheSession([
        { kind: 'delete', conversationId: WITH_PEER_1, deletedAt: 500 },
        {
          kind: 'receive',
          batch: [message('triple-p', PEER_1, WITH_PEER_1, 400, 'L')],
        },
        {
          kind: 'receive',
          batch: [
            message(
              'triple-r',
              STRANGER,
              UNOPENED,
              600,
              collidedMessageId('L', digestOfM),
            ),
          ],
        },
        {
          kind: 'receive',
          batch: [message(digestOfM, STRANGER, CONVERSATION_D, 700, 'L')],
        },
      ])
      // The old message did not come back, so it holds nothing; the other two are kept.
      expect([...mockDisk.rows.keys()].sort()).toEqual(['triple-m', 'triple-r'])
      expect(chats.conversations[WITH_PEER_1].deletedAt).toBe(500)
      expect(fixtureThreadId(STRANGER)).toBe(STRANGER_THREAD)
      expect(chats.conversations[CONVERSATION_D].address).toBe(PEER_2)
      expect(chats.messages[digestOfM].requestedConversationId).toBe(
        CONVERSATION_D,
      )
      expect(session.messageIds).toEqual({
        L: STRANGER_THREAD,
        [collidedMessageId('L', digestOfM)]: UNOPENED,
      })
    })
  })

  it('rejects the same three old unprojected rows without changing any stored owner or receipt', async () => {
    await quietly(async () => {
      const { chats, save, restore } = await openStore()
      chats.conversations[WITH_PEER_1].deletedAt = 500
      for (const wrapper of [
        message('triple-p', PEER_1, WITH_PEER_1, 400, 'L'),
        message(
          'triple-r',
          STRANGER,
          UNOPENED,
          600,
          collidedMessageId('L', digestOfM),
        ),
        message(digestOfM, STRANGER, CONVERSATION_D, 700, 'L'),
      ])
        mockDisk.rows.set(wrapper.index, row(wrapper))
      await save(chats.$state)
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(restore()).rejects.toThrow(
          'Unsupported stored direct admission format: original third-party claim requires a persisted local owner',
        )
        expect(chats.conversations[CONVERSATION_D].address).toBe(PEER_2)
      }
    })
  })

  it("a peer's replayed message older than the deletion is absent in the session and after a reload, and counts nowhere", async () => {
    await quietly(async () => {
      const { session } = await expectReloadShowsTheSession([
        {
          kind: 'receive',
          batch: [message('replay-kept', PEER_1, WITH_PEER_1, 300)],
        },
        { kind: 'delete', conversationId: WITH_PEER_1, deletedAt: 500 },
        {
          kind: 'receive',
          batch: [message('replay-old', PEER_1, WITH_PEER_1, 400)],
        },
      ])
      expect(
        session.conversations.find(c => c.id === WITH_PEER_1),
      ).toMatchObject({ deletedAt: 500, messages: [], unread: 0 })
      expect(mockDisk.rows.size).toBe(0)
    })
  })

  it('a new message from the peer after the deletion reopens it, with only the new message', async () => {
    await quietly(async () => {
      const { session } = await expectReloadShowsTheSession([
        {
          kind: 'receive',
          batch: [message('reopen-old', PEER_1, WITH_PEER_1, 300)],
        },
        { kind: 'delete', conversationId: WITH_PEER_1, deletedAt: 500 },
        {
          kind: 'receive',
          batch: [
            message('reopen-stranger', STRANGER, WITH_PEER_1, 550),
            message('reopen-new', PEER_1, WITH_PEER_1, 600),
          ],
        },
      ])
      const reopened = session.conversations.find(c => c.id === WITH_PEER_1)
      expect(reopened?.deletedAt).toBeUndefined()
      expect(reopened?.messages.map(m => m.digest)).toEqual(['reopen-new'])
      expect(reopened?.participants).not.toContain(STRANGER)
    })
  })
})

describe('a deleted message leaves a tombstone', () => {
  /** A received message that brought money: a stamp and a payment to a one-time account. */
  const paid = (index: string, sender: string, conversationId: string) => {
    const wrapper = message(index, sender, conversationId, 300)
    Object.assign(wrapper.message, {
      stampPayments: [
        {
          txHash: '0x' + 'ef'.repeat(32),
          destinationAddress: '0x' + 'c1'.repeat(20),
          valueWei: '1000',
        },
      ],
      items: [
        { type: 'text', text: index },
        {
          type: 'stealth',
          amount: 5,
          ephemeralPubKey: '02' + 'ab'.repeat(32),
          transactions: ['cd'.repeat(32)],
        },
      ],
    })
    return wrapper
  }

  it('one deleted message, received or sent, with or without money, stays deleted when the relay hands its row back; its content is off the disk', async () => {
    await quietly(async () => {
      const rows = [
        paid('tomb-paid', PEER_1, WITH_PEER_1),
        message('tomb-plain', PEER_1, WITH_PEER_1, 310),
        // Our own message, read back from our own mailbox.
        message('tomb-sent', ME, WITH_PEER_1, 320),
        message('tomb-kept', PEER_1, WITH_PEER_1, 330),
      ]
      const { session } = await expectReloadShowsTheSession([
        { kind: 'receive', batch: rows },
        { kind: 'delete-message', index: 'tomb-paid' },
        { kind: 'delete-message', index: 'tomb-plain' },
        { kind: 'delete-message', index: 'tomb-sent' },
        // A poll that starts over: the relay still has all four.
        { kind: 'receive', batch: rows },
        { kind: 'receive', batch: [rows[2]] },
      ])
      expect(
        session.conversations
          .find(c => c.id === WITH_PEER_1)
          ?.messages.map(m => m.digest),
      ).toEqual(['tomb-kept'])
      // Nothing of the deleted messages is on the disk: not text, not items. Only that they
      // are deleted.
      expect([...mockDisk.rows.keys()]).toEqual(['tomb-kept'])
      expect([...mockDisk.suppressed].sort()).toEqual([
        'tomb-paid',
        'tomb-plain',
        'tomb-sent',
      ])
    })
  })

  // The owner's own use: clear everything to start fresh, and keep the money. Deleting asks the
  // wallet nothing (this store has no wallet at all here, and no chain), so there is nothing a
  // delete could move; that the coins are still spent from afterwards, and found by a second
  // wallet of the account, is shown with real wallets in
  // packages/wallet/chain/received-payments.anvil.integration.ts.
  it('every chat cleared: every conversation is empty and stays empty when the relay hands the whole mailbox back, in the session and after a reload', async () => {
    await quietly(async () => {
      const mailbox = [
        paid('fresh-1', PEER_1, WITH_PEER_1),
        message('fresh-2', ME, WITH_PEER_1, 305),
        paid('fresh-3', PEER_2, WITH_PEER_2),
        message('fresh-4', PEER_2, WITH_PEER_2, 315),
        message('fresh-5', ME, WITH_PEER_2, 320),
        paid('fresh-6', STRANGER, UNKNOWN),
      ]
      const { chats, reload } = await openStore()
      await chats.receiveMessages(mailbox, ME)
      expect(
        Object.values(chats.conversations).flatMap(c => c.messages),
      ).toHaveLength(mailbox.length)

      for (const conversation of Object.values(chats.conversations))
        await chats.clearConversation(conversation.id)
      const empty = visible(chats.$state)
      expect(digestsShown(empty)).toEqual([])
      expect(empty.conversations.every(c => c.unread === 0)).toBe(true)
      // The conversations themselves are still there: cleared, not deleted.
      expect(empty.conversations.map(c => c.id)).toEqual(
        expect.arrayContaining([WITH_PEER_1, WITH_PEER_2]),
      )
      expect(mockDisk.rows.size).toBe(0)

      // The relay hands everything back, twice (a poll from the start, a second frontend's
      // cursor reset): nothing returns.
      await chats.receiveMessages(mailbox, ME)
      await chats.receiveMessages([...mailbox].reverse(), ME)
      expect(visible(chats.$state)).toEqual(empty)
      expect(mockDisk.rows.size).toBe(0)

      const reloaded = await reload(chats.$state)
      expect(visible(reloaded as never)).toEqual(empty)
      expect(visible((await reload(reloaded)) as never)).toEqual(empty)

      // Starting fresh works: a new message is shown, alone.
      await chats.receiveMessages(
        [message('fresh-new', PEER_1, WITH_PEER_1, 400)],
        ME,
      )
      expect(digestsShown(visible(chats.$state))).toEqual(['fresh-new'])
    })
  })
})

describe('a note to self that carries only records', () => {
  it('is in no conversation in the session or after a reload, beside messages that are', async () => {
    await quietly(async () => {
      const records = (index: string, sender: string, type: string) => {
        const wrapper = message(index, sender, WITH_PEER_1, 350)
        return {
          ...wrapper,
          conversationId: undefined,
          outbound: false,
          copartyAddress: sender,
          message: {
            ...wrapper.message,
            conversationId: undefined,
            outbound: false,
            destinationAddress: ME,
            items: [{ type, swapId: index }],
          },
        } as unknown as ReceivedMessageWrapper
      }
      const { chats, session } = await expectReloadShowsTheSession([
        {
          kind: 'receive',
          batch: [
            message('before', PEER_1, WITH_PEER_1, 300),
            // Our own swap note, a peer's row built to look like one, and a wallet record
            // that should never have arrived: none of them is a message.
            records('own-swap-note', ME, 'swap-record'),
            records('peer-swap-note', PEER_1, 'swap-record'),
            records('wallet-record', ME, 'wallet-sync'),
            message('after', PEER_1, WITH_PEER_1, 400),
          ],
        },
        // The relay hands the note back on a later poll.
        {
          kind: 'receive',
          batch: [records('own-swap-note', ME, 'swap-record')],
        },
      ])
      expect(
        session.conversations.flatMap(c => c.messages.map(m => m.digest)),
      ).toEqual(['before', 'after'])
      expect([...mockDisk.rows.keys()].sort()).toEqual(['after', 'before'])
      expect(Object.keys(chats.messages).sort()).toEqual(['after', 'before'])
    })
  })
})

describe('a conversation the saved metadata does not know', () => {
  it('reconstructs our peer thread and the explicitly projected stranger thread from rows without metadata', async () => {
    await quietly(async () => {
      const { chats, reload } = await openStore()
      const FRESH = '44444444-4444-4444-8444-444444444444'
      PEER_OF[FRESH] = PEER_1
      const stranger = message('lost-stranger', STRANGER, FRESH, 10)
      stranger.message.stampPayments = [
        {
          txHash: '0x' + 'ef'.repeat(32),
          destinationAddress: '0x' + 'c1'.repeat(20),
          valueWei: '1000',
        },
      ] as never
      stranger.message.outpoints = [
        { txId: 'ab'.repeat(32), outputIndex: 2, satoshis: 42 },
      ] as never
      const projected = projectedRow(stranger, PEER_1)
      const mine = row(message('lost-mine', ME, FRESH, 20))
      mockDisk.rows.set(projected.index, projected)
      mockDisk.rows.set(mine.index, mine)
      const state = await reload(chats.$state)
      const reloaded = visible(state as never)
      expect(reloaded.conversations.find(c => c.id === FRESH)).toMatchObject({
        peer: PEER_1,
        messages: [{ digest: 'lost-mine', sender: ME, mine: true }],
      })
      expect(
        reloaded.conversations.find(c => c.id === STRANGER_THREAD),
      ).toMatchObject({
        peer: STRANGER,
        messages: [{ digest: 'lost-stranger', sender: STRANGER, mine: false }],
      })
      expect(state.messages['lost-stranger']).toMatchObject({
        ...stranger.message,
        conversationId: STRANGER_THREAD,
        requestedConversationId: FRESH,
      })
      expect(
        state.conversations[FRESH].pendingParticipantRequests?.[STRANGER],
      ).toMatchObject({
        senderConversationId: STRANGER_THREAD,
        referencedConversationId: FRESH,
        payloadDigest: 'lost-stranger',
      })
      expect(chats.conversations[FRESH]).toBeUndefined()
    })
  })

  it('rejects an unprojected stranger row even when an own row establishes the missing peer owner', async () => {
    await quietly(async () => {
      const { chats, save, restore } = await openStore()
      const FRESH = '44444444-4444-4444-8444-444444444444'
      PEER_OF[FRESH] = PEER_1
      for (const wrapper of [
        message('lost-stranger', STRANGER, FRESH, 10),
        message('lost-mine', ME, FRESH, 20),
      ])
        mockDisk.rows.set(wrapper.index, row(wrapper))
      await save(chats.$state)
      await expect(restore()).rejects.toThrow(
        'Unsupported stored direct admission format: original third-party claim requires a persisted local owner',
      )
      expect(chats.conversations[FRESH]).toBeUndefined()
    })
  })
})
