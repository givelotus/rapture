import { isMimeType } from "@frank/codec";
import type {
  VoiceNoteItem,
  VoiceNoteMimeType,
} from "@frank/cashweb/types/messages";
import {
  cborItemCodec,
  int,
  listOf,
  oneOf,
  opt,
  req,
  type Field,
} from "@frank/cashweb/message-items/cbor-fields";
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
  type MessageItemDecodeContext,
} from "@frank/cashweb/message-items/registry";

export const VOICE_NOTE_ITEM_TYPE = "voice-note" as const;
export const VOICE_NOTE_MIME_TYPES = [
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
] as const;
export const VOICE_NOTE_MAX_BYTES = 384 * 1024;
export const VOICE_NOTE_MAX_DURATION_MS = 120_000;
export const VOICE_NOTE_WAVEFORM_BARS = 64;

export type { VoiceNoteMimeType };

const audioBytesField: Field<Uint8Array> = {
  enc: (v, path) => {
    if (
      !(v instanceof Uint8Array) ||
      v.length < 1 ||
      v.length > VOICE_NOTE_MAX_BYTES
    )
      throw new Error(`${path}: expected 1..${VOICE_NOTE_MAX_BYTES} bytes`);
    return Uint8Array.from(v);
  },
  dec: (v, path) => {
    if (
      !(v instanceof Uint8Array) ||
      v.length < 1 ||
      v.length > VOICE_NOTE_MAX_BYTES
    )
      throw new Error(`${path}: expected 1..${VOICE_NOTE_MAX_BYTES} bytes`);
    return Uint8Array.from(v);
  },
};

interface VoiceNoteCborBody {
  type: "voice-note";
  data: Uint8Array;
  durationMs: number;
  waveform: number[];
  codec?: "opus" | "aac";
}

const innerCodec = cborItemCodec<VoiceNoteCborBody>(VOICE_NOTE_ITEM_TYPE, {
  data: req(0, audioBytesField),
  durationMs: req(1, int(0, VOICE_NOTE_MAX_DURATION_MS)),
  waveform: req(
    2,
    listOf(int(0, 255), VOICE_NOTE_WAVEFORM_BARS, VOICE_NOTE_WAVEFORM_BARS)
  ),
  codec: opt(3, oneOf("opus", "aac")),
});

export function bareVoiceNoteMime(
  value: unknown
): VoiceNoteMimeType | undefined {
  return typeof value === "string" &&
    isMimeType(value) &&
    (VOICE_NOTE_MIME_TYPES as readonly string[]).includes(value)
    ? (value as VoiceNoteMimeType)
    : undefined;
}

function requireMime(
  value: unknown,
  error: typeof MessageItemEncodeError | typeof MessageItemDecodeError
): VoiceNoteMimeType {
  const mime = bareVoiceNoteMime(value);
  if (!mime)
    throw new error(
      VOICE_NOTE_ITEM_TYPE,
      `expected mimeType ${VOICE_NOTE_MIME_TYPES.join(", ")} without parameters`
    );
  return mime;
}

export const voiceNoteCodec = {
  encode(item: VoiceNoteItem): Uint8Array {
    if (item?.type !== VOICE_NOTE_ITEM_TYPE)
      throw new MessageItemEncodeError(
        VOICE_NOTE_ITEM_TYPE,
        "item.type: expected voice-note"
      );
    requireMime(item.mimeType, MessageItemEncodeError);
    return innerCodec.encode(item);
  },
  decode(bytes: Uint8Array, context: MessageItemDecodeContext): VoiceNoteItem {
    const mimeType = requireMime(context.mimeType, MessageItemDecodeError);
    const body = innerCodec.decode(bytes, context);
    return {
      type: VOICE_NOTE_ITEM_TYPE,
      mimeType,
      data: body.data,
      durationMs: body.durationMs,
      waveform: body.waveform,
      ...(body.codec === undefined ? {} : { codec: body.codec }),
    };
  },
};
