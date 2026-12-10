/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://app.rapture.im/"}
 */

import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { OpenHandleError, normalizeOpenHandle } from '@frank/cashweb/directory'
import HandleInvite, {
  resolveDefaultBrandHandleDomain,
  type HandleInviteResolver,
} from './HandleInvite.vue'
import { createRoutes } from '../router/routes'
import enUS from '../i18n/en-us'

const mockAccountStatus: {
  status: string
  account: { displayName?: string; descriptor?: string } | null
} = {
  status: 'fresh',
  account: null,
}

jest.mock('src/accounts/session', () => ({
  get accountStatus() {
    return mockAccountStatus
  },
  accountSession: { initialize: jest.fn(async () => undefined) },
}))

const mockPush = jest.fn(async () => undefined)
const mockReplace = jest.fn(async () => undefined)
const mockRoute = reactive<{
  path: string
  fullPath: string
  params: Record<string, string>
  query: Record<string, string>
}>({
  path: '/@alice',
  fullPath: '/@alice',
  params: { handle: 'alice' },
  query: {},
})

jest.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}))

const mockFetchContactProfile = jest.fn()
jest.mock('src/utils/directory-peer', () => ({
  fetchContactProfile: (...args: unknown[]) => mockFetchContactProfile(...args),
}))

function translator(messages: unknown) {
  return (key: string, params?: Record<string, unknown>) => {
    let value: unknown = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages)
    if (typeof value === 'string' && params) {
      for (const [k, v] of Object.entries(params)) {
        value = value.replace(`{${k}}`, String(v))
      }
    }
    return typeof value === 'string' ? value : key
  }
}

jest.mock('src/composables/useTranslate', () => ({
  useTranslate: () => translator(enUS),
}))

const ALICE_ADDRESS = '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3'

function buildOpenHandleResolution(handleInput: string) {
  const handle = normalizeOpenHandle(handleInput)
  return {
    handle,
    discovery: {
      version: 1 as const,
      domain: handle.domain,
      source: 'well-known-handle' as const,
      positiveOpenHandle: true,
      relay: 'https://relay.rapture.im',
    },
    record: {
      version: 1 as const,
      handle: handle.handle,
      seq: 1,
      updated_at: '2026-12-10T00:00:00Z',
      identity: {
        alg: 'secp256k1-schnorr-bip340' as const,
        pubkey: '11'.repeat(32),
      },
      payments: {
        'monad-testnet': {
          address: ALICE_ADDRESS,
        },
      },
      messaging: {
        cashweb: {
          relay: 'https://relay.rapture.im',
          encryption_pubkey: '02' + '22'.repeat(32),
        },
      },
      signature: '33'.repeat(64),
    },
  }
}

