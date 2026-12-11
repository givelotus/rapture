/**
 * Pure `@mention` parsing, autocomplete filtering, segment splitting, and `@self` detection
 * (Wave 5 — `C7` part 2).
 *
 * Rules:
 * - Only recognizes `@` at the start of a string or immediately following whitespace
 *   (or opening punctuation `(` / `[` preceded by start/whitespace), NEVER inside email addresses
 *   such as `alice@example.com` or URLs.
 * - Supports canonical explicit tokens `@[Display Name](mention:<address>)`, raw `@0x<40hex>`
 *   / `@lotus_<addr>` chain addresses, and `@handle` / `@DisplayName` tokens matched against
 *   known candidates.
 * - Zero Vue, Pinia, or DOM imports.
 */

export interface MentionCandidate {
  address: string
  displayName: string
  username?: string
  avatar?: string
}

export interface ParsedMentionToken {
  /** Inclusive start index in `text`. */
  start: number
  /** Exclusive end index in `text`. */
  end: number
  /** Exact raw substring in `text`. */
  raw: string
  /** Visible chip label (without leading `@`, or short/full handle). */
  displayLabel: string
  /** Resolved canonical or raw address when known. */
  address?: string
  /** Resolved handle when matched by handle, federated `<local@domain>`, or bare `@handle`. */
  handle?: string
  kind: 'canonical' | 'address' | 'federated' | 'handle'
}

export type MentionTextSegment =
  | {
      kind: 'text'
      text: string
    }
  | {
      kind: 'mention'
      raw: string
      label: string
      address?: string
      isSelf: boolean
    }

export interface ActiveMentionQuery {
  /** Index of the triggering `@` or `<` character. */
  triggerIndex: number
  /** Cursor index where the query ends. */
  cursorIndex: number
  /** Characters typed after `@` or `<` up to the cursor. */
  query: string
  /** Which trigger character opened the query. */
  trigger: '@' | '<'
}

