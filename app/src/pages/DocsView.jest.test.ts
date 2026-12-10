/** @jest-environment jsdom */

import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import DocsView from './DocsView.vue'
import { getBrandDocsUrl } from 'src/config/brand'
import enUS from 'src/i18n/en-us'

type Messages = Record<string, unknown>

function translator(messages: Messages) {
  return (key: string, values: Record<string, string> = {}): string => {
    const value = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Messages | undefined)?.[k], messages)
    if (typeof value !== 'string') return key
    return value.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '')
  }
}

describe('DocsView', () => {
  function mountDocsView(route?: object) {
    return mount(DocsView, {
      global: {
        mocks: { $t: translator(enUS), ...(route ? { $route: route } : {}) },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<section><slot /></section>' },
        },
      },
    })
  }

  it('renders a localized external link card without an embedded iframe', () => {
    const expectedUrl = getBrandDocsUrl()
    const wrapper = mountDocsView()
    expect(wrapper.find('iframe').exists()).toBe(false)
    const link = wrapper.get('[data-test="docs-external-link"]')
    expect(link.attributes('href')).toBe(expectedUrl)
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    expect(link.text()).toContain('Open Documentation')
    expect(wrapper.get('[data-test="docs-external-url"]').text()).toBe(
      expectedUrl,
    )
  })

  it('emits toggleMyDrawerOpen when the menu button is clicked', async () => {
    const wrapper = mountDocsView()
    const menuBtn = wrapper.get('button')
    await menuBtn.trigger('click')
    expect(wrapper.emitted('toggleMyDrawerOpen')).toBeTruthy()
  })

  it('appends a safe relative ?page= query parameter and rejects traversal or schemes', async () => {
    const baseUrl = getBrandDocsUrl()
    const route = reactive({
      path: '/docs',
      query: { page: 'guide/introduction' } as Record<string, string>,
    })
    const wrapper = mountDocsView(route)
    expect(
      wrapper.get('[data-test="docs-external-link"]').attributes('href'),
    ).toBe(`${baseUrl}guide/introduction`)

    for (const unsafe of [
      'https://evil.example/phish',
      'javascript:alert(1)',
      '  javascript:alert(1)  ',
      '//evil.example',
      '  //evil.example  ',
      '../secret',
    ]) {
      route.query = { page: unsafe }
      await flushPromises()
      expect(
        wrapper.get('[data-test="docs-external-link"]').attributes('href'),
      ).toBe(baseUrl)
    }
  })
})
