/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import ChatInput, {
  normalizeRecorderMime,
  quantizeWaveformSamples,
} from './ChatInput.vue'
import enUS from '../../i18n/en-us'

jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    chainIdentifier: 'monad-testnet',
    unit: 'MON',
    toDisplayAmount: (n: bigint) => n.toString(),
    fromDisplayAmount: (s: string) => {
      try {
        return BigInt(s)
      } catch {
        return 0n
      }
    },
  },
  getChainRegistryEntry: (id: string) =>
    id === 'monad-testnet' ? { kind: 'monad' } : undefined,
}))

jest.mock('../../stores/oracle', () => ({
  useSafeOracleStore: () => ({
    getAvu: () => 0,
    formatAvuAmount: () => '',
    valueStaleAgeMs: () => undefined,
  }),
}))

const slotted = (tag: string) =>
  defineComponent({
    inheritAttrs: false,
    setup(_, { slots, attrs }) {
      return () => h(tag, attrs, slots.default?.())
    },
  })

const QBtn = defineComponent({
  inheritAttrs: false,
  props: ['icon'],
  setup:
    (props, { attrs, slots }) =>
    () =>
      h('button', { ...attrs, 'data-icon': props.icon }, slots.default?.()),
})

const QInput = defineComponent({
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(props, { emit, expose }) {
    const el = ref<HTMLInputElement>()
    expose({ focus: () => el.value?.focus() })
    return () =>
      h('input', {
        ref: el,
        value: props.modelValue,
        onInput: (e: Event) =>
          emit('update:modelValue', (e.target as HTMLInputElement).value),
      })
  },
})

function t(key: string): string {
  const parts = key.split('.')
  let cur: unknown = enUS
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in cur) {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return key
    }
  }
  return typeof cur === 'string' ? cur : key
}

const globalOptions = {
  stubs: {
    UiButton: QBtn,
    UiInput: QInput,
    UiIcon: slotted('span'),
    UiAvatar: slotted('div'),
    UiBadge: slotted('span'),
    UiChip: slotted('div'),
    UiList: slotted('div'),
    UiListItem: slotted('div'),
    UiMenu: defineComponent({
      inheritAttrs: false,
      setup(_, { slots, attrs }) {
        return () =>
          h('div', attrs, [
            slots.trigger?.(),
            slots.default?.({ close: () => undefined }),
          ])
      },
    }),
    UiTooltip: defineComponent({
      inheritAttrs: false,
      props: ['content'],
      setup(props, { slots, attrs }) {
        return () =>
          h('span', attrs, [
            slots.default?.(),
            slots.content?.() ?? props.content,
          ])
      },
    }),
    UiToolbar: slotted('div'),
    UiSlider: slotted('div'),
  },
  mocks: { $t: t },
}

