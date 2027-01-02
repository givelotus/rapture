/** @jest-environment node */
import { webcrypto } from 'crypto'
import { IDBFactory } from 'fake-indexeddb'
import { Mnemonic, getBytes } from 'ethers'
import { beginCodex32Signup } from '@frank/account-recovery'
import {
  DOMAIN_PURPOSES,
  deriveDomainRoot,
  type DomainRoot,
} from '@frank/domain-roots'
import { deriveIdentityRoot } from '@frank/domain-roots/identity-slots'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import type {
  MonadRootBundle,
  NativeWalletHandle,
  RelayUtxoChain,
} from '@frank/wallet/chain/active-chain'
import type { HistoricalBip39Seed } from '@frank/wallet/evm-wallet-material'
import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import { stealthParentSecret } from '@frank/cashweb/relay/stealth-parent'
import {
  decodeLotusTransaction,
  verifyLotusSignature,
} from '@frank/nakamoto/lotus'
import {
  privateKeyFromBytes,
  publicFromPrivate,
  verifyEcdsa,
} from '@frank/nakamoto'
import { toHex } from '@frank/codec'
import {
  fromHex,
  identityLotusAddress,
  lotusChain,
  lotusKeyhashDestination,
  lotusXOnlyKey,
} from '@frank/wallet/lotus/network'
import type {
  LotusIndexedCoin,
  LotusIndexer,
} from '@frank/wallet/lotus/chronik'
import { LotusStampPayer } from '@frank/wallet/lotus/stamp-payer'
import { LotusWallet, memoryLotusWalletStore } from '@frank/wallet/lotus/wallet'
import type { UtxoStealthCustody } from '@frank/wallet/utxo-stealth'
import {
  CustodyError,
  openAccountCustody,
  verifySignedNostrEvent,
  type AccountCustody,
} from './index'
import { createAccountSession, type RuntimeWallet } from '../session'

const opened: AccountCustody[] = []

async function stageAndActivateCodex32(
  custody: AccountCustody,
  fillByte: number,
): Promise<Uint8Array> {
  const ceremony = beginCodex32Signup({
    threshold: 2,
    identifier: 'frnk',
    indices: ['q', 'p'],
    randomBytes: length => new Uint8Array(length).fill(fillByte),
  })
  const recovered = ceremony.confirmWithMetadata(ceremony.shares)
  const masterRoot = Uint8Array.from(recovered.accountRoot)
  const expectedActive = { revision: 0, accountId: null }
  await custody.stage({
    attemptId: `attempt-codex32-${fillByte}`,
    accountId: `account-codex32-${fillByte}`,
    expectedActive,
    displayName: 'Primary',
    custodyEpoch: 1,
    metadata: recovered.metadata,
    accountRoot: recovered.accountRoot,
  })
  await custody.activate(`attempt-codex32-${fillByte}`, expectedActive)
  for (const purpose of DOMAIN_PURPOSES) {
    recovered.roots[purpose].bytes.fill(0)
  }
  recovered.accountRoot.fill(0)
  return masterRoot
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

async function openCustody(namespace: string): Promise<AccountCustody> {
  const custody = await openAccountCustody({ namespace })
  opened.push(custody)
  return custody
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
})

afterEach(() => {
  for (const custody of opened.splice(0)) custody.close()
})

