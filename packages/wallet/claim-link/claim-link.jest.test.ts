import {
  LOTUS_MAX_MONEY,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  decodeLotusAddress,
  decodeLotusTransaction,
  lotusTransactionIdentities,
} from '@frank/nakamoto/lotus'
import { chacha20poly1305 } from '@noble/ciphers/chacha'
import { hkdf } from '@noble/hashes/hkdf'
import { sha256 } from '@noble/hashes/sha256'
import { utf8ToBytes } from '@noble/hashes/utils'
import { SigningKey, Transaction, computeAddress } from 'ethers'

import { getChainRegistryEntry } from '../chain/chains-registry'
import { LotusBroadcastRefused } from '../lotus/chronik'
import {
  keyhashPaymentFee,
  LotusFeeUnavailableError,
  type LotusFeeRate,
} from '../lotus/fees'
import {
  fromHex,
  keyhashPaymentSize,
  lotusChain,
  toHex,
} from '../lotus/network'
import {
  CLAIM_HASH_PARAM,
  CLAIM_LINK_VERSION,
  ClaimSweepVerificationError,
  UnsupportedClaimChainError,
  calculateClaimFundingBreakdown,
  calculateFamilyClaimFundingBreakdown,
  createClaimLink,
  createJsonRpcEvmClaimSweepTransport,
  deriveClaimBearerAccount,
  deriveClaimBearerDestination,
  evaluateClaimBearerState,
  evaluateFamilyClaimBearerState,
  hasClaimLinkInHash,
  netSweepableAmountWei,
  lotusClaimSweepFeeAtoms,
  netSweepableLotusAtoms,
  parseClaimLink,
  resolveClaimChain,
  sweepClaimBearer,
  sweepEvmClaimBearer,
  sweepLotusClaimBearer,
  validateClaimFundingHeadroom,
} from './index'

const BRAND_ORIGIN = 'https://app.rapture.im'
/** The Lotus fee rate the fake node reports: atoms per 1,000 cost units (a quiet chain). */
const LOTUS_TEST_FEE_RATE = {
  relayAtomsPerKcu: 8000n,
  floorAtomsPerKcu: 2000n,
  dustLimitAtoms: 546n,
  height: 200,
}

