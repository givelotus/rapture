import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from '@frank/cashweb/message-items/registry'
import type {
  ApplicationMessageItem,
  MessageItem,
} from '@frank/cashweb/types/messages'

export const BLACKJACK_PAYMENT_NETWORK = 'blackjack-payment-network'

/** Carries the currency of an unpaid offer in a generic application item. The
 * closed blackjack frame stays readable by clients that do not know this item. */
export function blackjackPaymentNetwork(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  )
    throw new TypeError('Invalid blackjack payment network')
  return value
}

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
  return [
    hand,
    {
      type: 'application',
      itemType: BLACKJACK_PAYMENT_NETWORK,
      value: paymentNetwork,
    },
  ]
}

export function initBlackjackPaymentNetworkPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities,
): void {
  requirePluginCapabilities(BLACKJACK_PAYMENT_NETWORK, capabilities)
  registry.registerApplication({
    itemType: BLACKJACK_PAYMENT_NETWORK,
    read: blackjackPaymentNetwork,
    encode: network => new TextEncoder().encode(network),
    decode: bytes =>
      blackjackPaymentNetwork(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      ),
    previewText: () => '',
  })
}
