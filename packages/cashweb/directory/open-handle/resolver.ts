/**
 * End-to-end `open-handle/1` Level 1 discovery, Level 2 fetch & cryptographic verification,
 * and TOFU identity-key pinning with monotonic `seq` anti-rollback, signed tombstones,
 * and `next_identity` key rotation (`open-handle/1` §3, §4, §5, §7.4).
 */

import { isValidOpenHandleIdentity, verifyOpenHandleSignature } from './crypto';
import {
  createDohDnsClient,
  OpenHandleDnsClient,
  parseOpenHandleTxtRecords,
  selectOrderedSrvRelays,
} from './doh';
import {
  normalizeOpenHandle,
  normalizeOpenHandleDomain,
  validateOpenHandleOrigin,
} from './normalize';
import {
  fetchBoundedBytes,
  MAX_HANDLE_JSON_BYTES,
  MAX_HANDLE_RECORD_BYTES,
  OpenHandleTransportOptions,
} from './transport';
import {
  NormalizedOpenHandle,
  OpenHandleDomainDiscovery,
  OpenHandleError,
  OpenHandlePinRecord,
  OpenHandlePinStore,
  OpenHandleRecord,
  OpenHandleRelayEndpoint,
  OpenHandleResolutionResult,
} from './types';

const utf8Decoder = new TextDecoder();
const RFC3339_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export interface DiscoverOpenHandleDomainOptions extends OpenHandleTransportOptions {
  /**
   * Discovery order (§5.2):
   * - `'https-first'` (default in browser/PWA when no DNS client is provided):
   *   queries `/.well-known/handle.json` first, falling back to DoH on 404.
   * - `'dns-first'` (default when `dns` or `dohEndpoint` is provided):
   *   queries `TXT _handle.<domain>` (+ optional `SRV _handle._tcp.<domain>`) first,
   *   falling back to `/.well-known/handle.json` only on `NXDOMAIN`/`NODATA`.
   */
  readonly mode?: 'dns-first' | 'https-first';
  /** Custom DNS client (e.g. native Node DNS or mocked DNS in tests). */
  readonly dns?: OpenHandleDnsClient;
  /** RFC 8484 DoH endpoint URL (e.g. `https://cloudflare-dns.com/dns-query`). */
  readonly dohEndpoint?: string;
  /**
   * Allow read-only transition fallback to `/.well-known/cashweb.json` (and `_cashweb._tcp`)
   * ONLY when no positive `open-handle/1` advertisement exists (`404` + `NXDOMAIN`/`NODATA`).
   * Defaults to `true` per §3.4.
   */
  readonly allowLegacyCashwebFallback?: boolean;
  /** Deterministic SRV ordering (for tests). */
  readonly deterministicSrvOrder?: boolean;
  /** Custom RNG for RFC 2782 SRV weighted selection. */
  readonly random?: () => number;
}

export interface ResolveOpenHandleOptions extends DiscoverOpenHandleDomainOptions {
  /** Optional TOFU pin store enforcing key pinning, monotonic `seq`, rotation, and tombstones. */
  readonly pinStore?: OpenHandlePinStore;
  /** Clock provider for `last_verified_at` RFC 3339 UTC timestamps (defaults to `() => new Date()`). */
  readonly now?: () => Date;
}

