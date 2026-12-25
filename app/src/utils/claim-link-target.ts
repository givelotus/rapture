import { parseClaimLink } from '../../../packages/wallet/claim-link'

const MAX_CLAIM_LINK_LENGTH = 2048

/**
 * Extracts a normalized `/onboard#claim=<token>` route target from a scanned or
 * pasted bearer claim link (`https://.../#claim=...`, `/onboard#claim=...`, or
 * `#claim=...`). Returns `null` for anything that does not parse as a valid
 * bearer claim link.
 */
export function extractClaimLinkRouteTarget(raw: string): string | null {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed || trimmed.length > MAX_CLAIM_LINK_LENGTH) return null
  const match = /(?:^|[#&])claim=([A-Za-z0-9\-_]+)/.exec(trimmed)
  const token = match?.[1]
  if (!token) return null
  const parsed = parseClaimLink(trimmed) ?? parseClaimLink(`#claim=${token}`)
  if (!parsed) return null
  return `/onboard#claim=${token}`
}
