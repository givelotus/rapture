import { activeChain } from '@frank/wallet/chain'
import {
  fetchDiscoveredTopics,
  fetchMonadTopicPostsSince,
  fetchMonadTopicPostView,
} from '@frank/wallet/evm-topic-tally-client'
import { resolveForumRoute } from './forum-route'
import { resolveRelayLotusPaymentNetwork } from './relay-wallet-route'

jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    topics: { discoverTopics: jest.fn(), fetchByTopic: jest.fn(), fetchOne: jest.fn() },
  },
  loadMonadChainConfigFromEnv: () => ({ relayBaseUrl: 'https://relay.example' }),
}))
jest.mock('@frank/wallet/evm-topic-tally-client')
jest.mock('./relay-wallet-route')

it('uses the relay-advertised Lotus network for all three public reads without opening a wallet', async () => {
  jest.mocked(resolveRelayLotusPaymentNetwork).mockResolvedValue('lotus-testnet')
  const forum = await resolveForumRoute()
  expect(forum.lotus).toBe(true)
  const params = {
    relayBaseUrl: 'https://relay.example',
    policy: {
      network: 'lotus-testnet',
      lotusChain: expect.objectContaining({ hash: { kind: 'blake3-tagged', tagPrefix: 'Lotus/' } }),
    },
  }
  await forum.topics.discoverTopics()
  await forum.topics.fetchByTopic({ topic: 'general', sinceMs: 1000 })
  await forum.topics.fetchOne('digest')
  expect(fetchDiscoveredTopics).toHaveBeenCalledWith(params)
  expect(fetchMonadTopicPostsSince).toHaveBeenCalledWith({ ...params, topic: 'general', sinceMs: 1000 })
  expect(fetchMonadTopicPostView).toHaveBeenCalledWith({ ...params, payloadHashHex: 'digest' })
  expect(resolveRelayLotusPaymentNetwork).toHaveBeenCalledWith('https://relay.example', {
    requireDiscovery: true,
  })
  expect(activeChain.topics.discoverTopics).not.toHaveBeenCalled()
})

it('keeps the messaging-chain forum on a relay that offers no Lotus route', async () => {
  jest.mocked(resolveRelayLotusPaymentNetwork).mockResolvedValue(undefined)
  expect(await resolveForumRoute()).toEqual({ lotus: false, topics: activeChain.topics })
})

it('fails on interrupted discovery without selecting a different forum', async () => {
  jest.mocked(resolveRelayLotusPaymentNetwork).mockRejectedValue(new Error('relay unreachable'))
  await expect(resolveForumRoute()).rejects.toThrow('relay unreachable')
})
