/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://app.rapture.im/"}
 */
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import { createClaimLink } from '../../../packages/wallet/claim-link'
import Onboard from './Onboard.vue'
import en from '../i18n/en-us'

const events: string[] = []

const mockGetRelayEnrollmentPolicy = jest.fn(async () => ({
  minEnrollmentBurnAtoms: 10_000_000n,
  lotusPaymentNetwork: 'lotus-testnet',
}))
const mockResolveEnrollmentTxForAccount = jest.fn(async () => {
  events.push('build-enrollment-tx')
  return '0700deadbeef'
})

jest.mock('../accounts/lotus-enrollment', () => ({
  getRelayEnrollmentPolicy: (...args: unknown[]) =>
    mockGetRelayEnrollmentPolicy(...args),
  resolveEnrollmentTxForAccount: (...args: unknown[]) =>
    mockResolveEnrollmentTxForAccount(...args),
}))

const mockNameOwnProfile = jest.fn(async () => {
  events.push('name-own-profile')
})
jest.mock('../utils/identity-session', () => ({
  nameOwnProfile: (...args: unknown[]) => mockNameOwnProfile(...args),
  ensureConversationIdSalt: jest.fn(async () => undefined),
  messagingWallet: jest.fn(() => undefined),
}))

jest.mock('../utils/own-address', () => ({
  getOwnCanonicalAddress: jest.fn(
    async () => '0x9999999999999999999999999999999999999999',
  ),
  sameCanonicalAddress: (a?: string | null, b?: string | null) =>
    Boolean(a && b && a.toLowerCase() === b.toLowerCase()),
  isOwnAddress: jest.fn(async () => false),
}))

const TEST_PUBKEY_33 = Uint8Array.from([
  0x03,
  ...Array.from({ length: 32 }, (_, i) => (i + 5) & 0xff),
])

const mockAccountStatus = reactive({
  status: 'fresh',
  revision: 0,
  account: null as null | {
    receipt: { operationId: string; context: { accountId: string } }
  },
  pending: null as null | {
    account: { displayName?: string; receipt: { operationId: string } }
    expectedActive: { revision: number; accountId: string | null }
  },
  pendingIdentityAddress: null as string | null,
})

const mockActivatePending = jest.fn(async () => {
  events.push('activate-pending')
  mockAccountStatus.status = 'ready'
  mockAccountStatus.account = {
    receipt: { operationId: 'op-onboard-1', context: { accountId: 'acc-1' } },
  }
})

jest.mock('../accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
  accountSession: {
    get state() {
      return mockAccountStatus
    },
    activatePending: (...args: unknown[]) => mockActivatePending(...args),
    getWallet: jest.fn(async () => ({
      identity: {
        address: { raw: '0x9999999999999999999999999999999999999999' },
        compressedPubKey: TEST_PUBKEY_33,
      },
    })),
  },
}))

jest.mock('../accounts/ceremony', () => ({
  createAccountCeremony: () => ({
    cancel: jest.fn(),
    createDirect: jest.fn(async (name: string) => {
      mockAccountStatus.pending = {
        account: {
          displayName: name,
          receipt: { operationId: 'op-onboard-1' },
        },
        expectedActive: { revision: 0, accountId: null },
      }
      mockAccountStatus.pendingIdentityAddress =
        '0x9999999999999999999999999999999999999999'
      return { attemptId: 'op-onboard-1' }
    }),
    beginPasskey: jest.fn(),
    beginRestore: jest.fn(),
    confirm: jest.fn(),
  }),
  recoveryErrorMessage: (err: unknown) =>
    err instanceof Error ? err.message : 'Account operation failed',
}))

jest.mock('../accounts/passkey-prf', () => ({
  PasskeyAccountError: class PasskeyAccountError extends Error {
    code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  },
  supportsPasskeyPrf: () => false,
}))

const mockReplace = jest.fn(async () => undefined)
const mockRoute = reactive({
  path: '/onboard',
  fullPath: '/onboard',
  hash: '',
  params: {},
  query: {},
})

jest.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({
    push: jest.fn(async () => undefined),
    replace: mockReplace,
    currentRoute: { value: mockRoute },
  }),
}))

function translate(key: string): string {
  const value = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en)
  return typeof value === 'string' ? value : key
}

describe('Onboard.vue — paid enrollment #claim= sweep ordering', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    events.length = 0
    setActivePinia(createPinia())
    mockAccountStatus.status = 'fresh'
    mockAccountStatus.account = null
    mockAccountStatus.pending = null
    mockAccountStatus.pendingIdentityAddress = null
  })

  test('sweeps #claim= bearer UTXO BEFORE calling nameOwnProfile and passes x-lotus-enrollment-tx', async () => {
    const created = createClaimLink({
      chainIdentifier: 'lotus-testnet',
      senderAddress: '0x2222222222222222222222222222222222222222',
      senderName: 'Inviter',
      amountAtomic: 15_000_000n,
      baseUrl: 'https://app.rapture.im',
    })
    const hashFragment = created.url.slice(created.url.indexOf('#claim='))
    mockRoute.hash = hashFragment
    mockRoute.fullPath = `/onboard${hashFragment}`

    const claimSweepRunner = jest.fn(async () => {
      events.push('claim-sweep')
      return {
        status: 'swept' as const,
        chainIdentifier: 'lotus-testnet',
        txid: 'cc'.repeat(32),
        sweptAmountAtomic: 15_000_000n,
      }
    })

    const wrapper = mount(Onboard, {
      props: {
        claimSweepRunner,
      },
      global: {
        mocks: { $t: translate },
      },
    })
    await flushPromises()

    await wrapper
      .find('[data-test="onboard-display-name"] input')
      .setValue('Bob')
    await wrapper
      .find('[data-test="onboard-password-input"] input')
      .setValue('strong-test-password-1234')
    await wrapper
      .find('[data-test="onboard-password-confirm-input"] input')
      .setValue('strong-test-password-1234')
    await flushPromises()
    await wrapper.find('[data-test="onboard-create-direct"]').trigger('click')
    await flushPromises()

    expect(claimSweepRunner).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      'activate-pending',
      'claim-sweep',
      'build-enrollment-tx',
      'name-own-profile',
    ])
    expect(mockNameOwnProfile).toHaveBeenCalledWith(
      'Bob',
      '0x9999999999999999999999999999999999999999',
      { enrollmentTxHex: '0700deadbeef' },
    )
    expect(mockResolveEnrollmentTxForAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectPubKey33: TEST_PUBKEY_33,
        syncRetryAttempts: 4,
      }),
    )
    expect(
      (
        mockResolveEnrollmentTxForAccount.mock.calls[0]?.[0] as
          { skipSync?: boolean } | undefined
      )?.skipSync,
    ).toBeUndefined()

    wrapper.unmount()
  })
})
