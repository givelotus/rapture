/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import RelayVaultBackupPanel from './RelayVaultBackupPanel.vue'
import { useProfileStore } from 'src/stores/my-profile'
import en from 'src/i18n/en-us'

const mockGetStatus = jest.fn()
const mockSupportsPasskeyPrf = jest.fn(() => true)

jest.mock('src/accounts/passkey-prf', () => ({
  supportsPasskeyPrf: () => mockSupportsPasskeyPrf(),
}))

jest.mock('src/accounts/session', () => ({
  accountSession: {
    getWallet: jest.fn(async () => ({
      identity: {
        signHash: jest.fn(() => new Uint8Array(64)),
      },
    })),
    getCurvePublicKey: jest.fn(async () => new Uint8Array(33)),
  },
}))

jest.mock('src/accounts/relay-vault-backup', () => ({
  RelayVaultBackupError: class RelayVaultBackupError extends Error {
    code: string
    constructor(code: string, message?: string) {
      super(message ?? code)
      this.code = code
    }
  },
  getRelayVaultBackupStatus: (...args: unknown[]) => mockGetStatus(...args),
  addOpaquePasswordToPasskeyRelayBackup: jest.fn(),
  addPasskeyToOpaqueRelayBackup: jest.fn(),
  addPasskeyToPasskeyRelayBackup: jest.fn(),
  changeOpaqueRelayBackupPassword: jest.fn(),
  deleteRelayVaultBackup: jest.fn(),
  evaluateBrowserPasskeyPrfForRelayBackup: jest.fn(),
  readCachedRelayVaultBackup: jest.fn(),
  registerOrChangeOpaqueRelayBackup: jest.fn(),
  syncPasskeyRelayVaultBackup: jest.fn(),
}))

const t = (key: string, params?: Record<string, unknown>) => {
  let str = key
    .split('.')
    .reduce<unknown>(
      (value, part) => (value as Record<string, unknown>)?.[part] ?? key,
      en,
    ) as string
  if (params && typeof str === 'string') {
    for (const [paramKey, paramVal] of Object.entries(params)) {
      str = str.replaceAll(`{${paramKey}}`, String(paramVal))
    }
  }
  return str
}

function mountPanel() {
  return mount(RelayVaultBackupPanel, {
    global: {
      mocks: { $t: t },
    },
  })
}

