/** @jest-environment node */
import { webcrypto } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { createMasterPayload } from '@frank/codex32'
import { deriveRecoveryPublicMetadata } from '@frank/account-recovery'
import {
  CASHWEB_SIGN_IN_REQUEST,
  CashWebSignInError,
  verifyCashWebSignInAssertion,
  type CashWebSignInRequest,
} from '@frank/codec/cashweb-sign-in'
import { DOMAIN_PURPOSES, registryEntry } from '@frank/domain-roots'
import {
  openAccountCustody,
  type AccountCustody,
  type ExpectedActive,
} from './custody'

const namespace = 'cashweb-sign-in-test'
const root32Key = 'jcy1GKko8H63y3RM1uVjshAD0G8M_SGI81DWeayHLRs'
const bip39Key = 'B6i3JxeTs8kRdDAcK_z0JcNoOjwoUcHrPz2821vXSqA'
const nonce = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const now = 1_800_000_010
const request: CashWebSignInRequest = {
  type: CASHWEB_SIGN_IN_REQUEST,
  origin: 'https://shop.example',
  nonce,
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_180,
}
const opened: AccountCustody[] = []
async function open() {
  const custody = await openAccountCustody({ namespace })
  opened.push(custody)
  return custody
}
function synthetic(length: number) {
  return Uint8Array.from({ length }, (_, i) => i)
}
async function root32(
  custody: AccountCustody,
  bytes: Uint8Array,
  expectedActive: ExpectedActive = { revision: 0, accountId: null },
) {
  const payload = createMasterPayload(bytes)
  if (!payload.ok) throw new Error('Fixture root')
  const attemptId = 'root32-at-revision-' + expectedActive.revision
  const staged = await custody.stage({
    attemptId,
    accountId: attemptId,
    custodyEpoch: expectedActive.revision + 1,
    displayName: '',
    expectedActive,
    metadata: deriveRecoveryPublicMetadata(payload.value),
    accountRoot: bytes,
  })
  expect(staged.pending?.account.receipt.context.purposes).toEqual(
    DOMAIN_PURPOSES,
  )
  return custody.activate(attemptId, expectedActive)
}
async function bip39(custody: AccountCustody) {
  const expectedActive = { revision: 0, accountId: null }
  const attemptId = 'bip39'
  await custody.stage({
    attemptId,
    accountId: attemptId,
    custodyEpoch: 1,
    displayName: '',
    expectedActive,
    bip39Seed: synthetic(64),
  })
  return custody.activate(attemptId, expectedActive)
}

beforeEach(async () => {
  Object.defineProperty(globalThis, 'indexedDB', {
    value: new IDBFactory(),
    configurable: true,
  })
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  })
  Object.defineProperty(globalThis, 'CryptoKey', {
    value: Object.getPrototypeOf(
      await webcrypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      ),
    ).constructor,
    configurable: true,
  })
  jest.spyOn(Date, 'now').mockReturnValue(now * 1000)
})
afterEach(() => {
  for (const custody of opened.splice(0)) custody.close()
  jest.restoreAllMocks()
})

it.each([
  [
    'root32',
    root32Key,
    'pYUsd1f7htQP-1VLlnh7YnmbduRVmq4ryYH9gvJ_rMTqM6SWRu0HSlmQDNwtpn32AavzHBgPtogP-e9SlzOqBw',
  ],
  [
    'bip39',
    bip39Key,
    'I3tLuru3Z4rC9xbXRnEHi2WHDFbWNWPZBpMLHXbEQ3nG4s9TTaIlN91yJdcwpJAQgNI9qOWjGpzEeTCDSd_JDA',
  ],
])(
  'matches the %s sign-in vector through stored custody and reopens the same role',
  async (format, publicKey, signature) => {
    const custody = await open()
    if (format === 'root32') await root32(custody, synthetic(32))
    else await bip39(custody)
    const presented = await custody.prepareCashWebSignIn(request)
    expect(presented.request).toEqual(request)
    const signed = await presented.approve(() => undefined)
    expect(signed).toMatchObject({ nonce, publicKey, signature })
    expect(verifyCashWebSignInAssertion(request, signed, now)).toBe(true)
    expect(registryEntry('cashweb-sign-in')).toMatchObject({ code: 7 })
    expect(DOMAIN_PURPOSES).not.toContain('cashweb-sign-in')
    await expect(presented.approve(() => undefined)).rejects.toMatchObject({
      code: 'cancelled',
    })

    custody.close()
    const otherSurface = await open()
    const reopened = await (
      await otherSurface.prepareCashWebSignIn(request)
    ).approve(() => undefined)
    expect(reopened).toEqual(signed)
    const otherPort = await (
      await otherSurface.prepareCashWebSignIn({
        ...request,
        origin: 'https://shop.example:8443',
      })
    ).approve(() => undefined)
    expect(otherPort.publicKey).not.toBe(publicKey)
    if (format === 'root32')
      expect(otherPort.publicKey).toBe(
        'o2m5Lj-wIFa2JyeS0N8ZCdNabffnc1oPHbC2r81TayE',
      )
    const subdomain = await (
      await otherSurface.prepareCashWebSignIn({
        ...request,
        origin: 'https://part.shop.example',
      })
    ).approve(() => undefined)
    expect(subdomain.publicKey).not.toBe(publicKey)
  },
)

it('uses the same root32 path for a recovered PRF result', async () => {
  // The passkey ceremony's PRF produces the original 32-byte root, staged with this exact API.
  const prfRoot = synthetic(32)
  const passkeyAccount = await open()
  await root32(passkeyAccount, prfRoot)
  prfRoot.fill(0)
  const recovered = await passkeyAccount.prepareCashWebSignIn(request)
  const signed = await recovered.approve(() => undefined)
  expect(signed.publicKey).toBe(root32Key)
})

it('requires the original live channel, active account generation and custody facade', async () => {
  const custody = await open()
  const first = await root32(custody, synthetic(32))
  const channel = await custody.prepareCashWebSignIn(request)
  let checks = 0
  await expect(
    channel.approve(() => {
      if (++checks > 2) throw new CashWebSignInError('cancelled')
    }),
  ).rejects.toMatchObject({ code: 'cancelled' })

  const replaced = await custody.prepareCashWebSignIn(request)
  const other = await open()
  await root32(other, new Uint8Array(32).fill(7), {
    accountId: first.active!.receipt.context.accountId,
    revision: first.revision,
  })
  await expect(replaced.approve(() => undefined)).rejects.toMatchObject({
    code: 'cancelled',
  })

  const closed = await custody.prepareCashWebSignIn(request)
  custody.close()
  await expect(closed.approve(() => undefined)).rejects.toMatchObject({
    code: 'cancelled',
  })
})

it('fails closed when restore left no active custody and when the challenge expires', async () => {
  const custody = await open()
  await expect(custody.prepareCashWebSignIn(request)).rejects.toMatchObject({
    code: 'unavailable',
  })
  await root32(custody, synthetic(32))
  const expired = await custody.prepareCashWebSignIn(request)
  jest.spyOn(Date, 'now').mockReturnValue(request.expiresAt * 1000)
  await expect(expired.approve(() => undefined)).rejects.toMatchObject({
    code: 'expired',
  })
})
