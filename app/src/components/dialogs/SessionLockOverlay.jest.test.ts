/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { reactive } from 'vue'
import SessionLockOverlay from './SessionLockOverlay.vue'
import en from '../../i18n/en-us'
import { PasswordVaultError } from '../../accounts/password-vault'
import { PasskeyAccountError } from '../../accounts/passkey-prf'

const mockAccountStatus = reactive({
  locked: true,
  status: 'locked',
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
    mockHasPasswordVault.mockReturnValue(false)
    mockSupportsPasskeyPrf.mockReturnValue(false)
    mockListPasskeyVaults.mockReturnValue([])
    mockUnlock.mockImplementation(async () => {
      mockAccountStatus.locked = false
      mockAccountStatus.status = 'ready'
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
})
