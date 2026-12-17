/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://signet.mx/"}
 */
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import enUS from '../i18n/en-us'

const mockStatus = reactive({
  status: 'ready',
  revision: 1,
  account: { id: 'acct-1' } as object | null,
  pending: null,
})
const mockBackup = jest.fn(async () => ['ms12shareone', 'ms12sharetwo', 's3'])
const mockRestore = jest.fn(async () => true)
const mockSendOverRelay = jest.fn()
const mockReceiveOverRelay = jest.fn()
const mockStartSession = jest.fn()
const mockRouter = {
  go: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
  resolve: (to: string) => ({ fullPath: to }),
}
const mockRoute = { query: {} as Record<string, string> }

const mockCopyToClipboard = jest.fn(async () => undefined)
jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: (...args: unknown[]) => mockCopyToClipboard(...args),
}))
jest.mock('vue-router', () => ({
  useRouter: () => mockRouter,
  useRoute: () => mockRoute,
  onBeforeRouteLeave: jest.fn(),
}))
jest.mock('../accounts/session', () => ({
  accountStatus: mockStatus,
  accountSession: {
    backupCodex32: (...args: unknown[]) => mockBackup(...args),
  },
}))
jest.mock('../stores/my-profile', () => ({
  useProfileStore: () => ({ profile: { name: 'Alice' } }),
}))
jest.mock('../utils/own-address', () => ({
  getOwnCanonicalAddress: async () =>
    '0x1111111111111111111111111111111111111111',
}))
jest.mock('../utils/extension-account-sync', () => ({
  canReceiveSyncedAccount: () =>
    mockStatus.status === 'fresh' && !mockStatus.account && !mockStatus.pending,
  restoreAccountFromExtensionBundle: (...args: unknown[]) =>
    mockRestore(...args),
}))
jest.mock('../utils/cross-device-pairing', () => {
  const actual = jest.requireActual('../utils/cross-device-pairing')
  return {
    ...actual,
    resolvePairingRelayBaseUrl: () => 'https://relay.signet.mx',
    sendAccountOverRelay: (...args: unknown[]) => mockSendOverRelay(...args),
    receiveAccountOverRelay: (...args: unknown[]) =>
      mockReceiveOverRelay(...args),
    startCrossDevicePairingSession: (...args: unknown[]) =>
      mockStartSession(...args),
  }
})

import PairDevice from './PairDevice.vue'
import PairDeviceReceive from './PairDeviceReceive.vue'

function translate(key: string): string {
  const value = key
    .split('.')
    .reduce<unknown>(
      (acc, part) => (acc as Record<string, unknown> | undefined)?.[part],
      enUS,
    )
  return typeof value === 'string' ? value : key
}

const commonStubs = {
  UiHeader: { template: '<header><slot /></header>' },
  UiToolbar: { template: '<div class="ui-toolbar"><slot /></div>' },
  UiPageContainer: { template: '<main><slot /></main>' },
  UiPage: { template: '<section><slot /></section>' },
  UiCard: { template: '<div class="ui-card"><slot /></div>' },
  UiBanner: { template: '<div class="ui-banner"><slot /></div>' },
  UiSeparator: { template: '<hr />' },
  UiSpinner: { template: '<span class="spinner" />' },
  UiIcon: true,
  QrcodeVue: {
    props: ['value'],
    template: '<div data-test="qrcode-stub" :data-value="value" />',
  },
  UiButton: {
    props: ['disable', 'label', 'type'],
    template:
      '<button :type="type || \'button\'" :disabled="disable"><slot />{{ label }}</button>',
  },
  UiInput: {
    props: ['modelValue', 'disable'],
    template:
      '<input :disabled="disable" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  PairingQrScanner: {
    name: 'PairingQrScanner',
    emits: ['scan'],
    template: '<div data-test="scanner-stub" />',
  },
}

