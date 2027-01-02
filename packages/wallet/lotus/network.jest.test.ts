import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { keyhashPaymentFee } from './fees'
import { LOTUS_MAX_MONEY, LOTUS_TESTNET } from '@frank/nakamoto/lotus'
import {
  keyhashPaymentSize,
  lotusAddressRoot,
  lotusChain,
  lotusKeyhashDestination,
  lotusTestnetGenesis,
  LotusUnsupportedNetworkError,
  lotusXOnlyKey,
  requireLotusNetwork,
  signKeyhashPayment,
  toHex,
} from './network'
import {
  type LotusCoin,
  LotusWallet,
  lotusNetworkOf,
  memoryLotusWalletStore,
  planLotusSend,
} from './wallet'

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const CONSTANTS: Record<string, bigint> = {
  xpi: 0xb70061479en,
  txpi: 0xadda0f1635n,
  rxpi: 0x8172b45d63n,
}
/** Re-checksum a valid address's body under another prefix's constant. */
function withPrefix(address: string, hrp: string): string {
  const [from, body] = address.split('1', 2) as [string, string]
  const symbols = [...body].map(c => CHARSET.indexOf(c))
  let checksum = 0n
  for (const s of symbols.slice(-8)) checksum = checksum * 32n + BigInt(s)
  checksum ^= CONSTANTS[from]! ^ CONSTANTS[hrp]!
  const tail = Array.from(
    { length: 8 },
    (_, i) => CHARSET[Number((checksum >> BigInt(5 * (7 - i))) & 31n)],
  )
  return `${hrp}1${body.slice(0, -8)}${tail.join('')}`
}

interface RegistryRow {
  readonly id: string
  readonly caip2: string
  readonly lotus_signing_chain_id?: string
  readonly identity_probes: ReadonlyArray<{
    readonly kind: string
    readonly capability: string
    readonly height?: number
    readonly expected?: string
  }>
}
function registryRow(id: string): RegistryRow {
  const registry = JSON.parse(
    readFileSync(
      resolve(__dirname, '../../../docs/protocol/chains/v1.json'),
      'utf8',
    ),
  ) as { chains: RegistryRow[] }
  const row = registry.chains.find(chain => chain.id === id)
  if (!row) throw new Error(`${id} is not a registry row`)
  return row
}
/** The block the registry pins for the Lotus testnet's Chronik at `height`. */
function registryTestnetBlock(height: number): {
  height: number
  hash: string
} {
  const probe = registryRow('lotus-testnet').identity_probes.find(
    candidate =>
      candidate.kind === 'block-hash' &&
      candidate.capability === 'chronik' &&
      candidate.height === height,
  )
  if (!probe?.expected)
    throw new Error(`lotus-testnet pins no block at height ${height}`)
  return { height, hash: probe.expected }
}

const scalar = (n: number) => {
  const secret = new Uint8Array(32)
  secret[31] = n
  return secret
}

