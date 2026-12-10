/**
 * Handle normalization, IDNA2008 Punycode domain validation, HTTPS origin validation,
 * and private/reserved IP range checks for `open-handle/1` (§2 & §5.4).
 */

import { NormalizedOpenHandle, OpenHandleError } from './types';

/**
 * Normative regex for normalized `localpart` (`open-handle/1` §2.3).
 * Length 1..64 octets; bare `_` or `[a-z0-9]` bounded with internal `[a-z0-9._-]`.
 */
export const OPEN_HANDLE_LOCALPART_REGEX = /^(?:_|[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?)$/;

const ASCII_WHITESPACE_TRIM_REGEX = /^[\x20\x09\x0a\x0d]+|[\x20\x09\x0a\x0d]+$/g;
const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FORBIDDEN_RAW_DOMAIN_CHARS = /[\x00-\x20\x7f/?#:@[\]\\]/;

/**
 * Returns true if the string is an IPv4 literal (dotted-quad).
 */
export function isIpv4Literal(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

/**
 * Returns true if the string is an IPv6 literal (bracketed or bare colon-hex).
 */
export function isIpv6Literal(host: string): boolean {
  const unwrapped = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (!unwrapped.includes(':')) return false;
  return /^[0-9a-fA-F:.]+$/.test(unwrapped);
}

/**
 * Returns true if `ip` is in a loopback, RFC 1918 private, link-local, ULA,
 * CGNAT, unspecified, or multicast/reserved IPv4 or IPv6 range (`open-handle/1` §5.4).
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();
  const unwrapped =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;

  if (isIpv4Literal(unwrapped)) {
    const [a, b] = unwrapped.split('.').map(Number);
    // 0.0.0.0/8 (unspecified/this network)
    if (a === 0) return true;
    // 10.0.0.0/8 (RFC 1918)
    if (a === 10) return true;
    // 100.64.0.0/10 (RFC 6598 CGNAT)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (RFC 1918)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16 (RFC 1918)
    if (a === 192 && b === 168) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
    if (a >= 224) return true;
    return false;
  }

  if (isIpv6Literal(unwrapped)) {
    const expanded = expandIpv6(unwrapped);
    if (!expanded) return true; // Fail closed on unparseable IPv6
    // :: (unspecified) and ::1 (loopback)
    const isAllZeroPrefix = expanded.slice(0, 7).every((g) => g === 0);
    if (isAllZeroPrefix && (expanded[7] === 0 || expanded[7] === 1)) {
      return true;
    }
    // IPv4-mapped ::ffff:0:0/96
    if (
      expanded[0] === 0 &&
      expanded[1] === 0 &&
      expanded[2] === 0 &&
      expanded[3] === 0 &&
      expanded[4] === 0 &&
      expanded[5] === 0xffff
    ) {
      const a = (expanded[6] >> 8) & 0xff;
      const b = expanded[6] & 0xff;
      const c = (expanded[7] >> 8) & 0xff;
      const d = expanded[7] & 0xff;
      return isPrivateOrReservedIp(`${a}.${b}.${c}.${d}`);
    }
    const first = expanded[0];
    // fc00::/7 (ULA)
    if ((first & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((first & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (deprecated site-local)
    if ((first & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((first & 0xff00) === 0xff00) return true;
    return false;
  }

  return false;
}

function expandIpv6(raw: string): number[] | undefined {
  let addr = raw;
  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = addr.lastIndexOf(':');
  const tail = addr.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (!isIpv4Literal(tail)) return undefined;
    const [a, b, c, d] = tail.split('.').map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return undefined;

  const parseGroups = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseGroups(halves[0]);
    return groups && groups.length === 8 ? groups : undefined;
  }

  const left = parseGroups(halves[0]);
  const right = parseGroups(halves[1]);
  if (!left || !right) return undefined;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Normalizes and validates a domain name per `open-handle/1` §2.2:
 * - Strips a single trailing `.` if present
 * - Converts IDN to lowercase ASCII Punycode (`ToASCII` with STD3 ASCII & DNS length rules)
 * - Rejects IP literals, single-label domains, empty labels, and domains > 253 octets
 *
 * Throws {@link OpenHandleError} (`INVALID_HANDLE`) if invalid.
 */
export function normalizeOpenHandleDomain(rawDomain: string): string {
  if (typeof rawDomain !== 'string') {
    throw new OpenHandleError('INVALID_HANDLE', 'Domain must be a string');
  }
  let candidate = rawDomain.replace(ASCII_WHITESPACE_TRIM_REGEX, '');
  if (!candidate) {
    throw new OpenHandleError('INVALID_HANDLE', 'Domain must not be empty');
  }
  // Strip at most ONE trailing dot per §2.2 step 3.
  if (candidate.endsWith('.')) {
    candidate = candidate.slice(0, -1);
  }
  if (!candidate || FORBIDDEN_RAW_DOMAIN_CHARS.test(candidate)) {
    throw new OpenHandleError('INVALID_HANDLE', `Invalid domain syntax: "${rawDomain}"`);
  }
  // Reject IP literals up front before URL parser normalization.
  if (isIpv4Literal(candidate) || isIpv6Literal(candidate)) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `IP address literals are not valid domains: "${rawDomain}"`,
    );
  }

  let asciiHost: string;
  try {
    const parsed = new URL(`https://${candidate}`);
    if (
      parsed.port !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      throw new OpenHandleError('INVALID_HANDLE', `Invalid domain syntax: "${rawDomain}"`);
    }
    asciiHost = parsed.hostname.toLowerCase();
  } catch (err) {
    if (err instanceof OpenHandleError) throw err;
    throw new OpenHandleError('INVALID_HANDLE', `Invalid IDNA domain: "${rawDomain}"`);
  }

  if (!asciiHost || asciiHost.length > 253) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `Domain exceeds maximum length (253 octets): "${rawDomain}"`,
    );
  }
  // URL parser normalizes numeric IP forms (e.g. 0x7f000001 -> 127.0.0.1); reject those too.
  if (isIpv4Literal(asciiHost) || isIpv6Literal(asciiHost) || asciiHost.startsWith('[')) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `IP address literals are not valid domains: "${rawDomain}"`,
    );
  }

  const labels = asciiHost.split('.');
  if (labels.length < 2) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `Single-label domains are not permitted: "${rawDomain}"`,
    );
  }

  for (const label of labels) {
    if (!DOMAIN_LABEL_REGEX.test(label)) {
      throw new OpenHandleError(
        'INVALID_HANDLE',
        `Invalid DNS label "${label}" in domain "${rawDomain}"`,
      );
    }
    // RFC 5891 §4.2.3.1: disallow '--' in positions 3-4 unless ACE prefix 'xn--'.
    if (label.length >= 4 && label[2] === '-' && label[3] === '-' && !label.startsWith('xn--')) {
      throw new OpenHandleError(
        'INVALID_HANDLE',
        `Invalid R-LDH label "${label}" in domain "${rawDomain}"`,
      );
    }
  }

  // TLD must not be all-numeric (prevents numeric IP-like strings such as 1.2).
  if (/^[0-9]+$/.test(labels[labels.length - 1])) {
    throw new OpenHandleError('INVALID_HANDLE', `Numeric TLD is not permitted: "${rawDomain}"`);
  }

  return asciiHost;
}

