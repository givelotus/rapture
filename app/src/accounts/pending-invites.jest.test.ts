/**
 * @jest-environment jsdom
 */

import { createClaimLink } from '../../../packages/wallet/claim-link'
import {
  PENDING_INVITES_STORAGE_KEY,
  listPendingInvites,
  markPendingInviteStatus,
  pendingInvitesVersion,
  recordPendingInvite,
  removePendingInvite,
  resetPendingInvitesForTest,
} from './pending-invites'
import { reclaimPendingInvite } from '../utils/claim-sweep'

function makeClaimUrl(seedByte: number, chainIdentifier = 'lotus-testnet') {
  const seed = new Uint8Array(16).fill(seedByte)
  return createClaimLink({
    baseUrl: 'https://app.rapture.im/#/onboard',
    chainIdentifier,
    seedBytes: seed,
    senderAddress: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
    senderName: 'Alice',
    amountAtomic: 5_000_000n,
    totalFundedAtomic: 6_006_800n,
    note: 'Coffee gift',
    createdAtMs: 1_720_000_000_000 + seedByte * 1_000,
  })
}

describe('pending-invites store', () => {
  beforeEach(() => {
    resetPendingInvitesForTest()
  })

  it('scopes invites strictly per (profileId, networkMode) and persists in localStorage', () => {
    const slot0Main = { profileId: 'slot-0', networkMode: 'mainnet' as const }
    const slot0Test = { profileId: 'slot-0', networkMode: 'testnet' as const }
    const slot1Main = { profileId: 'slot-1', networkMode: 'mainnet' as const }

    const linkA = makeClaimUrl(1, 'lotus-mainnet')
    const linkB = makeClaimUrl(2, 'lotus-testnet')
    const linkC = makeClaimUrl(3, 'lotus-mainnet')

    const v0 = pendingInvitesVersion.value
    recordPendingInvite(slot0Main, {
      id: linkA.bearerAccount.claimIdHex,
      url: linkA.url,
      chainIdentifier: 'lotus-mainnet',
      networkMode: 'mainnet',
      amountDisplay: '5 XPI',
      note: 'Mainnet gift',
      createdAt: 1000,
    })
    recordPendingInvite(slot0Test, {
      id: linkB.bearerAccount.claimIdHex,
      url: linkB.url,
      chainIdentifier: 'lotus-testnet',
      networkMode: 'testnet',
      amountDisplay: '5 tXPI',
      createdAt: 2000,
    })
    recordPendingInvite(slot1Main, {
      id: linkC.bearerAccount.claimIdHex,
      url: linkC.url,
      chainIdentifier: 'lotus-mainnet',
      networkMode: 'mainnet',
      amountDisplay: '10 XPI',
      createdAt: 3000,
    })

    expect(pendingInvitesVersion.value).toBe(v0 + 3)
    expect(localStorage.getItem(PENDING_INVITES_STORAGE_KEY)).toBeTruthy()

    expect(listPendingInvites(slot0Main)).toHaveLength(1)
    expect(listPendingInvites(slot0Main)[0]?.id).toBe(
      linkA.bearerAccount.claimIdHex,
    )
    expect(listPendingInvites(slot0Main)[0]?.note).toBe('Mainnet gift')

    expect(listPendingInvites(slot0Test)).toHaveLength(1)
    expect(listPendingInvites(slot0Test)[0]?.id).toBe(
      linkB.bearerAccount.claimIdHex,
    )

    expect(listPendingInvites(slot1Main)).toHaveLength(1)
    expect(listPendingInvites(slot1Main)[0]?.id).toBe(
      linkC.bearerAccount.claimIdHex,
    )
  })

  it('orders invites newest-first, supports status transitions, and removes dismissed entries', () => {
    const scope = { profileId: 'slot-0', networkMode: 'testnet' as const }
    const older = makeClaimUrl(10)
    const newer = makeClaimUrl(11)

    recordPendingInvite(scope, {
      id: older.bearerAccount.claimIdHex,
      url: older.url,
      chainIdentifier: 'lotus-testnet',
      networkMode: 'testnet',
      amountDisplay: '5 tXPI',
      createdAt: 1000,
    })
    recordPendingInvite(scope, {
      id: newer.bearerAccount.claimIdHex,
      url: newer.url,
      chainIdentifier: 'lotus-testnet',
      networkMode: 'testnet',
      amountDisplay: '8 tXPI',
      createdAt: 2000,
    })

    const listed = listPendingInvites(scope)
    expect(listed.map(i => i.id)).toEqual([
      newer.bearerAccount.claimIdHex,
      older.bearerAccount.claimIdHex,
    ])
    expect(listed[0]?.status).toBe('pending')

    const updated = markPendingInviteStatus(
      scope,
      newer.bearerAccount.claimIdHex,
      'reclaimed',
      'aa'.repeat(32),
    )
    expect(updated?.status).toBe('reclaimed')
    expect(updated?.reclaimTxid).toBe('aa'.repeat(32))

    expect(removePendingInvite(scope, newer.bearerAccount.claimIdHex)).toBe(
      true,
    )
    expect(removePendingInvite(scope, 'missing-id')).toBe(false)
    expect(listPendingInvites(scope).map(i => i.id)).toEqual([
      older.bearerAccount.claimIdHex,
    ])
  })

  it('falls back to in-memory storage when localStorage throws', () => {
    const scope = { profileId: 'slot-0', networkMode: 'testnet' as const }
    const link = makeClaimUrl(12)
    const getSpy = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage blocked')
      })
    const setSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage blocked')
      })
    try {
      recordPendingInvite(scope, {
        id: link.bearerAccount.claimIdHex,
        url: link.url,
        chainIdentifier: 'lotus-testnet',
        networkMode: 'testnet',
        amountDisplay: '5 tXPI',
        createdAt: 5000,
      })
      expect(listPendingInvites(scope)).toHaveLength(1)
      expect(listPendingInvites(scope)[0]?.id).toBe(
        link.bearerAccount.claimIdHex,
      )
    } finally {
      getSpy.mockRestore()
      setSpy.mockRestore()
    }
  })
})

