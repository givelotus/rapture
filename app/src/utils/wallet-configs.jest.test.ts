import { PROTOCOL_CHAINS } from '@frank/wallet/chain/chains-registry'
import {
  buildWalletConfigs,
  getWalletNetworkLabel,
  MAIN_WALLET_ID,
  WALLET_CONFIGS,
} from './wallet-configs'
import { walletNetworkMetadata } from './wallet-support'

it('preserves established wallet row order and covers each network setting kind once', () => {
  const ids = WALLET_CONFIGS.map(row => row.id)
  expect(ids).toEqual([
    'monad',
    'bitcoin',
    'bitcoincash',
    'dogecoin',
    'ecash',
    'solana',
    'tempo',
    'ethereum',
    'hyperliquid',
    'litecoin',
    'bnb',
    'polygon',
    'base',
    'arbitrum',
  ])
  expect(new Set(ids).size).toBe(ids.length)
  // Lotus v2 is selected separately as the deployment’s base network.
  expect(new Set(ids)).toEqual(
    new Set(
      Object.values(PROTOCOL_CHAINS)
        .filter(entry => entry.network !== 'regtest' && entry.kind !== 'lotus')
        .map(entry => entry.kind),
    ),
  )
  expect(ids).not.toContain('lotus')
  expect(MAIN_WALLET_ID).toBe('monad')
  expect(WALLET_CONFIGS.filter(row => row.isMain).map(row => row.id)).toEqual([
    'monad',
  ])
})

it('retains real metadata consumers across EVM, Solana and UTXO wallet rows', () => {
  const metadata = WALLET_CONFIGS.map(row =>
    walletNetworkMetadata(row.id, true, 'monad-testnet'),
  )
  expect(metadata.every(entry => entry !== undefined)).toBe(true)
  expect(new Set(metadata.map(entry => entry?.family))).toEqual(
    new Set(['evm', 'solana', 'bitcoin']),
  )
  for (const [index, row] of WALLET_CONFIGS.entries()) {
    expect(metadata[index]?.kind).toBe(row.id)
  }
})

it('shows the canonical Lotus testnet name for its deployed base-wallet row', () => {
  const [row] = buildWalletConfigs(PROTOCOL_CHAINS['lotus-v2-testnet'])
  expect(row.id).toBe('lotus-v2-testnet')
  expect(getWalletNetworkLabel(row, true, key => key)).toBe('Lotus Testnet')
})

it.each([
  ['bitcoin', false, 'walletPanel.bitcoin'],
  ['bitcoin', true, 'walletPanel.bitcoinTestnet'],
  ['ethereum', true, 'walletPanel.ethereumTestnet'],
  ['solana', true, 'Solana Devnet'],
] as const)(
  'retains the %s caption with testnet mode %s',
  (id, testnet, caption) => {
    const row = buildWalletConfigs().find(wallet => wallet.id === id)
    if (!row) throw new Error(`Missing wallet row: ${id}`)
    expect(getWalletNetworkLabel(row, testnet, key => key)).toBe(caption)
  },
)
