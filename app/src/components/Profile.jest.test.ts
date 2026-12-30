/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import ProfileComponent from './Profile.vue'

const mockReceiveAddress = ref('')
const mockStampChain = ref({ unit: 'tXPI' })
jest.mock('../composables/useStampReceiveAddress', () => ({
  useStampReceiveAddress: () => ({
    address: mockReceiveAddress,
    loading: ref(false),
    stampChain: mockStampChain,
  }),
}))
jest.mock('../utils/own-address', () => ({
  useReactiveOwnCanonicalAddress: () => ref(null),
}))
jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: jest.fn(async () => undefined),
}))
import { copyToClipboard } from 'src/utils/clipboard'

const defaultStubs = {
  'qrcode-vue': {
    props: ['value'],
    template: '<div data-test="mock-qrcode" :data-value="value" />',
  },
}

describe('Profile.vue component avatar handling', () => {
  let mockDrawImage: jest.Mock
  let originalImage: any

  beforeEach(() => {
    jest.clearAllMocks()
    mockDrawImage = jest.fn()
    HTMLCanvasElement.prototype.getContext = jest.fn(() => ({
      drawImage: mockDrawImage,
      fillRect: jest.fn(),
      fillStyle: '',
    })) as any
    HTMLCanvasElement.prototype.toDataURL = jest.fn((format = 'image/webp') => {
      return `data:${format};base64,RESIZED_AVATAR`
    })

    originalImage = window.Image
    class MockImage {
      crossOrigin = ''
      width = 960
      height = 960
      naturalWidth = 960
      naturalHeight = 960
      complete = true
      _src = ''
      onload: ((e: any) => void) | null = null
      get src() {
        return this._src
      }
      set src(val: string) {
        this._src = val
        if (this.onload) {
          this.onload({ target: this })
        }
      }
    }
    window.Image = MockImage as any
  })

  afterEach(() => {
    window.Image = originalImage
  })

  it('shows profile and identity editing without duplicating account sync', () => {
    const wrapper = mount(ProfileComponent, {
      global: { mocks: { $t: (key: string) => key }, stubs: defaultStubs },
    })
    expect(wrapper.find('[data-test="profile-sync-account"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="profile-tab-edit"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="profile-tab-identity"]').exists()).toBe(
      true,
    )
    wrapper.unmount()
  })

  it('shows the username plainly in the editor and identity card', () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        avatar: 'data:image/webp;base64,EXISTING',
        username: 'alice_99',
        identityAddress: '0x1234567890abcdef1234567890abcdef12345678',
      },
      global: { mocks: { $t: (key: string) => key }, stubs: defaultStubs },
    })
    expect(
      wrapper.get('[data-test="profile-input-username"]').attributes('prefix'),
    ).toBeUndefined()
    expect(wrapper.vm.$data.internalUsername).toBe('alice_99')
    wrapper.unmount()
  })

  it('resizes default avatar on creation when no avatar is provided', async () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        avatar: '',
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: defaultStubs,
      },
    })

    expect(wrapper.vm.$data.internalAvatar).toContain(
      'data:image/webp;base64,RESIZED_AVATAR',
    )
    expect(mockDrawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      512,
      512,
    )
    expect(wrapper.vm.$data.internalAvatar.length).toBeLessThanOrEqual(65536)
  })

  it('cycles the original bundled avatar at profile display resolution', async () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        avatar: 'data:image/webp;base64,EXISTING',
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: defaultStubs,
      },
    })

    ;(wrapper.vm as any).cycleAvatarRight()
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.$data.internalAvatar).toContain(
      'data:image/webp;base64,RESIZED_AVATAR',
    )
    expect(wrapper.emitted('update:avatar')).toBeTruthy()
  })

  it('processes file upload, downscales and emits compressed data URL', async () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        avatar: '',
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: defaultStubs,
      },
    })

    const blob = new Blob(['sample-avatar-bytes'], { type: 'image/jpeg' })
    const file = new File([blob], 'photo.jpg', { type: 'image/jpeg' })

    await (wrapper.vm as any).$options.watch.avatarPath.call(wrapper.vm, file)
    await wrapper.vm.$nextTick()

    expect(wrapper.vm.$data.internalAvatar).toContain(
      'data:image/webp;base64,RESIZED_AVATAR',
    )
    expect(mockDrawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      512,
      512,
    )
    expect(wrapper.vm.$data.internalAvatar.length).toBeLessThanOrEqual(65536)
  })

  it('validates username handle and emits normalized handle', async () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        username: 'alice',
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: defaultStubs,
      },
    })

    // Username rule check
    expect((wrapper.vm as any).usernameRule('valid_user1')).toBe(true)
    expect((wrapper.vm as any).usernameRule('@valid_user1')).toBe(true)
    expect((wrapper.vm as any).usernameRule('ab')).toBe(
      'profile.invalidUsername',
    )
    expect((wrapper.vm as any).usernameRule('invalid user')).toBe(
      'profile.invalidUsername',
    )

    // Normalization and emit
    ;(wrapper.vm as any).internalUsername = '@Alice_99'
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:username')?.[0]).toEqual(['alice_99'])
  })

  it("shows the relay's refusal of a username on the username field, and nothing when there is none", async () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        username: 'alice',
        usernameError: 'That username is already taken.',
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: defaultStubs,
      },
    })
    const field = wrapper.find('[data-test="profile-input-username"]')
    expect(field.classes()).toContain('ui-input--error')
    expect(field.get('.ui-input__error').text()).toBe(
      'That username is already taken.',
    )

    await wrapper.setProps({ usernameError: '' })
    expect(
      wrapper.find('[data-test="profile-input-username"]').classes(),
    ).not.toContain('ui-input--error')
  })

  it('says under the username field that a held name stays held when the field is cleared or changed', async () => {
    const wrapper = mount(ProfileComponent, {
      props: { username: 'alice', heldUsername: 'alice' },
      global: {
        mocks: {
          $t: (key: string, params?: Record<string, unknown>) =>
            params ? `${key}:${JSON.stringify(params)}` : key,
        },
        stubs: defaultStubs,
      },
    })
    // Typed name is the held one: the ordinary hint.
    expect((wrapper.vm as any).usernameHint).toBe('profile.usernameHint')

    for (const typed of ['', 'alice2']) {
      ;(wrapper.vm as any).internalUsername = typed
      await wrapper.vm.$nextTick()
      expect((wrapper.vm as any).usernameHint).toBe(
        'profile.usernameStillHeld:{"username":"alice"}',
      )
    }

    // An account that holds no name gets the ordinary hint whatever is typed.
    await wrapper.setProps({ heldUsername: '' })
    expect((wrapper.vm as any).usernameHint).toBe('profile.usernameHint')
  })

  it('refuses a display name that starts with @, under the existing display-name rule', async () => {
    const wrapper = mount(ProfileComponent, {
      props: { name: 'Alice' },
      global: {
        mocks: { $t: (key: string) => key },
        stubs: defaultStubs,
      },
    })
    expect((wrapper.vm as any).nameRule('@qwen')).toBe(
      'profile.nameStartsWithAt',
    )
    expect((wrapper.vm as any).nameRule('  @qwen')).toBe(
      'profile.nameStartsWithAt',
    )
    expect((wrapper.vm as any).nameRule('Qwen @ home')).toBe(true)
  })

  it('manages interactive links list (add, remove, emit)', async () => {
    const wrapper = mount(ProfileComponent, {
      props: {
        links: [
          { type: 'website', url: 'https://example.com', label: 'My Site' },
        ],
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
        stubs: defaultStubs,
      },
    })

    expect(wrapper.findAll('[data-test="profile-link-row"]').length).toBe(1)
    expect((wrapper.vm as any).internalLinks.length).toBe(1)

    // Click Add Link button adds row and emits update:links
    await wrapper.find('[data-test="profile-add-link"]').trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('[data-test="profile-link-row"]').length).toBe(2)
    expect((wrapper.vm as any).internalLinks.length).toBe(2)
    expect((wrapper.vm as any).internalLinks[1]).toEqual({
      type: 'website',
      url: '',
      label: '',
    })
    expect(wrapper.emitted('update:links')).toBeTruthy()
    expect(wrapper.emitted('update:links')?.[0]).toEqual([
      [
        { type: 'website', url: 'https://example.com', label: 'My Site' },
        { type: 'website', url: '', label: '' },
      ],
    ])

    // Modify link
    ;(wrapper.vm as any).internalLinks[1].type = 'github'
    ;(wrapper.vm as any).internalLinks[1].url = 'https://github.com/alice'
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:links')).toBeTruthy()

    // Click remove link button on first link
    await wrapper
      .findAll('[data-test="profile-remove-link"]')[0]
      .trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('[data-test="profile-link-row"]').length).toBe(1)
    expect((wrapper.vm as any).internalLinks.length).toBe(1)
    expect((wrapper.vm as any).internalLinks[0].type).toBe('github')
  })

  describe('Identity & QR code tab', () => {
    it('follows ?tab=identity when the route changes while mounted', async () => {
      const route = jest
        .requireActual('vue')
        .reactive({ query: {} as Record<string, string> })
      const wrapper = mount(ProfileComponent, {
        props: {
          name: 'Shammah',
          identityAddress: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
        },
        global: {
          mocks: { $t: (key: string) => key, $route: route },
          stubs: defaultStubs,
        },
      })
      expect((wrapper.vm as any).tab).toBe('profile')
      route.query = { tab: 'identity' }
      await wrapper.vm.$nextTick()
      expect((wrapper.vm as any).tab).toBe('identity')
      route.query = {}
      await wrapper.vm.$nextTick()
      expect((wrapper.vm as any).tab).toBe('profile')
    })

    it('shares the matching address and QR for contacts and the active Stamp wallet', async () => {
      mockReceiveAddress.value = 'txpi1profiletest'
      mockStampChain.value = { unit: 'tXPI' }
      const wrapper = mount(ProfileComponent, {
        props: {
          name: 'Shammah',
          username: 'shammah',
          avatar: 'data:image/webp;base64,AVATAR',
          identityAddress: '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
        },
        global: {
          mocks: {
            $t: (key: string) => key,
          },
          stubs: defaultStubs,
        },
      })

      expect(wrapper.find('[data-test="profile-tab-identity"]').exists()).toBe(
        true,
      )
      expect(
        wrapper.find('[data-test="profile-panel-identity"]').exists(),
      ).toBe(true)

      const identityTab = wrapper.get(
        '[role="tab"]:has([data-test="profile-tab-identity"])',
      )
      await identityTab.trigger('mousedown', { button: 0, ctrlKey: false })
      expect(identityTab.attributes('aria-selected')).toBe('true')
      const qr = wrapper.get('[data-test="profile-identity-qr"]')
      expect(qr.attributes('data-value')).toBe(
        '0x10239E8fbFD030Da11Df8f452984Ebfb894d0DC3',
      )

      const receiveTab = wrapper.get(
        '[role="tab"]:has([data-test="profile-tab-receive"])',
      )
      await receiveTab.trigger('mousedown', { button: 0, ctrlKey: false })
      expect(receiveTab.attributes('aria-selected')).toBe('true')
      const receiveQr = wrapper.get('[data-test="profile-receive-qr"]')
      expect(receiveQr.attributes('data-value')).toBe('txpi1profiletest')
      await wrapper
        .get('[data-test="profile-copy-receive-btn"]')
        .trigger('click')
      expect(copyToClipboard).toHaveBeenLastCalledWith('txpi1profiletest')

      mockReceiveAddress.value = ''
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-test="profile-receive-qr"]').exists()).toBe(
        false,
      )
      expect(
        wrapper
          .get('[data-test="profile-copy-receive-btn"]')
          .attributes('disabled'),
      ).toBeDefined()

      mockReceiveAddress.value = '0x0123456789abcdef0123456789abcdef01234567'
      mockStampChain.value = { unit: 'MONT' }
      await wrapper.vm.$nextTick()
      expect(
        wrapper
          .get('[data-test="profile-receive-qr"]')
          .attributes('data-value'),
      ).toBe(mockReceiveAddress.value)
      wrapper.unmount()
      mockReceiveAddress.value = ''
    })
  })
})

