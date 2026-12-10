/**
 * Canonical TypeScript types and error taxonomy for Open Handle Discovery (`open-handle/1`).
 *
 * Normative specification: `docs/protocol/open-handle-discovery.md`.
 */

export type OpenHandleErrorCode =
  | 'INVALID_HANDLE'
  | 'DISCOVERY_AMBIGUOUS'
  | 'DISCOVERY_FAILED'
  | 'NOT_FOUND'
  | 'INVALID_RECORD'
  | 'INVALID_SIGNATURE'
  | 'UNSUPPORTED_ALGORITHM'
  | 'HANDLE_MISMATCH'
  | 'KEY_CHANGED'
  | 'ERR_SEQ_ROLLBACK'
  | 'HANDLE_REVOKED'
  | 'TRANSPORT_ERROR'
  | 'SIZE_LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'PRIVATE_IP_BLOCKED'
  | 'REDIRECT_BLOCKED';

export class OpenHandleError extends Error {
  readonly code: OpenHandleErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: OpenHandleErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'OpenHandleError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface NormalizedOpenHandle {
  /** Canonical normalized handle (`localpart@domain`, or `_@domain` for bare domains). */
  readonly handle: string;
  /** Canonical normalized localpart (`_` for bare domains). */
  readonly local: string;
  /** Canonical normalized ASCII Punycode domain (lowercase, no trailing dot). */
  readonly domain: string;
  /** True when the input was a bare domain normalized to `_@domain`. */
  readonly isBareDomain: boolean;
}

export type OpenHandleIdentityAlg =
  | 'secp256k1-schnorr-bip340'
  | 'secp256k1-ecdsa-low-s'
  | 'ed25519';

export interface OpenHandleIdentity {
  readonly alg: OpenHandleIdentityAlg;
  readonly pubkey: string;
}

export interface OpenHandleRelayEndpoint {
  readonly endpoint: string;
  readonly priority: number;
  readonly weight: number;
}

export interface OpenHandleSrvRecord {
  readonly target: string;
  readonly port: number;
  readonly priority: number;
  readonly weight: number;
}

export interface OpenHandleTxtDiscovery {
  readonly version: 'oh1';
  readonly dir?: string;
  readonly relay?: string;
  readonly net?: string;
  readonly extra?: Readonly<Record<string, string>>;
}

export type OpenHandleDiscoverySource =
  | 'dns-txt'
  | 'dns-srv'
  | 'well-known-handle'
  | 'legacy-cashweb'
  | 'legacy-cashweb-srv';

export interface OpenHandleDomainDiscovery {
  readonly version: 1;
  readonly domain: string;
  readonly source: OpenHandleDiscoverySource;
  /**
   * True when the domain published any positive `open-handle/1` advertisement
   * (`TXT _handle.<domain>` with `v=oh1`, non-`.` `SRV _handle._tcp.<domain>`,
   * or HTTP 200 on `/.well-known/handle.json`).
   */
  readonly positiveOpenHandle: boolean;
  readonly directory?: string;
  readonly relay?: string;
  readonly relays?: readonly OpenHandleRelayEndpoint[];
  readonly mail_gateway?: string;
  readonly network?: string;
  readonly dnssecValidated?: boolean;
}

export interface OpenHandlePaymentMethod {
  readonly address?: string;
  readonly stealth_pubkey?: string;
  readonly silent_payment?: string;
  readonly bolt12?: string;
  readonly lnurlp?: string;
  readonly dksap_stamp_pubkey?: string;
  readonly [key: string]: unknown;
}

export interface OpenHandleCashwebMessaging {
  readonly relay: string;
  readonly encryption_pubkey: string;
  readonly dksap_stamp_pubkey?: string;
  readonly [key: string]: unknown;
}

export interface OpenHandleNostrMessaging {
  readonly pubkey: string;
  readonly relays?: readonly string[];
  readonly [key: string]: unknown;
}

export interface OpenHandleEmailMessaging {
  readonly address: string;
  readonly gateway?: boolean;
  readonly [key: string]: unknown;
}

export interface OpenHandleMessaging {
  readonly cashweb?: OpenHandleCashwebMessaging;
  readonly nostr?: OpenHandleNostrMessaging;
  readonly email?: OpenHandleEmailMessaging;
  readonly [key: string]: unknown;
}

export interface OpenHandleAttestation {
  readonly type: string;
  readonly name: string;
  readonly chain?: string;
  readonly proof: string;
  readonly [key: string]: unknown;
}

export type OpenHandleRecordStatus = 'active' | 'revoked';

export interface UnsignedOpenHandleRecord {
  readonly version: 1;
  readonly handle: string;
  readonly seq: number;
  readonly updated_at: string;
  readonly identity: OpenHandleIdentity;
  readonly next_identity?: OpenHandleIdentity;
  readonly payments?: Readonly<Record<string, OpenHandlePaymentMethod>>;
  readonly messaging?: OpenHandleMessaging;
  readonly attestations?: readonly OpenHandleAttestation[];
  readonly status?: OpenHandleRecordStatus;
  readonly [key: string]: unknown;
}

export interface OpenHandleRecord extends UnsignedOpenHandleRecord {
  readonly signature: string;
}

export interface OpenHandlePinRecord {
  readonly alg: OpenHandleIdentityAlg;
  readonly pubkey: string;
  readonly max_seq: number;
  readonly last_verified_at: string;
  readonly revoked?: boolean;
}

/**
 * Abstract TOFU identity-key pin store (`open-handle/1` §5.5 & §7.4).
 */
export interface OpenHandlePinStore {
  get(handle: string): OpenHandlePinRecord | undefined | Promise<OpenHandlePinRecord | undefined>;
  set(handle: string, pin: OpenHandlePinRecord): void | Promise<void>;
}

/**
 * Simple in-memory implementation of {@link OpenHandlePinStore}.
 */
export class InMemoryOpenHandlePinStore implements OpenHandlePinStore {
  private readonly pins = new Map<string, OpenHandlePinRecord>();

  get(handle: string): OpenHandlePinRecord | undefined {
    return this.pins.get(handle);
  }

  set(handle: string, pin: OpenHandlePinRecord): void {
    this.pins.set(handle, { ...pin });
  }

  clear(): void {
    this.pins.clear();
  }
}

export interface OpenHandleNip05Projection {
  readonly names: Readonly<Record<string, string>>;
  readonly relays?: Readonly<Record<string, readonly string[]>>;
}

export interface OpenHandleResolutionResult {
  readonly handle: NormalizedOpenHandle;
  readonly discovery: OpenHandleDomainDiscovery;
  readonly record: OpenHandleRecord;
  readonly pin?: OpenHandlePinRecord;
}
