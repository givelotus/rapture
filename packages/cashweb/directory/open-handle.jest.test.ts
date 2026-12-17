import { ed25519 } from '@noble/curves/ed25519'
import { schnorr, secp256k1 } from '@noble/curves/secp256k1'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import {
  canonicalizeJcs,
  computeOpenHandleRecordDigest,
  computeOpenHandleRecordJcsBytes,
  createDohDnsClient,
  decodeDnsResponse,
  discoverOpenHandleDomain,
  DNS_TYPE_SRV,
  DNS_TYPE_TXT,
  encodeDnsQuery,
  InMemoryOpenHandlePinStore,
  isPrivateOrReservedIp,
  MAX_HANDLE_JSON_BYTES,
  MAX_HANDLE_RECORD_BYTES,
  normalizeOpenHandle,
  OPEN_HANDLE_RECORD_TAG_HASH,
  OpenHandleDnsClient,
  OpenHandleError,
  OpenHandleRecord,
  parseOpenHandleTxtRecords,
  projectOpenHandleToNip05,
  resolveOpenHandle,
  selectOrderedSrvRelays,
  signOpenHandleRecord,
  UnsignedOpenHandleRecord,
  verifyOpenHandleSignature,
} from './index'

// ---------------------------------------------------------------------------
// Helpers for building synthetic RFC 1035 / RFC 8484 DNS wire responses
// ---------------------------------------------------------------------------

function encodeDnsNameBytes(name: string): Uint8Array {
  const trimmed = name.replace(/\.+$/, '')
  if (!trimmed) return new Uint8Array([0])
  const labels = trimmed.split('.')
  const out: number[] = []
  for (const label of labels) {
    const encoded = new TextEncoder().encode(label)
    out.push(encoded.length, ...encoded)
  }
  out.push(0)
  return new Uint8Array(out)
}

function buildDohResponsePacket(opts: {
  readonly qname: string
  readonly qtype: number
  readonly rcode?: number
  readonly ad?: boolean
  readonly txtAnswers?: readonly (readonly string[])[]
  readonly srvAnswers?: readonly {
    readonly priority: number
    readonly weight: number
    readonly port: number
    readonly target: string
  }[]
}): Uint8Array {
  const qnameBytes = encodeDnsNameBytes(opts.qname)
  const ancount =
    (opts.txtAnswers?.length ?? 0) + (opts.srvAnswers?.length ?? 0)
  const parts: Uint8Array[] = []

  // 12-byte header
  const header = new Uint8Array(12)
  const hv = new DataView(header.buffer)
  hv.setUint16(0, 0)
  const flags = 0x8180 | (opts.ad ? 0x0020 : 0) | ((opts.rcode ?? 0) & 0x0f)
  hv.setUint16(2, flags)
  hv.setUint16(4, 1) // QDCOUNT
  hv.setUint16(6, ancount)
  parts.push(header)

  // Question
  const qtail = new Uint8Array(4)
  new DataView(qtail.buffer).setUint16(0, opts.qtype)
  new DataView(qtail.buffer).setUint16(2, 1)
  parts.push(qnameBytes, qtail)

  // TXT answers (using compression pointer 0xc00c to QNAME)
  for (const chunks of opts.txtAnswers ?? []) {
    const rdataBytes: number[] = []
    for (const chunk of chunks) {
      const encoded = new TextEncoder().encode(chunk)
      rdataBytes.push(encoded.length, ...encoded)
    }
    const rrHeader = new Uint8Array(12)
    const rv = new DataView(rrHeader.buffer)
    rv.setUint16(0, 0xc00c)
    rv.setUint16(2, DNS_TYPE_TXT)
    rv.setUint16(4, 1)
    rv.setUint32(6, 3600)
    rv.setUint16(10, rdataBytes.length)
    parts.push(rrHeader, new Uint8Array(rdataBytes))
  }

  // SRV answers
  for (const srv of opts.srvAnswers ?? []) {
    const targetBytes = encodeDnsNameBytes(srv.target)
    const rdata = new Uint8Array(6 + targetBytes.length)
    const sv = new DataView(rdata.buffer)
    sv.setUint16(0, srv.priority)
    sv.setUint16(2, srv.weight)
    sv.setUint16(4, srv.port)
    rdata.set(targetBytes, 6)

    const rrHeader = new Uint8Array(12)
    const rv = new DataView(rrHeader.buffer)
    rv.setUint16(0, 0xc00c)
    rv.setUint16(2, DNS_TYPE_SRV)
    rv.setUint16(4, 1)
    rv.setUint32(6, 3600)
    rv.setUint16(10, rdata.length)
    parts.push(rrHeader, rdata)
  }

  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const packet = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    packet.set(p, offset)
    offset += p.length
  }
  return packet
}

function makeJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const bytes = new TextEncoder().encode(text)
  return {
    ok: status >= 200 && status < 300,
    status,
    type: 'basic',
    headers: new Headers({
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(bytes.byteLength),
      ...extraHeaders,
    }),
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    text: async () => text,
    json: async () => JSON.parse(text),
  } as unknown as Response
}

// ---------------------------------------------------------------------------
// Normative Vector 3 fixture from docs/protocol/open-handle-discovery.md §8.3
// ---------------------------------------------------------------------------

const VECTOR3_PRIV_HEX =
  '0000000000000000000000000000000000000000000000000000000000000001'
const VECTOR3_PUB_HEX =
  '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const VECTOR3_EXPECTED_JCS =
  '{"handle":"alice@example.com","identity":{"alg":"secp256k1-schnorr-bip340","pubkey":"79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"},"messaging":{"cashweb":{"dksap_stamp_pubkey":"02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9","encryption_pubkey":"02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relay":"https://relay.example.com"},"email":{"address":"alice@example.com","gateway":true},"nostr":{"pubkey":"c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relays":["wss://relay.example.com"]}},"payments":{"bip122:000000000019d6689c085ae165831e93":{"silent_payment":"sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv"},"eip155:1":{"address":"0x000000000000000000000000000000000000dEaD"},"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp":{"address":"11111111111111111111111111111111"}},"seq":1,"updated_at":"2026-12-06T00:00:00Z","version":1}'
const VECTOR3_EXPECTED_TAG_HASH =
  'b270dbae8fbf33ce767aab0086a042c0e1e6868822a09db97ca8e2109ea8b7ba'
const VECTOR3_EXPECTED_DIGEST =
  '5f636365c2aa8021f6284896d89c210d4c983116a21fe0aaf125c6e56ca38287'
const VECTOR3_EXPECTED_SIGNATURE =
  '79d1ba3183a7d726aebdb1e99262efcae855b73382df36c11a5f361236fd711b084e9209627d6ee2c6a91cb5610c959254514d1d37be088c9febe9a2a4a1020e'

