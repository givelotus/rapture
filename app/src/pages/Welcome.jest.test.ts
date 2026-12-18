/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://signet.mx/"}
 */

import { mount } from '@vue/test-utils'
import Welcome from './Welcome.vue'
import * as extensionRuntime from '../../src-bex/runtime-adapter'

jest.mock('./extension-download-env', () => ({
  extensionDownloadBuild: 'welcome-build',
}))

import enUS from 'src/i18n/en-us'
import frFR from 'src/i18n/fr-fr'
import {
  getActiveStampChainId,
  resetStampChainStateForTest,
  setStampChainStateForTest,
} from 'src/composables/useStampChain'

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

function mountWelcome(messages: Messages, signedIn = false) {
  return mount(Welcome, {
    global: {
      mocks: { $t: translator(messages), $status: { setup: signedIn } },
      stubs: {
        UiHeader: { template: '<header><slot /></header>' },
        UiToolbar: { template: '<div><slot /></div>' },
        UiButton: {
          template:
            '<button :data-to="$attrs.to" v-bind="$attrs"><slot />{{ $attrs.label }}</button>',
        },
        UiPageContainer: { template: '<main><slot /></main>' },
        UiPage: { template: '<section><slot /></section>' },
        UiAvatar: { template: '<div><slot /></div>' },
        UiChip: { template: '<span><slot /></span>' },
        UiCard: { template: '<article><slot /></article>' },
        UiCardSection: { template: '<div><slot /></div>' },
        UiIcon: { template: '<i><slot /></i>' },
      },
    },
  })
}

const text = (wrapper: ReturnType<typeof mountWelcome>, name: string): string =>
  wrapper.find(`[data-test="${name}"]`).text()