function parseWellKnownHandleJson(
  domain: string,
  bytes: Uint8Array,
  options?: { readonly allowLocalDev?: boolean },
): OpenHandleDomainDiscovery {
  let raw: unknown;
  try {
    raw = JSON.parse(utf8Decoder.decode(bytes));
  } catch {
    throw new OpenHandleError(
      'DISCOVERY_FAILED',
      `Malformed JSON in https://${domain}/.well-known/handle.json`,
    );
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new OpenHandleError(
      'DISCOVERY_FAILED',
      `Invalid JSON object in https://${domain}/.well-known/handle.json`,
    );
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new OpenHandleError(
      'DISCOVERY_FAILED',
      `Unsupported version in https://${domain}/.well-known/handle.json: ${String(obj.version)}`,
    );
  }

  let directory: string | undefined;
  if (obj.directory !== undefined) {
    directory = validateOpenHandleOrigin(obj.directory, options);
    if (!directory) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `Invalid directory URL in https://${domain}/.well-known/handle.json`,
      );
    }
  }

  let relay: string | undefined;
  if (obj.relay !== undefined) {
    relay = validateOpenHandleOrigin(obj.relay, options);
    if (!relay) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `Invalid relay URL in https://${domain}/.well-known/handle.json`,
      );
    }
  }

  let relays: OpenHandleRelayEndpoint[] | undefined;
  if (obj.relays !== undefined) {
    if (!Array.isArray(obj.relays)) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `Invalid relays array in https://${domain}/.well-known/handle.json`,
      );
    }
    relays = [];
    for (const entry of obj.relays) {
      if (!entry || typeof entry !== 'object') {
        throw new OpenHandleError(
          'DISCOVERY_FAILED',
          `Invalid relay entry in https://${domain}/.well-known/handle.json`,
        );
      }
      const e = entry as Record<string, unknown>;
      const endpoint = validateOpenHandleOrigin(e.endpoint, options);
      if (
        !endpoint ||
        typeof e.priority !== 'number' ||
        !Number.isInteger(e.priority) ||
        e.priority < 0 ||
        typeof e.weight !== 'number' ||
        !Number.isInteger(e.weight) ||
        e.weight < 0
      ) {
        throw new OpenHandleError(
          'DISCOVERY_FAILED',
          `Invalid relay entry in https://${domain}/.well-known/handle.json`,
        );
      }
      relays.push({ endpoint, priority: e.priority, weight: e.weight });
    }
  }

  let mailGateway: string | undefined;
  if (obj.mail_gateway !== undefined) {
    if (typeof obj.mail_gateway !== 'string' || !obj.mail_gateway.trim()) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `Invalid mail_gateway in https://${domain}/.well-known/handle.json`,
      );
    }
    mailGateway = normalizeOpenHandleDomain(obj.mail_gateway);
  }

  let network: string | undefined;
  if (obj.network !== undefined) {
    if (typeof obj.network !== 'string' || !obj.network.trim()) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `Invalid network in https://${domain}/.well-known/handle.json`,
      );
    }
    network = obj.network.trim();
  }

  return {
    version: 1,
    domain,
    source: 'well-known-handle',
    positiveOpenHandle: true,
    ...(directory ? { directory } : {}),
    ...(relay ? { relay } : {}),
    ...(relays && relays.length > 0 ? { relays } : {}),
    ...(mailGateway ? { mail_gateway: mailGateway } : {}),
    ...(network ? { network } : {}),
  };
}

async function discoverViaDns(
  domain: string,
  dnsClient: OpenHandleDnsClient,
  options?: DiscoverOpenHandleDomainOptions,
): Promise<OpenHandleDomainDiscovery | undefined> {
  const txtRes = await dnsClient.resolveTxt(`_handle.${domain}`);
  const txtParsed =
    txtRes.status === 'ok'
      ? parseOpenHandleTxtRecords(txtRes.records, { allowLocalDev: options?.allowLocalDev })
      : undefined;

  let srvRelays: readonly OpenHandleRelayEndpoint[] | undefined;
  let srvDnssec: boolean | undefined;
  if (dnsClient.resolveSrv) {
    const srvRes = await dnsClient.resolveSrv(`_handle._tcp.${domain}`);
    srvDnssec = srvRes.dnssecValidated;
    if (srvRes.status === 'ok' && srvRes.records.length > 0) {
      const selected = selectOrderedSrvRelays(srvRes.records, {
        deterministic: options?.deterministicSrvOrder,
        random: options?.random,
      });
      if (!selected.optedOut && selected.relays.length > 0) {
        srvRelays = selected.relays;
      }
    }
  }

  if (!txtParsed && (!srvRelays || srvRelays.length === 0)) {
    return undefined;
  }

  const relay = txtParsed?.relay ?? srvRelays?.[0]?.endpoint;
  return {
    version: 1,
    domain,
    source: txtParsed ? 'dns-txt' : 'dns-srv',
    positiveOpenHandle: true,
    ...(txtParsed?.dir ? { directory: txtParsed.dir } : {}),
    ...(relay ? { relay } : {}),
    ...(srvRelays && srvRelays.length > 0 ? { relays: srvRelays } : {}),
    ...(txtParsed?.net ? { network: txtParsed.net } : {}),
    ...(txtRes.dnssecValidated !== undefined || srvDnssec !== undefined
      ? { dnssecValidated: Boolean(txtRes.dnssecValidated ?? srvDnssec) }
      : {}),
  };
}

