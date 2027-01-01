/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://app.rapture.im/"}
 */

import { mount, flushPromises } from '@vue/test-utils'
import InvitesPage from './InvitesPage.vue'
import { parseClaimLink } from '../../../packages/wallet/claim-link'
import {
  listPendingInvites,
  resetPendingInvitesForTest,
} from '../accounts/pending-invites'
import enUS from '../i18n/en-us'

const mockCopy = jest.fn()
jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: (...args: unknown[]) => mockCopy(...args),
}))

const mockCopiedNotify = jest.fn()
const mockErrorNotify = jest.fn()
const mockInfoNotify = jest.fn()
jest.mock('src/utils/notifications', () => ({
  addressCopiedNotify: () => mockCopiedNotify(),
  errorNotify: (...args: unknown[]) => mockErrorNotify(...args),
  infoNotify: (...args: unknown[]) => mockInfoNotify(...args),
}))

jest.mock('qrcode.vue', () => ({
  name: 'QrcodeVue',
  props: ['value'],
  template: '<div data-test="mock-qrcode" :data-value="value" />',
}))

const mockCanonicalAddress = jest
  .fn()
  .mockResolvedValue('0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3')
const mockLotusIdentityAddress = jest.fn<Promise<string | null>, [unknown?]>()
jest.mock('src/utils/own-address', () => ({
  getOwnCanonicalAddress: () => mockCanonicalAddress(),
  getOwnLotusIdentityAddress: (network?: unknown) =>
    mockLotusIdentityAddress(network),
  resolveActiveLotusNetwork: (chainId?: string) =>
    chainId === 'lotus-mainnet' ||
    chainId === 'lotus-testnet' ||
    chainId === 'lotus-regtest'
      ? chainId
      : 'lotus-testnet',
  sameCanonicalAddress: (a?: string | null, b?: string | null) =>
    Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase()),
}))

jest.mock('src/accounts/session', () => ({
  accountStatus: { status: 'ready' },
  accountSession: {
    initialize: jest.fn(async () => undefined),
  },
}))

const mockGoBack = jest.fn()
jest.mock('src/utils/navigation', () => ({
  goBack: (...args: unknown[]) => mockGoBack(...args),
}))

function translator(messages: unknown) {
  return (key: string, params?: Record<string, unknown>) => {
    let value: unknown = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages)
    if (typeof value === 'string' && params) {
      for (const [k, v] of Object.entries(params)) {
        value = value.replace(`{${k}}`, String(v))
      }
    }
    return typeof value === 'string' ? value : key
  }
}

