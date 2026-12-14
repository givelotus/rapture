import {
  activeChain,
  loadMonadChainConfigFromEnv,
} from '@frank/wallet/chain'
import {
  fetchDiscoveredTopics,
  fetchMonadTopicPostsSince as fetchForumPostsSince,
  fetchMonadTopicPostView as fetchForumPostView,
} from '@frank/wallet/evm-topic-tally-client'
import { lotusForumReadChain } from '@frank/wallet/lotus/topic-operations'
import { resolveRelayLotusPaymentNetwork } from './relay-wallet-route'

/** The relay's payment discovery selects the same forum network for reading and posting. */
export async function resolveForumRoute() {
  const relayBaseUrl = typeof loadMonadChainConfigFromEnv === 'function'
    ? loadMonadChainConfigFromEnv().relayBaseUrl
    : undefined
  const network = relayBaseUrl && await resolveRelayLotusPaymentNetwork(relayBaseUrl, {
    requireDiscovery: true,
  })
  if (!relayBaseUrl || !network) {
    return { lotus: false, topics: activeChain.topics } as const
  }

  const chain = lotusForumReadChain(network === 'lotus-testnet' ? 'testnet' : 'regtest')
  const options = { relayBaseUrl, policy: { network, lotusChain: chain } }
  const topics: Pick<typeof activeChain.topics, 'discoverTopics' | 'fetchByTopic' | 'fetchOne'> = {
    discoverTopics: () => fetchDiscoveredTopics(options),
    fetchByTopic: ({ topic, sinceMs }) =>
      fetchForumPostsSince({ ...options, topic, sinceMs }),
    fetchOne: payloadHashHex => fetchForumPostView({ ...options, payloadHashHex }),
  }
  return { lotus: true, network, relayBaseUrl, topics } as const
}
