import {
  encodeFrame,
  encodeCanonical,
  encodePluginMessageItem,
  projectPluginMessageItem,
  standaloneItemBudget,
  validateFrame,
  toHex,
  TYPE_MESSAGE_CONTENT_REVISION,
  MESSAGE_CONTENT_REVISION,
} from '@frank/codec'
import {
  pluginCapabilitiesNotYetAvailable,
  MessageItemDecodeError,
  MessageItemEncodeError,
} from '@frank/cashweb/message-items/registry'
import { createDefaultMessageItemRegistry } from '../default-registry'
import { encodeItemFrames, decodeItemFrames } from '../wire'
import {
  MAX_BLOB_BYTES,
  MAX_BLOB_FILENAME_CHARS,
  sanitizeBlobFilename,
} from './codec'
const registry = createDefaultMessageItemRegistry(
  pluginCapabilitiesNotYetAvailable,
)
function read(frames: Uint8Array[]) {
  const parsed = validateFrame(
    encodeFrame(
      {
        typeId: TYPE_MESSAGE_CONTENT_REVISION,
        schemaVersion: 1,
        minReaderVersion: 1,
      },
      new Map<number, string | Uint8Array[]>([
        [MESSAGE_CONTENT_REVISION.network, 'frank'],
        [MESSAGE_CONTENT_REVISION.items, frames],
      ]),
    ),
  )
  if (
    parsed.kind !== 'parsed' ||
    parsed.typed?.type !== TYPE_MESSAGE_CONTENT_REVISION
  )
    throw new Error('expected revision')
  return decodeItemFrames(registry, parsed.typed.items, standaloneItemBudget())
}
it('carries exact opaque native bytes and one MIME header, including empty and non-UTF8 payloads', () => {
  for (const data of [
    new Uint8Array(),
    Uint8Array.of(0, 255, 128),
    new Uint8Array(MAX_BLOB_BYTES).fill(255),
  ]) {
    const item = {
      type: 'blob' as const,
      mimeType: 'application/octet-stream',
      data,
    }
    const frames = encodeItemFrames(registry, [item])
    expect(read(frames)).toEqual([item])
    const frame = validateFrame(frames[0])
    if (frame.kind !== 'parsed') throw new Error('expected parsed frame')
    // The frame payload is the canonical CBOR map `{0: data}`, not the bare bytes.
    expect(projectPluginMessageItem(frame)).toEqual({
      itemType: 'blob',
      mimeType: item.mimeType,
      data: encodeCanonical(new Map([[0, data]])),
    })
  }
})
it('keeps MIME metadata separate from another plugin payload', () => {
  const item = {
    type: 'reply' as const,
    payloadDigest: 'ab'.repeat(32),
    mimeType: 'application/x-frank-reference',
  }
  expect(read(encodeItemFrames(registry, [item]))).toEqual([item])
})
it.each([
  '',
  'IMAGE/PNG',
  'image/*',
  'image/png;foo=bar',
  'text/html\r\nX: yes',
  'a/' + 'x'.repeat(127),
])('refuses invalid MIME %j', mimeType => {
  expect(() =>
    registry.encodeItem({ type: 'blob', mimeType, data: new Uint8Array() }),
  ).toThrow(MessageItemEncodeError)
})
it('refuses oversized bytes and missing MIME before execution', () => {
  expect(() =>
    registry.encodeItem({
      type: 'blob',
      mimeType: 'image/png',
      data: new Uint8Array(MAX_BLOB_BYTES + 1),
    }),
  ).toThrow(MessageItemEncodeError)
  expect(() =>
    registry.decodeItem('blob', Uint8Array.of(0), {
      budget: standaloneItemBudget(),
    }),
  ).toThrow(MessageItemDecodeError)
  const malformed = encodePluginMessageItem({
    itemType: 'blob',
    data: Uint8Array.of(255),
  })
  expect(read([malformed])[0]).toMatchObject({
    type: 'unsupported',
    itemType: 'blob',
  })
})
it('preserves unknown plugins and retired image entries as unsupported frames', () => {
  for (const itemType of ['unknown-binary', 'image']) {
    const frame = encodePluginMessageItem({
      itemType,
      mimeType: 'application/x-example',
      data: Uint8Array.of(255, 0),
    })
    expect(read([frame])[0]).toMatchObject({
      type: 'unsupported',
      itemType,
      frame: toHex(frame),
    })
  }
})

it('rejects optional MIME on a dedicated frame rather than silently dropping it', () => {
  expect(() =>
    encodeItemFrames(registry, [
      { type: 'text', text: 'hello', mimeType: 'text/plain' },
    ]),
  ).toThrow('MIME metadata requires the generic plugin carrier')
})
it('the conservative sizing allowance covers the maximum MIME header', () => {
  const [frame] = encodeItemFrames(registry, [
    { type: 'blob', mimeType: 'a/' + 'b'.repeat(125), data: new Uint8Array() },
  ])
  expect(frame.length).toBeLessThanOrEqual(192)
})

