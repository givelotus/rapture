/**
 * Contract-root-scoped Session Allowance guard for 1-click market trading in Rapture.
 *
 * Security invariants (IMPCD Audit #2):
 * - Every trading allowance MUST be scoped to explicit 32-byte (64-hex) verified
 *   covenant roots (`allowedContractRoots` / `allowedBranchRoots`) and explicit
 *   method names (`allowedMethods`). Wildcards and arbitrary transfers are rejected.
 * - Per-call cap (`maxPerCallAtoms` / `maxPerTxAtoms`), cumulative session cap
 *   (`maxTotalAtoms`), and expiry (`expiresAt`, clamped to <= 24h) are enforced
 *   strictly on every call before auto-signing.
 * - Grants are bound to the wallet-verified caller origin (never read from payload).
 */

const HEX_64_RE = /^[0-9a-f]{64}$/
const DECIMAL_INT_RE = /^[0-9]+$/
const METHOD_NAME_RE = /^[a-zA-Z0-9_.:-]{1,64}$/

/** Maximum lifetime of a trading SessionAllowance grant (24 hours in ms). */
export const MAX_SESSION_ALLOWANCE_TTL_MS = 24 * 60 * 60 * 1000

/** Maximum number of contract roots or methods allowed in a single grant. */
export const MAX_ALLOWLIST_ENTRIES = 32

export type MarketSessionAllowanceErrorCode =
  | 'INVALID_ALLOWANCE_REQUEST'
  | 'ALLOWANCE_NOT_FOUND'
  | 'ALLOWANCE_EXPIRED'
  | 'CHAIN_MISMATCH'
  | 'CONTRACT_ROOT_NOT_ALLOWED'
  | 'METHOD_NOT_ALLOWED'
  | 'EXCEEDS_PER_CALL_CAP'
  | 'EXCEEDS_TOTAL_CAP'

export class MarketSessionAllowanceError extends Error {
  readonly code: MarketSessionAllowanceErrorCode

  constructor(code: MarketSessionAllowanceErrorCode, message: string) {
    super(message)
    this.name = 'MarketSessionAllowanceError'
    this.code = code
  }
}

export type AtomsInput = bigint | string | number

export interface MarketSessionAllowanceRequest {
  /** Optional CAIP-2 chain identifier scoping this allowance. */
  readonly caip2?: string
  /**
   * Required allowlist of 32-byte (64-hex) verified covenant / contract roots.
   * Accepts `allowedBranchRoots` as an alias for `@givelotus/browser-connect` parity.
   */
  readonly allowedContractRoots?: readonly string[]
  /** Alias for `allowedContractRoots` from `@givelotus/browser-connect`. */
  readonly allowedBranchRoots?: readonly string[]
  /** Required allowlist of contract method names (e.g. `swap`, `place_order`, `cancel`). */
  readonly allowedMethods: readonly string[]
  /** Hard cap in atoms per individual call (alias: `maxPerTxAtoms`). */
  readonly maxPerCallAtoms?: AtomsInput
  /** Alias for `maxPerCallAtoms` from `@givelotus/browser-connect`. */
  readonly maxPerTxAtoms?: AtomsInput
  /** Hard cumulative cap in atoms across the session. */
  readonly maxTotalAtoms: AtomsInput
  /** Epoch ms expiry (must be in the future; clamped/rejected if > 24h from grant). */
  readonly expiresAt: number
  /** Optional human-readable reason shown in the approval screen (max 80 chars). */
  readonly label?: string
}

export interface MarketSessionAllowanceGrant {
  /** Verified caller origin bound by the wallet. */
  readonly origin: string
  readonly caip2?: string
  readonly allowedContractRoots: readonly string[]
  readonly allowedMethods: readonly string[]
  readonly maxPerCallAtoms: bigint
  readonly maxTotalAtoms: bigint
  readonly grantedAt: number
  readonly expiresAt: number
  readonly label?: string
}

export interface MarketSessionAllowanceStatus {
  readonly active: boolean
  readonly origin: string
  readonly grant?: MarketSessionAllowanceGrant
  readonly spentTotalAtoms: bigint
  readonly remainingAtoms: bigint
  readonly txCount: number
  readonly expiresAt?: number
}

