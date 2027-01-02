/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import Setup from './Setup.vue'
import { inspectLegacyWallet } from '../accounts/legacy'
import {
  getCustomRelayBaseUrl,
  setCustomRelayBaseUrl,
  getDefaultRelayBaseUrl,
} from '@frank/wallet/chain'
import en from '../i18n/en-us'
import { useProfileStore } from '../stores/my-profile'
import * as ownProfile from '../utils/own-profile'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import { readPendingProfilePreview } from '../accounts/pending-profile-preview'

jest.mock('../accounts/pending-profile-preview', () => ({
  ...jest.requireActual('../accounts/pending-profile-preview'),
  readPendingProfilePreview: jest.fn(async () => undefined),
}))

jest.mock('../accounts/session', () => ({
  accountStatus: jest.requireActual('vue').reactive({
    status: 'fresh',
    revision: 0,
    account: null,
    pending: null,
    pendingReady: false,
    pendingIdentityAddress: null,
    pendingError: null,
  }),
  accountSession: {
    retry: jest.fn(async () => undefined),
    activatePending: jest.fn(async () => undefined),
    sealPendingWithPassword: jest.fn(async () => undefined),
    stage: jest.fn(async () => undefined),
    snapshot: jest.fn(async () => ({
      revision: 0,
      active: null,
      pending: null,
    })),
    setBip39Params: jest.fn(),
    getWallet: jest.fn(),
  },
  importBip39Wallet: jest.fn(),
}))

const mockBeginNew = jest.fn(async () => 'synth-descriptor')
const mockShare = jest.fn(() => 'synth-share')
const mockCancelCeremony = jest.fn()
const mockBeginRestore = jest.fn(async (text?: string) => text ?? '')
const mockConfirm = jest.fn(
  async (_shares: readonly string[], _name: string) => ({
    isRestore: false,
    discoveredRelayUrl: undefined,
  }),
)

const mockChoose = jest.fn(async (_index: number, _name: string) => ({
  isRestore: true,
  discoveredRelayUrl: undefined,
}))
const mockCreateDirect = jest.fn(async (_name = '') => ({
  isRestore: false,
  attemptId: 'direct-attempt-id',
  discoveredRelayUrl: undefined,
}))
const mockStageRestoredRoot = jest.fn(
  async (_readRoot: () => Promise<Uint8Array>) => ({
    isRestore: true,
    attemptId: 'restored-attempt-id',
    discoveredRelayUrl: undefined,
  }),
)

jest.mock('../accounts/ceremony', () => ({
  createAccountCeremony: () => ({
    cancel: mockCancelCeremony,
    beginNew: mockBeginNew,
    share: mockShare,
    beginRestore: mockBeginRestore,
    confirm: mockConfirm,
    choose: mockChoose,
    createDirect: mockCreateDirect,
    stageRestoredRoot: mockStageRestoredRoot,
  }),
  recoveryErrorMessage: (err: unknown) =>
    (err as Error)?.message ?? 'Account operation failed',
}))

const mockPush = jest.fn(async () => undefined)
// Setup's completions replace its entry: Back never returns to setup.
const mockReplace = jest.fn(async () => undefined)
const mockCurrentRoute = { value: { query: {} as Record<string, string> } }
// Nothing in setup leaves an entry Back would return to.
afterEach(() => expect(mockPush).not.toHaveBeenCalled())
jest.mock('vue-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    currentRoute: mockCurrentRoute,
  }),
}))

const { accountStatus: mockAccount, accountSession } = jest.requireMock(
  '../accounts/session',
)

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

function render() {
  return mount(Setup, {
    global: {
      mocks: { $t: t, $router: { push: mockPush, replace: mockReplace } },
      stubs: {
        UiHeader: { template: '<header><slot /></header>' },
        UiToolbar: { template: '<div><slot /></div>' },
        UiPageContainer: { template: '<main><slot /></main>' },
        UiPage: { template: '<div><slot /></div>' },
        UiIcon: { template: '<i />' },
        UiButton: {
          props: ['label', 'disabled'],
          template:
            '<button :disabled="disabled" @click="$emit(\'click\')">{{ label }}<slot /></button>',
        },
        UiCheckbox: true,
        UiAccordion: {
          props: ['label', 'caption'],
          template: '<div class="ui-accordion-stub"><slot /></div>',
        },
        UiCard: { template: '<div><slot /></div>' },
        UiCardSection: { template: '<div><slot /></div>' },
        UiCardActions: { template: '<div><slot /></div>' },
        UiAvatar: { template: '<span><slot /></span>' },
        UiForm: {
          template: '<form @submit.prevent="$emit(\'submit\')"><slot /></form>',
        },
        UiInput: {
          props: ['modelValue', 'placeholder', 'label', 'hint'],
          template: `
            <div class="ui-input-stub" :data-test="$attrs['data-test']">
              <input
                :data-test="$attrs['data-test'] === 'custom-relay-input' ? 'custom-relay-input-inner' : undefined"
                :value="modelValue"
                :placeholder="placeholder"
                @input="$emit('update:modelValue', $event.target.value)"
              />
              <slot name="append" />
              <span v-if="hint" class="ui-input-hint">{{ hint }}</span>
            </div>
          `,
        },
      },
    },
  })
}

async function fillSetupPassword(view: ReturnType<typeof render>) {
  await view
    .get('[data-test="setup-password-input"] input')
    .setValue('strong-test-password-1234')
  await view
    .get('[data-test="setup-password-confirm-input"] input')
    .setValue('strong-test-password-1234')
  await flushPromises()
}

