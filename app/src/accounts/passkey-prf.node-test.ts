// Standard WebAuthn Passkey PRF Multi-KEK wrapping over an independent random Codex32 seed.
// Run: node --import tsx --test app/src/accounts/passkey-prf.node-test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import {
  PASSKEY_PRF_SALT_DOMAIN,
  PasskeyAccountError,
  addPasskeyKekSlot,
  bytesToBase64Url,
  generateIndependentCodex32Root,
  getPasskeyAccountRoot,
  removePasskeyKekSlot,
  unwrapSeedWithPasskeyPrf,
  wrapSeedWithPasskeyPrf,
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
  const requests: {
    creates: Parameters<PasskeyWebAuthnAdapter['createCredential']>[0][]
    gets: Parameters<PasskeyWebAuthnAdapter['getCredential']>[0][]
  } = { creates: [], gets: [] }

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
      requests.creates.push({
        ...params,
        prfSalt: new Uint8Array(params.prfSalt),
      })
      return {
        credentialId: credIdBytes,
        prfEnabled: true,
        prfOutput: prfFor(params.rp.id, params.prfSalt),
      }
    },
    async getCredential(params) {
      requests.gets.push({ ...params, prfSalt: new Uint8Array(params.prfSalt) })
      return {
        credentialId: credIdBytes,
        prfOutput: prfFor(params.rpId, params.prfSalt),
      }
    },
  }
  return { adapter, requests, prfFor }
}

test('creates an independent random Codex32 master seed (never equal to PRF output) and unwraps it on login', async () => {
  prepareBrowser()
  const { adapter, requests, prfFor } = syntheticAuthenticator()
  const { store, vaults } = memoryVaultStore()

  const created = await getPasskeyAccountRoot('create', {
    webAuthn: adapter,
    vaultStore: store,
  })
  assert.equal(created.length, 32)
  assert.equal(vaults.length, 1)
  assert.equal(vaults[0]?.slots.length, 1)

  const expectedSalt = createHash('sha256')
    .update(PASSKEY_PRF_SALT_DOMAIN)
    .digest()
  const rawPrf = prfFor('frank.test', expectedSalt)

  // Critical security invariant: seed is NEVER derived from or equal to passkey PRF output.
  assert.notDeepEqual(Buffer.from(created), Buffer.from(rawPrf))

  // Creating a second account with the exact same synthetic PRF produces a distinct random seed.
  const secondStore = memoryVaultStore()
  const secondCreated = await getPasskeyAccountRoot('create', {
    webAuthn: adapter,
    vaultStore: secondStore.store,
  })
  assert.notDeepEqual(Buffer.from(created), Buffer.from(secondCreated))
  secondCreated.fill(0)

  // Login with the same passkey unwraps the exact independent Codex32 seed.
  const unlocked = await getPasskeyAccountRoot('login', {
    webAuthn: adapter,
    vaultStore: store,
  })
  assert.deepEqual(Buffer.from(unlocked), Buffer.from(created))

  assert.equal(requests.creates.length, 2)
  assert.equal(requests.gets.length, 1)
  assert.equal(requests.creates[0]?.rp.id, 'frank.test')
  assert.deepEqual(Buffer.from(requests.creates[0]!.prfSalt), expectedSalt)

  created.fill(0)
  unlocked.fill(0)
})

