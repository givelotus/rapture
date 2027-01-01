/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { reactive } from 'vue'
import SessionLockOverlay from './SessionLockOverlay.vue'
import en from '../../i18n/en-us'
import { PasswordVaultError } from '../../accounts/password-vault'
import { PasskeyAccountError } from '../../accounts/passkey-prf'

const mockRouterReplace = jest.fn(async () => undefined)
jest.mock('vue-router', () => ({
  useRouter: () => ({
    replace: (...args: unknown[]) => mockRouterReplace(...args),
  }),
}))

const mockAccountStatus = reactive<{
  locked: boolean
  status: string
  account: { displayName?: string } | null
}>({
  locked: true,
  status: 'locked',
  account: null,
})

const mockUnlock = jest.fn(async () => {
  mockAccountStatus.locked = false
  mockAccountStatus.status = 'ready'
})

const mockReset = jest.fn(async () => {
  mockAccountStatus.locked = false
  mockAccountStatus.status = 'fresh'
  mockAccountStatus.account = null
})

jest.mock('src/accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
  accountSession: {
    unlock: (...args: unknown[]) => mockUnlock(...args),
    reset: (...args: unknown[]) => mockReset(...args),
  },
}))

const mockHasPasswordVault = jest.fn(() => false)
jest.mock('src/accounts/password-vault', () => ({
  ...jest.requireActual('../../accounts/password-vault'),
  hasPasswordVault: () => mockHasPasswordVault(),
}))

const mockSupportsPasskeyPrf = jest.fn(() => false)
const mockListPasskeyVaults = jest.fn(() => [] as unknown[])
jest.mock('src/accounts/passkey-prf', () => ({
  ...jest.requireActual('../../accounts/passkey-prf'),
  supportsPasskeyPrf: () => mockSupportsPasskeyPrf(),
  createLocalStoragePasskeyVaultStore: () => ({
    listVaults: () => mockListPasskeyVaults(),
  }),
}))

function translate(key: string): string {
  const value = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en)
  return typeof value === 'string' ? value : key
}