describe('pending identity profile preview', () => {
  const address = '0x00000000000000000000000000000000000000Aa'
  const pending = {
    status: 'staging',
    account: {
      displayName: '',
      descriptor: 'PUBLIC',
      receipt: { operationId: 'preview-attempt' },
    },
    expectedActive: { revision: 0, accountId: null },
  }
  beforeEach(async () => {
    setActivePinia(createPinia())
    Object.assign(mockAccount, {
      status: 'pending',
      revision: 0,
      account: null,
      pending,
      pendingReady: true,
      pendingIdentityAddress: address,
      pendingError: null,
    })
    jest.mocked(readPendingProfilePreview).mockReset()
    await inspectLegacyWallet({
      get: async () => {
        throw { notFound: true }
      },
    })
  })
  afterEach(() => {
    jest.mocked(readPendingProfilePreview).mockReset()
    jest.mocked(readPendingProfilePreview).mockResolvedValue(undefined)
  })

  test('displays verified names beside the identity address', async () => {
    jest.mocked(readPendingProfilePreview).mockResolvedValue({
      name: 'Alice',
      username: 'alice',
    })
    const view = render()
    await flushPromises()
    expect(view.get('[data-test="pending-identity-address"]').text()).toBe(
      address,
    )
    expect(view.get('[data-test="pending-display-name"]').text()).toContain(
      'Alice',
    )
    expect(view.get('[data-test="pending-username"]').text()).toContain(
      '@alice',
    )
    view.unmount()
  })

  test('keeps missing names hidden and makes failures visible with retry', async () => {
    jest
      .mocked(readPendingProfilePreview)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ name: 'Alice' })
    const view = render()
    await flushPromises()
    expect(view.find('[data-test="pending-display-name"]').exists()).toBe(false)
    expect(view.find('[data-test="pending-username"]').exists()).toBe(false)
    expect(view.get('[data-test="pending-identity-address"]').text()).toBe(
      address,
    )
    await view.get('[data-test="advanced-relay-expansion"]').trigger('click')
    // A new request can also be triggered by a relay selection change.
    const input = view.get('[data-test="custom-relay-input"] input')
    await input.setValue('https://second-relay.example.test')
    await flushPromises()
    expect(view.get('[data-test="pending-profile-error"]').text()).toContain(
      en.accountRecovery.pending_profile_unreachable,
    )
    await view.get('[data-test="retry-pending-profile"]').trigger('click')
    await flushPromises()
    expect(view.get('[data-test="pending-display-name"]').text()).toContain(
      'Alice',
    )
    view.unmount()
  })

  test('discards a late profile result after the pending identity changes', async () => {
    let resolveOld!: (value: { name: string }) => void
    jest
      .mocked(readPendingProfilePreview)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveOld = resolve
          }),
      )
      .mockResolvedValueOnce({ name: 'Bob' })
    const view = render()
    Object.assign(mockAccount, {
      pending: {
        ...pending,
        account: {
          ...pending.account,
          receipt: { operationId: 'second-attempt' },
        },
      },
      pendingIdentityAddress: '0x00000000000000000000000000000000000000Bb',
    })
    await nextTick()
    resolveOld({ name: 'Alice' })
    await flushPromises()
    expect(view.get('[data-test="pending-display-name"]').text()).toContain(
      'Bob',
    )
    expect(view.text()).not.toContain('Alice')
    view.unmount()
  })
})

