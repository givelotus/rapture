import { activeChain } from '@frank/wallet/chain'
import { identityLotusAddress } from '@frank/wallet/lotus/network'
import { effectScope, reactive } from 'vue'
import {
  formatContactDisplayAddress,
  getOwnCanonicalAddress,
  getOwnLotusIdentityAddress,
  isOwnAddress,
  resolveOwnAddress,
  resolveOwnAddresses,
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
  useReactiveOwnAddresses,
  notifyOwnAddressesChanged,
  isKnownOwnAddress,
} from './own-address'

// Only the wallet handle is faked; the lazy import, parse and format are the real ones.
const mockUseAccountWallet = jest.fn()
let mockAccountStatus: { revision: number; status: string }
jest.mock('src/composables/useAccountWallet', () => ({
  useAccountWallet: () => mockUseAccountWallet(),
}))
jest.mock('../accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
}))

const OWN = '0x3e3e3e3e3e3E3E3E3e3e3E3E3e3e3E3E3e3E3E3e'
const OTHER = '0x1111111111111111111111111111111111111111'
const canonicalOwn = activeChain.formatAddress(
  activeChain.parseAddress(OWN) as never,
)

describe('utils/own-address.ts', () => {
  let consoleError: jest.SpyInstance
  beforeEach(() => {
    mockAccountStatus = reactive({ revision: 1, status: 'ready' })
    mockUseAccountWallet.mockReset()
    mockUseAccountWallet.mockResolvedValue({
      identity: { address: { raw: OWN } },
    })
    consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
  })
  afterEach(() => consoleError.mockRestore())

  it('resolves the wallet identity to the canonical address', async () => {
    expect(await resolveOwnAddress()).toEqual({ address: canonicalOwn })
    expect(await getOwnCanonicalAddress()).toBe(canonicalOwn)
  })

  it.each([
    ['checksum form', OWN],
    ['lowercase', OWN.toLowerCase()],
    ['padded', `  ${OWN.toLowerCase()}  `],
  ])('recognizes the own address as %s', async (_label, spelling) => {
    expect(await isOwnAddress(spelling)).toBe(true)
  })

  it('does not treat a different or unparseable address as own', async () => {
    expect(await isOwnAddress(OTHER)).toBe(false)
    expect(await isOwnAddress('not-an-address')).toBe(false)
  })

  it('compares accepted route spellings canonically', () => {
    expect(sameCanonicalAddress(OWN, OWN.toLowerCase())).toBe(true)
    expect(sameCanonicalAddress(OWN, OTHER)).toBe(false)
    expect(sameCanonicalAddress(OWN, 'not-an-address')).toBe(false)
  })

  it('fails open, without an error, when the wallet is unavailable', async () => {
    mockUseAccountWallet.mockRejectedValue(new Error('wallet not initialized'))
    expect(await resolveOwnAddress()).toEqual({ address: null })
    expect(await isOwnAddress(OWN)).toBe(false)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('fails open but observably when the wallet handle has the wrong shape', async () => {
    mockUseAccountWallet.mockResolvedValue({
      identiti: { address: { raw: OWN } },
    })

    const result = await resolveOwnAddress()

    expect(result.address).toBeNull()
    expect(result.error).toBeInstanceOf(Error)
    expect(consoleError).toHaveBeenCalled()
    expect(await isOwnAddress(OWN)).toBe(false)
  })

  it('clears synchronously on session revision change and ignores a stale address resolution', async () => {
    const replacement = activeChain.formatAddress(
      activeChain.parseAddress(OTHER) as never,
    )
    let resolveFirst: ((wallet: unknown) => void) | undefined
    let resolveSecond: ((wallet: unknown) => void) | undefined
    mockUseAccountWallet
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveFirst = resolve
        }),
      )
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveSecond = resolve
        }),
      )
    const scope = effectScope()
    const address = scope.run(() => useReactiveOwnCanonicalAddress())!
    await Promise.resolve()
    mockAccountStatus.revision = 2
    expect(address.value).toBeNull()
    await Promise.resolve()
    resolveSecond?.({ identity: { address: { raw: OTHER } } })
    await Promise.resolve()
    await Promise.resolve()
    expect(address.value).toBe(replacement)
    resolveFirst?.({ identity: { address: { raw: OWN } } })
    await Promise.resolve()
    await Promise.resolve()
    expect(address.value).toBe(replacement)
    scope.stop()
  })

  it('resolves all addresses including sub-account pool, change pool, and stealth keyring (#1071)', async () => {
    const SUB1 = '0xeddad90000000000000000000000000093b169'
    const SUB2 = '0x1e6fb5000000000000000000000000003df7bd'
    const CHANGE1 = '0x2222222222222222222222222222222222222222'
    const STEALTH1 = '0x3333333333333333333333333333333333333333'
    const RECV = '0x4444444444444444444444444444444444444444'

    mockUseAccountWallet.mockResolvedValue({
      identity: { address: { raw: OWN } },
      getReceiveAddress: async () => ({ raw: RECV }),
      pool: {
        records: () => [
          { index: 0, address: SUB1, status: 'spent' },
          { index: 1, address: SUB2, status: 'spent' },
        ],
      },
      changePool: {
        records: () => [{ index: 0, address: CHANGE1 }],
      },
      getReceivedPayments: () => [{ address: STEALTH1 }],
    })

    const addresses = await resolveOwnAddresses()
    expect(isKnownOwnAddress(OWN, addresses)).toBe(true)
    expect(isKnownOwnAddress(SUB1, addresses)).toBe(true)
    expect(isKnownOwnAddress(SUB2, addresses)).toBe(true)
    expect(isKnownOwnAddress(CHANGE1, addresses)).toBe(true)
    expect(isKnownOwnAddress(STEALTH1, addresses)).toBe(true)
    expect(isKnownOwnAddress(RECV, addresses)).toBe(true)
    expect(isKnownOwnAddress(OTHER, addresses)).toBe(false)
  })

  it('isKnownOwnAddress handles case differences and whitespace', () => {
    const list = ['0xeddad90000000000000000000000000093b169']
    expect(
      isKnownOwnAddress('0xEDDAD90000000000000000000000000093B169', list),
    ).toBe(true)
    expect(
      isKnownOwnAddress('  0xeddad90000000000000000000000000093b169  ', list),
    ).toBe(true)
    expect(isKnownOwnAddress(null, list)).toBe(false)
    expect(isKnownOwnAddress('', list)).toBe(false)
    expect(isKnownOwnAddress('0xother', list)).toBe(false)
  })

  it('updates reactive own addresses when notifyOwnAddressesChanged is called', async () => {
    const SUB = '0xeddad90000000000000000000000000093b169'
    let currentSubAccounts: {
      index: number
      address: string
      status: string
    }[] = []
    mockUseAccountWallet.mockImplementation(async () => ({
      identity: { address: { raw: OWN } },
      pool: { records: () => currentSubAccounts },
    }))

    const scope = effectScope()
    const addressesRef = scope.run(() => useReactiveOwnAddresses())!
    await Promise.resolve()
    await Promise.resolve()
    expect(isKnownOwnAddress(SUB, addressesRef)).toBe(false)

    // A sub-account is now leased and recorded
    currentSubAccounts = [{ index: 0, address: SUB, status: 'spent' }]
    notifyOwnAddressesChanged()
    await Promise.resolve()
    await Promise.resolve()

    expect(isKnownOwnAddress(SUB, addressesRef)).toBe(true)
    scope.stop()
  })
})