function mountOverlay() {
  return mount(SessionLockOverlay, {
    global: {
      mocks: { $t: translate },
      stubs: {
        UiDialog: {
          props: ['open'],
          template: '<div v-if="open" data-test="dialog"><slot /></div>',
        },
        UiCard: { template: '<div><slot /></div>' },
        UiCardSection: { template: '<div><slot /></div>' },
        UiCardActions: { template: '<div><slot /></div>' },
        UiAvatar: { template: '<span />' },
        UiForm: {
          template: '<form @submit.prevent="$emit(\'submit\')"><slot /></form>',
        },
        UiInput: {
          props: ['modelValue', 'disabled', 'label', 'placeholder', 'type'],
          template:
            '<input :type="type" :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
        UiButton: {
          props: ['label', 'disabled', 'type'],
          template:
            '<button :type="type || \'button\'" :disabled="disabled" @click="$emit(\'click\')">{{ label }}</button>',
        },
      },
    },
  })
}

describe('SessionLockOverlay.vue', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockAccountStatus.locked = true
    mockAccountStatus.status = 'locked'
    mockAccountStatus.account = null
    mockHasPasswordVault.mockReturnValue(false)
    mockSupportsPasskeyPrf.mockReturnValue(false)
    mockListPasskeyVaults.mockReturnValue([])
    mockUnlock.mockImplementation(async () => {
      mockAccountStatus.locked = false
      mockAccountStatus.status = 'ready'
    })
    mockReset.mockImplementation(async () => {
      mockAccountStatus.locked = false
      mockAccountStatus.status = 'fresh'
      mockAccountStatus.account = null
    })
  })

  it('shows password input when a Password vault exists and reports plain-English error on wrong password', async () => {
    mockHasPasswordVault.mockReturnValue(true)
    mockUnlock.mockRejectedValueOnce(new PasswordVaultError('wrong-password'))

    const wrapper = mountOverlay()
    const input = wrapper.get('[data-test="session-unlock-password-input"]')
    await input.setValue('wrong-password-1234')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenCalledWith({
      method: 'password',
      password: 'wrong-password-1234',
    })
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.wrongPassword,
    )

    // Retry with correct password
    await input.setValue('correct-password-1234')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenLastCalledWith({
      method: 'password',
      password: 'correct-password-1234',
    })
    expect(mockAccountStatus.locked).toBe(false)
  })

  it('shows Unlock with Passkey when only a Passkey vault exists', async () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])
    mockUnlock.mockRejectedValueOnce(new PasskeyAccountError('cancelled'))

    const wrapper = mountOverlay()
    expect(
      wrapper.find('[data-test="session-unlock-password-input"]').exists(),
    ).toBe(false)
    expect(wrapper.get('[data-test="session-unlock-btn"]').text()).toBe(
      en.sessionLock.unlockWithPasskey,
    )

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenCalledWith({ method: 'passkey' })
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.unlockCancelled,
    )
    expect(
      wrapper.find('[data-test="session-unlock-all-passkeys-btn"]').exists(),
    ).toBe(true)
  })

  it('offers "Show all passkeys" after Passkey cancelled/not_found and unlocks with omitAllowCredentials: true', async () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])
    mockUnlock.mockRejectedValueOnce(new PasskeyAccountError('not_found'))

    const wrapper = mountOverlay()
    expect(
      wrapper.find('[data-test="session-unlock-all-passkeys-btn"]').exists(),
    ).toBe(false)

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.passkeyNotFound,
    )
    const allPasskeysBtn = wrapper.get(
      '[data-test="session-unlock-all-passkeys-btn"]',
    )
    expect(allPasskeysBtn.text()).toBe(en.sessionLock.showAllPasskeys)

    await allPasskeysBtn.trigger('click')
    await flushPromises()

    expect(mockUnlock).toHaveBeenLastCalledWith({
      method: 'passkey',
      omitAllowCredentials: true,
    })
    expect(mockAccountStatus.locked).toBe(false)

    mockAccountStatus.locked = true
    mockAccountStatus.status = 'locked'
    await flushPromises()
    expect(
      wrapper.find('[data-test="session-unlock-all-passkeys-btn"]').exists(),
    ).toBe(false)
  })

  it('shows clear plain-English errors for Passkey not_found and prf failures', async () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])
    mockUnlock
      .mockRejectedValueOnce(new PasskeyAccountError('not_found'))
      .mockRejectedValueOnce(new PasskeyAccountError('prf'))

    const wrapper = mountOverlay()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.passkeyNotFound,
    )

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.passkeyPrfFailed,
    )
  })

  it('allows unlocking with either Password or Passkey when both vaults exist', async () => {
    mockHasPasswordVault.mockReturnValue(true)
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])

    const wrapper = mountOverlay()
    expect(
      wrapper.find('[data-test="session-unlock-password-input"]').exists(),
    ).toBe(true)
    expect(
      wrapper.find('[data-test="session-unlock-passkey-btn"]').exists(),
    ).toBe(true)

    await wrapper
      .get('[data-test="session-unlock-passkey-btn"]')
      .trigger('click')
    await flushPromises()

    expect(mockUnlock).toHaveBeenCalledWith({ method: 'passkey' })
    expect(mockAccountStatus.locked).toBe(false)
  })

  it('shows plain Unlock button when neither browser vault exists (e.g. Tauri desktop)', async () => {
    const wrapper = mountOverlay()
    expect(
      wrapper.find('[data-test="session-unlock-password-input"]').exists(),
    ).toBe(false)
    expect(wrapper.get('[data-test="session-unlock-btn"]').text()).toBe(
      en.sessionLock.unlock,
    )

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenCalledWith()
    expect(mockAccountStatus.locked).toBe(false)
  })

  it('renders a visually-hidden readonly autocomplete="username" input inside the form before the password field when hasPassword is true', () => {
    mockHasPasswordVault.mockReturnValue(true)
    mockAccountStatus.account = { displayName: 'alice' }

    const wrapper = mountOverlay()
    const form = wrapper.get('form')
    const inputs = form.findAll('input')
    expect(inputs.length).toBe(2)

    const usernameHint = inputs[0]
    expect(usernameHint.attributes('data-test')).toBe(
      'session-unlock-username-hint',
    )
    expect(usernameHint.attributes('type')).toBe('text')
    expect(usernameHint.attributes('autocomplete')).toBe('username')
    expect(usernameHint.attributes('readonly')).toBeDefined()
    expect(usernameHint.attributes('tabindex')).toBe('-1')
    expect(usernameHint.attributes('aria-hidden')).toBe('true')
    expect(usernameHint.classes()).toContain('sr-only')
    expect((usernameHint.element as HTMLInputElement).value).toBe('alice')

    expect(inputs[1].attributes('data-test')).toBe(
      'session-unlock-password-input',
    )
  })

  it('does not render the autocomplete="username" hint when hasPassword is false', () => {
    mockHasPasswordVault.mockReturnValue(false)
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])

    const wrapper = mountOverlay()
    expect(
      wrapper.find('[data-test="session-unlock-username-hint"]').exists(),
    ).toBe(false)
  })

  it('escape hatch: cancelling keeps the lock overlay active without resetting session', async () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])

    const wrapper = mountOverlay()
    expect(
      wrapper.find('[data-test="session-unlock-sign-out-confirm"]').exists(),
    ).toBe(false)

    await wrapper
      .get('[data-test="session-unlock-sign-in-other-btn"]')
      .trigger('click')
    expect(
      wrapper.find('[data-test="session-unlock-sign-out-confirm"]').exists(),
    ).toBe(true)

    await wrapper
      .get('[data-test="session-unlock-sign-out-cancel-btn"]')
      .trigger('click')
    expect(
      wrapper.find('[data-test="session-unlock-sign-out-confirm"]').exists(),
    ).toBe(false)
    expect(mockReset).not.toHaveBeenCalled()
    expect(mockRouterReplace).not.toHaveBeenCalled()
    expect(mockAccountStatus.locked).toBe(true)
  })

  it('escape hatch: confirming clears the locked session and navigates to /setup sign-in screen', async () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])

    const wrapper = mountOverlay()
    await wrapper
      .get('[data-test="session-unlock-sign-in-other-btn"]')
      .trigger('click')
    await wrapper
      .get('[data-test="session-unlock-sign-out-confirm-btn"]')
      .trigger('click')
    await flushPromises()

    expect(mockReset).toHaveBeenCalledTimes(1)
    expect(mockAccountStatus.locked).toBe(false)
    expect(mockRouterReplace).toHaveBeenCalledWith({
      path: '/setup',
      query: { mode: 'restore' },
    })
  })

  it('resets escape-hatch confirmation state if the user unlocks normally', async () => {
    const wrapper = mountOverlay()
    await wrapper
      .get('[data-test="session-unlock-sign-in-other-btn"]')
      .trigger('click')
    expect(
      wrapper.find('[data-test="session-unlock-sign-out-confirm"]').exists(),
    ).toBe(true)

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mockAccountStatus.locked).toBe(false)

    mockAccountStatus.locked = true
    mockAccountStatus.status = 'locked'
    await flushPromises()
    expect(
      wrapper.find('[data-test="session-unlock-sign-out-confirm"]').exists(),
    ).toBe(false)
  })
})
