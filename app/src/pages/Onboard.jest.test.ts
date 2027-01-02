/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://app.rapture.im/"}
 */
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive, toRaw } from 'vue'
import {
  accountSession as mockSession,
  accountStatus,
} from '../accounts/session'
import { useChatStore, setConversationIdSalt } from '../stores/chats'
import { useSettingsStore } from '../stores/settings'
import { pendingRelayData, useContactStore } from '../stores/contacts'
import {
  IDENTITY_PROFILES_STORAGE_KEY,
  createIdentityProfile,
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
  setIdentityNetworkMode,
} from '../accounts/identity-profiles'
import * as identityHotswap from '../accounts/identity-hotswap'
import { activeChain, loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
import { createRoutes } from '../router/routes'
import createAppRouter from '../router/index'
import { setStartupRestoration } from '../boot/startup-state'
import {
  createClaimLink,
  parseClaimLink,
} from '../../../packages/wallet/claim-link'
import InvitesPage from './InvitesPage.vue'
import Onboard from './Onboard.vue'
import AccountSyncReceive from './AccountSyncReceive.vue'

const mockReceiveAccount = jest.fn()
jest.mock('../../src-bex/runtime-adapter', () => {
  process.env.APP_BRAND = 'rapture'
  process.env.QCLI_ACCOUNT_SYNC_ORIGIN = 'https://app.rapture.im'
  return jest.requireActual('../../src-bex/runtime-adapter')
})
jest.mock('../utils/extension-account-sync', () => ({
  ...jest.requireActual('../utils/extension-account-sync'),
  receiveAccountOverBridge: (...args: unknown[]) => mockReceiveAccount(...args),
}))

const mockCreateDirect = jest.fn()
const mockBeginPasskey = jest.fn()
const mockCancel = jest.fn()
const mockBeginRestore = jest.fn(async () => '')
const mockConfirmRestore = jest.fn(async () => ({ attemptId: 'restore-1' }))

jest.mock('../accounts/ceremony', () => ({
  createAccountCeremony: () => ({
    cancel: mockCancel,
    createDirect: mockCreateDirect,
    beginPasskey: mockBeginPasskey,
    beginRestore: mockBeginRestore,
    confirm: mockConfirmRestore,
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
  supportsPasskeyPrf: () => true,
}))

const mockNameOwnProfile = jest.fn(async () => undefined)
const mockEnsureConversationIdSalt = jest.fn(async () => {
  setConversationIdSalt(new Uint8Array(16).fill(7))
})

const mockMessagingWallet = jest.fn<unknown, []>(() => undefined)

jest.mock('../utils/identity-session', () => ({
  nameOwnProfile: (...args: unknown[]) => mockNameOwnProfile(...args),
  ensureConversationIdSalt: () => mockEnsureConversationIdSalt(),
  messagingWallet: () => mockMessagingWallet(),
}))

const mockIsOwnAddress = jest.fn<Promise<boolean>, [string]>(async () => false)
jest.mock('../utils/own-address', () => ({
  getOwnCanonicalAddress: jest.fn(
    async () => '0x9999999999999999999999999999999999999999',
  ),
  sameCanonicalAddress: (a?: string | null, b?: string | null) =>
    Boolean(a && b && a.toLowerCase() === b.toLowerCase()),
  isOwnAddress: (addr: string) => mockIsOwnAddress(addr),
}))

const mockPush = jest.fn(async () => undefined)
// Finishing onboarding replaces it with the conversation: Back does not reopen the form.
const mockReplace = jest.fn(async () => undefined)
const mockRoute = reactive<{
  path: string
  fullPath: string
  hash?: string
  params: Record<string, string>
  query: Record<string, string>
}>({
  path: '/onboard',
  fullPath: '/onboard',
  hash: '',
  params: {},
  query: {},
})

let capturedBeforeEachGuards: Array<
  (
    to: Record<string, unknown>,
    from: Record<string, unknown>,
  ) => Promise<unknown>
> = []

jest.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  onBeforeRouteLeave: jest.fn(),
  useRoute: () => mockRoute,
  createRouter: () => ({
    beforeEach: (
      guard: (
        to: Record<string, unknown>,
        from: Record<string, unknown>,
      ) => Promise<unknown>,
    ) => {
      capturedBeforeEachGuards.push(guard)
    },
    afterEach: jest.fn(),
    onError: jest.fn(),
  }),
  // The router listens to its history for Back (utils/navigation).
  createMemoryHistory: jest.fn(() => ({ listen: jest.fn() })),
  createWebHistory: jest.fn(() => ({ listen: jest.fn() })),
  createWebHashHistory: jest.fn(() => ({ listen: jest.fn() })),
}))

const mockAccount = reactive(toRaw(accountStatus))

