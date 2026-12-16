/** @jest-environment jsdom */

import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'

import ContactsPanel from './ContactsPanel.vue'
import { useCuratedContactDiscovery } from '../../composables/useCuratedContactDiscovery'
import { currentStampCurrency } from '../../composables/useStampCurrency'
import { confirmedRelayUsernameOf } from '../../utils/contact-username'

const mockPush = jest.fn()
const mockReplace = jest.fn()
jest.mock('vue-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    currentRoute: { value: { path: '/forum' } },
  }),
}))

const mockDeleteContact = jest.fn(async () => undefined)
const mockAddContact = jest.fn()
const mockCuratedDefaults = ref<
  { address: string; name: string; username?: string }[]
>([])
const mockFetchCuratedDefaultContacts = jest.fn()
const mockRelayAcceptedPaymentNetworks = jest.fn()
let mockRelayBaseUrl = 'https://relay.test'
const mockRelayListeners = new Set<() => void>()

function changeRelay(relayBaseUrl: string) {
  mockRelayBaseUrl = relayBaseUrl
  for (const listener of mockRelayListeners) listener()
}

jest.mock('../../accounts/session', () => {
  const accountStatus = jest
    .requireActual('vue')
    .reactive({ status: 'ready', revision: 1 })
  return { accountStatus, accountSession: { state: accountStatus } }
})
jest.mock('../../accounts/base-wallet', () => ({ MAIN_WALLET_CHAIN: null }))
jest.mock('../../accounts/relay-wallet-route', () => ({
  ...jest.requireActual('../../accounts/relay-wallet-route'),
  relayAcceptedPaymentNetworks: () => mockRelayAcceptedPaymentNetworks(),
}))
jest.mock('../../accounts/lotus-payments', () => ({
  ...jest.requireActual('../../accounts/lotus-payments'),
  readLotusStampBalanceAtomic: async () => 0n,
}))
const mockContacts = ref<Record<string, any>>({
  '0x1111111111111111111111111111111111111111': {
    profile: { name: 'Alice', avatar: 'alice.png' },
  },
  '0x2222222222222222222222222222222222222222': {
    profile: { name: 'Bob', avatar: 'bob.png' },
  },
})

const mockSearchMonadProfiles = jest.fn()
const mockDecodeProfileBytes = jest.fn()
jest.mock('@frank/wallet/evm-identity', () => ({
  searchMonadProfiles: (...args: any[]) => mockSearchMonadProfiles(...args),
  decodeProfileBytes: (...args: any[]) => mockDecodeProfileBytes(...args),
  fetchCuratedDefaultContacts: (...args: unknown[]) =>
    mockFetchCuratedDefaultContacts(...args),
}))

let mockOwnAddress: string | null = null
jest.mock('src/utils/own-address', () => ({
  isOwnAddress: jest.fn(async () => false),
  sameCanonicalAddress: jest.requireActual('src/utils/own-address')
    .sameCanonicalAddress,
  useReactiveOwnCanonicalAddress: () =>
    jest.requireActual('vue').ref(mockOwnAddress),
}))

const mockSearchUsernames = jest.fn(async (..._args: any[]) => [] as any[])
const mockUsernamesOfAddresses = jest.fn(async (..._args: any[]) => [] as any[])
jest.mock('@frank/cashweb/relay/username-client', () => ({
  searchUsernames: (...args: any[]) => mockSearchUsernames(...args),
  usernamesOfAddresses: (...args: any[]) => mockUsernamesOfAddresses(...args),
}))

jest.mock('pinia', () => ({
  storeToRefs: () => ({
    getContacts: mockContacts,
  }),
}))