test('avatar user click uses UiInput public file picker without touching its root element', async () => {
  const pickFiles = jest.fn(),
    click = jest.fn()
  const wrapper = mount(ProfileComponent, {
    props: { avatar: 'data:image/webp;base64,EXISTING' },
    global: {
      mocks: { $t: (key: string) => key },
      stubs: {
        ...defaultStubs,
        UiInput: {
          props: ['modelValue', 'type'],
          setup: () => ({ pickFiles }),
          template: '<input :type="type || \'text\'" />',
        },
      },
    },
  })
  wrapper.get('input[type="file"]').element.addEventListener('click', click)
  expect(pickFiles).not.toHaveBeenCalled()
  await wrapper.get('[data-test="profile-choose-avatar-btn"]').trigger('click')
  expect(pickFiles).toHaveBeenCalledTimes(1)
  expect(click).not.toHaveBeenCalled()
  wrapper.unmount()
  wrapper.vm.chooseAvatar(new Event('click'))
  expect(pickFiles).toHaveBeenCalledTimes(1)
})

test('shows one labeled avatar upload button alongside the photo choices', () => {
  const wrapper = mount(ProfileComponent, {
    props: { avatar: 'data:image/webp;base64,EXISTING' },
    global: { mocks: { $t: (key: string) => key }, stubs: defaultStubs },
  })
  expect(
    wrapper.get('[data-test="profile-choose-avatar-btn"]').text(),
  ).toContain('profile.uploadAvatar')
  expect(wrapper.get('[data-test="profile-add-link"]').classes()).toContain(
    'profile-add-link-btn',
  )
  wrapper.unmount()
})

