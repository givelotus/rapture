/**
 * A real Lotus regtest node with Chronik, for suites that exercise the Lotus wallet.
 *
 * `findLotusd` finds the binary: LOTUSD_BIN when set (the only candidate; a set path that does
 * not exist is missing), else `lotusd` on PATH. Lotus publishes no release, so this is a
 * local build of the Lotus repository's v2 series (for example
 * `<lotus>/daemon/.build/v2/src/lotusd`). Suites pass `lotusdBinary(findLotusd())` to
 * `nodeSuiteReady`, which skips them as NOT RUN, or fails them under FRANK_REQUIRE_NODES=1.
 *
 * The faucet is a public test key whose native coinbases the node mines; `fund` pays from a
 * matured coinbase with a native v7 transaction built through @frank/nakamoto and mines a block.
 */
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from 'child_process'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { createServer } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'

import {
  ChronikClient,
  type LotusOutputRecord,
} from '@givelotus/chronik-client'
import { decodeLotusAddress } from '@frank/nakamoto/lotus'
import type { NodeBinary } from '../node-binaries.testutil'
import { chronikLotusIndexer } from './chronik'
import { keyhashPaymentFee, requireLotusFeeRate } from './fees'
import * as lotusNetwork from './network'

type Env = Record<string, string | undefined>

export function findLotusd(env: Env = process.env): string | undefined {
  if (env.LOTUSD_BIN)
    return existsSync(env.LOTUSD_BIN) ? env.LOTUSD_BIN : undefined
  return spawnSync('lotusd', ['-version']).status === 0 ? 'lotusd' : undefined
}

export const lotusdBinary = (path: string | undefined): NodeBinary => ({
  name: 'a Lotus lotusd with Chronik',
  found: path !== undefined,
  hint: "set LOTUSD_BIN to a lotusd built from the Lotus repository's v2 series (daemon/.build/v2/src/lotusd), or put it on PATH",
})

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      server.close(() => resolve(port))
    })
  })
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const COINBASE_MATURITY = 100

export interface LotusRegtest {
  readonly chronikUrl: string
  readonly checkpoint: { readonly height: number; readonly hash: string }
  checkpointAt(height: number): Promise<LotusRegtest['checkpoint']>
  rpc<T = unknown>(method: string, params?: unknown[]): Promise<T>
  /** Render a wire-order digest for this qualified RPC endpoint. */
  rpcTxid(txid: string): string
  /** Pays `atoms` to `address` from a matured coinbase, mines it, returns the wire txid. */
  fund(address: string, atoms: bigint): Promise<string>
  /** The node's relay fee rate now, atoms per 1,000 cost units. */
  feeRate(): ReturnType<typeof requireLotusFeeRate>
  /** Mines `blocks` blocks; their coinbases pay `address` (default the faucet). */
  mine(blocks?: number, address?: string): Promise<void>
  stop(): Promise<void>
}

async function readRegtestCheckpoint(
  chronik: Pick<ChronikClient, 'block'>,
  height: number,
): Promise<LotusRegtest['checkpoint']> {
  const { blockInfo } = await chronik.block(height)
  if (blockInfo.height !== height || !/^[0-9a-f]{64}$/i.test(blockInfo.hash)) {
    throw new Error('Regtest Chronik returned an invalid checkpoint block')
  }
  // The stock Chronik SDK renders wire block digests as reversed hex, even when RPC uses
  // digest order. Wallet pins and the relay operator checkpoint use that SDK projection.
  return { height, hash: blockInfo.hash.toLowerCase() }
}

export async function qualifyRegtestCheckpoint(
  rpc: LotusRegtest['rpc'],
  chronik: Pick<ChronikClient, 'block'>,
): Promise<Pick<LotusRegtest, 'checkpoint' | 'rpcTxid'>> {
  const checkpoint = await readRegtestCheckpoint(chronik, 1)
  const reported = (
    await rpc<string>('getblockhash', [checkpoint.height])
  ).toLowerCase()
  const digest = lotusNetwork.legacyChronikTxid(checkpoint.hash)
  const historical = reported === checkpoint.hash
  const native = reported === digest
  if (native === historical)
    throw new Error('Regtest RPC checkpoint hash order could not be verified')
  return { checkpoint, rpcTxid: txid => lotusNetwork.rpcTxid(txid, historical) }
}

export async function bindWalletToRegtestGenesis(
  node: LotusRegtest,
): Promise<void> {
  const configuredChain = lotusNetwork.lotusChain
  const regtest = configuredChain('regtest')
  const { binding } = await new ChronikClient({
    baseUrl: node.chronikUrl,
  }).status()
  if (!binding?.genesis || binding.chainId !== regtest.chainId) {
    throw new Error(
      'The disposable regtest node did not publish the expected chain identity',
    )
  }
  const { genesis } = binding
  const rpcGenesis = await node.rpc<string>('getblockhash', [0])
  if (node.rpcTxid(genesis) !== rpcGenesis.toLowerCase()) {
    throw new Error('Regtest RPC and Chronik disagree on genesis')
  }
  jest
    .spyOn(lotusNetwork, 'lotusChain')
    .mockImplementation(network =>
      network === 'regtest'
        ? { ...regtest, genesisHash: genesis }
        : configuredChain(network),
    )
}

