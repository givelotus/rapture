/**
 * RFC 8484 DNS-over-HTTPS (`application/dns-message`) wire codec,
 * `TXT _handle.<domain>` parser (`open-handle/1` §3.1), and
 * RFC 2782 `SRV _handle._tcp.<domain>` selector (`open-handle/1` §3.2).
 *
 * Pure TypeScript with zero Node-only imports so browser/PWA and Node runtimes
 * share identical DNS parsing and fail-closed semantics.
 */

import { normalizeOpenHandleDomain, validateOpenHandleOrigin } from './normalize';
import { fetchBoundedBytes, MAX_DOH_RESPONSE_BYTES, OpenHandleTransportOptions } from './transport';
import {
  OpenHandleError,
  OpenHandleRelayEndpoint,
  OpenHandleSrvRecord,
  OpenHandleTxtDiscovery,
} from './types';

export const DNS_TYPE_TXT = 16;
export const DNS_TYPE_SRV = 33;
export const DNS_CLASS_IN = 1;

export const DNS_RCODE_NOERROR = 0;
export const DNS_RCODE_NXDOMAIN = 3;

export interface DohQueryResponse {
  readonly rcode: number;
  readonly dnssecValidated: boolean;
  readonly txtRecords: readonly string[];
  readonly srvRecords: readonly OpenHandleSrvRecord[];
}

export interface OpenHandleDnsClient {
  resolveTxt(name: string): Promise<{
    readonly status: 'ok' | 'nxdomain' | 'nodata';
    readonly records: readonly string[];
    readonly dnssecValidated?: boolean;
  }>;
  resolveSrv?(name: string): Promise<{
    readonly status: 'ok' | 'nxdomain' | 'nodata';
    readonly records: readonly OpenHandleSrvRecord[];
    readonly dnssecValidated?: boolean;
  }>;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/**
 * Encodes a standard RFC 1035 DNS query wire message suitable for RFC 8484 DoH
 * (`application/dns-message`). Uses ID = 0 per RFC 8484 §4.1 for HTTP caching.
 */
export function encodeDnsQuery(name: string, qtype: number): Uint8Array {
  const trimmed = name.replace(/\.+$/, '');
  const labels = trimmed ? trimmed.split('.') : [];
  const encodedLabels: Uint8Array[] = [];
  let qnameLen = 1; // trailing zero-length root label

  for (const label of labels) {
    const bytes = utf8Encoder.encode(label);
    if (bytes.length === 0 || bytes.length > 63) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `Invalid DNS label length for "${label}" in "${name}"`,
      );
    }
    encodedLabels.push(bytes);
    qnameLen += 1 + bytes.length;
  }

  const packet = new Uint8Array(12 + qnameLen + 4);
  const view = new DataView(packet.buffer);
  // Header: ID = 0, Flags = 0x0120 (RD=1, AD=1), QDCOUNT = 1
  view.setUint16(0, 0x0000);
  view.setUint16(2, 0x0120);
  view.setUint16(4, 1);
  view.setUint16(6, 0);
  view.setUint16(8, 0);
  view.setUint16(10, 0);

  let offset = 12;
  for (const labelBytes of encodedLabels) {
    packet[offset++] = labelBytes.length;
    packet.set(labelBytes, offset);
    offset += labelBytes.length;
  }
  packet[offset++] = 0; // root label
  view.setUint16(offset, qtype);
  view.setUint16(offset + 2, DNS_CLASS_IN);
  return packet;
}

function readDnsName(
  packet: Uint8Array,
  startOffset: number,
): { readonly name: string; readonly nextOffset: number } {
  const labels: string[] = [];
  let offset = startOffset;
  let nextOffset = -1;
  let jumps = 0;

  while (true) {
    if (offset >= packet.length) {
      throw new OpenHandleError('DISCOVERY_FAILED', 'Truncated DNS name in wire response');
    }
    const len = packet[offset];
    if (len === 0) {
      if (nextOffset === -1) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= packet.length) {
        throw new OpenHandleError('DISCOVERY_FAILED', 'Truncated DNS compression pointer');
      }
      if (++jumps > 32) {
        throw new OpenHandleError('DISCOVERY_FAILED', 'DNS compression pointer loop detected');
      }
      const ptr = ((len & 0x3f) << 8) | packet[offset + 1];
      if (nextOffset === -1) nextOffset = offset + 2;
      offset = ptr;
      continue;
    }
    if ((len & 0xc0) !== 0) {
      throw new OpenHandleError('DISCOVERY_FAILED', 'Unsupported DNS label type bits');
    }
    offset += 1;
    if (offset + len > packet.length) {
      throw new OpenHandleError('DISCOVERY_FAILED', 'Truncated DNS label in wire response');
    }
    labels.push(utf8Decoder.decode(packet.subarray(offset, offset + len)));
    offset += len;
  }

  return { name: labels.join('.'), nextOffset };
}