describe('PairDevice (signed-in sender flow)', () => {
  beforeEach(() => {
    mockStatus.status = 'ready'
    mockStatus.account = { id: 'acct-1' }
    mockRoute.query = {}
    mockBackup.mockClear()
    mockSendOverRelay.mockReset()
    mockStartSession.mockReset()
    mockCopyToClipboard.mockClear()
  })

  it('defaults to scan mode, shows send direction, and requires explicit confirmation before touching custody', async () => {
    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })

    expect(wrapper.find('header [data-test="pair-back-btn"]').exists()).toBe(
      true,
    )
    expect(wrapper.get('header h1').text()).toBe(enUS.pairDevice.title)

    const bannerText = wrapper.get('[data-test="pair-direction-send"]').text()
    expect(bannerText).toContain(
      'Send your account from this device → new device',
    )
    expect(bannerText).not.toContain('This device (signed in) → New device')
    expect(wrapper.find('[data-test="pair-send-scan-panel"]').exists()).toBe(
      true,
    )
    expect(
      wrapper.get('[data-test="pair-direction-send-subtext"]').text(),
    ).toBe(enUS.pairDevice.directionSendSubtext)
    expect(wrapper.findAll('main main')).toHaveLength(0)

    // Toggling to show-qr mode and back updates the directional banner subtext dynamically.
    await wrapper.get('[data-test="pair-switch-to-show-qr"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="pair-send-show-qr-panel"]').exists()).toBe(
      true,
    )
    expect(
      wrapper.get('[data-test="pair-direction-send-subtext"]').text(),
    ).toBe(enUS.pairDevice.directionSendShowQrSubtext)
    await wrapper.get('[data-test="pair-switch-to-scan"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.get('[data-test="pair-direction-send-subtext"]').text(),
    ).toBe(enUS.pairDevice.directionSendSubtext)

    // Enter a pairing code manually
    const sid = '0123456789abcdef0123456789abcdef'
    await wrapper
      .get('[data-test="pair-manual-code-input"]')
      .setValue(`${sid}-482910`)
    await wrapper.get('[data-test="pair-manual-form"]').trigger('submit')
    await flushPromises()

    // Explicit confirmation card is shown, and backupCodex32 has NOT been called yet
    expect(wrapper.find('[data-test="pair-confirm-card"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="pair-confirm-pin"]').text()).toBe('482 910')
    expect(mockBackup).not.toHaveBeenCalled()
    expect(mockSendOverRelay).not.toHaveBeenCalled()

    // Click Confirm & Send Account
    mockSendOverRelay.mockImplementation(async ({ onPhase }) => {
      onPhase?.('verifying')
      onPhase?.('sending')
      onPhase?.('paired')
      return { ok: true, phase: 'paired' }
    })

    await wrapper.get('[data-test="pair-confirm-send-btn"]').trigger('click')
    await flushPromises()

    expect(mockBackup).toHaveBeenCalledTimes(1)
    expect(mockSendOverRelay).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-test="pair-send-complete"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('generates a host QR session and copies a clickable pairing link when switched to show-qr mode', async () => {
    const sid = '0123456789abcdef0123456789abcdef'
    mockStartSession.mockResolvedValue({
      sessionId: sid,
      pin: '482910',
      qrUri: `lotus-pair:v1?s=${sid}&p=482910&m=s&r=https%3A%2F%2Frelay.signet.mx`,
      manualCode: `${sid}-482910`,
      expiresInSecs: 120,
    })
    mockSendOverRelay.mockImplementation(() => new Promise(() => undefined))

    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })

    await wrapper.get('[data-test="pair-switch-to-show-qr"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="pair-send-show-qr-panel"]').exists()).toBe(
      true,
    )
    expect(mockBackup).not.toHaveBeenCalled()

    await wrapper.get('[data-test="pair-generate-qr-btn"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="pair-copy-code-btn"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="pair-copy-link-btn"]').exists()).toBe(true)

    await wrapper.get('[data-test="pair-copy-link-btn"]').trigger('click')
    await flushPromises()
    expect(mockCopyToClipboard).toHaveBeenCalledWith(
      `https://signet.mx/#/pair-device/receive?code=${encodeURIComponent(
        `lotus-pair:v1?s=${sid}&p=482910&m=s&r=https%3A%2F%2Frelay.signet.mx`,
      )}`,
    )
    wrapper.unmount()
  })

  it('rejects a sender-hosted (m=s) QR code immediately with a clear directional error', async () => {
    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })

    const sid = '0123456789abcdef0123456789abcdef'
    await wrapper
      .get('[data-test="pair-manual-code-input"]')
      .setValue(`lotus-pair:v1?s=${sid}&p=482910&m=s`)
    await wrapper.get('[data-test="pair-manual-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-test="pair-confirm-card"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="pair-send-error"]').text()).toBe(
      enUS.pairDevice.wrongDirectionSendQr,
    )
    expect(mockBackup).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('strips spaces when pasting a formatted 6-digit PIN into the PIN input and does not echo it back on confirmation', async () => {
    mockSendOverRelay.mockResolvedValue({ ok: true, phase: 'paired' })
    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })

    const sid = '0123456789abcdef0123456789abcdef'
    await wrapper.get('[data-test="pair-manual-code-input"]').setValue(sid)
    await wrapper.get('[data-test="pair-manual-pin-input"]').setValue('535 470')
    await wrapper.get('[data-test="pair-manual-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-test="pair-confirm-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="pair-confirm-code-box"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="pair-confirm-pin"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="pair-confirm-card"]').text()).toContain(
      enUS.pairDevice.confirmTitle,
    )
    expect(wrapper.get('[data-test="pair-confirm-card"]').text()).toContain(
      enUS.pairDevice.confirmPrivacyNote,
    )

    await wrapper.get('[data-test="pair-confirm-send-btn"]').trigger('click')
    await flushPromises()
    expect(mockSendOverRelay).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: sid,
        pin: '535470',
      }),
    )
    wrapper.unmount()
  })

  it('hides the verification code box when the user pastes a pairing link and manually enters the matching PIN', async () => {
    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })

    const sid = '0123456789abcdef0123456789abcdef'
    const link = `https://signet.mx/#/pair-device?code=${encodeURIComponent(
      `lotus-pair:v1?s=${sid}&p=482910&m=r&r=https%3A%2F%2Frelay.signet.mx`,
    )}`
    await wrapper.get('[data-test="pair-manual-code-input"]').setValue(link)
    await wrapper.get('[data-test="pair-manual-pin-input"]').setValue('482910')
    await wrapper.get('[data-test="pair-manual-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-test="pair-confirm-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="pair-confirm-code-box"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="pair-confirm-pin"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="pair-confirm-send-btn"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="pair-confirm-cancel-btn"]').exists()).toBe(
      true,
    )
    wrapper.unmount()
  })

  it('shows the verification code box when the PIN is extracted from a scanned QR code', async () => {
    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })

    const sid = '0123456789abcdef0123456789abcdef'
    wrapper.findComponent({ name: 'PairingQrScanner' }).vm.$emit('scan', {
      sessionId: sid,
      pin: '482910',
      host: 'r',
      relayBaseUrl: 'https://relay.signet.mx',
    })
    await flushPromises()

    expect(wrapper.find('[data-test="pair-confirm-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="pair-confirm-code-box"]').exists()).toBe(
      true,
    )
    expect(wrapper.get('[data-test="pair-confirm-pin"]').text()).toBe('482 910')
    wrapper.unmount()
  })

  it('pre-fills and opens confirmation card when ?code= query param is provided without touching custody', async () => {
    const sid = '0123456789abcdef0123456789abcdef'
    mockRoute.query = {
      code: `lotus-pair:v1?s=${sid}&p=482910&m=r&r=https%3A%2F%2Frelay.signet.mx`,
    }

    const wrapper = mount(PairDevice, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(wrapper.find('[data-test="pair-confirm-card"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="pair-confirm-pin"]').text()).toBe('482 910')
    expect(mockBackup).not.toHaveBeenCalled()
    expect(mockSendOverRelay).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('PairDeviceReceive (logged-out new device flow)', () => {
  beforeEach(() => {
    mockStatus.status = 'fresh'
    mockStatus.account = null
    mockRoute.query = {}
    mockRestore.mockReset().mockResolvedValue(true)
    mockReceiveOverRelay.mockReset()
    mockStartSession.mockReset()
  })

  it('defaults to show-qr mode, displays QR + 6-digit PIN, and restores on completion', async () => {
    mockStartSession.mockResolvedValue({
      sessionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pin: '654321',
      qrUri:
        'lotus-pair:v1?s=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&p=654321&m=r&r=https%3A%2F%2Frelay.signet.mx',
      manualCode: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-654321',
      expiresInSecs: 120,
    })
    const receivedBundle = {
      version: 2,
      displayName: 'Alice',
      backupShares: ['s1', 's2'],
    }
    mockReceiveOverRelay.mockResolvedValue({
      ok: true,
      bundle: receivedBundle,
    })

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(wrapper.find('header [data-test="pair-back-btn"]').exists()).toBe(
      true,
    )
    expect(wrapper.get('header h1').text()).toBe(enUS.pairDevice.receiveTitle)
    expect(mockStartSession).toHaveBeenCalledTimes(1)
    expect(mockReceiveOverRelay).toHaveBeenCalledTimes(1)
    expect(mockRestore).toHaveBeenCalledWith(receivedBundle, undefined)
    expect(wrapper.find('[data-test="pair-receive-complete"]').exists()).toBe(
      true,
    )
    wrapper.unmount()
  })

  it('displays QR + 6-digit PIN and receive direction subtext on mount in default show-qr mode', async () => {
    mockStartSession.mockResolvedValue({
      sessionId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      pin: '111222',
      qrUri: 'lotus-pair:v1?s=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&p=111222&m=r',
      manualCode: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-111222',
      expiresInSecs: 120,
    })
    mockReceiveOverRelay.mockImplementation(() => new Promise(() => undefined))

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(wrapper.find('[data-test="pair-receive-qr-panel"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="pair-receive-scan-panel"]').exists()).toBe(
      false,
    )
    expect(
      wrapper.get('[data-test="pair-direction-receive"]').text(),
    ).toContain('Receive account onto this device from your signed-in device')
    expect(
      wrapper.get('[data-test="pair-direction-receive-subtext"]').text(),
    ).toBe(enUS.pairDevice.directionReceiveSubtext)
    expect(wrapper.get('[data-test="pair-receive-pin"]').text()).toBe('111 222')
    expect(wrapper.find('[data-test="pair-receive-copy-btn"]').exists()).toBe(
      false,
    )
    expect(
      wrapper.find('[data-test="pair-receive-copy-link-btn"]').exists(),
    ).toBe(true)
    await wrapper
      .get('[data-test="pair-receive-copy-link-btn"]')
      .trigger('click')
    await flushPromises()
    expect(mockCopyToClipboard).toHaveBeenCalledWith(
      `https://signet.mx/#/pair-device?code=${encodeURIComponent(
        'lotus-pair:v1?s=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&p=111222&m=r',
      )}`,
    )
    expect(wrapper.findAll('main main')).toHaveLength(0)
    wrapper.unmount()
  })

  it('supports switching to scan / enter code mode and rejects receiver-hosted QR codes', async () => {
    mockStartSession.mockResolvedValue({
      sessionId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      pin: '111222',
      qrUri: 'lotus-pair:v1?s=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&p=111222&m=r',
      manualCode: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-111222',
      expiresInSecs: 120,
    })
    mockReceiveOverRelay.mockImplementation(() => new Promise(() => undefined))

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    await wrapper
      .get('[data-test="pair-receive-switch-to-scan"]')
      .trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="pair-receive-scan-panel"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="pair-receive-qr-panel"]').exists()).toBe(
      false,
    )
    expect(
      wrapper.get('[data-test="pair-direction-receive-subtext"]').text(),
    ).toBe(enUS.pairDevice.directionReceiveScanSubtext)
    expect(
      wrapper.get('[data-test="pair-direction-receive-subtext"]').text(),
    ).toContain('Settings → Pair / Add Device')

    // Entering a receiver-hosted (m=r) QR code is immediately rejected with a directional error.
    mockReceiveOverRelay.mockClear()
    const sid = 'cccccccccccccccccccccccccccccccc'
    await wrapper
      .get('[data-test="pair-receive-manual-code-input"]')
      .setValue(`lotus-pair:v1?s=${sid}&p=654321&m=r`)
    await wrapper
      .get('[data-test="pair-receive-manual-form"]')
      .trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-test="pair-receive-error"]').text()).toBe(
      enUS.pairDevice.wrongDirectionReceiveQr,
    )
    expect(mockReceiveOverRelay).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('pre-fills manual pairing code and opens scan mode when ?code= query param is provided', async () => {
    const sid = 'dddddddddddddddddddddddddddddddd'
    mockRoute.query = { code: `${sid}-998877` }

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(mockStartSession).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="pair-receive-scan-panel"]').exists()).toBe(
      true,
    )
    const input = wrapper.get('[data-test="pair-receive-manual-code-input"]')
      .element as HTMLInputElement
    expect(input.value).toBe(`${sid}-998877`)
    wrapper.unmount()
  })

  it('auto-regenerates a fresh pairing session when a valid session actually expires', async () => {
    let now = 1_700_000_000_000
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      mockStartSession
        .mockResolvedValueOnce({
          sessionId: '11111111111111111111111111111111',
          pin: '111111',
          qrUri:
            'lotus-pair:v1?s=11111111111111111111111111111111&p=111111&m=r',
          manualCode: '11111111111111111111111111111111-111111',
          expiresInSecs: 120,
        })
        .mockResolvedValueOnce({
          sessionId: '22222222222222222222222222222222',
          pin: '222222',
          qrUri:
            'lotus-pair:v1?s=22222222222222222222222222222222&p=222222&m=r',
          manualCode: '22222222222222222222222222222222-222222',
          expiresInSecs: 120,
        })
      mockReceiveOverRelay
        .mockImplementationOnce(async () => {
          // Simulate the session genuinely reaching its expiry window.
          now += 120_000
          return { ok: false, reason: 'expired' }
        })
        .mockImplementationOnce(() => new Promise(() => undefined))

      const wrapper = mount(PairDeviceReceive, {
        global: { mocks: { $t: translate }, stubs: commonStubs },
      })
      await flushPromises()

      expect(mockStartSession).toHaveBeenCalledTimes(2)
      expect(wrapper.get('[data-test="pair-receive-pin"]').text()).toBe(
        '222 222',
      )
      wrapper.unmount()
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('stops cleanly without auto-regenerating when pairing session creation fails', async () => {
    mockStartSession.mockRejectedValue(new Error('Network error'))

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(mockStartSession).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-test="pair-receive-error"]').text()).toBe(
      enUS.pairDevice.statusFailed,
    )
    expect(
      wrapper.find('[data-test="pair-receive-regenerate-btn"]').exists(),
    ).toBe(true)
    wrapper.unmount()
  })

  it('stops cleanly without looping when relay immediately returns expired (404)', async () => {
    mockStartSession.mockResolvedValue({
      sessionId: '33333333333333333333333333333333',
      pin: '333333',
      qrUri: 'lotus-pair:v1?s=33333333333333333333333333333333&p=333333&m=r',
      manualCode: '33333333333333333333333333333333-333333',
      expiresInSecs: 120,
    })
    mockReceiveOverRelay.mockResolvedValue({ ok: false, reason: 'expired' })

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(mockStartSession).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-test="pair-receive-error"]').text()).toBe(
      enUS.pairDevice.statusFailed,
    )
    expect(
      wrapper.find('[data-test="pair-receive-regenerate-btn"]').exists(),
    ).toBe(true)
    wrapper.unmount()
  })

  it('refuses to pair when this device already has an account', async () => {
    mockStatus.status = 'ready'
    mockStatus.account = { id: 'existing' }

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    expect(wrapper.find('[data-test="pair-has-account"]').exists()).toBe(true)
    expect(mockStartSession).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('never flashes pair-has-account while restoring a received account before showing Paired', async () => {
    mockStartSession.mockResolvedValue({
      sessionId: '44444444444444444444444444444444',
      pin: '444444',
      qrUri: 'lotus-pair:v1?s=44444444444444444444444444444444&p=444444&m=r',
      manualCode: '44444444444444444444444444444444-444444',
      expiresInSecs: 120,
    })
    mockReceiveOverRelay.mockResolvedValue({
      ok: true,
      bundle: { shares: ['ms12a', 'ms12b'] },
    })

    let resolveRestore!: (ok: boolean) => void
    mockRestore.mockImplementationOnce(
      () =>
        new Promise<boolean>(resolve => {
          resolveRestore = resolve
          // Simulate custody activating the restored account before restoreAccountFromExtensionBundle resolves.
          mockStatus.status = 'ready'
          mockStatus.account = { id: 'restored-acct' }
        }),
    )

    const wrapper = mount(PairDeviceReceive, {
      global: { mocks: { $t: translate }, stubs: commonStubs },
    })
    await flushPromises()

    // canReceive is now false while restoring is still in flight, but pair-has-account must not flash.
    expect(wrapper.find('[data-test="pair-has-account"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="pair-receive-complete"]').exists()).toBe(
      false,
    )

    resolveRestore(true)
    await flushPromises()

    expect(wrapper.find('[data-test="pair-has-account"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="pair-receive-complete"]').exists()).toBe(
      true,
    )
    wrapper.unmount()
  })
})
