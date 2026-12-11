import type { MessageItem } from '@frank/cashweb/types/messages'
import { decodeGroupItems, encodeGroupItems } from './group-message-items'

const digest = 'ab'.repeat(32)

describe('group message items carry the message action plugins', () => {
  it('round trips every action item through a group payload', () => {
    const items: MessageItem[] = [
      { type: 'reaction', targetDigest: digest, emoji: '👍', action: 'add' },
      { type: 'message-pin', targetDigest: digest, action: 'pin' },
      { type: 'message-edit', targetDigest: digest, text: 'fixed' },
      {
        type: 'message-recall',
        targetDigest: digest,
        reason: 'admin-delete',
      },
      {
        type: 'group-system-event',
        kind: 'member-left',
        targetAddress: 'x',
      },
      {
        type: 'voice-note',
        mimeType: 'audio/ogg',
        data: Uint8Array.of(1, 2),
        durationMs: 1000,
        waveform: new Array(64).fill(3),
      },
      {
        type: 'blob',
        mimeType: 'application/pdf',
        data: Uint8Array.of(1),
        filename: 'a.pdf',
      },
    ]
    expect(decodeGroupItems(encodeGroupItems(items))).toEqual(items)
  })
})
