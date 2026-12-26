/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import Setup from './Setup.vue'
import en from '../i18n/en-us'
import type { EnrollmentFundingStatus } from '../accounts/lotus-enrollment'

jest.mock('qrcode.vue', () => ({
  name: 'QrcodeVue',
  props: ['value'],
  template: '<div data-test="mock-qrcode" :data-value="value" />',
}))

const mockCheckEnrollmentFundingStatus = jest.fn<
  Promise<EnrollmentFundingStatus>,
  [unknown?]
>()
const mockResolveEnrollmentTxForAccount = jest.fn<
  Promise<string | undefined>,
  [unknown]
>()

jest.mock('../accounts/lotus-enrollment', () => ({
  checkEnrollmentFundingStatus: (opts?: unknown) =>
    mockCheckEnrollmentFundingStatus(opts),
  resolveEnrollmentTxForAccount: (opts: unknown) =>
    mockResolveEnrollmentTxForAccount(opts),
}))

const mockNameOwnProfile = jest.fn(async () => undefined)
jest.mock('../utils/identity-session', () => ({
  nameOwnProfile: (...args: unknown[]) => mockNameOwnProfile(...args),
}))

jest.mock('../accounts/pending-profile-preview', () => ({
  ...jest.requireActual('../accounts/pending-profile-preview'),
  readPendingProfilePreview: jest.fn(async () => undefined),
}))

const TEST_PUBKEY_33 = Uint8Array.from([
  0x02,
  ...Array.from({ length: 32 }, (_, i) => i + 1),
])

const mockAccountStatus = reactive<{
  status: string
  revision: number
  account: {
    receipt: { operationId: string; context: { accountId: string } }
  } | null
  pending: {
    account: {
      displayName?: string
      receipt: { operationId: string }
    }
    expectedActive: { revision: number; accountId: string | null }
  } | null
  pendingReady: boolean
  pendingIdentityAddress: string | null
  pendingError: string | null
}>({
  status: 'pending',
  revision: 1,
  account: null,
  pending: null,
  pendingReady: true,
  pendingIdentityAddress: '0x1111111111111111111111111111111111111111',
  pendingError: null,
})

const mockActivatePending = jest.fn(async () => {
  mockAccountStatus.status = 'ready'
  mockAccountStatus.account = {
    receipt: {
      operationId: 'op-new-1',
      context: { accountId: 'acc-1' },
    },
  }
  mockAccountStatus.pending = null
})

jest.mock('../accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
  accountSession: {
    retry: jest.fn(async () => undefined),
    activatePending: (...args: unknown[]) => mockActivatePending(...args),
    stage: jest.fn(async () => undefined),
    snapshot: jest.fn(async () => ({
      revision: 1,
      active: null,
      pending: null,
    })),
    setBip39Params: jest.fn(),
    getWallet: jest.fn(async () => ({
      identity: {
        address: { raw: '0x1111111111111111111111111111111111111111' },
        compressedPubKey: TEST_PUBKEY_33,
      },
    })),
  },
  importBip39Wallet: jest.fn(),
}))

jest.mock('../accounts/ceremony', () => ({
  createAccountCeremony: () => ({
    cancel: jest.fn(),
    beginNew: jest.fn(),
    share: jest.fn(),
    beginRestore: jest.fn(),
    confirm: jest.fn(),
    choose: jest.fn(),
    createDirect: jest.fn(async () => ({
      isRestore: false,
      attemptId: 'op-new-1',
    })),
  }),
  recoveryErrorMessage: (err: unknown) =>
    err instanceof Error ? err.message : 'Account operation failed',
}))

const mockReplace = jest.fn(async () => undefined)
const mockPush = jest.fn(async () => undefined)
jest.mock('vue-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    currentRoute: { value: { query: {} } },
  }),
}))

function translate(key: string, params?: Record<string, unknown>): string {
  let value: unknown = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en)
  if (typeof value === 'string' && params) {
    for (const [k, v] of Object.entries(params)) {
      value = value.replace(`{${k}}`, String(v))
    }
  }
  return typeof value === 'string' ? value : key
}

