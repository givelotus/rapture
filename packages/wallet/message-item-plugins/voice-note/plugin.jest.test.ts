import { standaloneItemBudget } from "@frank/codec";
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
} from "@frank/cashweb/message-items/registry";
import { actionRegistry, roundTrip } from "../shared/action-plugins.testutil";
import {
  VOICE_NOTE_MAX_BYTES,
  VOICE_NOTE_MAX_DURATION_MS,
  voiceNoteItem,
  type VoiceNoteValue,
} from "./index";

const registry = actionRegistry();
const note = (over: Partial<VoiceNoteValue> = {}): VoiceNoteValue => ({
  mimeType: "audio/webm",
  data: Uint8Array.of(0xa1, 0xb2, 0xc3),
  durationMs: 14_000,
  waveform: Array.from({ length: 64 }, (_, i) => i * 4),
  codec: "opus",
  ...over,
});

describe("voice-note codec", () => {
  it.each(["audio/webm", "audio/ogg", "audio/mp4"] as const)(
    "round trips %s with bare MIME on the frame",
    (mimeType) => {
      const item = voiceNoteItem(note({ mimeType }));
      const { encoded, item: decoded } = roundTrip(registry, item);
      expect(encoded.mimeType).toBe(mimeType);
      expect(decoded).toEqual(item);
    }
  );

  it("round trips without codec and at the limits", () => {
    const { codec: _codec, ...bare } = note();
    for (const value of [
      bare,
      note({
        durationMs: VOICE_NOTE_MAX_DURATION_MS,
        data: new Uint8Array(VOICE_NOTE_MAX_BYTES).fill(0xff),
      }),
    ])
      expect(
        roundTrip(registry, voiceNoteItem(value as VoiceNoteValue)).item
      ).toEqual(voiceNoteItem(value as VoiceNoteValue));
  });

  it.each([
    "audio/webm;codecs=opus",
    "audio/mpeg",
    "AUDIO/WEBM",
    "video/webm",
    "audio/*",
    "",
  ])("refuses MIME %j", (mime) => {
    expect(() =>
      registry.encodeItem(voiceNoteItem(note({ mimeType: mime as never })))
    ).toThrow(MessageItemEncodeError);
  });

  it("refuses decoding without or with a wrong frame MIME", () => {
    const { bytes } = registry.encodeItem(voiceNoteItem(note()));
    for (const mimeType of [undefined, "audio/mpeg", "audio/webm;codecs=opus"])
      expect(() =>
        registry.decodeItem("voice-note", bytes, {
          budget: standaloneItemBudget(),
          mimeType,
        })
      ).toThrow(MessageItemDecodeError);
  });

  it("refuses out-of-range and malformed payloads", () => {
    for (const bad of [
      note({ data: new Uint8Array(0) }),
      note({ data: "zz" as never }),
      note({ data: new Uint8Array(VOICE_NOTE_MAX_BYTES + 1) }),
      note({ durationMs: VOICE_NOTE_MAX_DURATION_MS + 1 }),
      note({ durationMs: -1 }),
      note({ durationMs: 1.5 }),
      note({ waveform: new Array(63).fill(0) }),
      note({ waveform: new Array(65).fill(0) }),
      note({ waveform: new Array(64).fill(256) }),
      note({ waveform: new Array(64).fill(-1) }),
      note({ codec: "mp3" as never }),
      { ...note(), extra: 1 } as never,
    ])
      expect(() => registry.encodeItem(voiceNoteItem(bad))).toThrow(
        MessageItemEncodeError
      );
  });

  it("previews the duration", () => {
    expect(registry.previewText(voiceNoteItem(note()))).toBe(
      "Voice message (0:14)"
    );
    expect(
      registry.previewText(voiceNoteItem(note({ durationMs: 95_000 })))
    ).toBe("Voice message (1:35)");
  });
});