describe('RelayVaultBackupPanel password-manager autofill compatibility', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    jest.clearAllMocks()
    mockSupportsPasskeyPrf.mockReturnValue(true)
  })

  test('set-password form renders native form metadata, readonly username, and syncs change events', async () => {
    useProfileStore().profile = { name: 'Alice', username: '@alice' }
    mockGetStatus.mockResolvedValueOnce({
      exists: false,
      updatedAtMs: null,
      hasOpaque: false,
      opaqueHandle: null,
      prfBackupIdCount: 0,
    })

    const view = mountPanel()
    try {
      await flushPromises()

      const form = view.get('[data-test="relay-backup-set-password-form"]')
      expect(form.element.tagName).toBe('FORM')
      expect(form.attributes('method')).toBe('post')
      expect(form.attributes('name')).toBe('rapture-cloud-backup-set-password')
      expect(form.attributes('autocomplete')).toBe('on')

      const usernameInput = form.get(
        '[data-test="relay-backup-set-username"] input',
      )
      expect(usernameInput.attributes('id')).toBe('rapture-backup-set-username')
      expect(usernameInput.attributes('name')).toBe('username')
      expect(usernameInput.attributes('type')).toBe('text')
      expect(usernameInput.attributes('autocomplete')).toBe('username')
      expect(usernameInput.attributes('readonly')).toBeDefined()
      expect((usernameInput.element as HTMLInputElement).value).toBe('alice')

      const newPassInput = form.get(
        '[data-test="relay-backup-new-password"] input',
      )
      expect(newPassInput.attributes('id')).toBe(
        'rapture-backup-set-new-password',
      )
      expect(newPassInput.attributes('name')).toBe('new-password')
      expect(newPassInput.attributes('autocomplete')).toBe('new-password')

      const confirmPassInput = form.get(
        '[data-test="relay-backup-confirm-password"] input',
      )
      expect(confirmPassInput.attributes('id')).toBe(
        'rapture-backup-set-confirm-password',
      )
      expect(confirmPassInput.attributes('name')).toBe('confirm-new-password')
      expect(confirmPassInput.attributes('autocomplete')).toBe('new-password')

      const submitBtn = form.get('[data-test="relay-backup-save-password-btn"]')
      expect(submitBtn.attributes('disabled')).toBeDefined()

      const newEl = newPassInput.element as HTMLInputElement
      const confirmEl = confirmPassInput.element as HTMLInputElement
      newEl.value = 'new-cloud-backup-password-1234'
      newEl.dispatchEvent(new Event('change', { bubbles: true }))
      confirmEl.value = 'new-cloud-backup-password-1234'
      confirmEl.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()

      expect(submitBtn.attributes('disabled')).toBeUndefined()
    } finally {
      view.unmount()
    }
  })

  test('change-password and passkey-unlock forms render native form metadata, readonly username, and sync change events', async () => {
    useProfileStore().profile = { name: 'Bob', username: 'bob' }
    mockGetStatus.mockResolvedValueOnce({
      exists: true,
      updatedAtMs: 1700000000000,
      hasOpaque: true,
      opaqueHandle: 'bob',
      prfBackupIdCount: 0,
    })

    const view = mountPanel()
    try {
      await flushPromises()

      // Change-password form
      const changeForm = view.get(
        '[data-test="relay-backup-change-password-form"]',
      )
      expect(changeForm.element.tagName).toBe('FORM')
      expect(changeForm.attributes('method')).toBe('post')
      expect(changeForm.attributes('name')).toBe(
        'rapture-cloud-backup-change-password',
      )
      expect(changeForm.attributes('autocomplete')).toBe('on')

      const changeUser = changeForm.get(
        '[data-test="relay-backup-change-username"] input',
      )
      expect(changeUser.attributes('id')).toBe('rapture-backup-change-username')
      expect(changeUser.attributes('name')).toBe('username')
      expect(changeUser.attributes('type')).toBe('text')
      expect(changeUser.attributes('autocomplete')).toBe('username')
      expect(changeUser.attributes('readonly')).toBeDefined()
      expect((changeUser.element as HTMLInputElement).value).toBe('bob')

      const curPass = changeForm.get(
        '[data-test="relay-backup-current-password"] input',
      )
      expect(curPass.attributes('id')).toBe(
        'rapture-backup-change-current-password',
      )
      expect(curPass.attributes('name')).toBe('current-password')
      expect(curPass.attributes('autocomplete')).toBe('current-password')

      const newPass = changeForm.get(
        '[data-test="relay-backup-new-password"] input',
      )
      expect(newPass.attributes('id')).toBe(
        'rapture-backup-change-new-password',
      )
      expect(newPass.attributes('name')).toBe('new-password')
      expect(newPass.attributes('autocomplete')).toBe('new-password')

      const confirmPass = changeForm.get(
        '[data-test="relay-backup-confirm-password"] input',
      )
      expect(confirmPass.attributes('id')).toBe(
        'rapture-backup-change-confirm-password',
      )
      expect(confirmPass.attributes('name')).toBe('confirm-new-password')
      expect(confirmPass.attributes('autocomplete')).toBe('new-password')

      const changeSubmit = changeForm.get(
        '[data-test="relay-backup-change-password-btn"]',
      )
      expect(changeSubmit.attributes('disabled')).toBeDefined()

      ;(curPass.element as HTMLInputElement).value = 'old-password-1234'
      curPass.element.dispatchEvent(new Event('change', { bubbles: true }))
      ;(newPass.element as HTMLInputElement).value = 'new-password-5678'
      newPass.element.dispatchEvent(new Event('change', { bubbles: true }))
      ;(confirmPass.element as HTMLInputElement).value = 'new-password-5678'
      confirmPass.element.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()

      expect(changeSubmit.attributes('disabled')).toBeUndefined()

      // Passkey unlock form
      await view
        .get('[data-test="relay-backup-sync-passkey-btn"]')
        .trigger('click')
      await flushPromises()

      const unlockForm = view.get(
        '[data-test="relay-backup-passkey-unlock-form"]',
      )
      expect(unlockForm.element.tagName).toBe('FORM')
      expect(unlockForm.attributes('method')).toBe('post')
      expect(unlockForm.attributes('name')).toBe('rapture-cloud-backup-unlock')
      expect(unlockForm.attributes('autocomplete')).toBe('on')

      const unlockUser = unlockForm.get(
        '[data-test="relay-backup-unlock-username"] input',
      )
      expect(unlockUser.attributes('id')).toBe('rapture-backup-unlock-username')
      expect(unlockUser.attributes('name')).toBe('username')
      expect(unlockUser.attributes('autocomplete')).toBe('username')
      expect(unlockUser.attributes('readonly')).toBeDefined()
      expect((unlockUser.element as HTMLInputElement).value).toBe('bob')

      const unlockPass = unlockForm.get(
        '[data-test="relay-backup-passkey-unlock-password"] input',
      )
      expect(unlockPass.attributes('id')).toBe('rapture-backup-unlock-password')
      expect(unlockPass.attributes('name')).toBe('password')
      expect(unlockPass.attributes('autocomplete')).toBe('current-password')

      const unlockSubmit = unlockForm.get(
        '[data-test="relay-backup-passkey-unlock-submit"]',
      )
      expect(unlockSubmit.attributes('disabled')).toBeDefined()

      ;(unlockPass.element as HTMLInputElement).value = 'unlock-password-1234'
      unlockPass.element.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()

      expect(unlockSubmit.attributes('disabled')).toBeUndefined()
    } finally {
      view.unmount()
    }
  })
})
