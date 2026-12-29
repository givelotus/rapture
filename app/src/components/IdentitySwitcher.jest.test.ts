/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import type { Current } from '@frank/directory-admission'
import IdentitySwitcher from './IdentitySwitcher.vue'
import {
  createIdentityProfile,
  resetIdentityProfilesForTest,
  setActiveIdentityProfileId,
} from '../accounts/identity-profiles'
import {
  configureInactiveIdentityUnreadPollerForTest,
  markIdentitySeen,
  pollInactiveIdentitiesOnce,
  resetInactiveIdentityUnreadPollerForTest,
} from '../accounts/identity-unread-poller'

const mockHotSwapIdentity = jest.fn()
const mockCreateAndSwitchIdentity = jest.fn()
const mockSwitchIdentityNetworkMode = jest.fn()
const mockDiscoverIdentitySlots = jest.fn()

jest.mock('../accounts/identity-hotswap', () => ({
  createAndSwitchIdentity: (...args: unknown[]) =>
    mockCreateAndSwitchIdentity(...args),
  hotSwapIdentity: (...args: unknown[]) => mockHotSwapIdentity(...args),
  switchIdentityNetworkMode: (...args: unknown[]) =>
    mockSwitchIdentityNetworkMode(...args),
  identityProfilesVersion: ref(0),
  identitySwapState: reactive({
    swapping: false,
    targetProfileId: null as string | null,
    error: null as string | null,
  }),
  resolveRelayUrlForIdentity: (profile: {
    networkMode: string
    relayUrl?: string
  }) =>
    profile.relayUrl ??
    (profile.networkMode === 'testnet'
      ? 'https://testnet-relay.rapture.im'
      : 'https://relay.rapture.im'),
}))

jest.mock('../accounts/identity-discovery', () => ({
  discoverIdentitySlots: (...args: unknown[]) =>
    mockDiscoverIdentitySlots(...args),
}))

jest.mock('../utils/own-address', () => ({
  useReactiveOwnCanonicalAddress: () =>
    ref('0x1234567890abcdef1234567890abcdef12345678'),
}))

jest.mock('../config/brand', () => ({
  getActiveBrand: () => ({ id: 'rapture', productName: 'Rapture' }),
}))

