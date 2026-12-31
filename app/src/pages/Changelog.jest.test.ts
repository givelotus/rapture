/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import Changelog from './Changelog.vue'

describe('Changelog layout and rendering', () => {
  function mountChangelog() {
    return mount(Changelog, {
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: {
            template:
              '<main class="col full-height overflow-hidden"><slot /></main>',
          },
          UiPage: {
            props: ['styleFn'],
            template: '<section><slot /></section>',
          },
          UiScrollArea: {
            template: '<div class="scroll-area-stub"><slot /></div>',
          },
        },
      },
    })
  }

  it('renders root container with flex full-height classes to prevent collapse', () => {
    const wrapper = mountChangelog()
    expect(wrapper.classes()).toContain('column')
    expect(wrapper.classes()).toContain('full-height')
    expect(wrapper.classes()).toContain('overflow-hidden')
  })

  it('renders changelog content including recent versions', () => {
    const wrapper = mountChangelog()
    expect(wrapper.text()).toContain('Changelog')
    expect(wrapper.text()).toContain('v0.4.6 — 2026-12-30')
    expect(wrapper.text()).toContain('v0.4.5 — 2026-12-29')
    expect(wrapper.text()).toContain('v0.4.4 — 2026-12-29')
    expect(wrapper.text()).toContain('v0.4.3 — 2026-12-28')
    expect(wrapper.text()).toContain('v0.4.2 — 2026-12-25')
    expect(wrapper.text()).toContain('v0.4.1 — 2026-12-24')
    expect(wrapper.text()).toContain('v0.4.0 — 2026-12-21')
    expect(wrapper.text()).toContain('v0.3.0')
    expect(wrapper.text().indexOf('v0.4.6')).toBeLessThan(
      wrapper.text().indexOf('v0.4.5'),
    )
    expect(wrapper.text().indexOf('v0.4.5')).toBeLessThan(
      wrapper.text().indexOf('v0.4.4'),
    )
    expect(wrapper.text().indexOf('v0.4.4')).toBeLessThan(
      wrapper.text().indexOf('v0.4.3'),
    )
    expect(wrapper.text().indexOf('v0.4.3')).toBeLessThan(
      wrapper.text().indexOf('v0.4.2'),
    )
    expect(wrapper.text().indexOf('v0.4.2')).toBeLessThan(
      wrapper.text().indexOf('v0.4.1'),
    )
    expect(wrapper.text().indexOf('v0.4.1')).toBeLessThan(
      wrapper.text().indexOf('v0.4.0'),
    )
    expect(wrapper.text().indexOf('v0.4.0')).toBeLessThan(
      wrapper.text().indexOf('v0.3.0'),
    )
  })

  it('renders inline code elements instead of raw markdown backticks and omits the chat scroll-to-latest button (#2163)', () => {
    const wrapper = mountChangelog()
    expect(wrapper.text()).not.toContain('`')
    const codeTexts = wrapper.findAll('code').map(el => el.text())
    expect(codeTexts).toContain('tXPI')
    expect(codeTexts).toContain('1 tXPI')
    expect(codeTexts).toContain('MON')
    expect(codeTexts).toContain('ChainAdapter')
    expect(codeTexts).toContain('1 AVU = 1 kWh')
    expect(wrapper.find('[aria-label="a11y.scrollToLatest"]').exists()).toBe(
      false,
    )
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.find('[data-testid="changelog-back-btn"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[aria-label="a11y.openNavigation"]').exists()).toBe(
      false,
    )
  })

  it('provides viewport pageStyle function', () => {
    const wrapper = mountChangelog()
    const vm = wrapper.vm as any
    expect(typeof vm.pageStyle).toBe('function')
    const style = vm.pageStyle(50, 800)
    expect(style.height).toBe('750px')
    expect(style.minHeight).toBe('750px')
    expect(style.maxHeight).toBe('750px')
    expect(style.overflowY).toBe('auto')
  })
})
