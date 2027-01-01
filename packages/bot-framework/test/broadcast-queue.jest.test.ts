import { BroadcastQueue } from '../src/broadcast-queue'

function text(value: string) {
  return { type: 'text', text: value } as const
}

describe('BroadcastQueue', () => {
  it('paces sends, snapshots inputs, and continues after recipient failures', async () => {
    let now = 0
    const sleeps: number[] = []
    const starts: number[] = []
    const queue = new BroadcastQueue({
      now: () => now,
      sleep: async milliseconds => {
        sleeps.push(milliseconds)
        now += milliseconds
      },
    })
    const recipients = ['alice', 'bob', 'carol']
    const items = [text('before')]
    const send = jest.fn(async (recipient: string) => {
      starts.push(now)
      if (recipient === 'bob') throw new Error('relay unavailable')
      return { payloadDigest: `${recipient}-digest` }
    })

    const pending = queue.enqueue(recipients, items, send, {
      delayMs: 250,
      stampValueWei: 7n,
    })
    recipients[1] = 'mutated'
    items[0] = text('after')
    await expect(pending).resolves.toEqual({
      total: 3,
      sent: 2,
      failed: 1,
      results: [
        { recipient: 'alice', status: 'sent', messageId: 'alice-digest' },
        { recipient: 'bob', status: 'failed', error: 'relay unavailable' },
        { recipient: 'carol', status: 'sent', messageId: 'carol-digest' },
      ],
    })
    expect(starts).toEqual([0, 250, 500])
    expect(sleeps).toEqual([250, 250])
    expect(send.mock.calls.map(call => call[0])).toEqual([
      'alice',
      'bob',
      'carol',
    ])
    expect(send.mock.calls[0]![1]).toEqual([text('before')])
    expect(send.mock.calls[0]![2]).toEqual({ stampValueWei: 7n })
  })

  it('serializes concurrent batches across the same bot queue', async () => {
    let now = 0
    const queue = new BroadcastQueue({
      now: () => now,
      sleep: async milliseconds => {
        now += milliseconds
      },
    })
    const order: string[] = []
    const send = jest.fn(async (recipient: string) => {
      order.push(recipient)
      return { payloadDigest: recipient }
    })
    const first = queue.enqueue(['a', 'b'], [text('one')], send, {
      delayMs: 10,
    })
    const second = queue.enqueue(['c'], [text('two')], send, {
      delayMs: 10,
    })
    await Promise.all([first, second])
    expect(order).toEqual(['a', 'b', 'c'])
    expect(now).toBe(20)
    await queue.idle()
  })

  it('rejects invalid batches before invoking the wallet', async () => {
    const queue = new BroadcastQueue()
    const send = jest.fn()
    expect(() => queue.enqueue([], [text('empty')], send)).toThrow(
      'non-empty array',
    )
    expect(() => queue.enqueue(['alice'], [], send)).toThrow('non-empty array')
    expect(() =>
      queue.enqueue(['alice'], [text('bad delay')], send, { delayMs: -1 }),
    ).toThrow('delayMs')
    expect(send).not.toHaveBeenCalled()
  })
})