describe('Setup page advanced relay configuration', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear()
    setCustomRelayBaseUrl(undefined)
    Object.assign(mockAccount, {
      status: 'fresh',
      revision: 0,
      account: null,
      pending: null,
      pendingReady: false,
      pendingError: null,
    })
    await inspectLegacyWallet({
      get: async () => {
        throw { notFound: true }
      },
    })
    mockCurrentRoute.value.query = {}
    mockPush.mockClear()
    mockReplace.mockClear()
    mockBeginNew.mockClear()
    mockBeginRestore.mockClear()
    mockConfirm.mockClear()
    accountSession.activatePending.mockClear()
    accountSession.getWallet.mockReset()
    jest.restoreAllMocks()
  })

  afterEach(() => {
    setCustomRelayBaseUrl(undefined)
    localStorage.clear()
  })

  test('renders advanced relay server section with default relay URL during account creation', async () => {
    const view = render()
    // Click Create Frank Account (new account)
    await view.get('[data-test="new-account"]').trigger('click')
    await flushPromises()

    // Advanced relay expansion should be visible
    expect(view.find('[data-test="advanced-relay-expansion"]').exists()).toBe(
      true,
    )
    expect(view.find('[data-test="backup-policy"]').exists()).toBe(false)
    // Create Account stays disabled while Display name is empty or whitespace-only.
    expect(
      view.get('[data-test="generate-backups"]').attributes('disabled'),
    ).toBeDefined()
    const displayNameInput = view.get('[data-test="display-name"] input')
    await displayNameInput.setValue('   ')
    await flushPromises()
    expect(
      view.get('[data-test="generate-backups"]').attributes('disabled'),
    ).toBeDefined()
    await displayNameInput.setValue('Alice')
    await fillSetupPassword(view)
    expect(
      view.get('[data-test="generate-backups"]').attributes('disabled'),
    ).toBeUndefined()

    // Inner input should have default relay URL
    const defaultRelay = getDefaultRelayBaseUrl()
    const input = view.get('[data-test="custom-relay-input-inner"]')
    expect((input.element as HTMLInputElement).value).toBe(defaultRelay)

    view.unmount()
  })

  test('allows entering a custom relay URL and saving it upon account creation', async () => {
    const view = render()
    await view.get('[data-test="new-account"]').trigger('click')
    await flushPromises()

    // Shard policy selection is not shown during account creation
    expect(view.find('[data-test="backup-policy"]').exists()).toBe(false)

    // Enter display name and custom relay URL
    await view.get('[data-test="display-name"] input').setValue('Alice')
    await fillSetupPassword(view)
    const customUrl = 'https://custom-relay.example.com'
    const input = view.get('[data-test="custom-relay-input-inner"]')
    await input.setValue(customUrl)
    await flushPromises()

    // Reset button should now be present
    expect(view.find('[data-test="reset-default-relay"]').exists()).toBe(true)

    // Submit form
    await view.get('form').trigger('submit')
    await flushPromises()

    // Custom relay should now be persisted in custom relay store
    expect(getCustomRelayBaseUrl()).toBe(customUrl)

    view.unmount()
  })

  test('reset button restores default relay URL and clears custom relay setting', async () => {
    const view = render()
    await view.get('[data-test="new-account"]').trigger('click')
    await flushPromises()

    expect(view.find('[data-test="backup-policy"]').exists()).toBe(false)

    await view.get('[data-test="display-name"] input').setValue('Alice')
    await fillSetupPassword(view)
    const defaultRelay = getDefaultRelayBaseUrl()
    const customUrl = 'https://custom-relay.example.com'
    const input = view.get('[data-test="custom-relay-input-inner"]')
    await input.setValue(customUrl)
    await flushPromises()

    expect(view.find('[data-test="reset-default-relay"]').exists()).toBe(true)

    // Click reset button
    await view.get('[data-test="reset-default-relay"]').trigger('click')
    await flushPromises()

    // Input should be back to default relay
    expect((input.element as HTMLInputElement).value).toBe(defaultRelay)

    // Submit form
    await view.get('form').trigger('submit')
    await flushPromises()

    // Should NOT have custom relay saved
    expect(getCustomRelayBaseUrl()).toBeUndefined()

    view.unmount()
  })

  test('restores account with existing directory entry: sets custom relay and reflects in UI', async () => {
    const discoveredRelay = 'https://home-relay-discovered.example.com'
    mockConfirm.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'fresh',
        pending: {
          status: 'staging',
          account: { displayName: 'Restored User', descriptor: 'PUBLIC-DESC' },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
        pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
      })
      return {
        isRestore: true,
        subject: '02' + 'aa'.repeat(32),
        address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        discoveredRelayUrl: discoveredRelay,
      }
    })

    const view = render()
    // Click Restore backup codes (opens restore-shares on the codes tab directly)
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()
    await view
      .get('[data-test="confirm-shares"] input')
      .setValue('share1\nshare2')
    await flushPromises()

    // Submit restore form
    await view.get('form').trigger('submit')
    await flushPromises()

    // setCustomRelayBaseUrl should be called and custom relay persisted
    expect(getCustomRelayBaseUrl()).toBe(discoveredRelay)

    // UI should reflect discovered relay
    const statusNotice = view.find('[data-test="relay-discovered-status"]')
    expect(statusNotice.exists()).toBe(true)
    expect(statusNotice.text()).toContain(discoveredRelay)

    // Advanced options relay input should be populated with discovered relay
    const relayInput = view.get('[data-test="custom-relay-input"] input')
    expect((relayInput.element as HTMLInputElement).value).toBe(discoveredRelay)

    view.unmount()
  })

  test('restore does not ask for a display name before verifying the root', async () => {
    const view = render()
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()
    expect(view.find('[data-test="display-name"]').exists()).toBe(false)
    await view.get('[data-test="confirm-shares"] input').setValue('s1')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(mockConfirm).toHaveBeenCalledWith(['s1'], '')
    view.unmount()
  })

  test.each(['adopted', 'missing', 'unreachable'] as const)(
    'after activation an unnamed recovered account handles an %s profile',
    async outcome => {
      const identity = MonadIdentity.fromPrivateKeyHex('0x' + '02'.repeat(32))
      Object.assign(mockAccount, {
        pending: {
          status: 'staging',
          account: {
            displayName: '',
            descriptor: 'PUBLIC-DESC',
            receipt: { operationId: 'restore-op' },
          },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
        pendingIdentityAddress: identity.displayAddress,
      })
      accountSession.activatePending.mockImplementationOnce(async () => {
        Object.assign(mockAccount, {
          status: 'ready',
          pending: null,
          revision: 1,
        })
      })
      accountSession.getWallet.mockResolvedValue({ identity })
      const read = jest
        .spyOn(ownProfile, 'restoreOwnProfileWithRelay')
        .mockImplementation(async () => {
          // Profile restoration is downstream of durable custody activation.
          expect(mockAccount.status).toBe('ready')
          expect(mockAccount.pending).toBeNull()
          return outcome
        })
      const view = render()
      await fillSetupPassword(view)
      await view.get('[data-test="activate-account"]').trigger('click')
      await flushPromises()
      expect(read).toHaveBeenCalledTimes(1)
      // A relay that did not answer does not hold the account back: it opens, and the
      // profile is adopted in the background once the relay answers.
      expect(mockReplace).toHaveBeenCalledWith(
        outcome === 'missing' ? '/profile' : '/wallet',
      )
      expect(view.emitted('setupCompleted')).toHaveLength(1)
      expect(view.find('[data-test="account-error"]').exists()).toBe(false)
      expect(accountSession.activatePending).toHaveBeenCalledTimes(1)
      expect(mockAccount.status).toBe('ready')
      view.unmount()
    },
  )

  test.each([
    [
      '/onboard?peer=alice&conversationId=thread-2',
      '/onboard?peer=alice&conversationId=thread-2',
    ],
    ['//evil.example', '/wallet'],
  ])(
    'resolves %s only after restored account activation',
    async (returnTo, destination) => {
      mockCurrentRoute.value.query = { returnTo }
      Object.assign(mockAccount, {
        pending: {
          status: 'staging',
          account: {
            displayName: 'Recovered Name',
            descriptor: 'PUBLIC-DESC',
            receipt: { operationId: 'restore-op' },
          },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
      })
      accountSession.activatePending.mockImplementationOnce(async () => {
        expect(mockReplace).not.toHaveBeenCalled()
        Object.assign(mockAccount, {
          status: 'ready',
          pending: null,
          revision: 1,
        })
      })

      const view = render()
      await fillSetupPassword(view)
      await view.get('[data-test="activate-account"]').trigger('click')
      await flushPromises()
      expect(accountSession.activatePending).toHaveBeenCalledTimes(1)
      expect(mockReplace).toHaveBeenCalledWith(destination)
      view.unmount()
    },
  )

  test.each([
    ['/join-group?p=invite-token-123', '/join-group?p=invite-token-123'],
    ['//evil.example', '/wallet'],
    ['https://evil.example/join-group', '/wallet'],
    ['javascript:alert(1)', '/wallet'],
  ])(
    'honors safe ?redirect=%s and rejects unsafe values after activation',
    async (redirect, destination) => {
      mockCurrentRoute.value.query = { redirect }
      Object.assign(mockAccount, {
        pending: {
          status: 'staging',
          account: {
            displayName: 'Recovered Name',
            descriptor: 'PUBLIC-DESC',
            receipt: { operationId: 'restore-redirect-op' },
          },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
      })
      accountSession.activatePending.mockImplementationOnce(async () => {
        expect(mockReplace).not.toHaveBeenCalled()
        Object.assign(mockAccount, {
          status: 'ready',
          pending: null,
          revision: 1,
        })
      })

      const view = render()
      await fillSetupPassword(view)
      await view.get('[data-test="activate-account"]').trigger('click')
      await flushPromises()
      expect(accountSession.activatePending).toHaveBeenCalledTimes(1)
      expect(mockReplace).toHaveBeenCalledWith(destination)
      view.unmount()
    },
  )

  test('a profile that already has a name keeps it on activation', async () => {
    // The stored profile is this account's own (it was set up here before).
    useProfileStore().owner = '0x00000000000000000000000000000000000000aa'
    useProfileStore().profile.name = 'Existing Name'
    Object.assign(mockAccount, {
      status: 'fresh',
      pending: {
        status: 'staging',
        account: {
          displayName: 'Typed At Setup',
          descriptor: 'PUBLIC-DESC',
          receipt: { operationId: 'op-2' },
        },
        expectedActive: { revision: 0, accountId: null },
      },
      pendingReady: true,
      pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
    })
    accountSession.activatePending.mockImplementationOnce(async () => {
      Object.assign(mockAccount, { status: 'ready', pending: null })
    })
    const view = render()
    await flushPromises()
    await fillSetupPassword(view)
    await view.get('[data-test="activate-account"]').trigger('click')
    await flushPromises()
    expect(useProfileStore().profile.name).toBe('Existing Name')
    view.unmount()
  })

  test("another account's stored profile does not name the account set up now", async () => {
    useProfileStore().owner = '0x00000000000000000000000000000000000000bb'
    useProfileStore().profile = { name: 'Someone Else', bio: 'their bio' }
    Object.assign(mockAccount, {
      status: 'fresh',
      pending: {
        status: 'staging',
        account: {
          displayName: 'Typed At Setup',
          descriptor: 'PUBLIC-DESC',
          receipt: { operationId: 'op-3' },
        },
        expectedActive: { revision: 0, accountId: null },
      },
      pendingReady: true,
      pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
    })
    accountSession.activatePending.mockImplementationOnce(async () => {
      Object.assign(mockAccount, { status: 'ready', pending: null })
    })
    const view = render()
    await flushPromises()
    await fillSetupPassword(view)
    await view.get('[data-test="activate-account"]').trigger('click')
    await flushPromises()
    expect(useProfileStore().owner).toBe(
      '0x00000000000000000000000000000000000000aa',
    )
    expect(useProfileStore().profile).toEqual({ name: 'Typed At Setup' })
    view.unmount()
  })

  test('restores account with no directory entry: preserves default relay', async () => {
    mockConfirm.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'fresh',
        pending: {
          status: 'staging',
          account: {
            displayName: 'Offline Account',
            descriptor: 'PUBLIC-DESC',
          },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
        pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
      })
      return {
        isRestore: true,
        subject: '02' + 'bb'.repeat(32),
        address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        discoveredRelayUrl: undefined,
      }
    })

    const view = render()
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()

    await view
      .get('[data-test="confirm-shares"] input')
      .setValue('share1\nshare2')
    await flushPromises()

    await view.get('form').trigger('submit')
    await flushPromises()

    // Default relay preserved, custom relay is undefined
    expect(getCustomRelayBaseUrl()).toBeUndefined()

    // No discovered status notice shown
    expect(view.find('[data-test="relay-discovered-status"]').exists()).toBe(
      false,
    )

    // Advanced relay input reflects default relay
    const defaultRelay = getDefaultRelayBaseUrl()
    const relayInput = view.get('[data-test="custom-relay-input"] input')
    expect((relayInput.element as HTMLInputElement).value).toBe(defaultRelay)

    view.unmount()
  })

  test('handles probe error/offline during restore gracefully and preserves default relay', async () => {
    mockConfirm.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'fresh',
        pending: {
          status: 'staging',
          account: { displayName: 'Error Account', descriptor: 'PUBLIC-DESC' },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
        pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
      })
      return {
        isRestore: true,
        subject: '02' + 'cc'.repeat(32),
        address: '0xcccccccccccccccccccccccccccccccccccccccc',
        discoveredRelayUrl: undefined,
      }
    })

    const view = render()
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()

    await view
      .get('[data-test="confirm-shares"] input')
      .setValue('share1\nshare2')
    await flushPromises()

    await view.get('form').trigger('submit')
    await flushPromises()

    // Account recovery is not blocked, default relay preserved
    expect(getCustomRelayBaseUrl()).toBeUndefined()
    expect(view.find('[data-test="relay-discovered-status"]').exists()).toBe(
      false,
    )
    expect(view.find('[data-test="activate-account"]').exists()).toBe(true)

    view.unmount()
  })

  test('uses the ceremony discovery result without a second directory lookup', async () => {
    const discoveredRelay = 'https://probed-relay.example.com'
    const cashwebRelay = await import('@frank/cashweb/relay')
    const probeSpy = jest
      .spyOn(cashwebRelay, 'probeDirectoryRelay')
      .mockResolvedValueOnce(discoveredRelay)

    mockConfirm.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'fresh',
        pending: {
          status: 'staging',
          account: { displayName: 'Probe Test', descriptor: 'PUBLIC-DESC' },
          expectedActive: { revision: 0, accountId: null },
        },
        pendingReady: true,
        pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
      })
      return {
        isRestore: true,
        subject: '02' + 'dd'.repeat(32),
        address: '0xdddddddddddddddddddddddddddddddddddddddd',
        discoveredRelayUrl: discoveredRelay,
      }
    })

    const view = render()
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()

    await view
      .get('[data-test="confirm-shares"] input')
      .setValue('share1\nshare2')
    await flushPromises()

    await view.get('form').trigger('submit')
    await flushPromises()

    expect(probeSpy).not.toHaveBeenCalled()
    expect(getCustomRelayBaseUrl()).toBe(discoveredRelay)
    expect(view.find('[data-test="relay-discovered-status"]').text()).toContain(
      discoveredRelay,
    )

    probeSpy.mockRestore()
    view.unmount()
  })
})

