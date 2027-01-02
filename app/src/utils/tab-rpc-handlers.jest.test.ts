/** @jest-environment jsdom */
import { deserialize, serialize } from 'v8'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import {
  createTabRpcClient,
  type TabRpcClientHandle,
  type TabRpcMethod,
} from './tab-rpc'
import {
  getFollowerRpcClient,
  registerFollowerRpcClient,
  startLeaderRpcServer,
  stopLeaderRpcServer,
} from './tab-rpc-handlers'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'
import { useChatStore } from '../stores/chats'
import { useContactStore } from '../stores/contacts'
import { useProfileStore } from '../stores/my-profile'
import SessionLockOverlay from '../components/dialogs/SessionLockOverlay.vue'
import en from '../i18n/en-us'
import { PasswordVaultError } from '../accounts/password-vault'

function cloneMessage<T>(data: T): T {
  return deserialize(serialize(data)) as T
}

class StructuredCloneBroadcastChannel {
  static channels = new Map<string, Set<StructuredCloneBroadcastChannel>>()

  readonly name: string
  onmessage: ((event: MessageEvent) => void) | null = null
  private closed = false

  constructor(name: string) {
    this.name = name
    let peers = StructuredCloneBroadcastChannel.channels.get(name)
    if (!peers) {
      peers = new Set()
      StructuredCloneBroadcastChannel.channels.set(name, peers)
    }
    peers.add(this)
  }

  postMessage(data: unknown): void {
    if (this.closed) {
      throw new Error('BroadcastChannel is closed')
    }
    const cloned = cloneMessage(data)
    const peers = StructuredCloneBroadcastChannel.channels.get(this.name)
    if (!peers) return
    for (const peer of Array.from(peers)) {
      if (peer === this || peer.closed) continue
      queueMicrotask(() => {
        if (!peer.closed && peer.onmessage) {
          peer.onmessage({ data: cloneMessage(cloned) } as MessageEvent)
        }
      })
    }
  }

  close(): void {
    this.closed = true
    StructuredCloneBroadcastChannel.channels.get(this.name)?.delete(this)
  }

  static reset(): void {
    for (const peers of StructuredCloneBroadcastChannel.channels.values()) {
      for (const peer of peers) {
        peer.closed = true
      }
    }
    StructuredCloneBroadcastChannel.channels.clear()
  }
}

const mockLeaderWallet = {
  identity: {
    displayAddress: '0x1111111111111111111111111111111111111111',
  },
  signDigest: jest.fn(),
}

jest.mock('./clients', () => ({
  useMonadWallet: jest.fn(() => mockLeaderWallet),
}))

const mockAccountStatus = reactive({
  locked: true,
  status: 'locked',
})

const mockSessionLock = jest.fn(async () => {
  mockAccountStatus.locked = true
  mockAccountStatus.status = 'locked'
})

const mockSessionUnlock = jest.fn(async () => {
  mockAccountStatus.locked = false
  mockAccountStatus.status = 'ready'
})

jest.mock('src/accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
  accountSession: {
    state: { revision: 1, account: null },
    lock: (...args: unknown[]) => mockSessionLock(...args),
    unlock: (...args: unknown[]) => mockSessionUnlock(...args),
    getWallet: jest.fn(async () => mockLeaderWallet),
    peekWallet: jest.fn(() => mockLeaderWallet),
    yieldCustody: jest.fn(async () => undefined),
    retry: jest.fn(async () => undefined),
  },
}))

const mockHasPasswordVault = jest.fn(() => false)
jest.mock('src/accounts/password-vault', () => ({
  ...jest.requireActual('../accounts/password-vault'),
  hasPasswordVault: () => mockHasPasswordVault(),
}))

