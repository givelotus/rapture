import type { MessageItem } from '@frank/cashweb/types/messages'
import {
  registryWith,
  standaloneDecodeContext,
} from '../shared/plugin-contract.testutil'
import {
  initStampOfferNetworkPlugin,
  STAMP_OFFER_NETWORK,
  stampOfferNetwork,
  withStampOfferNetwork,
} from './index'

it('binds all priced game frames through the same authenticated application item', () => {
  const registry = registryWith(
    STAMP_OFFER_NETWORK,
    initStampOfferNetworkPlugin,
  )
  const types = ['dice', 'rps', 'raffle', 'poker', 'liars-dice'] as const
  for (const type of types) {
    const game = { type } as MessageItem
    const table = type === 'poker' || type === 'liars-dice'
    const network = table ? 'monad-testnet' : 'lotus-testnet'
    const [original, metadata] = withStampOfferNetwork(
      [game],
      'lotus-testnet',
      'monad-testnet',
    )
    expect(original).toBe(game)
    const decoded = registry.decodeItem(
      STAMP_OFFER_NETWORK,
      registry.encodeItem(metadata).bytes,
      standaloneDecodeContext(),
    )
    if (decoded.kind !== 'item')
      throw new Error('Payment network was not decoded')
    expect(stampOfferNetwork([original, decoded.item])).toBe(network)
    expect(
      stampOfferNetwork(
        [original, decoded.item],
        [table ? 'lotus-testnet' : 'monad-testnet'],
      ),
    ).toBeUndefined()
    expect(
      stampOfferNetwork([original, decoded.item, decoded.item]),
    ).toBeUndefined()
  }
  expect(
    stampOfferNetwork([], ['lotus-testnet', 'monad-testnet']),
  ).toBeUndefined()
  expect(stampOfferNetwork([], ['ecash-testnet'])).toBeUndefined()
  expect(stampOfferNetwork([], ['lotus-testnet'])).toBe('lotus-testnet')
})
