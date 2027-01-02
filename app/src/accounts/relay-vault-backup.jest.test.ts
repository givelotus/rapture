import { webcrypto } from 'node:crypto'
import { secp256k1 } from '@noble/curves/secp256k1'
import {
  createWalletEnvelope,
  type WalletEnvelope,
} from '@givelotus/passkey-envelope'
import {
  addOpaquePasswordToPasskeyRelayBackup,
  addPasskeyToOpaqueRelayBackup,
  addPasskeyToPasskeyRelayBackup,
  buildVaultBackupAuthHeaders,
  changeOpaqueRelayBackupPassword,
  deleteRelayVaultBackup,
  fetchRelayVaultBackupByPasskey,
  getRelayVaultBackupStatus,
  registerOrChangeOpaqueRelayBackup,
  RELAY_VAULT_ENVELOPE_AAD,
  RELAY_VAULT_ENVELOPE_POLICY,
  RelayVaultBackupError,
  restoreRelayVaultBackupWithOpaquePassword,
  syncPasskeyRelayVaultBackup,
  uploadRelayVaultBackup,
  VAULT_BACKUP_AUTH_DOMAIN,
  vaultBackupAuthPreimage,
  type OpaqueClientModule,
  type VaultBackupAuthSigner,
} from './relay-vault-backup'
import {
  bytesToBase64Url,
  derivePasskeyBackupId,
  getPasskeyAccountRoot,
  PASSKEY_PRF_SALT_DOMAIN,
  PASSKEY_WRAPPED_VAULT_STORAGE_KEY,
  type PasskeyVaultStore,
  type PasskeyWrappedSeedVault,
} from './passkey-prf'

if (
  typeof globalThis.crypto === 'undefined' ||
  !globalThis.crypto.subtle ||
  !globalThis.crypto.randomUUID
) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  })
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function makeTestSigner(privKeyFill = 0x2a): {
  privKey: Uint8Array
  pubKey: Uint8Array
  signer: VaultBackupAuthSigner
} {
  const privKey = new Uint8Array(32).fill(privKeyFill)
  const pubKey = secp256k1.getPublicKey(privKey, true)
  const signer: VaultBackupAuthSigner = {
    compressedPubKey: pubKey,
    signDigest(digest: Uint8Array) {
      return secp256k1
        .sign(digest, privKey, { prehash: false })
        .toCompactRawBytes()
    },
  }
  return { privKey, pubKey, signer }
}

function makeDeterministicExportKey(password: string, saltTag: string): string {
  const raw = new Uint8Array(64)
  const enc = new TextEncoder().encode(`${password}|${saltTag}`)
  for (let i = 0; i < 64; i++) {
    raw[i] = (enc[i % enc.length]! ^ ((i * 31 + 17) & 0xff)) & 0xff
  }
  return bytesToBase64Url(raw)
}