function makeVector3Unsigned(): UnsignedOpenHandleRecord {
  // Intentionally unsorted key order to verify RFC 8785 JCS sorting.
  return {
    version: 1,
    handle: 'alice@example.com',
    seq: 1,
    updated_at: '2026-12-06T00:00:00Z',
    identity: {
      pubkey: VECTOR3_PUB_HEX,
      alg: 'secp256k1-schnorr-bip340',
    },
    payments: {
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': {
        address: '11111111111111111111111111111111',
      },
      'eip155:1': {
        address: '0x000000000000000000000000000000000000dEaD',
      },
      'bip122:000000000019d6689c085ae165831e93': {
        silent_payment:
          'sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv',
      },
    },
    messaging: {
      nostr: {
        relays: ['wss://relay.example.com'],
        pubkey:
          'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      },
      email: {
        gateway: true,
        address: 'alice@example.com',
      },
      cashweb: {
        relay: 'https://relay.example.com',
        encryption_pubkey:
          '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
        dksap_stamp_pubkey:
          '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      },
    },
  }
}

describe('open-handle/1 TypeScript SDK Conformance Suite', () => {
  // -------------------------------------------------------------------------
  // §2 Handle Normalization & Grammar
  // -------------------------------------------------------------------------
  describe('Handle Normalization (§2)', () => {
    it('normalizes bare domains to _@domain and standard handles to lowercase', () => {
      expect(normalizeOpenHandle('example.com')).toEqual({
        handle: '_@example.com',
        local: '_',
        domain: 'example.com',
        isBareDomain: true,
      })
      expect(
        normalizeOpenHandle('  Alice.Smith_1-2@EXAMPLE.COM. \r\n'),
      ).toEqual({
        handle: 'alice.smith_1-2@example.com',
        local: 'alice.smith_1-2',
        domain: 'example.com',
        isBareDomain: false,
      })
      expect(normalizeOpenHandle('_@example.com')).toEqual({
        handle: '_@example.com',
        local: '_',
        domain: 'example.com',
        isBareDomain: false,
      })
      expect(normalizeOpenHandle('a@example.com').handle).toBe('a@example.com')
      // Max 64-char localpart
      const maxLocal = 'a'.repeat(64)
      expect(normalizeOpenHandle(`${maxLocal}@example.com`).local).toBe(
        maxLocal,
      )
    })

    it('converts IDNA2008 internationalized domains to Punycode ASCII', () => {
      expect(normalizeOpenHandle('münchen.de')).toEqual({
        handle: '_@xn--mnchen-3ya.de',
        local: '_',
        domain: 'xn--mnchen-3ya.de',
        isBareDomain: true,
      })
      expect(normalizeOpenHandle('Alice@café.example.com')).toEqual({
        handle: 'alice@xn--caf-dma.example.com',
        local: 'alice',
        domain: 'xn--caf-dma.example.com',
        isBareDomain: false,
      })
      expect(normalizeOpenHandle('日本語.jp').domain).toBe('xn--wgv71a119e.jp')
    })

    it('rejects path traversal (..), invalid localparts, multiple @, IP literals, and single-label domains', () => {
      const invalidInputs = [
        '',
        '   ',
        'localhost',
        'alice@localhost',
        '192.0.2.1',
        'alice@192.0.2.1',
        '[::1]',
        'alice@[::1]',
        'alice@0x7f000001',
        'alice@127.1',
        '@alice@example.com',
        'a@b@example.com',
        'a..b@example.com',
        '..@example.com',
        '.alice@example.com',
        'alice.@example.com',
        '-alice@example.com',
        'alice-@example.com',
        '_alice@example.com',
        'alice_@example.com',
        `${'a'.repeat(65)}@example.com`,
        'alice@example.com..',
        'alice@bad_label.example.com',
        'alice@-bad.example.com',
        'alice@bad-.example.com',
        'alice@example.com/path',
        `alice@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`,
      ]

      for (const bad of invalidInputs) {
        expect(() => normalizeOpenHandle(bad)).toThrow(OpenHandleError)
        try {
          normalizeOpenHandle(bad)
        } catch (err) {
          expect((err as OpenHandleError).code).toBe('INVALID_HANDLE')
        }
      }
    })
  })

  // -------------------------------------------------------------------------
  // §8 Normative Test Vectors 1-4 (byte-for-byte)
  // -------------------------------------------------------------------------
  describe('Normative Test Vectors (§8)', () => {
    it('Vector 1: resolves Level 1 DNS TXT & SRV via RFC 8484 DoH wire format', async () => {
      const txtPacket = buildDohResponsePacket({
        qname: '_handle.example.com',
        qtype: DNS_TYPE_TXT,
        ad: true,
        // Split across two RFC 1035 TXT character strings to verify concatenation
        txtAnswers: [
          [
            'v=oh1 dir=https://dir.example.com ',
            'relay=https://relay.example.com',
          ],
        ],
      })
      const srvPacket = buildDohResponsePacket({
        qname: '_handle._tcp.example.com',
        qtype: DNS_TYPE_SRV,
        ad: true,
        srvAnswers: [
          {
            priority: 20,
            weight: 0,
            port: 443,
            target: 'backup-relay.example.com.',
          },
          {
            priority: 10,
            weight: 50,
            port: 443,
            target: 'relay1.example.com.',
          },
          {
            priority: 10,
            weight: 50,
            port: 443,
            target: 'relay2.example.com.',
          },
        ],
      })

      // Verify encodeDnsQuery / decodeDnsResponse round-trip directly
      const qTxt = encodeDnsQuery('_handle.example.com', DNS_TYPE_TXT)
      expect(qTxt.length).toBeGreaterThan(12)
      const decodedTxt = decodeDnsResponse(txtPacket)
      expect(decodedTxt.dnssecValidated).toBe(true)
      expect(decodedTxt.txtRecords).toEqual([
        'v=oh1 dir=https://dir.example.com relay=https://relay.example.com',
      ])

      const mockFetch = jest.fn(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = init?.body as Uint8Array
          // Last 4 bytes of single-question query are QTYPE (2) + QCLASS (2)
          const qtype = new DataView(
            body.buffer,
            body.byteOffset + body.byteLength - 4,
            2,
          ).getUint16(0)
          const packet = qtype === DNS_TYPE_TXT ? txtPacket : srvPacket
          return {
            ok: true,
            status: 200,
            type: 'basic',
            headers: new Headers({
              'content-type': 'application/dns-message',
              'content-length': String(packet.byteLength),
            }),
            arrayBuffer: async () =>
              packet.buffer.slice(
                packet.byteOffset,
                packet.byteOffset + packet.byteLength,
              ),
          } as unknown as Response
        },
      ) as unknown as typeof fetch

      const discovery = await discoverOpenHandleDomain('example.com', {
        dohEndpoint: 'https://cloudflare-dns.com/dns-query',
        fetch: mockFetch,
        deterministicSrvOrder: true,
      })

      expect(discovery).toEqual({
        version: 1,
        domain: 'example.com',
        source: 'dns-txt',
        positiveOpenHandle: true,
        directory: 'https://dir.example.com',
        relay: 'https://relay.example.com',
        relays: [
          { endpoint: 'https://relay1.example.com', priority: 10, weight: 50 },
          { endpoint: 'https://relay2.example.com', priority: 10, weight: 50 },
          {
            endpoint: 'https://backup-relay.example.com',
            priority: 20,
            weight: 0,
          },
        ],
        dnssecValidated: true,
      })
    })

    it('Vector 2: resolves Level 1 /.well-known/handle.json', async () => {
      const mockFetch = jest.fn(async (url: RequestInfo | URL) => {
        expect(String(url)).toBe('https://example.com/.well-known/handle.json')
        return makeJsonResponse({
          version: 1,
          directory: 'https://dir.example.com',
          relay: 'https://relay.example.com',
          mail_gateway: 'mail.example.com',
          network: 'mainnet',
        })
      }) as unknown as typeof fetch

      const discovery = await discoverOpenHandleDomain('example.com', {
        mode: 'https-first',
        fetch: mockFetch,
      })

      expect(discovery).toEqual({
        version: 1,
        domain: 'example.com',
        source: 'well-known-handle',
        positiveOpenHandle: true,
        directory: 'https://dir.example.com',
        relay: 'https://relay.example.com',
        mail_gateway: 'mail.example.com',
        network: 'mainnet',
      })
    })

    it('Vector 3: reproduces canonical JCS (977 bytes), tag_hash, digest, and BIP-340 signature byte-for-byte', () => {
      const unsigned = makeVector3Unsigned()
      const jcsBytes = computeOpenHandleRecordJcsBytes(unsigned)
      const jcsText = new TextDecoder().decode(jcsBytes)

      expect(jcsBytes.byteLength).toBe(977)
      expect(jcsText).toBe(VECTOR3_EXPECTED_JCS)
      expect(bytesToHex(OPEN_HANDLE_RECORD_TAG_HASH)).toBe(
        VECTOR3_EXPECTED_TAG_HASH,
      )

      const digest = computeOpenHandleRecordDigest(unsigned)
      expect(bytesToHex(digest)).toBe(VECTOR3_EXPECTED_DIGEST)

      const signed = signOpenHandleRecord(unsigned, VECTOR3_PRIV_HEX, {
        auxRand: new Uint8Array(32),
      })
      expect(signed.signature).toBe(VECTOR3_EXPECTED_SIGNATURE)
      expect(verifyOpenHandleSignature(signed)).toBe(true)
    })

    it('Vector 4: deterministically projects Vector 3 to NIP-05 /.well-known/nostr.json', () => {
      const signed = signOpenHandleRecord(
        makeVector3Unsigned(),
        VECTOR3_PRIV_HEX,
        {
          auxRand: new Uint8Array(32),
        },
      )

      expect(projectOpenHandleToNip05(signed)).toEqual({
        names: {
          alice:
            'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
        },
        relays: {
          c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5: [
            'wss://relay.example.com',
          ],
        },
      })
    })
  })

  // -------------------------------------------------------------------------
  // §4.3 Multi-Algorithm Signatures & RFC 8785 JCS edge cases
  // -------------------------------------------------------------------------
  describe('Signature Algorithms & JCS (§4.3)', () => {
    it('supports secp256k1-ecdsa-low-s and rejects high-S malleable signatures', () => {
      const priv = hexToBytes(VECTOR3_PRIV_HEX)
      const pub33 = bytesToHex(secp256k1.getPublicKey(priv, true))
      const unsigned: UnsignedOpenHandleRecord = {
        ...makeVector3Unsigned(),
        identity: { alg: 'secp256k1-ecdsa-low-s', pubkey: pub33 },
      }
      const signed = signOpenHandleRecord(unsigned, priv)
      expect(verifyOpenHandleSignature(signed)).toBe(true)

      // Flip s -> n - s (high-S) and verify strict rejection
      const sigBytes = hexToBytes(signed.signature)
      const parsed = secp256k1.Signature.fromCompact(sigBytes)
      const highS = new secp256k1.Signature(
        parsed.r,
        secp256k1.CURVE.n - parsed.s,
      )
      const highSRecord: OpenHandleRecord = {
        ...signed,
        signature: bytesToHex(highS.toCompactRawBytes()),
      }
      expect(verifyOpenHandleSignature(highSRecord)).toBe(false)

      // Tampering with payment address invalidates signature
      const tampered: OpenHandleRecord = {
        ...signed,
        payments: {
          'eip155:1': { address: '0x0000000000000000000000000000000000000001' },
        },
      }
      expect(verifyOpenHandleSignature(tampered)).toBe(false)
    })

    it('supports ed25519 and rejects tampered or small-order pubkey records', () => {
      const edPriv = hexToBytes(
        '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      )
      const edPub = bytesToHex(ed25519.getPublicKey(edPriv))
      const unsigned: UnsignedOpenHandleRecord = {
        ...makeVector3Unsigned(),
        identity: { alg: 'ed25519', pubkey: edPub },
      }
      const signed = signOpenHandleRecord(unsigned, edPriv)
      expect(verifyOpenHandleSignature(signed)).toBe(true)

      // Tampered seq fails
      expect(verifyOpenHandleSignature({ ...signed, seq: 2 })).toBe(false)

      // Small-order identity point (all zeros / order-1 point 0100...00) rejected
      const smallOrderPub = '01' + '00'.repeat(31)
      expect(
        verifyOpenHandleSignature({
          ...signed,
          identity: { alg: 'ed25519', pubkey: smallOrderPub },
        }),
      ).toBe(false)
    })

    it('rejects unknown algorithms and JCS non-finite numbers', () => {
      const signed = signOpenHandleRecord(
        makeVector3Unsigned(),
        VECTOR3_PRIV_HEX,
      )
      expect(() =>
        verifyOpenHandleSignature({
          ...signed,
          identity: { alg: 'rsa-pkcs1' as never, pubkey: VECTOR3_PUB_HEX },
        }),
      ).toThrow(OpenHandleError)
      expect(canonicalizeJcs({ b: -0, a: [1, true, null, 'hi'] })).toBe(
        '{"a":[1,true,null,"hi"],"b":0}',
      )
      expect(() => canonicalizeJcs({ bad: Number.NaN })).toThrow(
        OpenHandleError,
      )
    })
  })

  // -------------------------------------------------------------------------
  // §3 & §5 Discovery Fail-Closed, DoH Ambiguity, Static Fallback & Legacy Transition
  // -------------------------------------------------------------------------
  describe('Discovery Fail-Closed, DoH Ambiguity & Transition Fallback (§3, §5)', () => {
    it('fails closed with DISCOVERY_AMBIGUOUS on multiple v=oh1 TXT records and ignores non-oh1 TXT records', () => {
      // Single v=oh1 alongside SPF/DMARC + unknown tag -> succeeds
      expect(
        parseOpenHandleTxtRecords([
          'v=spf1 include:_spf.example.com ~all',
          'v=oh1 dir=https://dir.example.com relay=https://relay.example.com net=mainnet future=ok',
        ]),
      ).toEqual({
        version: 'oh1',
        dir: 'https://dir.example.com',
        relay: 'https://relay.example.com',
        net: 'mainnet',
        extra: { future: 'ok' },
      })

      // Multiple v=oh1 records -> DISCOVERY_AMBIGUOUS
      expect(() =>
        parseOpenHandleTxtRecords([
          'v=oh1 dir=https://dir1.example.com',
          'v=oh1 dir=https://dir2.example.com',
        ]),
      ).toThrow(expect.objectContaining({ code: 'DISCOVERY_AMBIGUOUS' }))
    })

    it('handles SRV opt-out (target ".") and rejects non-443 ports', () => {
      expect(
        selectOrderedSrvRelays([
          { target: '.', port: 0, priority: 0, weight: 0 },
        ]),
      ).toEqual({
        optedOut: true,
        relays: [],
      })

      expect(() =>
        selectOrderedSrvRelays([
          { target: 'relay.example.com.', port: 8443, priority: 10, weight: 0 },
        ]),
      ).toThrow(expect.objectContaining({ code: 'DISCOVERY_FAILED' }))
    })

    it('fails closed on positive open-handle/1 advertisement and NEVER downgrades to cashweb.json', async () => {
      const requestedUrls: string[] = []
      const mockFetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url === 'https://example.com/.well-known/handle.json') {
          return makeJsonResponse({
            version: 1,
            directory: 'https://dir.example.com',
          })
        }
        if (url === 'https://dir.example.com/api/v1/handles/alice') {
          return makeJsonResponse({ error: 'not found' }, 404)
        }
        return makeJsonResponse({
          version: 1,
          relay: 'https://legacy.example.com',
        })
      }) as unknown as typeof fetch

      await expect(
        resolveOpenHandle('alice@example.com', { fetch: mockFetch }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })

      expect(requestedUrls).toEqual([
        'https://example.com/.well-known/handle.json',
        'https://dir.example.com/api/v1/handles/alice',
      ])
      expect(requestedUrls.some(u => u.includes('cashweb.json'))).toBe(false)
    })

    it('fails closed on malformed /.well-known/handle.json without downgrading to cashweb.json', async () => {
      const requestedUrls: string[] = []
      const mockFetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url === 'https://example.com/.well-known/handle.json') {
          return makeJsonResponse('{invalid-json', 200)
        }
        return makeJsonResponse({
          version: 1,
          relay: 'https://legacy.example.com',
        })
      }) as unknown as typeof fetch

      await expect(
        discoverOpenHandleDomain('example.com', {
          mode: 'https-first',
          fetch: mockFetch,
        }),
      ).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })

      expect(requestedUrls).toEqual([
        'https://example.com/.well-known/handle.json',
      ])
    })

    it('supports zero-server static /.well-known/handles/<local>.json when directory is omitted', async () => {
      const bareUnsigned: UnsignedOpenHandleRecord = {
        ...makeVector3Unsigned(),
        handle: '_@example.com',
      }
      const bareSigned = signOpenHandleRecord(bareUnsigned, VECTOR3_PRIV_HEX, {
        auxRand: new Uint8Array(32),
      })

      const requestedUrls: string[] = []
      const mockFetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url === 'https://example.com/.well-known/handle.json') {
          return makeJsonResponse({
            version: 1,
            relay: 'https://relay.example.com',
          })
        }
        if (url === 'https://example.com/.well-known/handles/_.json') {
          return makeJsonResponse(bareSigned)
        }
        return makeJsonResponse({}, 404)
      }) as unknown as typeof fetch

      const resolved = await resolveOpenHandle('example.com', {
        fetch: mockFetch,
      })
      expect(resolved.handle.handle).toBe('_@example.com')
      expect(resolved.record.handle).toBe('_@example.com')
      expect(requestedUrls).toEqual([
        'https://example.com/.well-known/handle.json',
        'https://example.com/.well-known/handles/_.json',
      ])
    })

    it('falls back to /.well-known/cashweb.json ONLY when no positive open-handle/1 exists (404 + NXDOMAIN) and never queries _frank._tcp', async () => {
      const dnsQueries: string[] = []
      const dnsClient: OpenHandleDnsClient = {
        async resolveTxt(name) {
          dnsQueries.push(`TXT:${name}`)
          return { status: 'nxdomain', records: [] }
        },
        async resolveSrv(name) {
          dnsQueries.push(`SRV:${name}`)
          return { status: 'nxdomain', records: [] }
        },
      }

      const requestedUrls: string[] = []
      const mockFetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url === 'https://legacy.example/.well-known/handle.json') {
          return makeJsonResponse({}, 404)
        }
        if (url === 'https://legacy.example/.well-known/cashweb.json') {
          return makeJsonResponse({
            version: 1,
            relay: 'https://relay.legacy.example',
            mail_gateway: 'mail.legacy.example',
          })
        }
        return makeJsonResponse({}, 404)
      }) as unknown as typeof fetch

      const discovery = await discoverOpenHandleDomain('legacy.example', {
        dns: dnsClient,
        fetch: mockFetch,
      })

      expect(discovery).toEqual({
        version: 1,
        domain: 'legacy.example',
        source: 'legacy-cashweb',
        positiveOpenHandle: false,
        relay: 'https://relay.legacy.example',
        mail_gateway: 'mail.legacy.example',
      })
      expect(dnsQueries.some(q => q.includes('_frank._tcp'))).toBe(false)
      expect(requestedUrls.some(u => u.includes('frank-relay'))).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // §5.4 Transport Security Guards (size, timeout, redirect, private IP)
  // -------------------------------------------------------------------------
  describe('Transport Bounds: Size, Timeout, Redirect & Private-IP Guards (§5.4)', () => {
    it('blocks HTTP redirects with REDIRECT_BLOCKED and passes redirect: "error"', async () => {
      const mockFetch = jest.fn(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          expect(init?.redirect).toBe('error')
          return makeJsonResponse({}, 302, {
            location: 'https://evil.example/handle.json',
          })
        },
      ) as unknown as typeof fetch

      await expect(
        discoverOpenHandleDomain('example.com', {
          mode: 'https-first',
          fetch: mockFetch,
        }),
      ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED' })
    })

    it('aborts streaming responses exceeding 4096 B (handle.json) and 16384 B (Level 2)', async () => {
      // Streaming overflow on handle.json (> 4096 bytes)
      let cancelled = false
      const oversizedStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(2048).fill(0x20))
        },
        cancel() {
          cancelled = true
        },
      })
      const mockHandleJsonOverflow = jest.fn(async () => ({
        ok: true,
        status: 200,
        type: 'basic',
        headers: new Headers({ 'content-type': 'application/json' }),
        body: oversizedStream,
      })) as unknown as typeof fetch

      await expect(
        discoverOpenHandleDomain('example.com', {
          mode: 'https-first',
          fetch: mockHandleJsonOverflow,
        }),
      ).rejects.toMatchObject({ code: 'SIZE_LIMIT_EXCEEDED' })
      expect(cancelled).toBe(true)

      // Content-Length overflow on Level 2 (> 16384 bytes)
      const mockL2Overflow = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === 'https://example.com/.well-known/handle.json') {
          return makeJsonResponse({
            version: 1,
            directory: 'https://dir.example.com',
          })
        }
        return makeJsonResponse('x'.repeat(MAX_HANDLE_RECORD_BYTES + 1), 200)
      }) as unknown as typeof fetch

      await expect(
        resolveOpenHandle('alice@example.com', { fetch: mockL2Overflow }),
      ).rejects.toMatchObject({ code: 'SIZE_LIMIT_EXCEEDED' })
      expect(MAX_HANDLE_JSON_BYTES).toBe(4096)
      expect(MAX_HANDLE_RECORD_BYTES).toBe(16384)
    })

    it('enforces request timeout and throws TIMEOUT', async () => {
      const hangingFetch = jest.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('The operation was aborted'))
            })
          }),
      ) as unknown as typeof fetch

      await expect(
        discoverOpenHandleDomain('example.com', {
          mode: 'https-first',
          fetch: hangingFetch,
          timeoutMs: 25,
        }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' })
    })

    it('blocks private and reserved IP ranges (RFC 1918, loopback, link-local, ULA, IPv4-mapped)', async () => {
      for (const ip of [
        '127.0.0.1',
        '10.0.0.1',
        '172.16.5.4',
        '192.168.1.1',
        '169.254.169.254',
        '0.0.0.0',
        '::1',
        'fc00::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        '::ffff:192.168.0.1',
      ]) {
        expect(isPrivateOrReservedIp(ip)).toBe(true)
      }
      expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false)
      expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(
        false,
      )

      const mockFetch = jest.fn() as unknown as typeof fetch
      await expect(
        discoverOpenHandleDomain('rebind.example.com', {
          mode: 'https-first',
          fetch: mockFetch,
          resolveHostIps: async () => ['169.254.169.254'],
        }),
      ).rejects.toMatchObject({ code: 'PRIVATE_IP_BLOCKED' })
      expect(mockFetch).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // §5.5 & §7.4 TOFU Pinning, Anti-Rollback, Key Rotation & Signed Tombstones
  // -------------------------------------------------------------------------
  describe('TOFU Pinning, Monotonic seq, Rotation & Tombstones (§5.5, §7.4)', () => {
    const key1Priv = hexToBytes(VECTOR3_PRIV_HEX)
    const key1Pub = VECTOR3_PUB_HEX
    const key2Priv = hexToBytes(
      '0000000000000000000000000000000000000000000000000000000000000002',
    )
    const key2Pub = bytesToHex(schnorr.getPublicKey(key2Priv))

    function makeMockFetchForRecord(record: OpenHandleRecord): typeof fetch {
      return jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === 'https://example.com/.well-known/handle.json') {
          return makeJsonResponse({
            version: 1,
            directory: 'https://dir.example.com',
          })
        }
        if (url === 'https://dir.example.com/api/v1/handles/alice') {
          return makeJsonResponse(record)
        }
        return makeJsonResponse({}, 404)
      }) as unknown as typeof fetch
    }

    it('pins on first observation, advances on seq >= max_seq, blocks rollback and unexplained key changes', async () => {
      const pinStore = new InMemoryOpenHandlePinStore()
      const fixedNow = () => new Date('2026-12-06T01:00:00Z')

      // 1. Initial TOFU observation at seq=2
      const rec2 = signOpenHandleRecord(
        { ...makeVector3Unsigned(), seq: 2 },
        key1Priv,
        {
          auxRand: new Uint8Array(32),
        },
      )
      const res1 = await resolveOpenHandle('alice@example.com', {
        fetch: makeMockFetchForRecord(rec2),
        pinStore,
        now: fixedNow,
      })
      expect(res1.pin).toEqual({
        alg: 'secp256k1-schnorr-bip340',
        pubkey: key1Pub,
        max_seq: 2,
        last_verified_at: '2026-12-06T01:00:00.000Z',
      })

      // 2. Rollback attempt (seq=1 < pinned max_seq=2) -> ERR_SEQ_ROLLBACK
      const rec1 = signOpenHandleRecord(
        { ...makeVector3Unsigned(), seq: 1 },
        key1Priv,
        {
          auxRand: new Uint8Array(32),
        },
      )
      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(rec1),
          pinStore,
          now: fixedNow,
        }),
      ).rejects.toMatchObject({ code: 'ERR_SEQ_ROLLBACK' })

      // 3. Unexplained pubkey change (key2 without prior next_identity) -> KEY_CHANGED
      const attackerRec = signOpenHandleRecord(
        {
          ...makeVector3Unsigned(),
          seq: 3,
          identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key2Pub },
        },
        key2Priv,
        { auxRand: new Uint8Array(32) },
      )
      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(attackerRec),
          pinStore,
          now: fixedNow,
        }),
      ).rejects.toMatchObject({ code: 'KEY_CHANGED' })

      // 4. Algorithm mismatch on same handle -> KEY_CHANGED
      const edPriv = hexToBytes(
        '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      )
      const edRec = signOpenHandleRecord(
        {
          ...makeVector3Unsigned(),
          seq: 3,
          identity: {
            alg: 'ed25519',
            pubkey: bytesToHex(ed25519.getPublicKey(edPriv)),
          },
        },
        edPriv,
      )
      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(edRec),
          pinStore,
          now: fixedNow,
        }),
      ).rejects.toMatchObject({ code: 'KEY_CHANGED' })

      // 5. Monotonic advancement (seq=3 with same key1) -> succeeds
      const rec3 = signOpenHandleRecord(
        { ...makeVector3Unsigned(), seq: 3 },
        key1Priv,
        {
          auxRand: new Uint8Array(32),
        },
      )
      const res3 = await resolveOpenHandle('alice@example.com', {
        fetch: makeMockFetchForRecord(rec3),
        pinStore,
        now: fixedNow,
      })
      expect(res3.pin?.max_seq).toBe(3)
    })

    it('supports planned key rotation via next_identity signed by the pinned old key', async () => {
      const pinStore = new InMemoryOpenHandlePinStore()

      // Pin key1 at seq=1
      const rec1 = signOpenHandleRecord(makeVector3Unsigned(), key1Priv, {
        auxRand: new Uint8Array(32),
      })
      await resolveOpenHandle('alice@example.com', {
        fetch: makeMockFetchForRecord(rec1),
        pinStore,
      })

      // Rotate key1 -> key2 at seq=2 (signed by pinned key1)
      const rotateRec = signOpenHandleRecord(
        {
          ...makeVector3Unsigned(),
          seq: 2,
          next_identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key2Pub },
        },
        key1Priv,
        { auxRand: new Uint8Array(32) },
      )
      const rotRes = await resolveOpenHandle('alice@example.com', {
        fetch: makeMockFetchForRecord(rotateRec),
        pinStore,
      })
      expect(rotRes.pin?.pubkey).toBe(key2Pub)
      expect(rotRes.pin?.max_seq).toBe(2)

      // Subsequent record at seq=3 signed by key2 seamlessly verifies
      const rec3 = signOpenHandleRecord(
        {
          ...makeVector3Unsigned(),
          seq: 3,
          identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key2Pub },
        },
        key2Priv,
        { auxRand: new Uint8Array(32) },
      )
      const res3 = await resolveOpenHandle('alice@example.com', {
        fetch: makeMockFetchForRecord(rec3),
        pinStore,
      })
      expect(res3.pin?.pubkey).toBe(key2Pub)
      expect(res3.pin?.max_seq).toBe(3)
    })

    it('handles signed status: "revoked" tombstones and blocks replay of older active records', async () => {
      const pinStore = new InMemoryOpenHandlePinStore()

      const activeRec = signOpenHandleRecord(
        { ...makeVector3Unsigned(), seq: 5 },
        key1Priv,
        {
          auxRand: new Uint8Array(32),
        },
      )
      await resolveOpenHandle('alice@example.com', {
        fetch: makeMockFetchForRecord(activeRec),
        pinStore,
      })

      // Signed tombstone at seq=6
      const tombstone = signOpenHandleRecord(
        {
          version: 1,
          handle: 'alice@example.com',
          seq: 6,
          updated_at: '2026-12-07T00:00:00Z',
          identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key1Pub },
          payments: {},
          messaging: {},
          status: 'revoked',
        },
        key1Priv,
        { auxRand: new Uint8Array(32) },
      )

      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(tombstone),
          pinStore,
        }),
      ).rejects.toMatchObject({ code: 'HANDLE_REVOKED' })

      // Retained tombstone seq=6 blocks replay of older active seq=5
      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(activeRec),
          pinStore,
        }),
      ).rejects.toMatchObject({ code: 'ERR_SEQ_ROLLBACK' })

      // Even a higher-seq active record cannot silently un-revoke
      const reviveAttempt = signOpenHandleRecord(
        { ...makeVector3Unsigned(), seq: 7 },
        key1Priv,
        {
          auxRand: new Uint8Array(32),
        },
      )
      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(reviveAttempt),
          pinStore,
        }),
      ).rejects.toMatchObject({ code: 'HANDLE_REVOKED' })
    })

    it('rejects records whose doc.handle does not match the queried normalized handle', async () => {
      const wrongHandleRec = signOpenHandleRecord(
        { ...makeVector3Unsigned(), handle: 'bob@example.com' },
        key1Priv,
        { auxRand: new Uint8Array(32) },
      )
      await expect(
        resolveOpenHandle('alice@example.com', {
          fetch: makeMockFetchForRecord(wrongHandleRec),
        }),
      ).rejects.toMatchObject({ code: 'HANDLE_MISMATCH' })
    })

    it('exposes createDohDnsClient returning nxdomain and nodata cleanly', async () => {
      const nxPacket = buildDohResponsePacket({
        qname: '_handle.none.example',
        qtype: DNS_TYPE_TXT,
        rcode: 3,
      })
      const mockFetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        type: 'basic',
        headers: new Headers({
          'content-type': 'application/dns-message',
          'content-length': String(nxPacket.byteLength),
        }),
        arrayBuffer: async () =>
          nxPacket.buffer.slice(
            nxPacket.byteOffset,
            nxPacket.byteOffset + nxPacket.byteLength,
          ),
      })) as unknown as typeof fetch

      const client = createDohDnsClient('https://dns.google/dns-query', {
        fetch: mockFetch,
      })
      const res = await client.resolveTxt('_handle.none.example')
      expect(res.status).toBe('nxdomain')
      expect(res.records).toEqual([])
    })
  })
})
