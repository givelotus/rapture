import { activeChain } from '@frank/wallet/chain'
import {
  fetchDiscoveredTopics,
  fetchMonadTopicPostsSince,
  fetchMonadTopicPostView,
} from '@frank/wallet/evm-topic-tally-client'
import {
  lotusForumReadChain,
  readLotusForumIndexBinding,
} from '@frank/wallet/lotus/topic-operations'
import { resolveForumRoute } from './forum-route'
import {
  requireRelayForumAlias,
  resolveRelayLotusPaymentNetwork,
} from './relay-wallet-route'

jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    topics: {
      discoverTopics: jest.fn(),
      fetchByTopic: jest.fn(),
      fetchOne: jest.fn(),
    },
  },
  loadMonadChainConfigFromEnv: () => ({
    relayBaseUrl: 'https://relay.example',
  }),
}))
jest.mock('@frank/wallet/evm-topic-tally-client')
jest.mock('@frank/wallet/lotus/topic-operations', () => ({
  ...jest.requireActual('@frank/wallet/lotus/topic-operations'),
  readLotusForumIndexBinding: jest.fn(),
}))
jest.mock('./relay-wallet-route')

function setIndexBinding(chainId: string, genesis: string) {
  const genesisBlock = Buffer.from(genesis, 'hex').reverse().toString('hex')
  jest
    .mocked(requireRelayForumAlias)
    .mockResolvedValue(`bip122:${genesisBlock.slice(0, 32)}`)
  jest.mocked(readLotusForumIndexBinding).mockResolvedValue({
    binding: { chainId, genesis, profileId: '00'.repeat(32) },
    genesisBlock,
  })
}

it('uses the relay-advertised Lotus network for all three public reads without opening a wallet', async () => {
  jest
    .mocked(resolveRelayLotusPaymentNetwork)
    .mockResolvedValue('lotus-testnet')
  const chain = lotusForumReadChain('testnet')
  setIndexBinding(chain.chainId, chain.genesisHash)
  const forum = await resolveForumRoute()
  expect(forum.lotus).toBe(true)
  expect(forum.historical).toBe(false)
  const params = {
    relayBaseUrl: 'https://relay.example',
    policy: {
      network: 'lotus-testnet',
      lotusChain: expect.objectContaining({
        hash: { kind: 'blake3-tagged', tagPrefix: 'Lotus/' },
      }),
    },
  }
  await forum.topics.discoverTopics()
  await forum.topics.fetchByTopic({ topic: 'general', sinceMs: 1000 })
  await forum.topics.fetchOne('digest')
  expect(fetchDiscoveredTopics).toHaveBeenCalledWith(params)
  expect(fetchMonadTopicPostsSince).toHaveBeenCalledWith({
    ...params,
    topic: 'general',
    sinceMs: 1000,
  })
  expect(fetchMonadTopicPostView).toHaveBeenCalledWith({
    ...params,
    payloadHashHex: 'digest',
  })
  expect(resolveRelayLotusPaymentNetwork).toHaveBeenCalledWith(
    'https://relay.example',
    {
      requireDiscovery: true,
    },
  )
  expect(activeChain.topics.discoverTopics).not.toHaveBeenCalled()
})

it('keeps the messaging-chain forum on a relay that offers no Lotus route', async () => {
  jest.mocked(resolveRelayLotusPaymentNetwork).mockResolvedValue(undefined)
  expect(await resolveForumRoute()).toEqual({
    lotus: false,
    historical: false,
    topics: activeChain.topics,
  })
})

it('puts the verified previous testnet in read-only mode and rejects any other relay identity', async () => {
  jest
    .mocked(resolveRelayLotusPaymentNetwork)
    .mockResolvedValue('lotus-testnet')
  setIndexBinding(
    '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
    '14027b3cbe7691fbfdc1630045e31ea2aba4bf592c8ef8c132f390fb00000000',
  )
  expect(await resolveForumRoute()).toMatchObject({
    lotus: true,
    historical: true,
  })
  setIndexBinding('52'.repeat(32), '12'.repeat(32))
  await expect(resolveForumRoute()).rejects.toThrow(
    'did not confirm the Lotus testnet',
  )
})

it('fails on interrupted discovery without selecting a different forum', async () => {
  jest
    .mocked(resolveRelayLotusPaymentNetwork)
    .mockRejectedValue(new Error('relay unreachable'))
  await expect(resolveForumRoute()).rejects.toThrow('relay unreachable')
})