/**
 * Decodes an RFC 1035 / RFC 8484 DNS wire response extracting `TXT` and `SRV` answer records.
 */
export function decodeDnsResponse(packet: Uint8Array): DohQueryResponse {
  if (packet.length < 12) {
    throw new OpenHandleError('DISCOVERY_FAILED', 'DNS wire response shorter than 12-byte header');
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const flags = view.getUint16(2);
  const rcode = flags & 0x000f;
  const dnssecValidated = (flags & 0x0020) !== 0;
  const qdcount = view.getUint16(4);
  const ancount = view.getUint16(6);

  let offset = 12;
  for (let i = 0; i < qdcount; i++) {
    const qname = readDnsName(packet, offset);
    offset = qname.nextOffset + 4; // QTYPE (2) + QCLASS (2)
    if (offset > packet.length) {
      throw new OpenHandleError('DISCOVERY_FAILED', 'Truncated DNS question section');
    }
  }

  const txtRecords: string[] = [];
  const srvRecords: OpenHandleSrvRecord[] = [];

  for (let i = 0; i < ancount; i++) {
    const rrName = readDnsName(packet, offset);
    offset = rrName.nextOffset;
    if (offset + 10 > packet.length) {
      throw new OpenHandleError('DISCOVERY_FAILED', 'Truncated DNS answer RR header');
    }
    const rrType = view.getUint16(offset);
    const rrClass = view.getUint16(offset + 2);
    const rdlength = view.getUint16(offset + 8);
    offset += 10;
    if (offset + rdlength > packet.length) {
      throw new OpenHandleError('DISCOVERY_FAILED', 'Truncated DNS answer RDATA');
    }
    const rdataEnd = offset + rdlength;

    if (rrClass === DNS_CLASS_IN && rrType === DNS_TYPE_TXT) {
      // RFC 1035: concatenate multi-string character-strings in RDATA.
      const parts: Uint8Array[] = [];
      let pos = offset;
      let totalLen = 0;
      while (pos < rdataEnd) {
        const strLen = packet[pos++];
        if (pos + strLen > rdataEnd) {
          throw new OpenHandleError('DISCOVERY_FAILED', 'Malformed DNS TXT RDATA');
        }
        parts.push(packet.subarray(pos, pos + strLen));
        totalLen += strLen;
        pos += strLen;
      }
      const joined = new Uint8Array(totalLen);
      let cursor = 0;
      for (const part of parts) {
        joined.set(part, cursor);
        cursor += part.length;
      }
      txtRecords.push(utf8Decoder.decode(joined));
    } else if (rrClass === DNS_CLASS_IN && rrType === DNS_TYPE_SRV) {
      if (rdlength < 7) {
        throw new OpenHandleError('DISCOVERY_FAILED', 'Malformed DNS SRV RDATA');
      }
      const priority = view.getUint16(offset);
      const weight = view.getUint16(offset + 2);
      const port = view.getUint16(offset + 4);
      const target = readDnsName(packet, offset + 6).name;
      srvRecords.push({
        priority,
        weight,
        port,
        target: target || '.',
      });
    }

    offset = rdataEnd;
  }

  return {
    rcode,
    dnssecValidated,
    txtRecords,
    srvRecords,
  };
}

/**
 * Executes an RFC 8484 DNS-over-HTTPS query (`POST` with `application/dns-message`).
 */
export async function queryDoh(
  dohEndpoint: string,
  name: string,
  qtype: number,
  options?: OpenHandleTransportOptions,
): Promise<DohQueryResponse> {
  const queryPacket = encodeDnsQuery(name, qtype);
  const response = await fetchBoundedBytes(dohEndpoint, {
    ...options,
    method: 'POST',
    headers: {
      'Content-Type': 'application/dns-message',
      Accept: 'application/dns-message',
    },
    body: queryPacket,
    maxBytes: MAX_DOH_RESPONSE_BYTES,
  });

  if (!response.ok) {
    throw new OpenHandleError(
      'DISCOVERY_FAILED',
      `DoH resolver returned HTTP ${response.status} for ${name}`,
    );
  }
  return decodeDnsResponse(response.bytes);
}

/**
 * Creates an {@link OpenHandleDnsClient} backed by an RFC 8484 DoH endpoint
 * (e.g. `https://cloudflare-dns.com/dns-query` or `https://dns.google/dns-query`).
 */
export function createDohDnsClient(
  dohEndpoint: string,
  options?: OpenHandleTransportOptions,
): OpenHandleDnsClient {
  return {
    async resolveTxt(name: string) {
      const res = await queryDoh(dohEndpoint, name, DNS_TYPE_TXT, options);
      if (res.rcode === DNS_RCODE_NXDOMAIN) {
        return { status: 'nxdomain', records: [], dnssecValidated: res.dnssecValidated };
      }
      if (res.rcode !== DNS_RCODE_NOERROR) {
        throw new OpenHandleError(
          'DISCOVERY_FAILED',
          `DoH TXT query for "${name}" failed with RCODE ${res.rcode}`,
        );
      }
      if (res.txtRecords.length === 0) {
        return { status: 'nodata', records: [], dnssecValidated: res.dnssecValidated };
      }
      return {
        status: 'ok',
        records: res.txtRecords,
        dnssecValidated: res.dnssecValidated,
      };
    },
    async resolveSrv(name: string) {
      const res = await queryDoh(dohEndpoint, name, DNS_TYPE_SRV, options);
      if (res.rcode === DNS_RCODE_NXDOMAIN) {
        return { status: 'nxdomain', records: [], dnssecValidated: res.dnssecValidated };
      }
      if (res.rcode !== DNS_RCODE_NOERROR) {
        throw new OpenHandleError(
          'DISCOVERY_FAILED',
          `DoH SRV query for "${name}" failed with RCODE ${res.rcode}`,
        );
      }
      if (res.srvRecords.length === 0) {
        return { status: 'nodata', records: [], dnssecValidated: res.dnssecValidated };
      }
      return {
        status: 'ok',
        records: res.srvRecords,
        dnssecValidated: res.dnssecValidated,
      };
    },
  };
}

/**
 * Parses a single `_handle.<domain>` TXT record per `open-handle/1` §3.1.
 *
 * - Returns `undefined` if the first token is not `v=oh1` (ignored per spec).
 * - Throws `DISCOVERY_FAILED` if `v=oh1` is present but a known tag (`dir`, `relay`) is malformed.
 */
export function parseOpenHandleTxtRecord(
  txt: string,
  options?: { readonly allowLocalDev?: boolean },
): OpenHandleTxtDiscovery | undefined {
  if (typeof txt !== 'string') return undefined;
  const tokens = txt.split(' ').filter((t) => t.length > 0);
  if (tokens.length === 0 || tokens[0] !== 'v=oh1') {
    return undefined;
  }

  let dir: string | undefined;
  let relay: string | undefined;
  let net: string | undefined;
  const extra: Record<string, string> = {};

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    const eqIdx = token.indexOf('=');
    if (eqIdx <= 0) {
      // Ignore malformed/unknown token for forward compatibility
      continue;
    }
    const key = token.slice(0, eqIdx);
    const value = token.slice(eqIdx + 1);
    switch (key) {
      case 'dir': {
        const validated = validateOpenHandleOrigin(value, options);
        if (!validated) {
          throw new OpenHandleError(
            'DISCOVERY_FAILED',
            `Invalid dir= origin in _handle TXT record: "${value}"`,
          );
        }
        dir = validated;
        break;
      }
      case 'relay': {
        const validated = validateOpenHandleOrigin(value, options);
        if (!validated) {
          throw new OpenHandleError(
            'DISCOVERY_FAILED',
            `Invalid relay= origin in _handle TXT record: "${value}"`,
          );
        }
        relay = validated;
        break;
      }
      case 'net': {
        if (!value) {
          throw new OpenHandleError('DISCOVERY_FAILED', 'Empty net= value in _handle TXT record');
        }
        net = value;
        break;
      }
      default:
        extra[key] = value;
        break;
    }
  }

  return {
    version: 'oh1',
    ...(dir ? { dir } : {}),
    ...(relay ? { relay } : {}),
    ...(net ? { net } : {}),
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
  };
}

