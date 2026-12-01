import { createHash, createPublicKey, verify } from 'node:crypto'
import { ed25519 } from '@noble/curves/ed25519'
import {
  CASHWEB_SIGN_IN_ASSERTION,
  CASHWEB_SIGN_IN_REQUEST,
  cashWebSignInTranscript,
  decodeSignInBase64url,
  encodeSignInBase64url,
  parseCashWebSignInAssertion,
  parseCashWebSignInRequest,
  parseSignInJson,
  parseSignInOrigin,
  verifyCashWebSignInAssertion,
} from '../src/cashweb-sign-in'

const now = 1_800_000_010
const request = {
  type: CASHWEB_SIGN_IN_REQUEST,
  origin: 'https://shop.example',
  nonce: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_180,
} as const

const root32 = {
  type: CASHWEB_SIGN_IN_ASSERTION,
  nonce: request.nonce,
  publicKey: 'jcy1GKko8H63y3RM1uVjshAD0G8M_SGI81DWeayHLRs',
  signature:
    'pYUsd1f7htQP-1VLlnh7YnmbduRVmq4ryYH9gvJ_rMTqM6SWRu0HSlmQDNwtpn32AavzHBgPtogP-e9SlzOqBw',
} as const
const bip39 = {
  type: CASHWEB_SIGN_IN_ASSERTION,
  nonce: request.nonce,
  publicKey: 'B6i3JxeTs8kRdDAcK_z0JcNoOjwoUcHrPz2821vXSqA',
  signature:
    'I3tLuru3Z4rC9xbXRnEHi2WHDFbWNWPZBpMLHXbEQ3nG4s9TTaIlN91yJdcwpJAQgNI9qOWjGpzEeTCDSd_JDA',
} as const

it.each([
  [root32, '5b8e645c95d7b4fb1078d86e63ee609606b495d21af366f8412589d4cb3ffa34'],
  [bip39, '317470b52e0cb81b671807cd4392cd2ce60c80115079a01941fd0b941cd725e3'],
])(
  'checks the protocol vector and independently verifies it with OpenSSL',
  (assertion, digest) => {
    const publicKey = Buffer.from(assertion.publicKey, 'base64url')
    const transcript = cashWebSignInTranscript(request, publicKey)
    expect(createHash('sha256').update(transcript).digest('hex')).toBe(digest)
    expect(verifyCashWebSignInAssertion(request, assertion, now)).toBe(true)
    const spki = Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      publicKey,
    ])
    const key = createPublicKey({ key: spki, format: 'der', type: 'spki' })
    expect(
      verify(
        null,
        transcript,
        key,
        Buffer.from(assertion.signature, 'base64url'),
      ),
    ).toBe(true)
  },
)

it('rejects substitutions of every signed field and unknown suites', () => {
  const nonce = encodeSignInBase64url(new Uint8Array(32))
  for (const changes of [
    { origin: 'https://shop.example:8443' },
    { nonce },
    { issuedAt: request.issuedAt + 1 },
    { expiresAt: request.expiresAt - 1 },
    { type: 'cashweb.sign-in.request/v2' },
  ]) {
    expect(
      verifyCashWebSignInAssertion({ ...request, ...changes }, root32, now),
    ).toBe(false)
  }
  for (const changes of [
    { nonce },
    { publicKey: bip39.publicKey },
    { signature: bip39.signature },
    { type: 'cashweb.sign-in.assertion/v2' },
  ]) {
    expect(
      verifyCashWebSignInAssertion(request, { ...root32, ...changes }, now),
    ).toBe(false)
  }
})

it('enforces timestamp and origin boundaries', () => {
  expect(verifyCashWebSignInAssertion(request, root32, request.issuedAt)).toBe(
    true,
  )
  expect(
    verifyCashWebSignInAssertion(request, root32, request.expiresAt - 1),
  ).toBe(true)
  expect(verifyCashWebSignInAssertion(request, root32, request.expiresAt)).toBe(
    false,
  )
  expect(
    verifyCashWebSignInAssertion(request, root32, request.issuedAt - 1),
  ).toBe(false)
  expect(() =>
    parseCashWebSignInRequest({ ...request, expiresAt: request.expiresAt + 1 }),
  ).toThrow()
  expect(() =>
    parseCashWebSignInRequest({ ...request, issuedAt: 0.5 }),
  ).toThrow()
  expect(parseSignInOrigin('https://xn--bcher-kva.example:444')).toBe(
    'https://xn--bcher-kva.example:444',
  )
  for (const origin of [
    'http://shop.example',
    'HTTPS://shop.example',
    'https://SHOP.example',
    'https://shop.example/',
    'https://shop.example:443',
    'https://shop.example#',
    'https://shop.example?',
    'https://user@shop.example',
    'https://bücher.example',
  ])
    expect(() => parseSignInOrigin(origin)).toThrow()
})