describe('ChatInput Wave 4 edit bar & voice-note recording', () => {
  it('strips codec parameters to bare MIME and quantizes 64 waveform bars', () => {
    expect(normalizeRecorderMime('audio/webm;codecs=opus', 'audio/ogg')).toBe(
      'audio/webm',
    )
    expect(
      normalizeRecorderMime('audio/mp4; codecs="mp4a.40.2"', 'audio/webm'),
    ).toBe('audio/mp4')
    expect(normalizeRecorderMime('audio/unknown', 'audio/ogg')).toBe(
      'audio/ogg',
    )

    const bars = quantizeWaveformSamples([10, 120, 250, 40])
    expect(bars).toHaveLength(64)
    expect(bars.every(b => b >= 0 && b <= 255)).toBe(true)
  })

  it('renders edit bar and emits submitEdit / cancelEdit instead of sendMessage', async () => {
    const targetDigest = 'a'.repeat(64)
    const wrapper = mount(ChatInput, {
      props: {
        message: 'Updated text body',
        stampAmount: '0',
        editingMessage: {
          payloadDigest: targetDigest,
          text: 'Original text body',
        },
      },
      global: globalOptions,
    })

    expect(wrapper.find('[data-testid="chat-edit-bar"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="chat-edit-bar-preview"]').text()).toBe(
      'Original text body',
    )
    expect(wrapper.find('[data-testid="chat-voice-record-btn"]').exists()).toBe(
      false,
    )
    ;(wrapper.vm as unknown as { sendMessage: () => void }).sendMessage()
    expect(wrapper.emitted('submitEdit')).toEqual([
      [{ payloadDigest: targetDigest, text: 'Updated text body' }],
    ])
    expect(wrapper.emitted('sendMessage')).toBeUndefined()

    await wrapper.get('[data-testid="chat-edit-cancel"]').trigger('click')
    expect(wrapper.emitted('cancelEdit')).toHaveLength(1)
  })

  it('records audio via MediaRecorder, strips MIME params, and emits voice-note sendFollowUp', async () => {
    const stopTrack = jest.fn()
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream

    let recorderInstance: {
      state: string
      mimeType: string
      ondataavailable: ((e: { data: Blob }) => void) | null
      onstop: (() => void) | null
      start: jest.Mock
      stop: () => void
    } | null = null

    class FakeMediaRecorder {
      static isTypeSupported(mime: string) {
        return mime === 'audio/webm;codecs=opus'
      }
      state = 'inactive'
      mimeType = 'audio/webm;codecs=opus'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      start = jest.fn(() => {
        this.state = 'recording'
      })
      stop() {
        this.state = 'inactive'
        this.onstop?.()
      }
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        recorderInstance = this
      }
    }

    const origMediaRecorder = (globalThis as Record<string, unknown>)
      .MediaRecorder
    const origMediaDevices = navigator.mediaDevices
    ;(globalThis as Record<string, unknown>).MediaRecorder = FakeMediaRecorder
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockResolvedValue(fakeStream),
      },
    })

    try {
      const wrapper = mount(ChatInput, {
        props: {
          message: '',
          stampAmount: '0',
        },
        global: globalOptions,
      })

      const micBtn = wrapper.get('[data-testid="chat-voice-record-btn"]')
      await micBtn.trigger('click')
      await Promise.resolve()
      await wrapper.vm.$nextTick()

      expect(
        wrapper.find('[data-testid="chat-voice-recording-bar"]').exists(),
      ).toBe(true)
      expect(recorderInstance).not.toBeNull()

      const audioChunk = new Blob([Uint8Array.of(0xde, 0xad, 0xbe, 0xef)], {
        type: 'audio/webm;codecs=opus',
      })
      if (typeof audioChunk.arrayBuffer !== 'function') {
        Object.defineProperty(audioChunk, 'arrayBuffer', {
          value: async () => Uint8Array.of(0xde, 0xad, 0xbe, 0xef).buffer,
        })
      }
      const origBlob = globalThis.Blob
      globalThis.Blob = class PatchedBlob extends origBlob {
        async arrayBuffer() {
          return Uint8Array.of(0xde, 0xad, 0xbe, 0xef).buffer
        }
      } as typeof Blob

      try {
        recorderInstance!.ondataavailable?.({ data: audioChunk })
        await wrapper.get('[data-testid="chat-voice-send"]').trigger('click')
        await new Promise(r => setTimeout(r, 20))

        const emitted = wrapper.emitted('sendFollowUp')
        expect(emitted).toBeDefined()
        const payload = emitted![0][0] as {
          items: Array<{
            type: string
            mimeType: string
            data: Uint8Array
            waveform: number[]
            codec?: string
          }>
        }
        expect(payload.items).toHaveLength(1)
        expect(payload.items[0].type).toBe('voice-note')
        expect(payload.items[0].mimeType).toBe('audio/webm')
        expect(payload.items[0].codec).toBe('opus')
        expect(payload.items[0].waveform).toHaveLength(64)
        expect(payload.items[0].data).toEqual(
          Uint8Array.of(0xde, 0xad, 0xbe, 0xef),
        )
        expect(stopTrack).toHaveBeenCalled()
      } finally {
        globalThis.Blob = origBlob
      }
    } finally {
      ;(globalThis as Record<string, unknown>).MediaRecorder = origMediaRecorder
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      })
    }
  })
})

