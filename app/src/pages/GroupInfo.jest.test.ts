/** @jest-environment jsdom */
// Presentation-only group Info: no wallet, relay, persistence or account startup is installed.
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, reactive } from 'vue'

const mockSession = reactive({ status: 'ready', revision: 1 })
const mockChain = reactive({ chainIdentifier: 'monad-testnet' })
const mockRouter = { go: jest.fn(), push: jest.fn(), replace: jest.fn() }
let capturedRouteLeaveGuard: (() => boolean | Promise<boolean>) | null = null
const mockOwn = '0x1111111111111111111111111111111111111111'
const mockOwnLotus = 'xpi1p1111111111111111111111111111111111111111'
const MEMBER = '0x2222222222222222222222222222222222222222'
const MEMBER_PUBKEY =
  '021111111111111111111111111111111111111111111111111111111111111111'
const MEMBER_LOTUS = 'xpi1p2222222222222222222222222222222222222222'
const FIRST = '11111111-1111-4111-8111-111111111111'
const SECOND = '22222222-2222-4222-8222-222222222222'
const mockContacts = reactive<
  Record<string, { profile?: { name?: string; pubKey?: string } }>
>({})
const mockStore = {
  conversations: reactive<Record<string, ReturnType<typeof group>>>({}),
  activeConversation: undefined as unknown,
  refreshGroupWritePrice: jest.fn(async (): Promise<void> => undefined),
  refreshGroupJoinRequests: jest.fn(async (): Promise<unknown[]> => []),
  setGroupWritePrice: jest.fn(async (): Promise<void> => undefined),
  syncGroupConversation: jest.fn(async (): Promise<void> => undefined),
  inviteMemberToGroup: jest.fn(async (): Promise<void> => undefined),
  removeMemberFromGroup: jest.fn(async (): Promise<void> => undefined),
  leaveGroupConversation: jest.fn(async (): Promise<void> => undefined),
  updateGroupProfile: jest.fn(async (): Promise<void> => undefined),
  revokeGroupInviteLink: jest.fn(async (): Promise<void> => undefined),
  approveGroupJoinRequest: jest.fn(async (): Promise<void> => undefined),
  rejectGroupJoinRequest: jest.fn(async (): Promise<void> => undefined),
  setGroupJoinRequestFundAtoms: jest.fn(
    async ({
      conversationId,
      fundAtoms,
    }: {
      conversationId: string
      fundAtoms: string | undefined
    }): Promise<void> => {
      const conv = mockStore.conversations[conversationId]
      if (conv?.groupState) {
        ;(conv.groupState as Record<string, unknown>).joinRequestFundAtoms =
          fundAtoms
      }
    },
  ),
  setGroupAutoApproveInviteLink: jest.fn(
    async ({
      conversationId,
      enabled,
    }: {
      conversationId: string
      enabled: boolean
    }): Promise<void> => {
      const conv = mockStore.conversations[conversationId]
      if (conv?.groupState) {
        ;(conv.groupState as Record<string, unknown>).autoApproveInviteLink =
          enabled
      }
    },
  ),
}
const mockContactRefresh = jest.fn(async (): Promise<void> => undefined)
const mockCompressAvatar = jest.fn(async () => ({
  mimeType: 'image/webp',
  dataBase64: 'bmV3LWF2YXRhcg==',
}))
jest.mock('vue-router', () => ({
  useRouter: () => mockRouter,
  onBeforeRouteLeave: (guard: () => boolean | Promise<boolean>) => {
    capturedRouteLeaveGuard = guard
  },
}))
jest.mock('@frank/wallet/chain', () => ({ activeChain: mockChain }))
jest.mock('../accounts/session', () => ({ accountStatus: mockSession }))
jest.mock('../stores/chats', () => ({ useChatStore: () => mockStore }))
jest.mock('../stores/contacts', () => ({
  isBlankName: (name: string) => !name.trim(),
  pendingRelayData: { profile: { name: 'Loading...' } },
  useContactStore: () => ({
    contacts: mockContacts,
    getContact: (address: string) =>
      mockContacts[address] ?? mockContacts[address.toLowerCase()],
    refresh: mockContactRefresh,
  }),
}))
jest.mock('../stores/my-profile', () => ({
  useProfileStore: () => ({ profile: {} }),
}))
jest.mock('../utils/chain-address', () => ({
  isChainAddress: (address: string) =>
    /^0x[0-9a-f]{40}$/i.test(address) ||
    /^(?:t|r)?xpi1[a-z0-9]+$/i.test(address),
  safeToChainDisplayAddress: (address: string) => address,
  toChainDisplayAddress: (address: string) => address.trim(),
}))
jest.mock('../utils/own-address', () => ({
  useReactiveOwnCanonicalAddress: () => jest.requireActual('vue').ref(mockOwn),
  useReactiveOwnLotusIdentityAddress: () =>
    jest.requireActual('vue').ref(mockOwnLotus),
  resolveActiveLotusNetwork: () => 'lotus-mainnet',
  formatContactDisplayAddress: (address: string, pubKey?: unknown) =>
    pubKey === MEMBER_PUBKEY
      ? MEMBER_LOTUS
      : typeof pubKey === 'string' && /^(02|03)[0-9a-f]{64}$/i.test(pubKey)
        ? `xpi1p${pubKey.slice(0, 24)}`
        : address,
  sameCanonicalAddress: (first: string, second: string) => first === second,
}))
jest.mock('../utils/group-avatar', () => ({
  compressGroupAvatarFile: () => mockCompressAvatar(),
}))
jest.mock('../utils/notifications', () => ({ errorNotify: jest.fn() }))
const mockGetRelayEnrollmentPolicy = jest.fn(async () => ({
  minEnrollmentBurnAtoms: 10_000_000n,
  lotusPaymentNetwork: 'lotus-mainnet',
}))
jest.mock('../accounts/lotus-enrollment', () => ({
  DEFAULT_INVITE_STARTER_COINS_ATOMS: 5_000_000n,
  getRelayEnrollmentPolicy: () => mockGetRelayEnrollmentPolicy(),
}))