export interface MarketSessionAllowanceCallInput {
  readonly origin: string
  readonly caip2?: string
  readonly contractRoot: string
  readonly method: string
  readonly amountAtoms: AtomsInput
  readonly now?: number
}

export type MarketSessionAllowanceDecision =
  | {
      readonly allowed: true
      readonly grant: MarketSessionAllowanceGrant
      readonly remainingAfterAtoms: bigint
    }
  | {
      readonly allowed: false
      readonly code: MarketSessionAllowanceErrorCode
      readonly reason: string
    }

interface StoredAllowanceRecord {
  readonly grant: MarketSessionAllowanceGrant
  spentTotalAtoms: bigint
  txCount: number
}

interface SerializedAllowanceRecord {
  readonly origin: string
  readonly caip2?: string
  readonly allowedContractRoots: readonly string[]
  readonly allowedMethods: readonly string[]
  readonly maxPerCallAtoms: string
  readonly maxTotalAtoms: string
  readonly grantedAt: number
  readonly expiresAt: number
  readonly label?: string
  readonly spentTotalAtoms: string
  readonly txCount: number
}

function normalizeOrigin(origin: string): string {
  if (typeof origin !== 'string' || origin.trim().length === 0) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      'Verified origin must be a non-empty string',
    )
  }
  return origin.trim()
}

function normalizeRootHex(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      `${fieldName} entries must be 64-character hex strings`,
    )
  }
  const trimmed = value.trim()
  const hex =
    trimmed.startsWith('0x') || trimmed.startsWith('0X')
      ? trimmed.slice(2).toLowerCase()
      : trimmed.toLowerCase()
  if (!HEX_64_RE.test(hex)) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      `${fieldName} entry must be a 32-byte (64-hex) contract root`,
    )
  }
  return hex
}

function parsePositiveAtoms(value: unknown, fieldName: string): bigint {
  if (typeof value === 'bigint') {
    if (value <= 0n) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be greater than zero`,
      )
    }
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be a positive safe integer`,
      )
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!DECIMAL_INT_RE.test(trimmed)) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be a positive decimal integer string`,
      )
    }
    const parsed = BigInt(trimmed)
    if (parsed <= 0n) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be greater than zero`,
      )
    }
    return parsed
  }
  throw new MarketSessionAllowanceError(
    'INVALID_ALLOWANCE_REQUEST',
    `${fieldName} must be a positive integer`,
  )
}

function parseNonNegativeAtoms(value: unknown, fieldName: string): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be non-negative`,
      )
    }
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be a non-negative safe integer`,
      )
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!DECIMAL_INT_RE.test(trimmed)) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `${fieldName} must be a non-negative decimal integer string`,
      )
    }
    return BigInt(trimmed)
  }
  throw new MarketSessionAllowanceError(
    'INVALID_ALLOWANCE_REQUEST',
    `${fieldName} must be a non-negative integer`,
  )
}

/**
 * Validates and normalizes a contract-root-scoped `MarketSessionAllowanceRequest`.
 * Rejects wildcard/empty roots, wildcard/empty methods, non-positive caps,
 * `maxPerCallAtoms > maxTotalAtoms`, or expired timestamps.
 */
