/** @jest-environment jsdom */
import {
  getActiveChain,
  setActiveChain,
  getCustomRelayBaseUrl,
  setCustomRelayBaseUrl,
} from '@frank/wallet/chain'
import { probeDirectoryRelay } from '@frank/cashweb/relay'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive, toRaw } from 'vue'
import {
  accountSession as mockSession,
  accountStatus,
} from '../accounts/session'
import { PasskeyAccountError } from '../accounts/passkey-prf'
import fr from '../i18n/fr-fr'
import Setup from './Setup.vue'
import * as ownProfile from '../utils/own-profile'
import { inspectLegacyWallet } from '../accounts/legacy'
import en from '../i18n/en-us'

jest.mock('@frank/cashweb/relay', () => ({
  probeDirectoryRelay: jest.fn(async () => undefined),
}))

const mockPasskey = jest.fn()
const mockCancel = jest.fn()
const mockBeginRestore = jest.fn(async () => '')
jest.mock('../accounts/ceremony', () => ({
  createAccountCeremony: () => ({
    cancel: mockCancel,
    beginPasskey: mockPasskey,
    beginRestore: mockBeginRestore,
  }),
  recoveryErrorMessage: () => 'Account operation failed',
}))
const mockPush = jest.fn(async () => undefined)
const mockReplace = jest.fn(async () => undefined)
afterEach(() => expect(mockPush).not.toHaveBeenCalled())
jest.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}))
const mockAccount = reactive(toRaw(accountStatus))
const t = (locale: 'en' | 'fr') => (key: string) => {
  const value = key
    .split('.')
    .reduce<unknown>(
      (current, part) =>
        current && typeof current === 'object'
          ? (current as Record<string, unknown>)[part]
          : undefined,
      locale === 'fr' ? fr : en,
    )
  return typeof value === 'string' ? value : key
}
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
        UiCheckbox: {
          props: ['modelValue'],
          template:
            '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
        },
        UiAccordion: true,
        UiCard: { template: '<div><slot /></div>' },
        UiCardSection: { template: '<div><slot /></div>' },
        UiCardActions: true,
        UiAvatar: true,
        UiTabs: {
          props: ['modelValue', 'items'],
          template:
            '<div><button v-for="item in items" :key="item.value" :data-test="`restore-tab-${item.value}`" @click="$emit(\'tab-click\', item.value)">{{ item.label }}</button></div>',
        },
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
async function clickPasskeySignIn(view: ReturnType<typeof render>) {
  await view.get('[data-test="passkey-login"]').trigger('click')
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
  mockPasskey.mockReset()
  mockCancel.mockClear()
  mockBeginRestore.mockClear()
  jest.spyOn(mockSession, 'retry').mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'initialize').mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'reset').mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'stage').mockResolvedValue(undefined)
  jest
    .spyOn(mockSession, 'snapshot')
    .mockResolvedValue({ schema: 1, revision: 0, active: null, pending: null })
  jest
    .spyOn(mockSession, 'getWallet')
    .mockRejectedValue(new Error('No live wallet in this fixture'))
  jest.spyOn(mockSession, 'activatePending').mockImplementation(async () => {
    mockAccount.account = mockAccount.pending?.account ?? null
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

test.each(['en', 'fr'] as const)(
  'passkey sign-in failures are localized in %s without duplicating not_found banners',
  async locale => {
    const view = render(locale)
    try {
      expect(view.get('[data-test="passkey-unsupported"]').text()).toBe(
        t(locale)('accountRecovery.passkey_unsupported'),
      )
      for (const code of [
        'cancelled',
        'unsupported',
        'prf',
        'not_found',
        'failed',
      ] as const) {
        mockPasskey.mockRejectedValueOnce(new PasskeyAccountError(code))
        await clickPasskeySignIn(view)
        await flushPromises()
        expect(mockPasskey).toHaveBeenLastCalledWith('login')
        if (code === 'not_found') {
          expect(view.find('[data-test="account-error"]').exists()).toBe(false)
          const sheet = view.get(
            '[data-test="passkey-not-found-recovery-sheet"]',
          )
          expect(sheet.text()).toContain(
            t(locale)('accountRecovery.passkey_not_found_sheet_title'),
          )
          expect(sheet.text()).toContain(
            t(locale)('accountRecovery.passkey_not_found_sheet_body'),
          )
        } else {
          expect(
            view
              .find('[data-test="passkey-not-found-recovery-sheet"]')
              .exists(),
          ).toBe(false)
          expect(view.get('[data-test="account-error"]').text()).toBe(
            t(locale)(`accountRecovery.passkey_${code}`),
          )
        }
        expect(mockSession.stage).not.toHaveBeenCalled()
        expect(mockSession.activatePending).not.toHaveBeenCalled()
        expect(mockReplace).not.toHaveBeenCalled()
      }
    } finally {
      view.unmount()
    }
  },
)

test('passkey account replacement requires the existing explicit acknowledgement', async () => {
  Object.assign(mockAccount, {
    status: 'ready',
    revision: 1,
    account: pending.account,
  })
  const view = render()
  try {
    const entry = view.get('[data-test="passkey-login"]')
    expect(entry.attributes('disabled')).toBeDefined()
    await entry.trigger('click')
    expect(mockPasskey).not.toHaveBeenCalled()
  } finally {
    view.unmount()
  }
})

test.each(['loading', 'locked', 'unavailable', 'standby'] as const)(
  'required account restoration gates passkey actions while %s',
  status => {
    Object.assign(mockAccount, { status })
    const view = render()
    try {
      expect(view.find('[data-test="passkey-create"]').exists()).toBe(false)
      expect(view.find('[data-test="passkey-login"]').exists()).toBe(false)
      expect(mockPasskey).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  },
)

test('successful passkey login enters pending review without activation or navigation', async () => {
  mockPasskey.mockImplementationOnce(async () => {
    Object.assign(mockAccount, {
      status: 'pending',
      pending,
      pendingReady: true,
      pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
    })
    return { isRestore: true }
  })
  const view = render()
  try {
    await clickPasskeySignIn(view)
    await flushPromises()
    expect(mockPasskey).toHaveBeenCalledWith('login')
    expect(view.find('[data-test="activate-account"]').exists()).toBe(true)
    expect(view.get('[data-test="account-found"]').text()).toBe(
      'Confirm identity',
    )
    expect(view.get('[data-test="pending-identity"]').text()).toContain(
      'Its published profile will be loaded separately',
    )
    expect(mockSession.activatePending).not.toHaveBeenCalled()
    expect(mockReplace).not.toHaveBeenCalled()
    expect(view.emitted('setupCompleted')).toBeUndefined()
  } finally {
    view.unmount()
  }
})

test.each([
  'cancel',
  'unmount',
  'chain',
  'chain-roundtrip',
  'replacement',
  'close-reopen',
] as const)(
  'late directory result after %s cannot select a relay or activate',
  async race => {
    const home = 'https://current-account-relay.example'
    setCustomRelayBaseUrl(home)
    const previousChain = getActiveChain()
    const probe = jest.mocked(probeDirectoryRelay)
    probe.mockClear()
    let answer!: (result: {
      isRestore: boolean
      subject: string
      discoveredRelayUrl?: string
      loginVerification?: string
      attemptId?: string
    }) => void
    mockPasskey.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answer = resolve
        }),
    )
    const view = render()
    let unmounted = false
    try {
      await clickPasskeySignIn(view)
      if (race === 'cancel') (view.vm as unknown as { cancel(): void }).cancel()
      if (race === 'unmount') {
        view.unmount()
        unmounted = true
      }
      if (race === 'chain' || race === 'chain-roundtrip')
        setActiveChain({
          ...previousChain,
          chainIdentifier: 'ethereum-sepolia',
        })
      if (race === 'chain-roundtrip') setActiveChain(previousChain)
      if (race === 'replacement')
        Object.assign(mockAccount, {
          revision: 1,
          account: { ...pending.account },
        })
      if (race === 'close-reopen') {
        mockAccount.status = 'locked'
        mockAccount.status = 'fresh'
      }
      answer({
        isRestore: true,
        subject: '02' + 'dd'.repeat(32),
        discoveredRelayUrl: 'https://stale-account-relay.example',
        loginVerification: 'existing',
        attemptId: 'attempt',
      })
      await flushPromises()
      expect(getCustomRelayBaseUrl()).toBe(home)
      expect(probe).not.toHaveBeenCalled()
      expect(mockSession.activatePending).not.toHaveBeenCalled()
      expect(mockReplace).not.toHaveBeenCalled()
    } finally {
      if (!unmounted) view.unmount()
      probe.mockClear()
      setActiveChain(previousChain)
      setCustomRelayBaseUrl(undefined)
    }
  },
)