export async function startLotusRegtest(lotusd: string): Promise<LotusRegtest> {
  const help = execFileSync(lotusd, ['-help-debug'], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  const launchArgs = /^[ \t]+-regtestlaunchissuance[ \t]*$/m.test(help)
    ? ['-regtestlaunchissuance=1']
    : []
  const dir = mkdtempSync(join(tmpdir(), 'frank-lotus-regtest-'))
  const [rpcPort, chronikPort, p2pPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
  ]
  const child: ChildProcess = spawn(
    lotusd,
    [
      '-regtest',
      `-datadir=${dir}`,
      '-server',
      '-listen=0',
      '-networkactive=0',
      '-gbtwithoutpeers=1',
      ...launchArgs,
      '-acceptnonstdtxn=0',
      `-port=${p2pPort}`,
      '-rpcuser=frank',
      '-rpcpassword=frank',
      `-rpcport=${rpcPort}`,
      '-rpcbind=127.0.0.1',
      '-rpcallowip=127.0.0.1',
      '-txindex=1',
      '-chronik=1',
      `-chronikbind=127.0.0.1:${chronikPort}`,
    ],
    { stdio: 'ignore' },
  )
  let exited = false
  const exit = new Promise<void>(resolve =>
    child.once('exit', () => {
      exited = true
      resolve()
    }),
  )
  const rpc = async <T>(method: string, params: unknown[] = []): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${rpcPort}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Basic ${Buffer.from('frank:frank').toString('base64')}`,
      },
      body: JSON.stringify({ jsonrpc: '1.0', id: 'frank', method, params }),
    })
    const body = (await response.json()) as {
      result: T
      error: { message: string } | null
    }
    if (body.error) throw new Error(`lotusd ${method}: ${body.error.message}`)
    return body.result
  }
  const stop = async () => {
    if (!exited) {
      await rpc('stop').catch(() => undefined)
      const deadline = setTimeout(() => child.kill('SIGKILL'), 20_000)
      try {
        await exit
      } finally {
        clearTimeout(deadline)
      }
    }
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    const deadline = Date.now() + 60_000
    for (;;) {
      if (exited) throw new Error('lotusd exited during startup')
      try {
        await rpc('getblockcount')
        break
      } catch {
        if (Date.now() > deadline)
          throw new Error('lotusd did not answer in time')
        await sleep(250)
      }
    }
    const chronikUrl = `http://127.0.0.1:${chronikPort}`
    const chronik = new ChronikClient({ baseUrl: chronikUrl })
    // Faucet: public test scalar 7. Its coinbases are the only funds on this chain.
    const faucetSecret = new Uint8Array(32)
    faucetSecret[31] = 7
    const { address: faucetAddress, root: faucetRoot } =
      lotusNetwork.lotusKeyhashDestination(
        'regtest',
        lotusNetwork.lotusXOnlyKey(faucetSecret),
      )
    const used = new Set<string>()
    const waitIndexed = async () => {
      const height = await rpc<number>('getblockcount')
      for (let i = 0; i < 200; i++) {
        const status = await chronik.status()
        const indexedHeight =
          status.indexedAnchor?.height ??
          status.authoritativeAnchor?.height ??
          status.coverage?.throughHeight
        if (
          status.ready &&
          indexedHeight !== undefined &&
          Number(indexedHeight) >= height
        )
          return
        await sleep(100)
      }
      throw new Error('Chronik did not index the tip in time')
    }
    const mine = async (blocks = 1, address = faucetAddress) => {
      await rpc('generatetoaddress', [blocks, address])
      await waitIndexed()
    }
    /** The node's relay fee rate now (atoms per 1,000 cost units); throws when it reports none. */
    const feeRate = () =>
      requireLotusFeeRate(chronikLotusIndexer({ url: chronikUrl }))
    await waitIndexed()
    await feeRate()
    await mine(COINBASE_MATURITY + 40)
    const { checkpoint, rpcTxid } = await qualifyRegtestCheckpoint(rpc, chronik)
    const fund = async (address: string, atoms: bigint) => {
      const tip = await rpc<number>('getblockcount')
      const records: LotusOutputRecord[] = []
      let cursor = ''
      do {
        const page = await chronik.branchUtxos({
          anyBranch: [faucetRoot],
          pageSize: 100,
          ...(cursor ? { cursor } : {}),
        })
        records.push(...page.items.map(o => o.record))
        cursor = page.exhausted ? '' : page.nextCursor
      } while (cursor)
      const coin = records.find(
        r =>
          r.creation?.txIndex === 0 &&
          Number(r.creation.height) <= tip - COINBASE_MATURITY &&
          !used.has(`${r.txid}:${r.outIdx}`) &&
          r.value >= atoms + 10_000n,
      )
      if (!coin) throw new Error('The faucet has no matured coinbase left')
      used.add(`${coin.txid}:${coin.outIdx}`)
      const fee = keyhashPaymentFee(1, 2, await feeRate())
      const recipient = decodeLotusAddress(
        lotusNetwork.lotusChain('regtest'),
        address,
      )
      if (!recipient.ok || recipient.value.type === 2) {
        throw new Error('The faucet requires a spendable native address')
      }
      const tx = lotusNetwork.signKeyhashPayment({
        network: 'regtest',
        inputs: [
          {
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            secret: faucetSecret,
          },
        ],
        outputs: [
          { value: atoms, root: lotusNetwork.toHex(recipient.value.root) },
          { value: coin.value - atoms - fee, root: faucetRoot },
        ],
      })
      const accepted = await rpc<string>('sendrawtransaction', [tx.raw])
      if (rpcTxid(tx.txid) !== accepted.toLowerCase())
        throw new Error('lotusd reported another txid')
      await mine(1)
      return tx.txid
    }
    return {
      chronikUrl,
      checkpoint,
      checkpointAt: height => readRegtestCheckpoint(chronik, height),
      rpc,
      rpcTxid,
      fund,
      feeRate,
      mine,
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
