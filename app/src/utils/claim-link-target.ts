import { parseClaimLink } from '../../../packages/wallet/claim-link'

const MAX_CLAIM_LINK_LENGTH = 2048

function extractTokenFromFragment(fragment: string): string | null {
  const withoutHash = fragment.startsWith('#') ? fragment.slice(1) : fragment
  const withoutLeadingSlash = withoutHash.startsWith('/')
    ? withoutHash.slice(1)
    : withoutHash
  const subHashIndex = withoutLeadingSlash.indexOf('#')
  const candidate =
    subHashIndex >= 0
      ? withoutLeadingSlash.slice(subHashIndex + 1)
      : withoutLeadingSlash
  const match = /(?:^|&)claim=([A-Za-z0-9\-_]+)(?:&|$)/.exec(candidate)
  return match?.[1] ?? null
}

/**
 * Extracts a normalized `/onboard#claim=<token>` route target from a scanned or
 * pasted bearer claim link (`https://.../#claim=...`, `https://.../#/claim=...`,
 * `/onboard#claim=...`, `#claim=...`, or `#/claim=...`).
 *
 * Security invariant: bearer secrets must only appear in the URL fragment
 * (`#...`), never in a query string (`?claim=...` or `&claim=...` before `#`).
 */
export function extractClaimLinkRouteTarget(raw: string): string | null {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed || trimmed.length > MAX_CLAIM_LINK_LENGTH) return null

  if (/^https?:\/\//i.test(trimmed)) {
    if (!parseClaimLink(trimmed)) return null
    let parsedUrl: URL
    try {
      parsedUrl = new URL(trimmed)
    } catch {
      return null
    }
    if (!parsedUrl.hash) return null
    const token = extractTokenFromFragment(parsedUrl.hash)
    return token ? `/onboard#claim=${token}` : null
  }

  if (trimmed.startsWith('?')) return null
  const hashIndex = trimmed.indexOf('#')
  const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed
  if (/[?&]claim=/i.test(beforeHash)) return null

  if (hashIndex >= 0) {
    const fragment = trimmed.slice(hashIndex)
    const token = extractTokenFromFragment(fragment)
    if (!token) return null
    return parseClaimLink(fragment) ? `/onboard#claim=${token}` : null
  }

  if (/^claim=[A-Za-z0-9\-_]+(?:&|$)/.test(trimmed)) {
    const token = extractTokenFromFragment(trimmed)
    if (!token) return null
    return parseClaimLink(trimmed) ? `/onboard#claim=${token}` : null
  }

  return null
}