export function validateMarketSessionAllowanceRequest(
  origin: string,
  request: MarketSessionAllowanceRequest,
  now = Date.now(),
): MarketSessionAllowanceGrant {
  const verifiedOrigin = normalizeOrigin(origin)
  if (!request || typeof request !== 'object') {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      'Session allowance request must be an object',
    )
  }

  const rawRoots = request.allowedContractRoots ?? request.allowedBranchRoots
  if (!Array.isArray(rawRoots) || rawRoots.length === 0) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      'allowedContractRoots must be a non-empty list of verified 32-byte contract roots',
    )
  }
  if (rawRoots.length > MAX_ALLOWLIST_ENTRIES) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      `allowedContractRoots cannot exceed ${MAX_ALLOWLIST_ENTRIES} entries`,
    )
  }
  const allowedContractRoots = Array.from(
    new Set(
      rawRoots.map(root => normalizeRootHex(root, 'allowedContractRoots')),
    ),
  )

  if (
    !Array.isArray(request.allowedMethods) ||
    request.allowedMethods.length === 0
  ) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      'allowedMethods must be a non-empty list of contract method names',
    )
  }
  if (request.allowedMethods.length > MAX_ALLOWLIST_ENTRIES) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      `allowedMethods cannot exceed ${MAX_ALLOWLIST_ENTRIES} entries`,
    )
  }
  const normalizedMethods: string[] = []
  for (const rawMethod of request.allowedMethods) {
    if (typeof rawMethod !== 'string') {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        'allowedMethods entries must be strings',
      )
    }
    const method = rawMethod.trim()
    if (method === '*' || !METHOD_NAME_RE.test(method)) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        `Invalid allowedMethods entry "${rawMethod}"`,
      )
    }
    normalizedMethods.push(method)
  }
  const allowedMethods = Array.from(new Set(normalizedMethods))

  const rawMaxPerCall = request.maxPerCallAtoms ?? request.maxPerTxAtoms
  const maxPerCallAtoms = parsePositiveAtoms(rawMaxPerCall, 'maxPerCallAtoms')
  const maxTotalAtoms = parsePositiveAtoms(
    request.maxTotalAtoms,
    'maxTotalAtoms',
  )
  if (maxPerCallAtoms > maxTotalAtoms) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      'maxPerCallAtoms cannot exceed maxTotalAtoms',
    )
  }

  if (
    typeof request.expiresAt !== 'number' ||
    !Number.isFinite(request.expiresAt) ||
    !Number.isInteger(request.expiresAt) ||
    request.expiresAt <= now
  ) {
    throw new MarketSessionAllowanceError(
      'INVALID_ALLOWANCE_REQUEST',
      'expiresAt must be a future Unix epoch timestamp in milliseconds',
    )
  }
  const clampedExpiresAt = Math.min(
    request.expiresAt,
    now + MAX_SESSION_ALLOWANCE_TTL_MS,
  )

  let caip2: string | undefined
  if (request.caip2 !== undefined) {
    if (
      typeof request.caip2 !== 'string' ||
      request.caip2.trim().length === 0
    ) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        'caip2 must be a non-empty string when provided',
      )
    }
    caip2 = request.caip2.trim()
  }

  let label: string | undefined
  if (request.label !== undefined) {
    if (typeof request.label !== 'string') {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        'label must be a string when provided',
      )
    }
    const trimmedLabel = request.label.trim()
    if (trimmedLabel.length > 80) {
      throw new MarketSessionAllowanceError(
        'INVALID_ALLOWANCE_REQUEST',
        'label must be at most 80 characters',
      )
    }
    if (trimmedLabel.length > 0) {
      label = trimmedLabel
    }
  }

  return Object.freeze({
    origin: verifiedOrigin,
    ...(caip2 !== undefined ? { caip2 } : {}),
    allowedContractRoots: Object.freeze(allowedContractRoots),
    allowedMethods: Object.freeze(allowedMethods),
    maxPerCallAtoms,
    maxTotalAtoms,
    grantedAt: now,
    expiresAt: clampedExpiresAt,
    ...(label !== undefined ? { label } : {}),
  })
}

export interface SessionAllowanceStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/**
 * In-memory (and optionally `Storage`-backed) guard enforcing contract-root-scoped
 * trading SessionAllowances per verified dApp origin.
 */
export class MarketSessionAllowanceStore {
  private readonly records = new Map<string, StoredAllowanceRecord>()
  private readonly storage?: SessionAllowanceStorage
  private readonly storageKey: string

  constructor(options?: {
    readonly storage?: SessionAllowanceStorage
    readonly storageKey?: string
  }) {
    this.storage = options?.storage
    this.storageKey =
      options?.storageKey ?? 'rapture:market-session-allowances:v1'
    this.hydrate()
  }

  grant(
    origin: string,
    request: MarketSessionAllowanceRequest,
    now = Date.now(),
  ): MarketSessionAllowanceStatus {
    const grant = validateMarketSessionAllowanceRequest(origin, request, now)
    const record: StoredAllowanceRecord = {
      grant,
      spentTotalAtoms: 0n,
      txCount: 0,
    }
    this.records.set(grant.origin, record)
    this.persist()
    return this.statusFromRecord(grant.origin, record, now)
  }

