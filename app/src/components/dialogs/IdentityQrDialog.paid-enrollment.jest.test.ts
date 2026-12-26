/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://app.rapture.im/"}
 */
import { mount, flushPromises } from '@vue/test-utils'
import IdentityQrDialog from './IdentityQrDialog.vue'
import enUS from '../../i18n/en-us'

jest.mock('qrcode.vue', () => ({
  name: 'QrcodeVue',
  props: ['value'],
  template: '<div data-test="mock-qrcode" :data-value="value" />',
}))

jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: jest.fn(async () => undefined),
}))

jest.mock('src/utils/notifications', () => ({
  addressCopiedNotify: jest.fn(),
  errorNotify: jest.fn(),
  infoNotify: jest.fn(),
}))

jest.mock('src/utils/own-address', () => ({
  getOwnCanonicalAddress: jest.fn(
    async () => '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
  ),
  getOwnLotusIdentityAddress: jest.fn(async () => null),
  resolveActiveLotusNetwork: () => 'lotus-testnet',
  sameCanonicalAddress: (a?: string | null, b?: string | null) =>
    Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase()),
}))

jest.mock('src/accounts/session', () => ({
  accountStatus: { status: 'ready' },
  accountSession: {
    initialize: jest.fn(async () => undefined),
  },
}))

function translate(key: string, params?: Record<string, unknown>): string {
  let value: unknown = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], enUS)
  if (typeof value === 'string' && params) {
    for (const [k, v] of Object.entries(params)) {
      value = value.replace(`{${k}}`, String(v))
    }
  }
  return typeof value === 'string' ? value : key
}

describe('IdentityQrDialog — paid enrollment invite defaults', () => {
  test('defaults funded invite amount to minEnrollmentBurnAtoms + 5 XPI starter coins and shows plain-English hint', async () => {
    const wrapper = mount(IdentityQrDialog, {
      props: {
        modelValue: true,
        inline: true,
        address: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
        chainIdentifier: 'lotus-testnet',
        enrollmentPolicyLoader: async () => ({
          minEnrollmentBurnAtoms: 10_000_000n,
          lotusPaymentNetwork: 'lotus-testnet',
        }),
      },
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await wrapper
      .find('[data-test="toggle-claim-link-creator-btn"]')
      .trigger('click')
    await flushPromises()

    const amountInput = wrapper.find(
      '[data-test="claim-link-amount-input"] input',
    )
    expect((amountInput.element as HTMLInputElement).value).toBe('15')

    const hint = wrapper.find('[data-test="claim-link-enrollment-hint"]')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('10 tXPI')
    expect(hint.text()).toContain('starter coins')

    // User can still choose a larger amount freely
    await amountInput.setValue('25')
    await flushPromises()
    expect((amountInput.element as HTMLInputElement).value).toBe('25')

    wrapper.unmount()
  })

  test('P2-1: programmatic default assignment does not mark amount as user-edited', async () => {
    let feeAtoms = 10_000_000n
    const wrapper = mount(IdentityQrDialog, {
      props: {
        modelValue: true,
        inline: true,
        address: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
        chainIdentifier: 'lotus-testnet',
        enrollmentPolicyLoader: async () => ({
          minEnrollmentBurnAtoms: feeAtoms,
          lotusPaymentNetwork: 'lotus-testnet',
        }),
      },
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await wrapper
      .find('[data-test="toggle-claim-link-creator-btn"]')
      .trigger('click')
    await flushPromises()
    expect(
      (
        wrapper.find('[data-test="claim-link-amount-input"] input')
          .element as HTMLInputElement
      ).value,
    ).toBe('15')

    // Close and reopen after policy updates (without user editing amount)
    feeAtoms = 20_000_000n
    await wrapper
      .find('[data-test="toggle-claim-link-creator-btn"]')
      .trigger('click')
    await wrapper
      .find('[data-test="toggle-claim-link-creator-btn"]')
      .trigger('click')
    await flushPromises()
    expect(
      (
        wrapper.find('[data-test="claim-link-amount-input"] input')
          .element as HTMLInputElement
      ).value,
    ).toBe('25')

    wrapper.unmount()
  })
})
