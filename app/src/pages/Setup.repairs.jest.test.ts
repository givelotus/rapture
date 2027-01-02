/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive, toRaw } from 'vue'
import {
  accountSession as mockSession,
  accountStatus,
} from '../accounts/session'
import fr from '../i18n/fr-fr'
import Setup from './Setup.vue'
import { inspectLegacyWallet } from '../accounts/legacy'
import { usePersistentStorageStore } from '../stores/persistent-storage'
import en from '../i18n/en-us'

jest.mock('../accounts/ceremony', () => ({
  createAccountCeremony: () => ({
    cancel: jest.fn(),
    beginRestore: jest.fn(async () => ''),
  }),
  recoveryErrorMessage: () => 'Account operation failed',
}))
const mockPush = jest.fn(async () => undefined)
// Setup's completions replace its entry: Back never returns to setup.
const mockReplace = jest.fn(async () => undefined)
// Nothing in setup leaves an entry Back would return to.
afterEach(() => expect(mockPush).not.toHaveBeenCalled())
jest.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}))
const mockAccount = reactive(toRaw(accountStatus))
const t = (locale: 'en' | 'fr') => (key: string) =>
  key
    .split('.')
    .reduce((value: any, part) => value[part], locale === 'fr' ? fr : en)
const pending = {
  status: 'staging',
  account: {
    displayName: 'Synthetic account',
    descriptor: 'PUBLIC',
    receipt: { operationId: 'attempt' },
  },
  expectedActive: { revision: 0, accountId: null },
}
function render(locale: 'en' | 'fr' = 'en') {
  return mount(Setup, {
    global: {
      mocks: {
        $t: t(locale),
        $router: { push: mockPush, replace: mockReplace },
      },
      stubs: {
        UiHeader: { template: '<header><slot /></header>' },
        UiToolbar: { template: '<div><slot /></div>' },
        UiPageContainer: { template: '<main><slot /></main>' },
        UiPage: { template: '<div><slot /></div>' },
        UiIcon: { template: '<i />' },
        UiButton: {
          props: ['label', 'disabled'],
          template: '<button :disabled="disabled">{{ label }}<slot /></button>',
        },
        UiCheckbox: true,
        UiAccordion: true,
        UiCard: true,
        UiCardSection: true,
        UiCardActions: true,
        UiAvatar: true,
        UiForm: {
          template: '<form @submit.prevent="$emit(\'submit\')"><slot /></form>',
        },
        UiInput: {
          props: ['modelValue'],
          template:
            '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
      },
    },
  })
}
beforeEach(async () => {
  setActivePinia(createPinia())
  Object.assign(mockAccount, {
    status: 'fresh',
    revision: 0,
    account: null,
    pending: null,
    pendingReady: false,
    pendingIdentityAddress: null,
    pendingError: null,
  })
  await inspectLegacyWallet({
    get: async () => {
      throw { notFound: true }
    },
  })
  mockPush.mockClear()
  mockReplace.mockClear()
  jest.spyOn(mockSession, 'retry').mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'initialize').mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'reset').mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'stage').mockResolvedValue(undefined)
  jest
    .spyOn(mockSession, 'sealPendingWithPassword')
    .mockResolvedValue(undefined)
  jest
    .spyOn(mockSession, 'snapshot')
    .mockResolvedValue({ schema: 1, revision: 0, active: null, pending: null })
  jest
    .spyOn(mockSession, 'getWallet')
    .mockRejectedValue(new Error('No live wallet in this fixture'))
  jest.spyOn(mockSession, 'activatePending').mockImplementation(async () => {
    mockAccount.status = 'ready'
    mockAccount.revision = 1
    mockAccount.pending = null
  })
  localStorage.clear()
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: undefined,
  })
})

