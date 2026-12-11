/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import ChatMessageSystemEvent from './ChatMessageSystemEvent.vue'

const mockContacts: Record<string, { profile: { name: string } } | undefined> =
  {
    '0x1111111111111111111111111111111111111111': {
      profile: { name: 'Alice' },
    },
    '0x2222222222222222222222222222222222222222': {
      profile: { name: 'Bob' },
    },
  }

jest.mock('../../../stores/contacts', () => ({
  useContactStore: () => ({
    getContact: (addr: string) => mockContacts[addr],
  }),
}))

describe('ChatMessageSystemEvent.vue', () => {
  const mountEvent = (
    kind:
      | 'member-joined'
      | 'member-removed'
      | 'member-left'
      | 'admin-promoted'
      | 'admin-demoted'
      | 'metadata-updated'
      | 'message-pinned',
    targetAddress?: string,
    summary?: string,
  ) =>
    mount(ChatMessageSystemEvent, {
      props: {
        item: {
          type: 'group-system-event',
          kind,
          ...(targetAddress ? { targetAddress } : {}),
          ...(summary ? { summary } : {}),
        },
        senderAddress: '0x1111111111111111111111111111111111111111',
      },
      global: {
        mocks: {
          $t: (key: string, params?: Record<string, string>) =>
            `${key}:${params?.member ?? params?.actor ?? ''}`,
        },
      },
    })

  it('renders localized centered system event pills for member and admin actions', () => {
    expect(
      mountEvent(
        'member-joined',
        '0x2222222222222222222222222222222222222222',
      ).text(),
    ).toBe('groupChat.systemEventMemberJoined:Bob')

    expect(
      mountEvent(
        'admin-promoted',
        '0x2222222222222222222222222222222222222222',
      ).text(),
    ).toBe('groupChat.systemEventAdminPromoted:Bob')

    expect(mountEvent('metadata-updated').text()).toBe(
      'groupChat.systemEventMetadataUpdated:Alice',
    )
    expect(mountEvent('message-pinned').text()).toBe(
      'groupChat.systemEventMessagePinned:Alice',
    )
  })

  it('prefers explicit summary when provided', () => {
    const wrapper = mountEvent(
      'metadata-updated',
      undefined,
      'Renamed group to Core Protocol',
    )
    expect(wrapper.text()).toBe('Renamed group to Core Protocol')
  })
})
