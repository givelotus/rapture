/** @jest-environment node */
import {
  DNS_TYPE_SRV,
  DNS_TYPE_TXT,
  OpenHandleError,
} from '@frank/cashweb/directory'
import {
  createAppOpenHandleResolver,
  createFrankDomainDiscovery,
  isBareDomainHandle,
  splitDomainHandle,
} from './frank-domain-discovery'

const encodeName = (value: string): number[] => [
  ...value
    .split('.')
    .filter(Boolean)
    .flatMap(label => [label.length, ...Buffer.from(label)]),
  0,
]
const u16 = (value: number): number[] => [(value >> 8) & 0xff, value & 0xff]

function buildTxtDnsResponse(
  qname: string,
  txtValues: string[],
  rcode = 0,
): Uint8Array {
  const question = [...encodeName(qname), ...u16(DNS_TYPE_TXT), ...u16(1)]
  const answers = txtValues.flatMap(txt => {
    const payload = Buffer.from(txt, 'utf8')
    const rdata = [payload.length, ...payload]
    return [
      0xc0,
      12,
      ...u16(DNS_TYPE_TXT),
      ...u16(1),
      0,
      0,
      0,
      60,
      ...u16(rdata.length),
      ...rdata,
    ]
  })
  return Uint8Array.from([
    0,
    0,
    0x81,
    0x80 | rcode,
    ...u16(1),
    ...u16(txtValues.length),
    0,
    0,
    0,
    0,
    ...question,
    ...answers,
  ])
}

function buildSrvDnsResponse(
  qname: string,
  records: Array<{
    priority: number
    weight: number
    port: number
    target: string
  }>,
  rcode = 0,
): Uint8Array {
  const question = [...encodeName(qname), ...u16(DNS_TYPE_SRV), ...u16(1)]
  const answers = records.flatMap(rec => {
    const rdata = [
      ...u16(rec.priority),
      ...u16(rec.weight),
      ...u16(rec.port),
      ...(rec.target === '.' ? [0] : encodeName(rec.target)),
    ]
    return [
      0xc0,
      12,
      ...u16(DNS_TYPE_SRV),
      ...u16(1),
      0,
      0,
      0,
      60,
      ...u16(rdata.length),
      ...rdata,
    ]
  })
  return Uint8Array.from([
    0,
    0,
    0x81,
    0x80 | rcode,
    ...u16(1),
    ...u16(records.length),
    0,
    0,
    0,
    0,
    ...question,
    ...answers,
  ])
}

function dnsResponse(bytes: Uint8Array): Response {
  return new Response(Uint8Array.from(bytes), {
    headers: { 'content-type': 'application/dns-message' },
  })
}

function decodedQueryAscii(body: BodyInit | null | undefined): string {
  if (!body) return ''
  return Buffer.from(body as Uint8Array).toString('latin1')
}

