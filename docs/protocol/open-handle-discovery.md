# Open Handle Discovery (`open-handle/1`)

> [!NOTE]
> **Superseded / Historical Reference:** The canonical `open-handle/1` specification and shared TypeScript resolver now live in `givelotus/lotus`:
>
> - Canonical spec: [`docs/lotus/open-handle-discovery.md`](https://github.com/givelotus/lotus/blob/main/docs/lotus/open-handle-discovery.md)
> - Shared SDK package: `@givelotus/open-handle` ([`sdk/typescript/open-handle`](https://github.com/givelotus/lotus/tree/main/sdk/typescript/open-handle))
>
> Rapture's `@frank/cashweb` package consumes `@givelotus/open-handle`. This copy is retained as historical reference; make normative protocol updates in `givelotus/lotus`.

Status: **candidate open specification** (`open-handle/1`). This is a brand-neutral,
application-layer identity and payment-endpoint discovery protocol. It defines no
blockchain consensus rules and binds to no single wallet, relay vendor, or chain.

---

## 1. Scope & Design Goals

`open-handle/1` defines how any Internet domain (for example, `example.com`) publishes
cryptographically verifiable, human-readable handles of the form `localpart@domain`
(or bare `domain`) that resolve to multi-chain payment instructions and federated
messaging endpoints.

### Core Design Invariants

1. **Brand-neutral, open namespace**: Discovery labels (`_handle`, `/.well-known/handle.json`,
   `/.well-known/handles/<local>.json`) carry no vendor, wallet, or chain branding. Any
   wallet, messaging client, or directory service can implement `open-handle/1` without
   lock-in.
2. **DNS is discovery only, never cryptographic authority**: DNS records locate a
   domain's directory or relay endpoint in $O(1)$ records per domain (zero per-user DNS
   records required). Cryptographic trust is anchored in HTTPS/TLS, end-to-end
   self-custodial signatures on the per-handle document, and client-side Trust-On-First-Use
   (TOFU) identity-key pinning. DNSSEC is **strongly recommended** and verified
   opportunistically when available, but resolvers MUST NOT fail closed solely because a
   domain lacks DNSSEC.
3. **Coexistence with Internet email (`MX`) and browser wallet bridges**: A domain can
   publish `MX` records for standard RFC 5321/5322 email alongside `TXT _handle.<domain>`
   and `SRV _handle._tcp.<domain>` without conflict. `open-handle/1` resolves *who* to pay
   or message; interactive transaction fulfillment and web-app sessions remain the
   responsibility of transport-layer wallet bridges (such as `lotus-connect/1` or deep-link
   protocols).
4. **Zero-server static hosting as a first-class mode**: An individual or small
   organization with only a static web host (GitHub Pages, Cloudflare Pages, S3) can serve
   `/.well-known/handle.json` and signed `/.well-known/handles/<local>.json` files without
   operating a dynamic directory server.
5. **Deterministic ecosystem projection**: A single signed handle record is the canonical
   source of truth from which directories project standard NIP-05 (`/.well-known/nostr.json`),
   LNURL-pay (`/.well-known/lnurlp/<local>`), BIP-353, and OpenAlias views.

---

## 2. Handle Normalization & Grammar

Clients accepting user input MUST normalize handles deterministically before performing any
DNS or HTTPS lookup.

### 2.1 Input Forms

- **Standard handle**: `localpart@domain` (optional leading `@` stripped by UI layers only
  when unambiguous, e.g., `@alice@example.com` → `alice@example.com`).
- **Bare domain handle**: `example.com` (no `@` separator) MUST normalize to the root
  localpart `_`: `example.com` → `_@example.com` (matching NIP-05's `_` convention).

### 2.2 Normalization Rules

1. Trim leading and trailing ASCII whitespace (`0x20`, `0x09`, `0x0A`, `0x0D`).
2. Split on `@`:
   - Zero `@` characters: `local = "_"`, `domain = input`.
   - Exactly one `@` character: `local`, `domain`.
   - More than one `@` character: MUST reject as syntactically invalid.
3. **Domain normalization**:
   - Strip a single trailing `.` if present.
   - Convert internationalized domain names (IDN) to lowercase ASCII via IDNA2008 Punycode
     (`ToASCII` with `UseSTD3ASCIIRules=true`, `VerifyDnsLength=true`).
   - Reject IP address literals (`192.0.2.1`, `[::1]`), single-label hostnames without a
     dot (e.g., `localhost`), and domains exceeding 253 ASCII octets.
4. **Localpart normalization**:
   - Convert ASCII uppercase `A-Z` to lowercase `a-z`.
   - Reject any localpart not matching the normative ABNF grammar below.

### 2.3 Normative Grammar (ABNF, RFC 5234)

```abnf
handle    = localpart "@" domain
localpart = "_" / ( label-char *( label-char / "." / "-" / "_" ) )
          ; Length: 1..64 octets.
          ; Must not start or end with "." and must not contain "..".
label-char = ALPHA / DIGIT ; lowercase ASCII a-z, 0-9 after normalization
domain    = sub-domain 1*( "." sub-domain )
sub-domain = ( ALPHA / DIGIT ) *( ALPHA / DIGIT / "-" ) ( ALPHA / DIGIT )
           / ( ALPHA / DIGIT )
```

Regex equivalent for normalized `localpart` (excluding bare `_`):

```text
^(?:_|[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?)$
```

Localparts containing `..` MUST be rejected to prevent path-traversal attacks against
static `/.well-known/handles/<local>.json` endpoints.

---

## 3. Level 1: Domain Discovery

Level 1 discovery locates the authoritative HTTPS directory and/or messaging relay for
`<domain>` using $O(1)$ domain-scoped records.

### 3.1 Primary DNS TXT Record (`_handle.<domain>`)

Domains delegating handle hosting without operating an apex web server publish a single
DNS `TXT` record at `_handle.<domain>`:

```dns
_handle.example.com. 3600 IN TXT "v=oh1 dir=https://dir.example.com relay=https://relay.example.com"
```

#### TXT Tag Grammar

The record consists of space-separated `key=value` tokens (ASCII, single space `0x20`
delimiter; multi-string TXT RDATA concatenated per RFC 1035 before parsing):

| Tag | Required | Description |
| :--- | :--- | :--- |
| `v` | Yes | Protocol version tag; MUST be the first token and equal `oh1`. |
| `dir` | Conditional | Canonical `https://` origin (no trailing slash, no query/fragment) of the Level 2 handle directory. Required unless `relay` also serves `/api/v1/handles/<local>` or `/.well-known/handle.json` is served. |
| `relay` | No | Canonical `https://` origin of the domain's primary federated messaging relay. |
| `net` | No | Optional default network hint (e.g., `mainnet`). |

Rules:
- Clients MUST ignore `TXT` records at `_handle.<domain>` whose first token is not `v=oh1`.
- If more than one `v=oh1` `TXT` record is present at `_handle.<domain>`, the domain
  configuration is ambiguous and MUST fail closed with a `DISCOVERY_AMBIGUOUS` error.
- Unknown `key=value` tags MUST be ignored for forward compatibility.
- Any URL value (`dir`, `relay`) MUST use `https://`, MUST NOT contain userinfo, query,
  or fragment components, and MUST NOT be an IP literal.

### 3.2 Optional DNS SRV Record (`_handle._tcp.<domain>`)

Domains requiring priority/weight failover across multiple federated relays MAY publish
RFC 2782 `SRV` records at `_handle._tcp.<domain>`:

```dns
_handle._tcp.example.com. 3600 IN SRV 10 50 443 relay1.example.com.
_handle._tcp.example.com. 3600 IN SRV 10 50 443 relay2.example.com.
_handle._tcp.example.com. 3600 IN SRV 20  0 443 backup-relay.example.com.
```

- **Port** MUST be `443` for standard HTTPS deployments (non-443 ports MAY be rejected by
  browser and mobile clients).
- **Target** `.` (RFC 2782 "service decidedly not available") signals explicit opt-out.
- Clients sort targets by ascending `priority` and weighted random selection within equal
  priorities per RFC 2782.
- When both `TXT _handle.<domain>` and `SRV _handle._tcp.<domain>` exist, `TXT` supplies
  `dir` (and default `relay`), while `SRV` supplies the ordered relay failover pool.

### 3.3 HTTPS Well-Known Discovery (`/.well-known/handle.json`)

Domains operating an HTTPS web server at `<domain>` publish a static JSON discovery
document (RFC 8615) at:

```http
GET /.well-known/handle.json HTTP/1.1
Host: example.com
Accept: application/json
```

Required HTTP response headers:
- `Content-Type: application/json` (optional `; charset=utf-8`)
- `Access-Control-Allow-Origin: *` (mandatory for browser/PWA clients)
- `Cache-Control: public, max-age=3600` (recommended)

#### JSON Schema

```json
{
  "version": 1,
  "directory": "https://dir.example.com",
  "relay": "https://relay.example.com",
  "relays": [
    { "endpoint": "https://relay1.example.com", "priority": 10, "weight": 50 },
    { "endpoint": "https://relay2.example.com", "priority": 10, "weight": 50 }
  ],
  "mail_gateway": "mail.example.com",
  "network": "mainnet"
}
```

| Field | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `version` | integer | Yes | MUST be `1`. |
| `directory` | string (`https://` origin) | No | Base origin serving `GET <directory>/api/v1/handles/<local>`. If omitted, clients fall back to static `GET https://<domain>/.well-known/handles/<local>.json`. |
| `relay` | string (`https://` origin) | No | Primary federated messaging relay origin. |
| `relays` | array of objects | No | Optional priority/weight-ordered relay failover list (`endpoint`, `priority`, `weight`). |
| `mail_gateway` | string (FQDN) | No | Optional SMTP ↔ federated messaging gateway domain. |
| `network` | string | No | Optional default network identifier. |

All URLs in `handle.json` MUST be `https://` origins without query strings, fragments,
userinfo, or IP literals.

### 3.4 Legacy Migration & Deprecation

To ensure an orderly transition for existing CashWeb deployments while removing
vendor-specific discovery labels:

1. **Read-only transition fallback (`/.well-known/cashweb.json`)**: When neither
   `_handle` DNS records nor `/.well-known/handle.json` exist for `<domain>`, clients
   supporting legacy CashWeb domains MAY perform a read-only fallback fetch to
   `GET https://<domain>/.well-known/cashweb.json` (and `_cashweb._tcp.<domain>` SRV).
   New domain deployments MUST publish `/.well-known/handle.json` and/or `_handle` DNS
   records.
2. **Formal deprecation and retirement of `_frank._tcp` and `/.well-known/frank-relay`**:
   The legacy vendor-branded DNS SRV label `_frank._tcp.<domain>` and well-known path
   `/.well-known/frank-relay` are **formally deprecated and retired**. Compliant
   `open-handle/1` resolvers MUST NOT query `_frank._tcp.<domain>` or
   `/.well-known/frank-relay`, and domain operators MUST migrate to `_handle` and
   `/.well-known/handle.json`.

---

## 4. Level 2: Signed Per-Handle Document

Level 2 resolves the normalized `localpart` to a self-custodial, cryptographically signed
JSON document.

### 4.1 Endpoints

1. **Directory API endpoint** (when Level 1 advertised `directory`):
   ```http
   GET <directory>/api/v1/handles/<local> HTTP/1.1
   Accept: application/json
   ```
   Where `<local>` is URL-encoded normalized `localpart` (for bare domains, `_`).
2. **Zero-server static fallback** (when Level 1 omitted `directory`, or when a domain
   hosts static files directly without a dynamic directory):
   ```http
   GET https://<domain>/.well-known/handles/<local>.json HTTP/1.1
   Accept: application/json
   ```

Both endpoints MUST return `Content-Type: application/json` and
`Access-Control-Allow-Origin: *`. Unlisted or deleted handles MUST return HTTP `404` with
a uniform body (see Section 7.3).

### 4.2 JSON Schema

```json
{
  "version": 1,
  "handle": "alice@example.com",
  "seq": 1,
  "updated_at": "2026-12-06T00:00:00Z",
  "identity": {
    "alg": "secp256k1-schnorr-bip340",
    "pubkey": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
  },
  "payments": {
    "bip122:000000000019d6689c085ae165831e93": {
      "silent_payment": "sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv",
      "bolt12": "lno1...",
      "lnurlp": "https://dir.example.com/.well-known/lnurlp/alice"
    },
    "eip155:1": {
      "address": "0x000000000000000000000000000000000000dEaD"
    },
    "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": {
      "address": "11111111111111111111111111111111"
    }
  },
  "messaging": {
    "cashweb": {
      "relay": "https://relay.example.com",
      "encryption_pubkey": "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
      "dksap_stamp_pubkey": "02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
    },
    "nostr": {
      "pubkey": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
      "relays": ["wss://relay.example.com"]
    },
    "email": {
      "address": "alice@example.com",
      "gateway": true
    }
  },
  "attestations": [
    {
      "type": "ens",
      "name": "alice.eth",
      "chain": "eip155:1",
      "proof": "<hex-or-base64-signature>"
    }
  ],
  "signature": "<lowercase-hex-signature>"
}
```

#### Top-Level Fields

| Field | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `version` | integer | Yes | MUST be `1`. |
| `handle` | string | Yes | Normalized handle (`localpart@domain`, or `_@domain` for bare domain). Clients MUST verify exact equality with the queried normalized handle. |
| `seq` | integer (`>= 1`) | Yes | Strictly monotonically increasing unsigned 64-bit revision number (JSON safe integer `1..2^53-1`). Used for anti-rollback protection. |
| `updated_at` | string (RFC 3339 UTC) | Yes | UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) when this revision was signed. |
| `identity` | object | Yes | Self-custodial signing key object (`alg`, `pubkey`). |
| `payments` | object | No | Map keyed by [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) chain identifier to a typed payment-method object. |
| `messaging` | object | No | Map of messaging protocol profiles (`cashweb`, `nostr`, `email`, or future extensions). |
| `attestations` | array | No | Optional external identity claims (e.g., ENS `.eth`, SNS `.sol`, DNS, Keybase) verified bi-directionally. |
| `status` | string | No | Optional lifecycle status. Omit or `"active"` for normal records; `"revoked"` for signed tombstones (Section 7.4). |
| `signature` | string (lowercase hex) | Yes | Cryptographic signature over the canonical JCS payload (excluding `signature`). |

#### `payments` Typed Polymorphic Fields

Each entry under `payments["<caip2>"]` is a JSON object containing one or more typed
payment fields. Clients select the highest-privacy method they support for the target
chain (preferring reusable stealth / silent-payment / BOLT 12 methods over static
addresses):

| Field | Format | Description |
| :--- | :--- | :--- |
| `address` | string | Native chain address (e.g., Bech32m, CashAddr, EIP-55 `0x...`, Base58). |
| `stealth_pubkey` | string | Reusable stealth-address scan/spend public key encoding for the target chain. |
| `silent_payment` | string | BIP-352 Silent Payment reusable address (`sp1...` / `tsp1...`). |
| `bolt12` | string | Lightning BOLT 12 reusable offer (`lno1...`). |
| `lnurlp` | string (`https://` URL) | LNURL-pay endpoint URL. |
| `dksap_stamp_pubkey` | string (compressed hex pubkey) | Dual-Key Stealth Address Protocol stamp/payment public key. |

#### `messaging` Profiles

- **`cashweb`**:
  - `relay`: `https://` origin of the user's federated CashWeb relay.
  - `encryption_pubkey`: 33-byte compressed secp256k1 (or X25519) public key for E2EE
    direct messages.
  - `dksap_stamp_pubkey`: 33-byte compressed secp256k1 public key for DKSAP postage
    stamps.
- **`nostr`**:
  - `pubkey`: 32-byte lowercase hex x-only secp256k1 public key (64 hex chars, NIP-01).
  - `relays`: Optional array of `wss://` relay URLs (max 16).
- **`email`**:
  - `address`: RFC 5322 email address (typically identical to `handle`).
  - `gateway`: Optional boolean indicating whether inbound SMTP is bridged to encrypted
    messaging.

### 4.3 Canonicalization, Tagged Hashing & Signature Verification

To eliminate JSON serialization ambiguity across languages and runtimes, `open-handle/1`
signs the **RFC 8785 JSON Canonicalization Scheme (JCS)** representation of the handle
document with the top-level `"signature"` member removed.

1. Remove the top-level `"signature"` property from the parsed JSON object.
2. Serialize the remaining object to UTF-8 bytes `jcs_bytes` using **RFC 8785 (JCS)**
   (lexicographically sorted object keys by UTF-16 code units, no insignificant whitespace,
   IEEE 754 shortest decimal numbers).
3. Compute the 32-byte domain-separated tagged hash (BIP-340 tagged hash construction):
   ```text
   tag_hash = SHA256(UTF8("open-handle/record/v1"))
   digest   = SHA256(tag_hash || tag_hash || jcs_bytes)
   ```
   Where `tag_hash = b270dbae8fbf33ce767aab0086a042c0e1e6868822a09db97ca8e2109ea8b7ba`.
4. Verify `signature` against `identity.pubkey` using `identity.alg`:

| `identity.alg` | `identity.pubkey` encoding | `signature` encoding | Verification rule |
| :--- | :--- | :--- | :--- |
| `secp256k1-schnorr-bip340` | 32-byte x-only pubkey (64 lowercase hex) | 64-byte BIP-340 Schnorr signature (128 lowercase hex) | BIP-340 verify over 32-byte `digest`. |
| `secp256k1-ecdsa-low-s` | 33-byte compressed SEC pubkey (66 lowercase hex) | 64-byte compact `r \|\| s` (128 lowercase hex) | secp256k1 ECDSA verify over 32-byte `digest`; MUST enforce `0 < r < n` and `0 < s <= n/2` (low-S). |
| `ed25519` | 32-byte Ed25519 pubkey (64 lowercase hex) | 64-byte Ed25519 signature (128 lowercase hex) | RFC 8032 Ed25519 verify over 32-byte `digest` (strict canonical `S < L` and non-small-order `A`). |

Clients MUST reject records with unknown `identity.alg`, malformed hex lengths, non-low-S
ECDSA signatures, or invalid signatures.

### 4.4 Strict Role-Key Separation

`identity.pubkey` is a **dedicated handle-signing authority key**. Implementations MUST
enforce role-key separation:

- `identity.pubkey` SHOULD NOT be reused as a messaging E2EE key
  (`messaging.cashweb.encryption_pubkey`), a DKSAP stamp key, or a hot payment spend key.
- Compromising a messaging session key or rotating a payment address MUST NOT require
  rotating `identity.pubkey` (which preserves client TOFU pins).
- Wallets deriving keys from a BIP-32/SLIP-10 seed SHOULD derive `identity.pubkey` on a
  dedicated purpose path independent of payment and messaging encryption keys.

---

## 5. Client Resolution Algorithm & Operational Bounds

### 5.1 Deterministic Resolution Flow

```mermaid
flowchart TD
    Start["Input handle"] --> Norm["1. Normalize local@domain<br/>(bare domain -> _@domain)"]
    Norm -->|Invalid| ErrSyntax["Error: INVALID_HANDLE"]
    Norm -->|Valid| L1DNS["2. Level 1 DNS:<br/>TXT _handle.&lt;domain&gt;<br/>(+ optional SRV _handle._tcp.&lt;domain&gt;)"]
    L1DNS -->|Positive v=oh1 TXT| L2Dir["3. Fetch Level 2:<br/>GET &lt;dir&gt;/api/v1/handles/&lt;local&gt;"]
    L1DNS -->|No _handle DNS / Browser-only| L1WK["2b. Level 1 HTTPS:<br/>GET https://&lt;domain&gt;/.well-known/handle.json"]
    L1WK -->|200 Valid JSON| L2Check{"directory field<br/>present?"}
    L2Check -->|Yes| L2Dir
    L2Check -->|No| L2Static["3b. Fetch static Level 2:<br/>GET https://&lt;domain&gt;/.well-known/handles/&lt;local&gt;.json"]
    L1WK -->|404 Not Found| Legacy["4. Optional Legacy Fallback:<br/>cashweb.json / NIP-05 / BIP-353 / LNURL-pay / MX"]
    L1WK -->|Malformed / Network Error| FailClosed["Error: DISCOVERY_FAILED<br/>(Fail Closed — NEVER downgrade)"]
    L2Dir -->|200 JSON| Verify["5. Verify JCS + Tagged Hash + Sig<br/>+ handle match + TOFU pin + seq"]
    L2Static -->|200 JSON| Verify
    L2Dir -->|404 / Error| FailClosed
    L2Static -->|404 / Error| FailClosed
    Verify -->|Valid| Done["Return verified handle record"]
    Verify -->|Invalid / Key Change / Rollback| ErrTrust["Halt with security error"]
```

### 5.2 Browser & DNS-over-HTTPS (DoH) Constraints

Browser and PWA clients lack raw UDP/TCP DNS sockets. They have two compliant paths:

1. **HTTPS-first (`/.well-known/handle.json`)**: Query `GET https://<domain>/.well-known/handle.json`
   directly over `fetch()`. Because `handle.json` requires `Access-Control-Allow-Origin: *`,
   this works in every browser without external DNS dependencies.
2. **RFC 8484 DoH (`application/dns-message`)**: When `/.well-known/handle.json` returns
   `404` or is unreachable (e.g., apex domain has no web server and relies solely on
   `TXT _handle.<domain>`), browsers MAY query a configured RFC 8484 DoH resolver for
   `TXT _handle.<domain>` and `SRV _handle._tcp.<domain>`.

Native desktop, mobile, and server clients SHOULD query `TXT _handle.<domain>` (and
optional `SRV _handle._tcp.<domain>`) first, falling back to `/.well-known/handle.json`
only on `NXDOMAIN` or `NODATA`.

### 5.3 Fail-Closed Positive Advertisement Invariant

Once a domain publishes **any positive `open-handle/1` advertisement** (`TXT _handle.<domain>`
with `v=oh1`, `SRV _handle._tcp.<domain>` with non-`.` target, or HTTP `200` on
`/.well-known/handle.json`):

- If the advertised `directory` or `relay` is malformed, unreachable, times out, returns a
  non-200 error, or returns a document with an invalid signature, the resolver **MUST fail
  closed** and surface an explicit error to the user.
- The resolver **MUST NOT** silently fall back to unencrypted SMTP/email, unauthenticated
  LNURL-pay, or legacy `cashweb.json` endpoints. This prevents active network attackers
  from stripping end-to-end encryption or redirecting payments via downgrade attacks.

### 5.4 Transport, Size, Timeout & Redirect Bounds

Every HTTP request performed during `open-handle/1` resolution MUST enforce:

| Constraint | Normative Requirement |
| :--- | :--- |
| **Scheme** | `https://` only (TLS 1.2+, standard certificate validation). Plain `http://` MUST be rejected. |
| **Redirects** | `redirect: 'error'` (zero HTTP 3xx redirects permitted on discovery or handle fetches to prevent open-redirect hijacking and SSRF). |
| **Timeout** | `<= 5,000 ms` per HTTP request. |
| **Response Size Cap** | `<= 4,096 bytes` (4 KiB) for `/.well-known/handle.json`; `<= 16,384 bytes` (16 KiB) for Level 2 handle documents. Streams exceeding the cap MUST be aborted immediately. |
| **CORS** | Servers MUST emit `Access-Control-Allow-Origin: *` on `handle.json`, `/api/v1/handles/<local>`, and `/.well-known/handles/<local>.json`. |
| **Private Network Blocking** | Native clients MUST reject resolved targets in loopback, RFC 1918, link-local (`169.254.0.0/16`, `fe80::/10`), and ULA (`fc00::/7`) ranges unless explicitly running in a local development/regtest mode. |

### 5.5 TOFU Identity-Key Pinning & Monotonic `seq` Anti-Rollback

DNS and HTTPS CAs can be compromised. Clients MUST maintain a local trust store mapping
normalized `handle` → `{ identity.alg, identity.pubkey, max_seq, last_verified_at }`:

1. **First observation (TOFU)**: Verify the Level 2 signature, confirm `doc.handle == queried_handle`,
   and persist `(identity.alg, identity.pubkey, seq)`.
2. **Subsequent resolutions**:
   - If `doc.identity.pubkey != pinned.pubkey` (or `alg` differs): **HALT** all automated
     payments and encrypted messaging. Present an unmistakable, blocking key-change warning
     requiring explicit user re-verification out-of-band before updating the pin.
   - If `doc.identity.pubkey == pinned.pubkey` and `doc.seq < pinned.max_seq`: **REJECT**
     as a rollback/replay attack (`ERR_SEQ_ROLLBACK`).
   - If `doc.identity.pubkey == pinned.pubkey` and `doc.seq >= pinned.max_seq`: accept and
     update `max_seq = doc.seq`.

---

## 6. Deterministic Ecosystem Projections & Legacy Interop

A compliant `open-handle/1` directory server SHOULD project third-party discovery formats
deterministically from the same signed Level 2 handle record, eliminating dual-maintenance
drift.

### 6.1 NIP-05 Projection (`/.well-known/nostr.json`)

When a handle record contains `messaging.nostr.pubkey`, the directory serves
`GET https://<domain>/.well-known/nostr.json?name=<local>` (with
`Access-Control-Allow-Origin: *`):

```json
{
  "names": {
    "alice": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
  },
  "relays": {
    "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5": [
      "wss://relay.example.com"
    ]
  }
}
```

Unmatched `name` queries MUST return `{"names":{}}` (or HTTP `404`) without enumerating
other users on the domain.

### 6.2 LNURL-pay Projection (`/.well-known/lnurlp/<local>`)

When a handle record advertises a Lightning endpoint (`payments["bip122:..."].lnurlp` or
directory-managed Lightning node), the directory MAY serve LUD-16 `GET /.well-known/lnurlp/<local>`
pointing to the same verified user record.

### 6.3 BIP-353 & OpenAlias DNS Export

Directory operators with DNS write access MAY optionally mirror `payments` entries into:
- **BIP-353**: `TXT <local>.user._bitcoin-payment.<domain>` (`bitcoin:?sp=...&lno=...`)
- **OpenAlias**: `TXT <domain>` (`oa1:btc recipient_address=...;`)

These exports are read-only projections for legacy wallets; the signed `open-handle/1`
record remains the canonical source of truth.

### 6.4 Explicit SMTP / MX Fallback

When a user enters `alice@example.com` in a hybrid messaging client and **no positive
`open-handle/1` or `cashweb.json` advertisement exists** for `example.com`, the client MAY
check `MX` records (or route via its configured outbound email gateway) and clearly
indicate to the user that delivery will occur over **unencrypted legacy SMTP** rather than
end-to-end encrypted messaging.

---

## 7. Security & Privacy Considerations

### 7.1 DNS Spoofing & BGP Hijacking

Because DNS without DNSSEC is trivially spoofable on hostile Wi-Fi networks, `open-handle/1`
never trusts DNS alone:
- Every Level 1 redirect target requires valid HTTPS/TLS for the advertised host.
- Every Level 2 record requires a valid self-custodial signature matching the TOFU-pinned
  `identity.pubkey`.
- An attacker who spoofs `TXT _handle.example.com` to point to `https://evil.example`
  cannot forge a signature from Alice's `identity.pubkey`, triggering an immediate client
  key-change halt for existing contacts.

### 7.2 CDN, Hosting & Directory Compromise

A compromised directory server or static CDN cannot silently swap a user's payment address
or messaging encryption key without holding the user's private `identity` key:
- Swapping payment addresses invalidates `signature`.
- Serving an older valid record with a lower `seq` is blocked by monotonic `seq` checking.
- Substituting a new `identity.pubkey` is blocked by TOFU key pinning.

### 7.3 Uniform `404` Anti-Enumeration

Directory servers MUST NOT expose a public `GET /api/v1/handles` listing endpoint. Requests
for unknown, suspended, or tombstoned handles MUST return uniform HTTP `404 Not Found`
responses with identical body structure and comparable response timing, preventing bulk
user enumeration.

### 7.4 Key Rotation & Signed Tombstones

- **Planned key rotation**: To rotate `identity.pubkey` without triggering an unexplained
  TOFU break, the user signs a final record at `seq = N + 1` with the **old** key
  containing `"next_identity": { "alg": "...", "pubkey": "..." }` alongside a counter-signature
  or dual-signed transition record; clients that verify the chain from pinned old key to
  `next_identity` MAY seamlessly advance the pin.
- **Revocation / Tombstoning**: A user retiring a handle signs a record at `seq = N + 1`
  with `"status": "revoked"`, empty `payments: {}`, and empty `messaging: {}`. Clients
  observing a valid signed tombstone MUST immediately cease sending funds or messages to
  the handle and retain the tombstone's `seq` to block replay of older active records.

---

## 8. Normative Test Vectors

Implementations MUST reproduce the following vectors byte-for-byte.

### 8.1 Vector 1 — Level 1 DNS TXT & SRV Records

```dns
_handle.example.com.      3600 IN TXT "v=oh1 dir=https://dir.example.com relay=https://relay.example.com"
_handle._tcp.example.com. 3600 IN SRV 10 50 443 relay1.example.com.
_handle._tcp.example.com. 3600 IN SRV 10 50 443 relay2.example.com.
_handle._tcp.example.com. 3600 IN SRV 20  0 443 backup-relay.example.com.
```

Expected Level 1 resolution result:
- `directory`: `https://dir.example.com`
- `relay`: `https://relay.example.com`
- `relays`: `[relay1.example.com:443 (p=10, w=50), relay2.example.com:443 (p=10, w=50), backup-relay.example.com:443 (p=20, w=0)]`

### 8.2 Vector 2 — Level 1 `/.well-known/handle.json`

```json
{
  "version": 1,
  "directory": "https://dir.example.com",
  "relay": "https://relay.example.com",
  "mail_gateway": "mail.example.com",
  "network": "mainnet"
}
```

### 8.3 Vector 3 — Level 2 Canonical JCS, Tagged Hash & BIP-340 Signature

Public test vector signing key (DO NOT use in production):
- Secret scalar: `d = 0x0000000000000000000000000000000000000000000000000000000000000001`
- `identity.alg`: `secp256k1-schnorr-bip340`
- `identity.pubkey` (`x(1*G)`): `79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798`
- BIP-340 auxiliary randomness `aux_rand`: 32 zero bytes (`00` × 32)

Exact RFC 8785 (JCS) canonical UTF-8 byte string (977 bytes, excluding `"signature"`):

```json
{"handle":"alice@example.com","identity":{"alg":"secp256k1-schnorr-bip340","pubkey":"79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"},"messaging":{"cashweb":{"dksap_stamp_pubkey":"02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9","encryption_pubkey":"02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relay":"https://relay.example.com"},"email":{"address":"alice@example.com","gateway":true},"nostr":{"pubkey":"c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relays":["wss://relay.example.com"]}},"payments":{"bip122:000000000019d6689c085ae165831e93":{"silent_payment":"sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv"},"eip155:1":{"address":"0x000000000000000000000000000000000000dEaD"},"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp":{"address":"11111111111111111111111111111111"}},"seq":1,"updated_at":"2026-12-06T00:00:00Z","version":1}
```

Exact cryptographic outputs:

```text
tag_hash  = b270dbae8fbf33ce767aab0086a042c0e1e6868822a09db97ca8e2109ea8b7ba
digest    = 5f636365c2aa8021f6284896d89c210d4c983116a21fe0aaf125c6e56ca38287
signature = 79d1ba3183a7d726aebdb1e99262efcae855b73382df36c11a5f361236fd711b084e9209627d6ee2c6a91cb5610c959254514d1d37be088c9febe9a2a4a1020e
```

### 8.4 Vector 4 — Deterministic NIP-05 Projection

From Vector 3, `GET https://example.com/.well-known/nostr.json?name=alice` MUST return:

```json
{
  "names": {
    "alice": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
  },
  "relays": {
    "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5": [
      "wss://relay.example.com"
    ]
  }
}
```

---

## References

1. **RFC 2782** — A. Gulbrandsen, P. Vixie, L. Esibov, *"A DNS RR for specifying the location of services (DNS SRV)"*, February 2000.
2. **RFC 8484** — P. Hoffman, P. McManus, *"DNS Queries over HTTPS (DoH)"*, October 2018.
3. **RFC 8615** — M. Nottingham, *"Well-Known Uniform Resource Identifiers (URIs)"*, May 2019.
4. **RFC 8785** — A. Rundgren, B. Jordan, S. Erdtman, *"JSON Canonicalization Scheme (JCS)"*, June 2020.
5. **CAIP-2** — Chain Agnostic Improvement Proposals, *"Blockchain ID Specification"*, `https://chainagnostic.org/CAIPs/caip-2`.
6. **BIP 340** — P. Wuille, J. Nick, T. Ruffing, *"Schnorr Signatures for secp256k1"*, January 2020.
7. **BIP 352 / BIP 353** — Silent Payments & DNS Payment Instructions.
8. **NIP-05** — Nostr Implementation Possibilities, *"Mapping Nostr keys to DNS-based internet identifiers"*.
