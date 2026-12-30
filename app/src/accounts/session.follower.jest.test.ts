/** @jest-environment jsdom */

import { DERIVATION_REGISTRY_ID, RECOVERY_FORMAT_ID } from '@frank/domain-roots'
import {
  createAccountSession,
  type PublicSessionSnapshot,
  type RuntimeWallet,
} from './session'
import {
  CustodyError,
  type AccountCustody,
  type PublicAccount,
} from './custody'

function makePublicAccount(accountId = 'acct-1'): PublicAccount {
  return {
    displayName: 'Alice',
    descriptor: 'ms1descriptor',
    fingerprint: 'fp-alice',
    receipt: {
      schema: 1,
      policy: 'browser-preview-aes-gcm-v1',
      previousRevision: 0,
      revision: 1,
      operationId: 'op-1',
      context: {
        accountId,
        creationId: 'creation-1',
        recoveryFormat: RECOVERY_FORMAT_ID,
        registry: DERIVATION_REGISTRY_ID,
        purposes: [
          'identity-authentication',
          'messaging-encryption',
          'evm-wallet',
        ],
        custodyEpoch: 1,
        recoveryFingerprint: 'rfp-1',
        retirementContext: 'ret-1',
      },
    },
  }
}

function makeReadyDeps(account = makePublicAccount()) {
  const wallet = {
    close: jest.fn().mockResolvedValue(undefined),
    identity: { compressedPubKey: new Uint8Array(33).fill(2) },
  } as unknown as RuntimeWallet

  const custody = {
    snapshot: jest.fn().mockResolvedValue({
      schema: 1,
      revision: 1,
      active: account,
      pending: null,
    }),
    openActive: jest.fn().mockResolvedValue({
      account,
      takeRoots: () => [
        {
          purpose: 'evm-wallet',
          bytes: new Uint8Array(32).fill(1),
        },
        {
          purpose: 'identity-authentication',
          bytes: new Uint8Array(32).fill(2),
        },
        {
          purpose: 'messaging-encryption',
          bytes: new Uint8Array(32).fill(3),
        },
      ],
      takeBip39Seed: () => new Uint8Array(64),
      close: jest.fn(),
    }),
    close: jest.fn(),
  } as unknown as AccountCustody

  const open = jest.fn().mockResolvedValue(custody)
  const createWallet = jest.fn().mockResolvedValue(wallet)

  return { open, createWallet, custody, wallet }
}

describe('accountSession follower mode', () => {
  it('does not open custody or wallet in follower mode and throws CustodyError(unavailable) on wallet access', async () => {
    const deps = makeReadyDeps()
    let triggerInvalidate: (() => void) | undefined
    let triggerForeground: (() => void) | undefined
    const session = createAccountSession({
      open: deps.open,
      createWallet: deps.createWallet,
      createTabSync: () => null,
      listen: (invalidate, foreground) => {
        triggerInvalidate = invalidate
        triggerForeground = foreground
        return () => undefined
      },
    })

    expect(session.isFollowerMode()).toBe(false)
    session.enterFollowerMode()
    expect(session.isFollowerMode()).toBe(true)

    await session.initialize()
    await session.retry()
    triggerInvalidate?.()
    triggerForeground?.()

    expect(deps.open).not.toHaveBeenCalled()
    expect(deps.createWallet).not.toHaveBeenCalled()

    await expect(session.getWallet()).rejects.toThrow(CustodyError)
    await expect(session.getWallet()).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(() => session.peekWallet()).toThrow(CustodyError)
    try {
      session.peekWallet()
    } catch (error) {
      expect(error).toBeInstanceOf(CustodyError)
      expect((error as CustodyError).code).toBe('unavailable')
    }

    await session.close()
  })

  it('applies leader PublicSessionSnapshot reactively in follower mode and ignores snapshots in leader mode', async () => {
    const deps = makeReadyDeps()
    const session = createAccountSession({
      open: deps.open,
      createWallet: deps.createWallet,
      createTabSync: () => null,
    })

    const account = makePublicAccount('acct-leader')
    const snapshot: PublicSessionSnapshot = {
      status: 'ready',
      locked: false,
      revision: 3,
      custodyRevision: 2,
      slotIndex: 1,
      account,
      pending: null,
      pendingReady: false,
      pendingIdentityAddress: null,
      error: null,
    }

    // Ignored when not in follower mode.
    session.applyFollowerSessionSnapshot(snapshot)
    expect(session.state.status).toBe('loading')
    expect(session.state.account).toBeNull()

    // Applied when in follower mode without opening custody.
    session.enterFollowerMode()
    session.applyFollowerSessionSnapshot(snapshot)

    expect(session.state.status).toBe('ready')
    expect(session.state.locked).toBe(false)
    expect(session.state.revision).toBe(3)
    expect(session.state.custodyRevision).toBe(2)
    expect(session.state.slotIndex).toBe(1)
    expect(session.activeSlotIndex).toBe(1)
    expect(session.state.account).toEqual(account)
    expect(session.state.pending).toBeNull()
    expect(session.state.pendingReady).toBe(false)
    expect(session.state.pendingIdentityAddress).toBeNull()
    expect(session.state.error).toBeNull()
    expect(deps.open).not.toHaveBeenCalled()

    await session.close()
  })

  it('returns a clone-safe PublicSessionSnapshot containing only public allow-listed fields', async () => {
    const deps = makeReadyDeps()
    const session = createAccountSession({
      open: deps.open,
      createWallet: deps.createWallet,
      createTabSync: () => null,
    })

    await session.initialize()
    expect(session.state.status).toBe('ready')

    const snapshot = session.getPublicSnapshot()
    expect(Object.keys(snapshot).sort()).toEqual(
      [
        'account',
        'custodyRevision',
        'error',
        'locked',
        'pending',
        'pendingIdentityAddress',
        'pendingReady',
        'revision',
        'slotIndex',
        'status',
      ].sort(),
    )

    // Verify no secret fields exist anywhere in the serialized snapshot.
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toMatch(
      /seed|mnemonic|privateKey|accountRoot|bip39Seed|dek/i,
    )
    expect(JSON.parse(serialized)).toEqual(snapshot)

    // Mutating returned snapshot must not mutate internal reactive session state.
    if (snapshot.account) {
      ;(snapshot.account as { displayName: string }).displayName = 'Mutated'
    }
    expect(session.state.account?.displayName).toBe('Alice')

    await session.close()
  })

  it('promotes cleanly from follower mode to leader mode and opens local custody and wallet', async () => {
    const deps = makeReadyDeps()
    const session = createAccountSession({
      open: deps.open,
      createWallet: deps.createWallet,
      createTabSync: () => null,
    })

    session.enterFollowerMode()
    session.applyFollowerSessionSnapshot({
      status: 'locked',
      locked: true,
      revision: 1,
      custodyRevision: 1,
      slotIndex: 0,
      account: makePublicAccount(),
      pending: null,
      pendingReady: false,
      pendingIdentityAddress: null,
      error: null,
    })

    expect(session.isFollowerMode()).toBe(true)
    expect(deps.open).not.toHaveBeenCalled()

    await session.promoteFromFollower()

    expect(session.isFollowerMode()).toBe(false)
    expect(deps.open).toHaveBeenCalledTimes(1)
    expect(deps.createWallet).toHaveBeenCalledTimes(1)
    expect(session.state.status).toBe('ready')
    expect(session.peekWallet()).toBe(deps.wallet)
    await expect(session.getWallet()).resolves.toBe(deps.wallet)

    await session.close()
  })
})