describe('Lotus wallet boundary over @frank/nakamoto', () => {
  it('reproduces the type-1 address vector of docs/lotus/addresses.md (public scalar 1)', () => {
    const xOnly = lotusXOnlyKey(scalar(1))
    expect(toHex(xOnly)).toBe(
      '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    )
    const destination = lotusKeyhashDestination('regtest', xOnly)
    expect(destination.root).toBe(
      'ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48',
    )
    expect(destination.address).toBe(
      'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u',
    )
    expect(lotusAddressRoot('regtest', destination.address)).toBe(
      destination.root,
    )
    expect(lotusAddressRoot('regtest', destination.address.toUpperCase())).toBe(
      destination.root,
    )

    const testnet = lotusKeyhashDestination('testnet', xOnly)
    expect(testnet.address).toBe(withPrefix(destination.address, 'txpi'))
    expect(testnet.root).toBe(destination.root)
    expect(lotusAddressRoot('testnet', testnet.address)).toBe(destination.root)
  })

  it('rejects malformed addresses with the reference reasons', () => {
    const good =
      'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u'
    expect(() =>
      lotusAddressRoot(
        'regtest',
        good.slice(0, 10) + good.slice(10).toUpperCase(),
      ),
    ).toThrow('mixed case')
    expect(() => lotusAddressRoot('regtest', 'ecregtest:qq')).toThrow(
      'unknown prefix',
    )
    expect(() => lotusAddressRoot('regtest', good.slice(0, -1))).toThrow(
      'bad length',
    )
    const flipped =
      good.slice(0, 20) + (good[20] === 'q' ? 'p' : 'q') + good.slice(21)
    expect(() => lotusAddressRoot('regtest', flipped)).toThrow('bad checksum')
  })

  it('the signed size is exactly what the fee is computed from', () => {
    const root = lotusKeyhashDestination(
      'regtest',
      lotusXOnlyKey(scalar(2)),
    ).root
    const tx = signKeyhashPayment({
      network: 'regtest',
      inputs: [
        {
          txid: '11'.repeat(32),
          outIdx: 0,
          value: 10_000_000n,
          secret: scalar(1),
        },
        {
          txid: '22'.repeat(32),
          outIdx: 3,
          value: 5_000_000n,
          secret: scalar(3),
        },
      ],
      outputs: [
        { value: 12_000_000n, root },
        { value: 2_999_000n, root },
      ],
    })
    expect(tx.size).toBe(keyhashPaymentSize(2, 2))
    expect(tx.raw.length / 2).toBe(tx.size)
  })
})

describe('Supported Lotus networks', () => {
  it('the codec refuses any other network explicitly', () => {
    for (const network of ['devnet', 'signet', '']) {
      expect(() => requireLotusNetwork(network)).toThrow(
        LotusUnsupportedNetworkError,
      )
      expect(() =>
        signKeyhashPayment({
          network: network as 'regtest',
          inputs: [
            {
              txid: '11'.repeat(32),
              outIdx: 0,
              value: 1_000_000n,
              secret: scalar(1),
            },
          ],
          outputs: [{ value: 900_000n, root: '22'.repeat(32) }],
        }),
      ).toThrow(LotusUnsupportedNetworkError)
      expect(() =>
        lotusKeyhashDestination(network as 'regtest', lotusXOnlyKey(scalar(1))),
      ).toThrow(LotusUnsupportedNetworkError)
    }
  })

  it('a well-formed mainnet or testnet address is unsupported; a malformed one is malformed', () => {
    // Mainnet type-0 example from addresses.md.
    const mainnet =
      'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx'
    expect(() => lotusAddressRoot('regtest', mainnet)).toThrow(
      LotusUnsupportedNetworkError,
    )
    // The testnet address of the scalar-1 key: the regtest vector's body under the testnet
    // checksum constant (the checksum is the data polymod XOR the prefix's constant).
    const testnet = withPrefix(
      'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u',
      'txpi',
    )
    expect(() => lotusAddressRoot('regtest', testnet)).toThrow(
      LotusUnsupportedNetworkError,
    )
    // Bodies whose checksum does not hold are malformed whatever their prefix.
    expect(() => lotusAddressRoot('regtest', 'txpi1' + 'q'.repeat(61))).toThrow(
      'bad checksum',
    )
    expect(() =>
      lotusAddressRoot(
        'regtest',
        mainnet.slice(0, -1) + (mainnet.endsWith('x') ? 'q' : 'x'),
      ),
    ).toThrow('bad checksum')
  })

  it('the wallet recognizes the commissioned Lotus testnet and regtest registry rows', async () => {
    expect(lotusNetworkOf('lotus-regtest')).toBe('regtest')
    expect(lotusNetworkOf('lotus-testnet')).toBe('testnet')
    for (const chainIdentifier of [
      'xpi-mainnet',
      'xpi-testnet',
      'xpi-regtest',
      'xec-regtest',
      'monad-regtest',
      'lotus-v2-mainnet',
      'evm',
    ]) {
      expect(() => lotusNetworkOf(chainIdentifier)).toThrow(
        LotusUnsupportedNetworkError,
      )
      const indexer = {
        listUnspent: jest.fn(),
        hasHistory: jest.fn(),
        transactionState: jest.fn(),
        broadcast: jest.fn(),
        blockHash: jest.fn(),
      }
      await expect(
        LotusWallet.create({
          chainIdentifier,
          seed: new Uint8Array(32).fill(9),
          indexer,
          storeFor: () => memoryLotusWalletStore(),
          checkpoint: { height: 1, hash: '00'.repeat(32) },
        }),
      ).rejects.toThrow(LotusUnsupportedNetworkError)
      // Refused before anything was read or derived.
      expect(indexer.blockHash).not.toHaveBeenCalled()
    }
  })
  it('refuses a Lotus testnet relabel or wrong Chronik node before opening custody', async () => {
    const blockHash = jest.fn().mockResolvedValue('00'.repeat(32))
    const storeFor = jest.fn()
    const params = {
      chainIdentifier: 'lotus-testnet',
      seed: new Uint8Array(32).fill(9),
      indexer: {
        listUnspent: jest.fn(),
        hasHistory: jest.fn(),
        transactionState: jest.fn(),
        broadcast: jest.fn(),
        blockHash,
      },
      storeFor,
    }
    await expect(
      LotusWallet.create({
        ...params,
        checkpoint: { height: 1, hash: '00'.repeat(32) },
      }),
    ).rejects.toThrow('must match the registry')
    expect(blockHash).not.toHaveBeenCalled()

    // The checkpoint of the testnet before its reset is refused the same way: no copy of the
    // chain's identity outside the registry is accepted.
    await expect(
      LotusWallet.create({
        ...params,
        checkpoint: {
          height: 1,
          hash: '000006ca2b782e0062ce50dc8c17e75fdf523b1ab885e7f6d7529169d8974ea8',
        },
      }),
    ).rejects.toThrow('must match the registry')
    expect(blockHash).not.toHaveBeenCalled()

    await expect(
      LotusWallet.create({
        ...params,
        checkpoint: registryTestnetBlock(1),
      }),
    ).rejects.toThrow('not on the checkpoint chain')
    expect(blockHash).toHaveBeenCalledWith(1)
    expect(storeFor).not.toHaveBeenCalled()
  })

  it('takes the pinned testnet identity from the protocol registry', () => {
    // Block one and genesis are pinned in the legacy block API's display order.
    expect(registryTestnetBlock(1).hash).toBe(
      '000000024ba67bff413d883b6c59bb6239481e55f040c3fe47eab39151bc0868',
    )
    expect(registryTestnetBlock(0).hash).toBe(
      '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
    )
    // The genesis the wallet binds payment codes to is that block in digest (wire) order, the
    // order of the node's Chronik status binding.
    const genesis =
      '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000'
    expect(lotusTestnetGenesis()).toBe(genesis)
    const chain = lotusChain('testnet')
    expect(chain.genesisHash).toBe(genesis)
    expect(chain.identityProbes).toEqual(
      registryRow('lotus-testnet').identity_probes,
    )
    expect(Object.isFrozen(chain)).toBe(true)
    expect(lotusChain('testnet')).toBe(chain)
    // CAIP-2 names the same genesis: its first 16 bytes in display order.
    expect(registryRow('lotus-testnet').caip2).toBe(
      `bip122:${registryTestnetBlock(0).hash.slice(0, 32)}`,
    )
    expect(chain.chainId).toBe(
      registryRow('lotus-testnet').lotus_signing_chain_id,
    )
    expect(chain.address).toBe(LOTUS_TESTNET.address)
    expect(chain.protocolId).toBe('lotus-testnet')
  })

  it('uses a replacement registry genesis and signing ID together', () => {
    const signingId =
      '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b'
    const genesis =
      '14027b3cbe7691fbfdc1630045e31ea2aba4bf592c8ef8c132f390fb00000000'
    const displayGenesis =
      '00000000fb90f332c1f88e2c59bfa4aba21ee3450063c1fdfb9176be3c7b0214'
    const caip2 = `bip122:${genesis.slice(0, 32)}`
    // Use the previous genesis and signing ID to exercise the registry swap without admitting a chain.
    const source = jest.requireActual<{ chains: RegistryRow[] }>(
      '../../../docs/protocol/chains/v1.json',
    )
    jest.doMock('../../../docs/protocol/chains/v1.json', () => ({
      ...source,
      chains: source.chains.map(row => {
        if (row.id !== 'lotus-testnet') return row
        return {
          ...row,
          caip2,
          lotus_signing_chain_id: signingId,
          identity_probes: row.identity_probes.map(probe =>
            probe.kind === 'block-hash' && probe.height === 0
              ? { ...probe, expected: displayGenesis }
              : probe,
          ),
        }
      }),
    }))
    try {
      jest.isolateModules(() => {
        const network =
          jest.requireActual<typeof import('./network')>('./network')
        const chain = jest.requireActual<typeof import('./chain')>('./chain')
        expect(network.lotusChain('testnet')).toMatchObject({
          chainId: signingId,
          genesisHash: genesis,
        })
        expect(chain.lotusWalletChainDescriptor('lotus-testnet')).toMatchObject(
          {
            chainId: signingId,
            genesisHash: genesis,
            caip2,
          },
        )
      })
    } finally {
      jest.dontMock('../../../docs/protocol/chains/v1.json')
    }
  })
})

describe('planLotusSend', () => {
  const coin = (
    value: bigint,
    n: number,
    state: 'unspent' | 'pending' = 'unspent',
  ): LotusCoin => ({
    txid: n.toString(16).padStart(64, '0'),
    outIdx: 0,
    value,
    origin: 'receive',
    state,
    secret: scalar(1),
  })
  /** The network's fee rate: atoms per 1,000 cost units. */
  const rate = {
    relayAtomsPerKcu: 8000n,
    floorAtomsPerKcu: 2000n,
    dustLimitAtoms: 546n,
    height: 200,
  }
  const fee = (inputs: number, outputs: number) =>
    keyhashPaymentFee(inputs, outputs, rate)
  const value = 1_000_000n

  it("prices the standard payment at the network's rate, not by its bytes", () => {
    expect(fee(1, 2)).toBe(7_520n)
    expect(fee(1, 2)).not.toBe(BigInt(keyhashPaymentSize(1, 2)))
    expect(
      keyhashPaymentFee(1, 2, {
        ...rate,
        relayAtomsPerKcu: 16000n,
        floorAtomsPerKcu: 4000n,
      }),
    ).toBe(15_040n)
  })

  it('pays change when the remainder is at least dust', () => {
    const plan = planLotusSend([coin(value + fee(1, 2) + 552n, 1)], value, rate)
    expect(plan).toMatchObject({ fee: fee(1, 2), change: 552n })
  })

  it('sends without change when the coin covers value and the one-output fee exactly', () => {
    const plan = planLotusSend([coin(value + fee(1, 1), 1)], value, rate)
    expect(plan.change).toBeUndefined()
    expect(plan.fee).toBe(fee(1, 1))
  })

  it('gives a remainder below dust to the fee instead of making a dust output', () => {
    const total = value + fee(1, 2) + 552n - 1n
    const plan = planLotusSend([coin(total, 1)], value, rate)
    expect(plan.change).toBeUndefined()
    expect(plan.fee).toBe(total - value)
  })

  it('gathers several coins, largest first, and never a claimed one', () => {
    const plan = planLotusSend(
      [
        coin(400_000n, 1),
        coin(900_000n, 2, 'pending'),
        coin(700_000n, 3),
        coin(300_000n, 4),
      ],
      value,
      rate,
    )
    expect(plan.inputs.map(c => c.value)).toEqual([700_000n, 400_000n])
    const changeCount = plan.changeSplits?.length ?? 0
    expect(changeCount).toBeGreaterThanOrEqual(1)
    expect(plan.fee).toBe(fee(2, 1 + changeCount))
    expect(plan.change).toBe(1_100_000n - value - fee(2, 1 + changeCount))
  })

  it('skips a coin that crosses the native limit and selects a smaller coin at the boundary', () => {
    const amountWithFee = LOTUS_MAX_MONEY - fee(2, 1)
    const large = coin(LOTUS_MAX_MONEY - 20_000n, 1)
    const over = coin(20_001n, 2)
    const fits = coin(20_000n, 3)
    expect(() => planLotusSend([large, over], amountWithFee, rate)).toThrow(
      /Insufficient funds/,
    )
    expect(planLotusSend([large, over, fits], amountWithFee, rate)).toEqual({
      inputs: [large, fits],
      fee: fee(2, 1),
    })
  })

  it('refuses a value below dust and an amount the coins cannot cover', () => {
    expect(() =>
      planLotusSend([coin(10n * value, 1)], 552n - 1n, rate),
    ).toThrow(RangeError)
    expect(() => planLotusSend([coin(value, 1)], value, rate)).toThrow(
      /Insufficient funds/,
    )
    expect(() =>
      planLotusSend([coin(10n * value, 1, 'pending')], value, rate),
    ).toThrow(/Insufficient funds/)
  })
})