describe('Family-Discriminated Ephemeral Bearer Claim Links (C10)', () => {
  const fixedSeed16 = Uint8Array.from([
    0x10, 0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87, 0x98, 0xa9, 0xba, 0xcb,
    0xdc, 0xed, 0xfe, 0x0f,
  ])

  const fixedSeed32 = Uint8Array.from([
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c,
    0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18,
    0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20,
  ])

  const recipientSeed16 = Uint8Array.from([
    0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66,
    0x77, 0x88, 0x99, 0x00,
  ])

  describe('resolveClaimChain & canonical chainIdentifier enforcement', () => {
    it('accepts canonical Lotus and EVM chainIdentifiers from the protocol registry', () => {
      const lotusTestnet = resolveClaimChain('lotus-testnet')
      expect(lotusTestnet.family).toBe('bitcoin')
      if (lotusTestnet.family === 'bitcoin') {
        expect(lotusTestnet.kind).toBe('lotus')
        expect(lotusTestnet.network).toBe('testnet')
        expect(lotusTestnet.chainIdentifier).toBe('lotus-testnet')
      }

      const lotusRegtest = resolveClaimChain('lotus-regtest')
      expect(lotusRegtest.family).toBe('bitcoin')
      if (lotusRegtest.family === 'bitcoin') {
        expect(lotusRegtest.network).toBe('regtest')
      }

      const monadTestnet = resolveClaimChain('monad-testnet')
      expect(monadTestnet.family).toBe('evm')
      if (monadTestnet.family === 'evm') {
        expect(monadTestnet.nativeChainId).toBe(10143n)
        expect(monadTestnet.minGasPriceWei).toBe(100_000_000_000n)
      }

      const ethSepolia = resolveClaimChain('ethereum-sepolia')
      expect(ethSepolia.family).toBe('evm')
      if (ethSepolia.family === 'evm') {
        expect(ethSepolia.nativeChainId).toBe(11155111n)
      }
    })

    it.each([
      '',
      'monad',
      'evm',
      'lotus',
      'bitcoin',
      'solana-devnet',
      'xec-testnet',
      'unknown-chain',
    ])(
      'explicitly rejects non-canonical or unsupported chainIdentifier %j',
      badChain => {
        expect(() => resolveClaimChain(badChain)).toThrow(
          UnsupportedClaimChainError,
        )
      },
    )
  })

  describe('deriveClaimBearerAccount & deriveClaimBearerDestination', () => {
    it('deterministically derives secp256k1 keys, EIP-55 EVM destination, and network-isolated Lotus destinations', () => {
      const account1 = deriveClaimBearerAccount(fixedSeed16)
      const account2 = deriveClaimBearerAccount(fixedSeed16)
      expect(account1).toEqual(account2)

      const signingKey = new SigningKey('0x' + account1.privateKeyHex)
      expect('0x' + account1.publicKeyHex).toBe(
        signingKey.compressedPublicKey.toLowerCase(),
      )
      expect(account1.evmAddress).toBe(
        computeAddress('0x' + account1.privateKeyHex),
      )

      const evmDest = deriveClaimBearerDestination(fixedSeed16, 'monad-testnet')
      expect(evmDest).toEqual({
        family: 'evm',
        chainIdentifier: 'monad-testnet',
        nativeChainId: 10143n,
        address: account1.evmAddress,
        evmAddress: account1.evmAddress,
      })

      const lotusTestnetDest = deriveClaimBearerDestination(
        fixedSeed16,
        'lotus-testnet',
      )
      const lotusRegtestDest = deriveClaimBearerDestination(
        fixedSeed16,
        'lotus-regtest',
      )
      expect(lotusTestnetDest.family).toBe('bitcoin')
      expect(lotusRegtestDest.family).toBe('bitcoin')
      if (
        lotusTestnetDest.family === 'bitcoin' &&
        lotusRegtestDest.family === 'bitcoin'
      ) {
        expect(lotusTestnetDest.address).toMatch(/^txpi1[a-z0-9]+$/)
        expect(lotusRegtestDest.address).toMatch(/^rxpi1[a-z0-9]+$/)
        expect(lotusTestnetDest.address).not.toBe(lotusRegtestDest.address)
        expect(lotusTestnetDest.branchRoot).toMatch(/^[0-9a-f]{64}$/)

        // Cross-network address decoding refuses regtest address under testnet descriptor
        expect(
          decodeLotusAddress(LOTUS_TESTNET, lotusRegtestDest.address).ok,
        ).toBe(false)

        const decoded = decodeLotusAddress(
          LOTUS_TESTNET,
          lotusTestnetDest.address,
        )
        expect(decoded.ok).toBe(true)
        if (decoded.ok) {
          expect(decoded.value.type).toBe(1)
          expect(toHex(decoded.value.root)).toBe(lotusTestnetDest.branchRoot)
        }
      }
    })

    it('supports 32-byte seeds and rejects invalid seed lengths', () => {
      const account16 = deriveClaimBearerAccount(fixedSeed16)
      const account32 = deriveClaimBearerAccount(fixedSeed32)
      expect(account32.evmAddress).not.toBe(account16.evmAddress)
      expect(account32.claimIdHex).not.toBe(account16.claimIdHex)

      expect(() => deriveClaimBearerAccount(new Uint8Array(0))).toThrow(
        /16-byte or 32-byte/,
      )
      expect(() => deriveClaimBearerAccount(new Uint8Array(24))).toThrow(
        /16-byte or 32-byte/,
      )
    })
  })

  describe('createClaimLink & parseClaimLink round-trip, brand origin, and privacy', () => {
    it('round-trips Lotus and EVM claim links with brand origin and totalFundedAtomic', () => {
      const lotusCreated = createClaimLink({
        baseUrl: `${BRAND_ORIGIN}/#/onboard`,
        chainIdentifier: 'lotus-testnet',
        seedBytes: fixedSeed16,
        senderAddress: '0x1111111111111111111111111111111111111111',
        senderName: 'Alice (@alice)',
        amountAtomic: 5_000_000n,
        totalFundedAtomic: 6_000_250n,
        note: 'Welcome to Rapture on Lotus!',
        createdAtMs: 1_720_000_000_000,
        expiresAtMs: 1_720_086_400_000,
      })

      expect(lotusCreated.metadata.version).toBe(CLAIM_LINK_VERSION)
      expect(lotusCreated.url.startsWith(`${BRAND_ORIGIN}/#claim=`)).toBe(true)
      expect(lotusCreated.bearerDestination.family).toBe('bitcoin')

      const fromFullUrl = parseClaimLink(lotusCreated.url)
      const fromLocationHash = parseClaimLink(
        `#${CLAIM_HASH_PARAM}=${lotusCreated.fragmentToken}`,
      )
      const fromNestedHashRoute = parseClaimLink(
        `${BRAND_ORIGIN}/#/onboard#claim=${lotusCreated.fragmentToken}`,
      )
      const fromRawToken = parseClaimLink(lotusCreated.fragmentToken)

      expect(fromFullUrl).not.toBeNull()
      expect(fromLocationHash).toEqual(fromFullUrl)
      expect(fromNestedHashRoute).toEqual(fromFullUrl)
      expect(fromRawToken).toEqual(fromFullUrl)
      expect(fromFullUrl?.chainIdentifier).toBe('lotus-testnet')
      expect(fromFullUrl?.amountAtomic).toBe(5_000_000n)
      expect(fromFullUrl?.totalFundedAtomic).toBe(6_000_250n)
      expect(fromFullUrl?.bearerDestination).toEqual(
        lotusCreated.bearerDestination,
      )
    })

    it('rejects missing/non-HTTP baseUrl, non-canonical chainIdentifier, query leaks, and AEAD tampering', () => {
      expect(() =>
        createClaimLink({
          baseUrl: '',
          chainIdentifier: 'lotus-testnet',
          senderAddress: '0x1111111111111111111111111111111111111111',
          amountAtomic: 1_000n,
        }),
      ).toThrow(/baseUrl/)

      expect(() =>
        createClaimLink({
          baseUrl: 'javascript:alert(1)',
          chainIdentifier: 'lotus-testnet',
          senderAddress: '0x1111111111111111111111111111111111111111',
          amountAtomic: 1_000n,
        }),
      ).toThrow(/http: or https:/)

      expect(() =>
        createClaimLink({
          baseUrl: BRAND_ORIGIN,
          chainIdentifier: 'monad',
          senderAddress: '0x1111111111111111111111111111111111111111',
          amountAtomic: 1_000n,
        }),
      ).toThrow(UnsupportedClaimChainError)

      const valid = createClaimLink({
        baseUrl: BRAND_ORIGIN,
        chainIdentifier: 'monad-testnet',
        seedBytes: fixedSeed16,
        senderAddress: '0x2222222222222222222222222222222222222222',
        amountAtomic: 50_000_000_000_000_000n,
        note: 'Untampered welcome note',
        createdAtMs: 1_720_000_000_000,
      })

      expect(hasClaimLinkInHash(new URL(valid.url).hash)).toBe(true)
      expect(
        parseClaimLink(`${BRAND_ORIGIN}/?claim=${valid.fragmentToken}`),
      ).toBeNull()
      expect(parseClaimLink(`?claim=${valid.fragmentToken}`)).toBeNull()
      expect(hasClaimLinkInHash(`?claim=${valid.fragmentToken}`)).toBe(false)

      for (let i = 0; i < valid.fragmentToken.length; i++) {
        const ch = valid.fragmentToken[i]
        const tampered =
          valid.fragmentToken.slice(0, i) +
          (ch === 'A' ? 'B' : 'A') +
          valid.fragmentToken.slice(i + 1)
        expect(parseClaimLink(tampered)).toBeNull()
      }

      // Forge an AEAD-valid token carrying non-canonical chain key 'monad' -> parseClaimLink must reject
      const bearer = deriveClaimBearerAccount(fixedSeed16)
      const header = new Uint8Array(2 + fixedSeed16.length)
      header[0] = 1
      header[1] = fixedSeed16.length
      header.set(fixedSeed16, 2)
      const nonce = hkdf(
        sha256,
        fixedSeed16,
        utf8ToBytes('frank-claim-link-v1'),
        utf8ToBytes('welcome-note-nonce'),
        12,
      )
      const badPlaintext = utf8ToBytes(
        JSON.stringify({
          v: 1,
          c: 'monad',
          sa: '0x2222222222222222222222222222222222222222',
          a: '1000',
          t: 1_720_000_000_000,
        }),
      )
      const badCipher = chacha20poly1305(
        bearer.noteEncryptionKey,
        nonce,
        header,
      ).encrypt(badPlaintext)
      const forgedBytes = new Uint8Array(header.length + badCipher.length)
      forgedBytes.set(header, 0)
      forgedBytes.set(badCipher, header.length)
      const forgedB64Url = Buffer.from(forgedBytes)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
      expect(parseClaimLink(forgedB64Url)).toBeNull()
    })
  })

  describe('Family-discriminated fee headroom & state evaluation', () => {
    it('computes Lotus and EVM funding breakdowns and validates sender headroom', () => {
      // Lotus breakdown: gift + the network fee of the exact v7 1-in-1-out sweep at the
      // node's rate + 1 reply stamp
      const lotusBreakdown = calculateFamilyClaimFundingBreakdown({
        chainIdentifier: 'lotus-testnet',
        giftAmountAtomic: 5_000_000n,
        replyStampAtomic: 1_000_000n,
        replyCount: 1,
        lotusFeeRate: LOTUS_TEST_FEE_RATE,
      })
      expect(lotusBreakdown.family).toBe('bitcoin')
      const expectedTxSize = keyhashPaymentSize(1, 1)
      // 1-in/1-out keyhash sweep: 242 bytes, 850 cost units, 8 atoms each.
      const expectedSweepFee = keyhashPaymentFee(1, 1, LOTUS_TEST_FEE_RATE)
      expect(expectedSweepFee).toBe(6_800n)
      expect(lotusClaimSweepFeeAtoms(1, LOTUS_TEST_FEE_RATE)).toBe(
        expectedSweepFee,
      )
      if (lotusBreakdown.family === 'bitcoin') {
        expect(lotusBreakdown.sweepTxBytes).toBe(expectedTxSize)
        expect(lotusBreakdown.feeRate).toBe(LOTUS_TEST_FEE_RATE)
        expect(lotusBreakdown.sweepFeeReserveAtomic).toBe(expectedSweepFee)
        expect(lotusBreakdown.replyStampReserveAtomic).toBe(1_000_000n)
        expect(lotusBreakdown.totalFundingRequiredAtomic).toBe(
          6_000_000n + expectedSweepFee,
        )
      }

      // The reserve follows the rate, and without a rate there is no Lotus breakdown.
      const doubled = calculateFamilyClaimFundingBreakdown({
        chainIdentifier: 'lotus-testnet',
        giftAmountAtomic: 5_000_000n,
        lotusFeeRate: {
          ...LOTUS_TEST_FEE_RATE,
          relayAtomsPerKcu: 16_000n,
          floorAtomsPerKcu: 4_000n,
        },
      })
      expect(doubled.sweepFeeReserveAtomic).toBe(2n * expectedSweepFee)
      expect(() =>
        calculateFamilyClaimFundingBreakdown({
          chainIdentifier: 'lotus-testnet',
          giftAmountAtomic: 5_000_000n,
        }),
      ).toThrow(LotusFeeUnavailableError)

      // Sweeping totalFundingRequiredAtomic yields exact gift + replyStamp
      expect(
        netSweepableLotusAtoms(
          lotusBreakdown.totalFundingRequiredAtomic,
          LOTUS_TEST_FEE_RATE,
          1,
        ),
      ).toBe(6_000_000n)

      // Headroom validation: zero gift, below dust, insufficient balance, and sufficient balance
      expect(
        validateClaimFundingHeadroom({
          breakdown: calculateFamilyClaimFundingBreakdown({
            chainIdentifier: 'lotus-testnet',
            giftAmountAtomic: 0n,
            lotusFeeRate: LOTUS_TEST_FEE_RATE,
          }),
          availableBalanceAtomic: 10_000_000n,
        }),
      ).toMatchObject({ ok: false, reason: 'zero_gift' })

      expect(
        validateClaimFundingHeadroom({
          breakdown: calculateFamilyClaimFundingBreakdown({
            chainIdentifier: 'lotus-testnet',
            giftAmountAtomic: 551n,
            lotusFeeRate: LOTUS_TEST_FEE_RATE,
          }),
          availableBalanceAtomic: 10_000_000n,
        }),
      ).toMatchObject({ ok: false, reason: 'below_dust_floor' })

      const senderFundingTxFee = 210n
      const insufficient = validateClaimFundingHeadroom({
        breakdown: lotusBreakdown,
        availableBalanceAtomic:
          lotusBreakdown.totalFundingRequiredAtomic + senderFundingTxFee - 5n,
        fundingTxFeeAtomic: senderFundingTxFee,
      })
      expect(insufficient).toEqual({
        ok: false,
        reason: 'insufficient_balance',
        requiredAtomic:
          lotusBreakdown.totalFundingRequiredAtomic + senderFundingTxFee,
        availableBalanceAtomic:
          lotusBreakdown.totalFundingRequiredAtomic + senderFundingTxFee - 5n,
        shortfallAtomic: 5n,
      })

      const sufficient = validateClaimFundingHeadroom({
        breakdown: lotusBreakdown,
        availableBalanceAtomic:
          lotusBreakdown.totalFundingRequiredAtomic + senderFundingTxFee,
        fundingTxFeeAtomic: senderFundingTxFee,
      })
      expect(sufficient.ok).toBe(true)

      // EVM breakdown enforces min_gas_price_wei floor (100 gwei on monad-testnet)
      const evmBreakdown = calculateFamilyClaimFundingBreakdown({
        chainIdentifier: 'monad-testnet',
        giftAmountAtomic: 50_000_000_000_000_000n,
        gasPriceWei: 10_000_000_000n, // below 100 gwei floor -> clamped to 100 gwei
        replyStampAtomic: 50_000_000_000_000_000n,
        replyCount: 1,
      })
      expect(evmBreakdown.family).toBe('evm')
      if (evmBreakdown.family === 'evm') {
        expect(evmBreakdown.effectiveGasPriceWei).toBe(100_000_000_000n)
        expect(evmBreakdown.sweepFeeReserveAtomic).toBe(
          21_000n * 100_000_000_000n,
        )
      }

      // Direct EVM helper & state evaluation remain accurate
      const legacyBreakdown = calculateClaimFundingBreakdown({
        giftAmountWei: 100_000_000_000_000_000n,
        gasPriceWei: 50_000_000_000n,
        replyStampWei: 2_000_000_000_000_000n,
        replyCount: 2,
      })
      expect(
        legacyBreakdown.netSweepableAmountWei(
          legacyBreakdown.totalFundingRequiredWei,
        ),
      ).toBe(104_000_000_000_000_000n)
      expect(netSweepableAmountWei(100n, 50_000_000_000n)).toBe(0n)

      const account = deriveClaimBearerAccount(fixedSeed16)
      expect(
        evaluateClaimBearerState({
          observedBalanceWei: 100_000_000_000_000_000n,
          currentGasPriceWei: 50_000_000_000n,
          claimIdHex: account.claimIdHex,
          alreadyClaimedIds: new Set([account.claimIdHex]),
        }).status,
      ).toBe('already_claimed')

      expect(
        evaluateFamilyClaimBearerState({
          chainIdentifier: 'lotus-testnet',
          observedBalanceAtomic: 5_000_000n,
          claimIdHex: account.claimIdHex,
          lotusFeeRate: LOTUS_TEST_FEE_RATE,
          nowMs: 2_000,
          expiresAtMs: 1_000,
        }),
      ).toMatchObject({
        status: 'expired_clawback_eligible',
        canSenderClawback: true,
        canRecipientClaim: false,
      })
    })
  })

  describe('Lotus Chronik UTXO sweep executor (sweepLotusClaimBearer)', () => {
    /** The node of the registry's chain: every block the registry pins, at its height. */
    const pinnedBlockHash = async (height: number): Promise<string> => {
      const pinned = getChainRegistryEntry(
        'lotus-testnet',
      )!.identityProbes.find(
        p => p.kind === 'block-hash' && p.height === height,
      )
      if (pinned?.kind !== 'block-hash')
        throw new Error(`lotus-testnet pins no block at height ${height}`)
      return pinned.expected
    }

    it('refuses a Kelvin-sign claim recipient before reading the index', async () => {
      // Testnet public-scalar-1 vector from the shared xpiaddr_type1_vectors.json oracle.
      const address =
        'txpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlms9cnlnqw2'
      const uppercase = address.toUpperCase()
      const unicode = uppercase.replace('K', '\u212a')
      const indexer = {
        blockHash: jest.fn(pinnedBlockHash),
        listUnspent: jest.fn(async () => []),
        broadcast: jest.fn(),
      }
      const params = {
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        indexer,
      }

      expect(unicode).not.toBe(uppercase)
      await expect(
        sweepLotusClaimBearer({
          ...params,
          recipientAddress: ` \t${unicode}\n`,
        }),
      ).rejects.toThrow(/Invalid character/)
      expect(indexer.blockHash).not.toHaveBeenCalled()
      expect(indexer.listUnspent).not.toHaveBeenCalled()
      expect(indexer.broadcast).not.toHaveBeenCalled()

      await expect(
        sweepLotusClaimBearer({
          ...params,
          recipientAddress: ` \t${uppercase}\n`,
        }),
      ).resolves.toMatchObject({ status: 'empty_or_swept', toAddress: address })
      expect(indexer.listUnspent).toHaveBeenCalledTimes(1)
    })

    it('quotes and sweeps an input total at the inclusive cap and refuses one atom more', async () => {
      const recipient = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-testnet',
      )
      const oneSweepFee = lotusClaimSweepFeeAtoms(2, LOTUS_TEST_FEE_RATE)
      const nearCap = LOTUS_MAX_MONEY - 5n
      const coins = [
        {
          txid: '11'.repeat(32),
          outIdx: 0,
          value: nearCap,
          height: 100,
          coinbase: false,
        },
        {
          txid: '22'.repeat(32),
          outIdx: 0,
          value: 6n,
          height: 100,
          coinbase: false,
        },
      ]
      const indexer = {
        blockHash: jest.fn(pinnedBlockHash),
        listUnspent: jest.fn(async () => coins),
        broadcast: jest.fn(async () => undefined),
        feeRate: jest.fn(async () => LOTUS_TEST_FEE_RATE),
      }
      const params = {
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        recipientAddress: recipient.address,
        indexer,
      }

      expect(
        netSweepableLotusAtoms(LOTUS_MAX_MONEY, LOTUS_TEST_FEE_RATE, 2),
      ).toBe(LOTUS_MAX_MONEY - oneSweepFee)
      expect(() =>
        netSweepableLotusAtoms(LOTUS_MAX_MONEY + 1n, LOTUS_TEST_FEE_RATE, 2),
      ).toThrow(RangeError)
      await expect(sweepLotusClaimBearer(params)).rejects.toThrow(RangeError)
      expect(indexer.feeRate).not.toHaveBeenCalled()
      expect(indexer.broadcast).not.toHaveBeenCalled()

      coins[1]!.value = 5n
      await expect(sweepLotusClaimBearer(params)).resolves.toMatchObject({
        status: 'swept',
        observedBalanceAtomic: LOTUS_MAX_MONEY,
        sweptAmountAtomic: LOTUS_MAX_MONEY - oneSweepFee,
      })
      expect(indexer.broadcast).toHaveBeenCalledTimes(1)
    })

    it('verifies Chronik checkpoint, filters immature coinbase, and signs/broadcasts a valid Lotus v7 transaction', async () => {
      const bearerDest = deriveClaimBearerDestination(
        fixedSeed16,
        'lotus-testnet',
      )
      const recipientDest = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-testnet',
      )
      if (
        bearerDest.family !== 'bitcoin' ||
        recipientDest.family !== 'bitcoin'
      ) {
        throw new Error('expected lotus destinations')
      }

      const mockIndexer = {
        blockHash: jest.fn(pinnedBlockHash),
        tipHeight: jest.fn(async () => 250),
        listUnspent: jest.fn(async (root: string) => {
          expect(root).toBe(bearerDest.branchRoot)
          return [
            {
              txid: '11'.repeat(32),
              outIdx: 0,
              value: 3_000_000n,
              height: 200,
              coinbase: false,
            },
            {
              txid: '22'.repeat(32),
              outIdx: 1,
              value: 2_000_000n,
              height: 120, // mature coinbase: 250 - 120 = 130 >= 100
              coinbase: true,
            },
            {
              txid: '33'.repeat(32),
              outIdx: 0,
              value: 50_000_000n,
              height: 210, // immature coinbase: 250 - 210 = 40 < 100 -> must be excluded
              coinbase: true,
            },
          ]
        }),
        broadcast: jest.fn(async () => undefined),
        feeRate: jest.fn(async () => ({
          ...LOTUS_TEST_FEE_RATE,
          height: 250,
        })),
      }

      const result = await sweepClaimBearer({
        family: 'bitcoin',
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        recipientAddress: recipientDest.address,
        indexer: mockIndexer,
      })

      expect(result.status).toBe('swept')
      if (result.status !== 'swept' || result.family !== 'bitcoin') {
        throw new Error('expected swept lotus result')
      }

      // Priced for this exact 2-in/1-out sweep at the rate the node reported.
      const expectedFee = keyhashPaymentFee(2, 1, LOTUS_TEST_FEE_RATE)
      expect(expectedFee).toBe(12_078n)
      expect(mockIndexer.feeRate).toHaveBeenCalledTimes(1)
      expect(result.inputCount).toBe(2)
      expect(result.observedBalanceAtomic).toBe(5_000_000n)
      expect(result.feeAtomic).toBe(expectedFee)
      expect(result.sweptAmountAtomic).toBe(5_000_000n - expectedFee)
      expect(mockIndexer.broadcast).toHaveBeenCalledTimes(1)
      expect(mockIndexer.broadcast).toHaveBeenCalledWith(
        result.rawTxHex,
        result.txid,
      )

      // Decode the raw Lotus v7 transaction via @frank/nakamoto/lotus and verify txid & recipient branch root
      const rawBytes = fromHex(result.rawTxHex)
      const decodedTx = decodeLotusTransaction(LOTUS_TESTNET, rawBytes)
      expect(decodedTx.inputs).toHaveLength(2)
      expect(decodedTx.outputs).toHaveLength(1)
      expect(decodedTx.outputs[0]?.value).toBe(5_000_000n - expectedFee)
      expect(toHex(decodedTx.outputs[0]!.branches[0]!)).toBe(
        recipientDest.branchRoot,
      )
      const ids = lotusTransactionIdentities(LOTUS_TESTNET, decodedTx)
      expect(toHex(ids.txid)).toBe(result.txid)
      // ChainID commits into TxID & Schnorr sighash, isolating testnet from regtest replay
      const regtestIds = lotusTransactionIdentities(LOTUS_REGTEST, decodedTx)
      expect(toHex(regtestIds.txid)).not.toBe(result.txid)
    })

    it('rejects mismatched Chronik block checkpoint, wrong-network recipient, empty UTXOs, and sub-dust sweeps', async () => {
      const recipientTestnet = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-testnet',
      )
      const recipientRegtest = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-regtest',
      )

      // Wrong checkpoint hash fails closed before querying UTXOs
      const listSpy = jest.fn(async () => [])
      await expect(
        sweepLotusClaimBearer({
          seedBytes: fixedSeed16,
          chainIdentifier: 'lotus-testnet',
          recipientAddress: recipientTestnet.address,
          indexer: {
            blockHash: async () => 'ff'.repeat(32),
            listUnspent: listSpy,
            broadcast: async () => undefined,
          },
        }),
      ).rejects.toThrow(ClaimSweepVerificationError)
      expect(listSpy).not.toHaveBeenCalled()

      // Regtest address on testnet fails closed
      await expect(
        sweepLotusClaimBearer({
          seedBytes: fixedSeed16,
          chainIdentifier: 'lotus-testnet',
          recipientAddress: recipientRegtest.address,
          indexer: {
            blockHash: pinnedBlockHash,
            listUnspent: async () => [],
            broadcast: async () => undefined,
          },
        }),
      ).rejects.toThrow()

      // Sub-dust balance returns below_fee_or_dust without broadcasting
      const broadcastSpy = jest.fn(async () => undefined)
      const subDust = await sweepLotusClaimBearer({
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        recipientAddress: recipientTestnet.address,
        indexer: {
          blockHash: pinnedBlockHash,
          listUnspent: async () => [
            {
              txid: '44'.repeat(32),
              outIdx: 0,
              value: 600n, // less than the network fee of its own sweep
              height: 10,
              coinbase: false,
            },
          ],
          broadcast: broadcastSpy,
          feeRate: async () => ({
            ...LOTUS_TEST_FEE_RATE,
            height: 10,
          }),
        },
      })
      expect(subDust.status).toBe('below_fee_or_dust')
      expect(broadcastSpy).not.toHaveBeenCalled()
    })

    it('sweeps unconfirmed mempool bearer UTXOs immediately before block confirmation', async () => {
      const bearerDest = deriveClaimBearerDestination(
        fixedSeed16,
        'lotus-testnet',
      )
      const recipientDest = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-testnet',
      )
      if (
        bearerDest.family !== 'bitcoin' ||
        recipientDest.family !== 'bitcoin'
      ) {
        throw new Error('expected lotus destinations')
      }

      const unconfirmedAmount = 16_000_000n // 16 tXPI
      const listMempoolOutputs = jest.fn(async (roots: readonly string[]) => {
        expect(roots).toEqual([bearerDest.branchRoot])
        return [
          {
            txid: 'aa'.repeat(32),
            outIdx: 0,
            value: unconfirmedAmount,
            height: -1,
            coinbase: false,
            spent: false,
            branchRoot: bearerDest.branchRoot,
          },
        ]
      })
      const broadcast = jest.fn(async () => undefined)
      const result = await sweepLotusClaimBearer({
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        recipientAddress: recipientDest.address,
        indexer: {
          blockHash: pinnedBlockHash,
          listUnspent: jest.fn(async () => []),
          listMempoolOutputs,
          broadcast,
          feeRate: async () => ({
            ...LOTUS_TEST_FEE_RATE,
            height: 250,
          }),
        },
      })

      expect(listMempoolOutputs).toHaveBeenCalledTimes(1)
      expect(result.status).toBe('swept')
      if (result.status !== 'swept') {
        throw new Error('expected swept lotus result')
      }
      const expectedFee = keyhashPaymentFee(1, 1, LOTUS_TEST_FEE_RATE)
      expect(result.inputCount).toBe(1)
      expect(result.observedBalanceAtomic).toBe(unconfirmedAmount)
      expect(result.feeAtomic).toBe(expectedFee)
      expect(result.sweptAmountAtomic).toBe(unconfirmedAmount - expectedFee)
      expect(broadcast).toHaveBeenCalledTimes(1)
      expect(broadcast).toHaveBeenCalledWith(result.rawTxHex, result.txid)

      const decodedTx = decodeLotusTransaction(
        LOTUS_TESTNET,
        fromHex(result.rawTxHex),
      )
      expect(decodedTx.inputs).toHaveLength(1)
      expect(decodedTx.outputs).toHaveLength(1)
      expect(decodedTx.outputs[0]?.value).toBe(unconfirmedAmount - expectedFee)
    })

    it('deduplicates outpoints present in both listUnspent and listMempoolOutputs and tolerates mempool lookup failures', async () => {
      const bearerDest = deriveClaimBearerDestination(
        fixedSeed16,
        'lotus-testnet',
      )
      const recipientDest = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-testnet',
      )
      if (
        bearerDest.family !== 'bitcoin' ||
        recipientDest.family !== 'bitcoin'
      ) {
        throw new Error('expected lotus destinations')
      }

      const sharedCoin = {
        txid: 'bb'.repeat(32),
        outIdx: 1,
        value: 16_000_000n,
        height: 250,
        coinbase: false,
      }
      const extraMempoolCoin = {
        txid: 'cc'.repeat(32),
        outIdx: 0,
        value: 4_000_000n,
        height: -1,
        coinbase: false,
        spent: false,
        branchRoot: bearerDest.branchRoot,
      }

      const broadcastDedup = jest.fn(async () => undefined)
      const dedupResult = await sweepLotusClaimBearer({
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        recipientAddress: recipientDest.address,
        indexer: {
          blockHash: pinnedBlockHash,
          listUnspent: async () => [sharedCoin],
          listMempoolOutputs: async () => [
            {
              ...sharedCoin,
              height: -1,
              spent: false,
              branchRoot: bearerDest.branchRoot,
            },
            extraMempoolCoin,
          ],
          broadcast: broadcastDedup,
          feeRate: async () => ({
            ...LOTUS_TEST_FEE_RATE,
            height: 250,
          }),
        },
      })

      expect(dedupResult.status).toBe('swept')
      if (dedupResult.status !== 'swept') {
        throw new Error('expected swept lotus result')
      }
      const expectedFee = keyhashPaymentFee(2, 1, LOTUS_TEST_FEE_RATE)
      expect(dedupResult.inputCount).toBe(2)
      expect(dedupResult.observedBalanceAtomic).toBe(20_000_000n)
      expect(dedupResult.sweptAmountAtomic).toBe(20_000_000n - expectedFee)
      expect(broadcastDedup).toHaveBeenCalledTimes(1)
      const decodedDedupTx = decodeLotusTransaction(
        LOTUS_TESTNET,
        fromHex(dedupResult.rawTxHex),
      )
      expect(decodedDedupTx.inputs).toHaveLength(2)

      // If listMempoolOutputs throws, confirmed coins still sweep cleanly.
      const broadcastFallback = jest.fn(async () => undefined)
      const fallbackResult = await sweepLotusClaimBearer({
        seedBytes: fixedSeed16,
        chainIdentifier: 'lotus-testnet',
        recipientAddress: recipientDest.address,
        indexer: {
          blockHash: pinnedBlockHash,
          listUnspent: async () => [sharedCoin],
          listMempoolOutputs: async () => {
            throw new Error('mempool query unsupported')
          },
          broadcast: broadcastFallback,
          feeRate: async () => ({
            ...LOTUS_TEST_FEE_RATE,
            height: 250,
          }),
        },
      })

      expect(fallbackResult.status).toBe('swept')
      expect(fallbackResult.inputCount).toBe(1)
      expect(fallbackResult.observedBalanceAtomic).toBe(16_000_000n)
      expect(broadcastFallback).toHaveBeenCalledTimes(1)
    })

    describe('network fee rate', () => {
      const recipient = deriveClaimBearerDestination(
        recipientSeed16,
        'lotus-testnet',
      )
      const coins = [
        {
          txid: '55'.repeat(32),
          outIdx: 0,
          value: 5_000_000n,
          height: 10,
          coinbase: false,
        },
      ]
      const sweep = (indexer: {
        broadcast: (raw: string) => Promise<void>
        feeRate?: () => Promise<LotusFeeRate | undefined>
      }) =>
        sweepLotusClaimBearer({
          seedBytes: fixedSeed16,
          chainIdentifier: 'lotus-testnet',
          recipientAddress: recipient.address,
          indexer: {
            blockHash: pinnedBlockHash,
            listUnspent: async () => coins,
            ...indexer,
          },
        })

      it('stops before pricing or sending when the confirmed coin view is on another chain', async () => {
        const chain = lotusChain('testnet')
        const bearer = deriveClaimBearerDestination(
          fixedSeed16,
          'lotus-testnet',
        )
        if (bearer.family !== 'bitcoin')
          throw new Error('expected a Lotus destination')
        const wrongChain = new Error(
          'Lotus Chronik confirmed index is on a different chain',
        )
        const indexer = {
          blockHash: pinnedBlockHash,
          readCoinSnapshot: jest.fn(async () => {
            throw wrongChain
          }),
          listUnspent: jest.fn(async () => coins),
          feeRate: jest.fn(async () => LOTUS_TEST_FEE_RATE),
          broadcast: jest.fn(async () => undefined),
        }

        await expect(
          sweepLotusClaimBearer({
            seedBytes: fixedSeed16,
            chainIdentifier: 'lotus-testnet',
            recipientAddress: recipient.address,
            indexer,
          }),
        ).rejects.toBe(wrongChain)
        expect(indexer.readCoinSnapshot).toHaveBeenCalledWith(
          bearer.branchRoot,
          {
            chainId: chain.chainId,
            genesis: chain.genesisHash,
          },
        )
        expect(indexer.listUnspent).not.toHaveBeenCalled()
        expect(indexer.feeRate).not.toHaveBeenCalled()
        expect(indexer.broadcast).not.toHaveBeenCalled()
      })

      it('is unavailable, signing nothing, when the node reports no rate', async () => {
        const broadcast = jest.fn(async () => undefined)
        await expect(
          sweep({ broadcast, feeRate: async () => undefined }),
        ).rejects.toThrow(LotusFeeUnavailableError)
        await expect(sweep({ broadcast })).rejects.toThrow(
          /did not report its fee/,
        )
        expect(broadcast).not.toHaveBeenCalled()
      })

      it('quotes again once when the node refuses the fee as too low, and pays the new fee', async () => {
        const increasedRate = {
          ...LOTUS_TEST_FEE_RATE,
          relayAtomsPerKcu: 16_000n,
          floorAtomsPerKcu: 4_000n,
        }
        const rates = [LOTUS_TEST_FEE_RATE, increasedRate]
        const feeRate = jest.fn(async () => ({
          ...(rates.shift() ?? increasedRate),
          height: 11,
        }))
        const sent: string[] = []
        const broadcast = jest.fn(async (raw: string) => {
          sent.push(raw)
          if (sent.length === 1) {
            throw new LotusBroadcastRefused(
              'Transaction rejected by mempool: indexed-fee-too-low, required=11840 paid=5920 rate=16000',
            )
          }
        })
        const result = await sweep({ broadcast, feeRate })
        expect(result.status).toBe('swept')
        const chain = lotusChain('testnet')
        const binding = { chainId: chain.chainId, genesis: chain.genesisHash }
        expect(feeRate.mock.calls).toEqual([[binding], [binding]])
        expect(broadcast).toHaveBeenCalledTimes(2)
        expect(result.feeAtomic).toBe(13_600n)
        expect(result.sweptAmountAtomic).toBe(5_000_000n - 13_600n)
        if (result.status === 'swept') expect(result.rawTxHex).toBe(sent[1])
      })

      it('says a fee refusal plainly when a fresh quote asks for no more, and does not loop', async () => {
        const feeRate = jest.fn(async () => ({
          ...LOTUS_TEST_FEE_RATE,
          height: 11,
        }))
        const broadcast = jest.fn(async () => {
          throw new LotusBroadcastRefused(
            'indexed-fee-too-low, required=11840 paid=5920 rate=16000',
          )
        })
        const failure = await sweep({ broadcast, feeRate }).catch(e => e)
        expect(failure).toBeInstanceOf(LotusBroadcastRefused)
        expect(failure.message).toMatch(/the network fee went up/)
        expect(failure.message).toMatch(/0\.01184 tXPI/)
        expect(failure.message).not.toMatch(/indexed-fee-too-low|rate=/)
        expect(broadcast).toHaveBeenCalledTimes(1)

        // Still refused after the one fresh quote: reported, never a third attempt.
        const increasedRate = {
          ...LOTUS_TEST_FEE_RATE,
          relayAtomsPerKcu: 16_000n,
          floorAtomsPerKcu: 4_000n,
        }
        const rising = [LOTUS_TEST_FEE_RATE, increasedRate]
        const always = jest.fn(async () => {
          throw new LotusBroadcastRefused('indexed-fee-too-low')
        })
        await expect(
          sweep({
            broadcast: always,
            feeRate: async () => ({
              ...(rising.shift() ?? increasedRate),
              height: 12,
            }),
          }),
        ).rejects.toThrow(/the network fee went up/)
        expect(always).toHaveBeenCalledTimes(2)
      })
    })
  })

  describe('EVM EIP-1559 sweep executor (sweepEvmClaimBearer & JSON-RPC transport)', () => {
    const monadGenesisProbe = getChainRegistryEntry(
      'monad-testnet',
    )!.identityProbes.find(p => p.kind === 'block-hash')!
    const monadGenesisHash =
      monadGenesisProbe.kind === 'block-hash' ? monadGenesisProbe.expected : ''

    it('verifies eth_chainId + genesis block hash and signs/broadcasts a Type-2 EIP-1559 sweep', async () => {
      const bearer = deriveClaimBearerAccount(fixedSeed16)
      const recipient = deriveClaimBearerAccount(recipientSeed16).evmAddress
      const fundedBalance = 80_000_000_000_000_000n // 0.08 MON
      let broadcastSerializedTx = ''

      const mockFetch = jest.fn(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          const req = JSON.parse(String(init?.body ?? '{}')) as {
            id: number
            method: string
            params: unknown[]
          }
          const respond = (result: unknown) =>
            ({
              ok: true,
              status: 200,
              json: async () => ({ jsonrpc: '2.0', id: req.id, result }),
            }) as Response

          switch (req.method) {
            case 'eth_chainId':
              return respond('0x279f') // 10143
            case 'eth_getBlockByNumber':
              if (req.params[0] === '0x0') {
                return respond({ hash: monadGenesisHash })
              }
              return respond({
                hash: '0x' + 'ab'.repeat(32),
                baseFeePerGas: '0x174876e800', // 100 gwei
              })
            case 'eth_getBalance':
              return respond('0x' + fundedBalance.toString(16))
            case 'eth_getTransactionCount':
              return respond('0x3')
            case 'eth_gasPrice':
              return respond('0x174876e800') // 100 gwei
            case 'eth_maxPriorityFeePerGas':
              return respond('0x77359400') // 2 gwei
            case 'eth_sendRawTransaction': {
              broadcastSerializedTx = String(req.params[0])
              const parsed = Transaction.from(broadcastSerializedTx)
              return respond(parsed.hash)
            }
            default:
              throw new Error(`Unexpected RPC method ${req.method}`)
          }
        },
      )

      const rpc = createJsonRpcEvmClaimSweepTransport({
        rpcUrl:
          'https://relay.rapture.im/api/v1/chain-rpc/monad-testnet/json-rpc',
        fetch: mockFetch as unknown as typeof fetch,
      })

      const result = await sweepClaimBearer({
        family: 'evm',
        seedBytes: fixedSeed16,
        chainIdentifier: 'monad-testnet',
        recipientAddress: recipient,
        rpc,
      })

      expect(result.status).toBe('swept')
      if (result.status !== 'swept' || result.family !== 'evm') {
        throw new Error('expected swept evm result')
      }

      // baseFee 100 gwei * 2 + 2 gwei priority = 202 gwei maxFeePerGas
      const expectedMaxFeePerGas = 202_000_000_000n
      const expectedFee = 21_000n * expectedMaxFeePerGas
      expect(result.feeAtomic).toBe(expectedFee)
      expect(result.sweptAmountAtomic).toBe(fundedBalance - expectedFee)
      expect(result.nonce).toBe(3)

      const decodedTx = Transaction.from(broadcastSerializedTx)
      expect(decodedTx.type).toBe(2)
      expect(decodedTx.chainId).toBe(10143n)
      expect(decodedTx.from).toBe(bearer.evmAddress)
      expect(decodedTx.to).toBe(recipient)
      expect(decodedTx.value).toBe(fundedBalance - expectedFee)
      expect(decodedTx.nonce).toBe(3)
    })

    it('rejects matching numeric chainId when genesis block hash does not match registry probe', async () => {
      const recipient = deriveClaimBearerAccount(recipientSeed16).evmAddress
      const sendSpy = jest.fn()

      await expect(
        sweepEvmClaimBearer({
          seedBytes: fixedSeed16,
          chainIdentifier: 'monad-testnet',
          recipientAddress: recipient,
          rpc: {
            getChainId: async () => 10143n,
            getBlockByNumber: async () => ({ hash: '0x' + '00'.repeat(32) }),
            getBalance: async () => 100_000_000_000_000_000n,
            getPendingNonce: async () => 0,
            getFeeEstimate: async () => ({
              maxFeePerGasWei: 100_000_000_000n,
              maxPriorityFeePerGasWei: 2_000_000_000n,
            }),
            sendRawTransaction: sendSpy,
          },
        }),
      ).rejects.toThrow(ClaimSweepVerificationError)
      expect(sendSpy).not.toHaveBeenCalled()
    })
  })
})
