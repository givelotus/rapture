/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { reactive } from 'vue'
import SessionLockOverlay from './SessionLockOverlay.vue'
import en from '../../i18n/en-us'
import { PasswordVaultError } from '../../accounts/password-vault'
import { PasskeyAccountError } from '../../accounts/passkey-prf'
import { RelayVaultBackupError } from '../../accounts/relay-vault-backup'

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

jest.mock('src/accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
  accountSession: {
    unlock: (...args: unknown[]) => mockUnlock(...args),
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
          props: ['method', 'autocomplete'],
          template:
            '<form :method="method" :autocomplete="autocomplete" @submit.prevent="$emit(\'submit\')"><slot /></form>',
        },
        UiInput: {
          props: [
            'modelValue',
            'disabled',
            'label',
            'placeholder',
            'type',
            'name',
            'autocomplete',
            'forId',
          ],
          template:
            '<input :id="forId" :name="name" :type="type" :autocomplete="autocomplete" :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" @change="$emit(\'change\', $event)" />',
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
  })

  it('always shows Username + Password inputs alongside a separate Unlock with Passkey button even when hasPassword is false', () => {
    mockHasPasswordVault.mockReturnValue(false)
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])
    mockAccountStatus.account = { displayName: 'alice' }

    const wrapper = mountOverlay()
    const form = wrapper.get('form')
    expect(form.attributes('autocomplete')).toBe('on')

    const usernameInput = wrapper.get(
      '[data-test="session-unlock-username-input"]',
    )
    const passwordInput = wrapper.get(
      '[data-test="session-unlock-password-input"]',
    )
    expect(usernameInput.attributes('name')).toBe('username')
    expect(usernameInput.attributes('autocomplete')).toBe('username')
    expect((usernameInput.element as HTMLInputElement).value).toBe('alice')
    expect(passwordInput.attributes('name')).toBe('password')
    expect(passwordInput.attributes('type')).toBe('password')
    expect(passwordInput.attributes('autocomplete')).toBe('current-password')

    // No hidden sr-only username hack, no sign-out confirmation block, no show-all-passkeys button
    expect(
      wrapper.find('[data-test="session-unlock-username-hint"]').exists(),
    ).toBe(false)
    expect(
      wrapper.find('[data-test="session-unlock-sign-in-other-btn"]').exists(),
    ).toBe(false)
    expect(
      wrapper.find('[data-test="session-unlock-sign-out-confirm"]').exists(),
    ).toBe(false)
    expect(
      wrapper.find('[data-test="session-unlock-all-passkeys-btn"]').exists(),
    ).toBe(false)

    // Separate Unlock with Passkey button and primary Unlock submit button
    const passkeyBtn = wrapper.get('[data-test="session-unlock-passkey-btn"]')
    const unlockBtn = wrapper.get('[data-test="session-unlock-btn"]')
    expect(passkeyBtn.text()).toBe(en.sessionLock.unlockWithPasskey)
    expect(passkeyBtn.attributes('type')).toBe('button')
    expect(unlockBtn.text()).toBe(en.sessionLock.unlock)
    expect(unlockBtn.attributes('type')).toBe('submit')
    expect(unlockBtn.attributes('disabled')).toBeDefined()
  })

  it('unlocks locally when a Password vault exists and reports plain-English error on wrong password', async () => {
    mockHasPasswordVault.mockReturnValue(true)
    mockUnlock.mockRejectedValueOnce(new PasswordVaultError('wrong-password'))

    const wrapper = mountOverlay()
    const input = wrapper.get('[data-test="session-unlock-password-input"]')
    await input.setValue('wrong-password-1234')
    expect(
      wrapper.get('[data-test="session-unlock-btn"]').attributes('disabled'),
    ).toBeUndefined()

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

  it('unlocks via relay password backup when hasPassword is false and surfaces invalid_credentials / not_found cleanly', async () => {
    mockHasPasswordVault.mockReturnValue(false)
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])
    mockUnlock
      .mockRejectedValueOnce(new RelayVaultBackupError('invalid_credentials'))
      .mockRejectedValueOnce(new RelayVaultBackupError('not_found'))

    const wrapper = mountOverlay()
    const usernameInput = wrapper.get(
      '[data-test="session-unlock-username-input"]',
    )
    const passwordInput = wrapper.get(
      '[data-test="session-unlock-password-input"]',
    )

    // Submitting with blank username shows inline validation error
    await passwordInput.setValue('relay-password-1234')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mockUnlock).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.usernameRequired,
    )

    // Wrong password on relay backup
    await usernameInput.setValue('@alice')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mockUnlock).toHaveBeenCalledWith({
      method: 'relay-password',
      handle: '@alice',
      password: 'relay-password-1234',
    })
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.relayBackup.errorInvalidCredentials,
    )
    expect(mockAccountStatus.locked).toBe(true)

    // Not found on relay backup
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.relayBackup.errorInvalidCredentials,
    )
    expect(mockAccountStatus.locked).toBe(true)

    // Valid relay password unlocks cleanly
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mockUnlock).toHaveBeenLastCalledWith({
      method: 'relay-password',
      handle: '@alice',
      password: 'relay-password-1234',
    })
    expect(mockAccountStatus.locked).toBe(false)
  })

  it('unlocks via separate Passkey button and surfaces plain-English Passkey errors', async () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])
    mockUnlock
      .mockRejectedValueOnce(new PasskeyAccountError('cancelled'))
      .mockRejectedValueOnce(new PasskeyAccountError('not_found'))
      .mockRejectedValueOnce(new PasskeyAccountError('prf'))

    const wrapper = mountOverlay()
    const passkeyBtn = wrapper.get('[data-test="session-unlock-passkey-btn"]')

    await passkeyBtn.trigger('click')
    await flushPromises()
    expect(mockUnlock).toHaveBeenCalledWith({ method: 'passkey' })
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.unlockCancelled,
    )

    await passkeyBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.passkeyNotFound,
    )

    await passkeyBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.passkeyPrfFailed,
    )

    // Subsequent click succeeds
    await passkeyBtn.trigger('click')
    await flushPromises()
    expect(mockAccountStatus.locked).toBe(false)
  })

  it('shows Unlock with Passkey whenever supportsPasskeyPrf() is true even with empty local passkey vaults, and hides it when unsupported', () => {
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([])
    const supportedWrapper = mountOverlay()
    expect(
      supportedWrapper
        .find('[data-test="session-unlock-passkey-btn"]')
        .exists(),
    ).toBe(true)

    mockSupportsPasskeyPrf.mockReturnValue(false)
    const unsupportedWrapper = mountOverlay()
    expect(
      unsupportedWrapper
        .find('[data-test="session-unlock-passkey-btn"]')
        .exists(),
    ).toBe(false)
    expect(
      unsupportedWrapper
        .find('[data-test="session-unlock-username-input"]')
        .exists(),
    ).toBe(true)
    expect(
      unsupportedWrapper
        .find('[data-test="session-unlock-password-input"]')
        .exists(),
    ).toBe(true)
    expect(
      unsupportedWrapper.get('[data-test="session-unlock-btn"]').text(),
    ).toBe(en.sessionLock.unlock)
  })

  it('uses relay-password directly when hasPassword is true and the user enters a different username', async () => {
    mockHasPasswordVault.mockReturnValue(true)
    mockAccountStatus.account = { displayName: 'alice' }

    const wrapper = mountOverlay()
    await wrapper
      .get('[data-test="session-unlock-username-input"]')
      .setValue('@bob')
    await wrapper
      .get('[data-test="session-unlock-password-input"]')
      .setValue('bob-relay-password-2026')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenCalledTimes(1)
    expect(mockUnlock).toHaveBeenCalledWith({
      method: 'relay-password',
      handle: '@bob',
      password: 'bob-relay-password-2026',
    })
    expect(mockAccountStatus.locked).toBe(false)
  })

  it('falls back to relay-password when local password fails with wrong-password and preserves wrongPassword when relay also rejects the same handle', async () => {
    mockHasPasswordVault.mockReturnValue(true)
    mockAccountStatus.account = { displayName: 'alice' }

    // Case 1: local wrong-password + relay invalid_credentials for same handle -> preserves wrongPassword
    mockUnlock
      .mockRejectedValueOnce(new PasswordVaultError('wrong-password'))
      .mockRejectedValueOnce(new RelayVaultBackupError('invalid_credentials'))

    const wrapper = mountOverlay()
    await wrapper
      .get('[data-test="session-unlock-password-input"]')
      .setValue('bad-password-1234')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenNthCalledWith(1, {
      method: 'password',
      password: 'bad-password-1234',
    })
    expect(mockUnlock).toHaveBeenNthCalledWith(2, {
      method: 'relay-password',
      handle: 'alice',
      password: 'bad-password-1234',
    })
    expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
      en.sessionLock.wrongPassword,
    )
    expect(mockAccountStatus.locked).toBe(true)

    // Case 2: local wrong-password + relay succeeds -> unlocks cleanly
    mockUnlock.mockRejectedValueOnce(new PasswordVaultError('wrong-password'))
    await wrapper
      .get('[data-test="session-unlock-password-input"]')
      .setValue('updated-relay-password-2026')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mockUnlock).toHaveBeenLastCalledWith({
      method: 'relay-password',
      handle: 'alice',
      password: 'updated-relay-password-2026',
    })
    expect(mockAccountStatus.locked).toBe(false)
  })
})