describe('Setup page restore from more shares than the threshold', () => {
  const verdict = (
    position: number,
    status: string,
    extra: Record<string, unknown> = {},
  ) => ({
    position,
    identifier: 'abcd',
    index: 'qpzry9'[position],
    status,
    candidates: status === 'supports' ? [0] : [],
    code: null,
    ...extra,
  })
  const pendingAccount = {
    status: 'fresh',
    pending: {
      status: 'staging',
      account: { displayName: 'Restored', descriptor: 'PUBLIC-DESC' },
      expectedActive: { revision: 0, accountId: null },
    },
    pendingReady: true,
    pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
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
    mockConfirm.mockClear()
    mockChoose.mockClear()
  })
  async function enterShares(lines: string) {
    const view = render()
    await view.get('[data-test="restore-backup-codes"]').trigger('click')
    await flushPromises()
    expect(view.text()).toContain(
      en.accountRecovery.enter_at_least_the_threshold_number_of_shares,
    )
    await view.get('[data-test="confirm-shares"] input').setValue(lines)
    await view.get('form').trigger('submit')
    await flushPromises()
    return view
  }

  test('accepts extra shares and says which were used and which were not, and why', async () => {
    mockConfirm.mockImplementationOnce(async () => {
      Object.assign(mockAccount, pendingAccount)
      return {
        isRestore: true,
        discoveredRelayUrl: undefined,
        report: [
          verdict(0, 'supports'),
          verdict(1, 'inconsistent'),
          verdict(2, 'different-set', { identifier: 'wxyz' }),
          verdict(3, 'duplicate'),
          verdict(4, 'invalid', { identifier: null, index: null }),
          verdict(5, 'supports'),
        ],
      } as never
    })
    const view = await enterShares('a\nb\nc\nd\ne\nf')
    const report = view.get('[data-test="share-report"]').text()
    expect(report).toContain('Backup code 1 (index q): used.')
    expect(report).toContain(
      'Backup code 2 (index p): does not belong to this backup',
    )
    expect(report).toContain(
      'Backup code 3 (set wxyz): from a different backup set.',
    )
    expect(report).toContain('Backup code 4: entered more than once.')
    expect(report).toContain('Backup code 5: could not be read.')
    expect(report).toContain('Backup code 6 (index 9): used.')
    // The pending screen still shows whose account this is before Activate.
    expect(view.get('[data-test="pending-identity-address"]').text()).toBe(
      pendingAccount.pendingIdentityAddress,
    )
    view.unmount()
  })

  test('complete backups of two accounts: shows both addresses and stages only the one the user picks', async () => {
    mockConfirm.mockImplementationOnce(
      async () =>
        ({
          isRestore: true,
          report: [0, 1, 2, 3].map(position => ({
            ...verdict(position, 'supports'),
            candidates: [position % 2],
          })),
          candidates: [
            { address: '0xAAAA', descriptor: 'desc-a', supporting: [0, 2] },
            { address: '0xBBBB', descriptor: 'desc-b', supporting: [1, 3] },
          ],
        }) as never,
    )
    const view = await enterShares('a\nb\nc\nd')
    expect(view.get('[data-test="restore-choose-warning"]').text()).toBe(
      en.accountRecovery.restore_choose_explained,
    )
    const candidates = view.findAll('[data-test="restore-candidate"]')
    expect(
      candidates.map(c =>
        c.get('[data-test="restore-candidate-address"]').text(),
      ),
    ).toEqual(['0xAAAA', '0xBBBB'])
    expect(
      candidates.map(c =>
        c.get('[data-test="restore-candidate-shares"]').text(),
      ),
    ).toEqual([
      'Built from backup codes 1, 3.',
      'Built from backup codes 2, 4.',
    ])
    // Nothing is staged or offered for activation until the user picks.
    expect(mockChoose).not.toHaveBeenCalled()
    expect(view.find('[data-test="activate-account"]').exists()).toBe(false)

    mockChoose.mockImplementationOnce(async () => {
      Object.assign(mockAccount, pendingAccount)
      return { isRestore: true, discoveredRelayUrl: undefined }
    })
    await candidates[1]
      .get('[data-test="restore-candidate-pick"]')
      .trigger('click')
    await flushPromises()
    expect(mockChoose).toHaveBeenCalledWith(1, '')
    const report = view.get('[data-test="share-report"]').text()
    expect(report).toContain('Backup code 2 (index p): used.')
    expect(report).toContain(
      'Backup code 1 (index q): does not belong to this backup',
    )
    expect(view.find('[data-test="activate-account"]').exists()).toBe(true)
    view.unmount()
  })

  test('a refused restore still says which share was wrong', async () => {
    mockConfirm.mockImplementationOnce(async () => {
      throw Object.assign(new Error('refused'), {
        code: 'bad-checksum',
        shares: [
          verdict(0, 'invalid', { index: null }),
          verdict(1, 'inconsistent'),
        ],
      })
    })
    const view = await enterShares('a\nb')
    expect(view.get('[data-test="account-error"]').text()).toBe('refused')
    expect(view.get('[data-test="share-report"]').text()).toContain(
      'Backup code 1: could not be read.',
    )
    expect(view.find('[data-test="activate-account"]').exists()).toBe(false)
    view.unmount()
  })
})