test('Retry repeats a failed read-only legacy inspection and shows the quarantined state without a write', async () => {
  const raw = JSON.stringify({ seedPhrase: 'SYNTHETIC-LEGACY-SENTINEL' })
  const source = {
    get: jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValue(raw),
    put: jest.fn(),
  }
  await inspectLegacyWallet(source)
  const view = render()
  expect(view.find('[data-test="new-account"]').exists()).toBe(false)
  await view.get('[data-test="retry-account"]').trigger('click')
  await flushPromises()
  expect(source.get).toHaveBeenCalledTimes(2)
  expect(source.put).not.toHaveBeenCalled()
  expect(view.find('[data-test="replace-ack"]').exists()).toBe(true)
  expect(
    view.get('[data-test="new-account"]').attributes('disabled'),
  ).toBeDefined()
  view.unmount()
})
test('healthy active account with failed pending cleanup exposes retry/cancel while blocking another replacement', () => {
  Object.assign(mockAccount, {
    status: 'ready',
    account: { displayName: 'Active' },
    pending,
    pendingError: 'storage-failed',
  })
  const view = render()
  expect(view.get('[data-test="pending-error"]').text()).toContain(
    'active account is unchanged',
  )
  expect(view.find('[data-test="retry-pending"]').exists()).toBe(true)
  expect(view.find('[data-test="cancel-pending"]').exists()).toBe(true)
  expect(view.find('[data-test="new-account"]').exists()).toBe(false)
  view.unmount()
})
test.each(['denied', 'hanging'])(
  'fresh activation requests persistent storage once without blocking ready/navigation when %s',
  async outcome => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
    const persist = jest.fn(() =>
      outcome === 'hanging'
        ? new Promise<boolean>(() => undefined)
        : Promise.resolve(false),
    )
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persisted: async () => false, persist },
    })
    const storage = usePersistentStorageStore()
    await storage.ensureForAccount()
    expect(persist).not.toHaveBeenCalled()
    Object.assign(mockAccount, {
      pending,
      pendingReady: true,
      pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
    })
    const view = render()
    await view
      .get('[data-test="setup-password-input"]')
      .setValue('strong-test-password-1234')
    await view
      .get('[data-test="setup-password-confirm-input"]')
      .setValue('strong-test-password-1234')
    await flushPromises()
    await view.get('[data-test="activate-account"]').trigger('click')
    await flushPromises()
    expect(mockAccount.status).toBe('ready')
    expect(mockReplace).toHaveBeenCalledWith('/wallet')
    expect(persist).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1000)
    expect(storage.status).toBe(
      outcome === 'hanging' ? 'unknown' : 'not-granted',
    )
    view.unmount()
  },
)

test.each(['en', 'fr'] as const)(
  'BIP39 restore button is hidden on the account choice screen in %s',
  locale => {
    Object.assign(mockAccount, {
      status: 'fresh',
      account: null,
      pending: null,
    })
    const view = render(locale)
    expect(view.get('.setup-shell').classes()).toContain('no-wrap')
    expect(view.find('[data-test="legacy-recovery"]').exists()).toBe(false)
    expect(view.find('[data-test="setup-login-username"]').exists()).toBe(true)
    expect(view.find('[data-test="setup-login-password"]').exists()).toBe(true)
    expect(view.find('[data-test="setup-login-submit"]').exists()).toBe(true)
    expect(view.find('[data-test="passkey-login"]').exists()).toBe(true)
    expect(view.find('[data-test="new-account"]').exists()).toBe(true)
    expect(view.find('[data-test="restore-backup-codes"]').exists()).toBe(true)
    expect(view.find('[data-test="pair-from-another-device"]').exists()).toBe(
      true,
    )
    view.unmount()
  },
)

test('locked account shows retry, restore, and reset options without BIP39 recovery', () => {
  Object.assign(mockAccount, {
    status: 'locked',
    account: { displayName: 'Corrupted' },
  })
  const view = render()
  expect(view.find('[data-test="retry-account"]').exists()).toBe(true)
  expect(view.find('[data-test="restore-locked-account"]').exists()).toBe(true)
  expect(view.find('[data-test="legacy-locked-recovery"]').exists()).toBe(false)
  expect(view.find('[data-test="reset-account-storage"]').exists()).toBe(true)
  view.unmount()
})

