import { DirectoryManager } from '../src/directory-manager'
import * as monadIdentity from '@frank/wallet/evm-identity'
import * as pubkeyIdentity from '@frank/wallet/pubkey-identity'
import * as usernameClient from '@frank/cashweb/relay/username-client'

jest.mock('@frank/wallet/evm-identity', () => ({
  fetchMonadProfile: jest.fn(),
}))

jest.mock('@frank/wallet/pubkey-identity', () => ({
  ...jest.requireActual('@frank/wallet/pubkey-identity'),
  fetchPubkeyProfile: jest.fn(),
}))

jest.mock('@frank/cashweb/relay/username-client', () => ({
  ...jest.requireActual('@frank/cashweb/relay/username-client'),
  usernamesOfSubjects: jest.fn(),
  usernamesOfAddresses: jest.fn(),
}))

describe('DirectoryManager.lookupPeer pubkey-native lookups', () => {
  const SUBJECT =
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
  const ADDRESS = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('uses fetchPubkeyProfile and usernamesOfSubjects when directory returns a 66-hex subject', async () => {
    const mockDirectory = {
      network: 'monad-testnet',
      homeEndpoint: 'https://relay.example.com/',
      peerCurrent: jest.fn().mockResolvedValue({ subject: SUBJECT }),
      close: jest.fn(),
    } as any

    ;(pubkeyIdentity.fetchPubkeyProfile as jest.Mock).mockResolvedValueOnce({
      name: 'Alice',
      bio: 'Hello',
      bot: false,
    })
    ;(usernameClient.usernamesOfSubjects as jest.Mock).mockResolvedValueOnce([
      { username: 'alice', address: ADDRESS, subject: SUBJECT },
    ])

    const manager = new DirectoryManager(
      mockDirectory,
      'https://relay.example.com',
    )
    const info = await manager.lookupPeer(ADDRESS)

    expect(mockDirectory.peerCurrent).toHaveBeenCalledWith({
      address: ADDRESS,
    })
    expect(pubkeyIdentity.fetchPubkeyProfile).toHaveBeenCalledWith({
      relayBaseUrl: 'https://relay.example.com',
      subject: SUBJECT,
      address: { raw: '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf' },
    })
    expect(usernameClient.usernamesOfSubjects).toHaveBeenCalledWith({
      relayBaseUrl: 'https://relay.example.com',
      subjects: [SUBJECT],
    })
    expect(monadIdentity.fetchMonadProfile).not.toHaveBeenCalled()
    expect(usernameClient.usernamesOfAddresses).not.toHaveBeenCalled()
    expect(info).toMatchObject({
      address: ADDRESS,
      subject: SUBJECT,
      displayName: 'Alice',
      bio: 'Hello',
      isBot: false,
      username: 'alice',
    })
  })

  it('accepts a 66-hex compressed pubkey directly in lookupPeer', async () => {
    const mockDirectory = {
      network: 'monad-testnet',
      homeEndpoint: 'https://relay.example.com/',
      peerCurrent: jest.fn().mockResolvedValue({ subject: SUBJECT }),
      close: jest.fn(),
    } as any

    ;(pubkeyIdentity.fetchPubkeyProfile as jest.Mock).mockResolvedValueOnce({
      name: 'Alice',
      bot: false,
    })
    ;(usernameClient.usernamesOfSubjects as jest.Mock).mockResolvedValueOnce([
      { username: 'alice', address: ADDRESS, subject: SUBJECT },
    ])

    const manager = new DirectoryManager(
      mockDirectory,
      'https://relay.example.com',
    )
    const info = await manager.lookupPeer(SUBJECT.toUpperCase())

    expect(mockDirectory.peerCurrent).toHaveBeenCalledWith({
      subject: SUBJECT,
    })
    expect(info).toMatchObject({
      address: ADDRESS,
      subject: SUBJECT,
      username: 'alice',
    })
  })
})