test('Multi-KEK wrapping lets multiple passkeys unwrap the same independent Codex32 seed and survives slot revocation', async () => {
  prepareBrowser()
  const seed = generateIndependentCodex32Root()
  const credA = Uint8Array.of(10, 20, 30)
  const credB = Uint8Array.of(40, 50, 60)
  const prfA = new Uint8Array(32).fill(0xaa)
  const prfB = new Uint8Array(32).fill(0xbb)

  const slotA = await wrapSeedWithPasskeyPrf({
    seed,
    credentialId: credA,
    prfOutput: prfA,
    label: 'Laptop Touch ID',
  })
  let vault: PasskeyWrappedSeedVault = {
    version: 1,
    domain: PASSKEY_PRF_SALT_DOMAIN,
    vaultId: 'vault-multi-kek',
    slots: [slotA],
  }
  vault = await addPasskeyKekSlot(vault, {
    seed,
    credentialId: credB,
    prfOutput: prfB,
    label: 'Hardware YubiKey',
  })
  assert.equal(vault.slots.length, 2)

  // Both passkeys independently unwrap the exact same Codex32 master seed.
  const fromA = await unwrapSeedWithPasskeyPrf(vault.slots[0]!, prfA)
  const fromB = await unwrapSeedWithPasskeyPrf(vault.slots[1]!, prfB)
  assert.deepEqual(Buffer.from(fromA), Buffer.from(seed))
  assert.deepEqual(Buffer.from(fromB), Buffer.from(seed))

  // Wrong PRF output cannot unwrap slot A.
  await assert.rejects(unwrapSeedWithPasskeyPrf(vault.slots[0]!, prfB), {
    code: 'failed',
  })

  // Removing passkey A leaves passkey B able to unwrap the exact same seed.
  const rotatedVault = removePasskeyKekSlot(vault, bytesToBase64Url(credA))
  assert.equal(rotatedVault.slots.length, 1)
  const stillFromB = await unwrapSeedWithPasskeyPrf(
    rotatedVault.slots[0]!,
    prfB,
  )
  assert.deepEqual(Buffer.from(stillFromB), Buffer.from(seed))

  seed.fill(0)
  fromA.fill(0)
  fromB.fill(0)
  stillFromB.fill(0)
})

test('creation fallback assertion uses the same salt and newly created credential when create omits prfOutput', async () => {
  prepareBrowser()
  const { adapter, requests } = syntheticAuthenticator()
  const { store } = memoryVaultStore()
  const fallbackAdapter: PasskeyWebAuthnAdapter = {
    ...adapter,
    async createCredential(params) {
      requests.creates.push({
        ...params,
        prfSalt: new Uint8Array(params.prfSalt),
      })
      return { credentialId: Uint8Array.of(1, 2, 3), prfEnabled: true }
    },
  }

  const root = await getPasskeyAccountRoot('create', {
    webAuthn: fallbackAdapter,
    vaultStore: store,
  })
  assert.equal(root.length, 32)
  assert.equal(requests.gets.length, 1)
  assert.deepEqual(requests.gets[0]?.allowCredentialId, Uint8Array.of(1, 2, 3))
  assert.deepEqual(requests.gets[0]?.prfSalt, requests.creates[0]?.prfSalt)
  root.fill(0)
})

test('unsupported environment never asks for a credential', async () => {
  prepareBrowser()
  const { adapter, requests } = syntheticAuthenticator()
  const { store } = memoryVaultStore()
  Object.defineProperty(globalThis, 'isSecureContext', {
    configurable: true,
    value: false,
  })
  await assert.rejects(
    getPasskeyAccountRoot('login', { webAuthn: adapter, vaultStore: store }),
    { code: 'unsupported' },
  )
  assert.equal(requests.gets.length + requests.creates.length, 0)
})

test('missing local wrapped slot returns not_found instead of deriving a seed from PRF', async () => {
  prepareBrowser()
  const { adapter } = syntheticAuthenticator()
  const { store } = memoryVaultStore()
  await assert.rejects(
    getPasskeyAccountRoot('login', { webAuthn: adapter, vaultStore: store }),
    { code: 'not_found' },
  )
})

test('missing or invalid PRF fails cleanly without substituting random bytes', async () => {
  prepareBrowser()
  const { store } = memoryVaultStore()
  for (const prfOutput of [undefined, new Uint8Array(31)]) {
    const { adapter } = syntheticAuthenticator()
    const failing: PasskeyWebAuthnAdapter = {
      ...adapter,
      async getCredential() {
        return { credentialId: Uint8Array.of(1), prfOutput }
      },
    }
    await assert.rejects(
      getPasskeyAccountRoot('login', { webAuthn: failing, vaultStore: store }),
      { code: 'prf' },
    )
  }
})

test('cancellation becomes a bounded public error without leaking cause', async () => {
  prepareBrowser()
  const { adapter } = syntheticAuthenticator()
  const { store } = memoryVaultStore()
  const cancelled: PasskeyWebAuthnAdapter = {
    ...adapter,
    async getCredential() {
      throw new DOMException('synthetic private cause', 'NotAllowedError')
    },
  }
  await assert.rejects(
    getPasskeyAccountRoot('login', { webAuthn: cancelled, vaultStore: store }),
    error => {
      assert.ok(error instanceof PasskeyAccountError)
      assert.equal(error.code, 'cancelled')
      assert.equal('cause' in error, false)
      return true
    },
  )
})