function createMockOpaqueAndRelay(options?: {
  serverPubKey?: string
  mismatchedStartKey?: string
  mismatchedFinishKey?: string
  ownedHandle?: string
}) {
  const serverPubKey = options?.serverPubKey ?? 'server-pub-key-b64url-pinned'
  const ownedHandle = (options?.ownedHandle ?? 'alice').toLowerCase()

  // Simulated server storage
  let storedEnvelope: string | null = null
  let storedUpdatedAtMs: number | null = null
  let storedOpaqueHandle: string | null = null
  let storedOpaquePassword: string | null = null
  let storedOpaqueSaltTag = 'salt-0'
  let storedPrfBackupIds: string[] = []
  let flowSeq = 0
  const activeFlows = new Map<
    string,
    { kind: 'register' | 'login'; handle: string; password?: string }
  >()
  const observedKeyStretching: string[] = []
  const observedAuthHeaders: Array<Record<string, string>> = []

  const opaqueClient: OpaqueClientModule = {
    ready: Promise.resolve(),
    client: {
      startRegistration({ password }) {
        return {
          clientRegistrationState: `reg-state:${password}`,
          registrationRequest: `reg-req:${password}`,
        }
      },
      finishRegistration({
        clientRegistrationState,
        registrationResponse,
        password,
        keyStretching,
      }) {
        if (keyStretching) observedKeyStretching.push(keyStretching)
        expect(clientRegistrationState).toBe(`reg-state:${password}`)
        const saltTag = registrationResponse.replace('reg-resp:', '')
        return {
          registrationRecord: `reg-rec:${password}:${saltTag}`,
          exportKey: makeDeterministicExportKey(password, saltTag),
          serverStaticPublicKey: options?.mismatchedFinishKey ?? serverPubKey,
        }
      },
      startLogin({ password }) {
        return {
          clientLoginState: `login-state:${password}`,
          startLoginRequest: `login-req:${password}`,
        }
      },
      finishLogin({
        clientLoginState,
        loginResponse,
        password,
        keyStretching,
      }) {
        if (keyStretching) observedKeyStretching.push(keyStretching)
        expect(clientLoginState).toBe(`login-state:${password}`)
        if (loginResponse === 'login-resp:fake') {
          return null
        }
        const [expectedPw, saltTag] = loginResponse
          .replace('login-resp:', '')
          .split(':')
        if (password !== expectedPw) {
          return null
        }
        return {
          finishLoginRequest: `login-fin:${password}:${saltTag}`,
          exportKey: makeDeterministicExportKey(password, saltTag!),
          serverStaticPublicKey: options?.mismatchedFinishKey ?? serverPubKey,
        }
      },
    },
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () =>
        typeof body === 'string' ? body : JSON.stringify(body),
    } as Response
  }

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = url.pathname
    const headers = (init?.headers ?? {}) as Record<string, string>
    if (headers['x-cashweb-auth-pubkey']) {
      observedAuthHeaders.push({ ...headers })
    }

    if (method === 'GET' && path === '/api/v1/vault/backup/config') {
      return jsonResponse({
        opaqueServerPublicKey: serverPubKey,
        maxEnvelopeBytes: 300 * 1024,
      })
    }

    if (method === 'GET' && path === '/api/v1/vault/backup/status') {
      return jsonResponse({
        exists: storedEnvelope !== null,
        updatedAtMs: storedUpdatedAtMs,
        hasOpaque: storedOpaquePassword !== null,
        opaqueHandle: storedOpaqueHandle,
        prfBackupIdCount: storedPrfBackupIds.length,
      })
    }

    if (method === 'PUT' && path === '/api/v1/vault/backup') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        envelope: string
        prfBackupIds: string[]
      }
      storedEnvelope = body.envelope
      storedPrfBackupIds = [...body.prfBackupIds]
      storedUpdatedAtMs = 1_700_000_000_000 + ++flowSeq
      return jsonResponse({
        updatedAtMs: storedUpdatedAtMs,
        hasOpaque: storedOpaquePassword !== null,
        opaqueHandle: storedOpaqueHandle,
        prfBackupIdCount: storedPrfBackupIds.length,
      })
    }

    if (method === 'DELETE' && path === '/api/v1/vault/backup') {
      storedEnvelope = null
      storedUpdatedAtMs = null
      storedOpaqueHandle = null
      storedOpaquePassword = null
      storedPrfBackupIds = []
      return {
        ok: true,
        status: 204,
        json: async () => undefined,
        text: async () => '',
      } as Response
    }

    if (method === 'GET' && path.startsWith('/api/v1/vault/backup/by-key/')) {
      const backupId = decodeURIComponent(
        path.slice('/api/v1/vault/backup/by-key/'.length),
      )
      if (!storedEnvelope || !storedPrfBackupIds.includes(backupId)) {
        return jsonResponse({ error: 'not_found' }, 404)
      }
      return {
        ok: true,
        status: 200,
        text: async () => storedEnvelope!,
        json: async () => JSON.parse(storedEnvelope!),
      } as Response
    }

    if (
      method === 'POST' &&
      path === '/api/v1/vault/backup/opaque/register/start'
    ) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        handle: string
        registrationRequest: string
      }
      if (body.handle.toLowerCase() !== ownedHandle) {
        return jsonResponse({ error: 'handle_not_owned' }, 403)
      }
      const flowId = `${++flowSeq}`.padStart(64, '0')
      const nextSalt = `salt-${flowSeq}`
      activeFlows.set(flowId, { kind: 'register', handle: body.handle })
      return jsonResponse({
        flowId,
        registrationResponse: `reg-resp:${nextSalt}`,
        serverPublicKey: options?.mismatchedStartKey ?? serverPubKey,
      })
    }

    if (
      method === 'POST' &&
      path === '/api/v1/vault/backup/opaque/register/finish'
    ) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        flowId: string
        registrationRecord: string
        envelope: string
        prfBackupIds?: string[]
      }
      const flow = activeFlows.get(body.flowId)
      if (!flow || flow.kind !== 'register') {
        return jsonResponse({ error: 'invalid_flow' }, 401)
      }
      activeFlows.delete(body.flowId)
      const [, pw, saltTag] = body.registrationRecord.split(':')
      storedOpaquePassword = pw!
      storedOpaqueSaltTag = saltTag!
      storedOpaqueHandle = flow.handle
      storedEnvelope = body.envelope
      if (body.prfBackupIds !== undefined) {
        storedPrfBackupIds = [...body.prfBackupIds]
      }
      storedUpdatedAtMs = 1_700_000_000_000 + ++flowSeq
      return jsonResponse({
        updatedAtMs: storedUpdatedAtMs,
        opaqueHandle: storedOpaqueHandle,
      })
    }

    if (
      method === 'POST' &&
      path === '/api/v1/vault/backup/opaque/login/start'
    ) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        handle: string
        startLoginRequest: string
      }
      const flowId = `${++flowSeq}`.padStart(64, '0')
      const matches =
        storedOpaqueHandle !== null &&
        storedOpaqueHandle.toLowerCase() === body.handle.toLowerCase() &&
        storedOpaquePassword !== null
      activeFlows.set(flowId, {
        kind: 'login',
        handle: body.handle,
        password: matches ? storedOpaquePassword! : undefined,
      })
      return jsonResponse({
        flowId,
        loginResponse: matches
          ? `login-resp:${storedOpaquePassword}:${storedOpaqueSaltTag}`
          : 'login-resp:fake',
        serverPublicKey: options?.mismatchedStartKey ?? serverPubKey,
      })
    }

    if (
      method === 'POST' &&
      path === '/api/v1/vault/backup/opaque/login/finish'
    ) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        flowId: string
        finishLoginRequest: string
      }
      const flow = activeFlows.get(body.flowId)
      if (!flow || flow.kind !== 'login' || !flow.password || !storedEnvelope) {
        return jsonResponse({ error: 'invalid_credentials' }, 401)
      }
      activeFlows.delete(body.flowId)
      if (
        body.finishLoginRequest !==
        `login-fin:${flow.password}:${storedOpaqueSaltTag}`
      ) {
        return jsonResponse({ error: 'invalid_credentials' }, 401)
      }
      return jsonResponse({
        envelope: storedEnvelope,
        updatedAtMs: storedUpdatedAtMs ?? 0,
        opaqueHandle: storedOpaqueHandle ?? flow.handle,
      })
    }

    return jsonResponse({ error: 'not_found' }, 404)
  }) as typeof fetch

  return {
    fetchImpl,
    opaqueClient,
    observedKeyStretching,
    observedAuthHeaders,
    getStoredEnvelope: () =>
      storedEnvelope ? (JSON.parse(storedEnvelope) as WalletEnvelope) : null,
  }
}