import GroupInfo from './GroupInfo.vue'
import enUS from '../i18n/en-us'
import frFR from '../i18n/fr-fr'
import { errorNotify } from '../utils/notifications'

function group(id: string, name: string) {
  return {
    id,
    kind: 'group',
    name,
    address: `group:${id.replace(/-/g, '')}`,
    participants: [mockOwn, MEMBER],
    membershipStatus: 'joined',
    groupState: {
      epoch: 1,
      groupSecretKeyHex: 'aa',
      avatar: undefined as { mimeType: string; dataBase64: string } | undefined,
      pendingJoinRequests: [] as Array<{
        requestId: string
        identityPubKey: string
        createdAtMs: number
      }>,
      roster: [
        {
          address: mockOwn,
          role: 'admin',
          identityPubKeyHex: undefined as string | undefined,
        },
      ],
      writePrice: { network: 'monad-testnet', priceWei: '1000000000000000' },
    },
  }
}

const stubDiv = defineComponent({
  setup:
    (_, { slots, attrs }) =>
    () =>
      h('div', attrs, [slots.avatar?.(), slots.default?.(), slots.side?.()]),
})
const stubs = {
  UiPageContainer: stubDiv,
  UiPage: stubDiv,
  UiCard: stubDiv,
  UiCardSection: stubDiv,
  UiCardActions: stubDiv,
  UiList: stubDiv,
  UiListItem: stubDiv,
  UiAvatar: stubDiv,
  UiBadge: defineComponent({
    props: ['label'],
    setup:
      (props, { attrs }) =>
      () =>
        h('span', attrs, props.label),
  }),
  UiBanner: stubDiv,
  UiDialog: defineComponent({
    props: ['open', 'title'],
    emits: ['update:open'],
    setup:
      (props, { slots, attrs, emit }) =>
      () =>
        props.open
          ? h('div', { ...attrs, role: 'dialog' }, [
              props.title ? h('h2', props.title) : null,
              slots.default?.({ close: () => emit('update:open', false) }),
              slots.footer?.({ close: () => emit('update:open', false) }),
            ])
          : null,
  }),
  UiIcon: defineComponent({
    props: ['name'],
    setup:
      (props, { attrs }) =>
      () =>
        h('span', attrs, props.name),
  }),
  UiSpinner: { template: '<span />' },
  UiSeparator: { template: '<hr />' },
  QrcodeVue: defineComponent({
    props: ['value', 'size'],
    setup:
      (props, { attrs }) =>
      () =>
        h('canvas', { ...attrs, 'data-value': props.value }),
  }),
  UiButton: defineComponent({
    props: ['label', 'disable'],
    setup:
      (props, { attrs }) =>
      () =>
        h('button', { ...attrs, disabled: props.disable }, props.label),
  }),
  UiInput: defineComponent({
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup:
      (props, { emit, attrs }) =>
      () =>
        h('input', {
          ...attrs,
          value: props.modelValue,
          onInput: (event: Event) =>
            emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
  }),
  UiSwitch: defineComponent({
    props: ['modelValue', 'label', 'disable'],
    emits: ['update:modelValue'],
    setup:
      (props, { emit, attrs }) =>
      () =>
        h('input', {
          ...attrs,
          type: 'checkbox',
          checked: Boolean(props.modelValue),
          disabled: Boolean(props.disable),
          onChange: (event: Event) =>
            emit(
              'update:modelValue',
              (event.target as HTMLInputElement).checked,
            ),
        }),
  }),
}
const open = (id = FIRST) =>
  mount(GroupInfo, {
    props: { conversationId: id },
    global: { stubs, mocks: { $t: (key: string) => key } },
  })
function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  jest.clearAllMocks()
  capturedRouteLeaveGuard = null
  mockSession.status = 'ready'
  mockSession.revision = 1
  mockChain.chainIdentifier = 'monad-testnet'
  for (const id of Object.keys(mockStore.conversations))
    delete mockStore.conversations[id]
  for (const addr of Object.keys(mockContacts)) delete mockContacts[addr]
  mockStore.conversations[FIRST] = group(FIRST, 'First group')
  mockStore.conversations[SECOND] = group(SECOND, 'Second group')
  mockStore.activeConversation = mockStore.conversations[SECOND]
  mockStore.refreshGroupJoinRequests.mockImplementation(async () => [])
  mockStore.leaveGroupConversation.mockImplementation(async () => undefined)
  mockStore.setGroupWritePrice.mockImplementation(async () => undefined)
  window.history.replaceState(null, '')
})

