import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'

import __pb_signed_payload_payload_pb from '@frank/cashweb/signed_payload/payload_pb'
import __pb_registry_metadata_pb from '@frank/cashweb/registry/metadata_pb'
import {
  buildSignedDirectoryStatement,
  MonadIdentity,
} from '@frank/wallet/evm-identity'
import { identityLotusAddress } from '@frank/wallet/lotus/network'

import {
  cliAccountAddresses,
  lotusNetworkForTag,
  resolveLotusRecipient,
  sendOrResume,
} from '../src/account'

const { SignedPayload } = __pb_signed_payload_payload_pb
const { AddressMetadata } = __pb_registry_metadata_pb

const TO = '0x' + '12'.repeat(20)
const ITEMS = [{ type: 'text' as const, text: 'hello' }]
const DIGEST = 'ab'.repeat(32)

describe('sendOrResume: a message is never sent twice for one request', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cli-account-'))
    file = join(dir, 'unconfirmed-sends.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const request = (over: Partial<Parameters<typeof sendOrResume>[0]>) =>
    sendOrResume({
      file,
      to: TO,
      items: ITEMS,
      stampValueWei: 5n,
      send: async () => {
        throw new Error('send not expected')
      },
      status: async () => {
        throw new Error('status not expected')
      },
      waitMs: 0,
      pollMs: 0,
      ...over,
    })

  /** A run whose message reached the relay and whose answer was lost, and never confirmed. */
  const interruptedRun = () =>
    request({
      send: async (_id, created) => {
        created(DIGEST)
        throw new Error('connection reset')
      },
      status: async () => 'live',
    })

  it('a delivered send leaves no record', async () => {
    const digest = await request({
      send: async (_id, created) => {
        created(DIGEST)
        return DIGEST
      },
    })
    expect(digest).toBe(DIGEST)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({})
  })

  it('a failed send keeps only its message ID, and the next run sends under that same ID', async () => {
    const ids: string[] = []
    await expect(
      request({
        send: async id => {
          ids.push(id)
          throw new Error('insufficient funds')
        },
      }),
    ).rejects.toThrow('insufficient funds')
    await expect(
      request({
        send: async id => {
          ids.push(id)
          return DIGEST
        },
      }),
    ).resolves.toBe(DIGEST)
    expect(ids[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    expect(ids).toEqual([ids[0], ids[0]])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({})
  })

  // A free message names no payment attempt: when the relay's answer is lost the run learns no
  // digest. Running it again sends under the same ID, which the wallet answers with the sealed
  // bytes it kept: one message at the relay, not two.
  it('a free send whose answer was lost is repeated under the same ID, never as a second message', async () => {
    const ids: string[] = []
    await expect(
      request({
        stampValueWei: 0n,
        send: async id => {
          ids.push(id)
          throw new Error('relay answer lost')
        },
      }),
    ).rejects.toThrow('relay answer lost')
    await expect(
      request({
        stampValueWei: 0n,
        send: async id => {
          ids.push(id)
          return DIGEST
        },
      }),
    ).resolves.toBe(DIGEST)
    expect(new Set(ids).size).toBe(1)
  })

  it('a repeat the wallet answers with the paid message it holds follows that message', async () => {
    const ids: string[] = []
    await expect(
      request({
        send: async id => {
          ids.push(id)
          throw new Error('relay answer lost')
        },
      }),
    ).rejects.toThrow()
    const asked: string[] = []
    await expect(
      request({
        send: async id => {
          ids.push(id)
          throw Object.assign(new Error('already attempted'), {
            payloadDigest: DIGEST,
          })
        },
        status: async d => {
          asked.push(d)
          return 'delivered'
        },
      }),
    ).resolves.toBe(DIGEST)
    expect(new Set(ids).size).toBe(1)
    expect(asked).toEqual([DIGEST])
  })

  it('a record written by the earlier CLI is refused with its reset', async () => {
    require('fs').writeFileSync(file, JSON.stringify({ old: DIGEST }))
    await expect(request({})).rejects.toThrow(/Development reset: delete it/)
  })

  it('running the same request again resumes the unconfirmed message and sends nothing', async () => {
    await expect(interruptedRun()).rejects.toThrow(
      /Run the same command again to follow this message/,
    )
    const send = jest.fn(async () => 'cd'.repeat(32))
    const asked: string[] = []
    const digest = await request({
      send,
      status: async d => {
        asked.push(d)
        return 'delivered'
      },
    })
    expect(digest).toBe(DIGEST)
    expect(send).not.toHaveBeenCalled()
    expect(asked).toEqual([DIGEST])
    // Delivered: the next identical request is a new message.
    await request({ send })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a different request is sent while another is unconfirmed, and both are kept apart', async () => {
    await expect(interruptedRun()).rejects.toThrow()
    const other = 'ef'.repeat(32)
    await expect(
      request({
        items: [{ type: 'text', text: 'another' }],
        send: async (_id, created) => {
          created(other)
          return other
        },
      }),
    ).resolves.toBe(other)
    expect(
      Object.values(JSON.parse(readFileSync(file, 'utf8'))).map(
        entry => (entry as { digest?: string }).digest,
      ),
    ).toEqual([DIGEST])
  })

  it('a dead message is forgotten, so the next run can send anew', async () => {
    await expect(interruptedRun()).rejects.toThrow()
    await expect(request({ status: async () => 'dead' })).rejects.toThrow(
      'will never deliver',
    )
    const send = jest.fn(async () => 'cd'.repeat(32))
    await request({ send })
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('lotusNetworkForTag and resolveLotusRecipient', () => {
  let server: Server
  let baseUrl: string
  let payloadToServe: Uint8Array = new Uint8Array()

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/cbor')
      res.end(Buffer.from(payloadToServe))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
  })

  it('maps MON1 -> mainnet, MONR -> regtest, and MONT/default -> testnet', () => {
    expect(lotusNetworkForTag('MON1')).toBe('mainnet')
    expect(lotusNetworkForTag('MONR')).toBe('regtest')
    expect(lotusNetworkForTag('MONT')).toBe('testnet')
    expect(lotusNetworkForTag(undefined)).toBe('testnet')

    const dir = mkdtempSync(join(tmpdir(), 'cli-account-regtest-'))
    try {
      mkdirSync(join(dir, 'account'), { recursive: true })
      writeFileSync(join(dir, 'account', 'account-root.hex'), '22'.repeat(32))
      expect(cliAccountAddresses(dir, 'MONR')?.lotusAddress).toMatch(
        /^rxpi1p[0-9a-z]+$/,
      )
      expect(cliAccountAddresses(dir, 'MON1')?.lotusAddress).toMatch(
        /^xpi1p[0-9a-z]+$/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const testRelay = () => ({
    relayId: new Uint8Array(32).fill(1),
    endpoint: 'https://relay.example.com/',
    identityKey: MonadIdentity.generate().compressedPubKey,
    expiry: {
      seconds: BigInt(Math.floor(Date.now() / 1000) + 3600),
      nanoseconds: 0,
    },
  })

  it('resolves a valid signed CBOR profile for a Lotus keyhash address', async () => {
    const identity = MonadIdentity.generate()
    const lotusAddr = identityLotusAddress(identity.compressedPubKey, 'testnet')
    payloadToServe = buildSignedDirectoryStatement(identity, {
      network: 'monad-testnet',
      relay: testRelay(),
      profile: { name: 'Alice' },
      timestampMs: Date.now(),
      ttlMs: 60_000,
    })

    const resolved = await resolveLotusRecipient(lotusAddr, baseUrl)
    expect(resolved.address.toLowerCase()).toBe(
      identity.address.raw.toLowerCase(),
    )
    expect(resolved.subject).toBe(
      Buffer.from(identity.compressedPubKey).toString('hex'),
    )
  })

  it('rejects a signed CBOR profile whose pubkey does not match the requested Lotus address', async () => {
    const target = MonadIdentity.generate()
    const other = MonadIdentity.generate()
    const targetLotus = identityLotusAddress(target.compressedPubKey, 'testnet')
    payloadToServe = buildSignedDirectoryStatement(other, {
      network: 'monad-testnet',
      relay: testRelay(),
      profile: { name: 'Impostor' },
      timestampMs: Date.now(),
      ttlMs: 60_000,
    })

    await expect(resolveLotusRecipient(targetLotus, baseUrl)).rejects.toThrow(
      /Lotus address mismatch/,
    )
  })

  it('rejects an expired signed CBOR profile', async () => {
    const identity = MonadIdentity.generate()
    const lotusAddr = identityLotusAddress(identity.compressedPubKey, 'testnet')
    payloadToServe = buildSignedDirectoryStatement(identity, {
      network: 'monad-testnet',
      relay: testRelay(),
      profile: { name: 'Expired' },
      timestampMs: Date.now() - 120_000,
      ttlMs: 1_000,
    })

    await expect(resolveLotusRecipient(lotusAddr, baseUrl)).rejects.toThrow(
      /has expired/,
    )
  })

  it('rejects an unsigned / parity-flipped legacy protobuf payload even when x-coordinate matches', async () => {
    const identity = MonadIdentity.generate()
    const lotusAddr = identityLotusAddress(identity.compressedPubKey, 'testnet')
    // Flip the parity prefix byte (0x02 <-> 0x03): same x-coordinate => same txpi1p... address,
    // but different derived 0x... EVM address.
    const flippedPubKey = Uint8Array.from(identity.compressedPubKey)
    flippedPubKey[0] = flippedPubKey[0] === 0x02 ? 0x03 : 0x02
    expect(identityLotusAddress(flippedPubKey, 'testnet')).toBe(lotusAddr)

    const metadata = new AddressMetadata()
    const signed = new SignedPayload()
    signed.setPublicKey(flippedPubKey)
    signed.setPayload(metadata.serializeBinary())
    payloadToServe = signed.serializeBinary()

    await expect(resolveLotusRecipient(lotusAddr, baseUrl)).rejects.toThrow(
      /Refusing unauthenticated non-CBOR profile/,
    )
  })
})
