/** @jest-environment jsdom */

import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import DocsView from './DocsView.vue'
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

  it('renders the documentation iframe pointing to /docs/', () => {
    const wrapper = mountDocsView()
    const iframe = wrapper.find('iframe.docs-iframe')
    expect(iframe.exists()).toBe(true)
    expect(iframe.attributes('src')).toBe('/docs/')
    expect(iframe.attributes('title')).toBe('Frank Documentation')
  })

  it('provides an open-in-tab link pointing to /docs/', () => {
    const wrapper = mountDocsView()
    const openBtn = wrapper
      .findAll('a')
      .find(btn => btn.attributes('href') === '/docs/')
    expect(openBtn).toBeDefined()
    expect(openBtn?.attributes('target')).toBe('_blank')
    expect(openBtn?.text()).toContain('Open in Tab')
  })

  it('emits toggleMyDrawerOpen when the menu button is clicked', async () => {
    const wrapper = mountDocsView()
    const menuBtn = wrapper.get('button')
    await menuBtn.trigger('click')
    expect(wrapper.emitted('toggleMyDrawerOpen')).toBeTruthy()
  })

  it('follows the address to another page in place: the shown frame keeps its src (no history entry)', async () => {
    const route = reactive({
      path: '/docs',
      query: {} as Record<string, string>,
    })
    const wrapper = mountDocsView(route)
    const iframe = wrapper.find('iframe.docs-iframe')
    const replace = jest.fn()
    Object.defineProperty(iframe.element, 'contentWindow', {
      configurable: true,
      value: {
        location: { pathname: '/docs/', search: '', hash: '', replace },
      },
    })
    route.query = { page: 'guide/introduction' }
    await flushPromises()
    expect(replace).toHaveBeenCalledWith('/docs/guide/introduction')
    const shown = wrapper.find('iframe.docs-iframe')
    expect(shown.element).toBe(iframe.element)
    expect(shown.attributes('src')).toBe('/docs/')
  })
})