describe('relay-vault-backup', () => {
  test('buildVaultBackupAuthHeaders signs exact Rust vault_backup.rs preimage with secp256k1', async () => {
    const { pubKey, signer } = makeTestSigner(0x33)
    const bodyText = JSON.stringify({ envelope: '{}', prfBackupIds: [] })
    const ts = 1_735_000_000_123
    const headers = await buildVaultBackupAuthHeaders({
      method: 'PUT',
      path: '/api/v1/vault/backup',
      body: bodyText,
      signer,
      timestampMs: ts,
    })

    expect(headers['x-cashweb-auth-pubkey']).toHaveLength(66)
    expect(headers['x-cashweb-auth-timestamp']).toBe(String(ts))
    expect(headers['x-cashweb-auth-signature']).toMatch(/^[0-9a-f]{128}$/)

    // Independently reconstruct Rust preimage and verify signature
    const preimage = await vaultBackupAuthPreimage(
      'PUT',
      '/api/v1/vault/backup',
      ts,
      new TextEncoder().encode(bodyText),
    )
    const prefix = new TextDecoder().decode(
      preimage.slice(0, VAULT_BACKUP_AUTH_DOMAIN.length),
    )
    expect(prefix).toBe('frank:vault-backup-auth:v1')

    const digest = new Uint8Array(
      await globalThis.crypto.subtle.digest(
        'SHA-256',
        new Uint8Array(preimage),
      ),
    )
    const sigBytes = hexToBytes(headers['x-cashweb-auth-signature']!)
    expect(secp256k1.verify(sigBytes, digest, pubKey, { prehash: false })).toBe(
      true,
    )
  })

  test('Passkey by-key upload, status, fetch, decrypt, and delete round-trip', async () => {
    const { signer } = makeTestSigner(0x11)
    const mock = createMockOpaqueAndRelay()
    const seed = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff)
    const prfOutput = new Uint8Array(32).fill(0x5a)
    const relayUrl = 'https://relay.example.test'

    const syncRes = await syncPasskeyRelayVaultBackup({
      relayBaseUrl: relayUrl,
      signer,
      seed,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })

    const expectedBackupId = await derivePasskeyBackupId(prfOutput)
    expect(syncRes.backupId).toBe(expectedBackupId)
    expect(syncRes.prfBackupIdCount).toBe(1)

    const status = await getRelayVaultBackupStatus(relayUrl, signer, {
      fetchImpl: mock.fetchImpl,
    })
    expect(status.exists).toBe(true)
    expect(status.prfBackupIdCount).toBe(1)
    expect(status.hasOpaque).toBe(false)

    const restored = await fetchRelayVaultBackupByPasskey(relayUrl, prfOutput, {
      fetchImpl: mock.fetchImpl,
    })
    expect(restored.seed).toEqual(seed)
    expect(restored.backupId).toBe(expectedBackupId)
    restored.seed.fill(0)

    await deleteRelayVaultBackup(relayUrl, signer, {
      fetchImpl: mock.fetchImpl,
    })
    await expect(
      fetchRelayVaultBackupByPasskey(relayUrl, prfOutput, {
        fetchImpl: mock.fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  test('OPAQUE register, login, and password change preserves existing passkey wraps at keyEpoch + 1', async () => {
    const { signer } = makeTestSigner(0x22)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 13 + 5) & 0xff)
    const prfOutput = new Uint8Array(32).fill(0x7c)
    const relayUrl = 'https://relay.example.test'
    const pw1 = 'correct-horse-battery-staple-1'
    const pw2 = 'amber-falcon-velvet-horizon-99'

    // 1. Create a Passkey-wrapped unified envelope & upload it
    const initialEnvelope = await createWalletEnvelope(
      null,
      seed,
      {
        kind: 'webauthn-prf',
        credentialId: globalThis.crypto.randomUUID(),
        keyEpoch: 1,
        secret: prfOutput,
      },
      RELAY_VAULT_ENVELOPE_POLICY,
    )
    const prfBackupId = await derivePasskeyBackupId(prfOutput)
    await uploadRelayVaultBackup(
      relayUrl,
      signer,
      { envelope: initialEnvelope, prfBackupIds: [prfBackupId] },
      { fetchImpl: mock.fetchImpl },
    )

    // 2. Unlock the Passkey envelope and add OPAQUE password wrap (keyEpoch = 1)
    const { unlockWalletEnvelope } = await import('@givelotus/passkey-envelope')
    const prfWrap = initialEnvelope.Wraps[0]!
    const unlockedForEnroll = await unlockWalletEnvelope(
      null,
      initialEnvelope,
      {
        kind: 'webauthn-prf',
        credentialId: prfWrap.CredentialID,
        keyEpoch: prfWrap.KeyEpoch,
        secret: prfOutput,
      },
      RELAY_VAULT_ENVELOPE_POLICY,
    )

    const reg1 = await registerOrChangeOpaqueRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      handle: '@Alice',
      password: pw1,
      existingEnvelope: initialEnvelope,
      existingUnlock: unlockedForEnroll,
      prfBackupIds: [prfBackupId],
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })
    unlockedForEnroll.seed.fill(0)
    unlockedForEnroll.dek.fill(0)

    expect(reg1.keyEpoch).toBe(1)
    expect(reg1.opaqueHandle).toBe('alice')
    expect(
      reg1.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf'),
    ).toHaveLength(1)
    expect(
      reg1.envelope.Wraps.filter(w => w.Kind === 'opaque-export'),
    ).toHaveLength(1)

    // 3. Restore via OPAQUE password 1
    const restored1 = await restoreRelayVaultBackupWithOpaquePassword(
      relayUrl,
      'alice',
      pw1,
      { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    )
    expect(restored1.seed).toEqual(seed)
    restored1.seed.fill(0)

    // 4. Change OPAQUE backup password -> keyEpoch increments to 2 & passkey wrap stays intact!
    const changed = await changeOpaqueRelayBackupPassword({
      relayBaseUrl: relayUrl,
      signer,
      handle: 'alice',
      currentPassword: pw1,
      newPassword: pw2,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })
    expect(changed.keyEpoch).toBe(2)
    expect(
      changed.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf'),
    ).toHaveLength(1)
    expect(
      changed.envelope.Wraps.filter(w => w.Kind === 'opaque-export'),
    ).toHaveLength(1)
    expect(
      changed.envelope.Wraps.find(w => w.Kind === 'opaque-export')?.KeyEpoch,
    ).toBe(2)

    // 5. Old password now fails
    await expect(
      restoreRelayVaultBackupWithOpaquePassword(relayUrl, 'alice', pw1, {
        fetchImpl: mock.fetchImpl,
        opaqueClient: mock.opaqueClient,
      }),
    ).rejects.toMatchObject({ code: 'invalid_credentials' })

    // 6. New password restores the exact seed
    const restored2 = await restoreRelayVaultBackupWithOpaquePassword(
      relayUrl,
      'alice',
      pw2,
      { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    )
    expect(restored2.seed).toEqual(seed)
    restored2.seed.fill(0)

    // 7. Passkey PRF restore STILL works without touching the Passkey!
    const restoredByPasskey = await fetchRelayVaultBackupByPasskey(
      relayUrl,
      prfOutput,
      { fetchImpl: mock.fetchImpl },
    )
    expect(restoredByPasskey.seed).toEqual(seed)
    restoredByPasskey.seed.fill(0)

    // 8. Verify memory-constrained key stretching was always requested
    expect(mock.observedKeyStretching.length).toBeGreaterThanOrEqual(4)
    expect(
      mock.observedKeyStretching.every(k => k === 'memory-constrained'),
    ).toBe(true)
  })

  test('rejects server static public key pinning mismatch on start and finish', async () => {
    const { signer } = makeTestSigner(0x44)
    const seed = new Uint8Array(32).fill(0x99)
    const relayUrl = 'https://relay.example.test'

    const badStart = createMockOpaqueAndRelay({
      mismatchedStartKey: 'rogue-server-key',
    })
    await expect(
      registerOrChangeOpaqueRelayBackup({
        relayBaseUrl: relayUrl,
        signer,
        handle: 'alice',
        password: 'valid-long-password-1234',
        seed,
        options: {
          fetchImpl: badStart.fetchImpl,
          opaqueClient: badStart.opaqueClient,
        },
      }),
    ).rejects.toMatchObject({ code: 'server_key_mismatch' })

    const badFinish = createMockOpaqueAndRelay({
      mismatchedFinishKey: 'rogue-finish-key',
    })
    await expect(
      registerOrChangeOpaqueRelayBackup({
        relayBaseUrl: relayUrl,
        signer,
        handle: 'alice',
        password: 'valid-long-password-1234',
        seed,
        options: {
          fetchImpl: badFinish.fetchImpl,
          opaqueClient: badFinish.opaqueClient,
        },
      }),
    ).rejects.toMatchObject({ code: 'server_key_mismatch' })
  })

  test('rejects passwords shorter than 12 Unicode code points before network call', async () => {
    const { signer } = makeTestSigner(0x55)
    const fetchSpy = jest.fn()
    await expect(
      registerOrChangeOpaqueRelayBackup({
        relayBaseUrl: 'https://relay.example.test',
        signer,
        handle: 'alice',
        password: 'too-short',
        seed: new Uint8Array(32).fill(1),
        options: { fetchImpl: fetchSpy as unknown as typeof fetch },
      }),
    ).rejects.toBeInstanceOf(RelayVaultBackupError)
    // 11 astral emoji = 22 UTF-16 code units, still < 12 Unicode code points
    await expect(
      registerOrChangeOpaqueRelayBackup({
        relayBaseUrl: 'https://relay.example.test',
        signer,
        handle: 'alice',
        password: '🔐'.repeat(11),
        seed: new Uint8Array(32).fill(1),
        options: { fetchImpl: fetchSpy as unknown as typeof fetch },
      }),
    ).rejects.toMatchObject({ code: 'password_too_short' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('adding Password to existing Passkey backup preserves Passkey unlock (both decrypt)', async () => {
    const { signer } = makeTestSigner(0x61)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 5 + 9) & 0xff)
    const prfOutput = new Uint8Array(32).fill(0x41)
    const relayUrl = 'https://relay.example.test'
    const password = 'amber-falcon-velvet-horizon-42'

    // 1. Start with Passkey-only backup
    await syncPasskeyRelayVaultBackup({
      relayBaseUrl: relayUrl,
      signer,
      seed,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl },
    })

    // 2. Add OPAQUE password via addOpaquePasswordToPasskeyRelayBackup
    const reg = await addOpaquePasswordToPasskeyRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      handle: 'alice',
      password,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })
    expect(
      reg.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf'),
    ).toHaveLength(1)
    expect(
      reg.envelope.Wraps.filter(w => w.Kind === 'opaque-export'),
    ).toHaveLength(1)

    // 3. Both Passkey AND Password decrypt the exact same seed
    const fromPasskey = await fetchRelayVaultBackupByPasskey(
      relayUrl,
      prfOutput,
      { fetchImpl: mock.fetchImpl },
    )
    expect(fromPasskey.seed).toEqual(seed)
    fromPasskey.seed.fill(0)

    const fromPassword = await restoreRelayVaultBackupWithOpaquePassword(
      relayUrl,
      'alice',
      password,
      { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    )
    expect(fromPassword.seed).toEqual(seed)
    fromPassword.seed.fill(0)
  })

  test('adding Passkey to existing Password backup preserves Password unlock (both decrypt)', async () => {
    const { signer } = makeTestSigner(0x62)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 11 + 2) & 0xff)
    const prfOutput = new Uint8Array(32).fill(0x82)
    const relayUrl = 'https://relay.example.test'
    const password = 'crimson-river-cedar-summit-77'

    // 1. Start with Password-only backup
    await registerOrChangeOpaqueRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      handle: 'alice',
      password,
      seed,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })

    // 2. Add Passkey via addPasskeyToOpaqueRelayBackup
    const added = await addPasskeyToOpaqueRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      handle: 'alice',
      currentPassword: password,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })
    expect(
      added.envelope.Wraps.filter(w => w.Kind === 'opaque-export'),
    ).toHaveLength(1)
    expect(
      added.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf'),
    ).toHaveLength(1)

    // 3. Both Password AND Passkey decrypt the exact same seed
    const fromPassword = await restoreRelayVaultBackupWithOpaquePassword(
      relayUrl,
      'alice',
      password,
      { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    )
    expect(fromPassword.seed).toEqual(seed)
    fromPassword.seed.fill(0)

    const fromPasskey = await fetchRelayVaultBackupByPasskey(
      relayUrl,
      prfOutput,
      { fetchImpl: mock.fetchImpl },
    )
    expect(fromPasskey.seed).toEqual(seed)
    fromPasskey.seed.fill(0)
  })

  test('adding a second Passkey to an existing Passkey backup preserves both Passkeys', async () => {
    const { signer } = makeTestSigner(0x63)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 17 + 4) & 0xff)
    const prf1 = new Uint8Array(32).fill(0x91)
    const prf2 = new Uint8Array(32).fill(0x92)
    const relayUrl = 'https://relay.example.test'

    await syncPasskeyRelayVaultBackup({
      relayBaseUrl: relayUrl,
      signer,
      seed,
      prfOutput: prf1,
      options: { fetchImpl: mock.fetchImpl },
    })

    const added = await addPasskeyToPasskeyRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      existingPrfOutput: prf1,
      newPrfOutput: prf2,
      options: { fetchImpl: mock.fetchImpl },
    })
    expect(added.prfBackupIdCount).toBe(2)
    expect(
      added.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf'),
    ).toHaveLength(2)

    const from1 = await fetchRelayVaultBackupByPasskey(relayUrl, prf1, {
      fetchImpl: mock.fetchImpl,
    })
    expect(from1.seed).toEqual(seed)
    from1.seed.fill(0)

    const from2 = await fetchRelayVaultBackupByPasskey(relayUrl, prf2, {
      fetchImpl: mock.fetchImpl,
    })
    expect(from2.seed).toEqual(seed)
    from2.seed.fill(0)
  })

  test('evaluateBrowserPasskeyPrfForRelayBackup accepts plain 32-number Array PRF output and Array rawId from browser password manager extensions', async () => {
    const { evaluateBrowserPasskeyPrfForRelayBackup } =
      await import('./relay-vault-backup')
    const expectedPrf = Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff)
    const expectedCredId = [10, 20, 30, 40, 50, 60]

    const originalIsSecureContext = globalThis.isSecureContext
    const originalPublicKeyCredential = globalThis.PublicKeyCredential
    const originalNavigator = globalThis.navigator
    const originalLocation = globalThis.location
    try {
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: true,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: function PublicKeyCredential() {},
      })
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { hostname: 'app.rapture.im' },
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          credentials: {
            create: jest.fn(),
            get: jest.fn(async () => ({
              id: 'ChQeKDI8',
              rawId: expectedCredId,
              getClientExtensionResults: () => ({
                prf: {
                  results: {
                    first: expectedPrf,
                  },
                },
              }),
            })),
          },
        },
      })

      const result = await evaluateBrowserPasskeyPrfForRelayBackup()
      expect(Array.from(result.prfOutput)).toEqual(expectedPrf)
      expect(Array.from(result.credentialId)).toEqual(expectedCredId)
      result.prfOutput.fill(0)
    } finally {
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: originalIsSecureContext,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: originalPublicKeyCredential,
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: originalNavigator,
      })
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: originalLocation,
      })
    }
  })

  test('restoring a relay backup with a webauthn-prf wrap hydrates PasskeyVaultStore and unlocks locally without a network round-trip', async () => {
    const { signer } = makeTestSigner(0x74)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 23 + 9) & 0xff)
    const prfOutput = new Uint8Array(32).fill(0x5a)
    const password = 'correct horse battery staple'
    const relayUrl = 'https://relay.example.test'

    await syncPasskeyRelayVaultBackup({
      relayBaseUrl: relayUrl,
      signer,
      seed,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl },
    })
    await addOpaquePasswordToPasskeyRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      handle: 'alice',
      password,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })

    const savedVaults: PasskeyWrappedSeedVault[] = []
    const passkeyVaultStore: PasskeyVaultStore = {
      listVaults: () => [...savedVaults],
      saveVault: vault => {
        const idx = savedVaults.findIndex(v => v.vaultId === vault.vaultId)
        if (idx >= 0) savedVaults[idx] = vault
        else savedVaults.push(vault)
      },
    }

    const restored = await restoreRelayVaultBackupWithOpaquePassword(
      relayUrl,
      'alice',
      password,
      {
        fetchImpl: mock.fetchImpl,
        opaqueClient: mock.opaqueClient,
        passkeyVaultStore,
      },
    )
    expect(restored.seed).toEqual(seed)
    restored.seed.fill(0)

    expect(savedVaults).toHaveLength(1)
    const hydrated = savedVaults[0]!
    expect(hydrated.version).toBe(2)
    expect(hydrated.domain).toBe(PASSKEY_PRF_SALT_DOMAIN)
    expect(hydrated.envelopeAad).toBe(RELAY_VAULT_ENVELOPE_AAD)
    const prfWrap = restored.envelope.Wraps.find(w => w.Kind === 'webauthn-prf')
    expect(prfWrap).toBeDefined()
    expect(hydrated.slots).toHaveLength(1)
    expect(hydrated.slots[0]!.wrapId).toBe(prfWrap!.CredentialID)
    expect(hydrated.slots[0]!.keyEpoch).toBe(prfWrap!.KeyEpoch)

    // Verify local unlock works offline (no fetchRelayBackupByPrf call) and
    // binds the real WebAuthn credentialId so subsequent unlocks pass allowCredentialIds.
    const originalIsSecureContext = globalThis.isSecureContext
    const originalPublicKeyCredential = globalThis.PublicKeyCredential
    const originalNavigator = globalThis.navigator
    const originalLocation = globalThis.location
    try {
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: true,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: function PublicKeyCredential() {},
      })
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { hostname: 'app.rapture.im' },
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          credentials: {
            create: jest.fn(),
            get: jest.fn(),
          },
        },
      })

      const credId = Uint8Array.of(9, 8, 7, 6, 5, 4)
      const getCredential = jest.fn(async () => ({
        credentialId: Uint8Array.from(credId),
        prfOutput: Uint8Array.from(prfOutput),
      }))
      const fetchRelayBackupByPrf = jest.fn(async () => null)

      const firstUnlock = await getPasskeyAccountRoot('login', {
        vaultStore: passkeyVaultStore,
        webAuthn: { createCredential: jest.fn(), getCredential },
        fetchRelayBackupByPrf,
      })
      expect(firstUnlock).toEqual(seed)
      firstUnlock.fill(0)
      expect(fetchRelayBackupByPrf).not.toHaveBeenCalled()
      // First unlock must not pass the unbound relay wrap UUID in allowCredentialIds
      expect(
        getCredential.mock.calls[0]?.[0]?.allowCredentialIds,
      ).toBeUndefined()

      // Second unlock now has the bound WebAuthn credentialId and passes allowCredentialIds
      const secondUnlock = await getPasskeyAccountRoot('login', {
        vaultStore: passkeyVaultStore,
        webAuthn: { createCredential: jest.fn(), getCredential },
        fetchRelayBackupByPrf,
      })
      expect(secondUnlock).toEqual(seed)
      secondUnlock.fill(0)
      expect(
        getCredential.mock.calls[1]?.[0]?.allowCredentialIds?.map(id =>
          Array.from(id),
        ),
      ).toEqual([Array.from(credId)])
    } finally {
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: originalIsSecureContext,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: originalPublicKeyCredential,
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: originalNavigator,
      })
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: originalLocation,
      })
    }
  })

  test('restoring a password-only relay backup without webauthn-prf wraps leaves PasskeyVaultStore empty', async () => {
    const { signer } = makeTestSigner(0x75)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 11 + 5) & 0xff)
    const password = 'correct horse battery staple'
    const relayUrl = 'https://relay.example.test'

    await registerOrChangeOpaqueRelayBackup({
      relayBaseUrl: relayUrl,
      signer,
      handle: 'alice',
      password,
      seed,
      options: { fetchImpl: mock.fetchImpl, opaqueClient: mock.opaqueClient },
    })

    const savedVaults: PasskeyWrappedSeedVault[] = []
    const passkeyVaultStore: PasskeyVaultStore = {
      listVaults: () => [...savedVaults],
      saveVault: vault => savedVaults.push(vault),
    }

    const restored = await restoreRelayVaultBackupWithOpaquePassword(
      relayUrl,
      'alice',
      password,
      {
        fetchImpl: mock.fetchImpl,
        opaqueClient: mock.opaqueClient,
        passkeyVaultStore,
      },
    )
    expect(restored.seed).toEqual(seed)
    restored.seed.fill(0)
    expect(savedVaults).toHaveLength(0)
  })

  test('getPasskeyAccountRoot relay fallback writes only one bound vault into vaultStore without polluting localStorage with a duplicate relay-backup entry', async () => {
    const { signer } = makeTestSigner(0x76)
    const mock = createMockOpaqueAndRelay({ ownedHandle: 'alice' })
    const seed = new Uint8Array(32).map((_, i) => (i * 19 + 2) & 0xff)
    const prfOutput = new Uint8Array(32).fill(0x6b)
    const credId = Uint8Array.of(31, 32, 33, 34, 35, 36)
    const relayUrl = 'https://relay.example.test'

    await syncPasskeyRelayVaultBackup({
      relayBaseUrl: relayUrl,
      signer,
      seed,
      prfOutput,
      options: { fetchImpl: mock.fetchImpl },
    })

    const savedVaults: PasskeyWrappedSeedVault[] = []
    const passkeyVaultStore: PasskeyVaultStore = {
      listVaults: () => [...savedVaults],
      saveVault: vault => {
        const idx = savedVaults.findIndex(v => v.vaultId === vault.vaultId)
        if (idx >= 0) savedVaults[idx] = vault
        else savedVaults.push(vault)
      },
    }

    const storageMap = new Map<string, string>()
    const fakeLocalStorage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value)
      },
      removeItem: (key: string) => {
        storageMap.delete(key)
      },
    }

    const originalIsSecureContext = globalThis.isSecureContext
    const originalPublicKeyCredential = globalThis.PublicKeyCredential
    const originalNavigator = globalThis.navigator
    const originalLocation = globalThis.location
    const originalFetch = globalThis.fetch
    const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      'localStorage',
    )
    try {
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: true,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: function PublicKeyCredential() {},
      })
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { hostname: 'app.rapture.im' },
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          credentials: {
            create: jest.fn(),
            get: jest.fn(),
          },
        },
      })
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        value: mock.fetchImpl,
      })
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: fakeLocalStorage,
      })

      const unlocked = await getPasskeyAccountRoot('login', {
        vaultStore: passkeyVaultStore,
        relayBaseUrl: relayUrl,
        webAuthn: {
          createCredential: jest.fn(),
          getCredential: jest.fn(async () => ({
            credentialId: Uint8Array.from(credId),
            prfOutput: Uint8Array.from(prfOutput),
          })),
        },
      })
      expect(unlocked).toEqual(seed)
      unlocked.fill(0)

      // Exactly one bound vault saved to the provided vaultStore
      expect(savedVaults).toHaveLength(1)
      expect(savedVaults[0]!.vaultId.startsWith('relay-backup:')).toBe(false)
      expect(savedVaults[0]!.slots[0]!.credentialId).toBe(
        bytesToBase64Url(credId),
      )
      // globalThis.localStorage must NOT have been polluted with a duplicate relay-backup:* vault
      expect(storageMap.get(PASSKEY_WRAPPED_VAULT_STORAGE_KEY)).toBeUndefined()
    } finally {
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: originalIsSecureContext,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: originalPublicKeyCredential,
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: originalNavigator,
      })
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: originalLocation,
      })
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        value: originalFetch,
      })
      if (originalLocalStorageDesc) {
        Object.defineProperty(
          globalThis,
          'localStorage',
          originalLocalStorageDesc,
        )
      }
    }
  })
})
