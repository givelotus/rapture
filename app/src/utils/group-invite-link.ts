/**
 * Single-hash revocable group invite link encoding & encrypted preview helpers (`C3`).
 *
 * Format: `https://<brandOrigin>/#/join-group?p=<base64url(JSON(GroupInviteLinkPayload))>`
 * Neither `inviteToken` nor `previewKey` is ever sent in HTTP request paths/headers;
 * the relay only receives `pk_invite` and the ciphertext of the preview.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { randomBytes } from '@frank/crypto-box'
import {
  bytesToHex,
  deriveGroupInviteKeys,
  hexToBytes,
  type GroupAvatar,
} from '@frank/cashweb/groups/group-crypto'
import { normalizeGroupRelayOrigin } from '@frank/cashweb/groups/group-relay-client'
import { getActiveBrand } from '../config/brand'

export const GROUP_INVITE_PREVIEW_AEAD_DOMAIN = 'frank-group-invite-preview-v1'

export interface GroupInviteLinkPayload {
  groupId: string
  homeRelay: string
  /** 32-byte hex secret; derives `(sk_invite, pk_invite)` client-side only. */
  inviteToken: string
  /** 32-byte hex AEAD key used solely to encrypt/decrypt the group preview. */
  previewKey: string
}

export interface GroupInvitePreviewData {
  groupName: string
  description?: string
  avatar?: GroupAvatar
  memberCount: number
}

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  const base64 =
    typeof globalThis.btoa === 'function'
      ? globalThis.btoa(binary)
      : Buffer.from(bytes).toString('base64')
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  }
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

function previewAad(groupIdHex: string): Uint8Array {
  const domain = utf8Encoder.encode(GROUP_INVITE_PREVIEW_AEAD_DOMAIN)
  const gid = hexToBytes(groupIdHex)
  const out = new Uint8Array(domain.length + gid.length)
  out.set(domain, 0)
  out.set(gid, domain.length)
  return out
}

/** Build a single-hash `/#/join-group?p=...` invite URL on the active brand origin. */
export function buildGroupInviteUrl(
  payload: GroupInviteLinkPayload,
  originOverride?: string,
): string {
  const origin = (
    originOverride ??
    getActiveBrand().accountSyncOrigin ??
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://rapture.im')
  ).replace(/\/+$/, '')
  const encoded = bytesToBase64Url(utf8Encoder.encode(JSON.stringify(payload)))
  return `${origin}/#/join-group?p=${encoded}`
}

/** Decode and validate the `p` query parameter from `/#/join-group?p=...`. */
export function parseGroupInvitePayload(
  encoded: string,
): GroupInviteLinkPayload {
  const trimmed = encoded.trim()
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('Invalid group invite link')
  }
  const parsed = JSON.parse(
    utf8Decoder.decode(base64UrlToBytes(trimmed)),
  ) as Partial<GroupInviteLinkPayload>
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.groupId !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(parsed.groupId) ||
    typeof parsed.homeRelay !== 'string' ||
    typeof parsed.inviteToken !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(parsed.inviteToken) ||
    typeof parsed.previewKey !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(parsed.previewKey)
  ) {
    throw new Error('Invalid group invite link')
  }
  return {
    groupId: parsed.groupId.toLowerCase(),
    homeRelay: normalizeGroupRelayOrigin(parsed.homeRelay),
    inviteToken: parsed.inviteToken.toLowerCase(),
    previewKey: parsed.previewKey.toLowerCase(),
  }
}

/** Encrypt the public group preview under `previewKey` (`nonce_24 || ciphertext_tag`). */
export function encryptGroupInvitePreview(
  groupIdHex: string,
  preview: GroupInvitePreviewData,
  previewKeyHex: string,
  nonce: Uint8Array = randomBytes(24),
): string {
  const key = hexToBytes(previewKeyHex)
  if (key.length !== 32 || nonce.length !== 24) {
    throw new Error('Invalid invite preview key or nonce')
  }
  const plaintext = utf8Encoder.encode(JSON.stringify(preview))
  const ciphertext = xchacha20poly1305(
    key,
    nonce,
    previewAad(groupIdHex),
  ).encrypt(plaintext)
  const combined = new Uint8Array(nonce.length + ciphertext.length)
  combined.set(nonce, 0)
  combined.set(ciphertext, nonce.length)
  return bytesToHex(combined)
}

/** Decrypt the relay's `encryptedPreview` hex using `previewKey`. */
export function decryptGroupInvitePreview(
  groupIdHex: string,
  encryptedPreviewHex: string,
  previewKeyHex: string,
): GroupInvitePreviewData {
  const raw = hexToBytes(encryptedPreviewHex)
  const key = hexToBytes(previewKeyHex)
  if (raw.length < 24 + 16 || key.length !== 32) {
    throw new Error('Invalid encrypted group invite preview')
  }
  const nonce = raw.slice(0, 24)
  const ciphertext = raw.slice(24)
  const plaintext = xchacha20poly1305(
    key,
    nonce,
    previewAad(groupIdHex),
  ).decrypt(ciphertext)
  const parsed = JSON.parse(
    utf8Decoder.decode(plaintext),
  ) as Partial<GroupInvitePreviewData>
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.groupName !== 'string' ||
    !parsed.groupName.trim() ||
    typeof parsed.memberCount !== 'number' ||
    !Number.isFinite(parsed.memberCount)
  ) {
    throw new Error('Invalid decrypted group invite preview')
  }
  return {
    groupName: parsed.groupName,
    ...(typeof parsed.description === 'string'
      ? { description: parsed.description }
      : {}),
    ...(parsed.avatar &&
    (parsed.avatar.mimeType === 'image/webp' ||
      parsed.avatar.mimeType === 'image/png') &&
    typeof parsed.avatar.dataBase64 === 'string'
      ? { avatar: parsed.avatar }
      : {}),
    memberCount: Math.max(0, Math.floor(parsed.memberCount)),
  }
}

/** Generate fresh random `inviteToken` + `previewKey` and derived `inviteId`/`pkInviteHex`. */
export function createFreshGroupInviteMaterial(): {
  inviteTokenBytes: Uint8Array
  inviteTokenHex: string
  previewKeyHex: string
  inviteId: string
  pkInviteHex: string
} {
  const inviteTokenBytes = randomBytes(32)
  const previewKeyBytes = randomBytes(32)
  const keys = deriveGroupInviteKeys(inviteTokenBytes)
  return {
    inviteTokenBytes,
    inviteTokenHex: bytesToHex(inviteTokenBytes),
    previewKeyHex: bytesToHex(previewKeyBytes),
    inviteId: keys.inviteId,
    pkInviteHex: keys.pkInviteHex,
  }
}

/** Build a safe `data:` URI for a validated `GroupAvatar`, or `null` if absent/invalid. */
export function groupAvatarDataUrl(
  avatar: GroupAvatar | undefined | null,
): string | null {
  if (
    !avatar ||
    (avatar.mimeType !== 'image/webp' && avatar.mimeType !== 'image/png') ||
    typeof avatar.dataBase64 !== 'string' ||
    !avatar.dataBase64
  ) {
    return null
  }
  return `data:${avatar.mimeType};base64,${avatar.dataBase64}`
}
