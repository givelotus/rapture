/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import IdentitySwitcher from './IdentitySwitcher.vue'
import {
  createIdentityProfile,
  resetIdentityProfilesForTest,
} from '../accounts/identity-profiles'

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
  identitySwapState: { swapping: false, targetProfileId: null, error: null },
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

function mountSwitcher() {
  return mount(IdentitySwitcher, {
    global: {
      mocks: {
        $t: (key: string, params?: Record<string, unknown>) =>
          params ? `${key}:${JSON.stringify(params)}` : key,
      },
      stubs: {
        UiAvatar: { template: '<div><slot /></div>' },
        UiBadge: {
          props: ['label'],
          template: '<span class="badge">{{ label }}</span>',
        },
        UiBanner: { template: '<div class="banner"><slot /></div>' },
        UiButton: {
          props: ['label', 'disable', 'loading'],
          emits: ['click'],
          template:
            '<button :disabled="disable" @click="$emit(\'click\', $event)">{{ label }}</button>',
        },
        UiCard: { template: '<div class="card"><slot /></div>' },
        UiChip: {
          props: ['label'],
          template: '<span class="chip">{{ label }}</span>',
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
            '<div class="list-item" @click="$emit(\'click\')"><slot name="avatar" /><slot /><slot name="side" /></div>',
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
    mockHotSwapIdentity.mockReset()
    mockCreateAndSwitchIdentity.mockReset()
    mockSwitchIdentityNetworkMode.mockReset()
    mockDiscoverIdentitySlots.mockReset()
  })

  afterEach(() => {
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
})