test('clicking reset storage on locked account invokes accountSession.reset() and clears busy state', async () => {
  jest.mocked(mockSession.reset).mockClear()
  jest.mocked(mockSession.reset).mockImplementationOnce(async () => {
    Object.assign(mockAccount, {
      status: 'fresh',
      account: null,
      error: null,
      failureStage: null,
    })
  })
  Object.assign(mockAccount, {
    status: 'locked',
    account: { displayName: 'Corrupted' },
  })
  // Mock window.confirm to return true
  const originalConfirm = window.confirm
  window.confirm = jest.fn(() => true)
  try {
    const view = render()
    await view.get('[data-test="reset-account-storage"]').trigger('click')
    await flushPromises()
    expect(mockSession.reset).toHaveBeenCalledTimes(1)
    expect(view.get('[data-test="account-status"]').text()).not.toBe(
      'Account operation in progress.',
    )
    expect(view.get('[data-test="account-status"]').text()).toBe(
      'No active local account.',
    )
    expect(
      (view.get('[data-test="new-account"]').element as HTMLButtonElement)
        .disabled,
    ).toBe(false)
    expect(
      (
        view.get('[data-test="restore-backup-codes"]')
          .element as HTMLButtonElement
      ).disabled,
    ).toBe(false)
    expect(
      (view.get('[data-test="passkey-login"]').element as HTMLButtonElement)
        .disabled,
    ).toBe(false)
    view.unmount()
  } finally {
    window.confirm = originalConfirm
  }
})

test.each(['en', 'fr'] as const)(
  'shows the identity a pending attempt would activate, and what to do if it is unexpected (%s)',
  async locale => {
    const address = '0x1234567890abcdef1234567890ABCDEF12345678'
    Object.assign(mockAccount, {
      status: 'pending',
      pending,
      pendingReady: true,
      pendingIdentityAddress: address,
    })
    const view = render(locale)
    expect(view.get('[data-test="pending-identity-address"]').text()).toBe(
      address,
    )
    const words = (locale === 'fr' ? fr : en).accountRecovery
    const shown = view.get('[data-test="pending-identity"]').text()
    expect(shown).toContain(words.pending_identity_address)
    expect(shown).toContain(words.pending_identity_stop_if_unexpected)
    expect(view.find('[data-test="activate-account"]').exists()).toBe(true)
  },
)

test.each([
  ['en', 'codex32-public-descriptor'],
  ['fr', 'codex32-public-descriptor'],
  [
    'en',
    '{"derivation":"frank-bip39-bip32-v1","identityPath":"internal-path","identityPublicKey":"internal-public-key"}',
  ],
  [
    'fr',
    '{"derivation":"frank-bip39-bip32-v1","identityPath":"internal-path","identityPublicKey":"internal-public-key"}',
  ],
] as const)(
  'pending recovery shows the account, not its descriptor (%s, %s)',
  (locale, descriptor) => {
    const address = '0x1234567890abcdef1234567890ABCDEF12345678'
    Object.assign(mockAccount, {
      status: 'pending',
      pending: { ...pending, account: { ...pending.account, descriptor } },
      pendingReady: true,
      pendingIdentityAddress: address,
    })
    const view = render(locale)
    const words = (locale === 'fr' ? fr : en).accountRecovery
    expect(view.text()).not.toContain(descriptor)
    expect(view.text()).toContain(words.account_found)
    expect(view.get('[data-test="account-found"]').exists()).toBe(true)
    expect(view.get('[data-test="pending-identity-address"]').text()).toBe(
      address,
    )
    expect(view.find('[data-test="activate-account"]').exists()).toBe(true)
    expect(view.find('[data-test="cancel-pending"]').exists()).toBe(true)
    view.unmount()
  },
)

test('offers no Activate button while the identity of the attempt is unknown', async () => {
  Object.assign(mockAccount, {
    status: 'pending',
    pending,
    pendingReady: true,
    pendingIdentityAddress: null,
  })
  const view = render()
  expect(view.find('[data-test="pending-identity"]').exists()).toBe(false)
  expect(view.find('[data-test="activate-account"]').exists()).toBe(false)
})

test.each(['en', 'fr'] as const)(
  'an attempt saved before account roots were kept says it must be cancelled and redone (%s)',
  async locale => {
    Object.assign(mockAccount, {
      status: 'pending',
      pending,
      pendingReady: false,
      pendingIdentityAddress: null,
      pendingError: 'outdated-attempt',
    })
    const view = render(locale)
    expect(view.get('[data-test="pending-outdated"]').text()).toBe(
      (locale === 'fr' ? fr : en).accountRecovery
        .pending_outdated_cancel_and_redo,
    )
    // Retrying cannot help, so it is not offered; cancelling is.
    expect(view.find('[data-test="pending-error"]').exists()).toBe(false)
    expect(view.find('[data-test="retry-pending"]').exists()).toBe(false)
    expect(view.find('[data-test="activate-account"]').exists()).toBe(false)
    expect(view.find('[data-test="cancel-pending"]').exists()).toBe(true)
  },
)

