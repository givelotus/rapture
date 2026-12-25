/** @jest-environment jsdom */
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import Panel from './WalletPanel.vue'
import en from '../../i18n/en-us'
import {
  clearAccountBackedUp,
  markAccountBackedUp,
} from '../../accounts/backup-status'

const t = (key: string) =>
  key.split('.').reduce((v: any, p) => v?.[p], en) ?? key

const mockRouterPush = jest.fn()
const mockRouterReplace = jest.fn()

jest.mock('vue-router', () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
    currentRoute: { value: { path: '/wallet' } },
  }),
  useRoute: () => ({ path: '/wallet', query: {} }),
}))

jest.mock('../../composables/useBalance', () => ({
  useBalance: () => ({
    loaded: ref(true),
    hasError: ref(false),
    formattedBalance: ref('10 MON'),
    balance: ref(10n),
    refresh: jest.fn(),
  }),
}))

// Backup navigation does not need balance readers or RPC polling.
jest.mock('../../composables/useChainBalance', () => ({
  useMultichainBalance: () => ({
    getTokenObservation: () => undefined,
    monad: jest.requireMock('../../composables/useBalance').useBalance(),
    getPresentation: () => ({ status: 'loading' }),
    getRawBalance: () => null,
    getTokens: () => [],
  }),
}))

jest.mock('../../accounts/session', () => ({
  accountSession: {
    getChainAddress: jest.fn(async () => '0x0'),
  },
  accountStatus: {
    status: 'ready',
    revision: 1,
    account: { receipt: { context: { accountId: 'acc-1' } } },
  },
}))

function render() {
  return mount(Panel, {
    global: {
      mocks: {
        $t: t,
        $router: {
          push: mockRouterPush,
          replace: mockRouterReplace,
          currentRoute: { value: { path: '/wallet' } },
        },
      },
      stubs: {
        UiScrollArea: { template: '<div><slot /></div>' },
        UiList: { template: '<div><slot /></div>' },
        UiListItem: {
          template:
            '<div><slot name="avatar" /><slot /><slot name="side" /></div>',
        },
        UiSeparator: { template: '<hr />' },
        UiIcon: true,
        UiBadge: true,
        RenameWalletDialog: true,
        MailboxStatusIndicator: true,
      },
    },
  })
}

describe('WalletPanel Backup Account (Codex32) (Issue #848, #1042)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    clearAccountBackedUp()
  })

  test('keeps the complete accessible backup row in a footer outside the scrolling wallets', () => {
    const view = render()
    const btn = view.find('[data-test="backup-codex32-button"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('Backup account')
    const footer = view.get('[data-test="wallet-backup-footer"]')
    const scroll = view.get('[data-test="wallet-list-scroll"]')
    expect(footer.element.contains(btn.element)).toBe(true)
    expect(scroll.element.contains(footer.element)).toBe(false)
    expect(footer.element.parentElement).toBe(scroll.element.parentElement)
    // Native button semantics provide Enter/Space activation and a single keyboard stop.
    expect(btn.element.tagName).toBe('BUTTON')
    expect(btn.attributes('type')).toBe('button')
    expect((btn.element as HTMLButtonElement).tabIndex).toBe(0)
    expect(btn.findAll('button, a, [tabindex]')).toHaveLength(0)
  })

  test('clicking Backup button navigates to /backup instead of opening a dialog', async () => {
    const view = render()
    expect(view.find('[data-test="backup-codex32-dialog"]').exists()).toBe(
      false,
    )

    await view.find('[data-test="backup-codex32-button"]').trigger('click')
    await flushPromises()

    expect(mockRouterPush).toHaveBeenCalledWith('/backup')
    expect(view.find('[data-test="backup-codex32-dialog"]').exists()).toBe(
      false,
    )
  })

  test('hides the backup footer reactively once the account is backed up', async () => {
    const view = render()
    expect(view.find('[data-test="wallet-backup-footer"]').exists()).toBe(true)
    expect(view.find('[data-test="backup-codex32-button"]').exists()).toBe(true)

    markAccountBackedUp('acc-1')
    await nextTick()

    expect(view.find('[data-test="wallet-backup-footer"]').exists()).toBe(false)
    expect(view.find('[data-test="backup-codex32-button"]').exists()).toBe(
      false,
    )

    clearAccountBackedUp('acc-1')
    await nextTick()

    expect(view.find('[data-test="wallet-backup-footer"]').exists()).toBe(true)
    view.unmount()
  })
})
