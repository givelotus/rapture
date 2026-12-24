/** @jest-environment jsdom */

import fs from 'fs'
import path from 'path'
import { ref } from 'vue'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import EmailThreadView from '../components/chat/email/EmailThreadView.vue'
import ChatInput from '../components/chat/ChatInput.vue'
import { useSettingsStore } from '../stores/settings'
import { useProfileStore } from '../stores/my-profile'
import type { ChatMessage, Conversation } from '../stores/chats'
import type { EmailItem } from '@frank/cashweb/types/messages'

const mockOwnAddress = ref<string | null>(
  '0x1111111111111111111111111111111111111111',
)
jest.mock('src/utils/own-address', () => {
  const actual = jest.requireActual('src/utils/own-address')
  return {
    ...actual,
    useReactiveOwnCanonicalAddress: () => mockOwnAddress,
    getOwnCanonicalAddress: async () => mockOwnAddress.value,
  }
})

const APP_SRC_DIR = path.resolve(__dirname, '..')
const APP_SCSS_PATH = path.resolve(__dirname, 'app.scss')

function collectVueFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectVueFiles(full, out)
    } else if (entry.name.endsWith('.vue')) {
      out.push(full)
    }
  }
  return out
}

describe('UI Consistency & Rendering Glitch Contract Gate', () => {
  const appScss = fs.readFileSync(APP_SCSS_PATH, 'utf8')

  describe('1. Global Button, Pill & Control Design System (app.scss)', () => {
    it('enforces sentence-case typography and non-wrapping content on all .q-btn elements globally', () => {
      expect(appScss).toMatch(
        /\.q-btn\s*\{[\s\S]*?text-transform:\s*none\s*!important/,
      )
      expect(appScss).toMatch(
        /\.q-btn[\s\S]*?\.q-btn__content\s*\{[\s\S]*?flex-wrap:\s*nowrap\s*!important/,
      )
    })

    it('defines consistent rounded border-radius and tonal button rules across the app', () => {
      expect(appScss).toMatch(
        /\.q-btn:not\(\.q-btn--round\):not\(\.q-btn--rounded\)\s*\{[\s\S]*?border-radius:\s*10px/,
      )
      expect(appScss).toMatch(
        /\.q-btn--rounded\s*\{[\s\S]*?border-radius:\s*999px/,
      )
      expect(appScss).toMatch(
        /\.frank-tonal-btn\s*\{[\s\S]*?border-radius:\s*10px/,
      )
    })

    it('defines canonical non-wrapping .chat-stamp-btn with auto height so multiplier badges never overflow', () => {
      expect(appScss).toMatch(
        /\.chat-stamp-btn\s*\{[\s\S]*?min-height:\s*28px[\s\S]*?height:\s*auto[\s\S]*?border-radius:\s*999px\s*!important[\s\S]*?white-space:\s*nowrap/,
      )
      expect(appScss).toMatch(
        /\.chat-stamp-btn[\s\S]*?\.q-btn__content\s*\{[\s\S]*?flex-wrap:\s*nowrap\s*!important/,
      )
    })
  })

  describe('2. Component Style Scoping & Fixed-Height Pill Hazard Scan', () => {
    const componentVueFiles = [
      ...collectVueFiles(path.join(APP_SRC_DIR, 'components')),
      ...collectVueFiles(path.join(APP_SRC_DIR, 'pages')),
    ]

    it('requires every <style> block in components/ and pages/ to be scoped so styles never leak across views', () => {
      const unscopedFiles: string[] = []
      for (const file of componentVueFiles) {
        const content = fs.readFileSync(file, 'utf8')
        const styleTags = [...content.matchAll(/<style\b([^>]*)>/g)]
        for (const match of styleTags) {
          if (!/\bscoped\b/.test(match[1])) {
            unscopedFiles.push(path.relative(APP_SRC_DIR, file))
          }
        }
      }
      expect(unscopedFiles).toEqual([])
    })

    it('forbids fixed height: 28px on .chat-stamp-btn in any component (must use min-height: 28px and height: auto)', () => {
      const violations: string[] = []
      for (const file of componentVueFiles) {
        const content = fs.readFileSync(file, 'utf8')
        const stampBtnBlock = content.match(/\.chat-stamp-btn\s*\{([^}]*)\}/)
        if (stampBtnBlock) {
          const body = stampBtnBlock[1]
          if (/(?:^|[\s;])height:\s*28px\b/.test(body)) {
            violations.push(path.relative(APP_SRC_DIR, file))
          }
        }
      }
      expect(violations).toEqual([])
    })
  })

  describe('3. Email Composer & ChatInput Stress-Value Layout Invariants', () => {
    beforeEach(() => {
      setActivePinia(createPinia())
      mockOwnAddress.value = '0x1111111111111111111111111111111111111111'
      useSettingsStore().setEmailGatewayAddress(
        '0x3333333333333333333333333333333333333333',
      )
      useProfileStore().owner = '0x1111111111111111111111111111111111111111'
      useProfileStore().profile = { name: 'Shammah' }
    })

    const sampleEmail: EmailItem = {
      type: 'email',
      messageId: '<msg1@signet.mx>',
      from: {
        address: 'shammah.chancellor@gmail.com',
        name: 'Shammah Chancellor',
      },
      to: [{ address: 'micropresident@signet.mx', name: 'Shammah' }],
      subject: 'Hello there',
      textBody: 'Not much. How are you?',
      htmlBody: '<p>Not much. How are you?</p>',
    }

    const messages: ChatMessage[] = [
      {
        outbound: false,
        status: 'confirmed',
        receivedTime: 1000,
        serverTime: 1000,
        items: [sampleEmail],
        outpoints: [],
        senderAddress: '0x3333333333333333333333333333333333333333',
        payloadDigest: 'digest-1',
      },
    ]

    const conversation: Conversation = {
      id: 'conv-stress',
      kind: 'email',
      name: 'Hello there',
      address: '0x3333333333333333333333333333333333333333',
      participants: ['0x3333333333333333333333333333333333333333'],
      messages,
      totalUnreadMessages: 0,
      totalUnreadValue: 0,
      totalValue: 0,
      lastReceived: 1000,
      lastRead: 1000,
      stampAmount: 100,
      verifiedGateway: true,
    }

    it('renders long stampStatus in its own row outside composer-top-actions so Send button never wraps onto a new line', () => {
      const longStatus =
        'The network cannot be reached. Paid messages are queued and will be sent when it is back.'
      const wrapper = shallowMount(EmailThreadView, {
        props: {
          conversation,
          messages,
          sending: false,
          recipientAddress: conversation.address,
          stampAmount: '20.6019',
          defaultStampWei: 439800000000000000n,
          defaultStampMode: false,
          stampStatus: longStatus,
        },
        global: {
          mocks: {
            $t: (key: string, fallback?: string) => fallback || key,
          },
          stubs: {
            UiPage: { template: '<div class="ui-page"><slot /></div>' },
            UiScrollArea: {
              template: '<div class="ui-scroll-area"><slot /></div>',
            },
            UiBanner: { template: '<div class="ui-banner"><slot /></div>' },
            UiCard: { template: '<div class="ui-card"><slot /></div>' },
            UiCardSection: {
              template: '<div class="ui-card__section"><slot /></div>',
            },
            UiCardActions: {
              template: '<div class="ui-card__actions"><slot /></div>',
            },
            UiListItem: {
              template:
                '<div class="ui-list-item"><slot name="avatar" /><slot /><slot name="side" /></div>',
            },
            UiAvatar: { template: '<div class="ui-avatar"><slot /></div>' },
            UiBadge: { template: '<span class="ui-badge"><slot /></span>' },
            UiButton: {
              props: [
                'label',
                'noCaps',
                'unelevated',
                'flat',
                'rounded',
                'round',
              ],
              template:
                '<button class="ui-btn" :data-no-caps="noCaps !== false"><slot>{{ label }}</slot></button>',
            },
            UiChip: { template: '<div class="ui-chip"><slot /></div>' },
            UiInput: { template: '<input class="ui-input" />' },
            UiSeparator: { template: '<hr />' },
            UiIcon: { template: '<i class="ui-icon" />' },
            UiTooltip: {
              template:
                '<span class="ui-tooltip"><slot /><slot name="content" /></span>',
            },
            UiMenu: {
              template:
                '<div class="ui-menu"><slot name="trigger" /><slot :close="() => undefined" /></div>',
            },
            UiSlider: { template: '<div class="ui-slider" />' },
          },
        },
      })

      // 1. Long stampStatus is rendered in its dedicated status banner, NOT inside composer-top-actions
      const statusBanner = wrapper.find('[data-testid="composer-stamp-status"]')
      expect(statusBanner.exists()).toBe(true)
      expect(statusBanner.text()).toContain(longStatus)

      const topActions = wrapper.find('[data-testid="composer-top-actions"]')
      expect(topActions.exists()).toBe(true)
      expect(topActions.classes()).toContain('no-wrap')
      expect(topActions.text()).not.toContain(longStatus)

      const headerBar = wrapper.find('.composer-header-bar')
      expect(headerBar.classes()).toContain('no-wrap')

      // 2. Extreme multiplier (~46.8438x) renders inside .chat-stamp-btn with nowrap classes
      const stampBtn = wrapper.find('[data-testid="email-stamp-btn"]')
      expect(stampBtn.exists()).toBe(true)
      expect(stampBtn.classes()).toContain('chat-stamp-btn')
      const multSpan = stampBtn.find('[data-testid="stamp-pill-multiple"]')
      expect(multSpan.exists()).toBe(true)
      expect(multSpan.text()).toMatch(/^≈46\.8438×$/)

      // 3. All labeled buttons in EmailThreadView have no-caps enabled and unified theme classes
      const tonalBtns = wrapper.findAll('.frank-tonal-btn')
      expect(tonalBtns.length).toBeGreaterThanOrEqual(4)
      for (const btn of tonalBtns) {
        expect(btn.attributes('data-no-caps')).toBe('true')
      }

      wrapper.unmount()
    })

    it('renders extreme stamp multiplier in ChatInput.vue with matching .chat-stamp-btn structure', () => {
      const wrapper = shallowMount(ChatInput, {
        props: {
          message: 'Test message',
          stampAmount: '20.6019',
          defaultStampWei: 439800000000000000n,
          defaultStampMode: false,
        },
        global: {
          mocks: {
            $t: (key: string, fallback?: string) => fallback || key,
          },
          directives: {
            'close-popup': {},
          },
          stubs: {
            UiToolbar: { template: '<div class="ui-toolbar"><slot /></div>' },
            UiButton: {
              props: ['label', 'noCaps'],
              template:
                '<button class="ui-btn" :data-no-caps="noCaps !== false"><slot>{{ label }}</slot></button>',
            },
            UiInput: { template: '<input class="ui-input" />' },
            UiMenu: {
              template:
                '<div class="ui-menu"><slot name="trigger" /><slot :close="() => undefined" /></div>',
            },
            UiList: { template: '<div class="ui-list"><slot /></div>' },
            UiListItem: {
              template:
                '<div class="ui-list-item"><slot name="avatar" /><slot /><slot name="side" /></div>',
            },
            UiAvatar: { template: '<div class="ui-avatar"><slot /></div>' },
            UiIcon: { template: '<i class="ui-icon" />' },
            UiTooltip: {
              template:
                '<span class="ui-tooltip"><slot /><slot name="content" /></span>',
            },
            UiBadge: { template: '<span class="ui-badge"><slot /></span>' },
            UiSlider: { template: '<div class="ui-slider" />' },
            UiChip: { template: '<div class="ui-chip"><slot /></div>' },
          },
        },
      })

      const stampBtn = wrapper.find('.chat-stamp-btn')
      expect(stampBtn.exists()).toBe(true)
      expect(stampBtn.attributes('data-no-caps')).toBe('true')
      const multSpan = stampBtn.find('[data-testid="stamp-pill-multiple"]')
      expect(multSpan.exists()).toBe(true)
      expect(multSpan.text()).toMatch(/^≈46\.8438×$/)

      wrapper.unmount()
    })
  })

  describe('4. Dark-Mode Alerts, Contrast, Sidebar Clipping & Mobile Address Truncation (#2163)', () => {
    const lightScss = fs.readFileSync(
      path.resolve(__dirname, 'light-mode.scss'),
      'utf8',
    )
    const darkScss = fs.readFileSync(
      path.resolve(__dirname, 'dark-mode.scss'),
      'utf8',
    )

    it('defines theme-aware semantic alert tokens in light and dark mode and banner utilities in app.scss', () => {
      for (const css of [lightScss, darkScss]) {
        expect(css).toContain('--q-alert-warning-bg:')
        expect(css).toContain('--q-alert-warning-text:')
        expect(css).toContain('--q-alert-error-bg:')
        expect(css).toContain('--q-alert-error-text:')
        expect(css).toContain('--q-alert-neutral-bg:')
        expect(css).toContain('--q-alert-neutral-text:')
      }
      expect(appScss).toContain('.app-banner--warning')
      expect(appScss).toContain('.app-banner--error')
      expect(appScss).toContain('.app-banner--neutral')
      expect(appScss).toMatch(
        /\.q-icon\s*>\s*svg\s*\{[\s\S]*?fill:\s*currentColor/,
      )
    })

    it('uses theme-aware alert banners instead of hardcoded light surfaces in wallet, sidebar notice, and send views', () => {
      const checkedFiles = [
        'pages/Wallet.vue',
        'pages/Send.vue',
        'pages/SendContact.vue',
        'components/OwnProfileUncheckedNotice.vue',
        'components/wallet/EarlierWalletStateNotice.vue',
      ]
      for (const rel of checkedFiles) {
        const content = fs.readFileSync(path.join(APP_SRC_DIR, rel), 'utf8')
        expect(content).not.toMatch(/\bbg-(?:amber|orange|red)-1\b/)
        expect(content).toMatch(
          /(?:\bapp-banner--(?:warning|error|neutral)\b|<UiBanner\b[\s\S]*?tone="(?:warning|error|neutral)")/,
        )
      }
    })

    it('uses theme-aware icon fill on DappBridge header and primary-text tokens on selected/pill dark-mode labels', () => {
      const dappBridge = fs.readFileSync(
        path.join(APP_SRC_DIR, 'pages/DappBridge.vue'),
        'utf8',
      )
      expect(dappBridge).toContain('dapp-bridge-header-icon')
      expect(dappBridge).toContain('--q-theme-header-text')
      expect(dappBridge).toContain('fill: currentColor')

      const walletPanel = fs.readFileSync(
        path.join(APP_SRC_DIR, 'components/panels/WalletPanel.vue'),
        'utf8',
      )
      expect(walletPanel).toMatch(
        /\.active-chat-list-item[\s\S]*?\{[\s\S]*?color:\s*var\(--q-color-text\)[\s\S]*?box-shadow:\s*inset\s+-3px\s+0\s+0\s+0\s+var\(--q-primary/,
      )

      const chatList = fs.readFileSync(
        path.join(APP_SRC_DIR, 'components/chat/ChatList.vue'),
        'utf8',
      )
      expect(chatList).toMatch(
        /\.screener-chip--tollbooth\s*\{[\s\S]*?color:\s*var\(--q-theme-primary-text,\s*var\(--q-primary/,
      )
      expect(chatList).toMatch(
        /\.active-chat-list-item\s*\{[\s\S]*?box-shadow:\s*inset\s+-3px\s+0\s+0\s+0\s+var\(--q-primary/,
      )

      const chatListItem = fs.readFileSync(
        path.join(APP_SRC_DIR, 'components/chat/ChatListItem.vue'),
        'utf8',
      )
      expect(chatListItem).toMatch(
        /\.chat-list-row\.ui-list-item--active\s*\{[\s\S]*?box-shadow:\s*inset\s+-3px\s+0\s+0\s+0\s+var\(--q-primary/,
      )

      const leftDrawer = fs.readFileSync(
        path.join(APP_SRC_DIR, 'components/panels/LeftDrawer.vue'),
        'utf8',
      )
      expect(leftDrawer).toMatch(
        /\.active-topic-item\s*\{[\s\S]*?color:\s*var\(--q-color-text\)[\s\S]*?box-shadow:\s*inset\s+-3px\s+0\s+0\s+0\s+var\(--q-primary/,
      )

      const settingsPage = fs.readFileSync(
        path.join(APP_SRC_DIR, 'pages/Settings.vue'),
        'utf8',
      )
      expect(settingsPage).toMatch(
        /\.settings-group\s*:deep\(\.settings-row--active\)\s*\{[\s\S]*?color:\s*var\(--q-color-text\)[\s\S]*?box-shadow:\s*inset\s+-3px\s+0\s+0\s+0\s+var\(--q-primary/,
      )

      const uiOverlays = fs.readFileSync(
        path.join(APP_SRC_DIR, 'components/ui/ui-overlays.scss'),
        'utf8',
      )
      expect(uiOverlays).toMatch(
        /\.ui-tabs--vertical\s*\{[\s\S]*?&::after\s*\{[\s\S]*?right:\s*0;[\s\S]*?width:\s*3px;/,
      )
    })

    it('prevents vertical clipping on 2-line wallet sidebar rows and adds ellipsis/gap on mobile receive address', () => {
      const walletPanel = fs.readFileSync(
        path.join(APP_SRC_DIR, 'components/panels/WalletPanel.vue'),
        'utf8',
      )
      expect(walletPanel).toMatch(
        /\.wallet-list-item\s*\{[\s\S]*?height:\s*auto/,
      )
      expect(walletPanel).not.toMatch(
        /\.wallet-list-item\s*\{[^}]*(?:^|[\s;])height:\s*(?:56|64)px/,
      )
      expect(walletPanel).toMatch(
        /\.wallet-row-balance\s*\{[\s\S]*?display:\s*flex[\s\S]*?overflow:\s*visible/,
      )
      expect(walletPanel).toContain('wallet-row-balance-text ellipsis')

      const walletPage = fs.readFileSync(
        path.join(APP_SRC_DIR, 'pages/Wallet.vue'),
        'utf8',
      )
      expect(walletPage).toContain('wallet-receive-address-input')
      expect(walletPage).toMatch(
        /\.wallet-receive-address-input\s*:deep\(\.q-field__native\)\s*\{[\s\S]*?min-width:\s*0[\s\S]*?overflow:\s*hidden[\s\S]*?text-overflow:\s*ellipsis/,
      )
      expect(walletPage).toMatch(
        /\.wallet-receive-address-input\s*:deep\(\.q-field__control\)\s*\{[\s\S]*?gap:\s*8px/,
      )
    })
  })
})
