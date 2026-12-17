import {
  encodeBlackjackHandItem,
  encodeBlackjackHandV3Item,
  fromHex,
} from '@frank/codec'

import {
  BLACKJACK_HAND_V3_ITEMS,
  blackjackHandV3Corpus,
} from '../../../frank-codec/fixtures/blackjack-hand-v3'
import { handPreviewText, soleHandItem } from '../blackjack/hand'
import {
  blackjackItems,
  BLACKJACK_PAYMENT_NETWORK,
} from '../blackjack/payment-network'
import {
  STAMP_OFFER_NETWORK,
  initStampOfferNetworkPlugin,
} from '../stamp-offer-network'
import { MessageItemDecodeError } from '@frank/cashweb/message-items/registry'
import {
  standaloneDecodeContext,
  describePluginContract,
  registryWith,
} from '../shared/plugin-contract.testutil'
import { initBlackjackHandPlugin } from './plugin'

const PREVIEWS: Record<string, string> = {
  challenge: 'Blackjack challenge',
  accept: 'Blackjack challenge accepted',
  bet: 'Placed a blackjack bet',
  deal: 'Blackjack hand dealt',
  hit: 'Hit',
  stand: 'Stood',
  double: 'Doubled down',
  card: 'Blackjack card dealt',
  reveal: 'Blackjack hand resolved',
  refund: 'Blackjack bet refunded',
}

describePluginContract({
  type: 'blackjack-hand',
  init: initBlackjackHandPlugin,
  samples: BLACKJACK_HAND_V3_ITEMS.map(({ item }) => ({
    item,
    preview: PREVIEWS[item.action],
  })),
})

describe('blackjack-hand wire bytes', () => {
  const registry = registryWith('blackjack-hand', initBlackjackHandPlugin)

  it('carries the offer currency without changing the existing offer bytes', () => {
    const metadata = registryWith(
      STAMP_OFFER_NETWORK,
      initStampOfferNetworkPlugin,
    )
    const original = BLACKJACK_HAND_V3_ITEMS[0].item
    const [offer, currency] = blackjackItems({
      ...original,
      paymentNetwork: 'lotus-testnet',
    })
    expect(registry.encodeItem(offer).bytes).toEqual(
      encodeBlackjackHandV3Item(original),
    )
    const decoded = metadata.decodeItem(
      STAMP_OFFER_NETWORK,
      metadata.encodeItem(currency).bytes,
      standaloneDecodeContext(),
    )
    if (decoded.kind !== 'item')
      throw new Error('Payment network was not decoded')
    expect(soleHandItem([offer, decoded.item])).toMatchObject({
      paymentNetwork: 'lotus-testnet',
    })
    const older = {
      type: 'application',
      itemType: BLACKJACK_PAYMENT_NETWORK,
      value: 'lotus-testnet',
    }
    expect(soleHandItem([offer, older])?.paymentNetwork).toBe('lotus-testnet')
    expect(soleHandItem([offer, decoded.item, older])).toBeUndefined()
    const malformed = { type: 'unsupported', itemType: STAMP_OFFER_NETWORK }
    expect(soleHandItem([offer, malformed])).toBeUndefined()
    expect(soleHandItem([offer, decoded.item, decoded.item])).toBeUndefined()
  })

  it('covers every hand action', () => {
    expect(
      new Set(BLACKJACK_HAND_V3_ITEMS.map(({ item }) => item.action)),
    ).toEqual(new Set(Object.keys(PREVIEWS)))
  })

  it('are the bytes the canonical path writes today, with the shared preview and thread key', () => {
    for (const { item } of BLACKJACK_HAND_V3_ITEMS) {
      expect(registry.encodeItem(item).bytes).toEqual(
        encodeBlackjackHandV3Item(item),
      )
      expect(registry.previewText(item)).toBe(handPreviewText(item))
      expect(registry.get('blackjack-hand')!.threadKey!(item)).toBe(item.gameId)
    }
  })

  it('carries the table limits of a dealer offer, and reads an offer that names no minimum as it is', () => {
    const decode = (id: string) => {
      const { item } = BLACKJACK_HAND_V3_ITEMS.find(sample => sample.id === id)!
      const decoded = registry.decodeItem(
        'blackjack-hand',
        registry.encodeItem(item).bytes,
        standaloneDecodeContext(),
      )
      if (decoded.kind !== 'item') throw new Error('not decoded as an item')
      return decoded.item
    }
    expect(decode('challenge-as-dealer')).toMatchObject({
      maxBetWei: '1000000000000000000',
      minBetWei: '10000000000000000',
    })
    expect(decode('challenge-as-dealer-without-min')).not.toHaveProperty(
      'minBetWei',
    )
    expect(decode('accept-without-min')).not.toHaveProperty('minBetWei')
  })

  it('reports an offer with malformed limits as a malformed item, never as a hand', () => {
    const frames = blackjackHandV3Corpus().frames
    for (const id of [
      'reject-challenge-dealer-min-above-max',
      'reject-challenge-dealer-zero-min',
      'reject-challenge-dealer-text-min',
      'reject-accept-min-above-max',
    ]) {
      const frame = frames.find(f => f.id === id)!
      expect(() =>
        registry.decodeItem(
          'blackjack-hand',
          fromHex(frame.frameHex),
          standaloneDecodeContext(),
        ),
      ).toThrow(MessageItemDecodeError)
    }
  })

  it('rejects a schema-2 hand frame', () => {
    const schema2 = encodeBlackjackHandItem({
      type: 'blackjack-hand',
      gameId: '0'.repeat(32),
      action: 'hit',
    })
    expect(() =>
      registry.decodeItem('blackjack-hand', schema2, standaloneDecodeContext()),
    ).toThrow(MessageItemDecodeError)
  })
})
