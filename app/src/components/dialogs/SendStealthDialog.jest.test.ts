/** @jest-environment jsdom */
import { ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import SendStealthDialog from './SendStealthDialog.vue'
const mockActiveBalance = ref<bigint | null>(null)
const mockBalanceLoaded = ref(false)
const mockStampChain = ref({ chainId: 'monad-testnet' })
jest.mock('../../composables/useBalance', () => ({
  useBalance: () => ({
    balance: mockActiveBalance,
    loaded: mockBalanceLoaded,
    formattedSpendable: '',
  }),
}))
jest.mock('../../composables/useStampChain', () => ({
  useStampChain: () => ({
    stampChain: mockStampChain,
  }),
}))
import enUS from '../../i18n/en-us'
import { stealthAssetKey } from '../../stealth-payments/options'
import type {
  StealthAssetOption,
  StealthDialogRequest,
} from '../../stealth-payments/options'

const assetMetadata: Omit<StealthAssetOption, 'key'>[] = [
  {
    chainIdentifier: 'monad-testnet',
    asset: { kind: 'native' },
    label: 'MONT · Monad Testnet',
    unit: 'MONT',
    decimals: 18,
    nativeUnit: 'MONT',
    nativeDecimals: 18,
    balanceAtomic: 50n * 10n ** 18n,
  },
  {
    chainIdentifier: 'xec-testnet',
    asset: { kind: 'native' },
    label: 'tXEC · eCash Testnet',
    unit: 'tXEC',
    decimals: 2,
    nativeUnit: 'tXEC',
    nativeDecimals: 2,
    balanceAtomic: 999800n,
  },
  {
    chainIdentifier: 'monad-testnet',
    asset: {
      kind: 'erc20',
      contractAddress: '0x534b2f3A21130d7a60830c2Df862319e593943A3',
    },
    label: 'USDC · Monad Testnet',
    unit: 'USDC',
    decimals: 6,
    nativeUnit: 'MONT',
    nativeDecimals: 18,
    balanceAtomic: 20000000n,
  },
]
const options: StealthAssetOption[] = assetMetadata.map(option => ({
  ...option,
  key: stealthAssetKey(option.chainIdentifier, option.asset),
}))
function translator(key: string) {
  const value = key
    .split('.')
    .reduce<unknown>(
      (object, part) => (object as Record<string, unknown>)?.[part],
      enUS,
    )
  return typeof value === 'string' ? value : key
}
function mountDialog(props = {}) {
  return mount(SendStealthDialog, {
    props: {
      address: 'recipient',
      contact: { name: 'Qwen' },
      options,
      ...props,
    },
    global: {
      mocks: { $t: translator },
      stubs: {
        UiSelect: {
          props: ['modelValue', 'options', 'disabled'],
          template:
            '<select :disabled="disabled" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option></select>',
        },
      },
    },
  })
}

describe('multiasset stealth send dialog', () => {
  beforeEach(() => {
    mockStampChain.value = { chainId: 'monad-testnet' }
  })

  it('offers the host supplied canonical native, tXEC and USDC options without a redundant review button', () => {
    const wrapper = mountDialog()
    expect(wrapper.text()).toContain('Qwen')
    expect(wrapper.findAll('option').map(option => option.text())).toEqual(
      options.map(option => option.label),
    )
    expect(wrapper.find('[data-testid="wallet-balance-value"]').text()).toBe(
      '50 MONT',
    )
    expect(wrapper.find('[data-testid="stealth-review-btn"]').exists()).toBe(
      false,
    )
    expect(
      wrapper
        .find('[data-testid="stealth-send-confirm-btn"]')
        .attributes('disabled'),
    ).toBeDefined()
  })

  it.each([
    [0, '1.000000000000000001', 1000000000000000001n],
    [1, '9998.01', 999801n],
    [2, '1.000001', 1000001n],
  ])(
    'sends exact atomic amount for option %s in one step',
    async (index, amount, expected) => {
      const wrapper = mountDialog({
        options: options.map(option => ({
          ...option,
          balanceAtomic: undefined,
        })),
      })
      await wrapper.find('select').setValue(options[index as number].key)
      await wrapper
        .find('[data-testid="stealth-amount-input"] input')
        .setValue(amount as string)
      expect(
        wrapper
          .find('[data-testid="stealth-send-confirm-btn"]')
          .attributes('disabled'),
      ).toBeUndefined()
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      const events = wrapper.emitted('send')!
      const request = events[events.length - 1][0] as StealthDialogRequest
      expect(request.amountAtomic).toBe(expected)
      expect(request.assetKey).toBe(options[index as number].key)
    },
  )

  it('rejects invalid, overprecision and uint256-overflow amounts', async () => {
    const wrapper = mountDialog()
    for (const amount of [
      '',
      '0',
      '-1',
      'NaN',
      '1e3',
      '1.0000000000000000001',
      (2n ** 256n).toString(),
    ]) {
      await wrapper
        .find('[data-testid="stealth-amount-input"] input')
        .setValue(amount)
      await wrapper.find('form').trigger('submit')
    }
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('displays inline validation error and disables send when amount exceeds available balance', async () => {
    const wrapper = mountDialog()
    await wrapper.find('select').setValue(options[0].key) // 50 MONT
    await wrapper
      .find('[data-testid="stealth-amount-input"] input')
      .setValue('51')
    expect(
      wrapper
        .find('[data-testid="stealth-amount-input"] .ui-input__error')
        .text(),
    ).toBe('Amount exceeds available balance')
    expect(
      wrapper
        .find('[data-testid="stealth-send-confirm-btn"]')
        .attributes('disabled'),
    ).toBeDefined()
    await wrapper.find('form').trigger('submit')
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('displays active wallet balance immediately when option balance is undefined', async () => {
    mockActiveBalance.value = 21699700000000000000n
    mockBalanceLoaded.value = true
    try {
      const unpopulatedOptions = options.map(o => ({
        ...o,
        balanceAtomic: undefined,
      }))
      const wrapper = mountDialog({ options: unpopulatedOptions })
      await wrapper.find('select').setValue(unpopulatedOptions[0].key) // MONT
      expect(wrapper.find('[data-testid="wallet-balance-value"]').text()).toBe(
        '21.6997 MONT',
      )
      await wrapper
        .find('[data-testid="stealth-amount-input"] input')
        .setValue('343214321')
      expect(
        wrapper
          .find('[data-testid="stealth-amount-input"] .ui-input__error')
          .text(),
      ).toBe('Amount exceeds available balance')
      expect(
        wrapper
          .find('[data-testid="stealth-send-confirm-btn"]')
          .attributes('disabled'),
      ).toBeDefined()
    } finally {
      mockActiveBalance.value = null
      mockBalanceLoaded.value = false
    }
  })

  describe('available for this payment', () => {
    const unpopulated = options.map(o => ({ ...o, balanceAtomic: undefined }))
    const usdc = unpopulated[2]
    const settle = () => new Promise(resolve => setTimeout(resolve, 0))
    const shown = (wrapper: ReturnType<typeof mountDialog>) =>
      wrapper.find('[data-testid="wallet-balance-value"]').text()

    it('reads the selected asset from its owner and shows the figure', async () => {
      const loadAvailable = jest.fn(async () => 12_500000n)
      const wrapper = mountDialog({ options: unpopulated, loadAvailable })
      await wrapper.find('select').setValue(usdc.key)
      expect(shown(wrapper)).toBe('…')
      await settle()
      expect(shown(wrapper)).toBe('12.5 USDC')
      expect(loadAvailable).toHaveBeenLastCalledWith(usdc)
      await wrapper
        .find('[data-testid="stealth-amount-input"] input')
        .setValue('13')
      expect(
        wrapper
          .find('[data-testid="stealth-amount-input"] .ui-input__error')
          .text(),
      ).toBe('Amount exceeds available balance')
    })

    it('says when it is only known at sending, or could not be read, instead of an endless "…"', async () => {
      const unknown = mountDialog({
        options: unpopulated,
        loadAvailable: async () => undefined,
      })
      await unknown.find('select').setValue(usdc.key)
      await settle()
      expect(shown(unknown)).toBe('Checked when you send')

      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined)
      const failed = mountDialog({
        options: unpopulated,
        loadAvailable: async () => {
          throw new Error('server response 429 {"requestUrl":"https://relay"}')
        },
      })
      await failed.find('select').setValue(usdc.key)
      await settle()
      expect(shown(failed)).toBe('Could not be checked now')
      expect(failed.text()).not.toContain('429')
      error.mockRestore()
      // A failed read does not block sending: the quote checks the funds.
      await failed
        .find('[data-testid="stealth-amount-input"] input')
        .setValue('1')
      expect(
        failed
          .find('[data-testid="stealth-send-confirm-btn"]')
          .attributes('disabled'),
      ).toBeUndefined()
    })

    it('keeps the latest selection when an older read answers late', async () => {
      let answerFirst!: (value: bigint) => void
      const loadAvailable = jest
        .fn()
        .mockImplementationOnce(
          () => new Promise<bigint>(resolve => (answerFirst = resolve)),
        )
        .mockImplementation(async () => 3n)
      const wrapper = mountDialog({ options: unpopulated, loadAvailable })
      await wrapper.find('select').setValue(usdc.key)
      await wrapper.find('select').setValue(unpopulated[1].key)
      await settle()
      answerFirst(99_000000n)
      await settle()
      expect(shown(wrapper)).toBe('0.03 tXEC')
    })
  })

  it('shows the available amount shortened like other balances, the exact amount in its title', () => {
    const precise = { ...options[0], balanceAtomic: 19946947777661965175n }
    const wrapper = mountDialog({ options: [precise] })
    const value = wrapper.find('[data-testid="wallet-balance-value"]')
    expect(value.text()).toBe('19.9469 MONT')
    expect(value.attributes('title')).toBe('19.946947777661965175 MONT')
  })

  it('drops a failure once another asset or amount is chosen, and shows the next one', async () => {
    const wrapper = mountDialog({
      quote: { status: 'error', message: 'Could not be sent' },
    })
    expect(wrapper.find('[data-testid="stealth-quote-error"]').exists()).toBe(
      true,
    )
    await wrapper.find('select').setValue(options[1].key)
    expect(wrapper.find('[data-testid="stealth-quote-error"]').exists()).toBe(
      false,
    )
    await wrapper.setProps({
      quote: { status: 'error', message: 'Still not sent' },
    })
    expect(wrapper.find('[data-testid="stealth-quote-error"]').text()).toBe(
      'Still not sent',
    )
  })

  it('defaults the selected asset to the active stamp chain when present in options', () => {
    const lotusOption: StealthAssetOption = {
      chainIdentifier: 'lotus-testnet',
      asset: { kind: 'native' },
      label: 'tXPI · Lotus Testnet',
      unit: 'tXPI',
      decimals: 6,
      nativeUnit: 'tXPI',
      nativeDecimals: 6,
      balanceAtomic: 42_500000n,
      key: stealthAssetKey('lotus-testnet', { kind: 'native' }),
    }
    mockStampChain.value = { chainId: 'lotus-testnet' }
    const wrapper = mountDialog({
      options: [...options, lotusOption],
    })
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe(
      lotusOption.key,
    )
    expect(wrapper.find('[data-testid="wallet-balance-value"]').text()).toBe(
      '42.5 tXPI',
    )
  })

  it('prefers the native asset on the active stamp chain over a token listed earlier, and falls back to options[0] when absent', () => {
    const reordered = [options[2], options[1], options[0]] // USDC (monad-testnet), tXEC, MONT (monad-testnet)
    mockStampChain.value = { chainId: 'monad-testnet' }
    const nativePreferred = mountDialog({ options: reordered })
    expect(
      (nativePreferred.find('select').element as HTMLSelectElement).value,
    ).toBe(options[0].key)

    mockStampChain.value = { chainId: 'lotus-testnet' }
    const fallback = mountDialog({ options })
    expect((fallback.find('select').element as HTMLSelectElement).value).toBe(
      options[0].key,
    )
  })

  it('consolidates the dialog form body into a single UiCardSection with compact vertical spacing', () => {
    const wrapper = mountDialog({
      quote: { status: 'error', message: 'Could not be sent' },
    })
    const sections = wrapper.findAll('.ui-card__section')
    expect(sections).toHaveLength(1)
    expect(
      sections[0].find('[data-testid="stealth-asset-select"]').exists(),
    ).toBe(true)
    expect(
      sections[0].find('[data-testid="wallet-balance-row"]').exists(),
    ).toBe(true)
    expect(
      sections[0].find('[data-testid="stealth-amount-input"]').exists(),
    ).toBe(true)
    expect(
      sections[0].find('[data-testid="stealth-memo-input"]').exists(),
    ).toBe(true)
    expect(
      sections[0].find('[data-testid="stealth-quote-error"]').exists(),
    ).toBe(true)
  })

  it('picks the active stamp chain when options populate from empty, and preserves manual selection on options update', async () => {
    const lotusOption: StealthAssetOption = {
      chainIdentifier: 'lotus-testnet',
      asset: { kind: 'native' },
      label: 'tXPI · Lotus Testnet',
      unit: 'tXPI',
      decimals: 6,
      nativeUnit: 'tXPI',
      nativeDecimals: 6,
      balanceAtomic: 42_500000n,
      key: stealthAssetKey('lotus-testnet', { kind: 'native' }),
    }
    mockStampChain.value = { chainId: 'lotus-testnet' }
    const wrapper = mountDialog({ options: [] })
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('')

    await wrapper.setProps({ options: [...options, lotusOption] })
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe(
      lotusOption.key,
    )

    // User manually selects tXEC; updating options while keeping tXEC must preserve the choice.
    await wrapper.find('select').setValue(options[1].key)
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe(
      options[1].key,
    )
    await wrapper.setProps({
      options: [
        options[0],
        { ...options[1], balanceAtomic: 500000n },
        lotusOption,
      ],
    })
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe(
      options[1].key,
    )
  })

  it('uses plain-English private payment title and send payment button, and emits cancel from close button', async () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.send-stealth-title').text()).toBe(
      'Send Private Payment to Qwen',
    )
    expect(
      wrapper.find('[data-testid="stealth-send-confirm-btn"]').text(),
    ).toBe('Send payment')
    await wrapper.find('[data-testid="stealth-close-btn"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })
})