test('a completed negative directory lookup is not retried by presentation', async () => {
  const home = 'https://current-account-relay.example'
  setCustomRelayBaseUrl(home)
  const probe = jest.mocked(probeDirectoryRelay)
  probe.mockClear()
  probe.mockResolvedValueOnce('https://unexpected-second-lookup.example')
  mockPasskey.mockResolvedValueOnce({
    isRestore: true,
    subject: '02' + 'dd'.repeat(32),
    discoveredRelayUrl: undefined,
  })
  const view = render()
  try {
    await clickPasskeySignIn(view)
    await flushPromises()
    expect(probe).not.toHaveBeenCalled()
    expect(getCustomRelayBaseUrl()).toBe(home)
    expect(mockSession.activatePending).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    probe.mockReset()
    setCustomRelayBaseUrl(undefined)
  }
})

test.each(['en', 'fr'] as const)(
  'choice screen has direct 1-click actions, header network toggle, and no duplicate passkey accordion in %s',
  async locale => {
    const view = render(locale)
    try {
      // Network toggle lives in the top header row alongside the page status/title.
      const headerRow = view.get('.setup-header-row')
      expect(headerRow.find('[data-test="account-status"]').exists()).toBe(true)
      expect(
        headerRow.find('[data-test="setup-network-switcher"]').exists(),
      ).toBe(true)

      // No duplicate passkey accordion or competing passkey buttons.
      expect(view.find('[data-test="passkey-continue"]').exists()).toBe(false)
      expect(view.find('[data-test="passkey-choices"]').exists()).toBe(false)
      expect(view.find('[data-test="passkey-create"]').exists()).toBe(false)

      // Clean hierarchy: inline Username & Password login form with side-by-side
      // Log in & Log in with Passkey buttons, Create New Account, quiet links.
      const loginForm = view.get('[data-test="setup-login-form"]')
      expect(
        loginForm.find('[data-test="setup-login-username"]').exists(),
      ).toBe(true)
      expect(
        loginForm.find('[data-test="setup-login-password"]').exists(),
      ).toBe(true)
      const loginActions = loginForm.get('[data-test="setup-login-actions"]')
      expect(loginActions.get('[data-test="setup-login-submit"]').text()).toBe(
        t(locale)('accountRecovery.log_in'),
      )
      expect(loginActions.get('[data-test="passkey-login"]').text()).toBe(
        t(locale)('accountRecovery.passkey_login'),
      )
      expect(
        loginActions
          .get('[data-test="setup-login-submit"]')
          .attributes('disabled'),
      ).toBeDefined()
      expect(view.get('[data-test="new-account"]').text()).toBe(
        t(locale)('accountRecovery.new_account'),
      )
      expect(view.get('[data-test="restore-backup-codes"]').text()).toBe(
        t(locale)('accountRecovery.restore_backup_codes'),
      )
      expect(view.get('[data-test="pair-from-another-device"]').text()).toBe(
        t(locale)('accountRecovery.pair_from_another_device'),
      )
    } finally {
      view.unmount()
    }
  },
)