const mockSupportsPasskeyPrf = jest.fn(() => false)
const mockListPasskeyVaults = jest.fn(() => [] as unknown[])
jest.mock('src/accounts/passkey-prf', () => ({
  ...jest.requireActual('../accounts/passkey-prf'),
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

const originalBroadcastChannel = globalThis.BroadcastChannel

describe('tab-rpc-handlers & follower store proxying', () => {
  beforeEach(() => {
    StructuredCloneBroadcastChannel.reset()
    ;(
      globalThis as unknown as {
        BroadcastChannel: typeof StructuredCloneBroadcastChannel
      }
    ).BroadcastChannel = StructuredCloneBroadcastChannel
    setActivePinia(createPinia())
    registerFollowerRpcClient(null)
    stopLeaderRpcServer()
    jest.clearAllMocks()
    mockAccountStatus.locked = true
    mockAccountStatus.status = 'locked'
    mockHasPasswordVault.mockReturnValue(false)
    mockSupportsPasskeyPrf.mockReturnValue(false)
    mockListPasskeyVaults.mockReturnValue([])
    mockSessionUnlock.mockImplementation(async () => {
      mockAccountStatus.locked = false
      mockAccountStatus.status = 'ready'
    })
  })

  afterEach(() => {
    registerFollowerRpcClient(null)
    stopLeaderRpcServer()
    StructuredCloneBroadcastChannel.reset()
    ;(
      globalThis as unknown as { BroadcastChannel: typeof BroadcastChannel }
    ).BroadcastChannel = originalBroadcastChannel
  })

  it('dispatches chat, contact, profile, balance, activity, and session RPCs to leader stores without passing wallet handles over BroadcastChannel', async () => {
    const channelName = 'rapture:tab-rpc:test-leader-dispatch'
    const chats = useChatStore()
    const contacts = useContactStore()
    const profile = useProfileStore()

    const sendMessageSpy = jest
      .spyOn(chats, 'sendMessage')
      .mockResolvedValue({ state: 'sent', payloadDigest: 'digest-123' })
    const retryOutgoingSpy = jest
      .spyOn(chats, 'retryOutgoing')
      .mockResolvedValue({ state: 'sent', payloadDigest: 'digest-retry' })
    const addContactSpy = jest
      .spyOn(contacts, 'addContact')
      .mockImplementation(() => undefined)
    const setRelayDataSpy = jest
      .spyOn(profile, 'setRelayData')
      .mockImplementation(() => undefined)

    const onBalanceRefresh = jest.fn(async () => ({ refreshed: true }))
    const onActivity = jest.fn(async () => undefined)

    const server = startLeaderRpcServer({
      tabId: 'leader-tab',
      getEpoch: () => 5,
      channelName,
      onBalanceRefresh,
      onActivity,
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 5,
      channelName,
    })

    try {
      const sendRes = await client.call(
        'chats.sendMessage',
        {
          address: '0x2222222222222222222222222222222222222222',
          items: [{ type: 'text', text: 'hello from follower' }],
          stampValue: 0n,
        },
        { idempotencyKey: 'idem-send-1' },
      )
      expect(sendRes).toEqual({ state: 'sent', payloadDigest: 'digest-123' })
      expect(sendMessageSpy).toHaveBeenCalledTimes(1)
      expect(sendMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          wallet: mockLeaderWallet,
          address: '0x2222222222222222222222222222222222222222',
          items: [{ type: 'text', text: 'hello from follower' }],
          stampValue: 0n,
        }),
      )

      const retryRes = await client.call('chats.retryOutgoing', {
        address: '0x2222222222222222222222222222222222222222',
        payloadDigest: 'pending:1',
        confirmed: true,
        automatic: false,
      })
      expect(retryRes).toEqual({ state: 'sent', payloadDigest: 'digest-retry' })
      expect(retryOutgoingSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          wallet: mockLeaderWallet,
          payloadDigest: 'pending:1',
          confirmed: true,
          automatic: false,
        }),
      )

      await client.call('contacts.addContact', {
        address: '0x3333333333333333333333333333333333333333',
        contact: { profile: { name: 'Alice' } },
      })
      expect(addContactSpy).toHaveBeenCalledWith({
        address: '0x3333333333333333333333333333333333333333',
        contact: { profile: { name: 'Alice' } },
      })

      await client.call('myProfile.setRelayData', {
        profile: { name: 'Bob', bio: 'Builder' },
        inbox: { acceptancePrice: 100 },
      })
      expect(setRelayDataSpy).toHaveBeenCalledWith({
        profile: { name: 'Bob', bio: 'Builder' },
        inbox: { acceptancePrice: 100 },
      })

      await client.call('session.lock')
      expect(mockSessionLock).toHaveBeenCalledTimes(1)

      await client.call('session.unlockPassword', { password: 'secret-pass' })
      expect(mockSessionUnlock).toHaveBeenCalledWith({
        method: 'password',
        password: 'secret-pass',
      })

      expect(await client.call('balance.refresh')).toEqual({ refreshed: true })
      expect(onBalanceRefresh).toHaveBeenCalledTimes(1)

      await client.call('leader.noteUserActivity')
      expect(onActivity).toHaveBeenCalledTimes(1)

      await expect(
        client.call('wallet.sendPayment', { amount: 10n }),
      ).rejects.toMatchObject({
        name: 'TabRpcError',
        code: 'UNSUPPORTED_OPERATION',
      })
    } finally {
      client.close()
      server.close()
    }
  })

  it('proxies follower chats.sendMessage, chats.retryOutgoing, contacts.addContact, and myProfile.setRelayData while keeping setActiveConversation local', async () => {
    const tabCoordinator = useTabCoordinatorStore()
    tabCoordinator.role = 'follower'

    const callMock = jest.fn(async (method: TabRpcMethod) => {
      if (method === 'chats.sendMessage') {
        return { state: 'sent', payloadDigest: 'leader-digest-1' }
      }
      if (method === 'chats.retryOutgoing') {
        return { state: 'sent', payloadDigest: 'leader-digest-2' }
      }
      return undefined
    })

    const fakeRpcClient: TabRpcClientHandle = {
      call: callMock as TabRpcClientHandle['call'],
      notifyEpochChange: jest.fn(),
      close: jest.fn(),
    }
    registerFollowerRpcClient(fakeRpcClient)
    expect(getFollowerRpcClient()).toBe(fakeRpcClient)

    const chats = useChatStore()
    const contacts = useContactStore()
    const profile = useProfileStore()

    // Non-cloneable wallet & callback must be stripped before calling RPC
    const nonCloneableWallet = {
      identity: {
        displayAddress: '0x1111111111111111111111111111111111111111',
      },
      sign: () => 'cannot-clone',
    } as unknown as Parameters<typeof chats.sendMessage>[0]['wallet']

    const sendOutcome = await chats.sendMessage({
      wallet: nonCloneableWallet,
      address: '0x2222222222222222222222222222222222222222',
      items: [{ type: 'text', text: 'proxied hello' }],
      stampValue: 5n,
      onPreparationProgress: () => undefined,
    })

    expect(sendOutcome).toEqual({
      state: 'sent',
      payloadDigest: 'leader-digest-1',
    })
    expect(callMock).toHaveBeenCalledWith(
      'chats.sendMessage',
      expect.not.objectContaining({
        wallet: expect.anything(),
        onPreparationProgress: expect.anything(),
      }),
      expect.objectContaining({
        idempotencyKey: expect.any(String),
      }),
    )

    const retryOutcome = await chats.retryOutgoing({
      wallet: nonCloneableWallet,
      address: '0x2222222222222222222222222222222222222222',
      payloadDigest: 'pending:99',
      confirmed: true,
      automatic: false,
      onPreparationProgress: () => undefined,
    })
    expect(retryOutcome).toEqual({
      state: 'sent',
      payloadDigest: 'leader-digest-2',
    })
    expect(callMock).toHaveBeenCalledWith('chats.retryOutgoing', {
      address: '0x2222222222222222222222222222222222222222',
      payloadDigest: 'pending:99',
      confirmed: true,
      automatic: false,
    })

    contacts.addContact({
      address: '0x4444444444444444444444444444444444444444',
      contact: { profile: { name: 'Carol' } },
    })
    expect(callMock).toHaveBeenCalledWith('contacts.addContact', {
      address: '0x4444444444444444444444444444444444444444',
      contact: { profile: { name: 'Carol' } },
    })
    expect(Object.keys(contacts.contacts)).toHaveLength(0)

    profile.setRelayData({
      profile: { name: 'Follower Edit' },
      inbox: {},
    })
    expect(callMock).toHaveBeenCalledWith('myProfile.setRelayData', {
      profile: { name: 'Follower Edit' },
      inbox: {},
    })
    expect(profile.unpublished).toBe(false)

    // setActiveConversation must stay strictly local and never hit RPC
    const callsBeforeActive = callMock.mock.calls.length
    chats.setActiveConversation(null)
    expect(chats.activeConversationId).toBeNull()
    expect(callMock.mock.calls.length).toBe(callsBeforeActive)
  })

  it('SessionLockOverlay in follower mode proxies password unlock via RPC and surfaces wrong-password errors', async () => {
    const channelName = 'rapture:tab-rpc:test-session-overlay'
    const tabCoordinator = useTabCoordinatorStore()
    tabCoordinator.role = 'follower'
    mockHasPasswordVault.mockReturnValue(true)

    mockSessionUnlock.mockRejectedValueOnce(
      new PasswordVaultError('wrong-password'),
    )

    const server = startLeaderRpcServer({
      tabId: 'leader-tab',
      getEpoch: () => 2,
      channelName,
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 2,
      channelName,
    })
    registerFollowerRpcClient(client)

    try {
      const wrapper = mountOverlay()
      const input = wrapper.get('[data-test="session-unlock-password-input"]')

      await input.setValue('bad-password')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(mockSessionUnlock).toHaveBeenCalledWith({
        method: 'password',
        password: 'bad-password',
      })
      expect(wrapper.get('[data-test="session-unlock-error"]').text()).toBe(
        en.sessionLock.wrongPassword,
      )

      await input.setValue('good-password')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(mockSessionUnlock).toHaveBeenLastCalledWith({
        method: 'password',
        password: 'good-password',
      })
      expect(mockAccountStatus.locked).toBe(false)
    } finally {
      client.close()
      server.close()
    }
  })

  it('SessionLockOverlay in follower mode requests leadership before local Passkey unlock', async () => {
    const tabCoordinator = useTabCoordinatorStore()
    tabCoordinator.role = 'follower'
    mockHasPasswordVault.mockReturnValue(true)
    mockSupportsPasskeyPrf.mockReturnValue(true)
    mockListPasskeyVaults.mockReturnValue([{ vaultId: 'v1' }])

    const callOrder: string[] = []
    const requestLeadershipSpy = jest
      .spyOn(tabCoordinator, 'requestLeadership')
      .mockImplementation(async () => {
        callOrder.push('requestLeadership')
        tabCoordinator.role = 'leader'
        return true
      })
    mockSessionUnlock.mockImplementation(async () => {
      callOrder.push('unlock')
      mockAccountStatus.locked = false
      mockAccountStatus.status = 'ready'
    })

    const wrapper = mountOverlay()
    await wrapper
      .get('[data-test="session-unlock-passkey-btn"]')
      .trigger('click')
    await flushPromises()

    expect(requestLeadershipSpy).toHaveBeenCalledTimes(1)
    expect(mockSessionUnlock).toHaveBeenCalledWith({ method: 'passkey' })
    expect(callOrder).toEqual(['requestLeadership', 'unlock'])
  })

  it('SessionLockOverlay in follower mode falls back to requestLeadership for password unlock if RPC client is unavailable', async () => {
    const tabCoordinator = useTabCoordinatorStore()
    tabCoordinator.role = 'follower'
    mockHasPasswordVault.mockReturnValue(true)
    registerFollowerRpcClient(null)

    const callOrder: string[] = []
    const requestLeadershipSpy = jest
      .spyOn(tabCoordinator, 'requestLeadership')
      .mockImplementation(async () => {
        callOrder.push('requestLeadership')
        tabCoordinator.role = 'leader'
        return true
      })
    mockSessionUnlock.mockImplementation(async () => {
      callOrder.push('unlock')
      mockAccountStatus.locked = false
      mockAccountStatus.status = 'ready'
    })

    const wrapper = mountOverlay()
    await wrapper
      .get('[data-test="session-unlock-password-input"]')
      .setValue('fallback-password')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(requestLeadershipSpy).toHaveBeenCalledTimes(1)
    expect(mockSessionUnlock).toHaveBeenCalledWith({
      method: 'password',
      password: 'fallback-password',
    })
    expect(callOrder).toEqual(['requestLeadership', 'unlock'])
  })

  it('proxies chats.submitGroupJoinRequest from a follower tab to the leader tab and signs with leader wallet', async () => {
    const channelName = 'rapture:tab-rpc:test-submit-group-join'
    const chats = useChatStore()
    const tabCoordinator = useTabCoordinatorStore()
    const expectedAck = {
      requestId: 'ee'.repeat(32),
      inviteId: 'ff'.repeat(16),
      pkInvite: '02' + '11'.repeat(32),
      identityPubKey: '02' + '22'.repeat(32),
      requestNonce: 'aa'.repeat(16),
      inviteProof: 'bb'.repeat(64),
      joinerSig: 'cc'.repeat(64),
      createdAt: 1_700_000_000_000,
    }

    const leaderSpy = jest
      .spyOn(chats, 'submitGroupJoinRequest')
      .mockResolvedValue(expectedAck)

    const server = startLeaderRpcServer({
      tabId: 'leader-tab',
      getEpoch: () => 9,
      channelName,
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 9,
      channelName,
    })
    registerFollowerRpcClient(client)
    tabCoordinator.role = 'follower'

    try {
      const result = await client.call('chats.submitGroupJoinRequest', {
        groupId: 'cd'.repeat(32),
        homeRelay: 'https://relay.rapture.im',
        inviteToken: 'ab'.repeat(32),
      })
      expect(result).toEqual(expectedAck)
      expect(leaderSpy).toHaveBeenCalledWith({
        groupId: 'cd'.repeat(32),
        homeRelay: 'https://relay.rapture.im',
        inviteToken: 'ab'.repeat(32),
        wallet: mockLeaderWallet,
      })
    } finally {
      client.close()
      server.close()
    }
  })

  it('forwards useChatStore().submitGroupJoinRequest over follower RPC when running in a follower tab', async () => {
    const chats = useChatStore()
    const tabCoordinator = useTabCoordinatorStore()
    const mockCall = jest.fn(async () => ({
      requestId: 'ee'.repeat(32),
      inviteId: 'ff'.repeat(16),
    }))
    registerFollowerRpcClient({
      call: mockCall as TabRpcClientHandle['call'],
      notifyEpochChange: jest.fn(),
      close: jest.fn(),
    })
    tabCoordinator.role = 'follower'

    const res = await chats.submitGroupJoinRequest({
      groupId: 'cd'.repeat(32),
      homeRelay: 'https://relay.rapture.im',
      inviteToken: 'ab'.repeat(32),
    })

    expect(mockCall).toHaveBeenCalledWith('chats.submitGroupJoinRequest', {
      groupId: 'cd'.repeat(32),
      homeRelay: 'https://relay.rapture.im',
      inviteToken: 'ab'.repeat(32),
    })
    expect(res).toEqual({
      requestId: 'ee'.repeat(32),
      inviteId: 'ff'.repeat(16),
    })
  })

  it('executes useChatStore().submitGroupJoinRequest locally in leader tab and throws IDENTITY_UNAVAILABLE without a key', async () => {
    const chats = useChatStore()
    const tabCoordinator = useTabCoordinatorStore()
    tabCoordinator.role = 'leader'

    const mockRelaySubmit = jest.fn(async () => ({
      requestId: 'ee'.repeat(32),
      inviteId: 'ff'.repeat(16),
      pkInvite: '02' + '11'.repeat(32),
      identityPubKey: '02' + '22'.repeat(32),
      requestNonce: 'aa'.repeat(16),
      inviteProof: 'bb'.repeat(64),
      joinerSig: 'cc'.repeat(64),
      createdAt: 1_700_000_000_000,
    }))
    const fakeWallet = {
      identity: {
        toPrivateKeyHex: () => '22'.repeat(32),
      },
    }

    const res = await chats.submitGroupJoinRequest({
      groupId: 'cd'.repeat(32),
      homeRelay: 'https://relay.rapture.im',
      inviteToken: 'ab'.repeat(32),
      wallet: fakeWallet as never,
      relayClient: {
        submitGroupJoinRequest: mockRelaySubmit,
      } as never,
    })

    expect(res.requestId).toBe('ee'.repeat(32))
    expect(mockRelaySubmit).toHaveBeenCalledTimes(1)
    const [calledGroupId, calledParams] = mockRelaySubmit.mock.calls[0] as [
      string,
      { inviteToken: Uint8Array; identityPrivateKey: Uint8Array },
    ]
    expect(calledGroupId).toBe('cd'.repeat(32))
    expect(calledParams.inviteToken).toHaveLength(32)
    expect(calledParams.identityPrivateKey).toHaveLength(32)

    await expect(
      chats.submitGroupJoinRequest({
        groupId: 'cd'.repeat(32),
        homeRelay: 'https://relay.rapture.im',
        inviteToken: 'ab'.repeat(32),
        wallet: { identity: {} } as never,
      }),
    ).rejects.toMatchObject({
      name: 'TabRpcError',
      code: 'IDENTITY_UNAVAILABLE',
    })
  })

  it('falls back to accountSession.getWallet() when messagingWallet is unset and session is ready', async () => {
    const { accountSession } = require('../accounts/session')
    const chats = useChatStore()
    const tabCoordinator = useTabCoordinatorStore()
    tabCoordinator.role = 'leader'

    const mockRelaySubmit = jest.fn(async () => ({
      requestId: 'ee'.repeat(32),
      inviteId: 'ff'.repeat(16),
      pkInvite: '02' + '11'.repeat(32),
      identityPubKey: '02' + '22'.repeat(32),
      requestNonce: 'aa'.repeat(16),
      inviteProof: 'bb'.repeat(64),
      joinerSig: 'cc'.repeat(64),
      createdAt: 1_700_000_000_000,
    }))

    const prevStatus = accountSession.state.status
    accountSession.state.status = 'ready'
    const peekSpy = jest
      .spyOn(accountSession, 'peekWallet')
      .mockReturnValue(null)
    const getWalletSpy = jest
      .spyOn(accountSession, 'getWallet')
      .mockResolvedValue({
        identity: {
          toPrivateKeyHex: () => '33'.repeat(32),
        },
      } as never)

    try {
      const res = await chats.submitGroupJoinRequest({
        groupId: 'cd'.repeat(32),
        homeRelay: 'https://relay.rapture.im',
        inviteToken: 'ab'.repeat(32),
        relayClient: {
          submitGroupJoinRequest: mockRelaySubmit,
        } as never,
      })
      expect(getWalletSpy).toHaveBeenCalledTimes(1)
      expect(res.requestId).toBe('ee'.repeat(32))
      expect(mockRelaySubmit).toHaveBeenCalledTimes(1)
    } finally {
      peekSpy.mockRestore()
      getWalletSpy.mockRestore()
      accountSession.state.status = prevStatus
    }
  })

  it('rejects malformed chats.submitGroupJoinRequest params with INVALID_PARAMS before invoking store or wallet', async () => {
    const channelName = 'rapture:tab-rpc:test-submit-group-join-invalid'
    const chats = useChatStore()
    const leaderSpy = jest
      .spyOn(chats, 'submitGroupJoinRequest')
      .mockResolvedValue({
        requestId: 'ee'.repeat(32),
        inviteId: 'ff'.repeat(16),
      } as never)

    const server = startLeaderRpcServer({
      tabId: 'leader-tab',
      getEpoch: () => 10,
      channelName,
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 10,
      channelName,
    })

    try {
      const invalidCases = [
        {
          groupId: 'not-a-valid-hex-id',
          homeRelay: 'https://relay.rapture.im',
          inviteToken: 'ab'.repeat(32),
        },
        {
          groupId: 'cd'.repeat(32),
          homeRelay: 'http://relay.rapture.im',
          inviteToken: 'ab'.repeat(32),
        },
        {
          groupId: 'cd'.repeat(32),
          homeRelay: 'https://relay.rapture.im/extra/path',
          inviteToken: 'ab'.repeat(32),
        },
        {
          groupId: 'cd'.repeat(32),
          homeRelay: 'https://relay.rapture.im',
          inviteToken: 'ab'.repeat(16),
        },
      ]

      for (const params of invalidCases) {
        await expect(
          client.call('chats.submitGroupJoinRequest', params),
        ).rejects.toMatchObject({
          name: 'TabRpcError',
          code: 'INVALID_PARAMS',
          retryable: false,
        })
      }

      expect(leaderSpy).not.toHaveBeenCalled()
    } finally {
      client.close()
      server.close()
    }
  })
})