it.each(['missing', 'direct'])(
  'unavailable %s ID never falls back to the active group or reads a price',
  id => {
    if (id === 'direct')
      mockStore.conversations[id] = { ...group(id, 'Direct'), kind: 'direct' }
    const wrapper = open(id)
    expect(wrapper.find('[data-test="group-info-unavailable"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="group-info-name"]').exists()).toBe(false)
    expect(mockStore.refreshGroupWritePrice).not.toHaveBeenCalled()
    wrapper.unmount()
  },
)

it('reads only the exact group while ready, and resets inline confirmation when its route ID changes', async () => {
  const wrapper = open()
  expect(mockStore.refreshGroupWritePrice).toHaveBeenCalledWith(FIRST)
  expect(wrapper.get('[data-test="group-info-name"]').text()).toBe(
    'First group',
  )
  await wrapper.get('[data-test="remove-group-member-btn"]').trigger('click')
  expect(wrapper.find('[data-test="remove-member-confirm"]').exists()).toBe(
    true,
  )
  await wrapper.setProps({ conversationId: SECOND })
  expect(wrapper.get('[data-test="group-info-name"]').text()).toBe(
    'Second group',
  )
  expect(wrapper.find('[data-test="remove-member-confirm"]').exists()).toBe(
    false,
  )
  expect(mockStore.removeMemberFromGroup).not.toHaveBeenCalled()
  expect(wrapper.findComponent({ name: 'QDialog' }).exists()).toBe(false)
  wrapper.unmount()
})

it.each(['locked', 'unavailable', 'loading'])(
  'does not dispatch a price read during %s account state',
  status => {
    mockSession.status = status
    const wrapper = open()
    expect(mockStore.refreshGroupWritePrice).not.toHaveBeenCalled()
    wrapper.unmount()
  },
)

it('Cancel uses history and direct-entry fallback to the exact group conversation', async () => {
  const wrapper = open()
  await wrapper.get('[data-test="close-group-info-btn"]').trigger('click')
  expect(mockRouter.replace).toHaveBeenCalledWith(`/chat/${FIRST}`)
  mockRouter.replace.mockClear()
  window.history.replaceState({ back: '/contacts' }, '')
  await wrapper.get('[data-test="close-group-info-btn"]').trigger('click')
  expect(mockRouter.go).toHaveBeenCalledWith(-1)
  expect(mockRouter.replace).not.toHaveBeenCalled()
  wrapper.unmount()
})

it.each(['route', 'session', 'chain', 'remount'])(
  'a late leave cannot navigate replacement %s UI',
  async replacement => {
    const pending = deferred()
    mockStore.leaveGroupConversation.mockReturnValueOnce(pending.promise)
    let wrapper = open()
    await wrapper.get('[data-test="leave-group-btn"]').trigger('click')
    expect(mockStore.leaveGroupConversation).toHaveBeenCalledWith(FIRST)
    if (replacement === 'route')
      await wrapper.setProps({ conversationId: SECOND })
    if (replacement === 'session') mockSession.revision++
    if (replacement === 'chain') mockChain.chainIdentifier = 'ethereum-sepolia'
    if (replacement === 'remount') {
      wrapper.unmount()
      wrapper = open(SECOND)
    }
    await flushPromises()
    pending.resolve()
    await flushPromises()
    expect(mockRouter.go).not.toHaveBeenCalled()
    expect(mockRouter.replace).not.toHaveBeenCalled()
    expect(errorNotify).not.toHaveBeenCalled()
    wrapper.unmount()
  },
)

it.each([true, false])(
  'a stale price completion (%s) cannot clear a replacement input or show its error',
  async succeeds => {
    const pending = deferred()
    mockStore.setGroupWritePrice.mockReturnValueOnce(pending.promise)
    const wrapper = open()
    await wrapper
      .get('[data-test="group-write-price-edit-toggle"]')
      .trigger('click')
    await wrapper.get('[data-test="group-write-price-input"]').setValue('0.002')
    await wrapper.get('[data-test="group-write-price-btn"]').trigger('click')
    expect(mockStore.setGroupWritePrice).toHaveBeenCalledWith(
      FIRST,
      2_000_000_000_000_000n,
    )
    await wrapper.setProps({ conversationId: SECOND })
    await wrapper
      .get('[data-test="group-write-price-edit-toggle"]')
      .trigger('click')
    await wrapper.get('[data-test="group-write-price-input"]').setValue('0.003')
    if (succeeds) pending.resolve()
    else pending.reject(new Error('old group refused'))
    await flushPromises()
    expect(
      (
        wrapper.get('[data-test="group-write-price-input"]')
          .element as HTMLInputElement
      ).value,
    ).toBe('0.003')
    expect(errorNotify).not.toHaveBeenCalled()
    wrapper.unmount()
  },
)

it('auto-refreshes join requests on mount and conversation change for admins without toast on error, and skips non-admins', async () => {
  mockStore.refreshGroupJoinRequests.mockRejectedValueOnce(
    new Error('network error'),
  )
  const wrapper = open(FIRST)
  await flushPromises()
  expect(mockStore.refreshGroupJoinRequests).toHaveBeenCalledWith({
    conversationId: FIRST,
  })
  expect(errorNotify).not.toHaveBeenCalled()

  await wrapper.setProps({ conversationId: SECOND })
  await flushPromises()
  expect(mockStore.refreshGroupJoinRequests).toHaveBeenCalledWith({
    conversationId: SECOND,
  })
  wrapper.unmount()

  // Non-admin should not trigger refreshGroupJoinRequests.
  mockStore.refreshGroupJoinRequests.mockClear()
  mockStore.conversations[FIRST].groupState.groupSecretKeyHex = ''
  mockStore.conversations[FIRST].groupState.roster = [
    { address: MEMBER, role: 'admin' },
  ]
  const nonAdminWrapper = open(FIRST)
  await flushPromises()
  expect(mockStore.refreshGroupJoinRequests).not.toHaveBeenCalled()
  nonAdminWrapper.unmount()
})