describe('browser open-handle/1 domain discovery', () => {
  it('resolves TXT _handle.<domain> via DoH when /.well-known/handle.json returns 404, and caches within TTL', async () => {
    let now = 0
    const request = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/.well-known/handle.json')) {
        return new Response('', { status: 404 })
      }
      const q = decodedQueryAscii(init?.body)
      if (q.includes('_handle\x07example')) {
        return dnsResponse(
          buildTxtDnsResponse('_handle.example.com', [
            'v=oh1 dir=https://dir.example.com relay=https://relay.example.com',
          ]),
        )
      }
      return dnsResponse(buildSrvDnsResponse('_handle._tcp.example.com', [], 3))
    })

    const discover = createFrankDomainDiscovery({
      fetch: request,
      now: () => now,
      cacheTtlMs: 2000,
    })

    expect(await discover('EXAMPLE.com.')).toEqual([
      { endpoint: 'https://relay.example.com', priority: 10, weight: 0 },
    ])
    // Ensure Cloudflare DoH was queried for _handle and never _frank._tcp
    const queriedPayloads = request.mock.calls.map(([, init]) =>
      decodedQueryAscii(init?.body),
    )
    expect(queriedPayloads.some(p => p.includes('_handle'))).toBe(true)
    expect(queriedPayloads.some(p => p.includes('_frank'))).toBe(false)

    const initialCalls = request.mock.calls.length
    now = 1999
    await discover('example.com')
    expect(request).toHaveBeenCalledTimes(initialCalls)
    now = 2000
    await discover('example.com')
    expect(request.mock.calls.length).toBeGreaterThan(initialCalls)
  })

  it('fails over from Cloudflare DoH to Google DoH on transport failure', async () => {
    let dohCalls = 0
    const request = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/.well-known/handle.json')) {
        return new Response('', { status: 404 })
      }
      dohCalls += 1
      if (url.startsWith('https://cloudflare-dns.com')) {
        throw new Error('Cloudflare CORS/network error')
      }
      const q = decodedQueryAscii(init?.body)
      if (q.includes('_handle\x07example')) {
        return dnsResponse(
          buildTxtDnsResponse('_handle.example.com', [
            'v=oh1 relay=https://relay.example.com',
          ]),
        )
      }
      return dnsResponse(buildSrvDnsResponse('_handle._tcp.example.com', [], 3))
    })

    const discover = createFrankDomainDiscovery({ fetch: request })
    expect(await discover('example.com')).toEqual([
      { endpoint: 'https://relay.example.com', priority: 10, weight: 0 },
    ])
    expect(dohCalls).toBeGreaterThanOrEqual(2)
    expect(
      request.mock.calls.some(([u]) =>
        String(u).startsWith('https://dns.google'),
      ),
    ).toBe(true)
  })

  it('falls back to legacy _cashweb._tcp SRV ONLY when no positive open-handle/1 advertisement exists, and NEVER queries _frank._tcp', async () => {
    const seenQueries: string[] = []
    const request = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/.well-known/')) {
        return new Response('', { status: 404 })
      }
      const q = decodedQueryAscii(init?.body)
      seenQueries.push(q)
      if (q.includes('_cashweb')) {
        return dnsResponse(
          buildSrvDnsResponse('_cashweb._tcp.example.com', [
            { priority: 10, weight: 0, port: 443, target: 'relay.example.com' },
          ]),
        )
      }
      return dnsResponse(buildTxtDnsResponse('_handle.example.com', [], 3))
    })

    const discover = createFrankDomainDiscovery({ fetch: request })
    expect(await discover('example.com')).toEqual([
      { endpoint: 'https://relay.example.com', priority: 10, weight: 0 },
    ])
    expect(seenQueries.some(q => q.includes('_cashweb'))).toBe(true)
    expect(seenQueries.some(q => q.includes('_frank'))).toBe(false)
    expect(
      request.mock.calls.some(([u]) => String(u).includes('frank-relay')),
    ).toBe(false)
  })

  it('fails closed on ambiguous multiple v=oh1 TXT records without falling back', async () => {
    const request = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/.well-known/handle.json')) {
        return new Response('', { status: 404 })
      }
      const q = decodedQueryAscii(init?.body)
      if (q.includes('_handle\x07example')) {
        return dnsResponse(
          buildTxtDnsResponse('_handle.example.com', [
            'v=oh1 relay=https://relay1.example.com',
            'v=oh1 relay=https://relay2.example.com',
          ]),
        )
      }
      return dnsResponse(buildSrvDnsResponse('_handle._tcp.example.com', [], 3))
    })

    const discover = createFrankDomainDiscovery({ fetch: request })
    await expect(discover('example.com')).rejects.toMatchObject<
      Partial<OpenHandleError>
    >({
      code: 'DISCOVERY_AMBIGUOUS',
    })
  })

  it('normalizes local@domain and bare domains and validates DoH endpoint configuration', () => {
    expect(splitDomainHandle('Alice@NATIVE.example.')).toEqual({
      username: 'alice',
      domain: 'native.example',
    })
    expect(splitDomainHandle('Example.COM.')).toEqual({
      username: '_',
      domain: 'example.com',
    })
    expect(isBareDomainHandle('example.com')).toBe(true)
    expect(isBareDomainHandle('alice@example.com')).toBe(false)
    expect(isBareDomainHandle('notadomain')).toBe(false)
    expect(isBareDomainHandle('https://example.com')).toBe(false)
    expect(isBareDomainHandle('127.0.0.1')).toBe(false)
    expect(() => splitDomainHandle('alice@evil.test/path')).toThrow()
    expect(() =>
      createFrankDomainDiscovery({ endpoints: ['http://dns.example'] }),
    ).toThrow()
    expect(() =>
      createFrankDomainDiscovery({
        endpoints: ['https://user:secret@dns.example'],
      }),
    ).toThrow()
    expect(() =>
      createAppOpenHandleResolver({ endpoints: ['http://dns.example'] }),
    ).toThrow()
  })
})