describe('HandleInvite (/u/:handle & /@:handle — Wave 2 C10)', () => {
  const prevBrand = process.env.APP_BRAND

  beforeEach(() => {
    process.env.APP_BRAND = 'rapture'
    jest.clearAllMocks()
    mockAccountStatus.status = 'fresh'
    mockAccountStatus.account = null
    mockRoute.path = '/@alice'
    mockRoute.fullPath = '/@alice'
    mockRoute.params = { handle: 'alice' }
    mockFetchContactProfile.mockResolvedValue({
      name: 'Alice',
      bio: 'Building on Rapture',
      avatar: 'https://rapture.im/alice.png',
    })
  })

  afterEach(() => {
    if (prevBrand === undefined) {
      delete process.env.APP_BRAND
    } else {
      process.env.APP_BRAND = prevBrand
    }
  })

  const mountPage = (openHandleResolver?: HandleInviteResolver) =>
    mount(HandleInvite, {
      props: {
        ...(openHandleResolver ? { openHandleResolver } : {}),
      },
      global: {
        mocks: {
          $t: translator(enUS),
        },
        stubs: {
          UiHeader: { template: '<header><slot /></header>' },
          UiToolbar: { template: '<div><slot /></div>' },
          UiPageContainer: { template: '<main><slot /></main>' },
          UiPage: { template: '<div><slot /></div>' },
          UiCard: { template: '<div><slot /></div>' },
          UiCardSection: { template: '<div><slot /></div>' },
          UiBadge: { template: '<span><slot /></span>' },
          UiBanner: { template: '<div><slot /></div>' },
          UiAvatar: { template: '<div><slot /></div>' },
          UiIcon: { template: '<i />' },
          UiSkeleton: { template: '<div />' },
          UiButton: {
            props: ['label', 'disable'],
            template:
              '<button :disabled="disable" :label="label">{{ label }}<slot /></button>',
          },
        },
      },
    })

  it('registers /u/:handle and /@:handle routes in createRoutes()', () => {
    const root = createRoutes()[0]
    const childPaths = (root?.children ?? []).map(r => r.path)
    expect(childPaths).toContain('u/:handle([^/]+)')
    expect(childPaths).toContain('@:handle([^/]+)')
  })

  it('derives rapture.im as the default brand handle domain under APP_BRAND=rapture', () => {
    expect(resolveDefaultBrandHandleDomain()).toBe('rapture.im')
  })

  it('resolves bare /@alice via open-handle/1, shows profile preview card, and routes new user to /onboard', async () => {
    const resolver = jest.fn(async (input: string) =>
      buildOpenHandleResolution(input),
    )
    const wrapper = mountPage(resolver)
    await flushPromises()

    expect(resolver).toHaveBeenCalledWith('alice@rapture.im')
    expect(wrapper.get('[data-test="handle-invite-heading"]').text()).toBe(
      'Chat with Alice (alice@rapture.im)',
    )
    expect(wrapper.get('[data-test="handle-invite-handle"]').text()).toBe(
      'alice@rapture.im',
    )
    expect(wrapper.get('[data-test="handle-invite-bio"]').text()).toBe(
      'Building on Rapture',
    )
    expect(wrapper.get('[data-test="handle-invite-address"]').text()).toBe(
      ALICE_ADDRESS,
    )

    const btn = wrapper.get('[data-test="handle-invite-continue-btn"]')
    expect(btn.text()).toContain(enUS.onboard.createAccountAndOpenChat)

    await btn.trigger('click')
    expect(mockReplace).toHaveBeenCalledWith({
      path: '/onboard',
      query: {
        peer: ALICE_ADDRESS,
        peerName: 'Alice',
        relay: 'https://relay.rapture.im',
      },
    })
    wrapper.unmount()
  })

  it('routes signed-in users straight to /chat/<address> on 1-tap click', async () => {
    mockAccountStatus.status = 'ready'
    mockAccountStatus.account = { displayName: 'Bob' }
    mockRoute.path = '/u/alice@rapture.im'
    mockRoute.params = { handle: 'alice@rapture.im' }

    const resolver = jest.fn(async (input: string) =>
      buildOpenHandleResolution(input),
    )
    const wrapper = mountPage(resolver)
    await flushPromises()

    expect(resolver).toHaveBeenCalledWith('alice@rapture.im')
    expect(
      wrapper.get('[data-test="handle-invite-signed-in"]').text(),
    ).toContain('Bob')

    const btn = wrapper.get('[data-test="handle-invite-continue-btn"]')
    expect(btn.text()).toContain(enUS.newContactDialog.startConversationBtn)

    await btn.trigger('click')
    expect(mockReplace).toHaveBeenCalledWith(`/chat/${ALICE_ADDRESS}`)
    wrapper.unmount()
  })

  it('fails closed on KEY_CHANGED and HANDLE_REVOKED security errors from @givelotus/open-handle', async () => {
    const keyChangedResolver = jest.fn(async () => {
      throw new OpenHandleError('KEY_CHANGED', 'Identity key changed')
    })
    const w1 = mountPage(keyChangedResolver)
    await flushPromises()
    expect(w1.get('[data-test="handle-invite-error"]').text()).toBe(
      enUS.newContactDialog.lookup['key-changed'],
    )
    expect(w1.find('[data-test="handle-invite-continue-btn"]').exists()).toBe(
      false,
    )
    w1.unmount()

    const revokedResolver = jest.fn(async () => {
      throw new OpenHandleError('HANDLE_REVOKED', 'Handle revoked')
    })
    const w2 = mountPage(revokedResolver)
    await flushPromises()
    expect(w2.get('[data-test="handle-invite-error"]').text()).toBe(
      enUS.newContactDialog.lookup['handle-revoked'],
    )
    expect(w2.find('[data-test="handle-invite-continue-btn"]').exists()).toBe(
      false,
    )
    w2.unmount()
  })
})