test('does not pass an absent parsed address to the formatter', () => {
  const format = jest.spyOn(activeChain, 'formatAddress')
  try {
    expect(sameCanonicalAddress(OWN, 'not-an-address')).toBe(false)
    expect(sameCanonicalAddress('not-an-address', OWN)).toBe(false)
    expect(format).not.toHaveBeenCalled()
  } finally {
    format.mockRestore()
  }
})

describe('Lotus identity address helpers', () => {
  const SAMPLE_COMPRESSED_PUBKEY = new Uint8Array([
    0x02, 0x79, 0xbe, 0x66, 0x7e, 0xf9, 0xdc, 0xbb, 0xac, 0x55, 0xa0, 0x62,
    0x95, 0xce, 0x87, 0x0b, 0x07, 0x02, 0x9b, 0xfc, 0xdb, 0x2d, 0xce, 0x28,
    0xd9, 0x59, 0xf2, 0x81, 0x5b, 0x16, 0xf8, 0x17, 0x98,
  ])
  const SAMPLE_PUBKEY_HEX = Buffer.from(SAMPLE_COMPRESSED_PUBKEY).toString(
    'hex',
  )
  const EXPECTED_MAINNET = identityLotusAddress(
    SAMPLE_COMPRESSED_PUBKEY,
    'lotus-mainnet',
  )
  const EXPECTED_TESTNET = identityLotusAddress(
    SAMPLE_COMPRESSED_PUBKEY,
    'lotus-testnet',
  )
  const EXPECTED_REGTEST = identityLotusAddress(
    SAMPLE_COMPRESSED_PUBKEY,
    'lotus-regtest',
  )

  beforeEach(() => {
    mockUseAccountWallet.mockReset()
    mockUseAccountWallet.mockResolvedValue({
      identity: {
        address: { raw: OWN },
        compressedPubKey: SAMPLE_COMPRESSED_PUBKEY,
      },
    })
  })

  it('derives mainnet, testnet, and regtest Lotus identity addresses from wallet.identity.compressedPubKey', async () => {
    expect(await getOwnLotusIdentityAddress('lotus-mainnet')).toBe(
      EXPECTED_MAINNET,
    )
    expect(EXPECTED_MAINNET.startsWith('xpi1p')).toBe(true)

    expect(await getOwnLotusIdentityAddress('lotus-testnet')).toBe(
      EXPECTED_TESTNET,
    )
    expect(EXPECTED_TESTNET.startsWith('txpi1p')).toBe(true)

    expect(await getOwnLotusIdentityAddress('lotus-regtest')).toBe(
      EXPECTED_REGTEST,
    )
    expect(EXPECTED_REGTEST.startsWith('rxpi1p')).toBe(true)
  })

  it('falls back to canonical address when compressedPubKey is absent on wallet.identity', async () => {
    mockUseAccountWallet.mockResolvedValue({
      identity: { address: { raw: OWN } },
    })
    expect(await getOwnLotusIdentityAddress('lotus-mainnet')).toBe(canonicalOwn)
  })

  it('formats contact display addresses using pubkey bytes, ProfilePubKey, hex, or falls back cleanly', () => {
    expect(
      formatContactDisplayAddress(
        OWN,
        SAMPLE_COMPRESSED_PUBKEY,
        'lotus-mainnet',
      ),
    ).toBe(EXPECTED_MAINNET)
    expect(
      formatContactDisplayAddress(OWN, SAMPLE_PUBKEY_HEX, 'lotus-testnet'),
    ).toBe(EXPECTED_TESTNET)
    expect(
      formatContactDisplayAddress(
        OWN,
        { toBuffer: () => SAMPLE_COMPRESSED_PUBKEY },
        'lotus-mainnet',
      ),
    ).toBe(EXPECTED_MAINNET)
    expect(formatContactDisplayAddress(EXPECTED_TESTNET)).toBe(EXPECTED_TESTNET)
    expect(formatContactDisplayAddress(OWN, null, 'lotus-mainnet')).toBe(OWN)
    expect(formatContactDisplayAddress(OWN, 'not-a-pubkey')).toBe(OWN)
  })

  it('recognizes own Lotus identity address in isOwnAddress and resolveOwnAddresses', async () => {
    expect(await isOwnAddress(EXPECTED_MAINNET)).toBe(true)
    expect(await isOwnAddress(EXPECTED_TESTNET)).toBe(true)
    expect(await isOwnAddress(OWN)).toBe(true)
    expect(await isOwnAddress(OTHER)).toBe(false)

    const allOwn = await resolveOwnAddresses()
    expect(
      allOwn.some(
        addr => addr.startsWith('xpi1p') || addr.startsWith('txpi1p'),
      ),
    ).toBe(true)
  })
})