it('shows requester display name alongside Lotus address (never raw 0x) on pending join requests', async () => {
  const { directoryAddress } = require('@frank/cashweb/relay/open-directory')
  const pubKeyHex =
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
  const requesterAddr = directoryAddress(pubKeyHex) as string
  mockContacts[requesterAddr.toLowerCase()] = {
    profile: { name: 'Charlie' },
  }
  ;(
    mockStore.conversations[FIRST].groupState as Record<string, unknown>
  ).pendingJoinRequests = [
    {
      requestId: 'req-1',
      inviteId: 'inv-1',
      pkInvite: pubKeyHex,
      identityPubKey: pubKeyHex,
      requestNonce: '00'.repeat(16),
      inviteProof: '00'.repeat(64),
      joinerSig: '00'.repeat(64),
      createdAtMs: Date.now(),
    },
  ]

  const wrapper = open(FIRST)
  await flushPromises()
  expect(mockContactRefresh).toHaveBeenCalledWith(requesterAddr)
  expect(wrapper.get('[data-test="group-join-request-name"]').text()).toBe(
    'Charlie',
  )
  const addrText = wrapper
    .get('[data-test="group-join-request-address"]')
    .text()
  expect(addrText).toContain('xpi1p')
  expect(addrText).not.toMatch(/^0x/i)
  wrapper.unmount()
})

it('renders Lotus addresses in the member list, never leaks raw 0x addresses, and aligns inline action rows', () => {
  mockContacts[MEMBER] = {
    profile: { name: 'Alice', pubKey: MEMBER_PUBKEY },
  }
  const NO_PUBKEY_MEMBER = '0x3333333333333333333333333333333333333333'
  mockStore.conversations[FIRST].participants.push(NO_PUBKEY_MEMBER)

  const wrapper = open()
  const rows = wrapper.findAll('[data-test="group-member-row"]')
  expect(rows).toHaveLength(3)

  // Self displays Lotus address, never 0x...
  expect(rows[0].text()).toContain('xpi1p1...1111')
  expect(rows[0].text()).not.toMatch(/0x[0-9a-f]{4}/i)

  // Known contact displays name + Lotus address, never 0x...
  expect(rows[1].text()).toContain('Alice')
  expect(rows[1].text()).toContain('xpi1p2...2222')
  expect(rows[1].text()).not.toMatch(/0x[0-9a-f]{4}/i)

  // Member with only an internal 0x address and no pubkey falls back cleanly without leaking 0x...
  expect(rows[2].text()).toContain('groupChat.unnamedMember')
  expect(rows[2].text()).not.toMatch(/0x[0-9a-f]{4}/i)

  // Price edit row is collapsed behind the Edit toggle by default
  expect(wrapper.find('[data-test="group-write-price-row"]').exists()).toBe(
    false,
  )
  expect(
    wrapper.find('[data-test="group-write-price-edit-toggle"]').exists(),
  ).toBe(true)
  expect(
    wrapper.get('[data-test="group-invite-member-row"]').classes(),
  ).toContain('items-end')

  // Invite placeholder and group burn copy do not leak 0x... or stale relay-payment copy
  expect(enUS.groupChat.inviteMemberPlaceholder).toContain('xpi1')
  expect(enUS.groupChat.inviteMemberPlaceholder).not.toContain('0x')
  expect(enUS.chatInput.groupWritePrice).toBe(
    'Each message to this group burns {price}.',
  )
  expect(enUS.groupChat.writePriceHint).toBe(
    'Members burn this amount for each message. The minimum is {minimum}.',
  )
  expect(frFR.chatInput.groupWritePrice).not.toBe(
    enUS.chatInput.groupWritePrice,
  )
  expect(frFR.groupChat.writePriceHint).not.toBe(enUS.groupChat.writePriceHint)
  wrapper.unmount()
})

