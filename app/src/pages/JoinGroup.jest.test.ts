/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'
import JoinGroup from './JoinGroup.vue'
import {
  buildGroupInviteUrl,
  createFreshGroupInviteMaterial,
  encryptGroupInvitePreview,
} from '../utils/group-invite-link'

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

jest.mock('src/boot/i18n', () => ({
  i18n: { global: { t: (key: string) => key } },
}))

const mockGetPreview = jest.fn()
const mockSubmitJoin = jest.fn()

jest.mock('@frank/cashweb/groups/group-relay-client', () => {
  const actual = jest.requireActual('@frank/cashweb/groups/group-relay-client')
  return {
    ...actual,
    GroupRelayClient: jest.fn().mockImplementation(() => ({
      getGroupInvitePreview: mockGetPreview,
      submitGroupJoinRequest: mockSubmitJoin,
    })),
  }
})

const mockAccountStatus = { status: 'ready' as 'ready' | 'signed-out' }
jest.mock('../accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
}))

jest.mock('../utils/identity-session', () => ({
  messagingWallet: () => ({
    identity: {
      toPrivateKeyHex: () => '22'.repeat(32),
    },
  }),
}))

jest.mock('../stores/chats', () => ({
  useChatStore: () => ({
    conversations: {},
  }),
}))

const slotStub = defineComponent({
  setup(_, { slots, attrs }) {
    return () => h('div', attrs, slots.default?.())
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
    mockSubmitJoin.mockReset()
    mockAccountStatus.status = 'ready'
    mockRouteQuery = {}
  })

  test('mounts under the app\'s legacy-mode i18n (useI18n would throw there)', async () => {
    mockRouteQuery = { p: 'invalid' }
    const legacy = createI18n({ legacy: true, locale: 'en-US', messages: {} })
    const wrapper = mount(JoinGroup, {
      global: {
        plugins: [legacy],
        mocks: { $t: (key: string) => key },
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
    await flushPromises()
    expect(wrapper.find('[data-test="join-group-invalid"]').exists()).toBe(true)
  })

  test('shows invalid link banner when p query param is missing or malformed', async () => {
    mockRouteQuery = { p: 'invalid' }
    const wrapper = mountJoinGroup()
    await flushPromises()
    expect(wrapper.find('[data-test="join-group-invalid"]').exists()).toBe(true)
  })

  test('decrypts group preview and submits signed join request', async () => {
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
    mockSubmitJoin.mockResolvedValue({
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

    expect(mockSubmitJoin).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-test="join-group-pending"]').exists()).toBe(true)
  })
})
