/** @jest-environment jsdom */

import { shallowMount } from '@vue/test-utils'
import ChatMessageMenu from './ChatMessageMenu.vue'
import { copyToClipboard } from 'src/utils/clipboard'

jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('src/utils/notifications', () => ({
  infoNotify: jest.fn(),
}))

describe('ChatMessageMenu.vue', () => {
  const defaultProps = {
    address: '0x1234567890123456789012345678901234567890',
    payloadDigest: 'digest-abc',
    index: 0,
    message: {
      status: 'confirmed',
      outbound: false,
      items: [{ type: 'text', text: 'Hello World' }],
      stampPayments: [{ amount: 100 }],
      outpoints: [],
    } as any,
  }

  const mountMenu = (props = {}) => {
    return shallowMount(ChatMessageMenu, {
      props: {
        ...defaultProps,
        ...props,
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
      },
    })
  }

  it('computes canReply, canForward, canCopy, and hasStamp correctly for confirmed message with text and stamp', () => {
    const wrapper = mountMenu()
    const vm = wrapper.vm as any

    expect(vm.canReply).toBe(true)
    expect(vm.canForward).toBe(true)
    expect(vm.canCopy).toBe(true)
    expect(vm.hasStamp).toBe(true)
    expect(vm.isError).toBe(false)
  })

  it('computes isError correctly for outbound error message', () => {
    const wrapper = mountMenu({
      message: {
        status: 'error',
        outbound: true,
        items: [{ type: 'text', text: 'Failed message' }],
      },
    })
    const vm = wrapper.vm as any

    expect(vm.isError).toBe(true)
    expect(vm.canReply).toBe(false)
    expect(vm.canForward).toBe(false)
  })

  it('copies message text to clipboard when copyMessage is called', async () => {
    const wrapper = mountMenu()
    const vm = wrapper.vm as any

    await vm.copyMessage()
    expect(copyToClipboard).toHaveBeenCalledWith('Hello World')
  })

  it('copies stealth memo if no text item exists', async () => {
    const wrapper = mountMenu({
      message: {
        status: 'confirmed',
        items: [{ type: 'stealth', memo: 'Payment Memo' }],
      },
    })
    const vm = wrapper.vm as any

    await vm.copyMessage()
    expect(copyToClipboard).toHaveBeenCalledWith('Payment Memo')
  })

  it('falls back to payloadDigest if items have no text or memo', async () => {
    const wrapper = mountMenu({
      message: {
        status: 'confirmed',
        items: [],
      },
      payloadDigest: 'digest-xyz',
    })
    const vm = wrapper.vm as any

    await vm.copyMessage()
    expect(copyToClipboard).toHaveBeenCalledWith('digest-xyz')
  })

  it('exposes quick-react bar, pin, edit, and delete-for-everyone / admin-delete for canonical digests', async () => {
    const canonical = 'a'.repeat(64)
    const wrapper = mountMenu({
      payloadDigest: canonical,
      canPin: true,
      canEdit: true,
      canDeleteForEveryone: true,
      activeReactions: ['👍'],
    })
    const vm = wrapper.vm as any
    expect(vm.canReact).toBe(true)
    expect(vm.canPinMessage).toBe(true)
    expect(vm.canEditMessage).toBe(true)
    expect(vm.canRecallAuthor).toBe(true)
    expect(vm.quickEmojis).toEqual(['👍', '❤️', '😂', '😮', '😢', '🙏'])

    vm.chooseReaction('❤️')
    expect(wrapper.emitted('reactClick')).toEqual([['❤️']])

    vm.select('pinClick')
    expect(wrapper.emitted('pinClick')).toHaveLength(1)

    vm.select('editClick')
    expect(wrapper.emitted('editClick')).toHaveLength(1)

    vm.select('recallClick')
    expect(wrapper.emitted('recallClick')).toHaveLength(1)

    const adminWrapper = mountMenu({
      payloadDigest: canonical,
      canAdminDelete: true,
    })
    expect((adminWrapper.vm as any).canRecallAdmin).toBe(true)
  })
})
