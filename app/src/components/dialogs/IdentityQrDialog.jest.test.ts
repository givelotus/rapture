/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://app.rapture.im/"}
 */

import { mount, flushPromises } from '@vue/test-utils'
import IdentityQrDialog, {
  extractScannablePeerTarget,
} from './IdentityQrDialog.vue'
import IdentityQrPage from '../../pages/IdentityQrPage.vue'
import * as extensionRuntime from '../../../src-bex/runtime-adapter'
import { setOwnUsername } from 'src/utils/own-username'
import {
  createClaimLink,
  parseClaimLink,
} from '../../../../packages/wallet/claim-link'
import {
  listPendingInvites,
  resetPendingInvitesForTest,
} from '../../accounts/pending-invites'
import enUS from '../../i18n/en-us'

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

const mockBackupCodex32 = jest.fn(async () => [
  'ms12frankshareone',
  'ms12franksharetwo',
  'ms12franksharethree',
])
jest.mock('src/accounts/session', () => ({
  accountStatus: { status: 'ready' },
  accountSession: {
    initialize: jest.fn(async () => undefined),
    backupCodex32: (...args: unknown[]) => mockBackupCodex32(...args),
  },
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

describe('IdentityQrDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetPendingInvitesForTest()
    mockCopy.mockResolvedValue(undefined)
    mockLotusIdentityAddress.mockResolvedValue(null)
  })

  const mountDialog = (props = {}, options = {}) => {
    return mount(IdentityQrDialog, {
      props: {
        modelValue: true,
        address: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
        name: 'Shammah',
        avatar: 'shammah.png',
        ...props,
      },
      global: {
        mocks: { $t: translator(enUS) },
        stubs: {
          UiDialog: {
            props: ['open'],
            template:
              '<div v-if="open" data-test="identity-qr-dialog"><slot /></div>',
          },
          UiButton: {
            props: ['disable', 'label'],
            template:
              '<button :disabled="disable" :label="label">{{ label }}<slot /></button>',
          },
          UiInput: {
            props: ['modelValue'],
            template:
              '<div><input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" /><slot name="append" /></div>',
          },
        },
        ...options,
      },
    })
  }

  it.each([true, false])(
    'exposes browser-extension sync when available without a runtime override (inline=%s)',
    async inline => {
      const syncSpy = jest
        .spyOn(extensionRuntime, 'isAccountSyncAvailable')
        .mockReturnValue(true)
      try {
        const wrapper = mountDialog({ inline })
        await flushPromises()
        expect(
          wrapper
            .get('[data-test="sync-account-bridge-btn"]')
            .attributes('label'),
        ).toBe(enUS.accountSync.send)
        expect(
          wrapper.find('[data-test="identity-qr-sync-pin"]').exists(),
        ).toBe(false)
        expect(mockBackupCodex32).not.toHaveBeenCalled()
        wrapper.unmount()
      } finally {
        syncSpy.mockRestore()
      }
    },
  )

  it.each([true, false])(
    'hides browser-extension sync button when PIN sync is unavailable on this runtime (inline=%s)',
    async inline => {
      const syncSpy = jest
        .spyOn(extensionRuntime, 'isAccountSyncAvailable')
        .mockReturnValue(false)
      try {
        const wrapper = mountDialog({ inline })
        await flushPromises()
        expect(
          wrapper.find('[data-test="sync-account-bridge-btn"]').exists(),
        ).toBe(false)
        expect(
          wrapper.find('[data-test="open-dapp-bridge-btn"]').exists(),
        ).toBe(true)
        wrapper.unmount()
      } finally {
        syncSpy.mockRestore()
      }
    },
  )

  describe.each([
    ['sync-account-bridge-btn', '/account-sync/send'],
    ['open-dapp-bridge-btn', '/dapp-bridge'],
  ])('QR action %s', (button, destination) => {
    it.each([true, false])(
      'navigates once and only closes the dialog (inline=%s)',
      async inline => {
        const syncSpy = jest
          .spyOn(extensionRuntime, 'isAccountSyncAvailable')
          .mockReturnValue(true)
        try {
          const push = jest.fn()
          const wrapper = mountDialog(
            { inline },
            { mocks: { $t: translator(enUS), $router: { push } } },
          )
          await wrapper.get(`[data-test="${button}"]`).trigger('click')
          expect(push).toHaveBeenCalledTimes(1)
          expect(push).toHaveBeenCalledWith(destination)
          expect(wrapper.emitted('update:modelValue')).toEqual(
            inline ? undefined : [[false]],
          )
          expect(mockBackupCodex32).not.toHaveBeenCalled()
          expect(
            wrapper.find('[data-test="identity-qr-sync-pin"]').exists(),
          ).toBe(false)
          wrapper.unmount()
        } finally {
          syncSpy.mockRestore()
        }
      },
    )
  })

  it('shows no username when the relay has not confirmed one, whatever the profile has saved', async () => {
    setOwnUsername(null)
    const wrapper = mountDialog()
    await flushPromises()
    expect(wrapper.find('[data-test="identity-qr-username"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="identity-qr-name"]').text()).toBe(
      'Shammah',
    )
  })

  it('renders user identity, name, username, and scannable QR code', async () => {
    // The username shown is the one the relay confirms this account holds.
    setOwnUsername('shammah')
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.find('[data-test="identity-qr-name"]').text()).toBe(
      'Shammah',
    )
    expect(wrapper.find('[data-test="identity-qr-username"]').text()).toBe(
      'shammah',
    )
    expect(
      wrapper.find('[data-test="identity-qr-code"]').attributes('data-value'),
    ).toBe('0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3')
  })

  it('resolves own canonical address when address prop is not passed', async () => {
    const wrapper = mountDialog({ address: '' })
    await flushPromises()

    expect(mockCanonicalAddress).toHaveBeenCalled()
    expect(
      wrapper.find('[data-test="identity-qr-code"]').attributes('data-value'),
    ).toBe('0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3')
  })

  it('displays own Lotus identity address (xpi1p.../txpi1p...) in QR, input, copy, and invite link', async () => {
    const LOTUS_ADDR =
      'txpi1p7t5h8y8l2r9q5j4k6m3n2p8v0w1x2y3z4a5b6c7d8e9f0g1h2j3k4l5m6n'
    setOwnUsername(null)
    mockLotusIdentityAddress.mockResolvedValue(LOTUS_ADDR)

    const wrapper = mountDialog({ address: '' })
    await flushPromises()

    expect(
      wrapper.find('[data-test="identity-qr-code"]').attributes('data-value'),
    ).toBe(LOTUS_ADDR)
    expect(
      wrapper.find('[data-test="identity-address-input"] input').element,
    ).toHaveProperty('value', LOTUS_ADDR)

    await wrapper
      .find('[data-test="copy-identity-address-btn"]')
      .trigger('click')
    expect(mockCopy).toHaveBeenCalledWith(LOTUS_ADDR)

    await wrapper.find('[data-test="copy-invite-link-btn"]').trigger('click')
    expect(mockCopy).toHaveBeenCalledWith(
      expect.stringContaining(
        `/#/onboard?peer=${encodeURIComponent(LOTUS_ADDR)}`,
      ),
    )
    wrapper.unmount()
  })

  it('prefers own Lotus identity address even when own 0x address prop is passed, but respects explicit third-party address props', async () => {
    const LOTUS_ADDR =
      'xpi1p7t5h8y8l2r9q5j4k6m3n2p8v0w1x2y3z4a5b6c7d8e9f0g1h2j3k4l5m6n'
    mockLotusIdentityAddress.mockResolvedValue(LOTUS_ADDR)

    const ownWrapper = mountDialog({
      address: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
      chainIdentifier: 'lotus-mainnet',
    })
    await flushPromises()
    expect(
      ownWrapper
        .find('[data-test="identity-qr-code"]')
        .attributes('data-value'),
    ).toBe(LOTUS_ADDR)
    ownWrapper.unmount()

    const otherAddr = '0x2222222222222222222222222222222222222222'
    const otherWrapper = mountDialog({ address: otherAddr })
    await flushPromises()
    expect(
      otherWrapper
        .find('[data-test="identity-qr-code"]')
        .attributes('data-value'),
    ).toBe(otherAddr)
    otherWrapper.unmount()
  })

  it('copies address to clipboard and fires notification', async () => {
    const wrapper = mountDialog()
    await flushPromises()

    const copyBtn = wrapper.find('[data-test="copy-identity-address-btn"]')
    expect(copyBtn.exists()).toBe(true)

    await copyBtn.trigger('click')
    expect(mockCopy).toHaveBeenCalledWith(
      '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
    )
    expect(mockCopiedNotify).toHaveBeenCalled()
  })

  it('emits go-to-wallet and update:modelValue false on clicking Go to Wallet button', async () => {
    const mockRouterPush = jest.fn()
    const wrapper = mountDialog(
      {},
      {
        mocks: {
          $t: translator(enUS),
          $router: { push: mockRouterPush },
        },
      },
    )
    await flushPromises()

    const walletBtn = wrapper.find('[data-test="identity-dialog-goto-wallet"]')
    expect(walletBtn.exists()).toBe(true)

    await walletBtn.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    expect(wrapper.emitted('go-to-wallet')).toBeTruthy()
    expect(mockRouterPush).toHaveBeenCalledWith('/wallet')
  })

  it('renders both the live camera QR scanner and own QR code on the same screen', async () => {
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.find('[data-test="identity-qr-scanner"]').exists()).toBe(
      true,
    )
    expect(
      wrapper.find('[data-test="identity-qr-scanner-video"]').exists(),
    ).toBe(true)
    expect(wrapper.find('[data-test="identity-qr-code"]').exists()).toBe(true)
  })

  it('renders inline without a modal dialog wrapper when inline is true and does not auto-open camera until requested', async () => {
    const wrapper = mountDialog({ inline: true })
    await flushPromises()

    expect(wrapper.find('.identity-qr-inline-wrapper').exists()).toBe(true)
    expect(wrapper.find('.identity-qr-card--inline').exists()).toBe(true)
    expect(wrapper.find('[data-test="identity-qr-scanner"]').exists()).toBe(
      true,
    )
    expect(
      wrapper.find('[data-test="identity-qr-scanner-video"]').exists(),
    ).toBe(false)
    expect(wrapper.find('[data-test="start-qr-camera-btn"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="identity-qr-code"]').exists()).toBe(true)

    await wrapper.find('[data-test="start-qr-camera-btn"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.find('[data-test="identity-qr-scanner-video"]').exists(),
    ).toBe(true)

    await wrapper.find('[data-test="stop-qr-camera-btn"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.find('[data-test="identity-qr-scanner-video"]').exists(),
    ).toBe(false)
  })

  it.each([true, false])(
    'renders dark-ink QR caption class inside white QR frame so it stays readable in Dark Mode (inline=%s, #2169)',
    async inline => {
      const wrapper = mountDialog({ inline })
      await flushPromises()
      const caption = wrapper.get('[data-test="identity-qr-caption"]')
      expect(caption.classes()).toContain('identity-qr-caption')
      expect(caption.classes()).not.toContain('text-grey-7')
      expect(caption.text()).toBe(enUS.profileDialog.scanPrompt)
      wrapper.unmount()
    },
  )

  it('uses active brand accountSyncOrigin (https://app.rapture.im for rapture) for invite links without hardcoded domains', async () => {
    const prevBrand = process.env.APP_BRAND
    process.env.APP_BRAND = 'rapture'
    try {
      setOwnUsername(null)
      const wrapperNoHandle = mountDialog({ inline: true })
      await flushPromises()
      await wrapperNoHandle
        .get('[data-test="copy-invite-link-btn"]')
        .trigger('click')
      expect(mockCopy).toHaveBeenCalledWith(
        'https://app.rapture.im/#/onboard?peer=0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3&peerName=Shammah',
      )
      wrapperNoHandle.unmount()

      mockCopy.mockClear()
      setOwnUsername('shammah')
      const wrapperWithHandle = mountDialog({ inline: true })
      await flushPromises()
      await wrapperWithHandle
        .get('[data-test="copy-invite-link-btn"]')
        .trigger('click')
      expect(mockCopy).toHaveBeenCalledWith('https://app.rapture.im/#/@shammah')
      wrapperWithHandle.unmount()
    } finally {
      if (prevBrand === undefined) {
        delete process.env.APP_BRAND
      } else {
        process.env.APP_BRAND = prevBrand
      }
      setOwnUsername(null)
    }
  })

  it('enforces fee headroom (gift + sweep fee + reply stamp) and blocks unfunded claim link exposure on insufficient balance', async () => {
    const prevBrand = process.env.APP_BRAND
    process.env.APP_BRAND = 'rapture'
    const fundBearer = jest.fn(async () => ({ txHash: '11'.repeat(32) }))
    try {
      const wrapper = mountDialog({
        inline: true,
        chainIdentifier: 'lotus-testnet',
        claimFundingExecutor: {
          getBalance: async () => 1_500_000n, // below 5 XPI gift + 1 XPI reply stamp + sweep fee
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
        .get('[data-test="toggle-claim-link-creator-btn"]')
        .trigger('click')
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

  it('executes real funding to the derived Lotus bearer destination before exposing the brand-origin claim link', async () => {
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
      const wrapper = mountDialog({
        inline: true,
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
        .get('[data-test="toggle-claim-link-creator-btn"]')
        .trigger('click')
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
      // 5 XPI gift + 1 XPI reply stamp + the claim transaction's network fee at the rate read
      // from the network (850 cost units at 8 atoms each).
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
      ).toBe(enUS.identityQr.scanClaimLinkPrompt)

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

  it('funds no Lotus claim link, and says why plainly, when the network reports no fee', async () => {
    const fundBearer = jest.fn(async () => ({ txHash: '33'.repeat(32) }))
    const getBalance = jest.fn(async () => 25_000_000n)
    const wrapper = mountDialog({
      inline: true,
      chainIdentifier: 'lotus-testnet',
      claimFundingExecutor: {
        getBalance,
        sweepFeeRate: async () => undefined,
        fundBearer,
      },
    })
    await flushPromises()

    await wrapper
      .get('[data-test="toggle-claim-link-creator-btn"]')
      .trigger('click')
    await wrapper
      .get('[data-test="claim-link-amount-input"] input')
      .setValue('5')
    await flushPromises()
    // No total is shown that leaves the fee out.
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

  it('accepts valid #claim= URLs in extractScannablePeerTarget and routes them to /onboard#claim= in IdentityQrPage', () => {
    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
      senderName: 'Alice',
      amountAtomic: 5_000_000n,
      createdAtMs: 1720000700000,
    })
    const expected = `/onboard#claim=${created.fragmentToken}`
    expect(extractScannablePeerTarget(created.url)).toBe(expected)
    expect(extractScannablePeerTarget(`#claim=${created.fragmentToken}`)).toBe(
      expected,
    )
    expect(
      extractScannablePeerTarget('https://app.rapture.im/#claim=not-valid'),
    ).toBeNull()

    const replace = jest.fn()
    const page = mount(IdentityQrPage, {
      global: {
        mocks: {
          $t: translator(enUS),
          $route: { query: { mode: 'contact' } },
          $router: { replace },
        },
        stubs: {
          UiPageContainer: { template: '<div><slot /></div>' },
          UiPage: { template: '<div><slot /></div>' },
          IdentityQrDialog: { template: '<div />' },
        },
      },
    })
    ;(page.vm as unknown as { onScan: (scanned: string) => void }).onScan(
      created.url,
    )
    expect(replace).toHaveBeenCalledWith(expected)
    page.unmount()
  })

  it('persists funded invites across dialog close/reopen and supports Copy, Show QR, Reclaim, and Dismiss', async () => {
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
      const wrapper = mountDialog({
        inline: true,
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
        .get('[data-test="toggle-claim-link-creator-btn"]')
        .trigger('click')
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

      // Unmount (simulate closing the dialog) and remount: pending invite is still there!
      wrapper.unmount()

      const reopened = mountDialog({
        inline: false,
        chainIdentifier: 'lotus-testnet',
        claimSweepRunner,
      })
      await flushPromises()

      expect(
        reopened.find('[data-test="pending-invites-section"]').exists(),
      ).toBe(true)

      // Copy link
      await reopened
        .get('[data-test="pending-invite-copy-btn"]')
        .trigger('click')
      expect(mockCopy).toHaveBeenCalledWith(createdUrl)
      expect(mockCopiedNotify).toHaveBeenCalled()

      // Show QR & hide QR
      expect(reopened.find('[data-test="pending-invite-qr"]').exists()).toBe(
        false,
      )
      await reopened.get('[data-test="pending-invite-qr-btn"]').trigger('click')
      expect(
        reopened
          .get('[data-test="pending-invite-qr"]')
          .attributes('data-value'),
      ).toBe(createdUrl)

      // Reclaim sweeps funds back to sender and updates status to Reclaimed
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

      // Dismiss removes the reclaimed entry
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

    const wrapper = mountDialog({
      inline: true,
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
      .get('[data-test="toggle-claim-link-creator-btn"]')
      .trigger('click')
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
})