  getStatus(origin: string, now = Date.now()): MarketSessionAllowanceStatus {
    const verifiedOrigin = normalizeOrigin(origin)
    const record = this.records.get(verifiedOrigin)
    if (!record) {
      return {
        active: false,
        origin: verifiedOrigin,
        spentTotalAtoms: 0n,
        remainingAtoms: 0n,
        txCount: 0,
      }
    }
    return this.statusFromRecord(verifiedOrigin, record, now)
  }

  revoke(origin: string): {
    readonly revoked: boolean
    readonly origin: string
  } {
    const verifiedOrigin = normalizeOrigin(origin)
    const existed = this.records.delete(verifiedOrigin)
    if (existed) {
      this.persist()
    }
    return { revoked: existed, origin: verifiedOrigin }
  }

  listActive(now = Date.now()): readonly MarketSessionAllowanceStatus[] {
    const active: MarketSessionAllowanceStatus[] = []
    for (const [origin, record] of this.records.entries()) {
      const status = this.statusFromRecord(origin, record, now)
      if (status.active) {
        active.push(status)
      }
    }
    return active
  }

  evaluateCall(
    input: MarketSessionAllowanceCallInput,
  ): MarketSessionAllowanceDecision {
    const now = input.now ?? Date.now()
    const verifiedOrigin = normalizeOrigin(input.origin)
    const record = this.records.get(verifiedOrigin)
    if (!record) {
      return {
        allowed: false,
        code: 'ALLOWANCE_NOT_FOUND',
        reason: `No active session allowance for origin ${verifiedOrigin}`,
      }
    }

    const { grant } = record
    if (now >= grant.expiresAt) {
      return {
        allowed: false,
        code: 'ALLOWANCE_EXPIRED',
        reason: 'Session allowance has expired',
      }
    }

    if (grant.caip2 !== undefined && input.caip2 !== grant.caip2) {
      return {
        allowed: false,
        code: 'CHAIN_MISMATCH',
        reason: `Session allowance is scoped to ${grant.caip2}, got ${input.caip2 ?? 'unspecified'}`,
      }
    }

    let normalizedRoot: string
    try {
      normalizedRoot = normalizeRootHex(input.contractRoot, 'contractRoot')
    } catch {
      return {
        allowed: false,
        code: 'CONTRACT_ROOT_NOT_ALLOWED',
        reason: 'Contract root is not a valid 32-byte hex root',
      }
    }

    if (!grant.allowedContractRoots.includes(normalizedRoot)) {
      return {
        allowed: false,
        code: 'CONTRACT_ROOT_NOT_ALLOWED',
        reason: `Contract root ${normalizedRoot} is not in allowedContractRoots`,
      }
    }

    const method = typeof input.method === 'string' ? input.method.trim() : ''
    if (!grant.allowedMethods.includes(method)) {
      return {
        allowed: false,
        code: 'METHOD_NOT_ALLOWED',
        reason: `Method "${method}" is not in allowedMethods`,
      }
    }

    const amountAtoms = parseNonNegativeAtoms(input.amountAtoms, 'amountAtoms')
    if (amountAtoms > grant.maxPerCallAtoms) {
      return {
        allowed: false,
        code: 'EXCEEDS_PER_CALL_CAP',
        reason: `Call amount ${amountAtoms} exceeds maxPerCallAtoms (${grant.maxPerCallAtoms})`,
      }
    }

    const nextSpent = record.spentTotalAtoms + amountAtoms
    if (nextSpent > grant.maxTotalAtoms) {
      return {
        allowed: false,
        code: 'EXCEEDS_TOTAL_CAP',
        reason: `Cumulative spend ${nextSpent} exceeds maxTotalAtoms (${grant.maxTotalAtoms})`,
      }
    }

    return {
      allowed: true,
      grant,
      remainingAfterAtoms: grant.maxTotalAtoms - nextSpent,
    }
  }

