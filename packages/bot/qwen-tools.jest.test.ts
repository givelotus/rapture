import { identityLotusAddress } from '@frank/wallet/lotus/network'
import { MAX_TOOL_RESPONSE_BYTES, createQwenToolExecutor } from './qwen-tools'
import type { QwenFetch } from './qwen-pricing'

const VALID_TXID = 'a'.repeat(64)
const VALID_MAINNET_ADDRESS = identityLotusAddress(
  Uint8Array.from([0x02, ...Array(32).fill(0x11)]),
  'lotus-mainnet',
)

describe('createQwenToolExecutor', () => {
  it('looks up a Lotus transaction matching live chronik-proto decodeTxDetail schema and rejects malformed inputs', async () => {
    const calls: string[] = []
    const mockFetch: QwenFetch = async input => {
      const url = String(input)
      calls.push(url)
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            api_version: '1',
            data: {
              txid: VALID_TXID,
              txhash: 'd'.repeat(64),
              location: {
                block_id: 'b'.repeat(64),
                height: '1234',
                tx_index: '3',
              },
              status: 'confirmed',
              confirmations: '18',
              input_count: '2',
              output_count: '3',
              wire_size: '412',
              finality: 'confirmed',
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
    expect(result).toEqual({
      ok: true,
      txid: VALID_TXID,
      status: 'confirmed',
      finality: 'confirmed',
      confirmations: '18',
      blockHeight: '1234',
      blockHash: 'b'.repeat(64),
      txIndex: '3',
      inputCount: '2',
      outputCount: '3',
      wireSizeBytes: '412',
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

  it('looks up a Lotus address unwrapping item.record, spend/unconfirmed_spend, is_burn, unconfirmed_items, and exhausted', async () => {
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
            api_version: '1',
            data: {
              items: [
                {
                  record: {
                    txid: '1'.repeat(64),
                    out_idx: '0',
                    value: '3000000',
                    is_burn: false,
                    spend: null,
                  },
                  matching_positions: ['0'],
                },
                {
                  record: {
                    txid: '2'.repeat(64),
                    out_idx: '1',
                    value: '1000000',
                    is_burn: false,
                    spend: { txid: '3'.repeat(64), input_idx: '0' },
                  },
                  matching_positions: ['0'],
                },
                {
                  record: {
                    txid: '4'.repeat(64),
                    out_idx: '0',
                    value: '500000',
                    is_burn: false,
                    spend: null,
                    unconfirmed_spend: { txid: '5'.repeat(64) },
                  },
                  matching_positions: ['0'],
                },
                {
                  record: {
                    txid: '6'.repeat(64),
                    out_idx: '0',
                    value: '250000',
                    is_burn: true,
                    spend: null,
                  },
                  matching_positions: ['0'],
                },
              ],
              unconfirmed_items: [
                {
                  record: {
                    txid: '7'.repeat(64),
                    out_idx: '0',
                    value: '2000000',
                    is_burn: false,
                    spend: null,
                  },
                  matching_positions: ['0'],
                },
              ],
              exhausted: false,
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
    expect(result).toEqual({
      ok: true,
      address: VALID_MAINNET_ADDRESS,
      network: 'mainnet',
      outputCount: 5,
      confirmedOutputCount: 4,
      unconfirmedOutputCount: 1,
      unspentOutputCount: 2,
      burnOutputCount: 1,
      unspentBalance: '5 XPI',
      totalSeenValue: '6.75 XPI',
      exhausted: false,
      truncated: true,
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

  it('returns ok: false instead of silent truncation when upstream response exceeds 256 KiB', async () => {
    const oversized = JSON.stringify({
      username: 'huge',
      raw_hex: 'a'.repeat(MAX_TOOL_RESPONSE_BYTES + 1024),
    })
    const exec = createQwenToolExecutor({
      explorerBaseUrl: 'https://explorer.lotus.net',
      relayBaseUrl: 'https://relay.rapture.im',
      fetch: async () => ({
        ok: true,
        status: 200,
        text: async () => oversized,
      }),
    })

    const result = JSON.parse(
      await exec({
        id: 'call_big',
        type: 'function',
        function: {
          name: 'lookup_rapture_user',
          arguments: JSON.stringify({ username: 'huge' }),
        },
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/size limit/i)
  })
})