const FEDERATED_HANDLE_RE =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/
const ANGLE_FEDERATED_MENTION_BODY =
  /^<([A-Za-z0-9][A-Za-z0-9._-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)>/
const AT_FEDERATED_MENTION_BODY =
  /^@([A-Za-z0-9][A-Za-z0-9._-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)(?![A-Za-z0-9._@-])/
const CANONICAL_MENTION_BODY =
  /^@\[([^\][\r\n]{1,128})\]\(mention:([A-Za-z0-9_:-]{4,128})\)/
const EVM_ADDRESS_BODY = /^@(0x[0-9a-fA-F]{40})(?![A-Za-z0-9_])/
const LOTUS_ADDRESS_BODY = /^@(lotus_[A-Za-z0-9]{20,80})(?![A-Za-z0-9_])/
const HANDLE_BODY = /^@([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?![A-Za-z0-9._@-])/

function isValidBoundaryBeforeAt(text: string, atIndex: number): boolean {
  if (atIndex === 0) return true
  const prev = text[atIndex - 1]
  if (/\s/.test(prev)) return true
  if (
    (prev === '(' || prev === '[' || prev === '"' || prev === "'") &&
    (atIndex === 1 || /\s/.test(text[atIndex - 2]))
  ) {
    return true
  }
  return false
}

function unwrapHandle(raw: string | undefined): string {
  if (!raw) return ''
  let trimmed = raw.trim()
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    trimmed = trimmed.slice(1, -1).trim()
  }
  return trimmed.replace(/^@/, '')
}

export function normalizeFullHandle(raw: string | undefined): string {
  const clean = unwrapHandle(raw)
  if (!clean || !FEDERATED_HANDLE_RE.test(clean)) return ''
  return clean.toLowerCase()
}

function normalizeHandle(raw: string | undefined): string {
  const clean = unwrapHandle(raw)
  if (!clean) return ''
  const beforeDomain = clean.split('@')[0] ?? clean
  return beforeDomain.toLowerCase()
}

function normalizeAddr(raw: string | undefined): string {
  return (raw || '').trim().toLowerCase()
}

export function formatCanonicalMention(candidate: {
  displayName?: string
  username?: string
  address: string
}): string {
  const fullHandle = normalizeFullHandle(candidate.username)
  if (fullHandle) {
    return `<${fullHandle}>`
  }
  const cleanName = (
    candidate.displayName?.trim() ||
    unwrapHandle(candidate.username) ||
    candidate.address.trim()
  )
    .replace(/[\][\r\n()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  if (
    !cleanName ||
    cleanName.toLowerCase() === candidate.address.toLowerCase()
  ) {
    return `@${candidate.address}`
  }
  return `@[${cleanName}](mention:${candidate.address})`
}

/**
 * Detects an active `@query` or `<query` immediately preceding `cursorIndex` for composer autocomplete.
 * Returns `null` for email addresses (`alice@ex`), completed `<handle@domain>` or canonical tokens,
 * HTML closing tags (`</...`), inequalities (`x < 5`), or whitespace gaps.
 */
export function detectActiveMentionQuery(
  text: string,
  cursorIndex: number,
): ActiveMentionQuery | null {
  if (!text || cursorIndex < 1 || cursorIndex > text.length) return null
  const prefix = text.slice(0, cursorIndex)

  // Scan backwards for the nearest `@` or `<` at a valid word boundary.
  // Scanning past non-boundary `@` allows typing federated `@shammah@chancellor.dev` or `<shammah@chan`.
  let triggerIndex = -1
  let trigger: '@' | '<' = '@'
  for (let i = prefix.length - 1; i >= 0; i--) {
    const ch = prefix[i]
    if (ch === '\n' || ch === '\r' || ch === '>') {
      return null
    }
    if ((ch === '@' || ch === '<') && isValidBoundaryBeforeAt(text, i)) {
      triggerIndex = i
      trigger = ch
      break
    }
  }
  if (triggerIndex < 0) return null

  const afterTrigger = prefix.slice(triggerIndex + 1)
  // Do not trigger inside canonical `@[Name](mention:...)` or across newlines / brackets / closing tags
  if (/[\r\n[\]()<>]/.test(afterTrigger)) return null
  if (trigger === '<' && afterTrigger.startsWith('/')) return null
  // Allow up to one space for multi-word display name filtering, but no leading/double spaces
  if (afterTrigger.startsWith(' ') || /\s{2,}|\t/.test(afterTrigger)) {
    return null
  }
  // For `<` trigger, require at least one leading alphanumeric character if non-empty (ignore `<=`, `<-`, `<3`)
  if (
    trigger === '<' &&
    afterTrigger.length > 0 &&
    !/^[A-Za-z0-9]/.test(afterTrigger)
  ) {
    return null
  }
  if (afterTrigger.length > 64) return null
  return {
    triggerIndex,
    cursorIndex,
    query: afterTrigger,
    trigger,
  }
}

/**
 * Filters and ranks `candidates` against `query` (case-insensitive match on displayName,
 * `@handle`, or address prefix). Excludes `excludeAddress` (e.g., own address if desired) when passed.
 */
export function filterMentionCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
  options: { limit?: number; excludeAddress?: string } = {},
): MentionCandidate[] {
  const q = query.trim().toLowerCase().replace(/^[@<]/, '').replace(/>$/, '')
  const excluded = normalizeAddr(options.excludeAddress)
  const limit = options.limit ?? 8

  const seen = new Set<string>()
  const scored: Array<{ candidate: MentionCandidate; score: number }> = []

  for (const candidate of candidates) {
    const addr = normalizeAddr(candidate.address)
    if (!addr || (excluded && addr === excluded) || seen.has(addr)) continue
    seen.add(addr)

    const name = (candidate.displayName || '').trim().toLowerCase()
    const fullHandle = normalizeFullHandle(candidate.username)
    const handle = normalizeHandle(candidate.username)

    if (!q) {
      scored.push({ candidate, score: 10 })
      continue
    }

    let score = -1
    if (fullHandle && fullHandle === q) score = 105
    else if (handle && handle === q) score = 100
    else if (name && name === q) score = 95
    else if (fullHandle && fullHandle.startsWith(q)) score = 92
    else if (handle && handle.startsWith(q)) score = 85
    else if (name && name.startsWith(q)) score = 80
    else if (name && name.split(/\s+/).some(part => part.startsWith(q)))
      score = 70
    else if (addr.startsWith(q) || addr.replace(/^0x/, '').startsWith(q))
      score = 60
    else if (fullHandle && fullHandle.includes(q)) score = 50
    else if ((handle && handle.includes(q)) || (name && name.includes(q)))
      score = 40

    if (score >= 0) {
      scored.push({ candidate, score })
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.candidate.displayName.localeCompare(b.candidate.displayName) ||
      a.candidate.address.localeCompare(b.candidate.address),
  )

  return scored.slice(0, limit).map(entry => entry.candidate)
}

/**
 * Replaces the active `@query` range with the selected candidate's mention token plus a trailing space.
 */
export function applyMentionAutocomplete(
  text: string,
  active: ActiveMentionQuery,
  candidate: MentionCandidate,
): { text: string; cursorIndex: number } {
  const token = formatCanonicalMention(candidate)
  const before = text.slice(0, active.triggerIndex)
  const after = text.slice(active.cursorIndex)
  const needsSpace = after.length === 0 || !/^[\s.,!?;:)]/.test(after)
  const inserted = needsSpace ? `${token} ` : token
  return {
    text: `${before}${inserted}${after}`,
    cursorIndex: before.length + inserted.length,
  }
}

function buildCandidateLookups(candidates: readonly MentionCandidate[]) {
  const byAddress = new Map<string, MentionCandidate>()
  const byFullHandle = new Map<string, MentionCandidate>()
  const byHandle = new Map<string, MentionCandidate>()
  const bySlugName = new Map<string, MentionCandidate>()

  for (const c of candidates) {
    const addr = normalizeAddr(c.address)
    if (addr) byAddress.set(addr, c)
    const fullHandle = normalizeFullHandle(c.username)
    if (fullHandle && !byFullHandle.has(fullHandle)) {
      byFullHandle.set(fullHandle, c)
    }
    const handle = normalizeHandle(c.username)
    if (handle && !byHandle.has(handle)) byHandle.set(handle, c)
    const nameLower = (c.displayName || '').trim().toLowerCase()
    if (nameLower) {
      if (!bySlugName.has(nameLower)) bySlugName.set(nameLower, c)
      const collapsed = nameLower.replace(/\s+/g, '')
      if (collapsed && !bySlugName.has(collapsed)) {
        bySlugName.set(collapsed, c)
      }
    }
  }
  return { byAddress, byFullHandle, byHandle, bySlugName }
}

/**
 * Parses all valid `@mention` and `<local@domain>` tokens in `text`. Never matches inside email
 * addresses, code spans, HTML tags, or arbitrary mid-word `@` characters.
 */
export function parseMentionTokens(
  text: string,
  candidates: readonly MentionCandidate[] = [],
): ParsedMentionToken[] {
  if (!text || (!text.includes('@') && !text.includes('<'))) return []
  const { byAddress, byFullHandle, byHandle, bySlugName } =
    buildCandidateLookups(candidates)
  const tokens: ParsedMentionToken[] = []

  let inBackticks = false
  let i = 0
  while (i < text.length) {
    if (text[i] === '`') {
      inBackticks = !inBackticks
      i += 1
      continue
    }
    if (inBackticks) {
      i += 1
      continue
    }

    if (text[i] === '<' && isValidBoundaryBeforeAt(text, i)) {
      const rest = text.slice(i)
      const angleMatch = ANGLE_FEDERATED_MENTION_BODY.exec(rest)
      if (angleMatch) {
        const raw = angleMatch[0]
        const handleRaw = angleMatch[1]
        const matched = byFullHandle.get(handleRaw.toLowerCase())
        tokens.push({
          start: i,
          end: i + raw.length,
          raw,
          displayLabel: matched?.displayName?.trim() || handleRaw,
          ...(matched ? { address: matched.address } : {}),
          handle: handleRaw,
          kind: 'federated',
        })
        i += raw.length
        continue
      }
    }

    if (text[i] !== '@' || !isValidBoundaryBeforeAt(text, i)) {
      i += 1
      continue
    }

    const rest = text.slice(i)

    const canonicalMatch = CANONICAL_MENTION_BODY.exec(rest)
    if (canonicalMatch) {
      const raw = canonicalMatch[0]
      const label = canonicalMatch[1].trim()
      const addrRaw = canonicalMatch[2].trim()
      const known = byAddress.get(normalizeAddr(addrRaw))
      tokens.push({
        start: i,
        end: i + raw.length,
        raw,
        displayLabel: known?.displayName?.trim() || label,
        address: known?.address || addrRaw,
        kind: 'canonical',
      })
      i += raw.length
      continue
    }

    const evmMatch =
      EVM_ADDRESS_BODY.exec(rest) || LOTUS_ADDRESS_BODY.exec(rest)
    if (evmMatch) {
      const raw = evmMatch[0]
      const addrRaw = evmMatch[1]
      const known = byAddress.get(normalizeAddr(addrRaw))
      tokens.push({
        start: i,
        end: i + raw.length,
        raw,
        displayLabel: known?.displayName?.trim() || addrRaw,
        address: known?.address || addrRaw,
        kind: 'address',
      })
      i += raw.length
      continue
    }

    const atFederatedMatch = AT_FEDERATED_MENTION_BODY.exec(rest)
    if (atFederatedMatch) {
      const raw = atFederatedMatch[0]
      const handleRaw = atFederatedMatch[1]
      const matched = byFullHandle.get(handleRaw.toLowerCase())
      tokens.push({
        start: i,
        end: i + raw.length,
        raw,
        displayLabel: matched?.displayName?.trim() || handleRaw,
        ...(matched ? { address: matched.address } : {}),
        handle: handleRaw,
        kind: 'federated',
      })
      i += raw.length
      continue
    }

    const handleMatch = HANDLE_BODY.exec(rest)
    if (handleMatch) {
      let raw = handleMatch[0]
      let handleRaw = handleMatch[1]
      // Strip trailing sentence punctuation (`.`, `-`, `_`) when followed by end or whitespace
      const trimmedHandle = handleRaw.replace(/[._-]+$/, '')
      if (trimmedHandle.length > 0 && trimmedHandle.length < handleRaw.length) {
        const candidateExact =
          byHandle.get(handleRaw.toLowerCase()) ??
          bySlugName.get(handleRaw.toLowerCase())
        if (!candidateExact) {
          handleRaw = trimmedHandle
          raw = `@${handleRaw}`
        }
      }
      const lower = handleRaw.toLowerCase()
      const matched = byHandle.get(lower) ?? bySlugName.get(lower)
      tokens.push({
        start: i,
        end: i + raw.length,
        raw,
        displayLabel: matched?.displayName?.trim() || handleRaw,
        ...(matched ? { address: matched.address } : {}),
        handle: handleRaw,
        kind: 'handle',
      })
      i += raw.length
      continue
    }

    i += 1
  }

  return tokens
}

export interface SelfIdentityFacts {
  address?: string | null
  username?: string | null
  displayName?: string | null
}

export function isMentionTargetingSelf(
  token: Pick<ParsedMentionToken, 'address' | 'handle' | 'displayLabel'>,
  self: SelfIdentityFacts,
): boolean {
  const ownAddr = normalizeAddr(self.address ?? undefined)
  if (ownAddr && token.address && normalizeAddr(token.address) === ownAddr) {
    return true
  }
  const ownFullHandle = normalizeFullHandle(self.username ?? undefined)
  const tokenFullHandle = normalizeFullHandle(token.handle)
  if (ownFullHandle && tokenFullHandle) {
    return tokenFullHandle === ownFullHandle
  }
  const ownHandle = normalizeHandle(self.username ?? undefined)
  if (
    ownHandle &&
    token.handle &&
    !tokenFullHandle &&
    token.handle.toLowerCase() === ownHandle
  ) {
    return true
  }
  const ownName = (self.displayName || '').trim().toLowerCase()
  if (
    ownName &&
    ownName.length >= 2 &&
    !token.address &&
    token.handle &&
    (token.handle.toLowerCase() === ownName ||
      token.handle.toLowerCase() === ownName.replace(/\s+/g, ''))
  ) {
    return true
  }
  return false
}

/**
 * Returns `true` when `text` contains at least one valid `@mention` targeting `self`.
 */
export function mentionsSelf(
  text: string,
  self: SelfIdentityFacts,
  candidates: readonly MentionCandidate[] = [],
): boolean {
  if (!text || !text.includes('@')) return false
  if (!self.address && !self.username && !self.displayName) return false
  const tokens = parseMentionTokens(text, candidates)
  return tokens.some(token => isMentionTargetingSelf(token, self))
}

/**
 * Splits plain text into safe text and `@mention` segments for zero-`v-html` Vue template rendering.
 * Only turns `@handle` tokens into mention chips when they carry an explicit address, match a known
 * candidate, or match `self` (so unknown bare `@words` can optionally still highlight or stay safe).
 */
export function splitTextIntoMentionSegments(
  text: string,
  options: {
    candidates?: readonly MentionCandidate[]
    self?: SelfIdentityFacts
    highlightUnresolvedHandles?: boolean
  } = {},
): MentionTextSegment[] {
  if (!text) return []
  const candidates = options.candidates ?? []
  const self = options.self ?? {}
  const highlightUnresolved = options.highlightUnresolvedHandles ?? true
  const tokens = parseMentionTokens(text, candidates)
  if (tokens.length === 0) {
    return [{ kind: 'text', text }]
  }

  const segments: MentionTextSegment[] = []
  let cursor = 0
  for (const token of tokens) {
    const isSelf = isMentionTargetingSelf(token, self)
    const resolved = Boolean(token.address) || isSelf || highlightUnresolved
    if (!resolved) continue
    if (token.start > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, token.start) })
    }
    const cleanLabel = token.displayLabel.replace(/^@/, '')
    segments.push({
      kind: 'mention',
      raw: token.raw,
      label: cleanLabel.includes('@') ? cleanLabel : `@${cleanLabel}`,
      ...(token.address ? { address: token.address } : {}),
      isSelf,
    })
    cursor = token.end
  }

  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) })
  }
  return segments.length > 0 ? segments : [{ kind: 'text', text }]
}

