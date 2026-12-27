import { ed25519 } from '@noble/curves/ed25519'
import {
  DOMAIN_PURPOSES,
  DERIVATION_REGISTRY_ID,
  type DomainRoot,
} from '@frank/domain-roots'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import * as chainAdapterModule from '@frank/wallet/chain/chain-adapter'
import type { ChainWallet } from '@frank/wallet/chain/chain-adapter'
import type { AccountCustody, CustodySnapshot, PublicAccount } from './custody'
import {
  createAccountSession,
  resetAccountStorage,
  type RuntimeWallet,
} from './session'

function makeRoots(): DomainRoot[] {
  return DOMAIN_PURPOSES.map((purpose, idx) => ({
    registry: DERIVATION_REGISTRY_ID,
    purpose,
    bytes: new Uint8Array(32).fill(idx + 1),
  }))
}

function makeFixture(options?: {
  verifyPasskeyUnlock?: () => Promise<void>
  closeSecondaryWallets?: () => Promise<void>
}) {
  const roots = makeRoots()
  const authRoot = roots.find(
    (r): r is DomainRoot<'identity-authentication'> =>
      r.purpose === 'identity-authentication',
  )!
  const identity = MonadIdentity.fromDomainRoot(authRoot)
  const account: PublicAccount = {
    descriptor: 'frank-test-descriptor',
    displayName: 'Alice',
    receipt: {
      operationId: 'op-1',
      context: {
        accountId: 'acct-1',
        custodyEpoch: 1,
        recoveryFormat: 'frank-codex32-v1',
      },
    },
  } as unknown as PublicAccount

  const snapshot: CustodySnapshot = {
    revision: 1,
    active: account,
    pending: null,
  }

  const custody: jest.Mocked<AccountCustody> = {
    snapshot: jest.fn(async () => snapshot),
    openActive: jest.fn(async () => ({
      account,
      takeRoots: () => makeRoots(),
      takeBip39Seed: () => new Uint8Array(64).fill(9),
      close: jest.fn(),
    })),
    openPending: jest.fn(async () => []),
    openPendingBip39Seed: jest.fn(async () => new Uint8Array(64)),
    reconcile: jest.fn(async () => 'ready' as const),
    stage: jest.fn(async () => snapshot),
    activate: jest.fn(async () => snapshot),
    cancel: jest.fn(async () => snapshot),
    exportAccountRoot: jest.fn(async () => ({ account, accountRoot: null })),
    getNostrPublicKey: jest.fn(async () => '00'.repeat(32)),
    signNostrEvent: jest.fn(async () => '00'.repeat(64)),
    close: jest.fn(),
  } as unknown as jest.Mocked<AccountCustody>

  const walletClose = jest.fn(async () => undefined)
  const runtimeWallet: RuntimeWallet = {
    identity,
    chainIdentifier: 'monad-testnet',
    getReceiveAddress: async () => '0x0000000000000000000000000000000000000001',
    close: walletClose,
  } as unknown as RuntimeWallet

  let invalidateCb: (() => void) | undefined
  let foregroundCb: (() => void) | undefined
  let teardownCb: (() => void) | undefined
  const unlisten = jest.fn()

  const closeSecondaryWallets =
    options?.closeSecondaryWallets ?? jest.fn(async () => undefined)

  const session = createAccountSession({
    open: async () => custody,
    createWallet: async () => runtimeWallet,
    listen(invalidate, foreground, teardown) {
      invalidateCb = invalidate
      foregroundCb = foreground
      teardownCb = teardown
      return unlisten
    },
    closeSecondaryWallets,
    verifyPasskeyUnlock: options?.verifyPasskeyUnlock,
  })

  return {
    session,
    custody,
    walletClose,
    closeSecondaryWallets,
    unlisten,
    triggerInvalidate: () => invalidateCb?.(),
    triggerForeground: () => foregroundCb?.(),
    triggerTeardown: () => teardownCb?.(),
  }
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, String(value))
    },
  }
}

