import { byDisplayTime } from './chats-domain'

describe('byDisplayTime', () => {
  it('keeps older failed/pending outgoing messages at their timestamp instead of pinning them below newer sent messages', () => {
    const failedOld = {
      payloadDigest: 'pending:old-failed',
      serverTime: 1_000,
      receivedTime: 1_000,
    }
    const sentNew = {
      payloadDigest: 'aaaa1111',
      serverTime: 2_000,
      receivedTime: 2_000,
    }
    const replyNew = {
      payloadDigest: 'bbbb2222',
      serverTime: 2_001,
      receivedTime: 2_001,
    }

    const ordered = [replyNew, failedOld, sentNew].sort(byDisplayTime)
    expect(ordered.map(m => m.payloadDigest)).toEqual([
      'pending:old-failed',
      'aaaa1111',
      'bbbb2222',
    ])
  })

  it('breaks equal-timestamp ties with confirmed messages before pending ones', () => {
    const pendingSameTime = {
      payloadDigest: 'pending:same',
      serverTime: 5_000,
    }
    const confirmedSameTime = {
      payloadDigest: 'zzzz9999',
      serverTime: 5_000,
    }

    const ordered = [pendingSameTime, confirmedSameTime].sort(byDisplayTime)
    expect(ordered.map(m => m.payloadDigest)).toEqual([
      'zzzz9999',
      'pending:same',
    ])
  })
})
