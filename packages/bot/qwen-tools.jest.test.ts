import { identityLotusAddress } from '@frank/wallet/lotus/network'
import { createQwenToolExecutor } from './qwen-tools'
import type { QwenFetch } from './qwen-pricing'

const VALID_TXID = 'a'.repeat(64)
const VALID_MAINNET_ADDRESS = identityLotusAddress(
  Uint8Array.from([0x02, ...Array(32).fill(0x11)]),
  'lotus-mainnet',
)

describe('createQwenToolExecutor', () => {
  it('looks up a Lotus transaction by 64-hex txid and rejects malformed inputs', async () => {
    const calls: string[] = []
    const mockFetch: QwenFetch = async input => {
      const url = String(input)
      calls.push(url)
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              block_height: 1234,
              block_id: 'b'.repeat(64),
              inputs: [{}, {}],
              outputs: [{ value_atoms: '1500000' }, { value_atoms: '500000' }],
              fee_atoms: '1000',
            },
          }),
      }
    }
    const exec = createQwenToolExecutor({
      explorerBaseUrl: 'https://explorer.lotus.net',
      relayBaseUrl: 'https://relay.rapture.im',
      fetch: mockFetch,
    })

    const result = JSON.parse(
      await exec({
        id: 'call_1',
        type: 'function',
        function: {
          name: 'lookup_lotus_tx',
          arguments: JSON.stringify({ txid: VALID_TXID.toUpperCase() }),
        },
      }),
    )
    expect(calls).toEqual([
      `https://explorer.lotus.net/api/v1/explorer/transactions/by-id/${VALID_TXID}`,
    ])
    expect(result).toMatchObject({
      ok: true,
      txid: VALID_TXID,
      blockHeight: 1234,
      inputCount: 2,
      outputCount: 2,
      totalOutputXpi: '2 XPI',
      feeXpi: '0.001 XPI',
    })

    const invalid = JSON.parse(
      await exec({
        id: 'call_2',
        type: 'function',
        function: {
          name: 'lookup_lotus_tx',
          arguments: JSON.stringify({ txid: '../../etc/passwd' }),
        },
      }),
    )
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toMatch(/Invalid txid/)
  })

  it('looks up a Lotus address via decoded branch root and rejects invalid addresses', async () => {
    const requests: Array<{ url: string; method?: string; body?: string }> = []
    const mockFetch: QwenFetch = async (input, init) => {
      requests.push({
        url: String(input),
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      })
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              outputs: [
                { value_atoms: '3000000', spent: false },
                { value_atoms: '1000000', spent: true },
              ],
            },
          }),
      }
    }
    const exec = createQwenToolExecutor({
      explorerBaseUrl: 'https://explorer.lotus.net',
      relayBaseUrl: 'https://relay.rapture.im',
      fetch: mockFetch,
    })

    const result = JSON.parse(
      await exec({
        id: 'call_addr',
        type: 'function',
        function: {
          name: 'lookup_lotus_address',
          arguments: JSON.stringify({ address: VALID_MAINNET_ADDRESS }),
        },
      }),
    )
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe(
      'https://explorer.lotus.net/api/v1/explorer/branches/outputs',
    )
    expect(requests[0].method).toBe('POST')
    const posted = JSON.parse(requests[0].body!)
    expect(posted.any_branch).toHaveLength(1)
    expect(posted.any_branch[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(result).toMatchObject({
      ok: true,
      address: VALID_MAINNET_ADDRESS,
      network: 'mainnet',
      outputCount: 2,
      unspentOutputCount: 1,
      unspentBalance: '3 XPI',
      totalSeenValue: '4 XPI',
    })

    const invalid = JSON.parse(
      await exec({
        id: 'call_bad',
        type: 'function',
        function: {
          name: 'lookup_lotus_address',
          arguments: JSON.stringify({ address: 'not-a-lotus-address' }),
        },
      }),
    )
    expect(invalid.ok).toBe(false)
  })

  it('fetches Lotus network summary from status, stats, and price endpoints', async () => {
    const mockFetch: QwenFetch = async input => {
      const url = String(input)
      if (url.endsWith('/status')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ready: true,
              indexed_anchor: { height: '42000', block_id: 'c'.repeat(64) },
            }),
        }
      }
      if (url.endsWith('/stats')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ data: { hashrate_hs: '987654321' } }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: { avu_per_xpi: '0.25', usd_per_xpi: '0.02' },
          }),
      }
    }
    const exec = createQwenToolExecutor({
      explorerBaseUrl: 'https://explorer.lotus.net',
      relayBaseUrl: 'https://relay.rapture.im',
      fetch: mockFetch,
    })

    const result = JSON.parse(
      await exec({
        id: 'call_net',
        type: 'function',
        function: { name: 'lotus_network_summary', arguments: '{}' },
      }),
    )
    expect(result).toEqual({
      ok: true,
      ready: true,
      tipHeight: '42000',
      tipBlockHash: 'c'.repeat(64),
      hashrateHs: '987654321',
      avuPerXpi: '0.25',
      usdPerXpi: '0.02',
    })
  })

  it('looks up a Rapture user by username, strips @, enriches from lookupPeer, and blocks bad handles', async () => {
    const mockFetch: QwenFetch = async input => {
      expect(String(input)).toBe(
        'https://relay.rapture.im/api/v1/directory/user/alice',
      )
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            username: 'alice',
            address: '0x1C5A77d9FA7eF466951B2F01F724BCa3A5820b63',
            lotusAddress: VALID_MAINNET_ADDRESS,
          }),
      }
    }
    const exec = createQwenToolExecutor({
      explorerBaseUrl: 'https://explorer.lotus.net',
      relayBaseUrl: 'https://relay.rapture.im',
      fetch: mockFetch,
      lookupPeer: async () => ({
        address: '0x1C5A77d9FA7eF466951B2F01F724BCa3A5820b63',
        subject: '02' + '11'.repeat(32),
        pubKey: new Uint8Array(33),
        displayName: 'Alice',
        bio: 'Builder on Rapture',
      }),
    })

    const result = JSON.parse(
      await exec({
        id: 'call_user',
        type: 'function',
        function: {
          name: 'lookup_rapture_user',
          arguments: JSON.stringify({ username: '@Alice' }),
        },
      }),
    )
    expect(result).toEqual({
      ok: true,
      username: 'alice',
      displayName: 'Alice',
      bio: 'Builder on Rapture',
      address: '0x1C5A77d9FA7eF466951B2F01F724BCa3A5820b63',
      lotusAddress: VALID_MAINNET_ADDRESS,
    })

    const badHandle = JSON.parse(
      await exec({
        id: 'call_bad_user',
        type: 'function',
        function: {
          name: 'lookup_rapture_user',
          arguments: JSON.stringify({ username: '../admin' }),
        },
      }),
    )
    expect(badHandle.ok).toBe(false)
    expect(badHandle.error).toMatch(/Invalid username/)
  })
})