/**
 * Parses a set of TXT records at `_handle.<domain>` per `open-handle/1` §3.1:
 * - Ignores records whose first token is not `v=oh1`.
 * - Fails closed with `DISCOVERY_AMBIGUOUS` if more than one `v=oh1` record exists.
 */
export function parseOpenHandleTxtRecords(
  records: readonly string[],
  options?: { readonly allowLocalDev?: boolean },
): OpenHandleTxtDiscovery | undefined {
  const oh1Raw = records.filter((rec) => {
    if (typeof rec !== 'string') return false;
    const first = rec.split(' ').find((t) => t.length > 0);
    return first === 'v=oh1';
  });

  if (oh1Raw.length === 0) {
    return undefined;
  }
  if (oh1Raw.length > 1) {
    throw new OpenHandleError(
      'DISCOVERY_AMBIGUOUS',
      `Multiple v=oh1 TXT records (${oh1Raw.length}) found at _handle; failing closed`,
      { count: oh1Raw.length },
    );
  }
  return parseOpenHandleTxtRecord(oh1Raw[0], options);
}

/**
 * Orders RFC 2782 `SRV _handle._tcp.<domain>` records by ascending priority and
 * weighted random selection within equal priorities (`open-handle/1` §3.2).
 *
 * - Target `.` signals explicit opt-out.
 * - Port MUST be `443` unless `allowNonStandardPort` is enabled.
 */