test('quiet Restore backup codes link opens the backup codes tab directly', async () => {
  const view = render()
  try {
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()
    expect(view.find('[data-test="restore-panel-codes"]').exists()).toBe(true)
    expect(view.find('[data-test="restore-panel-password"]').exists()).toBe(
      false,
    )
  } finally {
    view.unmount()
  }
})

test.each(['existing', 'unverified', 'unreachable'] as const)(
  'fresh login activates automatically only with positive existing-account evidence: %s',
  async loginVerification => {
    mockPasskey.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'pending',
        pending,
        pendingReady: true,
      })
      return { isRestore: true, attemptId: 'attempt', loginVerification }
    })
    const view = render()
    try {
      await clickPasskeySignIn(view)
      await flushPromises()
      expect(mockSession.activatePending).toHaveBeenCalledTimes(
        loginVerification === 'existing' ? 1 : 0,
      )
      if (loginVerification === 'unreachable')
        expect(view.get('[data-test="account-error"]').text()).toBe(
          t('en')('accountRecovery.passkey_verification_unreachable'),
        )
    } finally {
      view.unmount()
    }
  },
)

test('positive evidence cannot activate a different staged attempt', async () => {
  mockPasskey.mockImplementationOnce(async () => {
    Object.assign(mockAccount, {
      status: 'pending',
      pending,
      pendingReady: true,
    })
    return {
      isRestore: true,
      attemptId: 'foreign-attempt',
      loginVerification: 'existing',
    }
  })
  const view = render()
  try {
    await clickPasskeySignIn(view)
    await flushPromises()
    expect(mockSession.activatePending).not.toHaveBeenCalled()
  } finally {
    view.unmount()
  }
})