describe('reclaimPendingInvite', () => {
  beforeEach(() => {
    resetPendingInvitesForTest()
  })

  it('marks invite reclaimed with txid when on-chain sweep returns swept', async () => {
    const scope = { profileId: 'slot-0', networkMode: 'testnet' as const }
    const created = makeClaimUrl(21)
    const entry = recordPendingInvite(scope, {
      id: created.bearerAccount.claimIdHex,
      url: created.url,
      chainIdentifier: 'lotus-testnet',
      networkMode: 'testnet',
      amountDisplay: '5 tXPI',
      createdAt: 1000,
    })

    const sweepRunner = jest.fn(async () => ({
      status: 'swept' as const,
      family: 'bitcoin' as const,
      kind: 'lotus' as const,
      chainIdentifier: 'lotus-testnet',
      txid: 'bb'.repeat(32),
      rawTxHex: '0100',
      fromAddress: created.bearerDestination.address,
      toAddress: 'txpi1receiver',
      observedBalanceAtomic: 6_006_800n,
      feeAtomic: 6_800n,
      sweptAmountAtomic: 6_000_000n,
      inputCount: 1,
    }))

    const result = await reclaimPendingInvite(scope, entry, { sweepRunner })
    expect(sweepRunner).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      outcome: 'reclaimed',
      txid: 'bb'.repeat(32),
      sweptAmountAtomic: 6_000_000n,
      amountDisplay: '6 tXPI',
      chainIdentifier: 'lotus-testnet',
    })

    const saved = listPendingInvites(scope)[0]
    expect(saved?.status).toBe('reclaimed')
    expect(saved?.reclaimTxid).toBe('bb'.repeat(32))
  })

  it('marks invite claimed when on-chain sweep returns empty_or_swept', async () => {
    const scope = { profileId: 'slot-0', networkMode: 'testnet' as const }
    const created = makeClaimUrl(22)
    const entry = recordPendingInvite(scope, {
      id: created.bearerAccount.claimIdHex,
      url: created.url,
      chainIdentifier: 'lotus-testnet',
      networkMode: 'testnet',
      amountDisplay: '5 tXPI',
      createdAt: 1000,
    })

    const sweepRunner = jest.fn(async () => ({
      status: 'empty_or_swept' as const,
      family: 'bitcoin' as const,
      kind: 'lotus' as const,
      chainIdentifier: 'lotus-testnet',
      fromAddress: created.bearerDestination.address,
      toAddress: 'txpi1receiver',
      observedBalanceAtomic: 0n,
      feeAtomic: 0n,
      sweptAmountAtomic: 0n as const,
      inputCount: 0,
    }))

    const result = await reclaimPendingInvite(scope, entry, { sweepRunner })
    expect(result).toEqual({
      outcome: 'already_claimed',
      chainIdentifier: 'lotus-testnet',
    })
    expect(listPendingInvites(scope)[0]?.status).toBe('claimed')
  })

  it('keeps invite pending when sweep throws an error', async () => {
    const scope = { profileId: 'slot-0', networkMode: 'testnet' as const }
    const created = makeClaimUrl(23)
    const entry = recordPendingInvite(scope, {
      id: created.bearerAccount.claimIdHex,
      url: created.url,
      chainIdentifier: 'lotus-testnet',
      networkMode: 'testnet',
      amountDisplay: '5 tXPI',
      createdAt: 1000,
    })

    const sweepRunner = jest.fn(async () => {
      throw new Error('network timeout')
    })

    await expect(
      reclaimPendingInvite(scope, entry, { sweepRunner }),
    ).rejects.toThrow('network timeout')

    expect(listPendingInvites(scope)[0]?.status).toBe('pending')
  })
})