export function selectOrderedSrvRelays(
  records: readonly OpenHandleSrvRecord[],
  options?: {
    readonly allowNonStandardPort?: boolean;
    readonly random?: () => number;
    readonly deterministic?: boolean;
  },
): { readonly optedOut: boolean; readonly relays: readonly OpenHandleRelayEndpoint[] } {
  if (records.length === 0) {
    return { optedOut: false, relays: [] };
  }

  const nonOptOut = records.filter((r) => r.target.trim() !== '.');
  if (nonOptOut.length === 0) {
    return { optedOut: true, relays: [] };
  }

  const validated: Array<{
    readonly endpoint: string;
    readonly priority: number;
    readonly weight: number;
  }> = [];

  for (const rec of nonOptOut) {
    if (!options?.allowNonStandardPort && rec.port !== 443) {
      throw new OpenHandleError(
        'DISCOVERY_FAILED',
        `SRV record target "${rec.target}" uses non-443 port ${rec.port}`,
      );
    }
    const normalizedTarget = normalizeOpenHandleDomain(rec.target);
    const endpoint =
      rec.port === 443 ? `https://${normalizedTarget}` : `https://${normalizedTarget}:${rec.port}`;
    validated.push({
      endpoint,
      priority: rec.priority,
      weight: rec.weight,
    });
  }

  // Group by ascending priority
  const byPriority = new Map<number, typeof validated>();
  for (const item of validated) {
    const group = byPriority.get(item.priority) ?? [];
    group.push(item);
    byPriority.set(item.priority, group);
  }

  const sortedPriorities = [...byPriority.keys()].sort((a, b) => a - b);
  const ordered: OpenHandleRelayEndpoint[] = [];
  const rand = options?.random ?? Math.random;

  for (const priority of sortedPriorities) {
    const group = [...(byPriority.get(priority) ?? [])];
    if (options?.deterministic) {
      group.sort((a, b) => b.weight - a.weight || a.endpoint.localeCompare(b.endpoint));
      ordered.push(...group);
      continue;
    }

    // RFC 2782 weighted random selection within equal priority
    while (group.length > 0) {
      const totalWeight = group.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
      if (totalWeight === 0) {
        ordered.push(group.shift()!);
        continue;
      }
      const threshold = rand() * totalWeight;
      let running = 0;
      let chosenIdx = group.length - 1;
      for (let i = 0; i < group.length; i++) {
        running += Math.max(0, group[i].weight);
        if (running >= threshold) {
          chosenIdx = i;
          break;
        }
      }
      ordered.push(group.splice(chosenIdx, 1)[0]);
    }
  }

  return { optedOut: false, relays: ordered };
}
