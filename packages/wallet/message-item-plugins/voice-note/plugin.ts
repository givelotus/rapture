import type { VoiceNoteItem } from "@frank/cashweb/types/messages";
import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { voiceNoteCodec, VOICE_NOTE_ITEM_TYPE } from "./codec";

export function formatVoiceNoteDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function initVoiceNotePlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities
): void {
  requirePluginCapabilities(VOICE_NOTE_ITEM_TYPE, capabilities);
  registry.register<VoiceNoteItem>({
    type: VOICE_NOTE_ITEM_TYPE,
    hydrate: (raw) => raw,
    previewText: (value) =>
      `Voice message (${formatVoiceNoteDuration(value.durationMs)})`,
    encode: voiceNoteCodec.encode,
    decode: voiceNoteCodec.decode,
  });
}