async function discoverViaWellKnownHandle(
  domain: string,
  options?: DiscoverOpenHandleDomainOptions,
): Promise<
  | { readonly status: 'found'; readonly discovery: OpenHandleDomainDiscovery }
  | { readonly status: 'not_found' }
> {
  const url = `https://${domain}/.well-known/handle.json`;
  const response = await fetchBoundedBytes(url, {
    ...options,
    method: 'GET',
    headers: { Accept: 'application/json' },
    maxBytes: MAX_HANDLE_JSON_BYTES,
  });

  if (response.status === 404) {
    return { status: 'not_found' };
  }
  if (!response.ok) {
    // Fail closed on non-404 HTTP error (§5.1, §5.3)
    throw new OpenHandleError(
      'DISCOVERY_FAILED',
      `https://${domain}/.well-known/handle.json returned HTTP ${response.status}`,
    );
  }

  return {
    status: 'found',
    discovery: parseWellKnownHandleJson(domain, response.bytes, {
      allowLocalDev: options?.allowLocalDev,
    }),
  };
}

/**
 * Read-only transition fallback to `/.well-known/cashweb.json` and `_cashweb._tcp` SRV (§3.4).
 * MUST ONLY be called when no positive `open-handle/1` advertisement exists.
 * NEVER queries `_frank._tcp` or `/.well-known/frank-relay`.
 */
async function discoverLegacyCashwebFallback(
  domain: string,
  dnsClient: OpenHandleDnsClient | undefined,
  options?: DiscoverOpenHandleDomainOptions,
): Promise<OpenHandleDomainDiscovery | undefined> {
  // 1. Try `/.well-known/cashweb.json`
  try {
    const response = await fetchBoundedBytes(`https://${domain}/.well-known/cashweb.json`, {
      ...options,
      method: 'GET',
      headers: { Accept: 'application/json' },
      maxBytes: MAX_HANDLE_JSON_BYTES,
    });
    if (response.ok) {
      const raw = JSON.parse(utf8Decoder.decode(response.bytes)) as Record<string, unknown>;
      if (raw && typeof raw === 'object' && raw.version === 1) {
        const relay = validateOpenHandleOrigin(raw.relay, {
          allowLocalDev: options?.allowLocalDev,
        });
        if (relay) {
          const mailGateway =
            typeof raw.mail_gateway === 'string' && raw.mail_gateway.trim()
              ? normalizeOpenHandleDomain(raw.mail_gateway)
              : undefined;
          const network =
            typeof raw.network === 'string' && raw.network.trim() ? raw.network.trim() : undefined;
          return {
            version: 1,
            domain,
            source: 'legacy-cashweb',
            positiveOpenHandle: false,
            relay,
            ...(mailGateway ? { mail_gateway: mailGateway } : {}),
            ...(network ? { network } : {}),
          };
        }
      }
    }
  } catch {
    // Legacy transition fallback is best-effort only when no open-handle/1 advertisement exists.
  }

  // 2. Try `_cashweb._tcp.<domain>` SRV (never `_frank._tcp`).
  if (dnsClient?.resolveSrv) {
    try {
      const srvRes = await dnsClient.resolveSrv(`_cashweb._tcp.${domain}`);
      if (srvRes.status === 'ok' && srvRes.records.length > 0) {
        const selected = selectOrderedSrvRelays(srvRes.records, {
          deterministic: options?.deterministicSrvOrder,
          random: options?.random,
        });
        if (!selected.optedOut && selected.relays.length > 0) {
          return {
            version: 1,
            domain,
            source: 'legacy-cashweb-srv',
            positiveOpenHandle: false,
            relay: selected.relays[0].endpoint,
            relays: selected.relays,
          };
        }
      }
    } catch {
      // Best-effort legacy SRV fallback
    }
  }

  return undefined;
}

/**
 * Performs Level 1 domain discovery for `<domain>` per `open-handle/1` §3 & §5.
 *
 * Returns `undefined` ONLY when no discovery record exists (`404` / `NXDOMAIN` / `NODATA`).
 * Fails closed with {@link OpenHandleError} on ambiguous DNS, malformed records,
 * transport/security violations, or non-404 errors.
 */