describe('Setup restore 3-way tab toggle', () => {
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
    mockCurrentRoute.value.query = {}
    mockPush.mockClear()
    mockReplace.mockClear()
    mockBeginRestore.mockClear()
  })

  test('defaults to Username / Password and switches cleanly across all 3 restore tabs', async () => {
    mockCurrentRoute.value.query = { mode: 'restore' }
    const view = render()
    try {
      await flushPromises()

      const tabButtons = view.findAll('[role="tab"]')
      expect(tabButtons.map(b => b.text().trim())).toEqual([
        en.relayBackup.restoreTabPassword,
        en.relayBackup.restoreTabPasskey,
        en.relayBackup.restoreTabCodes,
      ])
      expect(tabButtons[0]?.attributes('aria-selected')).toBe('true')

      // Tab 1: Username / Password (default)
      expect(view.find('[data-test="restore-panel-password"]').exists()).toBe(
        true,
      )
      expect(
        view.find('[data-test="restore-relay-handle-input"]').exists(),
      ).toBe(true)
      expect(
        view.find('[data-test="restore-relay-password-input"]').exists(),
      ).toBe(true)
      expect(
        view.find('[data-test="restore-relay-password-submit"]').exists(),
      ).toBe(true)
      expect(view.find('[data-test="advanced-relay-expansion"]').exists()).toBe(
        true,
      )
      expect(view.find('[data-test="cancel-ceremony"]').exists()).toBe(true)
      expect(view.find('[data-test="confirm-shares"]').exists()).toBe(false)
      expect(view.find('[data-test="restore-panel-passkey"]').exists()).toBe(
        false,
      )
      expect(view.find('[data-test="restore-panel-codes"]').exists()).toBe(
        false,
      )

      // Tab 2: Passkey
      await tabButtons[1]!.trigger('click')
      await flushPromises()
      expect(tabButtons[1]?.attributes('aria-selected')).toBe('true')
      expect(view.find('[data-test="restore-panel-passkey"]').exists()).toBe(
        true,
      )
      expect(view.get('[data-test="restore-passkey-hint"]').text()).toBe(
        en.relayBackup.restorePasskeyTabHint,
      )
      expect(view.find('[data-test="advanced-relay-expansion"]').exists()).toBe(
        true,
      )
      expect(view.find('[data-test="cancel-ceremony"]').exists()).toBe(true)
      expect(view.find('[data-test="confirm-shares"]').exists()).toBe(false)
      // jsdom does not support WebAuthn PRF, so unsupported note renders cleanly
      expect(
        view.find('[data-test="restore-passkey-unsupported"]').exists(),
      ).toBe(true)

      // Tab 3: Recovery Codes
      await tabButtons[2]!.trigger('click')
      await flushPromises()
      expect(tabButtons[2]?.attributes('aria-selected')).toBe('true')
      expect(view.find('[data-test="restore-panel-codes"]').exists()).toBe(true)
      expect(view.find('[data-test="confirm-shares"]').exists()).toBe(true)
      expect(view.find('[data-test="verify-backups"]').exists()).toBe(true)
      expect(view.find('[data-test="advanced-relay-expansion"]').exists()).toBe(
        true,
      )
      expect(view.find('[data-test="cancel-ceremony"]').exists()).toBe(true)
      expect(view.find('[data-test="restore-panel-password"]').exists()).toBe(
        false,
      )

      // Switch back to Username / Password
      await tabButtons[0]!.trigger('click')
      await flushPromises()
      expect(tabButtons[0]?.attributes('aria-selected')).toBe('true')
      expect(view.find('[data-test="restore-panel-password"]').exists()).toBe(
        true,
      )
      expect(view.find('[data-test="confirm-shares"]').exists()).toBe(false)
    } finally {
      view.unmount()
    }
  })

  test('renders password-manager-compatible login form with custom relay outside the form and syncs native change events', async () => {
    mockCurrentRoute.value.query = { mode: 'restore' }
    const view = mount(Setup, {
      global: {
        mocks: { $t: t, $router: { push: mockPush, replace: mockReplace } },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<div><slot /></div>' },
          UiIcon: { template: '<i />' },
          UiCheckbox: true,
          UiAccordion: {
            props: ['label', 'caption'],
            template: '<div class="ui-accordion-stub"><slot /></div>',
          },
          UiCard: { template: '<div><slot /></div>' },
          UiCardSection: { template: '<div><slot /></div>' },
          UiCardActions: { template: '<div><slot /></div>' },
          UiAvatar: { template: '<span><slot /></span>' },
        },
      },
    })
    try {
      await flushPromises()

      const panel = view.get('[data-test="restore-panel-password"]')
      const form = panel.get('form')
      expect(form.attributes('method')).toBe('post')
      expect(form.attributes('name')).toBe('rapture-cloud-backup-signin')
      expect(form.attributes('autocomplete')).toBe('on')

      const usernameInput = form.get(
        '[data-test="restore-relay-handle-input"] input',
      )
      expect(usernameInput.attributes('id')).toBe('rapture-restore-username')
      expect(usernameInput.attributes('name')).toBe('username')
      expect(usernameInput.attributes('type')).toBe('text')
      expect(usernameInput.attributes('autocomplete')).toBe('username')

      const passwordInput = form.get(
        '[data-test="restore-relay-password-input"] input',
      )
      expect(passwordInput.attributes('id')).toBe('rapture-restore-password')
      expect(passwordInput.attributes('name')).toBe('password')
      expect(passwordInput.attributes('type')).toBe('password')
      expect(passwordInput.attributes('autocomplete')).toBe('current-password')

      // Advanced relay URL input sits outside the login <form> so password managers
      // never mistake it for a username or email field.
      expect(form.find('[data-test="custom-relay-input"]').exists()).toBe(false)
      const relayInput = panel.get('[data-test="custom-relay-input"] input')
      expect(relayInput.attributes('type')).toBe('url')
      expect(relayInput.attributes('autocomplete')).toBe('off')

      const submitBtn = form.get('[data-test="restore-relay-password-submit"]')
      expect(submitBtn.attributes('disabled')).toBeDefined()

      // Simulate a password manager that sets input.value and dispatches only `change`.
      const userEl = usernameInput.element as HTMLInputElement
      const passEl = passwordInput.element as HTMLInputElement
      userEl.value = 'alice'
      userEl.dispatchEvent(new Event('change', { bubbles: true }))
      passEl.value = 'correct-horse-battery-staple'
      passEl.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()

      expect(submitBtn.attributes('disabled')).toBeUndefined()
    } finally {
      view.unmount()
    }
  })

  test('renders password-manager-compatible local vault password fields in policy mode and syncs native change events', async () => {
    const view = mount(Setup, {
      global: {
        mocks: { $t: t, $router: { push: mockPush, replace: mockReplace } },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<div><slot /></div>' },
          UiIcon: { template: '<i />' },
          UiCheckbox: true,
          UiAccordion: {
            props: ['label', 'caption'],
            template: '<div class="ui-accordion-stub"><slot /></div>',
          },
          UiCard: { template: '<div><slot /></div>' },
          UiCardSection: { template: '<div><slot /></div>' },
          UiCardActions: { template: '<div><slot /></div>' },
          UiAvatar: { template: '<span><slot /></span>' },
        },
      },
    })
    try {
      await view.get('[data-test="new-account"]').trigger('click')
      await flushPromises()

      await view.get('[data-test="display-name"] input').setValue('Alice')
      const passInput = view.get('[data-test="setup-password-input"] input')
      const confirmInput = view.get(
        '[data-test="setup-password-confirm-input"] input',
      )

      expect(passInput.attributes('id')).toBe('rapture-setup-policy-password')
      expect(passInput.attributes('name')).toBe('new-password')
      expect(passInput.attributes('autocomplete')).toBe('new-password')
      expect(confirmInput.attributes('id')).toBe(
        'rapture-setup-policy-password-confirm',
      )
      expect(confirmInput.attributes('name')).toBe('confirm-new-password')
      expect(confirmInput.attributes('autocomplete')).toBe('new-password')

      const createBtn = view.get('[data-test="generate-backups"]')
      expect(createBtn.attributes('disabled')).toBeDefined()

      const passEl = passInput.element as HTMLInputElement
      const confirmEl = confirmInput.element as HTMLInputElement
      passEl.value = 'strong-vault-password-1234'
      passEl.dispatchEvent(new Event('change', { bubbles: true }))
      confirmEl.value = 'strong-vault-password-1234'
      confirmEl.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()

      expect(createBtn.attributes('disabled')).toBeUndefined()
    } finally {
      view.unmount()
    }
  })

  test('P1-2: inline choice-screen login not_found displays handle/password error instead of Passkey error', async () => {
    const relayBackup = await import('../accounts/relay-vault-backup')
    const spy = jest
      .spyOn(relayBackup, 'restoreRelayVaultBackupWithOpaquePassword')
      .mockRejectedValueOnce(
        new relayBackup.RelayVaultBackupError('not_found', 'no backup'),
      )
    const view = render()
    try {
      await view
        .get('[data-test="setup-login-username"] input')
        .setValue('nobody')
      await view
        .get('[data-test="setup-login-password"] input')
        .setValue('wrong-password-1234')
      await flushPromises()
      expect(
        view.get('[data-test="setup-login-submit"]').attributes('disabled'),
      ).toBeUndefined()
      await view.get('[data-test="setup-login-form"]').trigger('submit')
      await flushPromises()

      expect(spy).toHaveBeenCalledWith(
        expect.any(String),
        'nobody',
        'wrong-password-1234',
      )
      const errText = view.get('[data-test="account-error"]').text()
      expect(errText).toBe(t('relayBackup.errorInvalidCredentials'))
      expect(errText).not.toMatch(/Passkey/i)
    } finally {
      spy.mockRestore()
      view.unmount()
    }
  })

  test('P2-3: shows Mainnet/Testnet network switcher on restore and restore-shares modes', async () => {
    mockCurrentRoute.value.query = { mode: 'restore' }
    const view = render()
    try {
      await flushPromises()
      expect(view.find('[data-test="setup-network-switcher"]').exists()).toBe(
        true,
      )
      await view.get('[data-test="setup-network-testnet"]').trigger('click')
      await flushPromises()
      expect(
        view
          .get('[data-test="setup-network-testnet"]')
          .attributes('aria-pressed'),
      ).toBe('true')
    } finally {
      view.unmount()
      mockCurrentRoute.value.query = {}
    }
  })

  test('displays Lotus xpi1 address instead of raw 0x EVM address on Confirm identity when pendingLotusAddress is present', async () => {
    const lotusAddr =
      'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqs2c9a6'
    Object.assign(mockAccount, {
      status: 'pending',
      pending: {
        status: 'staging',
        account: {
          displayName: 'Alice',
          descriptor: 'ms10tests',
          fingerprint: 'fp-lotus',
          receipt: {
            operationId: 'attempt-lotus',
            context: { accountId: 'acct-lotus' },
          },
        },
        expectedActive: { revision: 0, accountId: null },
      },
      pendingReady: true,
      pendingIdentityAddress: '0x00000000000000000000000000000000000000Aa',
      pendingLotusAddress: lotusAddr,
    })
    const view = render()
    try {
      await flushPromises()
      expect(view.get('[data-test="pending-identity-address"]').text()).toBe(
        lotusAddr,
      )
      expect(
        view.get('[data-test="pending-identity-address"]').text(),
      ).not.toContain('0x')
    } finally {
      Object.assign(mockAccount, {
        status: 'fresh',
        account: null,
        pending: null,
        pendingReady: false,
        pendingIdentityAddress: null,
        pendingLotusAddress: null,
      })
      view.unmount()
    }
  })

  test('password restore reuses the entered password to seal local vault and skips redundant vault protection prompt', async () => {
    const relayBackup = await import('../accounts/relay-vault-backup')
    const { accountSession: mockedSession } =
      await import('../accounts/session')
    const seed = new Uint8Array(32).fill(0x5a)
    const restoreSpy = jest
      .spyOn(relayBackup, 'restoreRelayVaultBackupWithOpaquePassword')
      .mockResolvedValueOnce({
        seed,
        envelope: {} as never,
        updatedAtMs: Date.now(),
        opaqueHandle: 'alice',
      })
    const existingAccount = {
      displayName: 'Existing',
      descriptor: 'ms10existing',
      fingerprint: 'fp-existing',
      receipt: {
        operationId: 'op-existing',
        context: { accountId: 'acct-existing' },
      },
    }
    Object.assign(mockAccount, {
      status: 'ready',
      account: existingAccount,
      pending: null,
      pendingReady: false,
    })
    const sealSpy = jest.mocked(mockedSession.sealPendingWithPassword!)
    sealSpy.mockClear()
    mockStageRestoredRoot.mockImplementationOnce(async () => {
      Object.assign(mockAccount, {
        status: 'pending',
        pending: {
          status: 'staging',
          account: {
            displayName: 'Alice',
            descriptor: 'ms10restored',
            fingerprint: 'fp-restored',
            receipt: {
              operationId: 'attempt-pw-restore',
              context: { accountId: 'acct-restored' },
            },
          },
          expectedActive: { revision: 1, accountId: 'acct-existing' },
        },
        pendingReady: true,
        pendingIdentityAddress: '0x00000000000000000000000000000000000000Bb',
        pendingLotusAddress:
          'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqs2c9a6',
      })
      return {
        attemptId: 'attempt-pw-restore',
        isRestore: true,
        discoveredRelayUrl: undefined,
      }
    })

    const view = render()
    try {
      await view
        .findComponent('[data-test="replace-ack"]')
        .vm.$emit('update:modelValue', true)
      await flushPromises()
      await view
        .get('[data-test="setup-login-username"] input')
        .setValue('alice')
      await view
        .get('[data-test="setup-login-password"] input')
        .setValue('my-relay-password-2026')
      await flushPromises()
      await view.get('[data-test="setup-login-form"]').trigger('submit')
      await flushPromises()

      expect(sealSpy).toHaveBeenCalledWith('my-relay-password-2026')
      expect(view.find('[data-test="vault-protection-card"]').exists()).toBe(
        false,
      )
    } finally {
      restoreSpy.mockRestore()
      Object.assign(mockAccount, {
        status: 'fresh',
        account: null,
        pending: null,
        pendingReady: false,
        pendingIdentityAddress: null,
        pendingLotusAddress: null,
      })
      view.unmount()
    }
  })

  test('inline choice-screen login form has password-manager attributes, syncs native change events, and sits next to Passkey login', async () => {
    const view = mount(Setup, {
      global: {
        mocks: { $t: t, $router: { push: mockPush, replace: mockReplace } },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<div><slot /></div>' },
          UiIcon: { template: '<i />' },
          UiCheckbox: true,
          UiAccordion: {
            props: ['label', 'caption'],
            template: '<div class="ui-accordion-stub"><slot /></div>',
          },
          UiCard: { template: '<div><slot /></div>' },
          UiCardSection: { template: '<div><slot /></div>' },
          UiCardActions: { template: '<div><slot /></div>' },
          UiAvatar: { template: '<span><slot /></span>' },
        },
      },
    })
    try {
      const form = view.get('[data-test="setup-login-form"]')
      expect(form.attributes('method')).toBe('post')
      expect(form.attributes('autocomplete')).toBe('on')

      const usernameInput = form.get('[data-test="setup-login-username"] input')
      expect(usernameInput.attributes('name')).toBe('username')
      expect(usernameInput.attributes('autocomplete')).toBe('username')

      const passwordInput = form.get('[data-test="setup-login-password"] input')
      expect(passwordInput.attributes('type')).toBe('password')
      expect(passwordInput.attributes('name')).toBe('password')
      expect(passwordInput.attributes('autocomplete')).toBe('current-password')

      const actions = form.get('[data-test="setup-login-actions"]')
      const submitBtn = actions.get('[data-test="setup-login-submit"]')
      const passkeyBtn = actions.get('[data-test="passkey-login"]')
      expect(submitBtn.attributes('type')).toBe('submit')
      expect(passkeyBtn.attributes('type')).toBe('button')
      expect(submitBtn.attributes('disabled')).toBeDefined()

      const userEl = usernameInput.element as HTMLInputElement
      const passEl = passwordInput.element as HTMLInputElement
      userEl.value = 'alice'
      userEl.dispatchEvent(new Event('change', { bubbles: true }))
      passEl.value = 'correct-horse-battery-staple'
      passEl.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()

      expect(submitBtn.attributes('disabled')).toBeUndefined()
    } finally {
      view.unmount()
    }
  })
})