test('uses opaque non-overlapping tab panels and ellipsized identity address input (#2187)', () => {
  const wrapper = mount(ProfileComponent, {
    props: {
      avatar: 'data:image/webp;base64,EXISTING',
      identityAddress: '0x1234567890abcdef1234567890abcdef12345678',
    },
    global: { mocks: { $t: (key: string) => key }, stubs: defaultStubs },
  })
  const tabPanels = wrapper.get('[data-test="tab-panels"]')
  expect(tabPanels.classes()).toContain('profile-tab-panels')
  expect(tabPanels.classes()).not.toContain('bg-transparent')
  expect(tabPanels.attributes('animated')).toBeUndefined()

  const addressInput = wrapper.get(
    '[data-test="profile-identity-address-input"]',
  )
  expect(addressInput.classes()).toContain('identity-address-input')
  expect(wrapper.find('[data-test="profile-copy-identity-btn"]').exists()).toBe(
    true,
  )
  wrapper.unmount()
})

test('groups identity fields alongside the avatar and spans bio, account type, and links full width below', () => {
  const wrapper = mount(ProfileComponent, {
    props: { avatar: 'data:image/webp;base64,EXISTING' },
    global: { mocks: { $t: (key: string) => key }, stubs: defaultStubs },
  })
  const topRow = wrapper.get('[data-test="profile-edit-top"]')
  expect(topRow.find('[data-test="profile-input-name"]').exists()).toBe(true)
  expect(topRow.find('[data-test="profile-input-username"]').exists()).toBe(
    true,
  )
  expect(topRow.find('[data-test="profile-input-location"]').exists()).toBe(
    true,
  )
  expect(topRow.find('[data-test="profile-choose-avatar-btn"]').exists()).toBe(
    true,
  )
  expect(topRow.find('[data-test="profile-input-bio"]').exists()).toBe(false)

  const details = wrapper.get('[data-test="profile-edit-details"]')
  expect(details.find('[data-test="profile-input-bio"]').exists()).toBe(true)
  expect(
    details.find('[data-test="profile-select-account-type"]').exists(),
  ).toBe(true)
  expect(details.find('[data-test="profile-add-link"]').exists()).toBe(true)
  wrapper.unmount()
})