export async function discoverOpenHandleDomain(
  rawDomain: string,
  options?: DiscoverOpenHandleDomainOptions,
): Promise<OpenHandleDomainDiscovery | undefined> {
  const domain = normalizeOpenHandleDomain(rawDomain);
  const dnsClient =
    options?.dns ??
    (options?.dohEndpoint ? createDohDnsClient(options.dohEndpoint, options) : undefined);
  const mode = options?.mode ?? (dnsClient ? 'dns-first' : 'https-first');
  const allowLegacy = options?.allowLegacyCashwebFallback ?? true;

  if (mode === 'dns-first') {
    if (dnsClient) {
      const dnsResult = await discoverViaDns(domain, dnsClient, options);
      if (dnsResult) {
        return dnsResult;
      }
    }
    const wkResult = await discoverViaWellKnownHandle(domain, options);
    if (wkResult.status === 'found') {
      return wkResult.discovery;
    }
  } else {
    // 'https-first' (browser/PWA mode per §5.2)
    let wellKnownNotFound = false;
    try {
      const wkResult = await discoverViaWellKnownHandle(domain, options);
      if (wkResult.status === 'found') {
        return wkResult.discovery;
      }
      wellKnownNotFound = true;
    } catch (err) {
      // In https-first mode, if apex is unreachable and a DoH client is configured,
      // §5.2 allows trying DoH (`TXT _handle.<domain>`); otherwise fail closed!
      if (
        dnsClient &&
        err instanceof OpenHandleError &&
        (err.code === 'TRANSPORT_ERROR' || err.code === 'TIMEOUT')
      ) {
        const dnsResult = await discoverViaDns(domain, dnsClient, options);
        if (dnsResult) {
          return dnsResult;
        }
      }
      throw err;
    }

    if (wellKnownNotFound && dnsClient) {
      const dnsResult = await discoverViaDns(domain, dnsClient, options);
      if (dnsResult) {
        return dnsResult;
      }
    }
  }

  // Reached ONLY when NO positive `open-handle/1` advertisement exists (404 + NXDOMAIN/NODATA).
  if (allowLegacy) {
    return discoverLegacyCashwebFallback(domain, dnsClient, options);
  }
  return undefined;
}

/**
 * Validates the structural schema of a parsed Level 2 `open-handle/1` document (§4.2).
 */
export function validateOpenHandleRecordSchema(
  raw: unknown,
  expectedHandle: string,
): OpenHandleRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new OpenHandleError('INVALID_RECORD', 'Level 2 handle document must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;

  if (obj.version !== 1) {
    throw new OpenHandleError(
      'INVALID_RECORD',
      `Unsupported open-handle/1 document version: ${String(obj.version)}`,
    );
  }
  if (typeof obj.handle !== 'string' || obj.handle !== expectedHandle) {
    throw new OpenHandleError(
      'HANDLE_MISMATCH',
      `Document handle "${String(obj.handle)}" does not match queried handle "${expectedHandle}"`,
      { expected: expectedHandle, actual: obj.handle },
    );
  }
  if (typeof obj.seq !== 'number' || !Number.isSafeInteger(obj.seq) || obj.seq < 1) {
    throw new OpenHandleError(
      'INVALID_RECORD',
      `Document seq must be a safe integer >= 1 (got ${String(obj.seq)})`,
    );
  }
  if (typeof obj.updated_at !== 'string' || !RFC3339_UTC_REGEX.test(obj.updated_at)) {
    throw new OpenHandleError(
      'INVALID_RECORD',
      `Document updated_at must be an RFC 3339 UTC timestamp (got ${String(obj.updated_at)})`,
    );
  }
  if (!obj.identity || typeof obj.identity !== 'object') {
    throw new OpenHandleError('INVALID_RECORD', 'Document missing identity object');
  }
  const identityObj = obj.identity as Record<string, unknown>;
  if (
    identityObj.alg !== 'secp256k1-schnorr-bip340' &&
    identityObj.alg !== 'secp256k1-ecdsa-low-s' &&
    identityObj.alg !== 'ed25519'
  ) {
    throw new OpenHandleError(
      'UNSUPPORTED_ALGORITHM',
      `Unsupported identity.alg: ${String(identityObj.alg)}`,
    );
  }
  if (!isValidOpenHandleIdentity(obj.identity)) {
    throw new OpenHandleError('INVALID_RECORD', 'Malformed identity.pubkey encoding');
  }
  if (obj.next_identity !== undefined && !isValidOpenHandleIdentity(obj.next_identity)) {
    throw new OpenHandleError('INVALID_RECORD', 'Malformed next_identity object');
  }
  if (obj.status !== undefined && obj.status !== 'active' && obj.status !== 'revoked') {
    throw new OpenHandleError(
      'INVALID_RECORD',
      `Invalid status "${String(obj.status)}" (must be "active" or "revoked")`,
    );
  }
  if (typeof obj.signature !== 'string' || !/^[0-9a-f]{128}$/.test(obj.signature)) {
    throw new OpenHandleError('INVALID_SIGNATURE', 'Malformed signature hex encoding');
  }

  return obj as unknown as OpenHandleRecord;
}