it('updates the group avatar preview live in Edit group mode before Save, and reverts on Cancel', async () => {
  mockStore.conversations[FIRST].groupState.avatar = {
    mimeType: 'image/png',
    dataBase64: 'c2F2ZWQtYXZhdGFy',
  }
  const wrapper = open()
  expect(
    wrapper.get('[data-test="group-info-avatar-img"]').attributes('src'),
  ).toBe('data:image/png;base64,c2F2ZWQtYXZhdGFy')

  await wrapper.get('[data-test="group-edit-profile-toggle"]').trigger('click')
  const fileInput = wrapper.get('[data-test="group-avatar-file-input"]')
  const fakeFile = new File(['img'], 'avatar.png', { type: 'image/png' })
  Object.defineProperty(fileInput.element, 'files', {
    value: [fakeFile],
    configurable: true,
  })
  await fileInput.trigger('change')
  await flushPromises()

  // Live preview updates immediately before Save is clicked
  expect(
    wrapper.get('[data-test="group-info-avatar-img"]').attributes('src'),
  ).toBe('data:image/webp;base64,bmV3LWF2YXRhcg==')
  expect(mockStore.updateGroupProfile).not.toHaveBeenCalled()

  // Remove avatar clears the preview immediately before Save
  await wrapper.get('[data-test="group-avatar-remove-btn"]').trigger('click')
  expect(wrapper.find('[data-test="group-info-avatar-img"]').exists()).toBe(
    false,
  )

  // Cancel with dirty avatar prompts confirmation, and confirming Discard reverts to the saved avatar
  await wrapper.get('[data-test="group-edit-profile-cancel"]').trigger('click')
  expect(
    wrapper.find('[data-test="group-unsaved-changes-dialog"]').exists(),
  ).toBe(true)
  await wrapper
    .get('[data-test="unsaved-changes-discard-btn"]')
    .trigger('click')
  expect(
    wrapper.get('[data-test="group-info-avatar-img"]').attributes('src'),
  ).toBe('data:image/png;base64,c2F2ZWQtYXZhdGFy')
  expect(mockStore.updateGroupProfile).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('invites by Lotus xpi1... address, formats join requests as Lotus addresses, saves pending avatar, and resets edit state on route change', async () => {
  mockStore.conversations[FIRST].groupState.pendingJoinRequests = [
    {
      requestId: 'req-1',
      identityPubKey: MEMBER_PUBKEY,
      createdAtMs: 1_700_000_000_000,
    },
  ]
  const wrapper = open()

  // Pending join request renders Lotus address, never 0x...
  const joinReqRow = wrapper.get('[data-test="group-join-request-row"]')
  expect(joinReqRow.text()).toContain('xpi1p2...2222')
  expect(joinReqRow.text()).not.toMatch(/0x[0-9a-f]{4}/i)

  // Inviting by Lotus xpi1... address enables the button and dispatches the invite
  await wrapper
    .get('[data-test="invite-group-member-input"]')
    .setValue(MEMBER_LOTUS)
  const inviteBtn = wrapper.get('[data-test="invite-group-member-btn"]')
  expect((inviteBtn.element as HTMLButtonElement).disabled).toBe(false)
  await inviteBtn.trigger('click')
  await flushPromises()
  expect(mockStore.inviteMemberToGroup).toHaveBeenCalledWith({
    conversationId: FIRST,
    memberAddress: MEMBER_LOTUS,
  })

  // Selecting an avatar and clicking Save persists the pending avatar and closes edit mode
  await wrapper.get('[data-test="group-edit-profile-toggle"]').trigger('click')
  const fileInput = wrapper.get('[data-test="group-avatar-file-input"]')
  const fakeFile = new File(['img'], 'avatar.png', { type: 'image/png' })
  Object.defineProperty(fileInput.element, 'files', {
    value: [fakeFile],
    configurable: true,
  })
  await fileInput.trigger('change')
  await flushPromises()
  await wrapper.get('[data-test="group-save-profile-btn"]').trigger('click')
  await flushPromises()
  expect(mockStore.updateGroupProfile).toHaveBeenCalledWith({
    conversationId: FIRST,
    name: 'First group',
    description: '',
    avatar: { mimeType: 'image/webp', dataBase64: 'bmV3LWF2YXRhcg==' },
  })
  expect(
    wrapper.find('[data-test="group-edit-profile-section"]').exists(),
  ).toBe(false)

  // Switching conversations while editing resets edit mode and pending avatar preview
  await wrapper.get('[data-test="group-edit-profile-toggle"]').trigger('click')
  const fileInput2 = wrapper.get('[data-test="group-avatar-file-input"]')
  Object.defineProperty(fileInput2.element, 'files', {
    value: [fakeFile],
    configurable: true,
  })
  await fileInput2.trigger('change')
  await flushPromises()
  expect(
    wrapper.get('[data-test="group-info-avatar-img"]').attributes('src'),
  ).toBe('data:image/webp;base64,bmV3LWF2YXRhcg==')
  await wrapper.setProps({ conversationId: SECOND })
  expect(
    wrapper.find('[data-test="group-edit-profile-section"]').exists(),
  ).toBe(false)
  expect(wrapper.find('[data-test="group-info-avatar-img"]').exists()).toBe(
    false,
  )
  wrapper.unmount()
})

it('opens a non-self member profile or DM for admins and non-admins, and hides member actions on self', async () => {
  mockContacts[MEMBER] = {
    profile: { name: 'Alice', pubKey: MEMBER_PUBKEY },
  }

  // Admin view
  const adminWrapper = open()
  const adminRows = adminWrapper.findAll('[data-test="group-member-row"]')
  expect(adminRows).toHaveLength(2)

  // Self row has no profile trigger or Message/Profile buttons
  expect(
    adminRows[0].find('[data-test="group-member-info-btn"]').exists(),
  ).toBe(false)
  expect(adminRows[0].find('[data-test="message-member-btn"]').exists()).toBe(
    false,
  )
  expect(
    adminRows[0].find('[data-test="view-member-profile-btn"]').exists(),
  ).toBe(false)

  // Clicking non-self member info opens their profile
  await adminRows[1].get('[data-test="group-member-info-btn"]').trigger('click')
  expect(mockRouter.push).toHaveBeenCalledTimes(1)
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat/${MEMBER}?info=true`)
  expect(mockContactRefresh).toHaveBeenCalledWith(MEMBER)

  // Clicking the Profile button opens their profile
  mockRouter.push.mockClear()
  await adminRows[1]
    .get('[data-test="view-member-profile-btn"]')
    .trigger('click')
  expect(mockRouter.push).toHaveBeenCalledTimes(1)
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat/${MEMBER}?info=true`)

  // Clicking the Message button opens a DM without triggering profile navigation
  mockRouter.push.mockClear()
  await adminRows[1].get('[data-test="message-member-btn"]').trigger('click')
  expect(mockRouter.push).toHaveBeenCalledTimes(1)
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat/${MEMBER}`)
  adminWrapper.unmount()

  // Non-admin view: Message and Profile buttons remain visible and functional
  mockRouter.push.mockClear()
  mockStore.conversations[FIRST].groupState.groupSecretKeyHex = ''
  mockStore.conversations[FIRST].groupState.roster = [
    { address: MEMBER, role: 'admin', identityPubKeyHex: MEMBER_PUBKEY },
  ]
  const memberWrapper = open()
  const memberRows = memberWrapper.findAll('[data-test="group-member-row"]')
  expect(memberRows[1].find('[data-test="message-member-btn"]').exists()).toBe(
    true,
  )
  expect(
    memberRows[1].find('[data-test="view-member-profile-btn"]').exists(),
  ).toBe(true)
  expect(
    memberRows[1].find('[data-test="remove-group-member-btn"]').exists(),
  ).toBe(false)

  await memberRows[1].get('[data-test="message-member-btn"]').trigger('click')
  expect(mockRouter.push).toHaveBeenCalledTimes(1)
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat/${MEMBER}`)

  mockRouter.push.mockClear()
  await memberRows[1]
    .get('[data-test="group-member-info-btn"]')
    .trigger('click')
  expect(mockRouter.push).toHaveBeenCalledTimes(1)
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat/${MEMBER}?info=true`)
  memberWrapper.unmount()

  // i18n keys exist and French translations are distinct from English
  expect(enUS.groupChat.messageMemberBtn).toBe('Message')
  expect(enUS.groupChat.viewMemberProfileBtn).toBe('Profile')
  expect(frFR.groupChat.messageMemberBtn).not.toBe(
    enUS.groupChat.messageMemberBtn,
  )
  expect(frFR.groupChat.viewMemberProfileBtn).not.toBe(
    enUS.groupChat.viewMemberProfileBtn,
  )
})

it('opens a pending join requester profile when clicked', async () => {
  const { directoryAddress } = require('@frank/cashweb/relay/open-directory')
  const pubKeyHex =
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
  const requesterAddr = directoryAddress(pubKeyHex) as string
  mockContacts[requesterAddr.toLowerCase()] = {
    profile: { name: 'Charlie' },
  }
  mockStore.conversations[FIRST].groupState.pendingJoinRequests = [
    {
      requestId: 'req-1',
      identityPubKey: pubKeyHex,
      createdAtMs: Date.now(),
    },
  ]

  const wrapper = open(FIRST)
  await flushPromises()
  mockRouter.push.mockClear()

  await wrapper
    .get('[data-test="group-join-request-info-btn"]')
    .trigger('click')
  expect(mockRouter.push).toHaveBeenCalledTimes(1)
  expect(mockRouter.push).toHaveBeenCalledWith(
    `/chat/${requesterAddr}?info=true`,
  )
  wrapper.unmount()
})

it('toggles price-per-message inline edit, collapses on Save and Cancel', async () => {
  const wrapper = open()
  expect(wrapper.find('[data-test="group-write-price-row"]').exists()).toBe(
    false,
  )

  await wrapper
    .get('[data-test="group-write-price-edit-toggle"]')
    .trigger('click')
  expect(wrapper.find('[data-test="group-write-price-row"]').exists()).toBe(
    true,
  )

  await wrapper
    .get('[data-test="group-write-price-cancel-btn"]')
    .trigger('click')
  expect(wrapper.find('[data-test="group-write-price-row"]').exists()).toBe(
    false,
  )

  await wrapper
    .get('[data-test="group-write-price-edit-toggle"]')
    .trigger('click')
  await wrapper.get('[data-test="group-write-price-input"]').setValue('0.002')
  await wrapper.get('[data-test="group-write-price-btn"]').trigger('click')
  await flushPromises()
  expect(mockStore.setGroupWritePrice).toHaveBeenCalledWith(
    FIRST,
    2_000_000_000_000_000n,
  )
  expect(wrapper.find('[data-test="group-write-price-row"]').exists()).toBe(
    false,
  )
  wrapper.unmount()
})

it('places avatar controls above edit fields, groups Save/Cancel below fields, and guards unsaved changes on route leave', async () => {
  const wrapper = open()
  expect(wrapper.get('[data-test="close-group-info-btn"]').text()).toBe(
    'groupChat.close',
  )

  await wrapper.get('[data-test="group-edit-profile-toggle"]').trigger('click')
  const editSectionHtml = wrapper
    .get('[data-test="group-edit-profile-section"]')
    .html()
  expect(editSectionHtml.indexOf('group-edit-avatar-row')).toBeLessThan(
    editSectionHtml.indexOf('group-edit-name-input'),
  )
  expect(editSectionHtml.indexOf('group-edit-description-input')).toBeLessThan(
    editSectionHtml.indexOf('group-edit-profile-actions'),
  )

  // Dirty the group name
  await wrapper.get('[data-test="group-edit-name-input"]').setValue('Renamed')

  // Clicking Close warns about unsaved changes; Keep editing stays on page
  await wrapper.get('[data-test="close-group-info-btn"]').trigger('click')
  expect(
    wrapper.find('[data-test="group-unsaved-changes-dialog"]').exists(),
  ).toBe(true)
  expect(mockRouter.replace).not.toHaveBeenCalled()
  await wrapper.get('[data-test="unsaved-changes-keep-btn"]').trigger('click')
  expect(
    wrapper.find('[data-test="group-unsaved-changes-dialog"]').exists(),
  ).toBe(false)
  expect(
    wrapper.find('[data-test="group-edit-profile-section"]').exists(),
  ).toBe(true)

  // Route leave guard blocks until user chooses Discard changes
  expect(capturedRouteLeaveGuard).not.toBeNull()
  const leavePromise = Promise.resolve(capturedRouteLeaveGuard!())
  await flushPromises()
  expect(
    wrapper.find('[data-test="group-unsaved-changes-dialog"]').exists(),
  ).toBe(true)
  await wrapper
    .get('[data-test="unsaved-changes-discard-btn"]')
    .trigger('click')
  await expect(leavePromise).resolves.toBe(true)
  expect(
    wrapper.find('[data-test="group-edit-profile-section"]').exists(),
  ).toBe(false)
  wrapper.unmount()
})

it('renders a compact invite link row and opens a dedicated QR code modal on click', async () => {
  ;(
    mockStore.conversations[FIRST].groupState as Record<string, unknown>
  ).activeInvite = {
    inviteId: 'inv-42',
    url: 'https://app.rapture.im/#/join/group/inv-42?token=very-long-secret-token',
  }
  const wrapper = open()

  // Compact single-row invite bar is shown; QR dialog is initially closed
  expect(wrapper.find('[data-test="group-invite-link-row"]').exists()).toBe(
    true,
  )
  expect(wrapper.find('[data-test="group-invite-qr-dialog"]').exists()).toBe(
    false,
  )
  expect(wrapper.find('[data-test="group-invite-qr"]').exists()).toBe(false)

  // Clicking the QR button opens the modal with the QR code and full link
  await wrapper.get('[data-test="show-group-invite-qr-btn"]').trigger('click')
  expect(wrapper.find('[data-test="group-invite-qr-dialog"]').exists()).toBe(
    true,
  )
  expect(wrapper.find('[data-test="group-invite-qr"]').exists()).toBe(true)
  expect(wrapper.get('[data-test="group-invite-qr-url"]').text()).toContain(
    'https://app.rapture.im/#/join/group/inv-42',
  )

  // Revoking from inside the modal calls store and closes the dialog
  await wrapper.get('[data-test="group-invite-qr-revoke-btn"]').trigger('click')
  await flushPromises()
  expect(mockStore.revokeGroupInviteLink).toHaveBeenCalledWith({
    conversationId: FIRST,
    inviteId: 'inv-42',
  })
  expect(wrapper.find('[data-test="group-invite-qr-dialog"]').exists()).toBe(
    false,
  )
  wrapper.unmount()
})

it('keeps invite link action buttons non-wrapping, omits bulky mute section, and toggles auto-approve invite link', async () => {
  const fs = require('node:fs') as typeof import('node:fs')
  const path = require('node:path') as typeof import('node:path')
  const sfcSource = fs.readFileSync(
    path.join(__dirname, 'GroupInfo.vue'),
    'utf8',
  )
  expect(sfcSource).toMatch(
    /\.group-invite-link-pill\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s,
  )
  expect(sfcSource).toMatch(
    /\.group-invite-link-action\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/s,
  )

  const wrapperNoInvite = open()
  await flushPromises()
  // Bulky notification mute section is removed from GroupInfo (mute lives in the contextual menu).
  expect(
    wrapperNoInvite.find('[data-test="group-notifications-section"]').exists(),
  ).toBe(false)
  // Auto-approve toggle is hidden when there is no active invite link.
  expect(
    wrapperNoInvite.find('[data-test="group-auto-approve-toggle"]').exists(),
  ).toBe(false)
  wrapperNoInvite.unmount()

  ;(
    mockStore.conversations[FIRST].groupState as Record<string, unknown>
  ).activeInvite = {
    inviteId: 'inv-99',
    url: 'https://app.rapture.im/#/join/group/inv-99-very-long-token-segment',
  }

  const wrapper = open()
  await flushPromises()

  for (const selector of [
    '[data-test="copy-group-invite-btn"]',
    '[data-test="show-group-invite-qr-btn"]',
    '[data-test="revoke-group-invite-btn"]',
  ]) {
    expect(wrapper.get(selector).classes()).toContain(
      'group-invite-link-action',
    )
  }

  // Toggle defaults to false (OFF) and persists when toggled on/off.
  const toggle = wrapper.get('[data-test="group-auto-approve-toggle"]')
  expect((toggle.element as HTMLInputElement).checked).toBe(false)

  await toggle.setValue(true)
  await flushPromises()
  expect(mockStore.setGroupAutoApproveInviteLink).toHaveBeenCalledWith({
    conversationId: FIRST,
    enabled: true,
  })
  expect(
    (mockStore.conversations[FIRST].groupState as Record<string, unknown>)
      .autoApproveInviteLink,
  ).toBe(true)
  expect((toggle.element as HTMLInputElement).checked).toBe(true)

  await toggle.setValue(false)
  await flushPromises()
  expect(mockStore.setGroupAutoApproveInviteLink).toHaveBeenCalledWith({
    conversationId: FIRST,
    enabled: false,
  })
  expect(
    (mockStore.conversations[FIRST].groupState as Record<string, unknown>)
      .autoApproveInviteLink,
  ).toBe(false)

  // i18n parity check for new keys
  expect(enUS.groupChat.autoApproveInviteLinkLabel).toBe(
    'Auto-approve invite link',
  )
  expect(frFR.groupChat.autoApproveInviteLinkLabel).not.toBe(
    enUS.groupChat.autoApproveInviteLinkLabel,
  )
  expect(enUS.groupChat.declineJoinRequestBtn).toBe('Decline')
  expect(frFR.groupChat.declineJoinRequestBtn).not.toBe(
    enUS.groupChat.declineJoinRequestBtn,
  )
  wrapper.unmount()
})

test('GroupInfo lets admins configure starter XPI amount, Approve & Fund join requests, hide Approve & Fund at 0, and surface partial funding errors', async () => {
  const VALID_JOINER_PUBKEY =
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
  mockStore.conversations[FIRST] = group(FIRST, 'Starter Coin Crew')
  ;(
    mockStore.conversations[FIRST].groupState as Record<string, unknown>
  ).pendingJoinRequests = [
    {
      requestId: 'req-fund-1',
      inviteId: 'inv-1',
      pkInvite: VALID_JOINER_PUBKEY,
      identityPubKey: VALID_JOINER_PUBKEY,
      requestNonce: '00'.repeat(16),
      inviteProof: '00'.repeat(64),
      joinerSig: '00'.repeat(64),
      createdMs: Date.now(),
      expiresMs: Date.now() + 60_000,
    },
  ]

  const wrapper = mount(GroupInfo, {
    props: { conversationId: FIRST },
    global: {
      stubs,
      mocks: {
        $t: (key: string, params?: Record<string, unknown>) => {
          if (key === 'groupChat.approveAndFundJoinRequestBtn' && params) {
            return `Approve & Fund (${params.amount} ${params.unit})`
          }
          if (key === 'groupChat.approveFundedPartialError' && params) {
            return `Member was approved, but sending ${params.amount} ${params.unit} failed: ${params.reason}`
          }
          return key
        },
      },
    },
  })
  await flushPromises()

  // Default suggested amount is minEnrollmentBurnAtoms (10) + starter (5) = 15 XPI
  const fundInput = wrapper.get('[data-test="group-join-fund-input"]')
  expect((fundInput.element as HTMLInputElement).value).toBe('15')

  const approveFundBtn = wrapper.get(
    '[data-test="approve-and-fund-join-request-btn"]',
  )
  expect(approveFundBtn.text()).toBe('Approve & Fund (15 XPI)')
  expect(approveFundBtn.classes()).toContain('group-join-request-action-btn')

  // Clicking Approve & Fund passes fundAmountAtoms = 15_000_000n
  await approveFundBtn.trigger('click')
  await flushPromises()
  expect(mockStore.approveGroupJoinRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: FIRST,
      fundAmountAtoms: 15_000_000n,
    }),
  )

  // Clicking plain Approve omits fundAmountAtoms
  mockStore.approveGroupJoinRequest.mockClear()
  await wrapper.get('[data-test="approve-join-request-btn"]').trigger('click')
  await flushPromises()
  expect(mockStore.approveGroupJoinRequest).toHaveBeenCalledWith(
    expect.not.objectContaining({ fundAmountAtoms: expect.anything() }),
  )

  // Changing starter amount to 25 persists via setGroupJoinRequestFundAtoms
  await fundInput.setValue('25')
  await fundInput.trigger('blur')
  await flushPromises()
  expect(mockStore.setGroupJoinRequestFundAtoms).toHaveBeenCalledWith({
    conversationId: FIRST,
    fundAtoms: '25000000',
  })
  expect(
    wrapper.get('[data-test="approve-and-fund-join-request-btn"]').text(),
  ).toBe('Approve & Fund (25 XPI)')

  // Partial funding error surfaces clear errorNotify
  const partialErr = Object.assign(new Error('partial'), {
    name: 'GroupJoinRequestFundingError',
    cause: new Error('Not enough XPI'),
  })
  mockStore.approveGroupJoinRequest.mockRejectedValueOnce(partialErr)
  await wrapper
    .get('[data-test="approve-and-fund-join-request-btn"]')
    .trigger('click')
  await flushPromises()
  expect(errorNotify).toHaveBeenCalledWith(
    expect.objectContaining({
      message: 'Member was approved, but sending 25 XPI failed: Not enough XPI',
    }),
  )

  // Setting amount to 0 hides Approve & Fund while keeping Approve and Decline
  await fundInput.setValue('0')
  await fundInput.trigger('blur')
  await flushPromises()
  expect(
    wrapper.find('[data-test="approve-and-fund-join-request-btn"]').exists(),
  ).toBe(false)
  expect(wrapper.find('[data-test="approve-join-request-btn"]').exists()).toBe(
    true,
  )
  expect(wrapper.find('[data-test="reject-join-request-btn"]').exists()).toBe(
    true,
  )

  // i18n parity check for new keys
  expect(enUS.groupChat.approveAndFundJoinRequestBtn).toContain('{amount}')
  expect(frFR.groupChat.approveAndFundJoinRequestBtn).not.toBe(
    enUS.groupChat.approveAndFundJoinRequestBtn,
  )
  wrapper.unmount()
})
