/** @jest-environment jsdom */
import { shallowMount } from '@vue/test-utils'

jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: jest.fn(async () => undefined),
}))

import ContactCard from './ContactCard.vue'
import { copyToClipboard } from 'src/utils/clipboard'

it('opening the profile only reports the tap; the owner decides where it goes', async () => {
  const push = jest.fn()
  const wrapper = shallowMount(ContactCard, {
    props: {
      name: 'Ada',
      address: '0x1111111111111111111111111111111111111111',
    },
    global: {
      mocks: { $t: (key: string) => key, $router: { push } },
      stubs: {
        UiListItem: {
          emits: ['click'],
          template:
            '<div v-bind="$attrs" @click="$emit(\'click\')"><slot name="avatar" /><slot /></div>',
        },
        UiCard: { template: '<div v-bind="$attrs"><slot /></div>' },
        UiList: { template: '<div v-bind="$attrs"><slot /></div>' },
      },
    },
  })
  await wrapper.find('[data-test="contact-card-open-profile"]').trigger('click')
  expect(wrapper.emitted('open-profile')).toHaveLength(1)
  expect(push).not.toHaveBeenCalled()
})

it('uses theme-aware light/dark surface and keeps the Stamp address copy outside the profile button', async () => {
  const wrapper = shallowMount(ContactCard, {
    props: {
      name: 'Ada',
      address: '0x1111111111111111111111111111111111111111',
      receiveAddress: 'txpi1profiletest',
    },
    global: {
      mocks: { $t: (key: string) => key },
      stubs: {
        UiCard: { template: '<div v-bind="$attrs"><slot /></div>' },
        UiList: { template: '<div v-bind="$attrs"><slot /></div>' },
        UiListItem: {
          emits: ['click'],
          template:
            '<button type="button" v-bind="$attrs" @click="$emit(\'click\')"><slot name="avatar" /><slot /></button>',
        },
        UiAvatar: { template: '<div><slot /></div>' },
        UiButton: {
          emits: ['click'],
          template:
            '<button type="button" v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  })

  const card = wrapper.get('[data-test="sidebar-profile-card"]')
  expect(card.classes()).toContain('sidebar-profile-card')
  expect(card.classes()).not.toContain('bg-secondary')

  const profileTrigger = wrapper.get('[data-test="contact-card-open-profile"]')
  expect(profileTrigger.attributes('aria-label')).toContain(
    'SettingPanel.profile',
  )
  // Copy button must be a sibling, never nested inside the profile trigger button.
  expect(
    profileTrigger.find('[data-test="contact-card-copy-address"]').exists(),
  ).toBe(false)

  const copyBtn = wrapper.get('[data-test="contact-card-copy-address"]')
  expect(copyBtn.attributes('aria-label')).toBe(
    'profileDialog.copyStampAddress',
  )
  expect(card.text()).toContain('txpi1profiletest')
  await copyBtn.trigger('click')
  expect(copyToClipboard).toHaveBeenCalledWith('txpi1profiletest')
  await wrapper.setProps({ receiveAddress: '' })
  expect(wrapper.find('[data-test="contact-card-copy-address"]').exists()).toBe(
    false,
  )
  expect(wrapper.get('img').attributes('alt')).toBe('')
  wrapper.unmount()
})
