// Standard WebAuthn Passkey PRF 2-layer DEK+KEK wrapping over an independent random Codex32 seed.
// Run: node --import tsx --test app/src/accounts/passkey-prf.node-test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import {
  PASSKEY_PRF_SALT_DOMAIN,
  PASSKEY_WRAPPED_VAULT_STORAGE_KEY,
  PasskeyAccountError,
  addPasskeyKekSlot,
  bytesToBase64Url,
  createPasskeyWrappedVault,
  derivePasskeyBackupId,
  generateIndependentCodex32Root,
  getPasskeyAccountRoot,
  removePasskeyKekSlot,
  unlockPasskeyWrappedVault,
  type PasskeyVaultStore,
  type PasskeyWebAuthnAdapter,
  type PasskeyWrappedSeedVault,
} from './passkey-prf'

function prepareBrowser() {
  Object.defineProperties(globalThis, {
    crypto: { configurable: true, value: webcrypto },
    isSecureContext: { configurable: true, value: true },
    PublicKeyCredential: { configurable: true, value: class {} },
    navigator: {
      configurable: true,
      value: {
        credentials: {
          create: () => Promise.resolve(null),
          get: () => Promise.resolve(null),
        },
      },
    },
    location: { configurable: true, value: { hostname: 'frank.test' } },
  })
}

function memoryVaultStore(): {
  store: PasskeyVaultStore
  vaults: PasskeyWrappedSeedVault[]
} {
  const vaults: PasskeyWrappedSeedVault[] = []
  return {
    vaults,
    store: {
      listVaults: () => [...vaults],
      saveVault(vault) {
        const idx = vaults.findIndex(v => v.vaultId === vault.vaultId)
        if (idx >= 0) vaults[idx] = vault
        else vaults.push(vault)
      },
    },
  }
}

function syntheticAuthenticator(credIdBytes = Uint8Array.of(1, 2, 3)) {
  const prfFor = (rpId: string, salt: Uint8Array) =>
    new Uint8Array(
      createHash('sha256')
        .update('synthetic-authenticator')
        .update(credIdBytes)
        .update(rpId)
        .update(salt)
        .digest(),
    )

  const adapter: PasskeyWebAuthnAdapter = {
    async createCredential(params) {
      return {
        credentialId: credIdBytes,
        prfEnabled: true,
        prfOutput: prfFor(params.rp.id, params.prfSalt),
      }
    },
    async getCredential(params) {
      return {
        credentialId: credIdBytes,
        prfOutput: prfFor(params.rpId, params.prfSalt),
      }
    },
  }
  return { adapter, prfFor }
}

test('creates an independent 2-layer DEK+KEK passkey vault (v2) and unwraps on login', async () => {
  prepareBrowser()
  assert.equal(PASSKEY_WRAPPED_VAULT_STORAGE_KEY, 'frank.passkey-prf.vaults.v2')

  const { adapter, prfFor } = syntheticAuthenticator()
  const { store, vaults } = memoryVaultStore()

  const created = await getPasskeyAccountRoot('create', {
    webAuthn: adapter,
    vaultStore: store,
  })
  assert.equal(created.length, 32)
  assert.equal(vaults.length, 1)
  assert.equal(vaults[0]?.version, 2)
  assert.equal(vaults[0]?.slots.length, 1)

  const expectedSalt = createHash('sha256')
    .update(PASSKEY_PRF_SALT_DOMAIN)
    .digest()
  const rawPrf = prfFor('frank.test', expectedSalt)
  assert.notDeepEqual(Buffer.from(created), Buffer.from(rawPrf))

  const unlocked = await getPasskeyAccountRoot('login', {
    webAuthn: adapter,
    vaultStore: store,
  })
  assert.deepEqual(Buffer.from(unlocked), Buffer.from(created))
})

test('supports Multi-KEK wrap enrollment and removal without rotating the seed', async () => {
  prepareBrowser()
  const seed = generateIndependentCodex32Root()
  const cred1 = Uint8Array.of(1, 2, 3, 4)
  const cred2 = Uint8Array.of(5, 6, 7, 8)
  const prf1 = new Uint8Array(32).fill(0x11)
  const prf2 = new Uint8Array(32).fill(0x22)

  const v1 = await createPasskeyWrappedVault({
    seed,
    credentialId: cred1,
    prfOutput: prf1,
    label: 'Primary',
  })
  const v2 = await addPasskeyKekSlot(v1, {
    existingCredentialId: cred1,
    existingPrfOutput: prf1,
    credentialId: cred2,
    prfOutput: prf2,
    label: 'Backup',
  })
  assert.equal(v2.slots.length, 2)
  assert.equal(v2.envelope.Wraps.length, 2)

  const fromSecond = await unlockPasskeyWrappedVault(v2, cred2, prf2)
  assert.deepEqual(Buffer.from(fromSecond), Buffer.from(seed))

  const v3 = await removePasskeyKekSlot(v2, {
    authorizingCredentialId: cred2,
    authorizingPrfOutput: prf2,
    removeCredentialIdBase64Url: bytesToBase64Url(cred1),
  })
  assert.equal(v3.slots.length, 1)
  await assert.rejects(
    () => unlockPasskeyWrappedVault(v3, cred1, prf1),
    (err: unknown) =>
      err instanceof PasskeyAccountError && err.code === 'not_found',
  )
  const stillWorks = await unlockPasskeyWrappedVault(v3, cred2, prf2)
  assert.deepEqual(Buffer.from(stillWorks), Buffer.from(seed))
})

test('derivePasskeyBackupId produces deterministic 64-hex PRF-scoped capability and rejects bad input', async () => {
  const prfA = new Uint8Array(32).fill(0x42)
  const prfB = new Uint8Array(32).fill(0x43)
  const idA1 = await derivePasskeyBackupId(prfA)
  const idA2 = await derivePasskeyBackupId(prfA)
  const idB = await derivePasskeyBackupId(prfB)
  assert.match(idA1, /^[0-9a-f]{64}$/)
  assert.equal(idA1, idA2)
  assert.notEqual(idA1, idB)
  await assert.rejects(
    () => derivePasskeyBackupId(new Uint8Array(16)),
    (err: unknown) => err instanceof PasskeyAccountError && err.code === 'prf',
  )
})
