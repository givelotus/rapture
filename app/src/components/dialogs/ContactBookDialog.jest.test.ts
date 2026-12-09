/** @jest-environment jsdom */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import ContactBookDialog from './ContactBookDialog.vue'
import { POPUP_CLOSE_KEY } from 'src/components/ui'
import { readFileSync } from 'fs'
import { join } from 'path'

enableAutoUnmount(afterEach)
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({ getContacts: {} }),
}))
jest.mock('pinia', () => ({ storeToRefs: () => ({ getContacts: {} }) }))
jest.mock('../contacts/ContactList.vue', () => ({ template: '<div />' }))

it('removes the inert add button, keeps Close outside the scrollable contact list, and closes via POPUP_CLOSE_KEY', async () => {
  const popupClose = jest.fn()
  const wrapper = mount(ContactBookDialog, {
    props: { contactClick: jest.fn() },
    global: {
      mocks: { $t: (key: string) => key },
      provide: { [POPUP_CLOSE_KEY as symbol]: popupClose },
    },
  })
  expect(wrapper.find('button[data-icon="add"]').exists()).toBe(false)
  expect(wrapper.get('.contact-book-actions').text()).toContain('close')
  expect(
    wrapper.get('.contact-book-list').find('.contact-book-actions').exists(),
  ).toBe(false)

  await wrapper.get('.contact-book-actions button').trigger('click')
  expect(popupClose).toHaveBeenCalledTimes(1)
  expect(wrapper.emitted('close')).toHaveLength(1)

  const source = readFileSync(join(__dirname, 'ContactBookDialog.vue'), 'utf8')
  expect(source).toContain('min-height: 0')
  expect(source).toContain('overflow-y: auto')
  expect(source).not.toContain('newContactOpen')
  expect(source).not.toContain('v-close-popup')
})