/**
 * Normalizes and validates an `open-handle/1` handle (`localpart@domain` or bare `domain`).
 * Throws {@link OpenHandleError} (`INVALID_HANDLE`) if syntactically invalid.
 */
export function normalizeOpenHandle(input: string): NormalizedOpenHandle {
  if (typeof input !== 'string') {
    throw new OpenHandleError('INVALID_HANDLE', 'Handle must be a string');
  }
  const trimmed = input.replace(ASCII_WHITESPACE_TRIM_REGEX, '');
  if (!trimmed) {
    throw new OpenHandleError('INVALID_HANDLE', 'Handle must not be empty');
  }

  const parts = trimmed.split('@');
  if (parts.length > 2) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `Handle must contain at most one "@" separator: "${input}"`,
    );
  }

  const isBareDomain = parts.length === 1;
  const rawLocal = isBareDomain ? '_' : parts[0];
  const rawDomain = isBareDomain ? parts[0] : parts[1];

  const domain = normalizeOpenHandleDomain(rawDomain);
  const local = rawLocal.replace(/[A-Z]/g, (ch) => ch.toLowerCase());

  if (local.includes('..')) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `Localpart must not contain ".." path traversal: "${input}"`,
    );
  }

  if (!OPEN_HANDLE_LOCALPART_REGEX.test(local)) {
    throw new OpenHandleError(
      'INVALID_HANDLE',
      `Localpart does not conform to open-handle/1 grammar: "${rawLocal}"`,
    );
  }

  return {
    handle: `${local}@${domain}`,
    local,
    domain,
    isBareDomain,
  };
}

/**
 * Non-throwing variant of {@link normalizeOpenHandle}.
 */
export function tryNormalizeOpenHandle(input: string): NormalizedOpenHandle | undefined {
  try {
    return normalizeOpenHandle(input);
  } catch {
    return undefined;
  }
}

/**
 * Validates that a URL string is a canonical `https://` origin without userinfo,
 * query string, fragment, non-root path, or IP literal (`open-handle/1` §3.1, §3.3, §5.4).
 *
 * Returns the normalized origin string (without trailing slash) or `undefined` if invalid.
 */
export function validateOpenHandleOrigin(
  rawUrl: unknown,
  options?: { readonly allowLocalDev?: boolean },
): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== 'https:') {
    if (!(options?.allowLocalDev && parsed.protocol === 'http:')) {
      return undefined;
    }
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return undefined;
  }
  // Must be an origin (no path, or only trailing '/').
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    return undefined;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) return undefined;

  if (!options?.allowLocalDev) {
    if (isIpv4Literal(hostname) || isIpv6Literal(hostname) || hostname.startsWith('[')) {
      return undefined;
    }
    try {
      normalizeOpenHandleDomain(hostname);
    } catch {
      return undefined;
    }
  }

  return parsed.origin;
}
