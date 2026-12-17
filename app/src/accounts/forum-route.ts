import { activeChain, loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
import {
  fetchDiscoveredTopics,
  fetchMonadTopicPostsSince as fetchForumPostsSince,
  fetchMonadTopicPostView as fetchForumPostView,
} from '@frank/wallet/evm-topic-tally-client'
import {
  lotusForumReadChain,
  lotusForumTestnetBinding,
  readLotusForumIndexBinding,
} from '@frank/wallet/lotus/topic-operations'
import {
  requireRelayForumAlias,
  resolveRelayLotusPaymentNetwork,
} from './relay-wallet-route'

async function readTestnetProfile(relayBaseUrl: string) {
  const origin = relayBaseUrl.replace(/\/+$/, '')
  const [advertisedAlias, indexBinding] = await Promise.all([
    requireRelayForumAlias(relayBaseUrl),
    readLotusForumIndexBinding(
      `${origin}/api/v1/chain-rpc/lotus-testnet/chronik`,
    ),
  ])
  return lotusForumTestnetBinding({ advertisedAlias, ...indexBinding })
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
      topics: activeChain.topics,
    } as const
  }

  const { chain, historical } =
    network === 'lotus-testnet'
      ? await readTestnetProfile(relayBaseUrl)
      : { chain: lotusForumReadChain('regtest'), historical: false }
  const options = { relayBaseUrl, policy: { network, lotusChain: chain } }
  const topics: Pick<
    typeof activeChain.topics,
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