/**
 * Fetches and cryptographically verifies a Level 2 `open-handle/1` document (§4.1–§4.3).
 *
 * - When `discovery.directory` is set: `GET <directory>/api/v1/handles/<local>`
 * - When `discovery.directory` is omitted: `GET https://<domain>/.well-known/handles/<local>.json`
 */
export async function fetchOpenHandleRecord(
  normalized: NormalizedOpenHandle,
  discovery: OpenHandleDomainDiscovery,
  options?: OpenHandleTransportOptions,
): Promise<OpenHandleRecord> {
  const encodedLocal = encodeURIComponent(normalized.local);
  const url = discovery.directory
    ? `${discovery.directory}/api/v1/handles/${encodedLocal}`
    : `https://${normalized.domain}/.well-known/handles/${encodedLocal}.json`;

  const response = await fetchBoundedBytes(url, {
    ...options,
    method: 'GET',
    headers: { Accept: 'application/json' },
    maxBytes: MAX_HANDLE_RECORD_BYTES,
  });

  if (response.status === 404) {
    throw new OpenHandleError('NOT_FOUND', `Handle "${normalized.handle}" not found at ${url}`);
  }
  if (!response.ok) {
    throw new OpenHandleError(
      'DISCOVERY_FAILED',
      `Level 2 handle fetch at ${url} returned HTTP ${response.status}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(response.bytes));
  } catch {
    throw new OpenHandleError('INVALID_RECORD', `Malformed JSON in Level 2 response from ${url}`);
  }

  const record = validateOpenHandleRecordSchema(parsed, normalized.handle);

  const valid = verifyOpenHandleSignature(record);
  if (!valid) {
    throw new OpenHandleError(
      'INVALID_SIGNATURE',
      `Cryptographic signature verification failed for "${normalized.handle}"`,
    );
  }

  return record;
}

/**
 * Enforces TOFU identity-key pinning, monotonic `seq >= pinned.max_seq` anti-rollback,
 * `status: "revoked"` signed tombstone handling, and `next_identity` rotation
 * (`open-handle/1` §5.5 & §7.4).
 *
 * Caller MUST have already verified `record`'s cryptographic signature.
 */
export async function verifyOpenHandlePin(
  record: OpenHandleRecord,
  pinStore: OpenHandlePinStore,
  options?: { readonly now?: () => Date },
): Promise<OpenHandlePinRecord> {
  const nowIso = (options?.now ?? (() => new Date()))().toISOString();
  const existing = await pinStore.get(record.handle);

  if (!existing) {
    // First observation (TOFU)
    if (record.status === 'revoked') {
      const tombstonePin: OpenHandlePinRecord = {
        alg: record.identity.alg,
        pubkey: record.identity.pubkey,
        max_seq: record.seq,
        last_verified_at: nowIso,
        revoked: true,
      };
      await pinStore.set(record.handle, tombstonePin);
      throw new OpenHandleError(
        'HANDLE_REVOKED',
        `Handle "${record.handle}" has been revoked (signed tombstone seq=${record.seq})`,
        { handle: record.handle, seq: record.seq },
      );
    }

    const effectiveIdentity = record.next_identity ?? record.identity;
    const initialPin: OpenHandlePinRecord = {
      alg: effectiveIdentity.alg,
      pubkey: effectiveIdentity.pubkey,
      max_seq: record.seq,
      last_verified_at: nowIso,
    };
    await pinStore.set(record.handle, initialPin);
    return initialPin;
  }

  // Subsequent resolution: check identity key equality first (blocking KEY_CHANGED)
  if (record.identity.alg !== existing.alg || record.identity.pubkey !== existing.pubkey) {
    throw new OpenHandleError(
      'KEY_CHANGED',
      `Identity key changed for "${record.handle}" (pinned ${existing.alg}:${existing.pubkey}, received ${record.identity.alg}:${record.identity.pubkey})`,
      {
        handle: record.handle,
        pinned: { alg: existing.alg, pubkey: existing.pubkey },
        received: { alg: record.identity.alg, pubkey: record.identity.pubkey },
      },
    );
  }

  // Anti-rollback check: seq MUST be monotonically non-decreasing (seq >= pinned.max_seq)
  if (record.seq < existing.max_seq) {
    throw new OpenHandleError(
      'ERR_SEQ_ROLLBACK',
      `Rollback detected for "${record.handle}": seq ${record.seq} < pinned max_seq ${existing.max_seq}`,
      { handle: record.handle, seq: record.seq, pinnedMaxSeq: existing.max_seq },
    );
  }

  // Signed tombstone handling (§7.4)
  if (record.status === 'revoked' || existing.revoked) {
    const tombstonePin: OpenHandlePinRecord = {
      alg: existing.alg,
      pubkey: existing.pubkey,
      max_seq: Math.max(existing.max_seq, record.seq),
      last_verified_at: nowIso,
      revoked: true,
    };
    await pinStore.set(record.handle, tombstonePin);
    throw new OpenHandleError(
      'HANDLE_REVOKED',
      `Handle "${record.handle}" is revoked (seq=${tombstonePin.max_seq})`,
      { handle: record.handle, seq: tombstonePin.max_seq },
    );
  }

  // Planned key rotation (§7.4): record signed by pinned old key carrying next_identity
  const nextIdentity = record.next_identity ?? record.identity;
  const updatedPin: OpenHandlePinRecord = {
    alg: nextIdentity.alg,
    pubkey: nextIdentity.pubkey,
    max_seq: record.seq,
    last_verified_at: nowIso,
  };
  await pinStore.set(record.handle, updatedPin);
  return updatedPin;
}

/**
 * Full deterministic `open-handle/1` resolution (§5.1):
 * 1. Normalize handle (`bare domain -> _@domain`, IDNA2008 Punycode, grammar validation)
 * 2. Level 1 domain discovery (`TXT _handle` / `SRV _handle._tcp` / `/.well-known/handle.json`)
 * 3. Level 2 fetch (`<directory>/api/v1/handles/<local>` or static `/.well-known/handles/<local>.json`)
 * 4. JCS canonicalization, tagged SHA-256, signature verification & handle match
 * 5. Optional TOFU pinning, monotonic `seq` anti-rollback, rotation & tombstone enforcement
 */
export async function resolveOpenHandle(
  input: string,
  options?: ResolveOpenHandleOptions,
): Promise<OpenHandleResolutionResult> {
  const normalized = normalizeOpenHandle(input);
  const discovery = await discoverOpenHandleDomain(normalized.domain, options);
  if (!discovery) {
    throw new OpenHandleError(
      'NOT_FOUND',
      `No open-handle/1 discovery record found for domain "${normalized.domain}"`,
    );
  }
  if (!discovery.positiveOpenHandle) {
    throw new OpenHandleError(
      'NOT_FOUND',
      `Domain "${normalized.domain}" only advertises legacy ${discovery.source} (no open-handle/1 record)`,
      { discovery },
    );
  }

  const record = await fetchOpenHandleRecord(normalized, discovery, options);
  let pin: OpenHandlePinRecord | undefined;
  if (options?.pinStore) {
    pin = await verifyOpenHandlePin(record, options.pinStore, { now: options.now });
  } else if (record.status === 'revoked') {
    throw new OpenHandleError(
      'HANDLE_REVOKED',
      `Handle "${normalized.handle}" has been revoked (signed tombstone seq=${record.seq})`,
      { handle: normalized.handle, seq: record.seq },
    );
  }

  return {
    handle: normalized,
    discovery,
    record,
    ...(pin ? { pin } : {}),
  };
}
