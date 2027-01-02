import enUs from '../i18n/en-us'
import frFr from '../i18n/fr-fr'
import protocol from '../../../docs/protocol/chains/v1.json'
import { PROTOCOL_CHAINS } from '@frank/wallet/chain/chains-registry'
import { displayTransactionId, transactionExplorerUrl } from './explorer'

const MAINNET_LOTUS_WIRE_TXID =
  '2229f1c2aa4fb4b9d14cf43b2c8ae8ec9a01fdc21b99271caf64806b549f4530'
const MAINNET_LOTUS_DISPLAY_TXID =
  '30459f546b8064af1c27991bc2fd019aece88a2c3bf44cd1b9b44faac2f12922'

describe('transaction explorer links', () => {
  it("opens each network's own explorer, by canonical identifier", () => {
    expect(transactionExplorerUrl('0xabc/def', 'monad-testnet')).toBe(
      'https://testnet.monadscan.com/tx/0xabc%2Fdef',
    )
    expect(transactionExplorerUrl('0x123', 'monad-mainnet')).toBe(
      'https://monadscan.com/tx/0x123',
    )
    expect(transactionExplorerUrl('sig5', 'solana-devnet')).toBe(
      'https://explorer.solana.com/tx/sig5?cluster=devnet',
    )
    expect(transactionExplorerUrl('sig5', 'solana-testnet')).toBe(
      'https://explorer.solana.com/tx/sig5?cluster=testnet',
    )
    expect(transactionExplorerUrl('ab', 'btc-testnet')).toBe(
      'https://mempool.space/testnet/tx/ab',
    )
    expect(transactionExplorerUrl('0x1', 'ethereum-sepolia')).toBe(
      'https://sepolia.etherscan.io/tx/0x1',
    )
    expect(
      transactionExplorerUrl(MAINNET_LOTUS_WIRE_TXID, 'lotus-mainnet'),
    ).toBe(`https://explorer.lotus.net/tx/${MAINNET_LOTUS_DISPLAY_TXID}`)
    expect(
      transactionExplorerUrl(MAINNET_LOTUS_WIRE_TXID, 'lotus-testnet'),
    ).toBe(`https://explorer.lotus.net/tx/${MAINNET_LOTUS_DISPLAY_TXID}`)
  })

  it('reverses 32-byte Lotus wire txids to display order and leaves other chains unchanged', () => {
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, 'lotus-mainnet')).toBe(
      MAINNET_LOTUS_DISPLAY_TXID,
    )
    expect(
      displayTransactionId(
        `0x${MAINNET_LOTUS_WIRE_TXID.toUpperCase()}`,
        'lotus-mainnet',
      ),
    ).toBe(MAINNET_LOTUS_DISPLAY_TXID)
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, 'lotus-testnet')).toBe(
      MAINNET_LOTUS_DISPLAY_TXID,
    )
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, 'lotus-regtest')).toBe(
      MAINNET_LOTUS_DISPLAY_TXID,
    )

    // Non-64-hex values pass through unchanged instead of throwing.
    expect(displayTransactionId('not-a-digest', 'lotus-mainnet')).toBe(
      'not-a-digest',
    )
    expect(displayTransactionId(undefined, 'lotus-mainnet')).toBeUndefined()

    // Non-Lotus chains already use display order.
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, 'monad-mainnet')).toBe(
      MAINNET_LOTUS_WIRE_TXID,
    )
    expect(
      displayTransactionId(`0x${MAINNET_LOTUS_WIRE_TXID}`, 'ethereum-mainnet'),
    ).toBe(`0x${MAINNET_LOTUS_WIRE_TXID}`)
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, 'btc-mainnet')).toBe(
      MAINNET_LOTUS_WIRE_TXID,
    )
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, 'xec-mainnet')).toBe(
      MAINNET_LOTUS_WIRE_TXID,
    )
    expect(displayTransactionId(MAINNET_LOTUS_WIRE_TXID, undefined)).toBe(
      MAINNET_LOTUS_WIRE_TXID,
    )
  })

  it('gives a regtest network no link, never another network explorer', () => {
    expect(transactionExplorerUrl('0x123', 'monad-regtest')).toBeUndefined()
    expect(transactionExplorerUrl('0x123', 'xec-regtest')).toBeUndefined()
    expect(
      transactionExplorerUrl(MAINNET_LOTUS_WIRE_TXID, 'lotus-regtest'),
    ).toBeUndefined()
  })

  it('gives no link for an alias, an unknown network or no network', () => {
    // Network tags and family names are not network keys.
    expect(transactionExplorerUrl('0x123', 'MONT')).toBeUndefined()
    expect(transactionExplorerUrl('0x123', 'monad')).toBeUndefined()
    expect(transactionExplorerUrl('0x123', 'ecash-testnet')).toBeUndefined()
    expect(transactionExplorerUrl('0x123', 'UNKNOWN')).toBeUndefined()
    expect(transactionExplorerUrl('0x123', 'toString')).toBeUndefined()
    expect(transactionExplorerUrl('0x123', undefined)).toBeUndefined()
    expect(transactionExplorerUrl('', 'monad-testnet')).toBeUndefined()
  })

  it('configures explorers only for protocol networks, each with the placeholder', () => {
    const ids = new Set(protocol.chains.map(chain => chain.id))
    for (const [id, entry] of Object.entries(PROTOCOL_CHAINS)) {
      expect(ids.has(id)).toBe(true)
      if (entry.transactionExplorerUrl === undefined) continue
      expect(entry.transactionExplorerUrl).toMatch(
        /^https:\/\/[^{}]+\{transaction\}[^{}]*$/,
      )
      // A regtest chain is a private local network: no public explorer indexes it.
      expect(entry.network).not.toBe('regtest')
    }
  })
})

describe('standard Monad wallet labels', () => {
  it('keeps send and receive available without Lotus branding', () => {
    expect(enUs.SettingPanel.sendMonad).toBe('Send MON')
    expect(enUs.SettingPanel.receiveMonad).toBe('Receive MON')
    expect(frFr.SettingPanel.sendMonad).toBe('Envoyer des MON')
    expect(frFr.SettingPanel.receiveMonad).toBe('Recevoir des MON')
    expect(frFr.sendAddressDialog.enterAmount).toBe(
      'Saisissez le montant ({unit})',
    )
  })
})
