import type { VoiceNoteItem } from "@frank/cashweb/types/messages";

export {
  VOICE_NOTE_ITEM_TYPE,
  VOICE_NOTE_MIME_TYPES,
  VOICE_NOTE_MAX_BYTES,
  VOICE_NOTE_MAX_DURATION_MS,
  VOICE_NOTE_WAVEFORM_BARS,
  bareVoiceNoteMime,
  voiceNoteCodec,
  type VoiceNoteMimeType,
} from "./codec";
export { formatVoiceNoteDuration, initVoiceNotePlugin } from "./plugin";

export type VoiceNoteValue = Omit<VoiceNoteItem, "type">;

export function voiceNoteItem(value: VoiceNoteValue): VoiceNoteItem {
  return {
    type: "voice-note",
    ...value,
  };
}
