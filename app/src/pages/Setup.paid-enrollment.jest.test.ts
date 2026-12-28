/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import {
  getCustomRelayBaseUrl,
  setCustomRelayBaseUrl,
} from '@frank/wallet/chain'
import * as baseWallet from '../accounts/base-wallet'
import {
  DEFAULT_IDENTITY_ID,
  getActiveIdentityProfile,
  setIdentityNetworkMode,
} from '../accounts/identity-profiles'
import Setup from './Setup.vue'
import en from '../i18n/en-us'
import type { EnrollmentFundingStatus } from '../accounts/lotus-enrollment'
import type { RelayEnrollmentPolicy } from '@frank/wallet/lotus/enrollment'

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
const mockGetRelayEnrollmentPolicy = jest.fn<
  Promise<RelayEnrollmentPolicy>,
  [string?]
>()
const mockClearCachedEnrollmentTx = jest.fn<void, [string, Uint8Array]>()

jest.mock('../accounts/lotus-enrollment', () => ({
  checkEnrollmentFundingStatus: (opts?: unknown) =>
    mockCheckEnrollmentFundingStatus(opts),
  clearCachedEnrollmentTx: (relayBaseUrl: string, pubKey: Uint8Array) =>
    mockClearCachedEnrollmentTx(relayBaseUrl, pubKey),
  getRelayEnrollmentPolicy: (relayBaseUrl?: string) =>
    mockGetRelayEnrollmentPolicy(relayBaseUrl),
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

async function fillSetupPassword(wrapper: ReturnType<typeof mount>) {
  await wrapper
    .find('[data-test="setup-password-input"] input')
    .setValue('strong-test-password-1234')
  await wrapper
    .find('[data-test="setup-password-confirm-input"] input')
    .setValue('strong-test-password-1234')
  await flushPromises()
}

describe('Setup.vue — self-funded paid enrollment flow', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    setActivePinia(createPinia())
    setCustomRelayBaseUrl(undefined)
    setIdentityNetworkMode(DEFAULT_IDENTITY_ID, 'mainnet')
    baseWallet.applyNetworkMode('mainnet')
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

    await fillSetupPassword(wrapper)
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

    await fillSetupPassword(wrapper)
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

    await fillSetupPassword(wrapper)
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

  test('toggling Mainnet -> Testnet on initial /setup calls applyNetworkMode("testnet") and switches relay URL to testnet-relay.rapture.im', async () => {
    mockAccountStatus.status = 'fresh'
    mockAccountStatus.pending = null
    mockAccountStatus.pendingReady = false
    mockAccountStatus.pendingIdentityAddress = null

    const applySpy = jest.spyOn(baseWallet, 'applyNetworkMode')

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    // Mainnet is the default
    expect(
      wrapper
        .find('[data-test="setup-network-mainnet"]')
        .attributes('aria-pressed'),
    ).toBe('true')
    expect(
      wrapper
        .find('[data-test="setup-network-testnet"]')
        .attributes('aria-pressed'),
    ).toBe('false')

    // Switch to Testnet
    await wrapper.find('[data-test="setup-network-testnet"]').trigger('click')
    await flushPromises()

    expect(applySpy).toHaveBeenCalledWith('testnet')
    expect(getActiveIdentityProfile().networkMode).toBe('testnet')
    expect(getCustomRelayBaseUrl()).toBe('https://testnet-relay.rapture.im')
    expect(
      wrapper
        .find('[data-test="setup-network-testnet"]')
        .attributes('aria-pressed'),
    ).toBe('true')

    // Open New Account screen and expand Advanced Options to verify relay URL input reflects testnet relay
    await wrapper.find('[data-test="new-account"]').trigger('click')
    await flushPromises()
    await wrapper
      .find('[data-test="advanced-relay-expansion"] button')
      .trigger('click')
    await flushPromises()
    const relayInput = wrapper.find('[data-test="custom-relay-input"] input')
    expect((relayInput.element as HTMLInputElement).value).toBe(
      'https://testnet-relay.rapture.im',
    )

    // Typing a custom relay URL and switching back to Mainnet preserves the explicit custom URL
    await relayInput.setValue('https://custom.relay.example')
    await wrapper.find('[data-test="setup-network-mainnet"]').trigger('click')
    await flushPromises()
    expect(applySpy).toHaveBeenCalledWith('mainnet')
    expect(getCustomRelayBaseUrl()).toBe('https://custom.relay.example')

    applySpy.mockRestore()
    wrapper.unmount()
  })

  test('toggling Mainnet -> Testnet on enrollment-funding screen re-queries getRelayEnrollmentPolicy and updates address and ticker to Testnet', async () => {
    const applySpy = jest.spyOn(baseWallet, 'applyNetworkMode')

    // Initial Mainnet funding status (unfunded 10 XPI)
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: true,
      funded: false,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 0n,
      network: 'lotus-mainnet',
      receiveAddress: 'lotus_16PSJM2222222222222222222222222222222222mainnet',
      unit: 'XPI',
      decimals: 6,
    })

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await fillSetupPassword(wrapper)
    await wrapper.find('[data-test="activate-account"]').trigger('click')
    await flushPromises()

    expect(
      wrapper.find('[data-test="enrollment-funding-panel"]').exists(),
    ).toBe(true)
    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').text(),
    ).toBe('lotus_16PSJM2222222222222222222222222222222222mainnet')
    expect(
      wrapper.find('[data-test="enrollment-funding-amounts"]').text(),
    ).toContain('XPI')
    expect(
      wrapper.find('[data-test="enrollment-switch-network-btn"]').text(),
    ).toContain(en.setup.switchToTestnet)

    // Mock Testnet policy and funding status after switching
    const testnetPolicy: RelayEnrollmentPolicy = {
      minEnrollmentBurnAtoms: 10_000_000n,
      lotusPaymentNetwork: 'lotus-testnet',
    }
    mockGetRelayEnrollmentPolicy.mockResolvedValueOnce(testnetPolicy)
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

    await wrapper
      .find('[data-test="enrollment-switch-network-btn"]')
      .trigger('click')
    await flushPromises()

    expect(applySpy).toHaveBeenCalledWith('testnet')
    expect(getActiveIdentityProfile().networkMode).toBe('testnet')
    expect(getCustomRelayBaseUrl()).toBe('https://testnet-relay.rapture.im')
    expect(mockClearCachedEnrollmentTx).toHaveBeenCalledWith(
      expect.any(String),
      TEST_PUBKEY_33,
    )
    expect(mockGetRelayEnrollmentPolicy).toHaveBeenCalledWith(
      'https://testnet-relay.rapture.im',
    )
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenLastCalledWith({
      relayBaseUrl: 'https://testnet-relay.rapture.im',
      policy: testnetPolicy,
    })
    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').text(),
    ).toBe('txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest')
    expect(
      wrapper
        .find('[data-test="enrollment-funding-qr"]')
        .attributes('data-value'),
    ).toBe('txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest')
    expect(
      wrapper.find('[data-test="enrollment-funding-amounts"]').text(),
    ).toContain('tXPI')
    expect(
      wrapper.find('[data-test="enrollment-switch-network-btn"]').text(),
    ).toContain(en.setup.switchToMainnet)

    applySpy.mockRestore()
    wrapper.unmount()
  })

  test('delayed/stale Mainnet poll response resolving after switching to Testnet does not overwrite Testnet state', async () => {
    // Initial Mainnet funding status (unfunded 10 XPI)
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: true,
      funded: false,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 0n,
      network: 'lotus-mainnet',
      receiveAddress: 'lotus_16PSJM2222222222222222222222222222222222mainnet',
      unit: 'XPI',
      decimals: 6,
    })

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await fillSetupPassword(wrapper)
    await wrapper.find('[data-test="activate-account"]').trigger('click')
    await flushPromises()

    // Start a slow Mainnet poll via "Check balance"
    let resolveStaleMainnetPoll!: (value: EnrollmentFundingStatus) => void
    mockCheckEnrollmentFundingStatus.mockImplementationOnce(
      () =>
        new Promise<EnrollmentFundingStatus>(resolve => {
          resolveStaleMainnetPoll = resolve
        }),
    )
    await wrapper
      .find('[data-test="enrollment-check-balance-btn"]')
      .trigger('click')
    await flushPromises()

    // Switch to Testnet while the Mainnet poll is still in flight
    const testnetPolicy: RelayEnrollmentPolicy = {
      minEnrollmentBurnAtoms: 10_000_000n,
      lotusPaymentNetwork: 'lotus-testnet',
    }
    mockGetRelayEnrollmentPolicy.mockResolvedValueOnce(testnetPolicy)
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

    await wrapper
      .find('[data-test="enrollment-switch-network-btn"]')
      .trigger('click')
    await flushPromises()

    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').text(),
    ).toBe('txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest')
    expect(
      wrapper.find('[data-test="enrollment-funding-amounts"]').text(),
    ).toContain('tXPI')

    // Now the stale Mainnet poll resolves — must be discarded
    resolveStaleMainnetPoll({
      required: true,
      funded: false,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 0n,
      network: 'lotus-mainnet',
      receiveAddress: 'lotus_16PSJM2222222222222222222222222222222222mainnet',
      unit: 'XPI',
      decimals: 6,
    })
    await flushPromises()

    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').text(),
    ).toBe('txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest')
    expect(
      wrapper.find('[data-test="enrollment-funding-amounts"]').text(),
    ).toContain('tXPI')

    wrapper.unmount()
  })

  test('failed getRelayEnrollmentPolicy during network switch clears previous receive address and QR code', async () => {
    // Initial Mainnet funding status
    mockCheckEnrollmentFundingStatus.mockResolvedValueOnce({
      required: true,
      funded: false,
      minBurnAtoms: 10_000_000n,
      estimatedFeeAtoms: 10_000n,
      totalNeededAtoms: 10_010_000n,
      balanceAtoms: 0n,
      network: 'lotus-mainnet',
      receiveAddress: 'lotus_16PSJM2222222222222222222222222222222222mainnet',
      unit: 'XPI',
      decimals: 6,
    })

    const wrapper = mount(Setup, {
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await fillSetupPassword(wrapper)
    await wrapper.find('[data-test="activate-account"]').trigger('click')
    await flushPromises()

    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').text(),
    ).toBe('lotus_16PSJM2222222222222222222222222222222222mainnet')

    // Fail policy fetch when switching to Testnet
    mockGetRelayEnrollmentPolicy.mockRejectedValueOnce(
      new Error('relay unreachable'),
    )

    await wrapper
      .find('[data-test="enrollment-switch-network-btn"]')
      .trigger('click')
    await flushPromises()

    expect(
      wrapper.find('[data-test="enrollment-funding-address"]').exists(),
    ).toBe(false)
    expect(wrapper.find('[data-test="enrollment-funding-qr"]').exists()).toBe(
      false,
    )
    expect(
      wrapper.find('[data-test="enrollment-copy-address-btn"]').exists(),
    ).toBe(false)
    expect(wrapper.text()).toContain(en.setup.enrollmentFundingError)
    expect(
      wrapper.find('[data-test="enrollment-funding-amounts"]').text(),
    ).toContain('tXPI')

    wrapper.unmount()
  })
})
