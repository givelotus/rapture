/** @jest-environment jsdom */
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import JoinGroup from './JoinGroup.vue'
import {
  buildGroupInviteUrl,
  createFreshGroupInviteMaterial,
  encryptGroupInvitePreview,
} from '../utils/group-invite-link'
import { TabRpcError } from '../utils/tab-rpc'

const mockPush = jest.fn()
let mockRouteQuery: Record<string, string> = {}

jest.mock('vue-router', () => ({
  useRoute: () => ({
    query: mockRouteQuery,
    fullPath: `/join-group?p=${mockRouteQuery.p ?? ''}`,
  }),
  useRouter: () => ({
    push: mockPush,
  }),
}))

jest.mock('../composables/useTranslate', () => ({
  useTranslate: () => (key: string) => key,
}))

const mockGetPreview = jest.fn()
const mockSubmitGroupJoinRequest = jest.fn()

jest.mock('@frank/cashweb/groups/group-relay-client', () => {
  const actual = jest.requireActual('@frank/cashweb/groups/group-relay-client')
  return {
    ...actual,
    GroupRelayClient: jest.fn().mockImplementation(() => ({
      getGroupInvitePreview: mockGetPreview,
    })),
  }
})

const mockAccountStatus = {
  status: 'ready' as 'ready' | 'signed-out' | 'locked',
}
jest.mock('../accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
}))

jest.mock('../stores/chats', () => ({
  useChatStore: () => ({
    conversations: {},
    submitGroupJoinRequest: mockSubmitGroupJoinRequest,
  }),
}))

const slotStub = defineComponent({
  setup(_, { slots, attrs }) {
    return () => h('div', attrs, [slots.default?.(), slots.action?.()])
  },
})

const buttonStub = defineComponent({
  props: {
    label: String,
    disable: Boolean,
  },
  emits: ['click'],
  setup(props, { emit, attrs }) {
    return () =>
      h(
        'button',
        {
          ...attrs,
          disabled: props.disable,
          onClick: () => emit('click'),
        },
        props.label,
      )
  },
})

const mountJoinGroup = () =>
  mount(JoinGroup, {
    global: {
      mocks: {
        $t: (key: string) => key,
      },
      stubs: {
        UiAvatar: slotStub,
        UiBanner: slotStub,
        UiButton: buttonStub,
        UiCard: slotStub,
        UiCardActions: slotStub,
        UiCardSection: slotStub,
        UiPage: slotStub,
        UiPageContainer: slotStub,
        UiSeparator: slotStub,
      },
    },
  })