it('copies Buffer and subarray inputs into owned native bytes', () => {
  const data = Buffer.from([1, 0, 255, 2]).subarray(1, 3)
  const encoded = registry.encodeItem({
    type: 'blob',
    mimeType: 'application/octet-stream',
    data,
  })
  data.fill(42)
  expect(encoded.bytes).toEqual(
    encodeCanonical(new Map([[0, Uint8Array.of(0, 255)]])),
  )
  expect(Buffer.isBuffer(encoded.bytes)).toBe(false)
})

it('does not let many individually valid blobs exceed the enclosing 8 MiB message', () => {
  const item = {
    type: 'blob' as const,
    mimeType: 'application/octet-stream',
    data: new Uint8Array(MAX_BLOB_BYTES),
  }
  expect(() =>
    encodeItemFrames(
      registry,
      Array.from({ length: 17 }, () => item),
    ),
  ).toThrow(MessageItemEncodeError)
})

describe('blob filename', () => {
  const base = {
    type: 'blob' as const,
    mimeType: 'application/pdf',
    data: Uint8Array.of(1, 2, 3),
  }
  const decodeBytes = (bytes: Uint8Array) =>
    registry.decodeItem('blob', bytes, {
      budget: standaloneItemBudget(),
      mimeType: 'application/pdf',
    })

  it('round trips a sanitized filename as map key 1 and omits it when absent', () => {
    const item = { ...base, filename: 'report 2024.pdf' }
    expect(read(encodeItemFrames(registry, [item]))).toEqual([item])
    expect(registry.encodeItem(item).bytes).toEqual(
      encodeCanonical(
        new Map<number, Uint8Array | string>([
          [0, base.data],
          [1, 'report 2024.pdf'],
        ]),
      ),
    )
    expect(read(encodeItemFrames(registry, [base]))).toEqual([base])
  })

  it('round trips a maximum-length filename with maximum data inside 512 KiB', () => {
    const filename = '界'.repeat(MAX_BLOB_FILENAME_CHARS)
    const item = {
      ...base,
      filename,
      data: new Uint8Array(MAX_BLOB_BYTES).fill(7),
    }
    expect(read(encodeItemFrames(registry, [item]))).toEqual([item])
    expect(registry.encodeItem(item).bytes.length).toBeLessThanOrEqual(524_288)
  })

  it.each([
    ['empty', ''],
    ['a path', 'dir/file.txt'],
    ['a windows path', 'C:\\x\\file.txt'],
    ['a dotfile traversal', '..'],
    ['leading dots', '.hidden'],
    ['control characters', 'a\u0000b.txt'],
    ['a bidi override', 'a\u202egnp.exe'],
    ['trailing space', 'a.txt '],
    ['over 128 chars', 'a'.repeat(MAX_BLOB_FILENAME_CHARS + 1)],
  ])('refuses an unsanitized filename: %s', (_name, filename) => {
    expect(() => registry.encodeItem({ ...base, filename })).toThrow(
      MessageItemEncodeError,
    )
  })

  it('refuses unsanitized filenames, unknown keys, and non-map bodies on decode', () => {
    const dirty = encodeCanonical(
      new Map<number, Uint8Array | string>([
        [0, base.data],
        [1, '../etc/passwd'],
      ]),
    )
    expect(() => decodeBytes(dirty)).toThrow(MessageItemDecodeError)
    expect(() =>
      decodeBytes(
        encodeCanonical(
          new Map<number, Uint8Array | number>([
            [0, base.data],
            [2, 1],
          ]),
        ),
      ),
    ).toThrow(MessageItemDecodeError)
    expect(() =>
      decodeBytes(encodeCanonical(new Map<number, string>([[0, 'text']]))),
    ).toThrow(MessageItemDecodeError)
    expect(() =>
      decodeBytes(
        encodeCanonical(new Map<number, Uint8Array>([[1, base.data]])),
      ),
    ).toThrow(MessageItemDecodeError)
    expect(() => decodeBytes(base.data)).toThrow(MessageItemDecodeError)
  })

  it('sanitizeBlobFilename keeps the basename and trims safely', () => {
    expect(sanitizeBlobFilename('a/b\\c.txt')).toBe('c.txt')
    expect(sanitizeBlobFilename('  ..x.png ')).toBe('x.png')
    expect(sanitizeBlobFilename('///')).toBeUndefined()
    expect(sanitizeBlobFilename('x'.repeat(300))).toHaveLength(
      MAX_BLOB_FILENAME_CHARS,
    )
    expect(sanitizeBlobFilename('😀'.repeat(200))).toBe(
      '😀'.repeat(MAX_BLOB_FILENAME_CHARS),
    )
  })
})