test.each(['adopted', 'missing', 'unreachable'] as const)(
  'automatic login opens the account whatever the profile lookup answers: %s',
  async profileOutcome => {
    const staged = {
      ...pending,
      account: { ...pending.account, displayName: '' },
    }
    mockPasskey.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'pending',
        pending: staged,
        pendingReady: true,
      })
      return {
        isRestore: true,
        attemptId: 'attempt',
        loginVerification: 'existing',
      }
    })
    jest.mocked(mockSession.getWallet).mockResolvedValue({
      identity: {},
      relayBaseUrl: 'https://home.example',
    } as never)
    jest
      .spyOn(ownProfile, 'restoreOwnProfileWithRelay')
      .mockResolvedValue(profileOutcome)
    const view = render()
    try {
      await clickPasskeySignIn(view)
      await flushPromises()
      expect(mockSession.activatePending).toHaveBeenCalledWith(
        'attempt',
        pending.expectedActive,
      )
      if (profileOutcome === 'missing')
        expect(mockReplace).toHaveBeenCalledWith('/profile')
      else expect(mockReplace).toHaveBeenCalledWith('/wallet')
      expect(view.find('[data-test="account-error"]').exists()).toBe(false)
    } finally {
      view.unmount()
    }
  },
)

test('acknowledged local replacement still requires pending activation confirmation', async () => {
  Object.assign(mockAccount, {
    status: 'ready',
    revision: 1,
    account: pending.account,
  })
  mockPasskey.mockImplementationOnce(async () => {
    Object.assign(mockAccount, {
      status: 'pending',
      pending,
      pendingReady: true,
    })
    return {
      isRestore: true,
      attemptId: 'attempt',
      loginVerification: 'existing',
    }
  })
  const view = render()
  try {
    await view.get('[data-test="replace-ack"]').setValue(true)
    await clickPasskeySignIn(view)
    await flushPromises()
    expect(mockPasskey).toHaveBeenCalledWith('login')
    expect(mockSession.activatePending).not.toHaveBeenCalled()
  } finally {
    view.unmount()
  }
})

test('PasskeyAccountError(not_found) shows single guided recovery card with password, pair-device, and backup-code CTAs', async () => {
  mockPasskey.mockRejectedValueOnce(new PasskeyAccountError('not_found'))
  const view = render()
  try {
    await clickPasskeySignIn(view)
    await flushPromises()
    // No redundant red error banner above the recovery card.
    expect(view.find('[data-test="account-error"]').exists()).toBe(false)
    const sheet = view.get('[data-test="passkey-not-found-recovery-sheet"]')
    expect(sheet.text()).toContain('No local account or cloud backup was found')

    const passwordBtn = view.get('[data-test="passkey-recovery-password"]')
    const pairBtn = view.get('[data-test="passkey-recovery-pair-device"]')
    const restoreBtn = view.get('[data-test="passkey-recovery-restore-code"]')
    expect(passwordBtn.text()).toBe(
      t('en')('accountRecovery.sign_in_with_password'),
    )
    expect(pairBtn.attributes('to')).toBe('/pair-device/receive')
    expect(restoreBtn.text()).toBe(
      t('en')('accountRecovery.passkey_not_found_restore_code'),
    )

    // Clicking "Sign in with Username & Password" opens the password restore tab directly.
    await passwordBtn.trigger('click')
    await flushPromises()
    expect(view.find('[data-test="restore-panel-password"]').exists()).toBe(
      true,
    )
    expect(
      view.find('[data-test="passkey-not-found-recovery-sheet"]').exists(),
    ).toBe(false)
  } finally {
    view.unmount()
  }
})

test('PasskeyAccountError(not_found) recovery card backup-codes CTA opens the codes tab directly', async () => {
  mockPasskey.mockRejectedValueOnce(new PasskeyAccountError('not_found'))
  const view = render()
  try {
    await clickPasskeySignIn(view)
    await flushPromises()
    await view
      .get('[data-test="passkey-recovery-restore-code"]')
      .trigger('click')
    await flushPromises()
    expect(view.find('[data-test="restore-panel-codes"]').exists()).toBe(true)
    expect(view.find('[data-test="restore-panel-password"]').exists()).toBe(
      false,
    )
  } finally {
    view.unmount()
  }
})