describe('InvitesPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetPendingInvitesForTest()
    mockCopy.mockResolvedValue(undefined)
    mockLotusIdentityAddress.mockResolvedValue(null)
  })

  const mountPage = (
    props: Record<string, unknown> = {},
    mocks: Record<string, unknown> = {},
  ) =>
    mount(InvitesPage, {
      props: {
        address: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
        name: 'Shammah',
        ...props,
      },
      global: {
        mocks: {
          $t: translator(enUS),
          $route: { query: {} },
          $router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
          ...mocks,
        },
        stubs: {
          UiButton: {
            props: ['disable', 'label'],
            template:
              '<button :disabled="disable" :label="label">{{ label }}<slot /></button>',
          },
          UiInput: {
            props: ['modelValue', 'label'],
            template:
              '<div><input :value="modelValue" :aria-label="label" @input="$emit(\'update:modelValue\', $event.target.value)" /></div>',
          },
          ExtensionPopoutBtn: { template: '<div />' },
        },
      },
    })

  it('renders Funded Invites header and Create Funded Invite copy without Claim Link jargon', async () => {
    const wrapper = mountPage({ chainIdentifier: 'lotus-testnet' })
    await flushPromises()

    expect(wrapper.get('[data-test="invites-page-title"]').text()).toBe(
      'Funded Invites',
    )
    expect(wrapper.get('[data-test="invites-create-heading"]').text()).toBe(
      'Create Funded Invite',
    )
    expect(
      wrapper.get('[data-test="generate-claim-link-btn"]').attributes('label'),
    ).toBe('Generate Funded Invite')
    expect(wrapper.text()).not.toContain('Claim Link')
    wrapper.unmount()
  })

  it('returns to the safe `from` query param or defaults to /chat when Back is clicked', async () => {
    const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
    const fromQr = mountPage(
      {},
      { $route: { query: { from: '/qr' } }, $router: router },
    )
    await fromQr.get('[data-test="invites-back-btn"]').trigger('click')
    expect(mockGoBack).toHaveBeenLastCalledWith(router, '/qr')
    fromQr.unmount()

    const fromDefault = mountPage(
      {},
      { $route: { query: {} }, $router: router },
    )
    await fromDefault.get('[data-test="invites-back-btn"]').trigger('click')
    expect(mockGoBack).toHaveBeenLastCalledWith(router, '/chat')
    fromDefault.unmount()

    const fromUnsafe = mountPage(
      {},
      { $route: { query: { from: '//evil.example' } }, $router: router },
    )
    await fromUnsafe.get('[data-test="invites-back-btn"]').trigger('click')
    expect(mockGoBack).toHaveBeenLastCalledWith(router, '/chat')
    fromUnsafe.unmount()
  })

  it('enforces fee headroom (gift + sweep fee + reply stamp) and blocks unfunded invite exposure on insufficient balance', async () => {
    const prevBrand = process.env.APP_BRAND
    process.env.APP_BRAND = 'rapture'
    const fundBearer = jest.fn(async () => ({ txHash: '11'.repeat(32) }))
    try {
      const wrapper = mountPage({
        chainIdentifier: 'lotus-testnet',
        claimFundingExecutor: {
          getBalance: async () => 1_500_000n,
          estimateFundingFee: async () => 200n,
          sweepFeeRate: async () => ({
            relayAtomsPerKcu: 8000n,
            floorAtomsPerKcu: 2000n,
            dustLimitAtoms: 546n,
            height: 200,
          }),
          fundBearer,
        },
      })
      await flushPromises()

      await wrapper
        .get('[data-test="claim-link-amount-input"] input')
        .setValue('5')
      await wrapper
        .get('[data-test="generate-claim-link-btn"]')
        .trigger('click')
      await flushPromises()

      expect(fundBearer).not.toHaveBeenCalled()
      expect(
        wrapper.find('[data-test="generated-claim-link-output"]').exists(),
      ).toBe(false)
      expect(wrapper.get('[data-test="claim-link-funding-error"]').text()).toBe(
        enUS.sendStealthDialog.insufficientFunds,
      )
      expect(mockErrorNotify).toHaveBeenCalled()
      wrapper.unmount()
    } finally {
      if (prevBrand === undefined) {
        delete process.env.APP_BRAND
      } else {
        process.env.APP_BRAND = prevBrand
      }
    }
  })

  it('executes real funding to the derived Lotus bearer destination before exposing the brand-origin invite link and QR', async () => {
    const prevBrand = process.env.APP_BRAND
    process.env.APP_BRAND = 'rapture'
    let fundedRecipient = ''
    let fundedAmount = 0n
    const fundBearer = jest.fn(
      async (recipient: string, amountAtomic: bigint) => {
        fundedRecipient = recipient
        fundedAmount = amountAtomic
        return { txHash: '22'.repeat(32) }
      },
    )
    try {
      const wrapper = mountPage({
        chainIdentifier: 'lotus-testnet',
        claimFundingExecutor: {
          getBalance: async () => 25_000_000n,
          estimateFundingFee: async () => 200n,
          sweepFeeRate: async () => ({
            relayAtomsPerKcu: 8000n,
            floorAtomsPerKcu: 2000n,
            dustLimitAtoms: 546n,
            height: 200,
          }),
          fundBearer,
        },
      })
      await flushPromises()

      await wrapper
        .get('[data-test="claim-link-amount-input"] input')
        .setValue('5')
      await wrapper
        .get('[data-test="claim-link-note-input"] input')
        .setValue('Welcome to Rapture!')
      await wrapper
        .get('[data-test="generate-claim-link-btn"]')
        .trigger('click')
      await flushPromises()

      expect(fundBearer).toHaveBeenCalledTimes(1)
      expect(fundedRecipient).toMatch(/^txpi1[a-z0-9]+$/)
      expect(fundedAmount).toBe(6_000_000n + 6_800n)
      expect(
        wrapper.get('[data-test="claim-link-funding-summary"]').text(),
      ).toContain('6.0068')

      const output = wrapper.get('[data-test="generated-claim-link-output"]')
      const url = output.text().trim()
      expect(url.startsWith('https://app.rapture.im/#claim=')).toBe(true)

      const claimQr = wrapper.get('[data-test="generated-claim-link-qr"]')
      expect(claimQr.attributes('data-value')).toBe(url)
      expect(
        wrapper.get('[data-test="generated-claim-link-qr-caption"]').text(),
      ).toBe('Scan to accept invite & connect')

      expect(
        wrapper.get('[data-test="copy-claim-link-btn"]').attributes('label'),
      ).toBe('Copy Funded Invite Link')
      await wrapper.get('[data-test="copy-claim-link-btn"]').trigger('click')
      expect(mockCopy).toHaveBeenCalledWith(url)

      const parsed = parseClaimLink(url)
      expect(parsed).not.toBeNull()
      expect(parsed?.chainIdentifier).toBe('lotus-testnet')
      expect(parsed?.amountAtomic).toBe(5_000_000n)
      expect(parsed?.totalFundedAtomic).toBe(fundedAmount)
      expect(parsed?.bearerDestination.address).toBe(fundedRecipient)
      expect(parsed?.note).toBe('Welcome to Rapture!')
      wrapper.unmount()
    } finally {
      if (prevBrand === undefined) {
        delete process.env.APP_BRAND
      } else {
        process.env.APP_BRAND = prevBrand
      }
    }
  })

  it('funds no Lotus invite, and says why plainly, when the network reports no fee', async () => {
    const fundBearer = jest.fn(async () => ({ txHash: '33'.repeat(32) }))
    const getBalance = jest.fn(async () => 25_000_000n)
    const wrapper = mountPage({
      chainIdentifier: 'lotus-testnet',
      claimFundingExecutor: {
        getBalance,
        sweepFeeRate: async () => undefined,
        fundBearer,
      },
    })
    await flushPromises()

    await wrapper
      .get('[data-test="claim-link-amount-input"] input')
      .setValue('5')
    await flushPromises()
    expect(
      wrapper.find('[data-test="claim-link-funding-summary"]').exists(),
    ).toBe(false)
    await wrapper.get('[data-test="generate-claim-link-btn"]').trigger('click')
    await flushPromises()

    expect(getBalance).not.toHaveBeenCalled()
    expect(fundBearer).not.toHaveBeenCalled()
    expect(
      wrapper.find('[data-test="generated-claim-link-output"]').exists(),
    ).toBe(false)
    const shown = wrapper.get('[data-test="claim-link-funding-error"]').text()
    expect(shown).toBe(enUS.identityQr.networkFeeUnavailable)
    expect(shown).not.toMatch(/Chronik|UTXO|atoms|\bcu\b|kcu/i)
    wrapper.unmount()
  })

  it('persists funded invites across page unmount/remount and supports Copy, Show QR, Reclaim, and Dismiss', async () => {
    const prevBrand = process.env.APP_BRAND
    process.env.APP_BRAND = 'rapture'
    const fundBearer = jest.fn(async () => ({ txHash: '44'.repeat(32) }))
    const claimSweepRunner = jest.fn(async claim => ({
      status: 'swept' as const,
      family: 'bitcoin' as const,
      kind: 'lotus' as const,
      chainIdentifier: claim.chainIdentifier,
      txid: '55'.repeat(32),
      rawTxHex: '0100',
      fromAddress: claim.bearerDestination.address,
      toAddress: 'txpi1senderwallet',
      observedBalanceAtomic: 6_006_800n,
      feeAtomic: 6_800n,
      sweptAmountAtomic: 6_000_000n,
      inputCount: 1,
    }))
    try {
      const wrapper = mountPage({
        chainIdentifier: 'lotus-testnet',
        claimFundingExecutor: {
          getBalance: async () => 25_000_000n,
          estimateFundingFee: async () => 200n,
          sweepFeeRate: async () => ({
            relayAtomsPerKcu: 8000n,
            floorAtomsPerKcu: 2000n,
            dustLimitAtoms: 546n,
            height: 200,
          }),
          fundBearer,
        },
        claimSweepRunner,
      })
      await flushPromises()

      expect(
        wrapper.find('[data-test="pending-invites-section"]').exists(),
      ).toBe(false)

      await wrapper
        .get('[data-test="claim-link-amount-input"] input')
        .setValue('5')
      await wrapper
        .get('[data-test="claim-link-note-input"] input')
        .setValue('Dinner split')
      await wrapper
        .get('[data-test="generate-claim-link-btn"]')
        .trigger('click')
      await flushPromises()

      const createdUrl = wrapper
        .get('[data-test="generated-claim-link-output"]')
        .text()
        .trim()
      expect(
        wrapper.find('[data-test="pending-invites-section"]').exists(),
      ).toBe(true)
      expect(wrapper.get('[data-test="pending-invite-note"]').text()).toBe(
        'Dinner split',
      )
      expect(wrapper.get('[data-test="pending-invite-status"]').text()).toBe(
        enUS.identityQr.inviteStatusPending,
      )

      wrapper.unmount()

      const reopened = mountPage({
        chainIdentifier: 'lotus-testnet',
        claimSweepRunner,
      })
      await flushPromises()

      expect(
        reopened.find('[data-test="pending-invites-section"]').exists(),
      ).toBe(true)

      await reopened
        .get('[data-test="pending-invite-copy-btn"]')
        .trigger('click')
      expect(mockCopy).toHaveBeenCalledWith(createdUrl)
      expect(mockCopiedNotify).toHaveBeenCalled()

      expect(reopened.find('[data-test="pending-invite-qr"]').exists()).toBe(
        false,
      )
      await reopened.get('[data-test="pending-invite-qr-btn"]').trigger('click')
      expect(
        reopened
          .get('[data-test="pending-invite-qr"]')
          .attributes('data-value'),
      ).toBe(createdUrl)

      await reopened
        .get('[data-test="pending-invite-reclaim-btn"]')
        .trigger('click')
      await flushPromises()

      expect(claimSweepRunner).toHaveBeenCalledTimes(1)
      expect(reopened.get('[data-test="pending-invite-status"]').text()).toBe(
        enUS.identityQr.inviteStatusReclaimed,
      )
      expect(reopened.get('[data-test="pending-invite-feedback"]').text()).toBe(
        enUS.identityQr.reclaimSuccess.replace('{amount}', '6 tXPI'),
      )
      expect(mockInfoNotify).toHaveBeenCalled()

      await reopened
        .get('[data-test="pending-invite-dismiss-btn"]')
        .trigger('click')
      await flushPromises()
      expect(
        reopened.find('[data-test="pending-invites-section"]').exists(),
      ).toBe(false)
      expect(
        listPendingInvites({ profileId: 'slot-0', networkMode: 'mainnet' }),
      ).toHaveLength(0)

      reopened.unmount()
    } finally {
      if (prevBrand === undefined) {
        delete process.env.APP_BRAND
      } else {
        process.env.APP_BRAND = prevBrand
      }
    }
  })

  it('marks pending invite as Claimed with plain-English message when already claimed on-chain', async () => {
    const claimSweepRunner = jest.fn(async claim => ({
      status: 'empty_or_swept' as const,
      family: 'bitcoin' as const,
      kind: 'lotus' as const,
      chainIdentifier: claim.chainIdentifier,
      fromAddress: claim.bearerDestination.address,
      toAddress: 'txpi1senderwallet',
      observedBalanceAtomic: 0n,
      feeAtomic: 0n,
      sweptAmountAtomic: 0n as const,
      inputCount: 0,
    }))

    const wrapper = mountPage({
      chainIdentifier: 'lotus-testnet',
      claimFundingExecutor: {
        getBalance: async () => 25_000_000n,
        estimateFundingFee: async () => 200n,
        sweepFeeRate: async () => ({
          relayAtomsPerKcu: 8000n,
          floorAtomsPerKcu: 2000n,
          dustLimitAtoms: 546n,
          height: 200,
        }),
        fundBearer: async () => ({ txHash: '66'.repeat(32) }),
      },
      claimSweepRunner,
    })
    await flushPromises()

    await wrapper
      .get('[data-test="claim-link-amount-input"] input')
      .setValue('5')
    await wrapper.get('[data-test="generate-claim-link-btn"]').trigger('click')
    await flushPromises()

    await wrapper
      .get('[data-test="pending-invite-reclaim-btn"]')
      .trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-test="pending-invite-status"]').text()).toBe(
      enUS.identityQr.inviteStatusClaimed,
    )
    expect(wrapper.get('[data-test="pending-invite-feedback"]').text()).toBe(
      enUS.identityQr.reclaimAlreadyClaimed,
    )
    expect(
      wrapper.find('[data-test="pending-invite-dismiss-btn"]').exists(),
    ).toBe(true)
    wrapper.unmount()
  })

  it('reuses recently fetched Lotus sweep fee rate and runs balance/fee/fund inside a single withFundingPass', async () => {
    const callOrder: string[] = []
    const sweepFeeRate = jest.fn(async () => ({
      relayAtomsPerKcu: 8000n,
      floorAtomsPerKcu: 2000n,
      dustLimitAtoms: 546n,
      height: 200,
    }))
    const getBalance = jest.fn(async () => {
      callOrder.push('getBalance')
      return 25_000_000n
    })
    const estimateFundingFee = jest.fn(async () => {
      callOrder.push('estimateFundingFee')
      return 200n
    })
    const fundBearer = jest.fn(async () => {
      callOrder.push('fundBearer')
      return { txHash: '77'.repeat(32) }
    })
    const withFundingPass = jest.fn(async <T>(fn: () => Promise<T>) => {
      callOrder.push('pass:start')
      try {
        return await fn()
      } finally {
        callOrder.push('pass:end')
      }
    })

    const wrapper = mountPage({
      chainIdentifier: 'lotus-testnet',
      claimFundingExecutor: {
        getBalance,
        estimateFundingFee,
        sweepFeeRate,
        withFundingPass,
        fundBearer,
      },
    })
    await flushPromises()
    // Page mount fetched sweepFeeRate once.
    expect(sweepFeeRate).toHaveBeenCalledTimes(1)

    await wrapper
      .get('[data-test="claim-link-amount-input"] input')
      .setValue('5')
    await wrapper.get('[data-test="generate-claim-link-btn"]').trigger('click')
    await flushPromises()

    // Clicking Generate within 60s reuses the fresh sweepFeeRate without re-fetching.
    expect(sweepFeeRate).toHaveBeenCalledTimes(1)
    expect(withFundingPass).toHaveBeenCalledTimes(1)
    expect(callOrder[0]).toBe('pass:start')
    expect(callOrder[callOrder.length - 1]).toBe('pass:end')
    expect(callOrder).toContain('getBalance')
    expect(callOrder).toContain('estimateFundingFee')
    expect(callOrder).toContain('fundBearer')
    expect(fundBearer).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
