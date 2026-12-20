/** @jest-environment jsdom */

import { enableAutoUnmount, shallowMount } from '@vue/test-utils'
import { computed, nextTick, ref } from 'vue'
enableAutoUnmount(afterEach)

import Receive from './Receive.vue'
import enUS from 'src/i18n/en-us'
import { copyToClipboard } from 'src/utils/clipboard'

jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: jest.fn(() => Promise.resolve()),
}))

const mockBalance = ref<bigint | null>(null)
const mockTicker = ref('tXPI')
const mockFormattedBalance = ref('0 tXPI')
const mockExactBalance = ref<string | undefined>(undefined)
const mockLoaded = ref(false)
const mockHasError = ref(false)
const mockStampAddress = ref('')

jest.mock('src/composables/useChainBalance', () => ({
  useMainBalance: () => ({
    balance: computed(() => mockBalance.value),
    ticker: computed(() => mockTicker.value),
    formattedBalance: computed(() => mockFormattedBalance.value),
    exactBalance: computed(() => mockExactBalance.value),
    loaded: computed(() => mockLoaded.value),
    hasError: computed(() => mockHasError.value),
  }),
}))

jest.mock('src/composables/useStampReceiveAddress', () => ({
  useStampReceiveAddress: () => ({
    address: computed(() => mockStampAddress.value),
  }),
}))

function t(key: string, params?: Record<string, unknown>): string {
  const value = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], enUS)
  if (typeof value !== 'string') return key
  if (!params) return value
  return value.replace(/\{(\w+)\}/g, (_match, k: string) =>
    params[k] !== undefined ? String(params[k]) : `{${k}}`,
  )
}

jest.mock('vue-router', () => ({
  useRouter: () => ({ go: jest.fn(), push: jest.fn() }),
}))
jest.mock('qrcode.vue', () => ({ template: '<div />' }))
jest.mock('src/utils/notifications', () => ({
  addressCopiedNotify: jest.fn(),
  errorNotify: jest.fn(),
}))

describe('Receive balance and active stamp-chain address', () => {
  beforeEach(() => {
    mockBalance.value = null
    mockTicker.value = 'tXPI'
    mockFormattedBalance.value = '0 tXPI'
    mockExactBalance.value = undefined
    mockLoaded.value = false
    mockHasError.value = false
    mockStampAddress.value =
      'txpi1pksskwqchrkqxpsrv577gn800arlx2w56gn8uzgy7f50snwp6efqq4g47nzhl'
    jest.mocked(copyToClipboard).mockClear()
  })

  function mountReceive() {
    return shallowMount(Receive, {
      global: {
        mocks: { $t: t },
        stubs: {
          ...Object.fromEntries(
            [
              'UiPageContainer',
              'UiPage',
              'UiCard',
              'UiCardSection',
              'UiCardActions',
              'UiSeparator',
            ].map(n => [n, { template: '<div><slot /></div>' }]),
          ),
          UiInput: { template: '<div><slot name="after" /></div>' },
          UiButton: {
            props: ['disable'],
            template: '<button :disabled="disable"><slot /></button>',
          },
          QrcodeVue: {
            props: ['value'],
            template: '<div data-testid="receive-qr" :data-value="value" />',
          },
        },
      },
    })
  }

  it('shows a dash, not 0, until loaded, and an inline error on failure', async () => {
    mockHasError.value = true
    const wrapper = mountReceive()
    const region = wrapper.get('[data-testid="receive-balance"]')
    expect(region.text()).toBe('\u2014')
    expect(wrapper.get('[data-testid="receive-balance-error"]').text()).toBe(
      'Balance unavailable. Retrying.',
    )

    mockHasError.value = false
    mockLoaded.value = true
    mockBalance.value = 0n
    mockFormattedBalance.value = '0 tXPI'
    await nextTick()
    expect(region.text()).toBe('0 tXPI')
    expect(wrapper.find('[data-testid="receive-balance-error"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  it('exposes the balance as a labelled polite live region that does not re-announce', async () => {
    const wrapper = mountReceive()
    const region = wrapper.get('[data-testid="receive-balance"]')
    expect(region.attributes('role')).toBe('status')
    expect(region.attributes('aria-live')).toBe('polite')
    const labelId = region.attributes('aria-labelledby')
    expect(labelId).toBeTruthy()
    expect(wrapper.get(`#${labelId}`).text()).toBe('Wallet Status')
    expect(region.text()).toBe('\u2014')

    const node = region.element
    mockLoaded.value = true
    mockBalance.value = 50_000n
    mockFormattedBalance.value = '0.05 tXPI'
    await nextTick()
    expect(wrapper.get('[data-testid="receive-balance"]').element).toBe(node)
    expect(region.text()).toBe('0.05 tXPI')
    wrapper.unmount()
  })

  it('shows zero-balance hint only for a real loaded zero balance (#316)', async () => {
    const wrapper = mountReceive()
    const hint = '[data-testid="receive-no-funds-hint"]'
    expect(wrapper.find(hint).exists()).toBe(false)

    // A failed fetch must not look like an empty wallet.
    mockHasError.value = true
    await nextTick()
    expect(wrapper.find(hint).exists()).toBe(false)

    mockHasError.value = false
    mockLoaded.value = true
    mockBalance.value = 0n
    await nextTick()
    expect(wrapper.find(hint).exists()).toBe(true)
    expect(wrapper.get(hint).text()).toContain('tXPI')
    expect(wrapper.get(hint).text()).not.toContain('MON')

    mockBalance.value = 50_000n
    mockFormattedBalance.value = '0.05 tXPI'
    await nextTick()
    expect(wrapper.find(hint).exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders and copies the active Stamp chain receive address reactively', async () => {
    mockLoaded.value = true
    mockBalance.value = 50_000n
    mockFormattedBalance.value = '0.05 tXPI'
    const wrapper = mountReceive()
    await nextTick()

    expect(wrapper.vm.displayAddress).toBe(mockStampAddress.value)
    expect(
      wrapper.get('[data-testid="receive-qr"]').attributes('data-value'),
    ).toBe(mockStampAddress.value)
    await wrapper.get('[data-testid="receive-copy-address"]').trigger('click')
    expect(copyToClipboard).toHaveBeenCalledWith(mockStampAddress.value)

    mockStampAddress.value = ''
    await nextTick()
    expect(wrapper.find('[data-testid="receive-qr"]').exists()).toBe(false)
    expect(
      wrapper
        .get('[data-testid="receive-copy-address"]')
        .attributes('disabled'),
    ).toBeDefined()
    wrapper.unmount()
  })
})