it('rejects malformed JSON and lax field encodings at the wire boundary', () => {
  const json = JSON.stringify(request)
  expect(parseCashWebSignInRequest(parseSignInJson(Buffer.from(json)))).toEqual(
    request,
  )
  for (const ending of [
    ',"origin":"https://shop.example"}',
    ',"or\\u0069gin":"https://shop.example"}',
    ',"other":null}',
  ]) {
    expect(() =>
      parseCashWebSignInRequest(
        parseSignInJson(Buffer.from(json.slice(0, -1) + ending)),
      ),
    ).toThrow()
  }
  expect(() =>
    parseSignInJson(Buffer.from('{"nested":{"x":1,"x":2}}')),
  ).toThrow()
  expect(parseSignInJson(Buffer.from('["\\"{",{"x":1},{"x":2}]'))).toEqual([
    '"{',
    { x: 1 },
    { x: 2 },
  ])
  for (const lexeme of [
    '-0',
    '1800000000e0',
    '1800000000.00000001',
    '9007199254740992',
  ])
    expect(() =>
      parseSignInJson(Buffer.from(json.replace('1800000000', lexeme))),
    ).toThrow()
  expect(() => parseSignInJson(Buffer.from(json + ' '.repeat(4096)))).toThrow()
  expect(() => parseSignInJson(Buffer.from([0xc0, 0x80]))).toThrow()
  for (const nonce of [
    request.nonce + '=',
    request.nonce.slice(0, -1),
    request.nonce.slice(0, -1) + '9',
  ]) {
    expect(() => parseCashWebSignInRequest({ ...request, nonce })).toThrow()
  }
  expect(() =>
    parseCashWebSignInAssertion({
      ...root32,
      signature: root32.signature + '=',
    }),
  ).toThrow()
})

function littleEndian(bytes: Uint8Array): bigint {
  return BigInt('0x' + Buffer.from(bytes).reverse().toString('hex'))
}

function scalarBytes(value: bigint): Uint8Array {
  return Buffer.from(value.toString(16).padStart(64, '0'), 'hex').reverse()
}

it('rejects identity, noncanonical points, and S outside the group order', () => {
  const signature = decodeSignInBase64url(root32.signature, 64)
  const points = [
    Uint8Array.of(1, ...new Uint8Array(31)),
    Uint8Array.of(2, ...new Uint8Array(31)),
    Uint8Array.of(0xee, ...new Uint8Array(30).fill(0xff), 0x7f),
  ]
  for (const point of points) {
    const publicKey = encodeSignInBase64url(point)
    expect(
      verifyCashWebSignInAssertion(request, { ...root32, publicKey }, now),
    ).toBe(false)
    const replacement = Uint8Array.from([...point, ...signature.subarray(32)])
    expect(
      verifyCashWebSignInAssertion(
        request,
        { ...root32, signature: encodeSignInBase64url(replacement) },
        now,
      ),
    ).toBe(false)
  }
  const malleated = littleEndian(signature.subarray(32)) + ed25519.CURVE.n
  signature.set(scalarBytes(malleated), 32)
  expect(
    verifyCashWebSignInAssertion(
      request,
      { ...root32, signature: encodeSignInBase64url(signature) },
      now,
    ),
  ).toBe(false)
})

it.each([
  [true, false],
  [false, true],
])(
  'rejects a valid cofactored equation with mixed-order A=%s R=%s',
  (mixedA, mixedR) => {
    const {
      ExtendedPoint: { BASE },
      CURVE: { n },
    } = ed25519
    const seed = new Uint8Array(32).fill(7)
    const { scalar, point } = ed25519.utils.getExtendedPublicKey(seed)
    const torsion = ed25519.ExtendedPoint.fromHex(new Uint8Array(32))
    const r = 11n
    const rPoint = BASE.multiply(r)
    const key = (mixedA ? point.add(torsion) : point).toRawBytes()
    const R = (mixedR ? rPoint.add(torsion) : rPoint).toRawBytes()
    const message = cashWebSignInTranscript(request, key)
    const h =
      littleEndian(
        createHash('sha512').update(R).update(key).update(message).digest(),
      ) % n
    const signature = Uint8Array.from([
      ...R,
      ...scalarBytes((r + h * scalar) % n),
    ])
    expect(ed25519.verify(signature, message, key, { zip215: false })).toBe(
      true,
    )
    expect(
      verifyCashWebSignInAssertion(
        request,
        {
          ...root32,
          publicKey: encodeSignInBase64url(key),
          signature: encodeSignInBase64url(signature),
        },
        now,
      ),
    ).toBe(false)
  },
)