const mockRefresh = jest.fn()
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({
    getContacts: mockContacts,
    deleteContact: mockDeleteContact,
    addContact: mockAddContact,
    isContact: (addr: string) => Boolean(mockContacts.value[addr]),
    refresh: mockRefresh,
    get curatedDefaults() {
      return mockCuratedDefaults.value
    },
    clearCuratedDefaults: () => {
      mockCuratedDefaults.value = []
    },
    replaceCuratedDefaults: (entries: typeof mockCuratedDefaults.value) => {
      mockCuratedDefaults.value = entries
    },
  }),
  pendingRelayData: {
    profile: { name: 'Loading...', bio: '', avatar: null, pubKey: null },
  },
}))

jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    parseAddress: (addr: string) => addr,
    formatAddress: (addr: string) => addr,
    chainIdentifier: 'monad-testnet',
  },
  loadMonadChainConfigFromEnv: () => ({ relayBaseUrl: mockRelayBaseUrl }),
  onCustomRelayChange: (listener: () => void) => {
    mockRelayListeners.add(listener)
    return () => {
      mockRelayListeners.delete(listener)
    }
  },
}))

jest.mock('src/utils/avatar', () => ({
  profileAvatar: (avatar: string | undefined) => avatar ?? 'avatar.png',
}))

const passthrough = defineComponent({
  setup(_props, { slots }) {
    return () => h('div', slots.default?.())
  },
})

