/** @jest-environment jsdom */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

let mockLotusNetwork: 'lotus-mainnet' | 'lotus-testnet' | 'lotus-regtest' =
  'lotus-mainnet'
let mockChainIdentifier = 'lotus-mainnet'
const mockResolveUsername = jest.fn()
const mockResolveOpenHandle = jest.fn()
const mockConfirmedHandle = jest.fn<string | null | undefined, [string]>(
  () => undefined,
)

jest.mock('../../composables/useRelayClient', () => ({
  getRelayClient: () => ({ chainIdentifier: mockChainIdentifier }),
}))

jest.mock('../../utils/chain-address', () => ({
  isChainAddress: (value: string) =>
    /^0x[0-9a-f]{40}$/i.test(value) ||
    /^(?:t|r)?xpi1[a-z0-9]+$/i.test(value) ||
    /^(?:02|03)[0-9a-f]{64}$/i.test(value),
  toChainDisplayAddress: (value: string) => value.trim(),
}))

jest.mock('../../utils/own-address', () => ({
  resolveActiveLotusNetwork: () => mockLotusNetwork,
  formatContactDisplayAddress: (address: string, pubKey?: unknown) =>
    typeof pubKey === 'string' && /^(?:02|03)[0-9a-f]{64}$/i.test(pubKey)
      ? `${mockLotusNetwork === 'lotus-testnet' ? 'txpi1p' : 'xpi1p'}${pubKey.slice(2, 26)}`
      : address,
  sameCanonicalAddress: (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase(),
}))

jest.mock('../../utils/pubkey-identity', () => ({
  sameIdentityKey: (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase(),
}))

jest.mock('../../utils/contact-username', () => ({
  confirmedRelayUsernameOf: (addr: string) => mockConfirmedHandle(addr),
  resolveUsername: (...args: unknown[]) => mockResolveUsername(...args),
}))

jest.mock('../../utils/frank-domain-discovery', () => ({
  resolveAppOpenHandle: (...args: unknown[]) => mockResolveOpenHandle(...args),
}))

jest.mock('../../stores/contacts', () => ({
  isBlankName: (name: string) => !name.trim(),
  pendingRelayData: { profile: { name: 'Loading...' } },
}))

import { OpenHandleError } from '@frank/cashweb/directory'
import ContactAddressInput from './ContactAddressInput.vue'
import {
  buildContactDirectoryEntries,
  filterContactDirectoryEntries,
  getActiveStampAddressPrefix,
  type ContactDirectoryEntry,
} from '../../utils/contact-directory-entries'
import enUS from '../../i18n/en-us'
import frFR from '../../i18n/fr-fr'

const stubDiv = defineComponent({
  setup:
    (_, { slots, attrs }) =>
    () =>
      h('div', attrs, [slots.avatar?.(), slots.default?.(), slots.side?.()]),
})

const stubs = {
  UiAvatar: stubDiv,
  UiBadge: defineComponent({
    props: ['label'],
    setup:
      (props, { attrs }) =>
      () =>
        h('span', attrs, props.label),
  }),
  UiIcon: defineComponent({
    props: ['name'],
    setup:
      (props, { attrs }) =>
      () =>
        h('span', attrs, props.name),
  }),
  UiList: stubDiv,
  UiListItem: defineComponent({
    setup:
      (_, { slots, attrs }) =>
      () =>
        h('div', attrs, [slots.avatar?.(), slots.default?.(), slots.side?.()]),
  }),
  UiSpinner: { template: '<span data-test="spinner" />' },
  UiButton: defineComponent({
    props: ['label', 'disable'],
    setup:
      (props, { attrs }) =>
      () =>
        h('button', { ...attrs, disabled: props.disable }, props.label),
  }),
  UiInput: defineComponent({
    inheritAttrs: false,
    props: ['modelValue', 'placeholder', 'error', 'errorMessage', 'disable'],
    emits: ['update:modelValue'],
    setup:
      (props, { emit, attrs }) =>
      () =>
        h('div', [
          h('input', {
            ...attrs,
            value: props.modelValue,
            placeholder: props.placeholder,
            disabled: props.disable,
            onInput: (event: Event) =>
              emit(
                'update:modelValue',
                (event.target as HTMLInputElement).value,
              ),
          }),
          props.error && props.errorMessage
            ? h('div', { 'data-test': 'input-error' }, props.errorMessage)
            : null,
        ]),
  }),
}

const tMock = (key: string, params?: Record<string, string>) => {
  if (key === 'contactAddressInput.placeholder') {
    return enUS.contactAddressInput.placeholder
      .replace("{'@'}", '@')
      .replace('{prefix}', params?.prefix ?? '')
  }
  if (key === 'contactAddressInput.notFound') {
    return enUS.contactAddressInput.notFound.replace(
      '{query}',
      params?.query ?? '',
    )
  }
  if (key === 'contactAddressInput.lookupFailed') {
    return enUS.contactAddressInput.lookupFailed.replace(
      '{query}',
      params?.query ?? '',
    )
  }
  return key
}

const ALICE_PUB =
  '021111111111111111111111111111111111111111111111111111111111111111'
const BOB_PUB =
  '032222222222222222222222222222222222222222222222222222222222222222'
const BOT_PUB =
  '023333333333333333333333333333333333333333333333333333333333333333'

beforeEach(() => {
  jest.clearAllMocks()
  mockLotusNetwork = 'lotus-mainnet'
  mockChainIdentifier = 'lotus-mainnet'
  mockConfirmedHandle.mockReturnValue(undefined)
  mockResolveUsername.mockResolvedValue(undefined)
  mockResolveOpenHandle.mockResolvedValue(null)
})

describe('contact-directory-entries', () => {
  it('derives the active stamp chain prefix dynamically without 0x', () => {
    mockLotusNetwork = 'lotus-mainnet'
    expect(getActiveStampAddressPrefix()).toBe('xpi1...')
    mockLotusNetwork = 'lotus-testnet'
    expect(getActiveStampAddressPrefix()).toBe('txpi1...')
    mockLotusNetwork = 'lotus-regtest'
    expect(getActiveStampAddressPrefix()).toBe('rxpi1...')
  })

  it('merges saved contacts and active 1:1 DM peers, deduplicates, and sorts humans before bots', () => {
    const entries = buildContactDirectoryEntries({
      ownAddress: '0x9999999999999999999999999999999999999999',
      contacts: {
        '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa': {
          profile: { name: 'Alpha Bot', isBot: true, pubKey: BOT_PUB },
        } as never,
        '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb': {
          profile: {
            name: 'Zoe',
            username: 'zoe',
            isBot: false,
            pubKey: ALICE_PUB,
          },
        } as never,
      },
      conversations: {
        'dm-bob': {
          id: 'dm-bob',
          kind: 'direct',
          address: '0xcccccccccccccccccccccccccccccccccccccccc',
          participants: ['0xcccccccccccccccccccccccccccccccccccccccc'],
          messages: [],
          totalUnreadMessages: 0,
          totalUnreadValue: 0,
          totalValue: 0,
          lastReceived: 0,
          lastRead: 0,
        },
        'dm-zoe-dup': {
          id: 'dm-zoe-dup',
          kind: 'direct',
          address: '0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
          participants: ['0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'],
          messages: [],
          totalUnreadMessages: 0,
          totalUnreadValue: 0,
          totalValue: 0,
          lastReceived: 0,
          lastRead: 0,
        },
        'group-1': {
          id: 'group-1',
          kind: 'group',
          address: 'group:123',
          participants: [],
          messages: [],
          totalUnreadMessages: 0,
          totalUnreadValue: 0,
          totalValue: 0,
          lastReceived: 0,
          lastRead: 0,
        },
        'self-dm': {
          id: 'self-dm',
          kind: 'direct',
          address: '0x9999999999999999999999999999999999999999',
          participants: ['0x9999999999999999999999999999999999999999'],
          messages: [],
          totalUnreadMessages: 0,
          totalUnreadValue: 0,
          totalValue: 0,
          lastReceived: 0,
          lastRead: 0,
        },
      },
      getContact: addr =>
        addr === '0xcccccccccccccccccccccccccccccccccccccccc'
          ? ({
              profile: { name: 'Bob', username: 'bobby', pubKey: BOB_PUB },
            } as never)
          : undefined,
    })

    // Humans sorted alphabetically (Bob, Zoe) before Bots (Alpha Bot)
    expect(entries.map(e => e.name)).toEqual(['Bob', 'Zoe', 'Alpha Bot'])
    expect(entries.map(e => e.isBot)).toEqual([false, false, true])

    // Filter by @username
    expect(filterContactDirectoryEntries(entries, '@bobby')).toHaveLength(1)
    expect(filterContactDirectoryEntries(entries, '@bobby')[0].name).toBe('Bob')

    // Filter by Lotus xpi1p... display address
    expect(
      filterContactDirectoryEntries(entries, `xpi1p${ALICE_PUB.slice(2, 10)}`),
    ).toHaveLength(1)
    expect(
      filterContactDirectoryEntries(
        entries,
        `xpi1p${ALICE_PUB.slice(2, 10)}`,
      )[0].name,
    ).toBe('Zoe')
  })
})

describe('ContactAddressInput.vue', () => {
  it('uses the dynamic stamp-chain prefix in the standard placeholder and has distinct fr-fr copy', () => {
    mockLotusNetwork = 'lotus-testnet'
    const wrapper = mount(ContactAddressInput, {
      props: { modelValue: '' },
      global: { stubs, mocks: { $t: tMock } },
    })
    const input = wrapper.get('[data-test="contact-address-input-field"]')
    expect(input.attributes('placeholder')).toContain('txpi1...')
    expect(input.attributes('placeholder')).toContain('username@relay')
    expect(input.attributes('placeholder')).not.toContain('0x')

    expect(enUS.contactAddressInput.placeholder).not.toContain('0x')
    expect(frFR.contactAddressInput.placeholder).not.toBe(
      enUS.contactAddressInput.placeholder,
    )
    expect(frFR.contactAddressInput.placeholder).toContain('{prefix}')
    wrapper.unmount()
  })

  it('resolves username@relay via open handle / relay lookup and emits select', async () => {
    mockResolveUsername.mockResolvedValueOnce({
      username: 'alice',
      address: 'xpi1palice000000000000000000000000000000',
    })
    const wrapper = mount(ContactAddressInput, {
      props: {
        modelValue: 'alice@relay.rapture.im',
        mode: 'picker',
      },
      global: { stubs, mocks: { $t: tMock } },
    })
    await wrapper
      .get('[data-test="contact-address-submit-btn"]')
      .trigger('click')
    await flushPromises()

    expect(mockResolveUsername).toHaveBeenCalledWith(
      'alice',
      'https://relay.rapture.im',
    )
    expect(wrapper.emitted('select')).toEqual([
      [
        {
          address: 'xpi1palice000000000000000000000000000000',
          username: 'alice@relay.rapture.im',
        },
      ],
    ])
    wrapper.unmount()
  })

  it('shows a clean error when a @username cannot be found', async () => {
    mockResolveUsername.mockResolvedValueOnce(undefined)
    const wrapper = mount(ContactAddressInput, {
      props: {
        modelValue: '@nobody',
        mode: 'filter',
      },
      global: { stubs, mocks: { $t: tMock } },
    })
    await wrapper
      .get('[data-test="contact-address-submit-btn"]')
      .trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-test="input-error"]').text()).toContain('@nobody')
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows matching suggestions in picker mode, excludes existing addresses, and emits selected contact', async () => {
    const entries: ContactDirectoryEntry[] = [
      {
        address: 'xpi1palice000000000000000000000000000000',
        name: 'Alice',
        username: 'alice',
        displayAddress: 'xpi1palice000000000000000000000000000000',
        shortDisplay: 'xpi1pa...0000',
        isBot: false,
      },
      {
        address: 'xpi1pbob00000000000000000000000000000000',
        name: 'Bob',
        username: 'bob',
        displayAddress: 'xpi1pbob00000000000000000000000000000000',
        shortDisplay: 'xpi1pb...0000',
        isBot: false,
      },
    ]
    const wrapper = mount(ContactAddressInput, {
      props: {
        modelValue: '',
        mode: 'picker',
        entries,
        excludeAddresses: ['xpi1palice000000000000000000000000000000'],
      },
      global: { stubs, mocks: { $t: tMock } },
    })
    await wrapper
      .get('[data-test="contact-address-input-field"]')
      .trigger('focus')
    const items = wrapper.findAll(
      '[data-test="contact-address-suggestion-item"]',
    )
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('Bob')

    await items[0].trigger('click')
    await wrapper
      .get('[data-test="contact-address-submit-btn"]')
      .trigger('click')
    expect(wrapper.emitted('select')).toEqual([
      [
        {
          address: 'xpi1pbob00000000000000000000000000000000',
          label: 'Bob',
          username: 'bob',
        },
      ],
    ])
    wrapper.unmount()
  })

  it('invalidates stale in-flight lookups when modelValue changes so no stale select is emitted', async () => {
    let resolveLookup!: (value: { username: string; address: string }) => void
    mockResolveUsername.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveLookup = resolve
        }),
    )
    const wrapper = mount(ContactAddressInput, {
      props: {
        modelValue: '@slowuser',
        mode: 'picker',
      },
      global: { stubs, mocks: { $t: tMock } },
    })

    await wrapper
      .get('[data-test="contact-address-submit-btn"]')
      .trigger('click')
    expect(
      (
        wrapper.get('[data-test="contact-address-input-field"]')
          .element as HTMLInputElement
      ).disabled,
    ).toBe(true)

    // Parent clears modelValue (e.g. switching conversations in GroupInfo)
    await wrapper.setProps({ modelValue: '' })
    expect(
      (
        wrapper.get('[data-test="contact-address-input-field"]')
          .element as HTMLInputElement
      ).disabled,
    ).toBe(false)

    // Late resolution from the old lookup must be ignored
    resolveLookup({
      username: 'slowuser',
      address: 'xpi1pslow0000000000000000000000000000000',
    })
    await flushPromises()
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
  })

  it('does not bypass OpenHandleError security failures with an unauthenticated relay lookup', async () => {
    mockResolveOpenHandle.mockRejectedValueOnce(
      new OpenHandleError('KEY_CHANGED', 'Pinned key changed'),
    )
    const wrapper = mount(ContactAddressInput, {
      props: {
        modelValue: 'alice@example.com',
        mode: 'picker',
      },
      global: { stubs, mocks: { $t: tMock } },
    })

    await wrapper
      .get('[data-test="contact-address-submit-btn"]')
      .trigger('click')
    await flushPromises()

    expect(mockResolveUsername).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="input-error"]').text()).toContain(
      'alice@example.com',
    )
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
  })

  it('prefers the active chain payment address from open-handle resolution and does not cap picker suggestions at 8', async () => {
    mockChainIdentifier = 'lotus-mainnet'
    mockResolveOpenHandle.mockResolvedValueOnce({
      handle: {
        local: 'alice',
        domain: 'example.com',
        handle: 'alice@example.com',
      },
      discovery: {},
      record: {
        payments: {
          'monad-testnet': {
            address: '0x1111111111111111111111111111111111111111',
          },
          'lotus-mainnet': {
            address: 'xpi1palice000000000000000000000000000000',
          },
        },
      },
    })

    const manyEntries: ContactDirectoryEntry[] = Array.from(
      { length: 12 },
      (_, idx) => ({
        address: `xpi1puser${String(idx).padStart(2, '0')}000000000000000000000000000000`,
        name: `User ${idx}`,
        username: `user${idx}`,
        displayAddress: `xpi1puser${String(idx).padStart(2, '0')}000000000000000000000000000000`,
        shortDisplay: `xpi1pu...00${String(idx).padStart(2, '0')}`,
        isBot: false,
      }),
    )

    const wrapper = mount(ContactAddressInput, {
      props: {
        modelValue: '',
        mode: 'picker',
        entries: manyEntries,
      },
      global: { stubs, mocks: { $t: tMock } },
    })

    await wrapper
      .get('[data-test="contact-address-input-field"]')
      .trigger('focus')
    expect(
      wrapper.findAll('[data-test="contact-address-suggestion-item"]'),
    ).toHaveLength(12)

    await wrapper.setProps({ modelValue: 'alice@example.com' })
    await wrapper
      .get('[data-test="contact-address-submit-btn"]')
      .trigger('click')
    await flushPromises()
    expect(wrapper.emitted('select')).toEqual([
      [
        {
          address: 'xpi1palice000000000000000000000000000000',
          username: 'alice@example.com',
        },
      ],
    ])
    wrapper.unmount()
  })
})
