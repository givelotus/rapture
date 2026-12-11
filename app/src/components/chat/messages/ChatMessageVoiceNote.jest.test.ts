/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import ChatMessageVoiceNote from './ChatMessageVoiceNote.vue'
import type { VoiceNoteItem } from '@frank/cashweb/types/messages'

describe('ChatMessageVoiceNote.vue', () => {
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL

  beforeEach(() => {
    URL.createObjectURL = jest.fn(() => 'blob:mock-voice-url')
    URL.revokeObjectURL = jest.fn()
  })

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
  })

  const makeItem = (over: Partial<VoiceNoteItem> = {}): VoiceNoteItem => ({
    type: 'voice-note',
    mimeType: 'audio/ogg',
    data: Uint8Array.of(1, 2, 3, 4),
    durationMs: 14_000,
    waveform: Array.from({ length: 64 }, (_, i) => i * 4),
    codec: 'opus',
    ...over,
  })

  it('renders 64 waveform bars, formatted duration, and cycles 1x/1.5x/2x speed', async () => {
    const wrapper = mount(ChatMessageVoiceNote, {
      props: { item: makeItem() },
      global: {
        mocks: {
          $t: (key: string, params?: Record<string, string>) =>
            params?.speed ? `${key}:${params.speed}` : key,
        },
      },
    })

    expect(wrapper.find('[data-testid="chat-voice-note"]').exists()).toBe(true)
    expect(wrapper.findAll('.chat-voice-note__bar')).toHaveLength(64)
    expect(wrapper.get('[data-testid="chat-voice-note-duration"]').text()).toBe(
      '0:14',
    )

    const speedBtn = wrapper.get('[data-testid="chat-voice-note-speed"]')
    expect(speedBtn.text()).toBe('1x')
    await speedBtn.trigger('click')
    expect(speedBtn.text()).toBe('1.5x')
    await speedBtn.trigger('click')
    expect(speedBtn.text()).toBe('2x')
    await speedBtn.trigger('click')
    expect(speedBtn.text()).toBe('1x')
  })

  it('toggles play/pause and scrubs via waveform slider', async () => {
    const wrapper = mount(ChatMessageVoiceNote, {
      props: { item: makeItem({ durationMs: 20_000 }) },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
      },
    })

    const audio = wrapper.get('audio').element as HTMLAudioElement
    const playSpy = jest
      .spyOn(audio, 'play')
      .mockImplementation(async () => undefined)
    const pauseSpy = jest
      .spyOn(audio, 'pause')
      .mockImplementation(() => undefined)

    await wrapper.get('[data-testid="chat-voice-note-play"]').trigger('click')
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="chat-voice-note-play"]').trigger('click')
    expect(pauseSpy).toHaveBeenCalledTimes(1)

    const waveform = wrapper.get('[data-testid="chat-voice-note-waveform"]')
    Object.defineProperty(waveform.element, 'getBoundingClientRect', {
      value: () => ({ left: 0, width: 200, top: 0, height: 28 }),
    })
    await waveform.trigger('click', { clientX: 100 })
    expect(wrapper.get('[data-testid="chat-voice-note-duration"]').text()).toBe(
      '0:10 / 0:20',
    )
  })
})
