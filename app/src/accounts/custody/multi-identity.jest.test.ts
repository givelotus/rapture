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
import type { MonadRootBundle } from '@frank/wallet/chain/active-chain'
import type { HistoricalBip39Seed } from '@frank/wallet/evm-wallet-material'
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
})