  /**
   * Evaluates and atomically deducts `amountAtoms` from the active allowance.
   * Throws `MarketSessionAllowanceError` if the call violates any scope bound.
   */
  recordSpend(
    input: MarketSessionAllowanceCallInput,
  ): MarketSessionAllowanceStatus {
    const decision = this.evaluateCall(input)
    if (!decision.allowed) {
      throw new MarketSessionAllowanceError(decision.code, decision.reason)
    }
    const verifiedOrigin = normalizeOrigin(input.origin)
    const record = this.records.get(verifiedOrigin)!
    const amountAtoms = parseNonNegativeAtoms(input.amountAtoms, 'amountAtoms')
    record.spentTotalAtoms += amountAtoms
    record.txCount += 1
    this.persist()
    return this.statusFromRecord(
      verifiedOrigin,
      record,
      input.now ?? Date.now(),
    )
  }

  private statusFromRecord(
    origin: string,
    record: StoredAllowanceRecord,
    now: number,
  ): MarketSessionAllowanceStatus {
    const expired = now >= record.grant.expiresAt
    const remainingAtoms =
      record.grant.maxTotalAtoms > record.spentTotalAtoms
        ? record.grant.maxTotalAtoms - record.spentTotalAtoms
        : 0n
    return {
      active: !expired && remainingAtoms > 0n,
      origin,
      grant: record.grant,
      spentTotalAtoms: record.spentTotalAtoms,
      remainingAtoms: expired ? 0n : remainingAtoms,
      txCount: record.txCount,
      expiresAt: record.grant.expiresAt,
    }
  }

  private persist(): void {
    if (!this.storage) return
    const serialized: SerializedAllowanceRecord[] = []
    for (const record of this.records.values()) {
      serialized.push({
        origin: record.grant.origin,
        ...(record.grant.caip2 !== undefined
          ? { caip2: record.grant.caip2 }
          : {}),
        allowedContractRoots: [...record.grant.allowedContractRoots],
        allowedMethods: [...record.grant.allowedMethods],
        maxPerCallAtoms: record.grant.maxPerCallAtoms.toString(10),
        maxTotalAtoms: record.grant.maxTotalAtoms.toString(10),
        grantedAt: record.grant.grantedAt,
        expiresAt: record.grant.expiresAt,
        ...(record.grant.label !== undefined
          ? { label: record.grant.label }
          : {}),
        spentTotalAtoms: record.spentTotalAtoms.toString(10),
        txCount: record.txCount,
      })
    }
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(serialized))
    } catch {
      // Storage quota or restricted mode; keep in-memory state authoritative.
    }
  }

  private hydrate(): void {
    if (!this.storage) return
    try {
      const raw = this.storage.getItem(this.storageKey)
      if (!raw) return
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue
        const row = item as Partial<SerializedAllowanceRecord>
        if (
          typeof row.origin !== 'string' ||
          !Array.isArray(row.allowedContractRoots) ||
          !Array.isArray(row.allowedMethods) ||
          typeof row.maxPerCallAtoms !== 'string' ||
          typeof row.maxTotalAtoms !== 'string' ||
          typeof row.grantedAt !== 'number' ||
          typeof row.expiresAt !== 'number' ||
          typeof row.spentTotalAtoms !== 'string' ||
          typeof row.txCount !== 'number'
        ) {
          continue
        }
        const grant: MarketSessionAllowanceGrant = Object.freeze({
          origin: row.origin,
          ...(typeof row.caip2 === 'string' ? { caip2: row.caip2 } : {}),
          allowedContractRoots: Object.freeze(
            row.allowedContractRoots.map(r =>
              normalizeRootHex(r, 'allowedContractRoots'),
            ),
          ),
          allowedMethods: Object.freeze(
            row.allowedMethods.map(m => String(m).trim()),
          ),
          maxPerCallAtoms: BigInt(row.maxPerCallAtoms),
          maxTotalAtoms: BigInt(row.maxTotalAtoms),
          grantedAt: row.grantedAt,
          expiresAt: row.expiresAt,
          ...(typeof row.label === 'string' ? { label: row.label } : {}),
        })
        this.records.set(grant.origin, {
          grant,
          spentTotalAtoms: BigInt(row.spentTotalAtoms),
          txCount: row.txCount,
        })
      }
    } catch {
      // Ignore corrupt persisted state.
    }
  }
}
