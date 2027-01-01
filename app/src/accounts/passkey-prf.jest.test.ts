/** @jest-environment node */
import { createHash, webcrypto } from 'node:crypto'
import vm from 'node:vm'
import {
  PASSKEY_PRF_SALT_DOMAIN,
  PasskeyAccountError,
  addPasskeyKekSlot,
  bytesToBase64Url,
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
  credentialsCreate?: (
    options?: CredentialCreationOptions,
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
          create: credentialsCreate ?? (() => Promise.resolve(null)),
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
      getPasskeyAccountRoot('login', {
        webAuthn,
        vaultStore: store,
        fetchRelayBackupByPrf: async () => null,
      }),
    ).rejects.toMatchObject({
      name: 'PasskeyAccountError',
      code: 'not_found',
    })

    expect(getCredential).toHaveBeenCalledTimes(1)
    const call = getCredential.mock.calls[0]?.[0]
    expect(call?.allowCredentialIds).toBeUndefined()
  })

  it('omits allowCredentialIds when omitAllowCredentials is true and still unlocks matching local vault', async () => {
    const cred1 = Uint8Array.of(11, 22, 33, 44)
    const seed = generateIndependentCodex32Root()
    const prf1 = new Uint8Array(32).fill(0x55)

    const v1 = await createPasskeyWrappedVault({
      seed,
      credentialId: cred1,
      prfOutput: prf1,
      vaultId: 'vault-discoverable',
    })

    const { store } = memoryVaultStore([v1])
    const getCredential = jest.fn(async () => ({
      credentialId: cred1,
      prfOutput: prf1,
    }))
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential,
    }

    const unlocked = await getPasskeyAccountRoot('login', {
      webAuthn,
      vaultStore: store,
      omitAllowCredentials: true,
    })

    expect(Buffer.from(unlocked)).toEqual(Buffer.from(seed))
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

describe('browserWebAuthnAdapter PRF and credentialId extraction', () => {
  beforeEach(() => {
    prepareBrowser()
  })

  it('accepts plain 32-byte JS array PRF results on createCredential and getCredential and unlocks the vault', async () => {
    const credId = Uint8Array.of(12, 34, 56, 78, 90)
    const prfBytes = deterministicPrf(
      credId,
      'app.rapture.test',
      new Uint8Array(
        createHash('sha256').update(PASSKEY_PRF_SALT_DOMAIN).digest(),
      ),
    )
    const prfArray = Array.from(prfBytes)

    const credentialsCreate = jest.fn(async () => ({
      rawId: credId.buffer.slice(
        credId.byteOffset,
        credId.byteOffset + credId.byteLength,
      ),
      getClientExtensionResults: () => ({
        prf: {
          enabled: true,
          results: {
            first: [...prfArray],
          },
        },
      }),
    })) as unknown as (
      options?: CredentialCreationOptions,
    ) => Promise<Credential | null>

    const credentialsGet = jest.fn(async () => ({
      rawId: credId.buffer.slice(
        credId.byteOffset,
        credId.byteOffset + credId.byteLength,
      ),
      getClientExtensionResults: () => ({
        prf: {
          results: {
            first: [...prfArray],
          },
        },
      }),
    })) as unknown as (
      options?: CredentialRequestOptions,
    ) => Promise<Credential | null>

    prepareBrowser(credentialsGet, credentialsCreate)

    const { store } = memoryVaultStore([])
    const createdSeed = await getPasskeyAccountRoot('create', {
      vaultStore: store,
    })
    const unlockedSeed = await getPasskeyAccountRoot('login', {
      vaultStore: store,
    })

    expect(Buffer.from(unlockedSeed)).toEqual(Buffer.from(createdSeed))
    expect(credentialsCreate).toHaveBeenCalledTimes(1)
    expect(credentialsGet).toHaveBeenCalledTimes(1)
  })

  it('rejects sparse, inherited-index, non-integer, out-of-range, and wrong-length PRF arrays with PasskeyAccountError("prf")', async () => {
    const credId = Uint8Array.of(1, 2, 3, 4)
    const seed = generateIndependentCodex32Root()
    const validPrf = new Uint8Array(32).fill(0x55)
    const vault = await createPasskeyWrappedVault({
      seed,
      credentialId: credId,
      prfOutput: validPrf,
      vaultId: 'vault-invalid-prf',
    })
    const { store } = memoryVaultStore([vault])

    const sparse = new Array<number>(32)
    for (let i = 0; i < 32; i++) {
      if (i !== 7) sparse[i] = 1
    }

    const inheritedProto = Object.create(Array.prototype) as Record<
      number,
      number
    >
    inheritedProto[3] = 42
    const withInherited = new Array<number>(32)
    for (let i = 0; i < 32; i++) {
      if (i !== 3) withInherited[i] = 1
    }
    Object.setPrototypeOf(withInherited, inheritedProto)

    const nonInteger = Array.from({ length: 32 }, (_, i) => (i === 5 ? 1.5 : 1))
    const negative = Array.from({ length: 32 }, (_, i) => (i === 0 ? -1 : 1))
    const overflow = Array.from({ length: 32 }, (_, i) => (i === 31 ? 256 : 1))
    const tooShort = Array.from({ length: 31 }, () => 1)
    const tooLong = Array.from({ length: 33 }, () => 1)

    const invalidInputs: unknown[] = [
      sparse,
      withInherited,
      nonInteger,
      negative,
      overflow,
      tooShort,
      tooLong,
    ]

    for (const first of invalidInputs) {
      const credentialsGet = jest.fn(async () => ({
        rawId: credId.buffer.slice(
          credId.byteOffset,
          credId.byteOffset + credId.byteLength,
        ),
        getClientExtensionResults: () => ({
          prf: {
            results: { first },
          },
        }),
      })) as unknown as (
        options?: CredentialRequestOptions,
      ) => Promise<Credential | null>
      prepareBrowser(credentialsGet)

      await expect(
        getPasskeyAccountRoot('login', { vaultStore: store }),
      ).rejects.toMatchObject({
        name: 'PasskeyAccountError',
        code: 'prf',
      })
    }
  })

  it('accepts cross-realm ArrayBuffer and non-zero byteOffset Uint8Array subarray PRF outputs', async () => {
    const credId = Uint8Array.of(15, 25, 35, 45)
    const seed = generateIndependentCodex32Root()
    const prfBytes = Uint8Array.from(
      { length: 32 },
      (_, i) => (i * 7 + 3) & 0xff,
    )
    const vault = await createPasskeyWrappedVault({
      seed,
      credentialId: credId,
      prfOutput: prfBytes,
      vaultId: 'vault-cross-realm',
    })
    const { store } = memoryVaultStore([vault])

    // Cross-realm ArrayBuffer created in a separate vm context
    const crossRealmBuffer = vm.runInNewContext(
      `(() => {
        const buf = new ArrayBuffer(32);
        const view = new Uint8Array(buf);
        const src = ${JSON.stringify(Array.from(prfBytes))};
        for (let i = 0; i < 32; i++) view[i] = src[i];
        return buf;
      })()`,
    ) as ArrayBuffer
    expect(crossRealmBuffer instanceof ArrayBuffer).toBe(false)

    prepareBrowser(
      jest.fn(async () => ({
        rawId: credId.buffer.slice(
          credId.byteOffset,
          credId.byteOffset + credId.byteLength,
        ),
        getClientExtensionResults: () => ({
          prf: {
            results: { first: crossRealmBuffer },
          },
        }),
      })) as unknown as (
        options?: CredentialRequestOptions,
      ) => Promise<Credential | null>,
    )

    const unlockedFromCrossRealm = await getPasskeyAccountRoot('login', {
      vaultStore: store,
    })
    expect(Buffer.from(unlockedFromCrossRealm)).toEqual(Buffer.from(seed))

    // Uint8Array subarray with non-zero byteOffset
    const padded = new Uint8Array(48).fill(0xee)
    padded.set(prfBytes, 8)
    const subarray = padded.subarray(8, 40)
    expect(subarray.byteOffset).toBe(8)

    prepareBrowser(
      jest.fn(async () => ({
        rawId: credId.buffer.slice(
          credId.byteOffset,
          credId.byteOffset + credId.byteLength,
        ),
        getClientExtensionResults: () => ({
          prf: {
            results: { first: subarray },
          },
        }),
      })) as unknown as (
        options?: CredentialRequestOptions,
      ) => Promise<Credential | null>,
    )

    const unlockedFromSubarray = await getPasskeyAccountRoot('login', {
      vaultStore: store,
    })
    expect(Buffer.from(unlockedFromSubarray)).toEqual(Buffer.from(seed))
  })

  it('extracts credentialId from plain byte array rawId and falls back to base64url credential.id', async () => {
    const credId = Uint8Array.of(99, 100, 101, 102, 103)
    const seed = generateIndependentCodex32Root()
    const prfBytes = new Uint8Array(32).fill(0x7a)
    const vault = await createPasskeyWrappedVault({
      seed,
      credentialId: credId,
      prfOutput: prfBytes,
      vaultId: 'vault-cred-id',
    })
    const { store } = memoryVaultStore([vault])

    // 1. Plain byte array rawId
    prepareBrowser(
      jest.fn(async () => ({
        rawId: Array.from(credId),
        getClientExtensionResults: () => ({
          prf: {
            results: { first: Array.from(prfBytes) },
          },
        }),
      })) as unknown as (
        options?: CredentialRequestOptions,
      ) => Promise<Credential | null>,
    )

    const unlockedFromArrayRawId = await getPasskeyAccountRoot('login', {
      vaultStore: store,
    })
    expect(Buffer.from(unlockedFromArrayRawId)).toEqual(Buffer.from(seed))

    // 2. Missing rawId with base64url credential.id fallback
    prepareBrowser(
      jest.fn(async () => ({
        id: bytesToBase64Url(credId),
        rawId: undefined,
        getClientExtensionResults: () => ({
          prf: {
            results: { first: Array.from(prfBytes) },
          },
        }),
      })) as unknown as (
        options?: CredentialRequestOptions,
      ) => Promise<Credential | null>,
    )

    const unlockedFromIdFallback = await getPasskeyAccountRoot('login', {
      vaultStore: store,
    })
    expect(Buffer.from(unlockedFromIdFallback)).toEqual(Buffer.from(seed))

    // 3. Both rawId and id missing/unusable -> PasskeyAccountError('failed')
    prepareBrowser(
      jest.fn(async () => ({
        id: '',
        rawId: [],
        getClientExtensionResults: () => ({
          prf: {
            results: { first: Array.from(prfBytes) },
          },
        }),
      })) as unknown as (
        options?: CredentialRequestOptions,
      ) => Promise<Credential | null>,
    )

    await expect(
      getPasskeyAccountRoot('login', { vaultStore: store }),
    ).rejects.toMatchObject({
      name: 'PasskeyAccountError',
      code: 'failed',
    })
  })

  it('falls back to encrypted relay passkey backup using the same PRF output (single WebAuthn call) and persists a local passkey slot', async () => {
    const staleCredId = Uint8Array.of(1, 1, 1, 1)
    const staleSeed = generateIndependentCodex32Root()
    const stalePrf = new Uint8Array(32).fill(0x11)
    const staleVault = await createPasskeyWrappedVault({
      seed: staleSeed,
      credentialId: staleCredId,
      prfOutput: stalePrf,
      vaultId: 'stale-local-vault',
    })

    const realCredId = Uint8Array.of(9, 8, 7, 6)
    const realSeed = generateIndependentCodex32Root()
    const realPrf = new Uint8Array(32).fill(0x77)

    const { store, vaults } = memoryVaultStore([staleVault])
    const getCredential = jest.fn(async () => ({
      credentialId: Uint8Array.from(realCredId),
      prfOutput: Uint8Array.from(realPrf),
    }))
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential,
    }
    const fetchRelayBackupByPrf = jest.fn(async (prfOutput: Uint8Array) => {
      expect(Buffer.from(prfOutput)).toEqual(Buffer.from(realPrf))
      return Uint8Array.from(realSeed)
    })

    // First unlock: credential ID not in localStorage -> unwraps relay backup in a single WebAuthn call and saves local slot
    const unlockedFromRelay = await getPasskeyAccountRoot('login', {
      webAuthn,
      vaultStore: store,
      omitAllowCredentials: true,
      fetchRelayBackupByPrf,
    })
    expect(Buffer.from(unlockedFromRelay)).toEqual(Buffer.from(realSeed))
    expect(getCredential).toHaveBeenCalledTimes(1)
    expect(fetchRelayBackupByPrf).toHaveBeenCalledTimes(1)
    expect(
      vaults.some(v =>
        v.slots.some(s => s.credentialId === bytesToBase64Url(realCredId)),
      ),
    ).toBe(true)

    // Second unlock: now matches localStorage directly without touching the relay
    fetchRelayBackupByPrf.mockClear()
    const unlockedOffline = await getPasskeyAccountRoot('login', {
      webAuthn,
      vaultStore: store,
      omitAllowCredentials: true,
      fetchRelayBackupByPrf,
    })
    expect(Buffer.from(unlockedOffline)).toEqual(Buffer.from(realSeed))
    expect(getCredential).toHaveBeenCalledTimes(2)
    expect(fetchRelayBackupByPrf).not.toHaveBeenCalled()
  })

  it('throws PasskeyAccountError("not_found") when assertion matches neither local vaults nor relay backup', async () => {
    const unknownCredId = Uint8Array.of(42, 42, 42)
    const unknownPrf = new Uint8Array(32).fill(0x99)
    const { store } = memoryVaultStore([])
    const getCredential = jest.fn(async () => ({
      credentialId: unknownCredId,
      prfOutput: unknownPrf,
    }))
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential,
    }
    const fetchRelayBackupByPrf = jest.fn(async () => null)

    await expect(
      getPasskeyAccountRoot('login', {
        webAuthn,
        vaultStore: store,
        omitAllowCredentials: true,
        fetchRelayBackupByPrf,
      }),
    ).rejects.toMatchObject({
      name: 'PasskeyAccountError',
      code: 'not_found',
    })
    expect(getCredential).toHaveBeenCalledTimes(1)
    expect(fetchRelayBackupByPrf).toHaveBeenCalledTimes(1)
  })

  it('propagates RelayVaultBackupError network_error and rate_limited instead of masking them as PasskeyAccountError("not_found")', async () => {
    const { RelayVaultBackupError } = await import('./relay-vault-backup')
    const credId = Uint8Array.of(55, 56, 57)
    const prf = new Uint8Array(32).fill(0xaa)
    const { store } = memoryVaultStore([])
    const webAuthn: PasskeyWebAuthnAdapter = {
      createCredential: jest.fn(),
      getCredential: jest.fn(async () => ({
        credentialId: Uint8Array.from(credId),
        prfOutput: Uint8Array.from(prf),
      })),
    }

    await expect(
      getPasskeyAccountRoot('login', {
        webAuthn,
        vaultStore: store,
        omitAllowCredentials: true,
        fetchRelayBackupByPrf: async () => {
          throw new RelayVaultBackupError('network_error')
        },
      }),
    ).rejects.toMatchObject({
      name: 'RelayVaultBackupError',
      code: 'network_error',
    })

    await expect(
      getPasskeyAccountRoot('login', {
        webAuthn,
        vaultStore: store,
        omitAllowCredentials: true,
        fetchRelayBackupByPrf: async () => {
          throw new RelayVaultBackupError('rate_limited')
        },
      }),
    ).rejects.toMatchObject({
      name: 'RelayVaultBackupError',
      code: 'rate_limited',
    })
  })
})