describe('custody multi-identity slot derivation', () => {
  it('keeps slot 0 byte-identical, shares wallet roots across all slots, and isolates identity/messaging/browser-connect/Nostr keys for slots >= 1', async () => {
    const custody = await openCustody('multi-id-codex32')
    const masterRoot = await stageAndActivateCodex32(custody, 0x21)

    const capDefault = await custody.openActive()
    const capSlot0 = await custody.openActive(0)
    const capSlot1 = await custody.openActive(1)
    const capSlot2 = await custody.openActive(2)

    expect(capDefault.slotIndex).toBe(0)
    expect(capSlot0.slotIndex).toBe(0)
    expect(capSlot1.slotIndex).toBe(1)
    expect(capSlot2.slotIndex).toBe(2)

    const rootsDefault = capDefault.takeRoots()
    const rootsSlot0 = capSlot0.takeRoots()
    const rootsSlot1 = capSlot1.takeRoots()
    const rootsSlot2 = capSlot2.takeRoots()

    try {
      const byPurpose = (roots: readonly DomainRoot[]) =>
        Object.fromEntries(roots.map(r => [r.purpose, hex(r.bytes)]))

      const mapDefault = byPurpose(rootsDefault)
      const mapSlot0 = byPurpose(rootsSlot0)
      const mapSlot1 = byPurpose(rootsSlot1)
      const mapSlot2 = byPurpose(rootsSlot2)

      // Slot 0 matches direct masterRoot derivation byte-for-byte.
      expect(mapSlot0).toEqual(mapDefault)

      const identityScopedPurposes = new Set([
        'identity-authentication',
        'messaging-encryption',
      ])
      const walletSharedPurposes = new Set([
        'ecash-bch-wallet',
        'evm-wallet',
        'solana-wallet',
      ])

      for (const purpose of DOMAIN_PURPOSES) {
        const masterDerived = hex(deriveDomainRoot(masterRoot, purpose).bytes)
        expect(mapSlot0[purpose]).toBe(masterDerived)

        if (identityScopedPurposes.has(purpose)) {
          expect(mapSlot1[purpose]).toBe(
            hex(
              deriveDomainRoot(deriveIdentityRoot(masterRoot, 1), purpose)
                .bytes,
            ),
          )
          expect(mapSlot2[purpose]).toBe(
            hex(
              deriveDomainRoot(deriveIdentityRoot(masterRoot, 2), purpose)
                .bytes,
            ),
          )
          expect(mapSlot1[purpose]).not.toBe(mapSlot0[purpose])
          expect(mapSlot2[purpose]).not.toBe(mapSlot0[purpose])
          expect(mapSlot2[purpose]).not.toBe(mapSlot1[purpose])
        } else {
          expect(walletSharedPurposes.has(purpose)).toBe(true)
          // Wallet domain roots are shared identically across all identity slots.
          expect(mapSlot1[purpose]).toBe(masterDerived)
          expect(mapSlot2[purpose]).toBe(masterDerived)
        }
      }

      // Derived identity addresses are completely distinct across slots.
      const addr0 = MonadIdentity.fromDomainRoot(
        rootsSlot0.find(
          r => r.purpose === 'identity-authentication',
        ) as DomainRoot<'identity-authentication'>,
      ).displayAddress
      const addr1 = MonadIdentity.fromDomainRoot(
        rootsSlot1.find(
          r => r.purpose === 'identity-authentication',
        ) as DomainRoot<'identity-authentication'>,
      ).displayAddress
      const addr2 = MonadIdentity.fromDomainRoot(
        rootsSlot2.find(
          r => r.purpose === 'identity-authentication',
        ) as DomainRoot<'identity-authentication'>,
      ).displayAddress
      expect(new Set([addr0, addr1, addr2]).size).toBe(3)
    } finally {
      for (const list of [rootsDefault, rootsSlot0, rootsSlot1, rootsSlot2]) {
        list.forEach(r => r.bytes.fill(0))
      }
      capDefault.close()
      capSlot0.close()
      capSlot1.close()
      capSlot2.close()
    }

    // Nostr keys and signatures are isolated per slot.
    const nostr0 = await custody.getNostrPublicKey({ mode: 'shared' })
    const nostr0Explicit = await custody.getNostrPublicKey(
      { mode: 'shared' },
      0,
    )
    const nostr1 = await custody.getNostrPublicKey({ mode: 'shared' }, 1)
    expect(nostr0Explicit).toBe(nostr0)
    expect(nostr1).not.toBe(nostr0)

    const signed1 = await custody.signNostrEvent(
      { mode: 'shared' },
      { created_at: 1_700_000_000, kind: 1, tags: [], content: 'slot 1' },
      1,
    )
    expect(signed1.pubkey).toBe(nostr1)
    expect(verifySignedNostrEvent(signed1)).toBe(true)

    // Browser-connect keys are isolated per slot.
    const bc0 = await custody.openBrowserConnectSession(0)
    const bc1 = await custody.openBrowserConnectSession(1)
    const pk0 = await bc0.derivePublicKey('https://example.org')
    const pk1 = await bc1.derivePublicKey('https://example.org')
    expect(pk0).not.toBe(pk1)

    // Invalid slot indices are rejected.
    await expect(custody.openActive(-1)).rejects.toMatchObject({
      code: 'invalid-input',
    })
    await expect(custody.openActive(1.5)).rejects.toMatchObject({
      code: 'invalid-input',
    })
  })

  it('rejects slotIndex >= 1 on historical BIP-39 accounts while keeping slot 0 working', async () => {
    const phrase = 'test test test test test test test test test test test junk'
    const seed = getBytes(Mnemonic.fromPhrase(phrase).computeSeed())
    const custody = await openCustody('multi-id-bip39')
    const expectedActive = { revision: 0, accountId: null }
    await custody.stage({
      attemptId: 'attempt-bip39',
      accountId: 'account-bip39',
      expectedActive,
      displayName: '',
      custodyEpoch: 1,
      bip39Seed: Uint8Array.from(seed),
    })
    await custody.activate('attempt-bip39', expectedActive)

    const cap0 = await custody.openActive(0)
    const extracted = cap0.takeBip39Seed()
    expect(extracted).toEqual(seed)
    extracted.fill(0)
    cap0.close()

    await expect(custody.openActive(1)).rejects.toThrow(CustodyError)
    await expect(custody.openActive(1)).rejects.toMatchObject({
      code: 'unavailable',
    })
    await expect(
      custody.getNostrPublicKey({ mode: 'shared' }, 1),
    ).rejects.toMatchObject({ code: 'unavailable' })
    const bc1 = await custody.openBrowserConnectSession(1)
    await expect(
      bc1.derivePublicKey('https://example.org'),
    ).rejects.toMatchObject({ code: 'account_unsupported' })
  })

  it('switches identity slots in createAccountSession, closes prior wallets, bumps revision, and isolates addresses', async () => {
    const custody = await openCustody('multi-id-session')
    await stageAndActivateCodex32(custody, 0x42)

    const closedWallets: string[] = []
    const closeSecondaryWallets = jest.fn(async () => undefined)
    const session = createAccountSession({
      open: async () => custody,
      closeSecondaryWallets,
      createWallet: async (material: MonadRootBundle | HistoricalBip39Seed) => {
        const identity =
          'seed' in material
            ? MonadIdentity.fromBip39Seed(material.seed)
            : MonadIdentity.fromDomainRoot(material.authentication)
        const address = identity.displayAddress
        return {
          chainIdentifier: 'monad-testnet',
          identity,
          getReceiveAddress: async () => address,
          close: async () => {
            closedWallets.push(address)
          },
        } as unknown as RuntimeWallet
      },
    })

    try {
      await session.initialize()
      expect(session.state.status).toBe('ready')
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)
      const rev0 = session.state.revision
      const wallet0 = await session.getWallet()
      const addr0 = wallet0.identity.displayAddress
      const nostr0 = await session.getNostrPublicKey({ mode: 'shared' })

      await session.switchIdentitySlot(1)
      expect(session.state.status).toBe('ready')
      expect(session.activeSlotIndex).toBe(1)
      expect(session.state.slotIndex).toBe(1)
      expect(session.state.revision).toBeGreaterThan(rev0)
      expect(closeSecondaryWallets).toHaveBeenCalledTimes(1)
      expect(closedWallets).toEqual([addr0])

      const wallet1 = await session.getWallet()
      const addr1 = wallet1.identity.displayAddress
      const nostr1 = await session.getNostrPublicKey({ mode: 'shared' })
      expect(addr1).not.toBe(addr0)
      expect(nostr1).not.toBe(nostr0)

      // Switching back to slot 0 restores the exact slot-0 identity and bumps revision again.
      const rev1 = session.state.revision
      const custodyRevBefore = session.state.custodyRevision
      await session.switchIdentitySlot(0)
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)
      expect(session.state.revision).toBeGreaterThan(rev1)
      expect(session.state.custodyRevision).toBe(custodyRevBefore)
      expect(closeSecondaryWallets).toHaveBeenCalledTimes(2)
      expect(closedWallets).toEqual([addr0, addr1])
      expect((await session.getWallet()).identity.displayAddress).toBe(addr0)
      expect(await session.getNostrPublicKey({ mode: 'shared' })).toBe(nostr0)

      // Force-reopening the same slot (e.g. for Mainnet <-> Testnet switch) closes secondary
      // wallets, closes & reopens the primary wallet, and bumps state.revision.
      const revBeforeForce = session.state.revision
      await session.switchIdentitySlot(0, { force: true })
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.revision).toBeGreaterThan(revBeforeForce)
      expect(closeSecondaryWallets).toHaveBeenCalledTimes(3)
      expect(closedWallets).toEqual([addr0, addr1, addr0])

      // deriveSlotPublicInfo omits shared-wallet Lotus branch roots on slots > 0 so
      // gap-limit discovery never false-positives on shared wallet history.
      const info0 = await session.deriveSlotPublicInfo(0)
      const info1 = await session.deriveSlotPublicInfo(1)
      expect(info0.identityAddress).toBe(addr0)
      expect(info1.identityAddress).toBe(addr1)
      expect(info0.lotusMainnetBranchRoot).toBeTruthy()
      expect(info1.lotusMainnetBranchRoot).toBeUndefined()
      expect(info1.lotusTestnetBranchRoot).toBeUndefined()

      // Custody staging & activation using state.custodyRevision succeeds even after slot switches
      // (regression test for ceremony.ts & extension-account-sync.ts).
      const replacementCeremony = beginCodex32Signup({
        threshold: 2,
        identifier: 'frnk',
        indices: ['q', 'p'],
        randomBytes: length => new Uint8Array(length).fill(0x77),
      })
      const replacement = replacementCeremony.confirmWithMetadata(
        replacementCeremony.shares,
      )
      const snap = await session.snapshot()
      expect(snap.revision).toBe(session.state.custodyRevision)
      expect(session.state.revision).toBeGreaterThan(snap.revision)
      const expectedActive = {
        revision: session.state.custodyRevision,
        accountId: session.state.account?.receipt.context.accountId ?? null,
      }
      await session.stage({
        attemptId: 'replacement-after-slot-switch',
        accountId: 'account-replacement',
        expectedActive,
        displayName: 'Replacement',
        custodyEpoch: 1,
        metadata: replacement.metadata,
        accountRoot: replacement.accountRoot,
      })
      await session.activatePending(
        'replacement-after-slot-switch',
        expectedActive,
      )
      expect(session.state.status).toBe('ready')
      expect(session.state.account?.receipt.context.accountId).toBe(
        'account-replacement',
      )
      expect(session.state.custodyRevision).toBe(snap.revision + 1)
      for (const purpose of DOMAIN_PURPOSES) {
        replacement.roots[purpose].bytes.fill(0)
      }
      replacement.accountRoot.fill(0)
    } finally {
      await session.close()
    }
  })

  it('reverts both activeSlotIndex and state.slotIndex when switchIdentitySlot fails during refresh', async () => {
    const custody = await openCustody('multi-id-session-rollback')
    await stageAndActivateCodex32(custody, 0x55)

    const failingCustody: AccountCustody = {
      ...custody,
      openActive(slotIndex?: number) {
        if (slotIndex === 1) {
          return Promise.reject(
            new CustodyError('unavailable', 'Simulated slot open failure'),
          )
        }
        return custody.openActive(slotIndex)
      },
    }

    const session = createAccountSession({
      open: async () => failingCustody,
      createWallet: async (material: MonadRootBundle | HistoricalBip39Seed) => {
        const identity =
          'seed' in material
            ? MonadIdentity.fromBip39Seed(material.seed)
            : MonadIdentity.fromDomainRoot(material.authentication)
        return {
          chainIdentifier: 'monad-testnet',
          identity,
          getReceiveAddress: async () => identity.displayAddress,
          close: async () => undefined,
        } as unknown as RuntimeWallet
      },
    })

    try {
      await session.initialize()
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)

      await expect(session.switchIdentitySlot(1)).rejects.toMatchObject({
        code: 'unavailable',
      })
      // Both internal activeSlotIndex and reactive state.slotIndex must stay in sync at 0.
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)
    } finally {
      await session.close()
    }
  })

  it('allows switchIdentitySlot(0, { force: true }) on legacy BIP-39 accounts to reopen wallets and bump revision', async () => {
    const phrase = 'test test test test test test test test test test test junk'
    const seed = getBytes(Mnemonic.fromPhrase(phrase).computeSeed())
    const custody = await openCustody('multi-id-bip39-force-slot0')
    const expectedActive = { revision: 0, accountId: null }
    await custody.stage({
      attemptId: 'attempt-bip39-force',
      accountId: 'account-bip39-force',
      expectedActive,
      displayName: '',
      custodyEpoch: 1,
      bip39Seed: Uint8Array.from(seed),
    })
    await custody.activate('attempt-bip39-force', expectedActive)

    let openedCount = 0
    const closedWallets: string[] = []
    const closeSecondaryWallets = jest.fn(async () => undefined)
    const session = createAccountSession({
      open: async () => custody,
      closeSecondaryWallets,
      createWallet: async (material: MonadRootBundle | HistoricalBip39Seed) => {
        openedCount += 1
        const identity =
          'seed' in material
            ? MonadIdentity.fromBip39Seed(material.seed)
            : MonadIdentity.fromDomainRoot(material.authentication)
        const address = identity.displayAddress
        return {
          chainIdentifier: 'monad-testnet',
          identity,
          getReceiveAddress: async () => address,
          close: async () => {
            closedWallets.push(address)
          },
        } as unknown as RuntimeWallet
      },
    })

    try {
      await session.initialize()
      expect(session.state.status).toBe('ready')
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)
      const rev0 = session.state.revision
      const custodyRev0 = session.state.custodyRevision
      const wallet0 = await session.getWallet()
      const addr0 = wallet0.identity.displayAddress
      expect(openedCount).toBe(1)

      // Switching slot 0 with { force: true } (e.g. Mainnet <-> Testnet) succeeds on legacy BIP-39.
      await session.switchIdentitySlot(0, { force: true })
      expect(session.state.status).toBe('ready')
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)
      expect(session.state.revision).toBeGreaterThan(rev0)
      expect(session.state.custodyRevision).toBe(custodyRev0)
      expect(closeSecondaryWallets).toHaveBeenCalledTimes(1)
      expect(closedWallets).toEqual([addr0])

      const reopenedWallet = await session.getWallet()
      expect(openedCount).toBe(2)
      expect(reopenedWallet).not.toBe(wallet0)
      expect(reopenedWallet.identity.displayAddress).toBe(addr0)

      // Non-zero slots remain unsupported on legacy BIP-39 accounts.
      await expect(session.switchIdentitySlot(1)).rejects.toMatchObject({
        code: 'unavailable',
      })
      expect(session.activeSlotIndex).toBe(0)
      expect(session.state.slotIndex).toBe(0)
    } finally {
      await session.close()
    }
  })

  it('spends Lotus DM stealth stamps claimed on Slot 1 while Slot 0 is active (and vice versa) and spends legacy slotless records as Slot 0', async () => {
    const custody = await openCustody('multi-id-lotus-stamps')
    const masterRoot = await stageAndActivateCodex32(custody, 0x61)
    const checkpoint = { height: 1, hash: 'cd'.repeat(32) }
    const chain = lotusChain('regtest')

    const makeIndexer = (funded = false) => {
      let fundedRoot: string | undefined
      return {
        listUnspent: async (root: string) => {
          if (!funded) return []
          if (fundedRoot === undefined) fundedRoot = root
          if (root !== fundedRoot) return []
          return [
            {
              txid: 'ab'.repeat(32),
              outIdx: 0,
              value: 500_000n,
              height: 10,
              coinbase: false,
            },
          ]
        },
        hasHistory: async () => false,
        listOutputs: async () => [],
        transactionState: async () => 'pending' as const,
        broadcast: async () => undefined,
        blockHash: async () => checkpoint.hash,
        tipHeight: async () => 200,
        feeRate: async () => ({
          relayAtomsPerKcu: 1000n,
          floorAtomsPerKcu: 1000n,
          dustLimitAtoms: 546n,
          height: 200,
        }),
      }
    }

    const session = createAccountSession({
      open: async () => custody,
      createWallet: async (material: MonadRootBundle | HistoricalBip39Seed) => {
        const identity =
          'seed' in material
            ? MonadIdentity.fromBip39Seed(material.seed)
            : MonadIdentity.fromDomainRoot(material.authentication)
        return {
          chainIdentifier: 'monad-testnet',
          identity,
          getReceiveAddress: async () => identity.displayAddress,
          close: async () => undefined,
        } as unknown as RuntimeWallet
      },
    })

    try {
      await session.initialize()
      const info0 = await session.deriveSlotPublicInfo(0)
      const info1 = await session.deriveSlotPublicInfo(1)
      expect(info0.identityPubKeyHex).toBeTruthy()
      expect(info1.identityPubKeyHex).toBeTruthy()
      expect(info1.identityPubKeyHex).not.toBe(info0.identityPubKeyHex)

      const slot0StampKey = {
        keyType: 1,
        keyBytes: Uint8Array.from(Buffer.from(info0.identityPubKeyHex!, 'hex')),
      }
      const slot1StampKey = {
        keyType: 1,
        keyBytes: Uint8Array.from(Buffer.from(info1.identityPubKeyHex!, 'hex')),
      }

      const senderWallet = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: new Uint8Array(32).fill(0x88),
        indexer: makeIndexer(true),
        checkpoint,
        storeFor: () => memoryLotusWalletStore(),
      })
      const payer = new LotusStampPayer(senderWallet)
      const sharedBtcRoot = deriveDomainRoot(masterRoot, 'ecash-bch-wallet')
      const persistedStore = memoryLotusWalletStore()
      const destRoot = lotusKeyhashDestination(
        'regtest',
        lotusXOnlyKey(new Uint8Array(32).fill(0x99)),
      ).root

      // 1. Switch to Slot 1 and claim an incoming stamp locked to Slot 1 (slotIndex: 1).
      await session.switchIdentitySlot(1)
      expect(session.activeSlotIndex).toBe(1)
      const proof1 = createCanonicalStampProof({
        network: 'lotus-regtest',
        stampKey: slot1StampKey,
      })
      const stampForSlot1 = await payer.payStamp({
        stampKey: slot1StampKey,
        sharedPoint: proof1.sharedPoint,
        childIndex: 0,
        valueAtoms: 50_000n,
      })
      await payer.markRelaySubmitted(stampForSlot1.txid)
      const walletOnSlot1 = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: sharedBtcRoot.bytes,
        indexer: makeIndexer(false),
        checkpoint,
        storeFor: () => persistedStore,
        deriveStampKey: session.createLotusStampKeyDeriver(),
      })
      await walletOnSlot1.claimReceivedStamp({
        network: 'lotus-regtest',
        sharedPoint: proof1.sharedPoint,
        childIndex: 0,
        txid: stampForSlot1.txid,
        vout: stampForSlot1.vout,
        value: 50_000n,
        expectedBranchRoot: stampForSlot1.branchRootHex,
        slotIndex: 1,
      })

      // 2. Switch back to Slot 0 and spend Slot 1's stamp without mutating activeSlotIndex!
      await session.switchIdentitySlot(0)
      expect(session.activeSlotIndex).toBe(0)
      const walletOnSlot0 = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: sharedBtcRoot.bytes,
        indexer: makeIndexer(false),
        checkpoint,
        storeFor: () => persistedStore,
        deriveStampKey: session.createLotusStampKeyDeriver(),
      })
      const spendSlot1FromSlot0 = await walletOnSlot0.signCustomTransaction({
        outputs: [{ kind: 'spendable', value: 40_000n, root: destRoot }],
        skipSync: true,
      })
      expect(session.activeSlotIndex).toBe(0)
      const decodedStamp1 = decodeLotusTransaction(
        chain,
        stampForSlot1.rawBytes,
      )
      const decodedSpend1 = decodeLotusTransaction(
        chain,
        spendSlot1FromSlot0.rawBytes,
      )
      expect(decodedSpend1.inputs).toHaveLength(1)
      const inp1 = decodedSpend1.inputs[0]!
      expect(inp1.kind).toBe('spend')
      if (inp1.kind === 'spend') {
        const [sig, xOnly] = inp1.witnesses[0]!.arguments
        expect(
          verifyLotusSignature(
            chain,
            decodedSpend1,
            [decodedStamp1.outputs[stampForSlot1.vout]!],
            { inputIndex: 0, witnessIndex: 0 },
            sig!,
            xOnly!,
          ),
        ).toBe(true)
      }

      // 3. Claim a legacy Slot-0 stamp WITHOUT slotIndex, switch to Slot 1, and spend it cleanly.
      const legacyStore = memoryLotusWalletStore()
      const proof0 = createCanonicalStampProof({
        network: 'lotus-regtest',
        stampKey: slot0StampKey,
      })
      const legacyStampForSlot0 = await payer.payStamp({
        stampKey: slot0StampKey,
        sharedPoint: proof0.sharedPoint,
        childIndex: 0,
        valueAtoms: 45_000n,
      })
      const legacyWalletSlot0 = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: sharedBtcRoot.bytes,
        indexer: makeIndexer(false),
        checkpoint,
        storeFor: () => legacyStore,
        deriveStampKey: session.createLotusStampKeyDeriver(),
      })
      const tx0OutputsByTxid = new Map<
        string,
        ReturnType<typeof decodeLotusTransaction>['outputs'][number]
      >()
      for (const member of legacyStampForSlot0.memberPayments) {
        await legacyWalletSlot0.claimReceivedStamp({
          network: 'lotus-regtest',
          sharedPoint: proof0.sharedPoint,
          childIndex: member.childIndex,
          txid: member.txid,
          vout: member.vout,
          value: member.valueAtoms,
          expectedBranchRoot: member.branchRootHex,
        })
        const decodedMember = decodeLotusTransaction(chain, member.rawBytes)
        tx0OutputsByTxid.set(member.txid, decodedMember.outputs[member.vout]!)
      }

      await session.switchIdentitySlot(1)
      expect(session.activeSlotIndex).toBe(1)
      const legacyWalletSlot1 = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: sharedBtcRoot.bytes,
        indexer: makeIndexer(false),
        checkpoint,
        storeFor: () => legacyStore,
        deriveStampKey: session.createLotusStampKeyDeriver(),
      })
      const spendSlot0FromSlot1 = await legacyWalletSlot1.signCustomTransaction(
        {
          outputs: [{ kind: 'spendable', value: 25_000n, root: destRoot }],
          skipSync: true,
        },
      )
      expect(session.activeSlotIndex).toBe(1)
      const decodedSpend0 = decodeLotusTransaction(
        chain,
        spendSlot0FromSlot1.rawBytes,
      )
      const prevOuts0 = decodedSpend0.inputs.map(inp => {
        if (inp.kind !== 'spend') throw new Error('expected spend input')
        const prevTxid = toHex(inp.prevTxid)
        const prevOut = tx0OutputsByTxid.get(prevTxid)
        if (!prevOut) throw new Error(`unexpected input ${prevTxid}`)
        return prevOut
      })
      expect(prevOuts0.length).toBeGreaterThanOrEqual(1)
      for (let i = 0; i < decodedSpend0.inputs.length; i++) {
        const inp0 = decodedSpend0.inputs[i]!
        expect(inp0.kind).toBe('spend')
        if (inp0.kind === 'spend') {
          const [sig, xOnly] = inp0.witnesses[0]!.arguments
          expect(
            verifyLotusSignature(
              chain,
              decodedSpend0,
              prevOuts0,
              { inputIndex: i, witnessIndex: 0 },
              sig!,
              xOnly!,
            ),
          ).toBe(true)
        }
      }
      sharedBtcRoot.bytes.fill(0)
    } finally {
      masterRoot.fill(0)
      await session.close()
    }
  }, 20_000)

  it('allows UTXO and eCash stealth custody to spend coins locked to another configured slot while rejecting unknown pubkeys with CustodyError(conflict)', async () => {
    const custody = await openCustody('multi-id-stealth-custody')
    const masterRoot = await stageAndActivateCodex32(custody, 0x62)

    const session = createAccountSession({
      open: async () => custody,
      createWallet: async (material: MonadRootBundle | HistoricalBip39Seed) => {
        const identity =
          'seed' in material
            ? MonadIdentity.fromBip39Seed(material.seed)
            : MonadIdentity.fromDomainRoot(material.authentication)
        return {
          chainIdentifier: 'monad-testnet',
          identity,
          getReceiveAddress: async () => identity.displayAddress,
          close: async () => undefined,
        } as unknown as RuntimeWallet
      },
    })

    try {
      await session.initialize()
      // Discover Slot 1 so it is a known configured slot while Slot 0 remains active.
      const info1 = await session.deriveSlotPublicInfo(1)
      expect(session.activeSlotIndex).toBe(0)

      const slot1Root = deriveIdentityRoot(masterRoot, 1)
      const slot1Auth = deriveDomainRoot(slot1Root, 'identity-authentication')
      const slot1Identity = MonadIdentity.fromDomainRoot(slot1Auth)
      const slot1PubKey = Uint8Array.from(slot1Identity.compressedPubKey)
      const slot1Secret = slot1Identity.toNakamotoPrivateKey().bytes
      expect(toHex(slot1PubKey)).toBe(info1.identityPubKeyHex)

      const ephemeralPriv = privateKeyFromBytes(
        new Uint8Array(32).fill(0x33),
        true,
      )
      if (!ephemeralPriv.ok) throw new Error('bad ephemeral key')
      const ephemeralPub = publicFromPrivate(ephemeralPriv.value)
      if (!ephemeralPub.ok) throw new Error('bad ephemeral pub')
      const ephemeralBytes = ephemeralPub.value.compressed

      const expectedStealth = stealthParentSecret(slot1Secret, ephemeralBytes)
      const expectedPriv = privateKeyFromBytes(expectedStealth.secret, true)
      if (!expectedPriv.ok) throw new Error('bad stealth priv')
      const expectedPub = publicFromPrivate(expectedPriv.value)
      if (!expectedPub.ok) throw new Error('bad stealth pub')

      const unknownPriv = privateKeyFromBytes(
        new Uint8Array(32).fill(0x7e),
        true,
      )
      if (!unknownPriv.ok) throw new Error('bad unknown key')
      const unknownPub = publicFromPrivate(unknownPriv.value)
      if (!unknownPub.ok) throw new Error('bad unknown pub')

      // 1. Electrum UTXO stealthCustody (btc-testnet) while Slot 0 is active.
      let capturedStealthCustody: UtxoStealthCustody | undefined
      const btcRelay = {
        chain: { chainIdentifier: 'btc-testnet' },
        createWallet: async (
          _material: unknown,
          options?: { stealthCustody?: UtxoStealthCustody },
        ) => {
          capturedStealthCustody = options?.stealthCustody
          return {
            family: 'bitcoin',
            chainIdentifier: 'btc-testnet',
            networkId: 'btc-testnet',
            identity: {
              address: { raw: 'tb1qtest' },
              displayAddress: 'tb1qtest',
            },
          } as unknown as NativeWalletHandle
        },
        close: async () => undefined,
      } as unknown as RelayUtxoChain

      await session.createUtxoWallet(btcRelay)
      expect(capturedStealthCustody).toBeDefined()

      const signer = await capturedStealthCustody!.deriveStealthSigner({
        chainIdentifier: 'btc-testnet',
        identityPublicKey: slot1PubKey,
        ephemeralPubKey: ephemeralBytes,
      })
      expect(toHex(signer.publicKey)).toBe(toHex(expectedPub.value.compressed))
      const digest = new Uint8Array(32).fill(0x42)
      const sig = signer.sign(digest)
      expect(verifyEcdsa(sig, digest, expectedPub.value.compressed)).toEqual({
        ok: true,
        value: true,
      })

      await expect(
        capturedStealthCustody!.deriveStealthSigner({
          chainIdentifier: 'btc-testnet',
          identityPublicKey: unknownPub.value.compressed,
          ephemeralPubKey: ephemeralBytes,
        }),
      ).rejects.toMatchObject({ code: 'conflict' })

      // 2. eCash stealth custody (xec-testnet) while Slot 0 is active.
      const ecashSeedBoundary =
        await import('@frank/wallet/ecash-seed-boundary')
      let capturedEcashCustody:
        | Parameters<typeof ecashSeedBoundary.createEcashStealthSeedBackend>[0]
        | undefined
      const spy = jest
        .spyOn(ecashSeedBoundary, 'createEcashStealthSeedBackend')
        .mockImplementation(custodyArg => {
          capturedEcashCustody = custodyArg
          return jest.fn(async () => ({})) as unknown as ReturnType<
            typeof ecashSeedBoundary.createEcashStealthSeedBackend
          >
        })
      try {
        const xecRelay = {
          chain: { chainIdentifier: 'xec-testnet' },
          createWallet: async () =>
            ({
              family: 'bitcoin',
              chainIdentifier: 'xec-testnet',
              networkId: 'xec-testnet',
              identity: {
                address: { raw: 'ectest:qtest' },
                displayAddress: 'ectest:qtest',
              },
            }) as unknown as NativeWalletHandle,
          close: async () => undefined,
        } as unknown as RelayUtxoChain

        await session.createUtxoWallet(xecRelay)
        expect(capturedEcashCustody).toBeDefined()

        let importedSecretHex: string | undefined
        await capturedEcashCustody!.withDerivedStealthSecret(
          {
            chainIdentifier: 'xec-testnet',
            identityPublicKey: toHex(slot1PubKey),
            ephemeralPubKey: toHex(ephemeralBytes),
          },
          secret => {
            importedSecretHex = toHex(secret)
          },
        )
        expect(importedSecretHex).toBe(toHex(expectedStealth.secret))

        await expect(
          capturedEcashCustody!.withDerivedStealthSecret(
            {
              chainIdentifier: 'xec-testnet',
              identityPublicKey: toHex(unknownPub.value.compressed),
              ephemeralPubKey: toHex(ephemeralBytes),
            },
            () => undefined,
          ),
        ).rejects.toMatchObject({ code: 'conflict' })
      } finally {
        spy.mockRestore()
      }

      // Active slot must never have changed.
      expect(session.activeSlotIndex).toBe(0)

      slot1Secret.fill(0)
      slot1Auth.bytes.fill(0)
      slot1Root.fill(0)
      expectedStealth.secret.fill(0)
      expectedStealth.digest.fill(0)
    } finally {
      masterRoot.fill(0)
      await session.close()
    }
  })

  it('watches and spends XPI sent directly to any identity slot Lotus address across slot switches', async () => {
    const custody = await openCustody('multi-identity-lotus-watch')
    const masterRoot = await stageAndActivateCodex32(custody, 0x6d)
    const session = createAccountSession({
      open: async () => custody,
      createWallet: async (material: MonadRootBundle | HistoricalBip39Seed) => {
        const identity =
          'seed' in material
            ? MonadIdentity.fromBip39Seed(material.seed)
            : MonadIdentity.fromDomainRoot(material.authentication)
        return {
          chainIdentifier: 'monad-testnet',
          identity,
          getReceiveAddress: async () => identity.displayAddress,
          close: async () => undefined,
        } as unknown as RuntimeWallet
      },
    })
    try {
      await session.initialize()
      const slot0Wallet = await session.getWallet()
      const slot0Identity = MonadIdentity.fromDomainRoot(
        deriveDomainRoot(masterRoot, 'identity-authentication'),
      )
      expect(slot0Wallet.identity.address.raw).toBe(slot0Identity.address.raw)

      // Provision slot 1 so both slot 0 and slot 1 are configured on this account.
      await session.switchIdentitySlot(1)
      const slot1Root = deriveIdentityRoot(masterRoot, 1)
      const slot1Auth = deriveDomainRoot(slot1Root, 'identity-authentication')
      const slot1Identity = MonadIdentity.fromDomainRoot(slot1Auth)

      // Switch back to slot 0 and collect watched identities for LotusWallet.
      await session.switchIdentitySlot(0)
      expect(session.activeSlotIndex).toBe(0)

      const watched = await session.createLotusWatchedIdentities()
      expect(watched).toHaveLength(2)

      const checkpoint = { height: 1, hash: '11'.repeat(32) }
      const chain = lotusChain('regtest')
      const slot0Addr = identityLotusAddress(
        slot0Identity.compressedPubKey,
        'lotus-regtest',
      )
      const slot1Addr = identityLotusAddress(
        slot1Identity.compressedPubKey,
        'lotus-regtest',
      )
      const slot0RootHex = lotusKeyhashDestination(
        'regtest',
        slot0Identity.compressedPubKey.subarray(1, 33),
      ).root
      const slot1RootHex = lotusKeyhashDestination(
        'regtest',
        slot1Identity.compressedPubKey.subarray(1, 33),
      ).root

      const utxos = new Map<string, LotusIndexedCoin[]>([
        [
          slot0RootHex,
          [
            {
              txid: 'aa'.repeat(32),
              outIdx: 0,
              value: 40_000n,
              height: 50,
              coinbase: false,
            },
          ],
        ],
        [
          slot1RootHex,
          [
            {
              txid: 'bb'.repeat(32),
              outIdx: 0,
              value: 35_000n,
              height: 51,
              coinbase: false,
            },
          ],
        ],
      ])
      const indexer: LotusIndexer = {
        async listUnspent(root) {
          return [...(utxos.get(root) ?? [])]
        },
        async hasHistory(root) {
          return (utxos.get(root)?.length ?? 0) > 0
        },
        async listOutputs(root) {
          return [...(utxos.get(root) ?? [])]
        },
        async transactionState() {
          return 'unknown'
        },
        async broadcast() {
          return undefined
        },
        async blockHash() {
          return checkpoint.hash
        },
        async tipHeight() {
          return 200
        },
        async feeRate() {
          return {
            relayAtomsPerKcu: 8_000n,
            floorAtomsPerKcu: 2_000n,
            dustLimitAtoms: 1_000n,
            height: 200,
          }
        },
      }

      const sharedBtcRoot = deriveDomainRoot(masterRoot, 'ecash-bch-wallet')
      const lotusWallet = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: sharedBtcRoot.bytes,
        indexer,
        checkpoint,
        storeFor: () => memoryLotusWalletStore(),
        watchedIdentities: watched,
      })

      expect(lotusWallet.watchedIdentityAddresses()).toEqual([
        slot0Addr,
        slot1Addr,
      ])
      expect(await lotusWallet.getBalance()).toBe(75_000n)

      const recipient = lotusKeyhashDestination(
        'regtest',
        lotusXOnlyKey(new Uint8Array(32).fill(0x7c)),
      )
      const sent = await lotusWallet.sendNative({
        recipient: { raw: recipient.address },
        value: 60_000n,
      })
      expect(sent.rawTransactions).toHaveLength(1)
      const decoded = decodeLotusTransaction(
        chain,
        fromHex(sent.rawTransactions![0]!),
      )
      expect(decoded.inputs).toHaveLength(2)
      const spentOutputs = [
        {
          value: 40_000n,
          branches: [fromHex(slot0RootHex, 32)],
          paths: [[0]],
        },
        {
          value: 35_000n,
          branches: [fromHex(slot1RootHex, 32)],
          paths: [[0]],
        },
      ]
      for (let i = 0; i < 2; i++) {
        const inp = decoded.inputs[i]!
        expect(inp.kind).toBe('spend')
        if (inp.kind === 'spend') {
          const [sig, xOnly] = inp.witnesses[0]!.arguments
          expect(
            verifyLotusSignature(
              chain,
              decoded,
              spentOutputs,
              { inputIndex: i, witnessIndex: 0 },
              sig!,
              xOnly!,
            ),
          ).toBe(true)
        }
      }
      // Active slot must never have changed.
      expect(session.activeSlotIndex).toBe(0)

      sharedBtcRoot.bytes.fill(0)
      slot1Auth.bytes.fill(0)
      slot1Root.fill(0)
    } finally {
      masterRoot.fill(0)
      await session.close()
    }
  })
})
