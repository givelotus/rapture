import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from '@frank/cashweb/message-items/registry'
import type {
  ApplicationMessageItem,
  MessageItem,
} from '@frank/cashweb/types/messages'
import { getChainRegistryEntry } from '../../chain/chains-registry'

export const STAMP_OFFER_NETWORK = 'stamp-offer-network'

export function readStampOfferNetwork(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  ) {
    throw new TypeError('Invalid Stamp offer network')
  }
  return value
}

export function isStampOfferNetwork(item: {
  type: string
}): item is ApplicationMessageItem {
  return (
    item.type === 'application' &&
    'itemType' in item &&
    item.itemType === STAMP_OFFER_NETWORK
  )
}

/** Priced game cards whose closed wire frames do not carry their own currency. */
function needsOfferNetwork(item: MessageItem): boolean {
  return item.type === 'dice' || item.type === 'rps' || item.type === 'raffle'
}

export function stampOfferNetworkItem(network: string): ApplicationMessageItem {
  return { type: 'application', itemType: STAMP_OFFER_NETWORK, value: network }
}

/** A paid action must retain its selected network before an attempt can be created. */
export function needsBoundStamp(item: MessageItem): boolean {
  return (
    item.type === 'blackjack-hand' ||
    needsOfferNetwork(item) ||
    (item.type === 'digital-goods' && item.action === 'request')
  )
}

/** Bind a newly authored card before storing it or handing it to the wallet. */
export function withStampOfferNetwork(
  items: MessageItem[],
  stampNetwork: string | undefined,
  escrowNetwork?: string,
): MessageItem[] {
  const table = items.some(
    item => item.type === 'poker' || item.type === 'liars-dice',
  )
  const stamp = items.some(needsOfferNetwork)
  const network = table
    ? stamp
      ? undefined
      : escrowNetwork
    : stamp
      ? stampNetwork
      : undefined
  if (!network || items.some(isStampOfferNetwork)) {
    return items
  }
  return [...items, stampOfferNetworkItem(network)]
}

/** A historical card can use its actual payment network. Missing, ambiguous or conflicting
 * evidence cannot authorize a paid action. */
export function stampOfferNetwork(
  items: readonly MessageItem[],
  observedNetworks: readonly (string | undefined)[] = [],
): string | undefined {
  if (
    items.some(
      item =>
        item.type === 'unsupported' &&
        'itemType' in item &&
        item.itemType === STAMP_OFFER_NETWORK,
    )
  )
    return undefined
  const metadata = items.filter(isStampOfferNetwork)
  const observed = [...new Set(observedNetworks.filter(Boolean))]
  if (observed.length > 1) return undefined
  const stampNetwork = observed[0]
  let network = stampNetwork
  if (metadata.length) {
    const value = metadata[0].value
    if (
      metadata.length !== 1 ||
      typeof value !== 'string' ||
      (stampNetwork && value !== stampNetwork)
    ) {
      return undefined
    }
    network = value
  }
  const chain = network ? getChainRegistryEntry(network) : undefined
  return chain?.id === network && chain?.nativeDecimals != null
    ? chain.id
    : undefined
}

export function initStampOfferNetworkPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities,
): void {
  requirePluginCapabilities(STAMP_OFFER_NETWORK, capabilities)
  registry.registerApplication({
    itemType: STAMP_OFFER_NETWORK,
    read: readStampOfferNetwork,
    encode: network => new TextEncoder().encode(network),
    decode: bytes =>
      readStampOfferNetwork(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      ),
    previewText: () => '',
  })
}