describe('Welcome: landing page for visitors without an account', () => {
  it('renders hero branding, title, and "Free speech is not free" tagline', () => {
    const wrapper = mountWelcome(enUS)
    const hero = text(wrapper, 'welcome-hero')
    expect(hero).toContain('Frank')
    expect(hero).toContain('Free speech is not free.')
    expect(hero).toContain(
      'Private, economically spam-resistant messaging on Monad.',
    )
    expect(hero).toContain('Monad')
    expect(hero).toContain('Permissionless Identity')
  })

  it('uses Lotus copy and badge when Lotus stamps are active', () => {
    const prevChainId = getActiveStampChainId()
    setStampChainStateForTest({ chainId: 'lotus-testnet' })
    try {
      const wrapper = mountWelcome(enUS)
      const hero = text(wrapper, 'welcome-hero')
      expect(hero).toContain(
        'Private, economically spam-resistant messaging on Lotus.',
      )
      expect(hero).toContain('Lotus')
      expect(hero).not.toContain('Monad')
    } finally {
      setStampChainStateForTest({ chainId: prevChainId })
      resetStampChainStateForTest()
    }
  })

  it('offers a signed-in user no new account, only the forum and the docs', () => {
    const wrapper = mountWelcome(enUS, true)
    expect(wrapper.find('[data-test="btn-create-account"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="btn-connect-extension"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="btn-browse-forum"]').exists()).toBe(true)
  })

  it('provides navigation action buttons to setup, forum, and docs', () => {
    const wrapper = mountWelcome(enUS)
    const createBtn = wrapper.find('[data-test="btn-create-account"]')
    expect(createBtn.exists()).toBe(true)
    expect(createBtn.attributes('data-to') || createBtn.attributes('to')).toBe(
      '/setup',
    )
    expect(createBtn.text()).toContain('Create Account')

    const browseBtn = wrapper.find('[data-test="btn-browse-forum"]')
    expect(browseBtn.exists()).toBe(true)
    expect(browseBtn.attributes('data-to') || browseBtn.attributes('to')).toBe(
      '/forum',
    )
    expect(browseBtn.text()).toContain('Browse Forum')

    const docsBtn = wrapper.find('[data-test="btn-read-docs"]')
    expect(docsBtn.exists()).toBe(true)
    expect(docsBtn.attributes('href')).toBe('https://signet.mx/docs/')
    expect(docsBtn.attributes('target')).toBe('_blank')
    expect(docsBtn.attributes('rel')).toBe('noopener noreferrer')
    expect(docsBtn.text()).toContain('Read Documentation')
  })

  it('directs backup recovery to the existing restore screen', () => {
    const wrapper = mountWelcome(enUS)
    const action = wrapper.get('[data-test="btn-restore-backup"]')
    expect(action.attributes('data-to')).toBe('/setup?mode=restore')
    expect(action.text()).toBe(enUS.welcome.restoreBackup)
    expect(wrapper.find('[data-test="btn-open-extension-tab"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  it('opens the bundled app from an extension popup and hides that action in a full tab', async () => {
    const isExtension = jest
      .spyOn(extensionRuntime, 'isBrowserExtensionRuntime')
      .mockReturnValue(true)
    const openExtensionTab = jest
      .spyOn(extensionRuntime, 'openExtensionTab')
      .mockResolvedValue({
        opened: true,
        mode: 'tab',
        url: 'chrome-extension://test/index.html?extMode=tab',
      })
    try {
      const popup = mountWelcome(enUS)
      await popup.get('[data-test="btn-open-extension-tab"]').trigger('click')
      expect(openExtensionTab).toHaveBeenCalledWith()
      popup.unmount()

      window.history.replaceState(null, '', '/?extMode=tab')
      const tab = mountWelcome(enUS)
      expect(tab.find('[data-test="btn-open-extension-tab"]').exists()).toBe(
        false,
      )
      tab.unmount()
    } finally {
      window.history.replaceState(null, '', '/')
      isExtension.mockRestore()
      openExtensionTab.mockRestore()
    }
  })

  it('opens dedicated receiver route instead of revealing inline pairing', async () => {
    const wrapper = mountWelcome(enUS)
    const action = wrapper.get('[data-test="btn-connect-extension"]')
    expect(action.attributes('to') || action.attributes('data-to')).toBe(
      '/account-sync/receive',
    )
    expect(action.text()).toBe(enUS.welcome.pairWithPin)
    await action.trigger('click')
    expect(wrapper.find('[data-test="sync-pin-entry"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders the core architectural pillars explaining how Frank works', () => {
    const wrapper = mountWelcome(enUS)
    const features = text(wrapper, 'welcome-features')
    expect(features).toContain('How Frank Works')
    expect(features).toContain('Free Speech Is Not Free')
    expect(features).toContain('Built-in Payment Privacy')
    expect(features).toContain('No Phone or Email Required')
    expect(features).toContain('Encrypted Mailbox Relays')
  })

  it('renders localized content in French', () => {
    const wrapper = mountWelcome(frFR)
    const hero = text(wrapper, 'welcome-hero')
    expect(hero).toContain("La liberté d'expression n'est pas gratuite.")
    expect(hero).toContain(
      'Messagerie privée et résistante au spam économique sur Monad.',
    )

    const features = text(wrapper, 'welcome-features')
    expect(features).toContain('Comment fonctionne Frank')
    expect(features).toContain("La liberté d'expression n'est pas gratuite")
    expect(features).toContain('Confidentialité ambiante et DKSAP')
  })

  it('emits toggleMyDrawerOpen when clicking the menu button', async () => {
    const wrapper = mountWelcome(enUS)
    const menuBtn = wrapper.find('[data-test="welcome-menu"]')
    expect(menuBtn.exists()).toBe(true)
    await menuBtn.trigger('click')
    expect(wrapper.emitted('toggleMyDrawerOpen')).toBeTruthy()
  })

  it('collapses Browser Extension download links behind a secondary disclosure on the web', async () => {
    const wrapper = mountWelcome(enUS)
    const toggleBtn = wrapper.find(
      '[data-test="btn-toggle-extension-download"]',
    )
    expect(toggleBtn.exists()).toBe(true)
    expect(toggleBtn.attributes('aria-expanded')).toBe('false')
    expect(
      wrapper.find('[data-test="welcome-download-extension-section"]').exists(),
    ).toBe(false)

    await toggleBtn.trigger('click')
    expect(toggleBtn.attributes('aria-expanded')).toBe('true')
    const section = wrapper.find(
      '[data-test="welcome-download-extension-section"]',
    )
    expect(section.exists()).toBe(true)

    const primaryBtn = wrapper.find('[data-test="btn-download-extension"]')
    expect(primaryBtn.exists()).toBe(true)
    expect(primaryBtn.attributes('href')).toBe(
      '/downloads/frank-extension-chrome.zip?v=welcome-build',
    )

    for (const target of ['chrome', 'firefox', 'safari']) {
      expect(
        wrapper
          .get(`[data-test="btn-download-extension-${target}"]`)
          .attributes('href'),
      ).toBe(`/downloads/frank-extension-${target}.zip?v=welcome-build`)
    }

    const firefoxBtn = wrapper.find(
      '[data-test="btn-download-extension-firefox"]',
    )
    expect(firefoxBtn.exists()).toBe(true)
    await firefoxBtn.trigger('click')
    expect(primaryBtn.attributes('href')).toBe(
      '/downloads/frank-extension-firefox.zip?v=welcome-build',
    )
  })
})
