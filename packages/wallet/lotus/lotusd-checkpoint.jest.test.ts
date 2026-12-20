import { ChronikClient, CoreProto } from '@givelotus/chronik-client'
import { qualifyRegtestCheckpoint } from './lotusd-regtest.testutil'
import { fromHex } from './network'

const digest = '0123456789abcdef'.repeat(4)
const reversed = 'efcdab8967452301'.repeat(4)

function fixture(rpcCheckpoint: string, wire = digest, height = 1) {
  const fetch = jest.fn(async () => {
    const blockInfo = {
      ...CoreProto.BlockInfo.decode(new Uint8Array()),
      hash: fromHex(wire),
      height,
      sumInputSats: '0',
      sumCoinbaseOutputSats: '0',
      sumNormalOutputSats: '0',
      sumBurnedSats: '0',
    }
    const body = CoreProto.Block.encode({ blockInfo }).finish()
    return new Response(Uint8Array.from(body), {
      headers: { 'content-type': 'application/x-protobuf' },
    })
  })
  const chronik = new ChronikClient({
    baseUrl: 'https://chronik.invalid',
    fetch,
  })
  const calls = jest.fn(() => rpcCheckpoint)
  const rpc = async <T>(method: string, params?: unknown[]): Promise<T> => {
    expect(method).toBe('getblockhash')
    expect(params).toEqual([1])
    return calls() as T
  }
  return { fetch, calls, qualify: () => qualifyRegtestCheckpoint(rpc, chronik) }
}

test.each([digest, reversed])(
  'preserves the SDK pin with a qualified RPC hash of %s',
  async rpcCheckpoint => {
    const { fetch, qualify } = fixture(rpcCheckpoint)
    const { checkpoint, rpcTxid } = await qualify()
    expect(fetch).toHaveBeenCalledWith(
      'https://chronik.invalid/block/1',
      expect.anything(),
    )
    expect(checkpoint).toEqual({ height: 1, hash: reversed })
    expect(rpcTxid(digest)).toBe(rpcCheckpoint)
  },
)

test('refuses a different or ambiguous RPC checkpoint and inconsistent Chronik height', async () => {
  await expect(fixture('55'.repeat(32)).qualify()).rejects.toThrow(
    'order could not be verified',
  )
  await expect(
    fixture('aa'.repeat(32), 'aa'.repeat(32)).qualify(),
  ).rejects.toThrow('order could not be verified')
  const { calls, qualify } = fixture(digest, digest, 2)
  await expect(qualify()).rejects.toThrow(
    /does not match the requested block|invalid checkpoint block/,
  )
  expect(calls).not.toHaveBeenCalled()
})
