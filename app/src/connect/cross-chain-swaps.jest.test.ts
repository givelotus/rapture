import { secp256k1 } from '@noble/curves/secp256k1'
import {
  ADAPTOR_RPC_METHODS,
  CROSS_CHAIN_RPC_METHODS,
  HTLC_MIN_TIMELOCK_MARGIN_SECONDS,
  JSON_RPC_ERROR_CODES,
  LOTUS_CONNECT_PROTOCOL,
  SESSION_ALLOWANCE_RPC_METHODS,
  assertSafeHtlcTimelock,
  computeSha256Hex,
  createRaptureCrossChainRpcHandler,
  verifyHtlcPreimage,
  type MultiChainAccount,
  type RaptureSwapCapabilities,
} from './cross-chain-swaps'
import { MarketSessionAllowanceStore } from './market-session-allowance'

const NOW_UNIX = 1_750_000_000
const PUBKEY_A = '02' + '11'.repeat(32)
const PUBKEY_B = '03' + '22'.repeat(32)

const NATIVE_UTXO_ACCOUNTS: readonly MultiChainAccount[] = [
  {
    chain: 'lotus',
    caip2: 'bip122:00000003bcd153666757a5cfe795200b',
    address: 'txpi1qexamplelotusaddress',
    publicKeyHex: PUBKEY_A,
    walletName: 'rapture',
    chainIdentifier: 'lotus-testnet',
  },
  {
    chain: 'bitcoin',
    caip2: 'bip122:000000000933ea01ad0ee984209779ba',
    address: 'tb1qexamplebtcaddress',
    publicKeyHex: PUBKEY_A,
    walletName: 'rapture',
    chainIdentifier: 'btc-testnet',
  },
  {
    chain: 'bitcoincash',
    caip2: 'bip122:00000000000e38fef93ed9582a7df438',
    address: 'bchtest:qexamplebchaddress',
    publicKeyHex: PUBKEY_A,
    walletName: 'rapture',
    chainIdentifier: 'bch-testnet',
  },
  {
    chain: 'ecash',
    caip2: 'bip122:00000000062c7f32591d883c99fc89eb',
    address: 'ectest:qexamplexecaddress',
    publicKeyHex: PUBKEY_A,
    walletName: 'rapture',
    chainIdentifier: 'xec-testnet',
  },
  {
    chain: 'dogecoin',
    caip2: 'bip122:bb0a78264637406b6360aad926284d54',
    address: 'nExampleDogeAddress',
    publicKeyHex: PUBKEY_A,
    walletName: 'rapture',
    chainIdentifier: 'doge-testnet',
  },
]

function makeMockCapabilities(): RaptureSwapCapabilities {
  return {
    getUtxoAccounts: () => NATIVE_UTXO_ACCOUNTS,
    deriveSwapSecret: (swapId, purpose) => {
      const hex = computeSha256Hex(
        Buffer.from(`${purpose}:${swapId}`, 'utf8').toString('hex'),
      )
      return Uint8Array.from(Buffer.from(hex, 'hex'))
    },
    htlcCreateLock: params => ({
      swapId: params.terms.swapId,
      chain: params.terms.chain,
      caip2: params.terms.caip2,
      txid: 'aa'.repeat(32),
      lockId: `${params.terms.chain}:lock-1`,
      hashLockHex: params.terms.hashLockHex,
      refundTimeUnix: params.terms.refundTimeUnix,
      amountAtoms: params.terms.amountAtoms,
      broadcasted: params.broadcast ?? true,
    }),
    htlcClaim: params => ({
      swapId: params.swapId,
      chain: params.chain,
      caip2: params.caip2,
      txid: 'bb'.repeat(32),
      lockId: params.lockId,
      preimageHex: params.preimageHex,
      hashLockHex: params.hashLockHex,
      broadcasted: params.broadcast ?? true,
    }),
    htlcRefund: params => ({
      swapId: params.swapId,
      chain: params.chain,
      caip2: params.caip2,
      txid: 'cc'.repeat(32),
      lockId: params.lockId,
      refundedAtUnix: NOW_UNIX + 30_000,
      broadcasted: params.broadcast ?? true,
    }),
    htlcGetStatus: params => ({
      swapId: params.swapId,
      chain: params.chain,
      caip2: params.caip2,
      lockId: params.lockId,
      state: 'open',
      confirmations: 2,
      txid: 'aa'.repeat(32),
    }),
    adaptorPreSign: params => ({
      swapId: params.swapId,
      chain: params.chain,
      caip2: params.caip2,
      preSignatureHex: 'dd'.repeat(64),
      adaptorPointHex: params.adaptorPointHex,
    }),
    adaptorComplete: params => ({
      swapId: params.swapId,
      chain: params.chain,
      caip2: params.caip2,
      signatureHex: 'ee'.repeat(64),
    }),
    adaptorExtractSecret: params => ({
      swapId: params.swapId,
      adaptorSecretHex: '33'.repeat(32),
    }),
  }
}

