import { expand, extract } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha256.js'
import {
  deriveDomainRoot,
  type DomainRoot,
  type ExtendedDomainPurpose,
} from './index.js'

const ROOT_LENGTH = 32
const OUTPUT_LENGTH = 32
const MAX_IDENTITY_SLOT_INDEX = 0x7fffffff
const IDENTITY_SLOT_SALT_LABEL = 'frank/identity-slot/v1'

function ascii(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code > 0x7f) throw new Error('Identity slot constants must be ASCII')
    bytes[index] = code
  }
  return bytes
}

function snapshotRoot(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== ROOT_LENGTH) {
    throw new Error('Frank account root must contain exactly 32 bytes')
  }
  return Uint8Array.from(value)
}

export const IDENTITY_SLOT_SALT = ascii(IDENTITY_SLOT_SALT_LABEL)

/**
 * Derives a deterministic 32-byte identity root for `slotIndex` from a 32-byte master root.
 *
 * - `slotIndex === 0`: returns a copy of `masterRoot` unchanged (100% backwards-compatible
 *   with existing accounts and Codex32 backups).
 * - `slotIndex >= 1`: derives `HKDF-SHA256(ikm=masterRoot, salt=IDENTITY_SLOT_SALT,
 *   info="frank/identity-slot/v1/" + slotIndex, length=32)`.
 */
export function deriveIdentityRoot(
  masterRoot: Uint8Array,
  slotIndex: number,
): Uint8Array {
  const root = snapshotRoot(masterRoot)
  if (
    typeof slotIndex !== 'number' ||
    !Number.isSafeInteger(slotIndex) ||
    slotIndex < 0 ||
    slotIndex > MAX_IDENTITY_SLOT_INDEX
  ) {
    root.fill(0)
    throw new Error(
      `Identity slot index must be an integer between 0 and ${MAX_IDENTITY_SLOT_INDEX}`,
    )
  }
  if (slotIndex === 0) {
    return root
  }
  let prk: Uint8Array | undefined
  try {
    prk = extract(sha256, root, ascii(IDENTITY_SLOT_SALT_LABEL))
    return expand(
      sha256,
      prk,
      ascii(`${IDENTITY_SLOT_SALT_LABEL}/${slotIndex}`),
      OUTPUT_LENGTH,
    )
  } finally {
    root.fill(0)
    prk?.fill(0)
  }
}

/**
 * Derives a domain root for a specific identity slot by first deriving the slot root via
 * `deriveIdentityRoot(masterRoot, slotIndex)` and then invoking `deriveDomainRoot`.
 */
export function deriveIdentitySlotDomainRoot<
  Purpose extends ExtendedDomainPurpose,
>(
  masterRoot: Uint8Array,
  slotIndex: number,
  purpose: Purpose,
): DomainRoot<Purpose> {
  const slotRoot = deriveIdentityRoot(masterRoot, slotIndex)
  try {
    return deriveDomainRoot(slotRoot, purpose)
  } finally {
    slotRoot.fill(0)
  }
}
