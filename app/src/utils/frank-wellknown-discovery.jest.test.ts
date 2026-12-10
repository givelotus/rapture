/** @jest-environment node */
import {
  discoverWellKnown,
  WellKnownDiscoveryError,
} from './frank-wellknown-discovery'
import { createFrankDomainDiscovery } from './frank-domain-discovery'

const handleDocument = {
  version: 1,
  directory: 'https://dir.example.com',
  relay: 'https://relay.example.com',
}

const cashwebDocument = {
  version: 1,
  relay: 'https://legacy-relay.example.com',
}

const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
  })

function absentDnsResponse(body: Uint8Array | undefined): Response {
  const bytes = Uint8Array.from(body ?? new Uint8Array(12))
  if (bytes.length >= 4) {
    bytes[2] = 0x81
    bytes[3] = 0x83 // NXDOMAIN
  }
  return new Response(bytes, {
    headers: { 'content-type': 'application/dns-message' },
  })
}

describe('open-handle/1 well-known discovery', () => {
  it('fetches /.well-known/handle.json over HTTPS with no credentials or redirects', async () => {
    const request = jest.fn(async () => json(handleDocument))
    const result = await discoverWellKnown('example.com', request)
    expect(result).toMatchObject({
      relays: [
        { endpoint: 'https://relay.example.com', priority: 10, weight: 0 },
      ],
      discovery: {
        version: 1,
        domain: 'example.com',
        source: 'well-known-handle',
        positiveOpenHandle: true,
        directory: 'https://dir.example.com',
        relay: 'https://relay.example.com',
      },
    })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(
      'https://example.com/.well-known/handle.json',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
    )
  })

  it('falls back to /.well-known/cashweb.json ONLY on 404 and NEVER queries /.well-known/frank-relay', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(json(cashwebDocument))

    const result = await discoverWellKnown('example.com', request)
    expect(result?.relays).toEqual([
      {
        endpoint: 'https://legacy-relay.example.com',
        priority: 10,
        weight: 0,
      },
    ])
    expect(result?.discovery.positiveOpenHandle).toBe(false)
    expect(result?.discovery.source).toBe('legacy-cashweb')
    expect(request.mock.calls.map(c => c[0])).toEqual([
      'https://example.com/.well-known/handle.json',
      'https://example.com/.well-known/cashweb.json',
    ])
  })

  it('returns null when both /.well-known/handle.json and /.well-known/cashweb.json are 404 (never queries frank-relay)', async () => {
    const request = jest.fn(async () => new Response('', { status: 404 }))
    expect(await discoverWellKnown('example.com', request)).toBeNull()
    const urls = request.mock.calls.map(c => String(c[0]))
    expect(urls).toEqual([
      'https://example.com/.well-known/handle.json',
      'https://example.com/.well-known/cashweb.json',
    ])
    expect(urls.some(u => u.includes('frank-relay'))).toBe(false)
  })

  it.each([
    { version: 2, relay: handleDocument.relay },
    { version: 1, relay: [] },
    ...[
      'http://relay.example.com',
      'https://relay.example.com/path',
      'https://user:pw@relay.example.com',
      'https://127.0.0.1',
      'javascript:alert(1)',
    ].map(relay => ({ version: 1, relay })),
  ])(
    'rejects malformed or unsafe positive handle.json advertisements without falling back to cashweb.json: %j',
    async value => {
      const request = jest.fn(async () => json(value))
      try {
        await discoverWellKnown('example.com', request)
        throw new Error('Expected rejection')
      } catch (error) {
        expect(error).toBeInstanceOf(WellKnownDiscoveryError)
        expect((error as WellKnownDiscoveryError).advertised).toBe(true)
      }
      // Must fail closed on positive handle.json; never fall back to cashweb.json
      expect(request).toHaveBeenCalledTimes(1)
    },
  )

  it('enforces 4 KiB body bounds and distinguishes malformed positive documents from CORS/transport errors', async () => {
    await expect(
      discoverWellKnown(
        'example.com',
        jest.fn(
          async () =>
            new Response(' '.repeat(4097), {
              headers: { 'content-type': 'application/json' },
            }),
        ),
      ),
    ).rejects.toMatchObject({ advertised: true })

    await expect(
      discoverWellKnown(
        'example.com',
        jest.fn(async () => {
          throw new Error('CORS')
        }),
      ),
    ).rejects.toMatchObject({ advertised: false })
  })

  it('prefers valid /.well-known/handle.json over DoH and caches successful discovery', async () => {
    const request = jest.fn(async (url: string) => {
      if (url.endsWith('/.well-known/handle.json')) return json(handleDocument)
      throw new Error('DoH should not be called when handle.json succeeds')
    })
    const discover = createFrankDomainDiscovery({ fetch: request })
    expect(await discover('example.com')).toEqual([
      { endpoint: 'https://relay.example.com', priority: 10, weight: 0 },
    ])
    await discover('example.com')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('retains the explicit email option for ordinary email domains with CORS-blocked apex and absent DNS', async () => {
    const request = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/.well-known/')) throw new Error('CORS unavailable')
      return absentDnsResponse(init?.body as Uint8Array | undefined)
    })
    expect(
      await createFrankDomainDiscovery({ fetch: request })('example.com'),
    ).toEqual([])
  })

  it('never offers email after positive malformed /.well-known/handle.json', async () => {
    const request = jest.fn(async (url: string, init?: RequestInit) =>
      url.endsWith('/.well-known/handle.json')
        ? json({
            version: 1,
            relays: [
              { endpoint: 'http://insecure.example', priority: 0, weight: 0 },
            ],
          })
        : absentDnsResponse(init?.body as Uint8Array | undefined),
    )
    await expect(
      createFrankDomainDiscovery({ fetch: request })('example.com'),
    ).rejects.toThrow()
  })

  it('never offers email when DNS fails and well-known is absent', async () => {
    const request = jest.fn(async (url: string) => {
      if (url.includes('/.well-known/'))
        return new Response('', { status: 404 })
      throw new Error('DNS timeout')
    })
    await expect(
      createFrankDomainDiscovery({ fetch: request })('example.com'),
    ).rejects.toThrow()
  })
})
