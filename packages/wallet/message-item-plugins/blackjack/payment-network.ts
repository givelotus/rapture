import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from '@frank/cashweb/message-items/registry'
import type {
  ApplicationMessageItem,
  MessageItem,
} from '@frank/cashweb/types/messages'

import {
  readStampOfferNetwork,
  stampOfferNetworkItem,
} from '../stamp-offer-network'

/** Read older Blackjack offers. New offers use the shared Stamp network item. */
export const BLACKJACK_PAYMENT_NETWORK = 'blackjack-payment-network'

export function isBlackjackPaymentNetwork(item: {
  type: string
}): item is ApplicationMessageItem {
  return (
    item.type === 'application' &&
    'itemType' in item &&
    item.itemType === BLACKJACK_PAYMENT_NETWORK
  )
}

export function blackjackItems(
  item: Extract<MessageItem, { type: 'blackjack-hand' }> & {
    paymentNetwork?: string
  },
): MessageItem[] {
  const { paymentNetwork, ...hand } = item
  if (
    !paymentNetwork ||
    (hand.action !== 'challenge' && hand.action !== 'accept')
  )
    return [hand]
  return [hand, stampOfferNetworkItem(paymentNetwork)]
}

export function initBlackjackPaymentNetworkPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities,
): void {
  requirePluginCapabilities(BLACKJACK_PAYMENT_NETWORK, capabilities)
  registry.registerApplication({
    itemType: BLACKJACK_PAYMENT_NETWORK,
    read: readStampOfferNetwork,
    encode: network => new TextEncoder().encode(network),
    decode: bytes =>
      readStampOfferNetwork(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      ),
    previewText: () => '',
  })
}