describe('JoinGroup.vue', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockPush.mockReset()
    mockGetPreview.mockReset()
    mockSubmitGroupJoinRequest.mockReset()
    mockAccountStatus.status = 'ready'
    mockRouteQuery = {}
  })

  test('shows invalid link banner when p query param is missing or malformed', async () => {
    mockRouteQuery = { p: 'invalid' }
    const wrapper = mountJoinGroup()
    await flushPromises()
    expect(wrapper.find('[data-test="join-group-invalid"]').exists()).toBe(true)
  })

  test('decrypts group preview and delegates signed join request to chatStore.submitGroupJoinRequest', async () => {
    const groupId = 'cd'.repeat(32)
    const material = createFreshGroupInviteMaterial()
    const url = buildGroupInviteUrl(
      {
        groupId,
        homeRelay: 'https://relay.rapture.im',
        inviteToken: material.inviteTokenHex,
        previewKey: material.previewKeyHex,
      },
      'https://rapture.im',
    )
    mockRouteQuery = { p: url.split('?p=')[1]! }
    const encryptedPreview = encryptGroupInvitePreview(
      groupId,
      {
        groupName: 'Wave 3 Launch',
        description: 'Invite link test group',
        memberCount: 4,
      },
      material.previewKeyHex,
    )
    mockGetPreview.mockResolvedValue({
      inviteId: material.inviteId,
      encryptedPreview,
      expiresAt: null,
    })
    mockSubmitGroupJoinRequest.mockResolvedValue({
      requestId: 'ee'.repeat(32),
      inviteId: material.inviteId,
    })

    const wrapper = mountJoinGroup()
    await flushPromises()

    expect(wrapper.find('[data-test="join-group-name"]').text()).toBe(
      'Wave 3 Launch',
    )
    expect(wrapper.find('[data-test="join-group-description"]').text()).toBe(
      'Invite link test group',
    )

    await wrapper.find('[data-test="join-group-submit-btn"]').trigger('click')
    await flushPromises()

    expect(mockSubmitGroupJoinRequest).toHaveBeenCalledTimes(1)
    expect(mockSubmitGroupJoinRequest).toHaveBeenCalledWith({
      groupId,
      homeRelay: 'https://relay.rapture.im',
      inviteToken: material.inviteTokenHex,
    })
    expect(wrapper.find('[data-test="join-group-pending"]').exists()).toBe(true)
  })

  test('maps IDENTITY_UNAVAILABLE TabRpcError to localized unlock error banner', async () => {
    const groupId = 'cd'.repeat(32)
    const material = createFreshGroupInviteMaterial()
    const url = buildGroupInviteUrl(
      {
        groupId,
        homeRelay: 'https://relay.rapture.im',
        inviteToken: material.inviteTokenHex,
        previewKey: material.previewKeyHex,
      },
      'https://rapture.im',
    )
    mockRouteQuery = { p: url.split('?p=')[1]! }
    const encryptedPreview = encryptGroupInvitePreview(
      groupId,
      {
        groupName: 'Wave 3 Launch',
        memberCount: 2,
      },
      material.previewKeyHex,
    )
    mockGetPreview.mockResolvedValue({
      inviteId: material.inviteId,
      encryptedPreview,
      expiresAt: null,
    })
    mockSubmitGroupJoinRequest.mockRejectedValue(
      new TabRpcError(
        'IDENTITY_UNAVAILABLE',
        'Unlock your account to request joining.',
      ),
    )

    const wrapper = mountJoinGroup()
    await flushPromises()

    await wrapper.find('[data-test="join-group-submit-btn"]').trigger('click')
    await flushPromises()

    expect(
      wrapper.find('[data-test="join-group-request-error"]').text(),
    ).toContain('groupChat.inviteIdentityUnavailable')
    expect(
      wrapper.find('[data-test="join-group-error-unlock-btn"]').exists(),
    ).toBe(true)
    await wrapper
      .get('[data-test="join-group-error-unlock-btn"]')
      .trigger('click')
    expect(mockPush).toHaveBeenCalledWith({
      path: '/onboard',
      query: { redirect: `/join-group?p=${mockRouteQuery.p}` },
    })
    expect(wrapper.find('[data-test="join-group-pending"]').exists()).toBe(
      false,
    )
  })

  test('shows unlock button when accountStatus is locked and routes to onboard with redirect', async () => {
    mockAccountStatus.status = 'locked'
    const groupId = 'cd'.repeat(32)
    const material = createFreshGroupInviteMaterial()
    const url = buildGroupInviteUrl(
      {
        groupId,
        homeRelay: 'https://relay.rapture.im',
        inviteToken: material.inviteTokenHex,
        previewKey: material.previewKeyHex,
      },
      'https://rapture.im',
    )
    mockRouteQuery = { p: url.split('?p=')[1]! }
    const encryptedPreview = encryptGroupInvitePreview(
      groupId,
      {
        groupName: 'Wave 3 Launch',
        memberCount: 2,
      },
      material.previewKeyHex,
    )
    mockGetPreview.mockResolvedValue({
      inviteId: material.inviteId,
      encryptedPreview,
      expiresAt: null,
    })

    const wrapper = mountJoinGroup()
    await flushPromises()

    expect(wrapper.find('[data-test="join-group-unlock-btn"]').exists()).toBe(
      true,
    )
    await wrapper.get('[data-test="join-group-unlock-btn"]').trigger('click')
    expect(mockPush).toHaveBeenCalledWith({
      path: '/onboard',
      query: { redirect: `/join-group?p=${mockRouteQuery.p}` },
    })
  })
})
