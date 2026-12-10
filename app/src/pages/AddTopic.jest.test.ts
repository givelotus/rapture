/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import AddTopic from './AddTopic.vue'
import enUS from '../i18n/en-us'
import frFR from '../i18n/fr-fr'

const mockEnsureTopic = jest.fn()
const mockRouter = {
  back: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
}

jest.mock('vue-router', () => ({
  useRouter: () => mockRouter,
}))

jest.mock('src/stores/topics', () => ({
  useTopicStore: () => ({
    ensureTopic: (...args: unknown[]) => mockEnsureTopic(...args),
  }),
}))

function makeT(messages: Record<string, unknown>) {
  return (key: string): string => {
    const value = key
      .split('.')
      .reduce<unknown>(
        (acc, part) => (acc as Record<string, unknown> | undefined)?.[part],
        messages,
      )
    return typeof value === 'string' ? value : key
  }
}

function mountAddTopic(messages: Record<string, unknown> = enUS) {
  return mount(AddTopic, {
    global: {
      mocks: { $t: makeT(messages) },
      stubs: {
        UiPageContainer: { template: '<div><slot /></div>' },
        UiPage: { template: '<div><slot /></div>' },
        UiCard: { template: '<div><slot /></div>' },
        UiCardSection: { template: '<div><slot /></div>' },
        UiCardActions: { template: '<div><slot /></div>' },
        UiInput: {
          props: ['modelValue', 'outlined', 'filled', 'placeholder'],
          methods: { focus: jest.fn() },
          template:
            '<input :data-outlined="outlined !== undefined ? String(outlined) : undefined" :data-filled="filled !== undefined ? String(filled) : undefined" :placeholder="placeholder" :value="modelValue" />',
        },
        UiButton: {
          props: ['label', 'color', 'flat', 'disable'],
          template:
            '<button :data-color="color" :data-flat="flat !== undefined ? String(flat) : undefined" :disabled="disable">{{ label }}</button>',
        },
      },
    },
  })
}

describe('AddTopic page', () => {
  it('uses outlined input styling and neutral flat Cancel button', () => {
    const wrapper = mountAddTopic(enUS)
    const input = wrapper.get('[data-test="add-topic-input"]')
    expect(input.attributes('data-outlined')).toBeDefined()
    expect(input.attributes('data-filled')).toBeUndefined()

    const cancelBtn = wrapper.get('[data-test="add-topic-cancel-btn"]')
    expect(cancelBtn.attributes('data-flat')).toBeDefined()
    expect(cancelBtn.attributes('data-color')).toBeUndefined()
    expect(cancelBtn.text()).toBe(enUS.newTopicDialog.cancel)
    wrapper.unmount()
  })

  it('uses idiomatic French copy ("Créer un nouveau sujet") in fr-fr', () => {
    const wrapper = mountAddTopic(frFR)
    expect(wrapper.text()).toContain('Créer un nouveau sujet')
    expect(wrapper.text()).not.toContain('topic')
    expect(wrapper.get('[data-test="add-topic-cancel-btn"]').text()).toBe(
      frFR.newTopicDialog.cancel,
    )
    expect(wrapper.get('[data-test="add-topic-submit-btn"]').text()).toBe(
      frFR.newTopicDialog.add,
    )
    wrapper.unmount()
  })
})