function renderOnboard(props: Record<string, unknown> = {}) {
  return mount(Onboard, {
    props,
    global: {
      mocks: {
        $t: (key: string) => key,
        $router: { push: mockPush, replace: mockReplace },
      },
      stubs: {
        UiHeader: { template: '<header><slot /></header>' },
        UiToolbar: { template: '<div><slot /></div>' },
        UiPageContainer: { template: '<main><slot /></main>' },
        UiPage: { template: '<div><slot /></div>' },
        UiCard: { template: '<div><slot /></div>' },
        UiCardSection: { template: '<div><slot /></div>' },
        UiCardActions: { template: '<div><slot /></div>' },
        UiBadge: { template: '<span><slot /></span>' },
        UiBanner: { template: '<div><slot /></div>' },
        UiButton: {
          props: ['label', 'disable', 'loading'],
          template: '<button :disabled="disable">{{ label }}<slot /></button>',
        },
        UiInput: {
          props: ['modelValue', 'disable', 'label'],
          template:
            '<input :value="modelValue" :disabled="disable" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
      },
    },
  })
}

const priorBrand = process.env.APP_BRAND
afterEach(() => {
  if (priorBrand === undefined) delete process.env.APP_BRAND
  else process.env.APP_BRAND = priorBrand
})

const PEER_ADDRESS = '0x1111111111111111111111111111111111111111'

function pendingContactNamed(name: string) {
  return {
    ...pendingRelayData,
    profile: {
      ...pendingRelayData.profile,
      name,
      pubKey: null,
    },
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  setConversationIdSalt(new Uint8Array(16).fill(7))
  capturedBeforeEachGuards = []
  Object.assign(mockAccount, {
    status: 'fresh',
    revision: 0,
    account: null,
    pending: null,
    pendingReady: false,
    pendingIdentityAddress: null,
    pendingError: null,
  })
  mockRoute.query = {}
  mockRoute.hash = ''
  mockRoute.fullPath = '/onboard'
  if (typeof window !== 'undefined') {
    window.location.hash = ''
    window.localStorage.removeItem(IDENTITY_PROFILES_STORAGE_KEY)
    window.localStorage.removeItem('frank:redeemed-claim-ids')
    window.localStorage.removeItem('frank:claim-handshake-sent-ids')
  }
  identityHotswap.bumpIdentityProfilesVersion()
  mockMessagingWallet.mockReset()
  mockMessagingWallet.mockReturnValue(undefined)
  mockPush.mockClear()
  mockReplace.mockClear()
  mockCreateDirect.mockReset()
  mockBeginPasskey.mockReset()
  mockCancel.mockClear()
  mockBeginRestore.mockClear()
  mockConfirmRestore.mockClear()
  mockReceiveAccount.mockReset()
  mockNameOwnProfile.mockClear()
  mockEnsureConversationIdSalt.mockClear()

  const contactStore = useContactStore()
  jest.spyOn(contactStore, 'refresh').mockResolvedValue(undefined)

  jest.spyOn(mockSession, 'initialize').mockResolvedValue(undefined)
  jest
    .spyOn(mockSession, 'sealPendingWithPassword')
    .mockResolvedValue(undefined)
  jest.spyOn(mockSession, 'activatePending').mockImplementation(async () => {
    mockAccount.account = mockAccount.pending?.account ?? {
      accountId: 'acc-1',
      displayName: 'Alice',
      descriptor: 'DESC-1',
      receipt: { operationId: 'op-1' },
    }
    mockAccount.status = 'ready'
    mockAccount.revision = 1
    mockAccount.pending = null
  })
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('Onboard.vue & /onboard route', () => {
  test('registers /onboard in routes and allows unauthenticated access in router guard without redirecting to /setup', async () => {
    const routes = createRoutes()
    const rootChildren = routes[0]?.children ?? []
    expect(rootChildren.some(r => r.path === 'onboard')).toBe(true)

    setStartupRestoration({ phase: 'restored' })
    createAppRouter()
    const redirectIfNoProfile =
      capturedBeforeEachGuards[capturedBeforeEachGuards.length - 1]
    expect(redirectIfNoProfile).toBeDefined()

    mockAccount.status = 'fresh'
    await expect(
      redirectIfNoProfile(
        {
          path: '/onboard',
          fullPath: `/onboard?peer=${PEER_ADDRESS}&email=alice%40gmail.com`,
          params: {},
        },
        { path: '/', fullPath: '/', params: {} },
      ),
    ).resolves.toBeUndefined()

    await expect(
      redirectIfNoProfile(
        {
          path: '/wallet',
          fullPath: '/wallet',
          params: {},
        },
        { path: '/', fullPath: '/', params: {} },
      ),
    ).resolves.toBe('/setup')
  })

  test('pre-fills displayName from query.name or local-part of query.email', () => {
    mockRoute.query = {
      peer: PEER_ADDRESS,
      email: 'alice.smith@gmail.com',
    }
    const wrapperFromEmail = renderOnboard()
    try {
      const input = wrapperFromEmail.get('[data-test="onboard-display-name"]')
      expect((input.element as HTMLInputElement).value).toBe('alice.smith')
    } finally {
      wrapperFromEmail.unmount()
    }

    mockRoute.query = {
      peer: PEER_ADDRESS,
      email: 'alice.smith@gmail.com',
      name: 'Alice Wonderland',
    }
    const wrapperFromName = renderOnboard()
    try {
      const input = wrapperFromName.get('[data-test="onboard-display-name"]')
      expect((input.element as HTMLInputElement).value).toBe('Alice Wonderland')
    } finally {
      wrapperFromName.unmount()
    }
  })

  test('clicking Create Self-Custodial Account & Open Chat creates and activates account, redeems claim token, imports message, and navigates to /chat/<peer>', async () => {
    const fetchSpy = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        peer: PEER_ADDRESS,
        peerName: 'Bob (@bob)',
        conversationId: 'm0123456789abcdef0123456789abcd',
        subject: 'Hello from Frank!',
        textBody: 'Hey Alice, here is our encrypted project update.',
        messageId: 'claim-msg-digest-001',
        timestamp: 1710000000000,
        direction: 'outbound',
      }),
    }))
    ;(globalThis as unknown as { fetch: typeof fetchSpy }).fetch = fetchSpy

    mockCreateDirect.mockImplementation(async (name: string) => {
      mockAccount.pending = {
        status: 'staging',
        account: {
          accountId: 'acc-new',
          displayName: name,
          descriptor: 'DESC-NEW',
          receipt: { operationId: 'attempt-direct-1' },
        },
        expectedActive: { revision: 0, accountId: null },
      } as never
      mockAccount.pendingReady = true
      mockAccount.pendingIdentityAddress =
        '0x9999999999999999999999999999999999999999'
      return { attemptId: 'attempt-direct-1' }
    })

    const contactStore = useContactStore()
    const fetchContactSpy = jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    mockRoute.query = {
      peer: PEER_ADDRESS,
      peerName: 'Bob (@bob)',
      email: 'alice@gmail.com',
      claim: 'signed-claim-token-xyz',
      gateway: 'https://app.rapture.im',
    }

    const view = renderOnboard()
    try {
      await view
        .get('[data-test="onboard-password-input"]')
        .setValue('strong-test-password-1234')
      await view
        .get('[data-test="onboard-password-confirm-input"]')
        .setValue('strong-test-password-1234')
      await flushPromises()
      await view.get('[data-test="onboard-create-direct"]').trigger('click')
      await flushPromises()

      expect(mockCreateDirect).toHaveBeenCalledWith('alice')
      expect(mockSession.activatePending).toHaveBeenCalledWith(
        'attempt-direct-1',
        { revision: 0, accountId: null },
      )
      expect(mockNameOwnProfile).toHaveBeenCalledWith(
        'alice',
        '0x9999999999999999999999999999999999999999',
      )
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://app.rapture.im/onboard/claim/signed-claim-token-xyz',
        expect.objectContaining({ method: 'GET' }),
      )
      expect(fetchContactSpy).toHaveBeenCalledWith({
        address: PEER_ADDRESS,
        contact: pendingContactNamed('Bob (@bob)'),
      })

      const chatStore = useChatStore()
      const conv = chatStore.chats[PEER_ADDRESS] ?? chatStore.activeConversation
      expect(conv).toBeTruthy()
      expect(conv?.name).toBe('Hello from Frank!')
      expect(conv?.messages).toHaveLength(1)
      expect(conv?.messages[0]?.payloadDigest).toBe('claim-msg-digest-001')
      expect(conv?.messages[0]?.items).toEqual([
        {
          type: 'text',
          text: 'Hey Alice, here is our encrypted project update.',
        },
      ])

      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('activation uses the vault account id when the staged attempt names none', async () => {
    mockAccount.account = {
      displayName: 'Alice',
      descriptor: 'DESC-1',
      fingerprint: 'fp',
      receipt: {
        operationId: 'op-1',
        context: { accountId: 'vault-account' },
      },
    }
    mockCreateDirect.mockImplementation(async () => {
      mockAccount.pendingIdentityAddress =
        '0x9999999999999999999999999999999999999999'
      return { attemptId: 'attempt-vault' }
    })
    mockRoute.query = {
      peer: PEER_ADDRESS,
      email: 'alice@gmail.com',
    }

    const view = renderOnboard()
    try {
      await view
        .get('[data-test="onboard-password-input"]')
        .setValue('strong-test-password-1234')
      await view
        .get('[data-test="onboard-password-confirm-input"]')
        .setValue('strong-test-password-1234')
      await flushPromises()
      await view.get('[data-test="onboard-create-direct"]').trigger('click')
      await flushPromises()
      expect(mockSession.activatePending).toHaveBeenCalledWith(
        'attempt-vault',
        { revision: 0, accountId: 'vault-account' },
      )
    } finally {
      view.unmount()
    }
  })

  test('when an account is already active and the link carries no thread, offers nothing to import', async () => {
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: { accountId: 'existing-acc', displayName: 'Existing Alice' },
    })
    mockRoute.query = {}
    const view = renderOnboard()
    try {
      expect(view.find('[data-test="onboard-import-existing"]').exists()).toBe(
        false,
      )
      expect(view.get('[data-test="onboard-nothing-to-import"]').text()).toBe(
        'onboard.nothingToImport',
      )
    } finally {
      view.unmount()
    }
  })

  test('when an account is already active (status === ready), clicking Import Thread & Open Chat with Peer imports message and navigates to /chat/<peer>', async () => {
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'existing-acc',
        displayName: 'Existing Alice',
        descriptor: 'DESC-EXISTING',
        receipt: { operationId: 'op-existing' },
      },
    })

    const fetchSpy = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        peer: PEER_ADDRESS,
        peerName: 'Charlie',
        subject: 'Invoice #42',
        textBody: 'Attached is Invoice #42.',
        payloadDigest: 'claim-msg-digest-002',
      }),
    }))
    ;(globalThis as unknown as { fetch: typeof fetchSpy }).fetch = fetchSpy

    const contactStore = useContactStore()
    const fetchContactSpy = jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    mockRoute.query = {
      peer: PEER_ADDRESS,
      claim: 'token-ready-user',
      gateway: 'https://app.rapture.im',
    }

    const view = renderOnboard()
    try {
      expect(view.find('[data-test="onboard-import-existing"]').exists()).toBe(
        true,
      )
      expect(view.find('[data-test="onboard-create-direct"]').exists()).toBe(
        false,
      )

      await view.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()

      expect(mockCreateDirect).not.toHaveBeenCalled()
      expect(fetchContactSpy).toHaveBeenCalledWith({
        address: PEER_ADDRESS,
        contact: pendingContactNamed('Charlie'),
      })

      const chatStore = useChatStore()
      const conv = chatStore.chats[PEER_ADDRESS] ?? chatStore.activeConversation
      expect(conv).toBeTruthy()
      expect(conv?.name).toBe('Invoice #42')
      expect(conv?.messages).toHaveLength(1)
      expect(conv?.messages[0]?.payloadDigest).toBe('claim-msg-digest-002')
      expect(conv?.messages[0]?.items).toEqual([
        {
          type: 'text',
          text: 'Attached is Invoice #42.',
        },
      ])

      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('when a valid #claim=<token> hash fragment is present and user is already logged in (status === ready), sweeps claim on-chain without overwriting account or fabricating a fake local chat bubble', async () => {
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'existing-acc-bearer',
        displayName: 'Existing Alice',
        descriptor: 'DESC-EXISTING-BEARER',
        receipt: { operationId: 'op-existing-bearer' },
      },
    })

    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'monad-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Vitalik (@vitalik)',
      amountAtomic: 50_000_000_000_000_000n,
      note: 'Welcome to Rapture! Here is 0.05 MONT to reply.',
      createdAtMs: 1720000000000,
    })

    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`

    const contactStore = useContactStore()
    const fetchContactSpy = jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    const sweepRunner = jest.fn(async () => ({
      status: 'swept' as const,
      family: 'evm' as const,
      chainIdentifier: 'monad-testnet',
      txid: '0x' + 'aa'.repeat(32),
      rawTxHex: '0x02',
      fromAddress: created.bearerDestination.address,
      toAddress: '0x9999999999999999999999999999999999999999',
      observedBalanceAtomic: 52_100_000_000_000_000n,
      feeAtomic: 2_100_000_000_000_000n,
      sweptAmountAtomic: 50_000_000_000_000_000n,
      nonce: 0,
    }))

    setIdentityNetworkMode('slot-0', 'testnet')
    identityHotswap.bumpIdentityProfilesVersion()

    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      const banner = view.get('[data-test="onboard-bearer-claim-banner"]')
      expect(banner.text()).toContain('Vitalik (@vitalik)')
      expect(banner.text()).toContain('0.05 MONT')
      expect(banner.text()).toContain(created.bearerAccount.evmAddress)
      expect(banner.text()).toContain(
        'Welcome to Rapture! Here is 0.05 MONT to reply.',
      )
      expect(
        view.get('[data-test="onboard-import-existing"]').text(),
      ).toContain('onboard.bearerClaim.claimGiftAndConnect')

      await view.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()

      expect(mockCreateDirect).not.toHaveBeenCalled()
      expect(mockSession.activatePending).not.toHaveBeenCalled()
      expect(mockAccount.account?.accountId).toBe('existing-acc-bearer')
      expect(sweepRunner).toHaveBeenCalledTimes(1)

      const sweepStatus = view.get('[data-test="onboard-claim-sweep-status"]')
      expect(sweepStatus.attributes('data-phase')).toBe('confirmed')

      expect(fetchContactSpy).toHaveBeenCalledWith({
        address: PEER_ADDRESS,
        contact: pendingContactNamed('Vitalik (@vitalik)'),
      })

      const chatStore = useChatStore()
      const conv = chatStore.chats[PEER_ADDRESS] ?? chatStore.activeConversation
      expect(conv).toBeTruthy()
      // No fake local chat bubble is fabricated from bearerClaim.note
      expect(conv?.messages).toHaveLength(0)

      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('defers real Lotus #claim=<token> on-chain sweep strictly until after accountSession.activatePending, showing pending then confirmed state without faking a local chat bubble', async () => {
    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Satoshi (@satoshi)',
      amountAtomic: 5_000_000n,
      note: 'Lotus bearer claim onboarding note!',
      createdAtMs: 1720000100000,
    })

    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`

    const callOrder: string[] = []
    mockCreateDirect.mockImplementation(async (name: string) => {
      callOrder.push('createDirect')
      mockAccount.pending = {
        status: 'staging',
        account: {
          accountId: 'acc-bearer-new',
          displayName: name,
          descriptor: 'DESC-BEARER-NEW',
          receipt: { operationId: 'attempt-bearer-direct-1' },
        },
        expectedActive: { revision: 0, accountId: null },
      } as never
      mockAccount.pendingReady = true
      mockAccount.pendingIdentityAddress =
        '0x9999999999999999999999999999999999999999'
      return { attemptId: 'attempt-bearer-direct-1' }
    })

    jest.spyOn(mockSession, 'activatePending').mockImplementation(async () => {
      callOrder.push('activatePending')
      mockAccount.account = mockAccount.pending?.account ?? null
      mockAccount.status = 'ready'
      mockAccount.revision = 1
      mockAccount.pending = null
    })

    let resolveSweep!: (val: unknown) => void
    const sweepRunner = jest.fn(
      () =>
        new Promise(resolve => {
          // Must only be invoked once wallet status is 'ready'
          expect(mockAccount.status).toBe('ready')
          callOrder.push('sweepClaimBearer')
          resolveSweep = resolve
        }),
    )

    const contactStore = useContactStore()
    const fetchContactSpy = jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      const banner = view.get('[data-test="onboard-bearer-claim-banner"]')
      expect(banner.text()).toContain('Satoshi (@satoshi)')
      expect(banner.text()).toContain('5 tXPI')
      expect(banner.text()).toContain(created.bearerDestination.address)
      expect(created.bearerDestination.address).toMatch(/^txpi1/)

      await view
        .get('[data-test="onboard-password-input"]')
        .setValue('strong-test-password-1234')
      await view
        .get('[data-test="onboard-password-confirm-input"]')
        .setValue('strong-test-password-1234')
      await flushPromises()
      await view.get('[data-test="onboard-create-direct"]').trigger('click')
      await flushPromises()

      expect(callOrder).toEqual([
        'createDirect',
        'activatePending',
        'sweepClaimBearer',
      ])
      // Pending sweep state is shown while the on-chain sweep is in flight, before navigation
      expect(
        view
          .get('[data-test="onboard-claim-sweep-status"]')
          .attributes('data-phase'),
      ).toBe('pending')
      expect(mockReplace).not.toHaveBeenCalled()

      resolveSweep({
        status: 'swept',
        family: 'bitcoin',
        kind: 'lotus',
        chainIdentifier: 'lotus-testnet',
        txid: 'bb'.repeat(32),
        rawTxHex: '07',
        fromAddress: created.bearerDestination.address,
        toAddress: 'txpi1recipient',
        observedBalanceAtomic: 6_000_200n,
        feeAtomic: 200n,
        sweptAmountAtomic: 6_000_000n,
        inputCount: 1,
      })
      await flushPromises()

      expect(
        view
          .get('[data-test="onboard-claim-sweep-status"]')
          .attributes('data-phase'),
      ).toBe('confirmed')
      expect(fetchContactSpy).toHaveBeenCalledWith({
        address: PEER_ADDRESS,
        contact: pendingContactNamed('Satoshi (@satoshi)'),
      })

      const chatStore = useChatStore()
      const conv = chatStore.chats[PEER_ADDRESS] ?? chatStore.activeConversation
      expect(conv).toBeTruthy()
      expect(conv?.messages).toHaveLength(0)

      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('preserves #claim= on sweep error with Retry and uses active brand accountSyncOrigin without accepting wakeup tokens from URL', async () => {
    process.env.APP_BRAND = 'rapture'
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'acc-retry',
        displayName: 'Alice',
        descriptor: 'DESC-RETRY',
        receipt: { operationId: 'op-retry' },
      },
    })

    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Inviter',
      amountAtomic: 2_000_000n,
      createdAtMs: 1720000200000,
    })
    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`
    mockRoute.query = {
      wakeupToken: 'deadbeef'.repeat(8),
      outboundWakeupToken: 'cafebabe'.repeat(8),
    }

    const contactStore = useContactStore()
    const fetchContactSpy = jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    let attempts = 0
    const sweepRunner = jest.fn(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('Chronik timeout')
      }
      return {
        status: 'swept' as const,
        family: 'bitcoin' as const,
        kind: 'lotus' as const,
        chainIdentifier: 'lotus-testnet',
        txid: 'cc'.repeat(32),
        rawTxHex: '07',
        fromAddress: created.bearerDestination.address,
        toAddress: 'txpi1dest',
        observedBalanceAtomic: 2_000_200n,
        feeAtomic: 200n,
        sweptAmountAtomic: 2_000_000n,
        inputCount: 1,
      }
    })

    setIdentityNetworkMode('slot-0', 'testnet')
    identityHotswap.bumpIdentityProfilesVersion()

    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      await view.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()

      // Stays on Onboard on failure so #claim= is not lost, showing error + retry
      expect(mockReplace).not.toHaveBeenCalled()
      expect(
        view
          .get('[data-test="onboard-claim-sweep-status"]')
          .attributes('data-phase'),
      ).toBe('error')
      // Untrusted wakeup tokens in URL query are never passed into contactStore
      const addedContactArg = fetchContactSpy.mock.calls[0]?.[0] as
        { contact?: Record<string, unknown> } | undefined
      expect(addedContactArg?.contact?.inboundWakeupToken).toBeUndefined()
      expect(addedContactArg?.contact?.outboundWakeupToken).toBeUndefined()

      await view.get('[data-test="onboard-retry-claim-sweep"]').trigger('click')
      await flushPromises()

      expect(sweepRunner).toHaveBeenCalledTimes(2)
      expect(
        view
          .get('[data-test="onboard-claim-sweep-status"]')
          .attributes('data-phase'),
      ).toBe('confirmed')
      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('InvitesPage creates a funded invite with gift amount and welcome note that parses back cleanly', async () => {
    process.env.APP_BRAND = 'rapture'
    const page = mount(InvitesPage, {
      props: {
        address: PEER_ADDRESS,
        name: 'Alice Sender',
        chainIdentifier: 'monad-testnet',
        claimFundingExecutor: {
          getBalance: async () => 10n ** 18n,
          fundBearer: async () => ({ txHash: '0x' + '11'.repeat(32) }),
        },
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: {
          QrcodeVue: { template: '<div />' },
          ExtensionPopoutBtn: { template: '<div />' },
        },
      },
    })

    try {
      await flushPromises()
      expect(page.find('[data-test="claim-link-creator-panel"]').exists()).toBe(
        true,
      )

      const noteInput = page.get('[data-test="claim-link-note-input"] input')
      await noteInput.setValue('Funded invite from InvitesPage')

      await page.get('[data-test="generate-claim-link-btn"]').trigger('click')
      await flushPromises()

      const output = page.get('[data-test="generated-claim-link-output"]')
      const generatedUrl = output.text().trim()
      expect(generatedUrl).toMatch(/^https:\/\/app\.rapture\.im\/#claim=/)
      expect(page.find('[data-test="copy-claim-link-btn"]').exists()).toBe(true)

      const parsed = parseClaimLink(generatedUrl)
      expect(parsed).not.toBeNull()
      expect(parsed?.senderAddress).toBe(PEER_ADDRESS)
      expect(parsed?.senderName).toBe('Alice Sender')
      expect(parsed?.amountAtomic).toBe(50_000_000_000_000_000n)
      expect(parsed?.note).toBe('Funded invite from InvitesPage')
    } finally {
      page.unmount()
    }
  })

  test('routes pairing through the receiver and preserves thread invitation facts for the existing import flow', async () => {
    const syncBundle = {
      displayName: 'Ann',
      backupShares: ['ms12frankshareone', 'ms12franksharetwo'],
    }
    const invitation = {
      peer: PEER_ADDRESS,
      conversationId: 'thread-2',
      subject: 'Invoice #42',
      textBody: 'Invoice body',
      gateway: 'https://app.rapture.im',
    }
    mockRoute.query = invitation
    mockRoute.fullPath =
      '/onboard?' + new URLSearchParams(invitation).toString()
    const sourcePath = mockRoute.fullPath
    const onboard = renderOnboard()
    expect(
      onboard.findComponent('[data-test="onboard-restore-backup"]').vm.$attrs
        .to,
    ).toEqual({
      path: '/setup',
      query: { mode: 'restore', returnTo: sourcePath },
    })
    await onboard
      .get('[data-test="onboard-display-name"]')
      .setValue('Chosen name')
    // Route props preserve the complete invitation URL, rather than rebuilding only its peer.
    const action = onboard.findComponent(
      '[data-test="onboard-connect-extension"]',
    )
    const receiverRoute = action.vm.$attrs.to as {
      path: string
      query: Record<string, string>
    }
    expect(receiverRoute.path).toBe('/account-sync/receive')
    expect(receiverRoute.query.returnTo).toBe(sourcePath)
    expect(receiverRoute.query.displayName).toBe('Chosen name')
    expect(onboard.find('[data-test="sync-pin-entry"]').exists()).toBe(false)
    onboard.unmount()
    mockRoute.path = '/account-sync/receive'
    mockRoute.query = receiverRoute.query
    const receiver = mount(AccountSyncReceive, {
      global: {
        mocks: { $t: (key: string) => key },
        stubs: {
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<section><slot /></section>' },
          UiIcon: true,
          UiButton: {
            props: ['label'],
            template: '<button>{{ label }}<slot /></button>',
          },
          UiInput: {
            props: ['modelValue'],
            template:
              '<div :data-test="$attrs[\'data-test\']"><input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" /></div>',
          },
        },
      },
    })
    mockReceiveAccount.mockResolvedValueOnce({
      ok: false,
      reason: 'pin-mismatch',
    })
    await receiver.get('[data-test="sync-pin-input"] input').setValue('111111')
    await receiver.get('form').trigger('submit')
    await flushPromises()
    expect(receiver.get('[data-test="sync-pin-error"]').text()).toBe(
      'accountSync.pinMismatch',
    )
    expect(mockBeginRestore).not.toHaveBeenCalled()
    mockReceiveAccount.mockResolvedValueOnce({ ok: true, bundle: syncBundle })
    await receiver.get('[data-test="sync-pin-input"] input').setValue('222222')
    await receiver.get('form').trigger('submit')
    await flushPromises()
    expect(mockBeginRestore).toHaveBeenCalledWith(undefined, {
      keepPending: true,
    })
    expect(mockConfirmRestore).toHaveBeenCalledWith(
      syncBundle.backupShares,
      'Chosen name',
    )
    expect(mockSession.activatePending).toHaveBeenCalledTimes(1)
    expect(receiver.get('[data-test="sync-done"]').attributes('to')).toBe(
      sourcePath,
    )
    expect(mockPush).not.toHaveBeenCalled()
    expect(mockReplace).not.toHaveBeenCalled()
    receiver.unmount()
    mockRoute.path = '/onboard'
    mockRoute.fullPath = sourcePath
    mockRoute.query = invitation
    const continued = renderOnboard()
    const contacts = useContactStore()
    jest
      .spyOn(contacts, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)
    await continued
      .get('[data-test="onboard-import-existing"]')
      .trigger('click')
    await flushPromises()
    expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    expect(mockCreateDirect).not.toHaveBeenCalled()
    continued.unmount()
  })

  it('uses unified navigation menu aria-label and aria-expanded on the hamburger button', () => {
    const closed = mount(Onboard, {
      props: { myDrawerOpen: false },
      global: {
        mocks: { $t: (key: string) => key },
        stubs: {
          QHeader: { template: '<header><slot /></header>' },
          QToolbar: { template: '<div><slot /></div>' },
          QToolbarTitle: { template: '<div><slot /></div>' },
          QPageContainer: { template: '<div><slot /></div>' },
          QPage: { template: '<div><slot /></div>' },
          QCard: { template: '<div><slot /></div>' },
          QCardSection: { template: '<div><slot /></div>' },
          QCardActions: { template: '<div><slot /></div>' },
          QBadge: true,
          QBanner: true,
          QInput: true,
          QBtn: {
            props: ['label'],
            template: '<button v-bind="$attrs">{{ label }}</button>',
          },
        },
      },
    })
    const btnClosed = closed.get('[data-test="onboard-menu"]')
    expect(btnClosed.attributes('aria-label')).toBe('a11y.openNavigation')
    expect(btnClosed.attributes('aria-expanded')).toBe('false')
    closed.unmount()

    const open = mount(Onboard, {
      props: { myDrawerOpen: true },
      global: {
        mocks: { $t: (key: string) => key },
        stubs: {
          QHeader: { template: '<header><slot /></header>' },
          QToolbar: { template: '<div><slot /></div>' },
          QToolbarTitle: { template: '<div><slot /></div>' },
          QPageContainer: { template: '<div><slot /></div>' },
          QPage: { template: '<div><slot /></div>' },
          QCard: { template: '<div><slot /></div>' },
          QCardSection: { template: '<div><slot /></div>' },
          QCardActions: { template: '<div><slot /></div>' },
          QBadge: true,
          QBanner: true,
          QInput: true,
          QBtn: {
            props: ['label'],
            template: '<button v-bind="$attrs">{{ label }}</button>',
          },
        },
      },
    })
    const btnOpen = open.get('[data-test="onboard-menu"]')
    expect(btnOpen.attributes('aria-label')).toBe('a11y.openNavigation')
    expect(btnOpen.attributes('aria-expanded')).toBe('true')
    open.unmount()
  })

  test('switches a new user on Mainnet to Testnet + testnet relay before activatePending when opening a Testnet #claim= link', async () => {
    process.env.APP_BRAND = 'rapture'
    expect(getActiveIdentityProfile().networkMode).toBe('mainnet')

    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Alice Testnet',
      amountAtomic: 5_000_000n,
      createdAtMs: 1720000300000,
    })
    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`

    mockCreateDirect.mockImplementation(async (name: string) => {
      mockAccount.pending = {
        status: 'staging',
        account: {
          accountId: 'acc-testnet-auto',
          displayName: name,
          descriptor: 'DESC-TESTNET-AUTO',
          receipt: { operationId: 'op-testnet-auto' },
        },
        expectedActive: { revision: 0, accountId: null },
      } as never
      mockAccount.pendingReady = true
      return { attemptId: 'op-testnet-auto' }
    })

    let networkModeAtActivate = ''
    let relayAtActivate = ''
    jest.spyOn(mockSession, 'activatePending').mockImplementation(async () => {
      networkModeAtActivate = getActiveIdentityProfile().networkMode
      relayAtActivate = loadMonadChainConfigFromEnv().relayBaseUrl
      mockAccount.account = mockAccount.pending?.account ?? null
      mockAccount.status = 'ready'
      mockAccount.revision = 1
      mockAccount.pending = null
    })

    const contactStore = useContactStore()
    jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    const sweepRunner = jest.fn(async () => ({
      status: 'swept' as const,
      family: 'bitcoin' as const,
      kind: 'lotus' as const,
      chainIdentifier: 'lotus-testnet',
      txid: 'dd'.repeat(32),
      rawTxHex: '07',
      fromAddress: created.bearerDestination.address,
      toAddress: 'txpi1bob',
      observedBalanceAtomic: 5_000_200n,
      feeAtomic: 200n,
      sweptAmountAtomic: 5_000_000n,
      inputCount: 1,
    }))

    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      await view
        .get('[data-test="onboard-password-input"]')
        .setValue('strong-test-password-1234')
      await view
        .get('[data-test="onboard-password-confirm-input"]')
        .setValue('strong-test-password-1234')
      await flushPromises()
      await view.get('[data-test="onboard-create-direct"]').trigger('click')
      await flushPromises()

      expect(networkModeAtActivate).toBe('testnet')
      expect(relayAtActivate).toBe(
        defaultRelayUrlForNetwork('testnet', 'rapture'),
      )
      expect(useSettingsStore().networkMode).toBe('testnet')
      expect(sweepRunner).toHaveBeenCalledTimes(1)
      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('shows network mismatch banner for an existing Mainnet user opening a Testnet #claim= link and switches via hotSwapIdentity or switchIdentityNetworkMode', async () => {
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'acc-mainnet-ready',
        displayName: 'Bob',
        descriptor: 'DESC-MAINNET',
        receipt: { operationId: 'op-mainnet' },
      },
    })
    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Alice',
      amountAtomic: 2_000_000n,
      createdAtMs: 1720000400000,
    })
    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`

    const switchModeSpy = jest
      .spyOn(identityHotswap, 'switchIdentityNetworkMode')
      .mockImplementation(async (profileId, mode) => {
        const updated = setIdentityNetworkMode(profileId, mode)
        identityHotswap.bumpIdentityProfilesVersion()
        return updated
      })

    const sweepRunner = jest.fn()
    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      expect(
        view.find('[data-test="onboard-network-mismatch-banner"]').exists(),
      ).toBe(true)
      expect(
        view
          .get('[data-test="onboard-import-existing"]')
          .attributes('disabled'),
      ).toBeDefined()

      await view
        .get('[data-test="onboard-switch-network-btn"]')
        .trigger('click')
      await flushPromises()

      expect(switchModeSpy).toHaveBeenCalledWith('slot-0', 'testnet')
      expect(
        view.find('[data-test="onboard-network-mismatch-banner"]').exists(),
      ).toBe(false)
      expect(
        view
          .get('[data-test="onboard-import-existing"]')
          .attributes('disabled'),
      ).toBeUndefined()
    } finally {
      view.unmount()
    }

    // When an existing Testnet identity profile already exists, offers hotSwapIdentity to it.
    setIdentityNetworkMode('slot-0', 'mainnet')
    const testnetSlot = createIdentityProfile({
      label: 'Testnet Identity',
      networkMode: 'testnet',
    })
    identityHotswap.bumpIdentityProfilesVersion()
    const hotSwapSpy = jest
      .spyOn(identityHotswap, 'hotSwapIdentity')
      .mockResolvedValue(testnetSlot)

    const view2 = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      await view2
        .get('[data-test="onboard-switch-network-btn"]')
        .trigger('click')
      await flushPromises()
      expect(hotSwapSpy).toHaveBeenCalledWith(testnetSlot.id)
    } finally {
      view2.unmount()
    }
  })

  test('sends a best-effort mutual contact handshake DM once per claimId without blocking chat navigation', async () => {
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'acc-handshake',
        displayName: 'Bob',
        descriptor: 'DESC-HANDSHAKE',
        receipt: { operationId: 'op-handshake' },
      },
    })
    setIdentityNetworkMode('slot-0', 'testnet')
    identityHotswap.bumpIdentityProfilesVersion()

    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Alice',
      amountAtomic: 2_000_000n,
      createdAtMs: 1720000500000,
    })
    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`

    const fakeWallet = {
      identity: {
        address: activeChain.parseAddress(
          '0x9999999999999999999999999999999999999999',
        ),
        displayAddress: '0x9999999999999999999999999999999999999999',
      },
    }
    mockMessagingWallet.mockReturnValue(fakeWallet)

    const contactStore = useContactStore()
    jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)
    const chatStore = useChatStore()
    const sendSpy = jest
      .spyOn(chatStore, 'sendMessage')
      .mockResolvedValue({ state: 'sent', payloadDigest: 'digest-1' } as never)

    const sweepRunner = jest.fn(async () => ({
      status: 'swept' as const,
      family: 'bitcoin' as const,
      kind: 'lotus' as const,
      chainIdentifier: 'lotus-testnet',
      txid: 'ee'.repeat(32),
      rawTxHex: '07',
      fromAddress: created.bearerDestination.address,
      toAddress: 'txpi1bob',
      observedBalanceAtomic: 2_000_200n,
      feeAtomic: 200n,
      sweptAmountAtomic: 2_000_000n,
      inputCount: 1,
    }))

    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      await view.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()

      expect(sweepRunner).toHaveBeenCalledTimes(1)
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          wallet: fakeWallet,
          address: PEER_ADDRESS,
          operationId: `claim-handshake:${created.bearerAccount.claimIdHex}`,
          items: [
            { type: 'text', text: 'onboard.bearerClaim.handshakeMessage' },
          ],
          discardOnPreflightInsufficientFunds: true,
        }),
      )
      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)

      // Re-triggering the same claim does not double-send the handshake DM.
      await view.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()
      expect(sendSpy).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  test('does not record claimId as already_claimed on empty_or_swept so Retry actually re-checks on-chain', async () => {
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'acc-empty-retry',
        displayName: 'Bob',
        descriptor: 'DESC-EMPTY-RETRY',
        receipt: { operationId: 'op-empty-retry' },
      },
    })
    setIdentityNetworkMode('slot-0', 'testnet')
    identityHotswap.bumpIdentityProfilesVersion()

    const created = createClaimLink({
      baseUrl: 'https://app.rapture.im/#/onboard',
      chainIdentifier: 'lotus-testnet',
      senderAddress: PEER_ADDRESS,
      senderName: 'Alice',
      amountAtomic: 2_000_000n,
      createdAtMs: 1720000600000,
    })
    window.location.hash = `#claim=${created.fragmentToken}`
    mockRoute.hash = `#claim=${created.fragmentToken}`

    const contactStore = useContactStore()
    jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)

    let attempt = 0
    const sweepRunner = jest.fn(async () => {
      attempt += 1
      if (attempt === 1) {
        return {
          status: 'empty_or_swept' as const,
          family: 'bitcoin' as const,
          kind: 'lotus' as const,
          chainIdentifier: 'lotus-testnet',
          fromAddress: created.bearerDestination.address,
          toAddress: 'txpi1bob',
          observedBalanceAtomic: 0n,
        }
      }
      return {
        status: 'swept' as const,
        family: 'bitcoin' as const,
        kind: 'lotus' as const,
        chainIdentifier: 'lotus-testnet',
        txid: 'ff'.repeat(32),
        rawTxHex: '07',
        fromAddress: created.bearerDestination.address,
        toAddress: 'txpi1bob',
        observedBalanceAtomic: 2_000_200n,
        feeAtomic: 200n,
        sweptAmountAtomic: 2_000_000n,
        inputCount: 1,
      }
    })

    const view = renderOnboard({ claimSweepRunner: sweepRunner })
    try {
      await view.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()

      expect(sweepRunner).toHaveBeenCalledTimes(1)
      expect(
        view
          .get('[data-test="onboard-claim-sweep-status"]')
          .attributes('data-phase'),
      ).toBe('empty')
      expect(mockReplace).not.toHaveBeenCalled()
      expect(window.localStorage.getItem('frank:redeemed-claim-ids')).toBeNull()

      // Tapping Retry must re-check on-chain instead of locking out with already_claimed.
      await view.get('[data-test="onboard-retry-claim-sweep"]').trigger('click')
      await flushPromises()

      expect(sweepRunner).toHaveBeenCalledTimes(2)
      expect(
        view
          .get('[data-test="onboard-claim-sweep-status"]')
          .attributes('data-phase'),
      ).toBe('confirmed')
      expect(window.localStorage.getItem('frank:redeemed-claim-ids')).toContain(
        created.bearerAccount.claimIdHex,
      )
      expect(mockReplace).toHaveBeenCalledWith(`/chat/${PEER_ADDRESS}`)
    } finally {
      view.unmount()
    }
  })

  test('fails closed on unresolved or self-targeted Lotus ?peer= links without creating a Lotus-keyed contact or chat', async () => {
    const { identityLotusAddress } = await import('@frank/wallet/lotus/network')
    const { START_TAB } = await import('../utils/navigation')
    const directoryPeer = await import('../utils/directory-peer')
    const samplePubKey = new Uint8Array([
      0x02, 0x79, 0xbe, 0x66, 0x7e, 0xf9, 0xdc, 0xbb, 0xac, 0x55, 0xa0, 0x62,
      0x95, 0xce, 0x87, 0x0b, 0x07, 0x02, 0x9b, 0xfc, 0xdb, 0x2d, 0xce, 0x28,
      0xd9, 0x59, 0xf2, 0x81, 0x5b, 0x16, 0xf8, 0x17, 0x98,
    ])
    const lotusPeer = identityLotusAddress(samplePubKey, 'lotus-testnet')

    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'acc-lotus-guard',
        displayName: 'Bob',
        descriptor: 'DESC-LOTUS-GUARD',
        receipt: { operationId: 'op-lotus-guard' },
      },
    })
    mockRoute.query = { peer: lotusPeer, peerName: 'Alice' }

    const contactStore = useContactStore()
    const chatStore = useChatStore()
    const addContactSpy = jest
      .spyOn(contactStore, 'fetchAndAddContact')
      .mockResolvedValue(undefined as never)
    const setActiveChatSpy = jest.spyOn(chatStore, 'setActiveChat')
    const fetchProfileSpy = jest
      .spyOn(directoryPeer, 'fetchContactProfile')
      .mockResolvedValue(undefined)

    // Case 1: relay profile lookup fails / returns undefined -> no Lotus-keyed contact/chat
    mockIsOwnAddress.mockResolvedValue(false)
    const view1 = renderOnboard()
    try {
      await view1.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()
      expect(addContactSpy).not.toHaveBeenCalled()
      expect(setActiveChatSpy).not.toHaveBeenCalled()
      expect(mockReplace).toHaveBeenCalledWith(START_TAB)
    } finally {
      view1.unmount()
    }

    // Case 2: Lotus peer resolves to user's own address -> skipped, no contact/chat
    mockReplace.mockClear()
    fetchProfileSpy.mockResolvedValue({
      address: { raw: PEER_ADDRESS },
      pubKey: samplePubKey,
    })
    mockIsOwnAddress.mockResolvedValue(true)
    const view2 = renderOnboard()
    try {
      await view2.get('[data-test="onboard-import-existing"]').trigger('click')
      await flushPromises()
      expect(addContactSpy).not.toHaveBeenCalled()
      expect(setActiveChatSpy).not.toHaveBeenCalled()
      expect(mockReplace).toHaveBeenCalledWith(START_TAB)
    } finally {
      view2.unmount()
      fetchProfileSpy.mockRestore()
      mockIsOwnAddress.mockResolvedValue(false)
    }
  })

  test('P1-3: malformed or empty #claim= fragment shows friendly error card with Setup/Restore links instead of email-gateway onboarding', async () => {
    window.location.hash = '#claim=not-a-valid-token'
    mockRoute.hash = '#claim=not-a-valid-token'
    mockRoute.fullPath = '/onboard#claim=not-a-valid-token'

    const view = renderOnboard()
    try {
      expect(
        view.find('[data-test="onboard-invalid-claim-card"]').exists(),
      ).toBe(true)
      expect(view.find('[data-test="onboard-card"]').exists()).toBe(false)
      expect(view.get('[data-test="onboard-invalid-claim-title"]').text()).toBe(
        'onboard.bearerClaim.invalidLinkTitle',
      )
      expect(
        view.find('[data-test="onboard-invalid-claim-setup"]').exists(),
      ).toBe(true)
      expect(
        view.find('[data-test="onboard-invalid-claim-restore"]').exists(),
      ).toBe(true)
    } finally {
      view.unmount()
    }

    // Also verify signed-in users see a Return to Wallet CTA instead of onboarding
    Object.assign(mockAccount, {
      status: 'ready',
      revision: 1,
      account: {
        accountId: 'acc-invalid-claim',
        displayName: 'Alice',
        descriptor: 'DESC-INVALID',
        receipt: { operationId: 'op-invalid' },
      },
    })
    window.location.hash = '#claim='
    mockRoute.hash = '#claim='
    mockRoute.fullPath = '/onboard#claim='

    const viewReady = renderOnboard()
    try {
      expect(
        viewReady.find('[data-test="onboard-invalid-claim-card"]').exists(),
      ).toBe(true)
      expect(viewReady.find('[data-test="onboard-card"]').exists()).toBe(false)
      expect(
        viewReady.find('[data-test="onboard-invalid-claim-wallet"]').exists(),
      ).toBe(true)
    } finally {
      viewReady.unmount()
    }
  })

  test('P2-1: onboard i18n copy avoids banned Self-Custodial jargon', async () => {
    const enUS = (await import('../i18n/en-us')).default as {
      onboard: {
        headerBadge: string
        createAccountAndOpenChat: string
      }
    }
    expect(enUS.onboard.headerBadge).not.toMatch(/self-custod/i)
    expect(enUS.onboard.createAccountAndOpenChat).not.toMatch(/self-custod/i)
  })

  test('honors a safe internal ?redirect= after account creation and preserves it on the restore link', async () => {
    mockRoute.query = { redirect: '/join-group?p=invite-token-123' }
    mockRoute.fullPath =
      '/onboard?redirect=%2Fjoin-group%3Fp%3Dinvite-token-123'

    mockCreateDirect.mockImplementationOnce(async (name: string) => {
      mockAccount.pending = {
        status: 'staging',
        account: {
          displayName: name,
          descriptor: 'DESC-INVITE',
          receipt: { operationId: 'op-invite' },
        },
        expectedActive: { revision: 0, accountId: null },
      }
      return { attemptId: 'op-invite' }
    })

    const view = renderOnboard()
    try {
      expect(
        view.findComponent('[data-test="onboard-restore-backup"]').vm.$attrs.to,
      ).toEqual({
        path: '/setup',
        query: { mode: 'restore', redirect: '/join-group?p=invite-token-123' },
      })

      await view.get('[data-test="onboard-display-name"]').setValue('Invited')
      await view
        .get('[data-test="onboard-password-input"]')
        .setValue('correct horse battery staple')
      await view
        .get('[data-test="onboard-password-confirm-input"]')
        .setValue('correct horse battery staple')
      await view.get('[data-test="onboard-create-direct"]').trigger('click')
      await flushPromises()

      expect(mockReplace).toHaveBeenCalledWith('/join-group?p=invite-token-123')
    } finally {
      view.unmount()
    }
  })

  test.each([
    '//evil.com/phish',
    'https://evil.com/phish',
    'javascript:alert(1)',
  ])(
    'ignores unsafe ?redirect=%s and falls back to /chat after account creation',
    async unsafeRedirect => {
      mockRoute.query = { redirect: unsafeRedirect }
      mockRoute.fullPath = `/onboard?redirect=${encodeURIComponent(unsafeRedirect)}`

      mockCreateDirect.mockImplementationOnce(async (name: string) => {
        mockAccount.pending = {
          status: 'staging',
          account: {
            displayName: name,
            descriptor: 'DESC-UNSAFE',
            receipt: { operationId: 'op-unsafe' },
          },
          expectedActive: { revision: 0, accountId: null },
        }
        return { attemptId: 'op-unsafe' }
      })

      const view = renderOnboard()
      try {
        await view.get('[data-test="onboard-display-name"]').setValue('Invited')
        await view
          .get('[data-test="onboard-password-input"]')
          .setValue('correct horse battery staple')
        await view
          .get('[data-test="onboard-password-confirm-input"]')
          .setValue('correct horse battery staple')
        await view.get('[data-test="onboard-create-direct"]').trigger('click')
        await flushPromises()

        expect(mockReplace).toHaveBeenCalledWith('/chat')
      } finally {
        view.unmount()
      }
    },
  )
})