describe('createRaptureCrossChainRpcHandler', () => {
  it('returns all 5 native UTXO accounts and cleanly omits evm/solana for external fallback', async () => {
    const handler = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      nowUnix: () => NOW_UNIX,
    })

    const allResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'req-accounts-all',
      method: CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS,
      params: {},
    })
    expect(allResp.error).toBeUndefined()
    const allResult = allResp.result as {
      accounts: MultiChainAccount[]
      externalFallbackChains?: string[]
    }
    expect(allResult.accounts.map(a => a.chain)).toEqual([
      'lotus',
      'bitcoin',
      'bitcoincash',
      'ecash',
      'dogecoin',
    ])
    expect(allResult.externalFallbackChains).toBeUndefined()

    // Requesting lotus + evm + solana returns only lotus and flags evm/solana for external fallback
    const mixedResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'req-accounts-mixed',
      method: CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS,
      params: { chains: ['lotus', 'bitcoin', 'evm', 'solana'] },
    })
    expect(mixedResp.error).toBeUndefined()
    const mixedResult = mixedResp.result as {
      accounts: MultiChainAccount[]
      externalFallbackChains?: string[]
    }
    expect(mixedResult.accounts.map(a => a.chain)).toEqual(['lotus', 'bitcoin'])
    expect(mixedResult.externalFallbackChains).toEqual(['evm', 'solana'])
  })

  it('signals clean METHOD_NOT_FOUND (-32601 / V2_1_UNSUPPORTED) fallback when HTLC or adaptor targets evm/solana', async () => {
    const handler = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      nowUnix: () => NOW_UNIX,
    })

    const evmResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'req-evm-fallback',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS,
      params: {
        swapId: 'swap-evm-1',
        chain: 'evm',
        caip2: 'eip155:84532',
        lockId: '0x1234',
      },
    })
    expect(evmResp.error?.code).toBe(JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND)
    expect(evmResp.error?.message).toContain('MetaMask')

    const solResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'req-sol-fallback',
      method: ADAPTOR_RPC_METHODS.ADAPTOR_PRE_SIGN,
      params: {
        swapId: 'swap-sol-1',
        chain: 'solana',
        caip2: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
        sighashHex: '44'.repeat(32),
        adaptorPointHex: PUBKEY_A,
      },
    })
    expect(solResp.error?.code).toBe(JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND)
    expect(solResp.error?.message).toContain('Phantom')
  })

  it('prepares deterministic & persisted SHA-256 HTLC secrets across reloads', async () => {
    const backing = new Map<string, string>()
    const secretStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v)
      },
    }

    const handler1 = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      secretStorage,
      nowUnix: () => NOW_UNIX,
    })
    const prep1 = await handler1.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'prep-1',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET,
      params: { swapId: 'swap-deterministic-1', exportPreimage: true },
    })
    expect(prep1.error).toBeUndefined()
    const r1 = prep1.result as {
      swapId: string
      hashLockHex: string
      preimageHex: string
      algorithm: string
    }
    expect(r1.algorithm).toBe('sha256')
    expect(verifyHtlcPreimage(r1.preimageHex, r1.hashLockHex)).toBe(true)

    // Reload handler with same storage and no exportPreimage
    const handler2 = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      secretStorage,
      nowUnix: () => NOW_UNIX,
    })
    const prep2 = await handler2.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'prep-2',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET,
      params: { swapId: 'swap-deterministic-1' },
    })
    const r2 = prep2.result as {
      hashLockHex: string
      preimageHex?: string
    }
    expect(r2.hashLockHex).toBe(r1.hashLockHex)
    expect(r2.preimageHex).toBeUndefined()
  })

  it('strictly enforces T_A >= T_B + 14_400 (4h) timelock safety margin on lotus_htlcCreateLock', async () => {
    const handler = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      nowUnix: () => NOW_UNIX,
    })
    const T_B = NOW_UNIX + 7_200 // 2h from now
    const hashLockHex = computeSha256Hex('ab'.repeat(32))

    // Unsafe: T_A = T_B + 14_399 (1 second short of 4h margin)
    const unsafeResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'lock-unsafe',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK,
      params: {
        terms: {
          swapId: 'swap-timelock-1',
          chain: 'lotus',
          caip2: 'bip122:00000003bcd153666757a5cfe795200b',
          hashLockHex,
          amountAtoms: '100000000',
          senderAddress: 'txpi1sender',
          recipientAddress: 'txpi1recipient',
          senderPubkeyHex: PUBKEY_A,
          recipientPubkeyHex: PUBKEY_B,
          refundTimeUnix: T_B + HTLC_MIN_TIMELOCK_MARGIN_SECONDS - 1,
          counterpartyRefundTimeUnix: T_B,
        },
      },
    })
    expect(unsafeResp.error?.code).toBe(
      JSON_RPC_ERROR_CODES.INVALID_TIMELOCK_MARGIN,
    )

    // Safe: T_A = T_B + 14_400 (exact 4h margin)
    const safeResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'lock-safe',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK,
      params: {
        terms: {
          swapId: 'swap-timelock-1',
          chain: 'lotus',
          caip2: 'bip122:00000003bcd153666757a5cfe795200b',
          hashLockHex,
          amountAtoms: '100000000',
          senderAddress: 'txpi1sender',
          recipientAddress: 'txpi1recipient',
          senderPubkeyHex: PUBKEY_A,
          recipientPubkeyHex: PUBKEY_B,
          refundTimeUnix: T_B + HTLC_MIN_TIMELOCK_MARGIN_SECONDS,
          counterpartyRefundTimeUnix: T_B,
        },
      },
    })
    expect(safeResp.error).toBeUndefined()
    expect(safeResp.result).toMatchObject({
      swapId: 'swap-timelock-1',
      chain: 'lotus',
      txid: 'aa'.repeat(32),
    })

    expect(() =>
      assertSafeHtlcTimelock({
        refundTimeUnix: NOW_UNIX - 1,
        nowUnix: NOW_UNIX,
      }),
    ).toThrow(/future/)
  })

  it('verifies SHA-256 preimage before lotus_htlcClaim and executes refund/status', async () => {
    const handler = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      nowUnix: () => NOW_UNIX,
    })
    const preimageHex = 'cd'.repeat(32)
    const hashLockHex = computeSha256Hex(preimageHex)

    const badClaim = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'claim-bad',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM,
      params: {
        swapId: 'swap-claim-1',
        chain: 'bitcoin',
        caip2: 'bip122:000000000933ea01ad0ee984209779ba',
        lockId: 'bitcoin:lock-1',
        hashLockHex,
        preimageHex: 'ef'.repeat(32),
      },
    })
    expect(badClaim.error?.code).toBe(JSON_RPC_ERROR_CODES.INVALID_PREIMAGE)

    const okClaim = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'claim-ok',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM,
      params: {
        swapId: 'swap-claim-1',
        chain: 'bitcoin',
        caip2: 'bip122:000000000933ea01ad0ee984209779ba',
        lockId: 'bitcoin:lock-1',
        hashLockHex,
        preimageHex,
      },
    })
    expect(okClaim.error).toBeUndefined()
    expect(okClaim.result).toMatchObject({ txid: 'bb'.repeat(32) })

    const refundResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'refund-ok',
      method: CROSS_CHAIN_RPC_METHODS.HTLC_REFUND,
      params: {
        swapId: 'swap-claim-1',
        chain: 'dogecoin',
        caip2: 'bip122:bb0a78264637406b6360aad926284d54',
        lockId: 'dogecoin:lock-1',
      },
    })
    expect(refundResp.error).toBeUndefined()
    expect(refundResp.result).toMatchObject({ txid: 'cc'.repeat(32) })
  })

  it('supports adaptor point preparation, preSign, complete (with tG === T check), and extractSecret', async () => {
    const handler = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      nowUnix: () => NOW_UNIX,
    })

    const pointResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'adaptor-prep',
      method: ADAPTOR_RPC_METHODS.ADAPTOR_PREPARE_POINT,
      params: { swapId: 'swap-adaptor-1', exportSecret: true },
    })
    expect(pointResp.error).toBeUndefined()
    const { adaptorPointHex, adaptorSecretHex } = pointResp.result as {
      adaptorPointHex: string
      adaptorSecretHex: string
    }
    const recomputedPoint = Buffer.from(
      secp256k1.getPublicKey(Buffer.from(adaptorSecretHex, 'hex'), true),
    ).toString('hex')
    expect(adaptorPointHex).toBe(recomputedPoint)

    const preSignResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'adaptor-presign',
      method: ADAPTOR_RPC_METHODS.ADAPTOR_PRE_SIGN,
      params: {
        swapId: 'swap-adaptor-1',
        chain: 'bitcoincash',
        caip2: 'bip122:00000000000e38fef93ed9582a7df438',
        sighashHex: '77'.repeat(32),
        adaptorPointHex,
      },
    })
    expect(preSignResp.error).toBeUndefined()

    // Mismatched secret rejected
    const badComplete = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'adaptor-complete-bad',
      method: ADAPTOR_RPC_METHODS.ADAPTOR_COMPLETE,
      params: {
        swapId: 'swap-adaptor-1',
        chain: 'bitcoincash',
        caip2: 'bip122:00000000000e38fef93ed9582a7df438',
        preSignatureHex: 'dd'.repeat(64),
        adaptorSecretHex: '01'.repeat(32),
        adaptorPointHex,
      },
    })
    expect(badComplete.error?.code).toBe(JSON_RPC_ERROR_CODES.INVALID_PREIMAGE)

    // Matching secret succeeds
    const okComplete = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'adaptor-complete-ok',
      method: ADAPTOR_RPC_METHODS.ADAPTOR_COMPLETE,
      params: {
        swapId: 'swap-adaptor-1',
        chain: 'bitcoincash',
        caip2: 'bip122:00000000000e38fef93ed9582a7df438',
        preSignatureHex: 'dd'.repeat(64),
        adaptorSecretHex,
        adaptorPointHex,
      },
    })
    expect(okComplete.error).toBeUndefined()

    const extractResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'adaptor-extract',
      method: ADAPTOR_RPC_METHODS.ADAPTOR_EXTRACT_SECRET,
      params: {
        swapId: 'swap-adaptor-1',
        preSignatureHex: 'dd'.repeat(64),
        completedSignatureHex: 'ee'.repeat(64),
      },
    })
    expect(extractResp.error).toBeUndefined()
    expect(extractResp.result).toMatchObject({
      adaptorSecretHex: '33'.repeat(32),
    })
  })

  it('routes contract-root-scoped SessionAllowance RPCs when configured', async () => {
    const allowanceStore = new MarketSessionAllowanceStore()
    const handler = createRaptureCrossChainRpcHandler(makeMockCapabilities(), {
      verifiedOrigin: 'https://padmaswap.lotus.net',
      allowanceStore,
      nowUnix: () => NOW_UNIX,
    })

    const grantResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'sa-1',
      method: SESSION_ALLOWANCE_RPC_METHODS.REQUEST_SESSION_ALLOWANCE,
      params: {
        allowedContractRoots: ['11'.repeat(32)],
        allowedMethods: ['swap'],
        maxPerCallAtoms: '5000000',
        maxTotalAtoms: '20000000',
        expiresAt: Date.now() + 3_600_000,
      },
    })
    expect(grantResp.error).toBeUndefined()
    expect(grantResp.result).toMatchObject({
      active: true,
      origin: 'https://padmaswap.lotus.net',
      remainingAtoms: '20000000',
    })

    const statusResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'sa-2',
      method: SESSION_ALLOWANCE_RPC_METHODS.GET_SESSION_ALLOWANCE_STATUS,
      params: {},
    })
    expect(statusResp.error).toBeUndefined()
    expect(statusResp.result).toMatchObject({ active: true })

    const revokeResp = await handler.handleRpcRequest({
      protocol: LOTUS_CONNECT_PROTOCOL,
      id: 'sa-3',
      method: SESSION_ALLOWANCE_RPC_METHODS.REVOKE_SESSION_ALLOWANCE,
      params: {},
    })
    expect(revokeResp.error).toBeUndefined()
    expect(revokeResp.result).toEqual({
      revoked: true,
      origin: 'https://padmaswap.lotus.net',
    })
  })
})
