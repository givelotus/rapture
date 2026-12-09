/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import DappBridge from './DappBridge.vue'

jest.mock('@frank/wallet/chain', () => ({
  activeChain: { chainIdentifier: 'monad-testnet' },
  onActiveChainChange: () => () => undefined,
}))

jest.mock('src/components/panels/DappBridgePanel.vue', () => ({
  name: 'DappBridgePanel',
  template: '<div data-test="dapp-bridge-panel-stub" />',
}))

jest.mock('src/components/navigation/ExtensionPopoutBtn.vue', () => ({
  name: 'ExtensionPopoutBtn',
  template: '<button data-test="popout-stub" />',
}))

describe('DappBridge header icon', () => {
  it('renders a single visible SVG icon with real path geometry', () => {
    const wrapper = mount(DappBridge, {
      global: {
        mocks: { $t: (key: string) => key },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<section><slot /></section>' },
        },
      },
    })

    const icons = wrapper.findAll('[data-test="dapp-bridge-header-icon"]')
    expect(icons).toHaveLength(1)
    const svg = icons[0].find('svg')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('viewBox')).toBe('0 0 576 512')
    const path = svg.find('path')
    expect(path.exists()).toBe(true)
    expect(path.attributes('d')).toMatch(/^M96 0/)
    wrapper.unmount()
  })
})
