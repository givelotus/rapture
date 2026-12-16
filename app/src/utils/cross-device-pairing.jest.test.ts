import {
  encodePairingQrUri,
  formatDisplayPin,
  formatManualPairingCode,
  parsePairingCode,
  receiveAccountOverRelay,
  RelayPairingClient,
  sendAccountOverRelay,
  startCrossDevicePairingSession,
  type CrossDevicePairingPhase,
} from './cross-device-pairing'

/**
 * In-memory mock implementing the exact HTTP contract of
 * `backend/cashweb/cashweb-registry/src/http/pairing.rs`.
 */
function createMockRelayFetch() {
  let sessionCounter = 0
  const sessions = new Map<
    string,
    {
      nextSeq: number
      messages: Array<{
        seq: number
        role: 'sender' | 'receiver'
        kind: string
        envelope: unknown
      }>
    }
  >()

  const mockFetch = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input))
      const method = (init?.method ?? 'GET').toUpperCase()

      if (method === 'POST' && url.pathname === '/api/v1/pairing/sessions') {
        const sid = (++sessionCounter).toString(16).padStart(32, '0')
        sessions.set(sid, { nextSeq: 1, messages: [] })
        return new Response(
          JSON.stringify({ session_id: sid, expires_in_secs: 120 }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        )
      }

      const msgMatch =
        /^\/api\/v1\/pairing\/sessions\/([0-9a-f]{32})\/messages$/.exec(
          url.pathname,
        )
      if (msgMatch) {
        const sid = msgMatch[1]
        const session = sessions.get(sid)
        if (!session) {
          return new Response(JSON.stringify({ error: 'session_not_found' }), {
            status: 404,
          })
        }
        if (method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}'))
          const seq = session.nextSeq++
          session.messages.push({
            seq,
            role: body.role,
            kind: body.kind,
            envelope: body.envelope,
          })
          return new Response(JSON.stringify({ ok: true, seq }), {
            status: 202,
          })
        }
        if (method === 'GET') {
          const role = url.searchParams.get('role')
          const after = Number(url.searchParams.get('after') ?? '0')
          const messages = session.messages.filter(
            m => m.role !== role && m.seq > after,
          )
          return new Response(JSON.stringify({ messages }), { status: 200 })
        }
      }

      const delMatch = /^\/api\/v1\/pairing\/sessions\/([0-9a-f]{32})$/.exec(
        url.pathname,
      )
      if (delMatch && method === 'DELETE') {
        const existed = sessions.delete(delMatch[1])
        return new Response(null, { status: existed ? 204 : 404 })
      }

      return new Response(null, { status: 404 })
    },
  )

  return { mockFetch: mockFetch as unknown as typeof fetch, sessions }
}

describe('cross-device QR + PIN pairing codec and relay transport', () => {
  const sampleSid = '0123456789abcdef0123456789abcdef'

  it('encodes and parses QR URIs, combined manual codes, and separate PIN inputs', () => {
    const uri = encodePairingQrUri({
      sessionId: sampleSid,
      pin: '482910',
      host: 'r',
      relayBaseUrl: 'https://relay.signet.mx/',
    })
    expect(parsePairingCode(uri)).toEqual({
      sessionId: sampleSid,
      pin: '482910',
      host: 'r',
      relayBaseUrl: 'https://relay.signet.mx',
    })

    const manual = formatManualPairingCode(sampleSid, '482910')
    expect(parsePairingCode(manual)).toEqual({
      sessionId: sampleSid,
      pin: '482910',
    })

    expect(parsePairingCode(sampleSid, '482 910')).toEqual({
      sessionId: sampleSid,
      pin: '482910',
    })

    const link = `https://app.rapture.im/#/pair-device?code=${encodeURIComponent(
      uri,
    )}`
    expect(parsePairingCode(link)).toEqual({
      sessionId: sampleSid,
      pin: '482910',
      host: 'r',
      relayBaseUrl: 'https://relay.signet.mx',
    })

    expect(formatDisplayPin('482910')).toBe('482 910')
    expect(parsePairingCode('not-a-valid-code')).toBeNull()
    expect(parsePairingCode('https://evil.example/phish')).toBeNull()
  })

  it('completes a full CPace + XChaCha20-Poly1305 encrypted round-trip over the relay and cleans up', async () => {
    const { mockFetch, sessions } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.signet.mx', mockFetch)
    const session = await startCrossDevicePairingSession({ client, host: 'r' })

    const bundle = {
      version: 2,
      accountAddress: '0x1111111111111111111111111111111111111111',
      displayName: 'Bob',
      backupShares: ['ms12shareA', 'ms12shareB'],
      settings: {
        chainIdentifier: 'monad-testnet',
        appearance: { colorScheme: 'dark', theme: 'lapis', locale: 'en-us' },
      },
    }

    const senderPhases: CrossDevicePairingPhase[] = []
    const receiverPhases: CrossDevicePairingPhase[] = []

    const [sendResult, recvResult] = await Promise.all([
      sendAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        bundle,
        pollIntervalMs: 5,
        onPhase: p => senderPhases.push(p),
      }),
      receiveAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        pollIntervalMs: 5,
        onPhase: p => receiverPhases.push(p),
      }),
    ])

    expect(sendResult).toEqual({ ok: true, phase: 'paired' })
    expect(recvResult).toEqual({ ok: true, bundle })
    expect(senderPhases).toContain('verifying')
    expect(senderPhases).toContain('sending')
    expect(senderPhases[senderPhases.length - 1]).toBe('paired')
    expect(receiverPhases[receiverPhases.length - 1]).toBe('paired')
    // Session was deleted immediately on completion
    expect(sessions.has(session.sessionId)).toBe(false)
  })

  it('rejects a wrong PIN without leaking ciphertext and rotates the sender PIN', async () => {
    const { mockFetch } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.signet.mx', mockFetch)
    const session = await startCrossDevicePairingSession({ client, host: 's' })
    const wrongPin = session.pin === '000000' ? '111111' : '000000'

    const senderAbort = new AbortController()
    let rotatedPin = ''
    const sendPromise = sendAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
      bundle: { backupShares: ['s1', 's2'] },
      pollIntervalMs: 5,
      signal: senderAbort.signal,
      onNewPin: next => {
        rotatedPin = next
        senderAbort.abort()
      },
    })

    const recvResult = await receiveAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: wrongPin,
      pollIntervalMs: 5,
    })

    await sendPromise
    expect(recvResult).toEqual({ ok: false, reason: 'pin-mismatch' })
    expect(rotatedPin).toMatch(/^\d{6}$/)
  })

  it('reports expired when the relay returns 404 for an unknown or expired session', async () => {
    const { mockFetch } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.signet.mx', mockFetch)
    const result = await receiveAccountOverRelay({
      client,
      sessionId: 'ffffffffffffffffffffffffffffffff',
      pin: '123456',
      pollIntervalMs: 5,
    })
    expect(result).toEqual({ ok: false, reason: 'expired' })
  })
})