describe('ChatInput @mention autocomplete (Wave 5 C7)', () => {
  const candidates = [
    {
      address: '0x1111111111111111111111111111111111111111',
      displayName: 'Alice Nakamoto',
      username: 'alice',
    },
    {
      address: '0x2222222222222222222222222222222222222222',
      displayName: 'Bob Builder',
      username: 'bob',
    },
    {
      address: '0x3333333333333333333333333333333333333333',
      displayName: 'Charlie',
      username: 'charlie',
    },
  ]

  it('opens on @ in groups, ignores email addresses, navigates via ArrowDown/ArrowUp/Enter/Tab, and supports click & Escape', async () => {
    const wrapper = mount(ChatInput, {
      global: globalOptions,
      props: {
        groupMode: true,
        message: 'email alice@example.com',
        mentionCandidates: candidates,
      },
    })

    // Email address never triggers mention popup
    expect(wrapper.find('[data-testid="chat-mention-popup"]').exists()).toBe(
      false,
    )

    // Typing @ after whitespace opens listbox with all 3 candidates
    await wrapper.setProps({ message: 'Hey @' })
    const popup = wrapper.get('[data-testid="chat-mention-popup"]')
    expect(popup.attributes('role')).toBe('listbox')
    let options = wrapper.findAll('[data-testid="chat-mention-option"]')
    expect(options).toHaveLength(3)
    expect(options[0].attributes('aria-selected')).toBe('true')

    // ArrowDown selects second candidate (Bob Builder), Enter inserts canonical token without sending
    const input = wrapper.get('input')
    await input.trigger('keydown', { key: 'ArrowDown' })
    options = wrapper.findAll('[data-testid="chat-mention-option"]')
    expect(options[1].attributes('aria-selected')).toBe('true')

    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('sendMessage')).toBeUndefined()
    const updates = wrapper.emitted('update:message')!
    expect(updates[updates.length - 1]).toEqual([
      'Hey @[Bob Builder](mention:0x2222222222222222222222222222222222222222) ',
    ])

    // Filtering as you type + Tab selection
    await wrapper.setProps({ message: 'Hey @cha' })
    options = wrapper.findAll('[data-testid="chat-mention-option"]')
    expect(options).toHaveLength(1)
    expect(options[0].text()).toContain('Charlie')
    await input.trigger('keydown', { key: 'Tab' })
    const afterTab = wrapper.emitted('update:message')!
    expect(afterTab[afterTab.length - 1]).toEqual([
      'Hey @[Charlie](mention:0x3333333333333333333333333333333333333333) ',
    ])

    // Click selection
    await wrapper.setProps({ message: '@al' })
    await wrapper.get('[data-testid="chat-mention-option"]').trigger('click')
    const afterClick = wrapper.emitted('update:message')!
    expect(afterClick[afterClick.length - 1]).toEqual([
      '@[Alice Nakamoto](mention:0x1111111111111111111111111111111111111111) ',
    ])

    // Escape dismisses popup without canceling an active edit
    await wrapper.setProps({
      editingMessage: { payloadDigest: 'a'.repeat(64), text: 'Original' },
      message: 'Updated @bo',
    })
    expect(wrapper.find('[data-testid="chat-mention-popup"]').exists()).toBe(
      true,
    )
    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-testid="chat-mention-popup"]').exists()).toBe(
      false,
    )
    expect(wrapper.emitted('cancelEdit')).toBeUndefined()
  })

  it('sends on Enter, preserves Shift+Enter for newlines, and cancels edit on Escape', async () => {
    const wrapper = mount(ChatInput, {
      props: {
        message: 'Hello world',
        stampAmount: '0',
      },
      global: globalOptions,
    })
    const input = wrapper.get('input')

    // Shift+Enter does not send
    await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('sendMessage')).toBeUndefined()

    // Plain Enter sends
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('sendMessage')).toEqual([['Hello world']])

    // Escape cancels edit when editingMessage is active
    await wrapper.setProps({
      editingMessage: { payloadDigest: 'b'.repeat(64), text: 'Before' },
    })
    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('cancelEdit')).toHaveLength(1)
  })
})
