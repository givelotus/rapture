/**
 * `voice-note`: a recorded audio message. Application item (Type-27) whose bare MIME type
 * (`audio/webm`, `audio/ogg` or `audio/mp4`, no parameters) travels in the frame's MIME field
 * and whose CBOR payload is `{0: data, 1: durationMs, 2: waveform, 3?: codec}`.
 *
 * In memory `data` is lowercase hex (JSON-safe application value); on the wire it is a CBOR
 * byte string. Build outgoing items with {@link voiceNoteItem}, which sets the frame MIME from
 * the value so the two cannot disagree.
 */
import { isMimeType } from '@frank/codec'
import type { ApplicationMessageItem } from '@frank/cashweb/types/messages'
import {
  hexBytes,
  int,
  listOf,
  oneOf,
  opt,
  req,
} from '@frank/cashweb/message-items/cbor-fields'
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
  type ApplicationItemPlugin,
} from '@frank/cashweb/message-items/registry'
import { applicationPayloadPlugin } from '../shared/application-payload'

export const VOICE_NOTE_ITEM_TYPE = 'voice-note' as const
export const VOICE_NOTE_MIME_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4'] as const
export const VOICE_NOTE_MAX_BYTES = 384 * 1024
export const VOICE_NOTE_MAX_DURATION_MS = 120_000
export const VOICE_NOTE_WAVEFORM_BARS = 64

export type VoiceNoteMimeType = (typeof VOICE_NOTE_MIME_TYPES)[number]

export interface VoiceNotePayload {
  /** Lowercase hex of the audio bytes. */
  data: string
  durationMs: number
  /** 64 amplitude bars, each `0..255`. */
  waveform: number[]
  codec?: 'opus' | 'aac'
}

/** The value of a voice-note item: the payload plus the frame MIME type. */
export interface VoiceNoteValue extends VoiceNotePayload {
  mimeType: VoiceNoteMimeType
}

const payloadPlugin = applicationPayloadPlugin<VoiceNotePayload>(
  VOICE_NOTE_ITEM_TYPE,
  {
    data: req(0, hexBytes(1, VOICE_NOTE_MAX_BYTES)),
    durationMs: req(1, int(0, VOICE_NOTE_MAX_DURATION_MS)),
    waveform: req(
      2,
      listOf(int(0, 255), VOICE_NOTE_WAVEFORM_BARS, VOICE_NOTE_WAVEFORM_BARS),
    ),
    codec: opt(3, oneOf('opus', 'aac')),
  },
  () => 'Voice message',
)

function bareVoiceMime(value: unknown): VoiceNoteMimeType | undefined {
  return typeof value === 'string' &&
    isMimeType(value) &&
    (VOICE_NOTE_MIME_TYPES as readonly string[]).includes(value)
    ? (value as VoiceNoteMimeType)
    : undefined
}

function requireMime(value: unknown, error: typeof MessageItemEncodeError | typeof MessageItemDecodeError): VoiceNoteMimeType {
  const mime = bareVoiceMime(value)
  if (!mime)
    throw new error(
      VOICE_NOTE_ITEM_TYPE,
      `expected mimeType ${VOICE_NOTE_MIME_TYPES.join(', ')} without parameters`,
    )
  return mime
}

export const voiceNotePlugin: ApplicationItemPlugin<VoiceNoteValue> = {
  itemType: VOICE_NOTE_ITEM_TYPE,
  read(value) {
    const { mimeType, ...rest } = (value ?? {}) as VoiceNoteValue
    return {
      ...payloadPlugin.read(rest),
      mimeType: requireMime(mimeType, MessageItemDecodeError),
    }
  },
  encode(value) {
    requireMime(value.mimeType, MessageItemEncodeError)
    const { mimeType: _mimeType, ...rest } = value
    return payloadPlugin.encode(rest)
  },
  decode(bytes, context) {
    const mimeType = requireMime(context.mimeType, MessageItemDecodeError)
    return { ...payloadPlugin.decode(bytes, context), mimeType }
  },
  previewText(value) {
    const seconds = Math.round(value.durationMs / 1000)
    return `Voice message (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')})`
  },
}

export function createVoiceNotePlugin(): ApplicationItemPlugin<VoiceNoteValue> {
  return voiceNotePlugin
}

/** The message item to send: value plus the same MIME on the frame's MIME field. */
export function voiceNoteItem(value: VoiceNoteValue): ApplicationMessageItem & { mimeType: string } {
  return {
    type: 'application',
    itemType: VOICE_NOTE_ITEM_TYPE,
    value,
    mimeType: value.mimeType,
  }
}