/**
 * Replaces canonical `@[Display Name](mention:<address>)` tokens with readable `@Display Name`
 * text for sidebar previews and notifications.
 */
export function stripCanonicalMentionMarkup(text: string): string {
  if (!text || !text.includes('@[')) return text
  return text.replace(
    /@\[([^\][\r\n]{1,128})\]\(mention:[A-Za-z0-9_:-]{4,128}\)/g,
    '@$1',
  )
}

export interface PreparedCanonicalMentions {
  preparedText: string
  sentinelPrefix: string
  mentions: Array<{
    raw: string
    displayLabel: string
    address?: string
    handle?: string
    kind: 'canonical' | 'federated'
  }>
}

/**
 * Replaces canonical `@[Display Name](mention:<address>)` and federated `<local@domain>` tokens
 * outside backtick code spans with unforgeable single-pass sentinels `<sentinelPrefix><index>Z`
 * so Markdown lexing never treats them as hyperlinks, `mailto:` autolinks, or raw HTML.
 */
export function prepareMarkdownMentionPlaceholders(
  text: string,
): PreparedCanonicalMentions {
  if (!text || (!text.includes('@[') && !text.includes('<'))) {
    return { preparedText: text, sentinelPrefix: '', mentions: [] }
  }

  let sentinelPrefix = 'FRANKMENTIONTOKEN'
  while (text.includes(sentinelPrefix)) {
    sentinelPrefix += 'Q'
  }

  const mentions: PreparedCanonicalMentions['mentions'] = []
  let out = ''
  let i = 0

  while (i < text.length) {
    if (text[i] === '`') {
      let tickCount = 1
      while (i + tickCount < text.length && text[i + tickCount] === '`') {
        tickCount += 1
      }
      const ticks = text.slice(i, i + tickCount)
      const closeIdx = text.indexOf(ticks, i + tickCount)
      if (closeIdx === -1) {
        out += text.slice(i)
        break
      }
      out += text.slice(i, closeIdx + tickCount)
      i = closeIdx + tickCount
      continue
    }

    if (text[i] === '@' && isValidBoundaryBeforeAt(text, i)) {
      const match = CANONICAL_MENTION_BODY.exec(text.slice(i))
      if (match) {
        const idx = mentions.length
        mentions.push({
          raw: match[0],
          displayLabel: match[1].trim(),
          address: match[2].trim(),
          kind: 'canonical',
        })
        out += `${sentinelPrefix}${idx}Z`
        i += match[0].length
        continue
      }
    }

    if (text[i] === '<' && isValidBoundaryBeforeAt(text, i)) {
      const match = ANGLE_FEDERATED_MENTION_BODY.exec(text.slice(i))
      if (match) {
        const idx = mentions.length
        mentions.push({
          raw: match[0],
          displayLabel: match[1].trim(),
          handle: match[1].trim(),
          kind: 'federated',
        })
        out += `${sentinelPrefix}${idx}Z`
        i += match[0].length
        continue
      }
    }

    out += text[i]
    i += 1
  }

  return {
    preparedText: out,
    sentinelPrefix: mentions.length > 0 ? sentinelPrefix : '',
    mentions,
  }
}