describe('ContactsPanel navigation', () => {
  const wrappers: ReturnType<typeof mount>[] = []

  beforeEach(() => {
    jest.clearAllMocks()
    mockCuratedDefaults.value = []
    mockRelayBaseUrl = 'https://relay.test'
  })

  afterEach(() => {
    // Unmount while the timer implementation that created each debounce is active.
    for (const wrapper of wrappers.splice(0)) wrapper.unmount()
    jest.useRealTimers()
  })

  function mountPanel(width = 1024) {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: width,
    })
    const wrapper = mount(ContactsPanel, {
      global: {
        stubs: {
          UiMenu: defineComponent({
            name: 'UiMenu',
            setup(_props, { slots }) {
              return () =>
                h('div', [
                  slots.trigger?.(),
                  slots.default?.({ close: () => undefined }),
                ])
            },
          }),
          UiInput: defineComponent({
            name: 'UiInput',
            props: ['modelValue'],
            emits: ['update:modelValue'],
            setup(props, { emit }) {
              return () =>
                h('input', {
                  value: props.modelValue,
                  onInput: (e: any) =>
                    emit('update:modelValue', e.target.value),
                })
            },
          }),
          UiButton: defineComponent({
            name: 'UiButton',
            props: {
              label: { type: String, default: '' },
              icon: { type: String, default: '' },
              ariaLabel: { type: String, default: '' },
            },
            emits: ['click'],
            setup(props, { emit, slots }) {
              return () =>
                h(
                  'button',
                  {
                    'data-icon': props.icon,
                    'onClick': (e: MouseEvent) => emit('click', e),
                  },
                  slots.default?.() ?? props.label,
                )
            },
          }),
        },
        components: {
          QScrollArea: passthrough,
          QList: passthrough,
          QItem: passthrough,
          QItemSection: passthrough,
          QItemLabel: passthrough,
          QSeparator: passthrough,
          QSpace: passthrough,
          QAvatar: passthrough,
          QMenu: passthrough,
          QDialog: passthrough,
          QCard: passthrough,
          QCardSection: passthrough,
          QCardActions: passthrough,
          QInput: passthrough,
          QIcon: passthrough,
          QBadge: defineComponent({
            props: ['label'],
            setup(props, { slots }) {
              return () => h('span', props.label || slots.default?.())
            },
          }),
          QSpinner: passthrough,
          QBtn: defineComponent({
            props: {
              label: { type: String, default: '' },
              icon: { type: String, default: '' },
              ariaLabel: { type: String, default: '' },
            },
            emits: ['click'],
            setup(props, { emit, slots }) {
              return () =>
                h(
                  'button',
                  {
                    'data-icon': props.icon,
                    'onClick': (e: MouseEvent) => emit('click', e),
                  },
                  slots.default?.() ?? props.label,
                )
            },
          }),
        },
        directives: {
          'ripple': () => undefined,
          'close-popup': () => undefined,
        },
        mocks: {
          $t: (k: string) => k,
        },
      },
    })
    wrappers.push(wrapper)
    return wrapper
  }

  it('uses the shared stamp network and ignores an older official list after a switch', async () => {
    const lotusBot = { address: '0x' + '44'.repeat(20), name: 'Testnet Bot' }
    const regtestBot = { address: '0x' + '55'.repeat(20), name: 'Regtest Bot' }
    const aliceAddress = '0x' + '11'.repeat(20)
    const saved = mockContacts.value
    mockContacts.value = {
      ...saved,
      [aliceAddress]: {
        profile: { name: 'Alice', username: 'alice_previous' },
      },
    }
    let finishOldRequest!: (entries: typeof mockCuratedDefaults.value) => void
    const oldRequest = new Promise<typeof mockCuratedDefaults.value>(
      resolve => {
        finishOldRequest = resolve
      },
    )
    mockRelayAcceptedPaymentNetworks.mockResolvedValue(['lotus-testnet'])
    mockFetchCuratedDefaultContacts.mockImplementation(({ paymentNetwork }) =>
      paymentNetwork === 'lotus-testnet'
        ? oldRequest
        : Promise.resolve([regtestBot]),
    )
    mockUsernamesOfAddresses.mockResolvedValueOnce([
      {
        address: regtestBot.address,
        username: 'regtestbot',
        profile: new Uint8Array([1]),
      },
    ])
    mockDecodeProfileBytes.mockReturnValueOnce({
      name: 'Regtest Bot',
      username: 'self-claimed',
      bio: 'A bot for the local chain',
    })
    const runtime = mount(
      defineComponent({
        setup() {
          useCuratedContactDiscovery(() => false)
          return () => null
        },
      }),
    )
    try {
      const panel = mountPanel()
      await flushPromises()
      expect(mockFetchCuratedDefaultContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          relayBaseUrl: 'https://relay.test',
          paymentNetwork: 'lotus-testnet',
        }),
      )
      const oldScope = mockFetchCuratedDefaultContacts.mock.calls[0][0]
      mockRelayAcceptedPaymentNetworks.mockResolvedValue(['lotus-regtest'])
      changeRelay('https://regtest-relay.test')
      expect(oldScope.signal.aborted).toBe(true)
      await flushPromises()
      expect(currentStampCurrency().chainIdentifier).toBe('lotus-regtest')
      expect(mockFetchCuratedDefaultContacts).toHaveBeenLastCalledWith(
        expect.objectContaining({
          relayBaseUrl: 'https://regtest-relay.test',
          paymentNetwork: 'lotus-regtest',
        }),
      )
      const official = () => panel.get('[data-official-suggestion]')
      expect(official().text()).toContain('Regtest Bot')
      expect(official().text()).toContain('regtestbot')
      expect(official().text()).not.toContain('0x5555')
      expect(mockCuratedDefaults.value[0]).toMatchObject({
        username: 'regtestbot',
        profile: { name: 'Regtest Bot', bio: 'A bot for the local chain' },
      })
      const alice = panel.get('[data-test="contact-list-row"]')
      expect(alice.text()).toContain('Alice')
      expect(alice.text()).toContain('@alice_previous')
      expect(alice.find('[data-test="username-handle"]').exists()).toBe(false)
      expect(mockAddContact).not.toHaveBeenCalled()

      finishOldRequest([lotusBot])
      await flushPromises()
      expect(panel.text()).not.toContain('Testnet Bot')
      expect(panel.findAll('[data-official-suggestion]')).toHaveLength(1)
      expect(official().text()).toContain('Regtest Bot')
    } finally {
      runtime.unmount()
      mockRelayBaseUrl = 'https://relay.test'
      mockContacts.value = saved
    }
  })

  it('shows validated recommendations immediately and applies the username lookup deadline', async () => {
    const bot = { address: '0x' + '44'.repeat(20), name: 'Testnet Bot' }
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
    const originalFetch = globalThis.fetch
    let requestSignal: AbortSignal | null | undefined
    globalThis.fetch = jest.fn((_url, init) => {
      requestSignal = init?.signal
      return new Promise((_, reject) => {
        requestSignal?.addEventListener('abort', () =>
          reject(requestSignal?.reason),
        )
      })
    })
    mockRelayAcceptedPaymentNetworks.mockResolvedValue(['lotus-testnet'])
    mockFetchCuratedDefaultContacts.mockResolvedValueOnce([bot])
    mockUsernamesOfAddresses.mockImplementationOnce(
      jest.requireActual('@frank/cashweb/relay/username-client')
        .usernamesOfAddresses,
    )
    const runtime = mount(
      defineComponent({
        setup() {
          useCuratedContactDiscovery(() => false)
          return () => null
        },
      }),
    )
    try {
      const panel = mountPanel()
      await flushPromises()
      expect(panel.get('[data-official-suggestion]').text()).toContain(bot.name)
      expect(requestSignal?.aborted).toBe(false)
      jest.advanceTimersByTime(30_000)
      await flushPromises()
      expect(requestSignal?.aborted).toBe(true)
      expect(panel.get('[data-official-suggestion]').text()).toContain(bot.name)
    } finally {
      runtime.unmount()
      globalThis.fetch = originalFetch
    }
  })

  it('with no contacts, says how to add one (there is no drawer above on a phone)', async () => {
    const saved = mockContacts.value
    mockContacts.value = {}
    try {
      const wrapper = mountPanel(390)
      await flushPromises()
      expect(wrapper.text()).toContain('contactBookDialog.empty')
      expect(wrapper.text()).not.toContain('chatList.noContactMessage')
    } finally {
      mockContacts.value = saved
    }
  })

  it('never lists the account itself as a contact', async () => {
    mockOwnAddress = '0x1111111111111111111111111111111111111111'
    try {
      const wrapper = mountPanel()
      await flushPromises()
      const rows = wrapper.findAll('[data-test="contact-list-row"]')
      expect(rows.length).toBe(1)
      expect(rows[0].text()).not.toContain('0x1111')
    } finally {
      mockOwnAddress = null
    }
  })

  it('clicking a contact row opens the contact profile instead of chat directly', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const rows = wrapper.findAll('[data-test="contact-list-row"]')
    expect(rows.length).toBe(2)

    await rows[0].trigger('click')
    expect(mockPush).toHaveBeenCalledWith(
      '/chat/0x1111111111111111111111111111111111111111?info=true',
    )
  })

  it('emits closeDrawer when clicking a contact on a narrow viewport', async () => {
    const wrapper = mountPanel(500)
    await flushPromises()

    const rows = wrapper.findAll('[data-test="contact-list-row"]')
    await rows[0].trigger('click')

    expect(wrapper.emitted('closeDrawer')).toBeTruthy()
  })

  it('does not emit closeDrawer when clicking a contact on a desktop viewport', async () => {
    const wrapper = mountPanel(1024)
    await flushPromises()

    const rows = wrapper.findAll('[data-test="contact-list-row"]')
    await rows[0].trigger('click')

    expect(wrapper.emitted('closeDrawer')).toBeFalsy()
  })

  it('clicking the chat icon button opens chat directly', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const chatButtons = wrapper.findAll('button[data-icon="chat"]')
    expect(chatButtons.length).toBe(2)

    await chatButtons[0].trigger('click')
    expect(mockPush).toHaveBeenCalledWith(
      '/chat/0x1111111111111111111111111111111111111111',
    )
  })

  it('keeps Message primary and offers deletion only through the labelled overflow confirmation', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const row = wrapper.get('[data-test="contact-list-row"]')
    expect(row.find('button[data-icon="chat"]').exists()).toBe(true)
    expect(row.find('button[data-icon="delete"]').exists()).toBe(false)
    const overflow = row.get('[data-test="contact-actions"]')
    expect(overflow.attributes('aria-haspopup')).toBe('menu')
    await overflow.trigger('click')
    expect(mockPush).not.toHaveBeenCalled()
    expect(mockDeleteContact).not.toHaveBeenCalled()
    await row.get('[data-test="contact-delete-menu"]').trigger('click')
    expect(mockDeleteContact).not.toHaveBeenCalled()
    await wrapper.get('[data-test="delete-contact-confirm"]').trigger('click')
    await flushPromises()
    expect(mockDeleteContact).toHaveBeenCalledWith(
      '0x1111111111111111111111111111111111111111',
    )
  })

  it('cancels overflow deletion without changing the contact or navigating', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.get('[data-test="contact-delete-menu"]').trigger('click')
    await wrapper.get('[data-test="delete-contact-cancel"]').trigger('click')
    expect(mockDeleteContact).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="delete-contact-dialog"]').exists()).toBe(
      false,
    )
  })

  it('clicking My QR button opens IdentityQrDialog', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const qrBtn = wrapper.find('[data-test="panel-my-qr"]')
    expect(qrBtn.exists()).toBe(true)

    expect((wrapper.vm as any).showMyQrDialog).toBe(false)
    await qrBtn.trigger('click')
    expect((wrapper.vm as any).showMyQrDialog).toBe(true)
  })

  it('the clear button (which sets the box to null) brings the whole list back without an error', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.find('input').setValue('ali')
    await flushPromises()
    expect(wrapper.findAll('[data-test="contact-list-row"]')).toHaveLength(1)
    // What legacy UI's clearable control emits.
    wrapper
      .findComponent({ name: 'UiInput' })
      .vm.$emit('update:modelValue', null)
    await flushPromises()
    expect(wrapper.findAll('[data-test="contact-list-row"]')).toHaveLength(2)
  })

  it('finds a saved contact by its username, with or without the @', async () => {
    const saved = mockContacts.value
    mockContacts.value = {
      ...saved,
      '0x3333333333333333333333333333333333333333': {
        profile: { name: 'Carol Example', avatar: '', username: 'carol99' },
      },
    }
    try {
      const wrapper = mountPanel()
      await flushPromises()
      for (const typed of ['carol99', '@carol', 'CAROL99']) {
        await wrapper.find('input').setValue(typed)
        await flushPromises()
        const rows = wrapper.findAll('[data-test="contact-list-row"]')
        expect(rows).toHaveLength(1)
        expect(rows[0].text()).toContain('Carol Example')
      }
    } finally {
      mockContacts.value = saved
    }
  })

  it('displays compact address instead of Loading... when a contact is pending resolution and triggers refresh', async () => {
    mockContacts.value['0x3333333333333333333333333333333333333333'] = {
      profile: { name: 'Loading...', avatar: null },
    }
    const wrapper = mountPanel()
    await flushPromises()

    const text = wrapper.text()
    expect(text).not.toContain('Loading...')
    expect(text).toContain('0x3333...3333')
    expect(mockRefresh).toHaveBeenCalledWith(
      '0x3333333333333333333333333333333333333333',
    )

    delete mockContacts.value['0x3333333333333333333333333333333333333333']
  })

  describe('Network Directory Search', () => {
    beforeEach(() => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick'],
      })
      mockSearchUsernames.mockReset().mockResolvedValue([])
      mockSearchMonadProfiles.mockReset().mockResolvedValue([])
    })

    it('uses a changed or withdrawn Directory handle for the corresponding suggested contact', async () => {
      const address = '0x' + '8d'.repeat(20)
      mockCuratedDefaults.value = [
        { address, name: 'Alice Bot', username: 'alice_old' },
      ]
      mockSearchUsernames.mockResolvedValueOnce([
        { address, username: 'alice_current' },
      ])
      mockSearchMonadProfiles
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ address, rawBytes: new Uint8Array() }])
      mockUsernamesOfAddresses.mockResolvedValueOnce([])
      const wrapper = mountPanel()
      const row = () => wrapper.get('[data-official-suggestion]')
      const handle = () => row().find('[data-test="username-handle"]')
      expect(handle().text()).toBe('alice_old')

      await wrapper.get('input').setValue('al')
      jest.advanceTimersByTime(350)
      await flushPromises()
      expect(handle().text()).toBe('alice_current')

      await wrapper.get('input').setValue('ali')
      jest.advanceTimersByTime(350)
      await flushPromises()
      expect(handle().exists()).toBe(false)
      expect(row().text()).toContain('0x8d8d...8d8d')
    })

    it('clears a previously deduplicated directory entry when its relay changes', async () => {
      const first = { address: '0x' + '44'.repeat(20), username: 'alicebot' }
      const next = { address: '0x' + '55'.repeat(20), username: 'alicehelp' }
      mockCuratedDefaults.value = [{ ...first, name: 'Alice Bot' }]
      mockSearchMonadProfiles.mockResolvedValue([])
      mockSearchUsernames
        .mockResolvedValueOnce([first])
        .mockResolvedValueOnce([next])
      const wrapper = mountPanel()
      const results = () =>
        wrapper.findAll('[data-test="directory-search-result"]')
      await wrapper.get('input').setValue('ali')
      jest.advanceTimersByTime(350)
      await flushPromises()
      expect(wrapper.get('[data-official-suggestion]').text()).toContain(
        first.username,
      )
      expect(results()).toHaveLength(0)

      changeRelay('https://other-relay.test')
      mockCuratedDefaults.value = []
      await flushPromises()
      expect(wrapper.text()).not.toContain(first.username)
      expect(results()).toHaveLength(0)
      expect(wrapper.get('[data-test="contact-list-row"]').text()).toContain(
        'Alice',
      )

      jest.advanceTimersByTime(350)
      await flushPromises()
      expect(mockSearchUsernames).toHaveBeenLastCalledWith({
        relayBaseUrl: 'https://other-relay.test',
        prefix: 'ali',
        limit: 10,
      })
      expect(results().map(row => row.text())).toEqual([
        expect.stringContaining(next.username),
      ])
      expect(mockAddContact).not.toHaveBeenCalled()
    })

    it('ignores a late directory reply when the same query returns to the first relay', async () => {
      const first = { address: '0x' + '44'.repeat(20), username: 'aliceold' }
      const other = { address: '0x' + '55'.repeat(20), username: 'aliceother' }
      const latest = { address: '0x' + '66'.repeat(20), username: 'alicenew' }
      let finishFirst!: (users: (typeof first)[]) => void
      let finishLatest!: (users: (typeof latest)[]) => void
      mockSearchMonadProfiles.mockResolvedValue([])
      mockSearchUsernames
        .mockReturnValueOnce(
          new Promise(resolve => {
            finishFirst = resolve
          }),
        )
        .mockResolvedValueOnce([other])
        .mockReturnValueOnce(
          new Promise(resolve => {
            finishLatest = resolve
          }),
        )
      const wrapper = mountPanel()
      await wrapper.get('input').setValue('ali')
      jest.advanceTimersByTime(350)
      changeRelay('https://other-relay.test')
      jest.advanceTimersByTime(350)
      await flushPromises()
      expect(
        wrapper.get('[data-test="directory-search-result"]').text(),
      ).toContain(other.username)

      changeRelay('https://relay.test')
      jest.advanceTimersByTime(350)
      finishFirst([first])
      await flushPromises()
      expect(
        wrapper.find('[data-test="directory-search-result"]').exists(),
      ).toBe(false)
      expect(wrapper.text()).toContain('newContactDialog.loading')
      expect(wrapper.get('input').element.value).toBe('ali')

      finishLatest([latest])
      await flushPromises()
      expect(
        wrapper.get('[data-test="directory-search-result"]').text(),
      ).toContain(latest.username)
      expect(wrapper.text()).not.toContain('newContactDialog.loading')
    })
    it('searches the relay directory when input is >= 2 characters', async () => {
      mockSearchMonadProfiles.mockResolvedValueOnce([
        {
          address: '0x3333333333333333333333333333333333333333',
          rawBytes: new Uint8Array([1, 2, 3]),
        },
      ])
      mockDecodeProfileBytes.mockReturnValueOnce({
        name: 'Qwen Bot',
        avatar: 'qwen.png',
        bio: 'AI Assistant',
        bot: true,
      })

      const wrapper = mountPanel()
      await flushPromises()

      const input = wrapper.find('input')
      await input.setValue('qw')
      jest.advanceTimersByTime(350)
      await flushPromises()

      expect(mockSearchMonadProfiles).toHaveBeenCalledWith({
        relayBaseUrl: 'https://relay.test',
        prefix: 'qw',
        limit: 10,
      })

      const results = wrapper.findAll('[data-test="directory-search-result"]')
      expect(results.length).toBe(1)
      expect(results[0].text()).toContain('Qwen Bot')
      expect(results[0].text()).toContain('profile.badgeBot')
    })

    it('clicking a directory search result adds the contact and opens profile', async () => {
      mockSearchMonadProfiles.mockResolvedValueOnce([
        {
          address: '0x3333333333333333333333333333333333333333',
          rawBytes: new Uint8Array([1, 2, 3]),
        },
      ])
      mockDecodeProfileBytes.mockReturnValueOnce({
        name: 'Qwen Bot',
        avatar: 'qwen.png',
        bot: true,
      })

      const wrapper = mountPanel()
      await flushPromises()

      const input = wrapper.find('input')
      await input.setValue('qwen')
      jest.advanceTimersByTime(350)
      await flushPromises()

      const result = wrapper.find('[data-test="directory-search-result"]')
      await result.trigger('click')

      expect(mockAddContact).toHaveBeenCalledWith(
        expect.objectContaining({
          address: '0x3333333333333333333333333333333333333333',
          contact: expect.objectContaining({
            profile: expect.objectContaining({
              name: 'Qwen Bot',
              isBot: true,
            }),
          }),
        }),
      )
      expect(mockPush).toHaveBeenCalledWith(
        '/chat/0x3333333333333333333333333333333333333333?info=true',
      )
    })

    it('clicking chat button on directory search result adds contact and opens chat directly', async () => {
      mockSearchMonadProfiles.mockResolvedValueOnce([
        {
          address: '0x3333333333333333333333333333333333333333',
          rawBytes: new Uint8Array([1, 2, 3]),
        },
      ])
      mockDecodeProfileBytes.mockReturnValueOnce({
        name: 'Qwen Bot',
        avatar: 'qwen.png',
        bot: true,
      })

      const wrapper = mountPanel()
      await flushPromises()

      const input = wrapper.find('input')
      await input.setValue('qwen')
      jest.advanceTimersByTime(350)
      await flushPromises()

      const result = wrapper.find('[data-test="directory-search-result"]')
      const chatBtn = result.find('button[data-icon="chat"]')
      await chatBtn.trigger('click')

      expect(mockAddContact).toHaveBeenCalledWith(
        expect.objectContaining({
          address: '0x3333333333333333333333333333333333333333',
        }),
      )
      expect(mockPush).toHaveBeenCalledWith(
        '/chat/0x3333333333333333333333333333333333333333',
      )
    })

    it('finds accounts by username prefix and shows the handle', async () => {
      mockSearchMonadProfiles.mockResolvedValueOnce([])
      mockSearchUsernames.mockResolvedValueOnce([
        {
          username: 'charlie',
          address: '0x4444444444444444444444444444444444444444',
          subject: '02' + '44'.repeat(32),
        },
      ])

      const wrapper = mountPanel()
      await flushPromises()

      const input = wrapper.find('input')
      await input.setValue('@Cha')
      jest.advanceTimersByTime(350)
      await flushPromises()

      expect(mockSearchUsernames).toHaveBeenCalledWith({
        relayBaseUrl: 'https://relay.test',
        prefix: 'Cha',
        limit: 10,
      })

      const results = wrapper.findAll('[data-test="directory-search-result"]')
      expect(results.length).toBe(1)
      expect(results[0].find('[data-test="username-handle"]').text()).toBe(
        'charlie',
      )
      expect(confirmedRelayUsernameOf('0x' + '44'.repeat(20))).toBe('charlie')

      // Adding it pins the contact to the address the name resolved to.
      await results[0].find('button[data-icon="person_add"]').trigger('click')
      expect(mockAddContact).toHaveBeenCalledWith({
        address: '0x4444444444444444444444444444444444444444',
        contact: expect.objectContaining({
          profile: expect.objectContaining({
            username: 'charlie',
            addedByUsername: 'charlie',
          }),
        }),
      })
    })

    it('shows the handle the relay says an account holds, never the one its profile claims', async () => {
      const impostor = '0x5555555555555555555555555555555555555555'
      const real = '0x6666666666666666666666666666666666666666'
      // Both profiles are named "Qwen" and both claim the username "qwen" for themselves.
      mockSearchMonadProfiles.mockResolvedValueOnce([
        { address: impostor, rawBytes: new Uint8Array([1]) },
        { address: real, rawBytes: new Uint8Array([2]) },
      ])
      mockDecodeProfileBytes.mockReturnValue({ name: 'Qwen', username: 'qwen' })
      mockSearchUsernames.mockResolvedValueOnce([])
      // Only one of them holds a name on the relay.
      mockUsernamesOfAddresses.mockResolvedValueOnce([
        { username: 'qwen', address: real, subject: '02' + '66'.repeat(32) },
      ])

      const wrapper = mountPanel()
      await flushPromises()
      await wrapper.find('input').setValue('Qwe')
      jest.advanceTimersByTime(350)
      await flushPromises()

      expect(mockUsernamesOfAddresses).toHaveBeenCalledWith({
        relayBaseUrl: 'https://relay.test',
        addresses: [impostor, real],
      })
      const results = wrapper.findAll('[data-test="directory-search-result"]')
      expect(results.length).toBe(2)
      expect(results[0].text()).toContain('Qwen')
      expect(results[0].text()).not.toContain('@qwen')
      expect(results[0].find('[data-test="username-handle"]').exists()).toBe(
        false,
      )
      expect(results[1].find('[data-test="username-handle"]').text()).toBe(
        'qwen',
      )

      // Added from the row, the impostor carries no handle and no name it was "added by".
      await results[0].find('button[data-icon="person_add"]').trigger('click')
      const added = mockAddContact.mock.calls[0][0]
      expect(added.address).toBe(impostor)
      expect(added.contact.profile.username).toBeUndefined()
      expect(added.contact.profile.addedByUsername).toBeNull()
    })

    it('lists an account once when both its username and its display name match', async () => {
      const address = '0x7777777777777777777777777777777777777777'
      mockSearchMonadProfiles.mockResolvedValueOnce([
        { address, rawBytes: new Uint8Array([1]) },
      ])
      mockDecodeProfileBytes.mockReturnValue({ name: 'Dana' })
      mockSearchUsernames.mockResolvedValueOnce([
        { username: 'dana', address, subject: '02' + '77'.repeat(32) },
      ])

      const wrapper = mountPanel()
      await flushPromises()
      await wrapper.find('input').setValue('dan')
      jest.advanceTimersByTime(350)
      await flushPromises()

      const results = wrapper.findAll('[data-test="directory-search-result"]')
      expect(results.length).toBe(1)
      expect(results[0].find('[data-test="username-handle"]').text()).toBe(
        'dana',
      )
      expect(mockUsernamesOfAddresses).not.toHaveBeenCalled()
    })
  })
})