test.each(['locked', 'unavailable'] as const)(
  'restore screen does not render retry-existing-account or locked-storage banner when account status is %s',
  async status => {
    Object.assign(mockAccount, {
      status,
      error: null,
      failureStage: null,
    })
    const view = render()
    await view.find('[data-test="restore-locked-account"]').trigger('click')
    await flushPromises()
    expect(view.find('[data-test="retry-existing-account"]').exists()).toBe(
      false,
    )
    expect(view.find('[data-test="account-status"]').exists()).toBe(false)
    view.unmount()
  },
)

test('restore screen keeps network mismatch status without rendering retry-existing-account', async () => {
  Object.assign(mockAccount, {
    status: 'unavailable',
    error: 'wallet-chain-mismatch',
  })
  const view = render()
  await view.find('[data-test="restore-locked-account"]').trigger('click')
  await flushPromises()
  expect(view.find('[data-test="account-status"]').text()).toBe(
    en.accountRecovery.wallet_chain_mismatch,
  )
  expect(view.find('[data-test="retry-existing-account"]').exists()).toBe(false)
  view.unmount()
})

test('renders loading indicator when account status is loading and hides choice screen during activation', async () => {
  Object.assign(mockAccount, {
    status: 'loading',
    pending: null,
  })
  const loadingView = render()
  expect(loadingView.find('[data-test="account-loading"]').exists()).toBe(true)
  expect(loadingView.find('[data-test="new-account"]').exists()).toBe(false)
  loadingView.unmount()

  let finishActivate!: () => void
  jest.spyOn(mockSession, 'activatePending').mockImplementation(
    () =>
      new Promise<void>(resolve => {
        // Simulate custody.activate clearing pending while refresh is still in flight
        mockAccount.status = 'loading'
        mockAccount.pending = null
        finishActivate = () => {
          mockAccount.status = 'ready'
          mockAccount.revision = 1
          resolve()
        }
      }),
  )
  Object.assign(mockAccount, {
    status: 'pending',
    pending,
    pendingReady: true,
    pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
  })
  const view = render()
  await view
    .get('[data-test="setup-password-input"]')
    .setValue('strong-test-password-1234')
  await view
    .get('[data-test="setup-password-confirm-input"]')
    .setValue('strong-test-password-1234')
  await flushPromises()
  await view.get('[data-test="activate-account"]').trigger('click')
  await flushPromises()
  expect(view.find('[data-test="account-loading"]').exists()).toBe(true)
  expect(view.find('[data-test="new-account"]').exists()).toBe(false)
  finishActivate()
  await flushPromises()
  expect(mockReplace).toHaveBeenCalledWith('/wallet')
  view.unmount()
})

test.each(['wallet-open', 'application-restore'] as const)(
  '%s failure explains the successful key opening and offers retry without a storage reset',
  async failureStage => {
    Object.assign(mockAccount, {
      status: 'unavailable',
      error: 'unavailable',
      failureStage,
    })
    const view = render()
    const message =
      failureStage === 'wallet-open'
        ? en.accountRecovery.wallet_state_open_failed
        : en.accountRecovery.application_restore_failed
    expect(view.text()).toContain(message)
    expect(view.find('[data-test="reset-account-storage"]').exists()).toBe(
      false,
    )
    await view.get('[data-test="retry-account"]').trigger('click')
    expect(mockSession.retry).toHaveBeenCalledTimes(1)
    expect(mockSession.reset).not.toHaveBeenCalled()
    view.unmount()
    mockAccount.failureStage = null
  },
)

test.each(['fresh', 'locked', 'unavailable', 'standby'] as const)(
  'app updates button is not shown on the setup screen while the account is %s',
  status => {
    Object.assign(mockAccount, {
      status,
      error: status === 'unavailable' ? 'unavailable' : null,
    })
    const view = render()
    expect(view.find('[data-test="account-app-updates"]').exists()).toBe(false)
    expect(mockSession.getWallet).not.toHaveBeenCalled()
    expect(mockSession.reset).not.toHaveBeenCalled()
    view.unmount()
  },
)
