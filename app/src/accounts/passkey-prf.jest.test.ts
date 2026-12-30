/** @jest-environment node */
import { createHash, webcrypto } from 'node:crypto'
import {
  PASSKEY_PRF_SALT_DOMAIN,
  PasskeyAccountError,
  addPasskeyKekSlot,
  createPasskeyWrappedVault,
  generateIndependentCodex32Root,
  getPasskeyAccountRoot,
  type PasskeyVaultStore,
  type PasskeyWebAuthnAdapter,
  type PasskeyWrappedSeedVault,
} from './passkey-prf'

function prepareBrowser(
  credentialsGet?: (
    options?: CredentialRequestOptions,
  ) => Promise<Credential | null>,
) {
  Object.defineProperties(globalThis, {
    crypto: { configurable: true, value: webcrypto },
    isSecureContext: { configurable: true, value: true },
    PublicKeyCredential: { configurable: true, value: class {} },
    navigator: {
      configurable: true,
      value: {
        credentials: {
          create: () => Promise.resolve(null),
          get: credentialsGet ?? (() => Promise.resolve(null)),
        },
      },
    },
    location: { configurable: true, value: { hostname: 'app.rapture.test' } },
  })
}

function memoryVaultStore(initial: PasskeyWrappedSeedVault[] = []): {
  store: PasskeyVaultStore
  vaults: PasskeyWrappedSeedVault[]
} {
  const vaults: PasskeyWrappedSeedVault[] = [...initial]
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

function deterministicPrf(credId: Uint8Array, rpId: string, salt: Uint8Array) {
  return new Uint8Array(
    createHash('sha256')
      .update('jest-passkey-prf')
      .update(credId)
      .update(rpId)
      .update(salt)
      .digest(),
  )
}

describe('getPasskeyAccountRoot login allowCredentials', () => {
  beforeEach(() => {
    prepareBrowser()
  })

  it('passes allowCredentialIds from vaultStore.listVaults() into webAuthn.getCredential', async () => {
    const cred1 = Uint8Array.of(10, 20, 30, 40)
    const cred2 = Uint8Array.of(50, 60, 70, 80)
    const seed = generateIndependentCodex32Root()
    const prf1 = new Uint8Array(32).fill(0x11)
    const prf2 = new Uint8Array(32).fill(0x22)

    const v1 = await createPasskeyWrappedVault({
      seed,
      credentialId: cred1,
      prfOutput: prf1,
      vaultId: 'vault-1',
    })
    const v1Multi = await addPasskeyKekSlot(v1, {
      existingCredentialId: cred1,
      existingPrfOutput: prf1,
      credentialId: cred2,
      prfOutput: prf2,
    })

    const { store } = memoryVaultStore([v1Multi])
    const getCredential = jest.fn(async () => ({
      credentialId: cred2,
      prfOutput: prf2,
    }))
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential,
    }

    const unlocked = await getPasskeyAccountRoot('login', {
      webAuthn,
      vaultStore: store,
    })

    expect(Buffer.from(unlocked)).toEqual(Buffer.from(seed))
    expect(getCredential).toHaveBeenCalledTimes(1)
    const call = getCredential.mock.calls[0]?.[0]
    expect(call?.allowCredentialIds?.map(id => Array.from(id))).toEqual([
      Array.from(cred1),
      Array.from(cred2),
    ])
  })

  it('restricts allowCredentialIds to the specified vaultId when provided', async () => {
    const cred1 = Uint8Array.of(1, 2, 3)
    const cred2 = Uint8Array.of(4, 5, 6)
    const seed1 = generateIndependentCodex32Root()
    const seed2 = generateIndependentCodex32Root()
    const prf1 = new Uint8Array(32).fill(0x31)
    const prf2 = new Uint8Array(32).fill(0x32)

    const v1 = await createPasskeyWrappedVault({
      seed: seed1,
      credentialId: cred1,
      prfOutput: prf1,
      vaultId: 'vault-a',
    })
    const v2 = await createPasskeyWrappedVault({
      seed: seed2,
      credentialId: cred2,
      prfOutput: prf2,
      vaultId: 'vault-b',
    })

    const { store } = memoryVaultStore([v1, v2])
    const getCredential = jest.fn(async () => ({
      credentialId: cred2,
      prfOutput: prf2,
    }))
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential,
    }

    const unlocked = await getPasskeyAccountRoot('login', {
      webAuthn,
      vaultStore: store,
      vaultId: 'vault-b',
    })

    expect(Buffer.from(unlocked)).toEqual(Buffer.from(seed2))
    const call = getCredential.mock.calls[0]?.[0]
    expect(call?.allowCredentialIds?.map(id => Array.from(id))).toEqual([
      Array.from(cred2),
    ])
  })

  it('omits allowCredentialIds when vaultStore.listVaults() is empty', async () => {
    const { store } = memoryVaultStore([])
    const getCredential = jest.fn(async () => ({
      credentialId: Uint8Array.of(9, 9, 9),
      prfOutput: new Uint8Array(32).fill(0x44),
    }))
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential,
    }

    await expect(
      getPasskeyAccountRoot('login', { webAuthn, vaultStore: store }),
    ).rejects.toMatchObject({
      name: 'PasskeyAccountError',
      code: 'not_found',
    })

    expect(getCredential).toHaveBeenCalledTimes(1)
    const call = getCredential.mock.calls[0]?.[0]
    expect(call?.allowCredentialIds).toBeUndefined()
  })

  it('forwards enrolled credential IDs to navigator.credentials.get allowCredentials', async () => {
    const credId = Uint8Array.of(7, 8, 9, 10)
    const seed = generateIndependentCodex32Root()
    let capturedPublicKey: PublicKeyCredentialRequestOptions | undefined

    const credentialsGet = jest.fn(
      async (options?: CredentialRequestOptions) => {
        capturedPublicKey = options?.publicKey
        const evalFirst = (
          options?.publicKey?.extensions as {
            prf?: { eval?: { first?: ArrayBuffer } }
          }
        )?.prf?.eval?.first
        const prfBytes = deterministicPrf(
          credId,
          options?.publicKey?.rpId ?? '',
          new Uint8Array(evalFirst ?? new ArrayBuffer(0)),
        )
        return {
          rawId: credId.buffer.slice(
            credId.byteOffset,
            credId.byteOffset + credId.byteLength,
          ),
          getClientExtensionResults: () => ({
            prf: {
              results: {
                first: prfBytes.buffer.slice(
                  prfBytes.byteOffset,
                  prfBytes.byteOffset + prfBytes.byteLength,
                ),
              },
            },
          }),
        } as unknown as Credential
      },
    )
    prepareBrowser(credentialsGet)

    // Pre-seed a vault matching the deterministic PRF output for the standard salt
    const prfForSalt = deterministicPrf(
      credId,
      'app.rapture.test',
      new Uint8Array(
        createHash('sha256').update(PASSKEY_PRF_SALT_DOMAIN).digest(),
      ),
    )
    const vault = await createPasskeyWrappedVault({
      seed,
      credentialId: credId,
      prfOutput: prfForSalt,
      vaultId: 'vault-browser',
    })
    const { store } = memoryVaultStore([vault])

    const unlocked = await getPasskeyAccountRoot('login', { vaultStore: store })
    expect(Buffer.from(unlocked)).toEqual(Buffer.from(seed))
    expect(capturedPublicKey?.allowCredentials).toHaveLength(1)
    expect(capturedPublicKey?.allowCredentials?.[0]?.type).toBe('public-key')
    expect(
      Array.from(
        new Uint8Array(
          capturedPublicKey?.allowCredentials?.[0]?.id as ArrayBuffer,
        ),
      ),
    ).toEqual(Array.from(credId))
  })

  it('omits publicKey.allowCredentials in navigator.credentials.get when no local vaults exist', async () => {
    let capturedPublicKey: PublicKeyCredentialRequestOptions | undefined
    const credentialsGet = jest.fn(
      async (options?: CredentialRequestOptions) => {
        capturedPublicKey = options?.publicKey
        return null
      },
    )
    prepareBrowser(credentialsGet)

    const { store } = memoryVaultStore([])
    await expect(
      getPasskeyAccountRoot('login', { vaultStore: store }),
    ).rejects.toBeInstanceOf(PasskeyAccountError)
    expect(capturedPublicKey?.allowCredentials).toBeUndefined()
  })
})
