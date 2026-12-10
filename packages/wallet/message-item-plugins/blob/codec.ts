import { encodeCanonical, isMimeType, MAX_PLUGIN_ITEM_PAYLOAD_BYTES } from '@frank/codec'
import type { BlobItem } from '@frank/cashweb/types/messages'
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
  type MessageItemDecodeContext,
} from '@frank/cashweb/message-items/registry'

/** Largest attachment. The CBOR map (header, keys, byte-string header and a filename of up to
 * 128 characters) always fits `MAX_PLUGIN_ITEM_PAYLOAD_BYTES` below this. */
export const MAX_BLOB_BYTES = MAX_PLUGIN_ITEM_PAYLOAD_BYTES - 1024
export const MAX_BLOB_FILENAME_CHARS = 128

/** A blob as carried on the wire: canonical CBOR map `{0: data, 1?: filename}` in the Type-27
 * frame, with the MIME type on the frame's MIME field. */
export type BlobWithFilename = BlobItem & { filename?: string }

/**
 * The basename of `name` made safe to offer as a download name, or `undefined` when nothing
 * usable remains: path components, control and bidirectional-override characters removed,
 * leading dots stripped, at most 128 characters (whole code points).
 */
export function sanitizeBlobFilename(name: string): string | undefined {
  const base = name.split(/[\\/]/).pop() ?? ''
  const cleaned = [
    ...base
      .normalize('NFC')
      .replace(
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ufffd]/gu,
        '',
      )
      .replace(/^[\s.]+|\s+$/g, ''),
  ]
    .slice(0, MAX_BLOB_FILENAME_CHARS)
    .join('')
    .replace(/\s+$/, '')
  return cleaned === '' ? undefined : cleaned
}

function isCleanFilename(value: unknown): value is string {
  return typeof value === 'string' && sanitizeBlobFilename(value) === value
}

export const blobCodec = {
  encode(item: BlobWithFilename): Uint8Array {
    if (
      item.type !== 'blob' ||
      !isMimeType(item.mimeType) ||
      !(item.data instanceof Uint8Array) ||
      item.data.length > MAX_BLOB_BYTES ||
      (item.filename !== undefined && !isCleanFilename(item.filename))
    )
      throw new MessageItemEncodeError(
        'blob',
        'expected native bytes within the size limit, a canonical MIME type and an optional sanitized filename of at most 128 characters',
      )
    const map = new Map<number, Uint8Array | string>([[0, Uint8Array.from(item.data)]])
    if (item.filename !== undefined) map.set(1, item.filename)
    const encoded = encodeCanonical(map)
    if (encoded.length > MAX_PLUGIN_ITEM_PAYLOAD_BYTES)
      throw new MessageItemEncodeError('blob', 'encoded blob exceeds 512 KiB')
    return encoded
  },
  decode(data: Uint8Array, context: MessageItemDecodeContext): BlobWithFilename {
    if (
      !isMimeType(context.mimeType) ||
      !(data instanceof Uint8Array) ||
      data.length > MAX_PLUGIN_ITEM_PAYLOAD_BYTES
    )
      throw new MessageItemDecodeError(
        'blob',
        'expected a canonical CBOR map within 512 KiB and a canonical MIME type',
      )
    const map = context.budget.decodeCbor(data, 'blob')
    if (!(map instanceof Map)) throw new MessageItemDecodeError('blob', 'expected a map')
    for (const key of map.keys())
      if (key !== 0n && key !== 1n)
        throw new MessageItemDecodeError('blob', `unknown key ${String(key)}`)
    const bytes = map.get(0n)
    const filename = map.get(1n)
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_BLOB_BYTES)
      throw new MessageItemDecodeError('blob', 'expected attachment bytes within the size limit')
    if (filename !== undefined && !isCleanFilename(filename))
      throw new MessageItemDecodeError('blob', 'expected a sanitized filename of at most 128 characters')
    return {
      type: 'blob',
      mimeType: context.mimeType,
      data: Uint8Array.from(bytes),
      ...(filename === undefined ? {} : { filename }),
    }
  },
}