describe('Setup.vue — self-funded paid enrollment flow', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    setActivePinia(createPinia())
    mockAccountStatus.status = 'pending'
    mockAccountStatus.revision = 1
    mockAccountStatus.account = null
    mockAccountStatus.pendingReady = true
    mockAccountStatus.pendingIdentityAddress =
      '0x1111111111111111111111111111111111111111'
    mockAccountStatus.pending = {
      account: {
        displayName: 'Alice',
        receipt: { operationId: 'op-new-1' },
      },
      expectedActive: { revision: 0, accountId: null },
    }
  })

  test('shows funding QR/address when minEnrollmentBurnAtoms > 0 and balance is 0, then completes once funded', async () => {
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: true,
      funded: false,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 0n,
      network: 'lotus-testnet',
      receiveAddress:
        'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest',
      unit: 'tXPI',
      decimals: 6,
    })

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await wrapper.find('[data-test="activate-account"]').trigger('click')
    await flushPromises()

    // Shows funding screen instead of navigating or failing with 402
    expect(
      wrapper.find('[data-test="enrollment-funding-panel"]').exists(),
    ).toBe(true)
    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').text(),
    ).toBe('txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest')
    expect(
      wrapper
        .find('[data-test="enrollment-funding-qr"]')
        .attributes('data-value'),
    ).toBe('txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest')
    expect(mockNameOwnProfile).not.toHaveBeenCalled()
    expect(mockReplace).not.toHaveBeenCalled()

    // Now simulate funds arriving and clicking "Check balance"
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: true,
      funded: true,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 15_000_000n,
      network: 'lotus-testnet',
      receiveAddress:
        'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest',
      unit: 'tXPI',
      decimals: 6,
    })
    mockResolveEnrollmentTxForAccount.mockResolvedValueOnce('0700burnhex')

    await wrapper
      .find('[data-test="enrollment-check-balance-btn"]')
      .trigger('click')
    await flushPromises()

    expect(mockResolveEnrollmentTxForAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectPubKey33: TEST_PUBKEY_33,
      }),
    )
    expect(mockNameOwnProfile).toHaveBeenCalledWith(
      'Alice',
      '0x1111111111111111111111111111111111111111',
      { enrollmentTxHex: '0700burnhex', throwOnError: true },
    )
    expect(wrapper.emitted('setupCompleted')).toBeTruthy()
    expect(mockReplace).toHaveBeenCalledWith('/wallet')

    wrapper.unmount()
  })

  test('proceeds immediately with zero extra step when minEnrollmentBurnAtoms === 0', async () => {
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: false,
      funded: true,
      minBurnAtoms: 0n,
      estimatedFeeAtoms: 0n,
      totalNeededAtoms: 0n,
      balanceAtoms: 0n,
      receiveAddress: '',
      unit: 'XPI',
      decimals: 6,
    })

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await wrapper.find('[data-test="activate-account"]').trigger('click')
    await flushPromises()

    expect(
      wrapper.find('[data-test="enrollment-funding-panel"]').exists(),
    ).toBe(false)
    expect(mockNameOwnProfile).toHaveBeenCalledWith(
      'Alice',
      '0x1111111111111111111111111111111111111111',
    )
    expect(wrapper.emitted('setupCompleted')).toBeTruthy()
    expect(mockReplace).toHaveBeenCalledWith('/wallet')

    wrapper.unmount()
  })

  test('P1-3: stays on Setup and shows error when enrollment tx is missing or relay refuses registration', async () => {
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: true,
      funded: true,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 15_000_000n,
      network: 'lotus-testnet',
      receiveAddress:
        'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest',
      unit: 'tXPI',
      decimals: 6,
    })
    mockResolveEnrollmentTxForAccount.mockResolvedValueOnce('0700burnhex')
    mockNameOwnProfile.mockRejectedValueOnce(
      Object.assign(new Error('HTTP 409'), { status: 409 }),
    )

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await wrapper.find('[data-test="activate-account"]').trigger('click')
    await flushPromises()

    expect(mockNameOwnProfile).toHaveBeenCalledWith(
      'Alice',
      '0x1111111111111111111111111111111111111111',
      { enrollmentTxHex: '0700burnhex', throwOnError: true },
    )
    expect(wrapper.emitted('setupCompleted')).toBeFalsy()
    expect(mockReplace).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(en.setup.enrollmentFundingError)

    wrapper.unmount()
  })
})
