import type { MessageItem } from '@frank/cashweb/types/messages'
import { decodeGroupItems, encodeGroupItems } from './group-message-items'

const digest = 'ab'.repeat(32)
const app = (itemType: string, value: unknown): MessageItem => ({
  type: 'application',
  itemType,
  value,
})

describe('group message items carry the message action plugins', () => {
  it('round trips every action item through a group payload', () => {
    const items: MessageItem[] = [
      app('reaction', { targetDigest: digest, emoji: '👍', action: 'add' }),
      app('message-pin', { targetDigest: digest, action: 'pin' }),
      app('message-edit', { targetDigest: digest, text: 'fixed' }),
      app('message-recall', { targetDigest: digest, reason: 'admin-delete' }),
      app('group-system-event', { kind: 'member-left', targetAddress: 'x' }),
      {
        type: 'application',
        itemType: 'voice-note',
        mimeType: 'audio/ogg',
        value: {
          mimeType: 'audio/ogg',
          data: '0102',
          durationMs: 1000,
          waveform: new Array(64).fill(3),
        },
      },
      {
        type: 'blob',
        mimeType: 'application/pdf',
        data: Uint8Array.of(1),
        filename: 'a.pdf',
      } as MessageItem,
    ]
    expect(decodeGroupItems(encodeGroupItems(items))).toEqual(items)
  })
})