function mountSwitcher(props?: { compact?: boolean }) {
  return mount(IdentitySwitcher, {
    props,
    global: {
      mocks: {
        $t: (key: string, params?: Record<string, unknown>) =>
          params ? `${key}:${JSON.stringify(params)}` : key,
      },
      stubs: {
        UiAvatar: { template: '<div><slot /></div>' },
        UiBadge: {
          props: ['label', 'color', 'outline', 'rounded'],
          template: '<span class="badge" v-bind="$attrs">{{ label }}</span>',
        },
        UiBanner: { template: '<div class="banner"><slot /></div>' },
        UiButton: {
          props: ['label', 'disable', 'loading'],
          emits: ['click'],
          template:
            '<button type="button" :disabled="disable" v-bind="$attrs" @click="$emit(\'click\', $event)">{{ label }}</button>',
        },
        UiCard: { template: '<div class="card"><slot /></div>' },
        UiChip: {
          props: ['label'],
          template: '<span class="chip" v-bind="$attrs">{{ label }}</span>',
        },
        UiInput: {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template:
            '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
        UiList: { template: '<div class="list"><slot /></div>' },
        UiListItem: {
          emits: ['click'],
          template:
            '<div class="list-item" v-bind="$attrs" @click="$emit(\'click\')"><slot name="avatar" /><slot /><slot name="side" /></div>',
        },
        UiSeparator: { template: '<hr />' },
        UiSpinner: { template: '<span class="spinner" />' },
      },
    },
  })
}

describe('IdentitySwitcher', () => {
  beforeEach(() => {
    resetIdentityProfilesForTest()
    resetInactiveIdentityUnreadPollerForTest()
    mockHotSwapIdentity.mockReset()
    mockCreateAndSwitchIdentity.mockReset()
    mockSwitchIdentityNetworkMode.mockReset()
    mockDiscoverIdentitySlots.mockReset()
  })

  afterEach(() => {
    resetInactiveIdentityUnreadPollerForTest()
    resetIdentityProfilesForTest()
  })

  it('shows a Mainnet/Testnet switch button on each identity row and confirms before switching', async () => {
    createIdentityProfile({ label: 'Work', networkMode: 'testnet' })
    const updatedSlot0 = {
      id: 'slot-0',
      slotIndex: 0,
      label: 'Default',
      networkMode: 'testnet' as const,
      createdAt: 1,
    }
    mockSwitchIdentityNetworkMode.mockResolvedValueOnce(updatedSlot0)

    const wrapper = mountSwitcher()

    const slot0SwitchBtn = wrapper.get(
      '[data-test="identity-network-switch-slot-0"]',
    )
    const slot1SwitchBtn = wrapper.get(
      '[data-test="identity-network-switch-slot-1"]',
    )
    expect(slot0SwitchBtn.text()).toBe('identities.switchToTestnet')
    expect(slot1SwitchBtn.text()).toBe('identities.switchToMainnet')

    // Clicking switch opens inline confirmation without calling switchIdentityNetworkMode yet.
    await slot0SwitchBtn.trigger('click')
    expect(mockSwitchIdentityNetworkMode).not.toHaveBeenCalled()
    expect(mockHotSwapIdentity).not.toHaveBeenCalled()

    const confirmCard = wrapper.get('[data-test="identity-network-confirm"]')
    expect(confirmCard.text()).toContain('identities.networkSwitchTitle')
    expect(confirmCard.text()).toContain('identities.networkSwitchStorageBody')
    expect(confirmCard.text()).toContain('identities.networkSwitchProfileBody')
    expect(confirmCard.text()).toContain('identities.networkSwitchWalletBody')

    // Cancelling closes the confirmation without switching.
    await wrapper
      .get('[data-test="identity-network-confirm-cancel"]')
      .trigger('click')
    expect(
      wrapper.find('[data-test="identity-network-confirm"]').exists(),
    ).toBe(false)
    expect(mockSwitchIdentityNetworkMode).not.toHaveBeenCalled()

    // Opening again and confirming switches the network mode and emits 'switched'.
    await slot0SwitchBtn.trigger('click')
    await wrapper
      .get('[data-test="identity-network-confirm-submit"]')
      .trigger('click')

    expect(mockSwitchIdentityNetworkMode).toHaveBeenCalledWith(
      'slot-0',
      'testnet',
    )
    expect(wrapper.emitted('switched')?.[0]).toEqual([updatedSlot0])
    expect(
      wrapper.find('[data-test="identity-network-confirm"]').exists(),
    ).toBe(false)
  })

  it('uses switchable-network copy instead of fixed-network copy in the Add Identity form', async () => {
    const wrapper = mountSwitcher()
    await wrapper.get('[data-test="identity-add-btn"]').trigger('click')
    const form = wrapper.get('[data-test="identity-add-form"]')
    expect(form.text()).toContain('identities.networkSwitchableHint')
    expect(form.text()).not.toContain('identities.networkFixedHint')
  })

  it('shows unread count badges alongside the network switch button on inactive rows and clears on switch', async () => {
    const work = createIdentityProfile({
      label: 'Work',
      networkMode: 'mainnet',
    })
    const testId = createIdentityProfile({
      label: 'Testnet',
      networkMode: 'testnet',
    })
    markIdentitySeen(work, 1000)
    markIdentitySeen(testId, 1000)

    mockHotSwapIdentity.mockImplementation(async (profileId: string) => {
      const switched = setActiveIdentityProfileId(profileId)
      markIdentitySeen(switched)
      return switched
    })

    configureInactiveIdentityUnreadPollerForTest({
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'acct-1',
      deriveSlotPublicInfo: async slotIndex => ({
        slotIndex,
        identityAddress: `0x${(slotIndex + 1).toString(16).padStart(40, '0')}`,
        identityPubKeyHex: `02${slotIndex.toString(16).padStart(64, '0')}`,
      }),
      fetchDirectoryCurrent: async () =>
        ({ kind: 'current' }) as unknown as Current,
      fetchInboxPage: async params => ({
        records:
          params.expectedNetworkTag === 'monad-mainnet'
            ? [
                {
                  delivery: new Uint8Array([1]),
                  context: new Uint8Array([2]),
                  submissionIdentity: 'a',
                  timestampMs: 2000,
                },
                {
                  delivery: new Uint8Array([1]),
                  context: new Uint8Array([2]),
                  submissionIdentity: 'b',
                  timestampMs: 3000,
                },
              ]
            : [],
      }),
    })

    await pollInactiveIdentitiesOnce()

    const wrapper = mountSwitcher()
    await nextTick()

    // Active slot-0 shows Active chip + network switch button, never an unread badge.
    expect(wrapper.find('[data-test="identity-active-slot-0"]').exists()).toBe(
      true,
    )
    expect(
      wrapper.find('[data-test="identity-network-switch-slot-0"]').exists(),
    ).toBe(true)
    expect(wrapper.find('[data-test="identity-unread-slot-0"]').exists()).toBe(
      false,
    )

    // Inactive slot-1 shows unread badge with count "2" alongside its network switch button.
    const workBadge = wrapper.find(`[data-test="identity-unread-${work.id}"]`)
    expect(workBadge.exists()).toBe(true)
    expect(workBadge.text()).toBe('2')
    expect(
      wrapper.find(`[data-test="identity-network-switch-${work.id}"]`).exists(),
    ).toBe(true)

    // Inactive slot-2 with 0 unread shows no unread badge.
    expect(
      wrapper.find(`[data-test="identity-unread-${testId.id}"]`).exists(),
    ).toBe(false)

    // Clicking slot-1 switches to it and immediately clears its unread badge.
    await wrapper.get(`[data-test="identity-row-${work.id}"]`).trigger('click')
    await nextTick()

    expect(mockHotSwapIdentity).toHaveBeenCalledWith(work.id)
    expect(
      wrapper.find(`[data-test="identity-unread-${work.id}"]`).exists(),
    ).toBe(false)
  })

  it('renders the network switch button below the caption in compact mode without duplicating data-test hooks', async () => {
    createIdentityProfile({ label: 'Work', networkMode: 'testnet' })
    const updatedSlot0 = {
      id: 'slot-0',
      slotIndex: 0,
      label: 'Default',
      networkMode: 'testnet' as const,
      createdAt: 1,
    }
    mockSwitchIdentityNetworkMode.mockResolvedValueOnce(updatedSlot0)

    const defaultWrapper = mountSwitcher()
    expect(
      defaultWrapper.find('[data-test="identity-row-actions-slot-0"]').exists(),
    ).toBe(false)
    expect(
      defaultWrapper.findAll('[data-test="identity-network-switch-slot-0"]'),
    ).toHaveLength(1)

    const wrapper = mountSwitcher({ compact: true })
    expect(wrapper.get('[data-test="identity-switcher"]').classes()).toContain(
      'identity-switcher--compact',
    )

    const slot0Actions = wrapper.get(
      '[data-test="identity-row-actions-slot-0"]',
    )
    const slot0SwitchBtn = slot0Actions.get(
      '[data-test="identity-network-switch-slot-0"]',
    )
    expect(slot0SwitchBtn.text()).toBe('identities.switchToTestnet')
    expect(
      wrapper.findAll('[data-test="identity-network-switch-slot-0"]'),
    ).toHaveLength(1)

    // Active chip remains in the side slot, outside the below-caption actions container.
    expect(wrapper.find('[data-test="identity-active-slot-0"]').exists()).toBe(
      true,
    )
    expect(
      slot0Actions.find('[data-test="identity-active-slot-0"]').exists(),
    ).toBe(false)

    // Clicking the below-caption switch button opens confirmation without selecting the row.
    await slot0SwitchBtn.trigger('click')
    expect(mockHotSwapIdentity).not.toHaveBeenCalled()
    expect(
      wrapper.find('[data-test="identity-network-confirm"]').exists(),
    ).toBe(true)

    await wrapper
      .get('[data-test="identity-network-confirm-submit"]')
      .trigger('click')
    expect(mockSwitchIdentityNetworkMode).toHaveBeenCalledWith(
      'slot-0',
      'testnet',
    )
    expect(wrapper.emitted('switched')?.[0]).toEqual([updatedSlot0])
  })

  it('omits the default relay URL from identity captions and keeps custom relay URLs', () => {
    const custom = createIdentityProfile({
      label: 'Custom Relay',
      networkMode: 'mainnet',
      relayUrl: 'https://relay.custom.example',
    })
    const testnetDefault = createIdentityProfile({
      label: 'Testnet Default',
      networkMode: 'testnet',
    })

    const wrapper = mountSwitcher()

    const defaultRow = wrapper.get('[data-test="identity-row-slot-0"]')
    expect(defaultRow.text()).not.toContain('relay.rapture.im')

    const testnetRow = wrapper.get(
      `[data-test="identity-row-${testnetDefault.id}"]`,
    )
    expect(testnetRow.text()).not.toContain('testnet-relay.rapture.im')

    const customRow = wrapper.get(`[data-test="identity-row-${custom.id}"]`)
    expect(customRow.text()).toContain('https://relay.custom.example')
  })
})