describe('accountSession custody hardening (lock, unlock, pagehide, zeroing)', () => {
  const originalLocalStorage = globalThis.localStorage

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: makeMemoryStorage(),
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: originalLocalStorage,
    })
  })

  it('lock() zeroes Solana dApp signer secretKey, closes secondary wallets, and blocks background auto-reopen until unlock()', async () => {
    const f = makeFixture({ verifyPasskeyUnlock: async () => undefined })
    await f.session.initialize()
    expect(f.session.state.status).toBe('ready')
    expect(f.session.state.locked).toBe(false)

    // Spy on getSolanaSigner with a backing Uint8Array secretKey so we can verify in-place zeroing
    const origGetSolanaSigner = f.session.getSolanaSigner.bind(f.session)
    let capturedSecretKey: Uint8Array | undefined
    jest.spyOn(f.session, 'getSolanaSigner').mockImplementation(async () => {
      const kp = await origGetSolanaSigner()
      const secretBuf = new Uint8Array(kp.secretKey)
      capturedSecretKey = secretBuf
      Object.defineProperty(kp, 'secretKey', {
        configurable: true,
        value: secretBuf,
      })
      return kp
    })

    const dappSigner = await f.session.createDappSolanaSigner()
    expect(capturedSecretKey).toBeInstanceOf(Uint8Array)
    expect(capturedSecretKey!.some(b => b !== 0)).toBe(true)

    // Lock the session
    await f.session.lock()
    expect(f.session.state.locked).toBe(true)
    expect(f.session.state.status).toBe('locked')
    expect(capturedSecretKey!.every(b => b === 0)).toBe(true)
    expect(f.walletClose).toHaveBeenCalled()
    expect(f.closeSecondaryWallets).toHaveBeenCalled()
    expect(f.custody.close).toHaveBeenCalled()

    // Signing after lock must be refused
    await expect(
      dappSigner.signMessage(new Uint8Array([1, 2, 3])),
    ).rejects.toThrow()

    // Foreground / invalidate events must NOT silently unlock a locked session
    f.triggerForeground()
    f.triggerInvalidate()
    await Promise.resolve()
    expect(f.session.state.locked).toBe(true)
    expect(f.session.state.status).toBe('locked')

    // Unlock re-opens cleanly to ready
    await f.session.unlock()
    expect(f.session.state.locked).toBe(false)
    expect(f.session.state.status).toBe('ready')
  })

  it('unlock() keeps session locked if Passkey verification fails/cancels', async () => {
    const verifyPasskeyUnlock = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('cancelled'))
      .mockResolvedValueOnce(undefined)
    const f = makeFixture({ verifyPasskeyUnlock })
    await f.session.initialize()
    await f.session.lock()
    expect(f.session.state.locked).toBe(true)

    await expect(f.session.unlock()).rejects.toThrow('cancelled')
    expect(f.session.state.locked).toBe(true)
    expect(f.session.state.status).toBe('locked')

    await f.session.unlock()
    expect(f.session.state.locked).toBe(false)
    expect(f.session.state.status).toBe('ready')
  })

  it('teardown (pagehide/beforeunload) closes session and zeroes active Solana signer secretKey synchronously', async () => {
    const f = makeFixture()
    await f.session.initialize()

    const origGetSolanaSigner = f.session.getSolanaSigner.bind(f.session)
    let capturedSecretKey: Uint8Array | undefined
    jest.spyOn(f.session, 'getSolanaSigner').mockImplementation(async () => {
      const kp = await origGetSolanaSigner()
      const secretBuf = new Uint8Array(kp.secretKey)
      capturedSecretKey = secretBuf
      Object.defineProperty(kp, 'secretKey', {
        configurable: true,
        value: secretBuf,
      })
      return kp
    })

    await f.session.createDappSolanaSigner()
    expect(capturedSecretKey!.some(b => b !== 0)).toBe(true)

    // Synchronous teardown callback (wired to pagehide/beforeunload)
    f.triggerTeardown()
    // Secret must be zeroed immediately without waiting for async promises
    expect(capturedSecretKey!.every(b => b === 0)).toBe(true)
    expect(f.session.state.status).toBe('locked')
    expect(f.unlisten).toHaveBeenCalled()
  })

  it('getCurvePublicKey("ed25519") zeroes ephemeral Solana Keypair secretKey in finally', async () => {
    const f = makeFixture()
    await f.session.initialize()

    const origGetSolanaSigner = f.session.getSolanaSigner.bind(f.session)
    let capturedSecretKey: Uint8Array | undefined
    jest.spyOn(f.session, 'getSolanaSigner').mockImplementation(async () => {
      const kp = await origGetSolanaSigner()
      const secretBuf = new Uint8Array(kp.secretKey)
      capturedSecretKey = secretBuf
      Object.defineProperty(kp, 'secretKey', {
        configurable: true,
        value: secretBuf,
      })
      return kp
    })

    const pub = await f.session.getCurvePublicKey('ed25519')
    expect(pub.length).toBe(32)
    expect(capturedSecretKey).toBeInstanceOf(Uint8Array)
    expect(capturedSecretKey!.every(b => b === 0)).toBe(true)
  })

  it('resetAccountStorage() cleans Rapture-owned localStorage metadata keys', async () => {
    localStorage.setItem('frank.passkey-prf.vaults.v2', '{"vaults":[]}')
    localStorage.setItem('rapture.desktop-keyring.vaults.v1', '{"vaults":[]}')
    localStorage.setItem('rapture.identity-profiles.v1', '[]')
    localStorage.setItem('identity-profiles', '[]')
    localStorage.setItem('frank:backed-up-accounts', '["acct-1"]')
    localStorage.setItem('backup-status', 'true')
    localStorage.setItem('rapture.autoLockMinutes.v1', '5')
    localStorage.setItem(
      'frank:lotus-wallet:v2:lotus-testnet:abcd:txpi1test',
      '{}',
    )
    localStorage.setItem('unrelated-app-key', 'keep-me')

    await resetAccountStorage()

    expect(localStorage.getItem('frank.passkey-prf.vaults.v2')).toBeNull()
    expect(localStorage.getItem('rapture.desktop-keyring.vaults.v1')).toBeNull()
    expect(localStorage.getItem('rapture.identity-profiles.v1')).toBeNull()
    expect(localStorage.getItem('identity-profiles')).toBeNull()
    expect(localStorage.getItem('frank:backed-up-accounts')).toBeNull()
    expect(localStorage.getItem('backup-status')).toBeNull()
    expect(localStorage.getItem('rapture.autoLockMinutes.v1')).toBeNull()
    expect(
      localStorage.getItem(
        'frank:lotus-wallet:v2:lotus-testnet:abcd:txpi1test',
      ),
    ).toBeNull()
    expect(localStorage.getItem('unrelated-app-key')).toBe('keep-me')
  })

  it('createDappSolanaSigner().signMessage() preserves live signer across consecutive calls and zeroes only on lock()', async () => {
    const f = makeFixture()
    await f.session.initialize()

    const origGetSolanaSigner = f.session.getSolanaSigner.bind(f.session)
    let capturedSecretKey: Uint8Array | undefined
    let capturedPubKeyBytes: Uint8Array | undefined
    jest.spyOn(f.session, 'getSolanaSigner').mockImplementation(async () => {
      const kp = await origGetSolanaSigner()
      const secretBuf = new Uint8Array(kp.secretKey)
      capturedSecretKey = secretBuf
      capturedPubKeyBytes = new Uint8Array(kp.publicKey.toBytes())
      Object.defineProperty(kp, 'secretKey', {
        configurable: true,
        value: secretBuf,
      })
      return kp
    })

    const dappSigner = await f.session.createDappSolanaSigner()
    const msg1 = new Uint8Array([1, 2, 3, 4])
    const msg2 = new Uint8Array([5, 6, 7, 8])

    const sig1 = await dappSigner.signMessage(msg1)
    expect(capturedSecretKey!.some(b => b !== 0)).toBe(true)
    expect(ed25519.verify(sig1, msg1, capturedPubKeyBytes!)).toBe(true)

    const sig2 = await dappSigner.signMessage(msg2)
    expect(capturedSecretKey!.some(b => b !== 0)).toBe(true)
    expect(ed25519.verify(sig2, msg2, capturedPubKeyBytes!)).toBe(true)

    await f.session.lock()
    expect(capturedSecretKey!.every(b => b === 0)).toBe(true)
  })

  it('release() closes cached stampWalletCache handles on lock()', async () => {
    const f = makeFixture()
    await f.session.initialize()
    const stampClose = jest.fn()
    const fakeStampWallet = {
      chainId: 'monad-testnet',
      address: '0x0000000000000000000000000000000000000001',
      setReceiveAddressProvider: jest.fn(),
      close: stampClose,
    } as unknown as ChainWallet
    const spy = jest
      .spyOn(chainAdapterModule, 'createChainAdapter')
      .mockReturnValue({
        createWallet: jest.fn(async () => fakeStampWallet),
      } as unknown as ReturnType<typeof chainAdapterModule.createChainAdapter>)

    try {
      const cached = await f.session.getStampWallet('monad-testnet')
      expect(cached).toBe(fakeStampWallet)
      expect(f.session.peekStampWallet('monad-testnet')).toBe(fakeStampWallet)

      await f.session.lock()
      expect(stampClose).toHaveBeenCalledTimes(1)
      expect(f.session.peekStampWallet('monad-testnet')).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })
})
