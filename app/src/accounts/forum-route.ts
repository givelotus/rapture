import {
  loadMonadChainConfigFromEnv,
  type TopicBroadcastClient,
} from '@frank/wallet/chain'
import { getRelayClient } from '../composables/useRelayClient'
import {
  fetchDiscoveredTopics,
  fetchMonadTopicPostsSince as fetchForumPostsSince,
  fetchMonadTopicPostView as fetchForumPostView,
} from '@frank/wallet/evm-topic-tally-client'
import {
  lotusForumMainnetBinding,
  lotusForumReadChain,
  lotusForumTestnetBinding,
  readLotusForumIndexBinding,
} from '@frank/wallet/lotus/topic-operations'
import {
  requireRelayForumAlias,
  resolveRelayLotusPaymentNetwork,
} from './relay-wallet-route'

async function readLotusProfile(
  relayBaseUrl: string,
  network: 'lotus-mainnet' | 'lotus-testnet',
) {
  const origin = relayBaseUrl.replace(/\/+$/, '')
  const [advertisedAlias, indexBinding] = await Promise.all([
    requireRelayForumAlias(relayBaseUrl, network),
    readLotusForumIndexBinding(`${origin}/api/v1/chain-rpc/${network}/chronik`),
  ])
  return network === 'lotus-mainnet'
    ? lotusForumMainnetBinding({ advertisedAlias, ...indexBinding })
    : lotusForumTestnetBinding({ advertisedAlias, ...indexBinding })
}

/** The relay's payment discovery selects the same forum network for reading and posting. */
export async function resolveForumRoute() {
  const relayBaseUrl =
    typeof loadMonadChainConfigFromEnv === 'function'
      ? loadMonadChainConfigFromEnv().relayBaseUrl
      : undefined
  const network =
    relayBaseUrl &&
    (await resolveRelayLotusPaymentNetwork(relayBaseUrl, {
      requireDiscovery: true,
    }))
  if (!relayBaseUrl || !network) {
    return {
      lotus: false,
      historical: false,
      topics: getRelayClient().topics,
    } as const
  }

  const { chain, historical } =
    network === 'lotus-mainnet' || network === 'lotus-testnet'
      ? await readLotusProfile(relayBaseUrl, network)
      : { chain: lotusForumReadChain('regtest'), historical: false }
  const options = { relayBaseUrl, policy: { network, lotusChain: chain } }
  const topics: Pick<
    TopicBroadcastClient,
    'discoverTopics' | 'fetchByTopic' | 'fetchOne'
  > = {
    discoverTopics: () => fetchDiscoveredTopics(options),
    fetchByTopic: ({ topic, sinceMs }) =>
      fetchForumPostsSince({ ...options, topic, sinceMs }),
    fetchOne: payloadHashHex =>
      fetchForumPostView({ ...options, payloadHashHex }),
  }
  return { lotus: true, historical, network, relayBaseUrl, topics } as const
}
