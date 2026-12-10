/**
 * Hardened HTTPS transport for `open-handle/1` enforcing all §5.4 operational bounds:
 * - `https://` scheme only (unless `allowLocalDev` is explicitly enabled)
 * - `redirect: 'error'` (zero HTTP 3xx redirects)
 * - Timeout `<= 5,000 ms`
 * - Strict streaming response size cap (`<= 4,096 B` for `handle.json`, `<= 16,384 B` for Level 2)
 * - Private/reserved IP & IP-literal blocking
 */

import { isIpv4Literal, isIpv6Literal, isPrivateOrReservedIp } from './normalize';
import { OpenHandleError } from './types';

export const MAX_OPEN_HANDLE_TIMEOUT_MS = 5_000;
export const MAX_HANDLE_JSON_BYTES = 4_096;
export const MAX_HANDLE_RECORD_BYTES = 16_384;
export const MAX_DOH_RESPONSE_BYTES = 16_384;

export interface OpenHandleTransportOptions {
  readonly fetch?: typeof fetch;
  /** Request timeout in milliseconds; clamped to `<= 5000 ms` per §5.4. */
  readonly timeoutMs?: number;
  /**
   * Optional host-to-IP resolver hook for native clients to enforce private-network
   * blocking against DNS rebinding (`open-handle/1` §5.4).
   */
  readonly resolveHostIps?: (hostname: string) => Promise<readonly string[]>;
  /**
   * Explicitly allow `http://` and loopback/private targets ONLY in local dev/regtest.
   * Defaults to `false`.
   */
  readonly allowLocalDev?: boolean;
}

export interface BoundedFetchOptions extends OpenHandleTransportOptions {
  readonly method?: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly maxBytes: number;
}

export interface BoundedFetchResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
}

function isRedirectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const msg = String((err as { message?: unknown }).message ?? '').toLowerCase();
  const causeMsg = String(
    (err as { cause?: { message?: unknown } }).cause?.message ?? '',
  ).toLowerCase();
  return (
    msg.includes('redirect') || causeMsg.includes('redirect') || msg.includes('opaqueredirect')
  );
}

/**
 * Performs a bounded, redirect-forbidden, timeout-enforced HTTPS fetch.
 */
export async function fetchBoundedBytes(
  url: string,
  options: BoundedFetchOptions,
): Promise<BoundedFetchResponse> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new OpenHandleError('TRANSPORT_ERROR', `Invalid URL: "${url}"`);
  }

  if (parsed.protocol !== 'https:') {
    if (!(options.allowLocalDev && parsed.protocol === 'http:')) {
      throw new OpenHandleError(
        'TRANSPORT_ERROR',
        `Only https:// URLs are permitted for open-handle/1 (got ${parsed.protocol})`,
      );
    }
  }

  if (parsed.username || parsed.password) {
    throw new OpenHandleError(
      'TRANSPORT_ERROR',
      'URL userinfo credentials are not permitted for open-handle/1',
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!options.allowLocalDev) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new OpenHandleError(
        'PRIVATE_IP_BLOCKED',
        `Target host "${hostname}" is in a private or reserved IP range`,
      );
    }
    if (isIpv4Literal(hostname) || isIpv6Literal(hostname) || hostname.startsWith('[')) {
      throw new OpenHandleError(
        'PRIVATE_IP_BLOCKED',
        `Direct IP literal host "${hostname}" is not permitted for open-handle/1`,
      );
    }
    if (options.resolveHostIps) {
      let ips: readonly string[];
      try {
        ips = await options.resolveHostIps(hostname);
      } catch (err) {
        throw new OpenHandleError(
          'TRANSPORT_ERROR',
          `Failed to resolve host IPs for "${hostname}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      for (const ip of ips) {
        if (isPrivateOrReservedIp(ip)) {
          throw new OpenHandleError(
            'PRIVATE_IP_BLOCKED',
            `Host "${hostname}" resolved to private/reserved IP "${ip}"`,
            { hostname, ip },
          );
        }
      }
    }
  }

  const fetchFn = options.fetch ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new OpenHandleError('TRANSPORT_ERROR', 'No fetch implementation available');
  }

  const requestedTimeout = options.timeoutMs ?? MAX_OPEN_HANDLE_TIMEOUT_MS;
  const timeoutMs = Math.max(1, Math.min(requestedTimeout, MAX_OPEN_HANDLE_TIMEOUT_MS));

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: options.method ?? 'GET',
        headers: options.headers,
        body: options.body ? (options.body as unknown as BodyInit) : undefined,
        redirect: 'error',
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new OpenHandleError('TIMEOUT', `Request to "${url}" timed out after ${timeoutMs}ms`);
      }
      if (isRedirectError(err)) {
        throw new OpenHandleError(
          'REDIRECT_BLOCKED',
          `HTTP redirects are forbidden for open-handle/1 ("${url}")`,
        );
      }
      throw new OpenHandleError(
        'TRANSPORT_ERROR',
        `Network error fetching "${url}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancel errors
      }
      throw new OpenHandleError(
        'REDIRECT_BLOCKED',
        `HTTP ${response.status} redirect is forbidden for open-handle/1 ("${url}")`,
      );
    }

    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancel errors
        }
        throw new OpenHandleError(
          'SIZE_LIMIT_EXCEEDED',
          `Response from "${url}" exceeds maximum size of ${options.maxBytes} bytes (Content-Length: ${declaredLength})`,
          { maxBytes: options.maxBytes, declaredLength },
        );
      }
    }

    const bytes = await readBoundedBody(response, options.maxBytes, url, () => timedOut, timeoutMs);

    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers ?? new Headers(),
      bytes,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedBody(
  response: Response,
  maxBytes: number,
  url: string,
  isTimedOut: () => boolean,
  timeoutMs: number,
): Promise<Uint8Array> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors
            }
            throw new OpenHandleError(
              'SIZE_LIMIT_EXCEEDED',
              `Response stream from "${url}" exceeded maximum size of ${maxBytes} bytes`,
              { maxBytes },
            );
          }
          chunks.push(value);
        }
      }
    } catch (err) {
      if (err instanceof OpenHandleError) throw err;
      if (isTimedOut()) {
        throw new OpenHandleError(
          'TIMEOUT',
          `Reading response from "${url}" timed out after ${timeoutMs}ms`,
        );
      }
      throw new OpenHandleError(
        'TRANSPORT_ERROR',
        `Error reading response from "${url}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  // Fallback for mocked Response objects without ReadableStream body.
  let bytes: Uint8Array;
  try {
    if (typeof response.arrayBuffer === 'function') {
      bytes = new Uint8Array(await response.arrayBuffer());
    } else if (typeof response.text === 'function') {
      bytes = new TextEncoder().encode(await response.text());
    } else if (typeof response.json === 'function') {
      bytes = new TextEncoder().encode(JSON.stringify(await response.json()));
    } else {
      bytes = new Uint8Array(0);
    }
  } catch (err) {
    if (isTimedOut()) {
      throw new OpenHandleError(
        'TIMEOUT',
        `Reading response from "${url}" timed out after ${timeoutMs}ms`,
      );
    }
    throw new OpenHandleError(
      'TRANSPORT_ERROR',
      `Error reading response from "${url}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (bytes.byteLength > maxBytes) {
    throw new OpenHandleError(
      'SIZE_LIMIT_EXCEEDED',
      `Response from "${url}" exceeded maximum size of ${maxBytes} bytes (received ${bytes.byteLength})`,
      { maxBytes, receivedBytes: bytes.byteLength },
    );
  }
  return bytes;
}
