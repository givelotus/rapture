/**
 * A Lotus regtest network: one real `lotusd -regtest` (with
 * Chronik) on free local ports, with a faucet and a block driver.
 *
 * LOTUSD_BIN points to a Chronik-enabled node executable. The demo starts
 * it in isolated regtest with launch rules and standard transactions.
 *
 * The faucet is the public test key whose native coinbases the node mines (scalar 7, as in
 * packages/wallet/lotus/lotusd-regtest.testutil.ts). `fund` pays from a matured coinbase with
 * a native v7 transaction built through @frank/nakamoto and mines a block. Chronik `/v2` is
 * confirmed-only, so a block also comes every `blockIntervalMs` (default 3 s): a wallet's send
 * shows in its balance and History without anyone mining by hand.
 *
 * `faucetPay` (below) is the same payment from another process, given the node's RPC and Chronik
 * addresses: `yarn --cwd packages/bot regtest:lotus-fund` uses it against a running stack.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'

import {
  ChronikClient,
  type LotusOutputRecord,
} from '@givelotus/chronik-client'
import { chronikLotusIndexer } from '@frank/wallet/lotus/chronik'
import {
  keyhashPaymentFee,
  minimumPayment,
  requireLotusFeeRate,
} from '@frank/wallet/lotus/fees'
import {
  legacyChronikTxid,
  lotusAddressRoot,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  signKeyhashPayment,
} from '@frank/wallet/lotus/network'

import { Supervisor } from '../supervisor'
import { freePort, isListening, RegtestChain, sleep } from './regtest-chain'

export const LOTUS_REGTEST_CHAIN = 'lotus-regtest'
const CHRONIK_ENV = 'LOTUS_REGTEST_CHRONIK_URL'
/** Height of the checkpoint block: the first block this run mined, which no other chain has. */
const CHECKPOINT_HEIGHT = 1
const COINBASE_MATURITY = 100
/** Blocks mined at start: the first 40 faucet coinbases are mature. */
const START_BLOCKS = COINBASE_MATURITY + 40
const RPC_USER = 'frank'
const RPC_PASSWORD = 'frank'

export interface LotusNodeEndpoints {
  readonly rpcUrl: string
  readonly chronikUrl: string
}

export interface LotusRegtest extends RegtestChain {
  readonly chronikUrl: string
  readonly rpcUrl: string
  readonly logPath: string
  rpc<T = unknown>(method: string, params?: unknown[]): Promise<T>
}

function faucet() {
  const secret = new Uint8Array(32)
  secret[31] = 7
  return {
    secret,
    ...lotusKeyhashDestination('regtest', lotusXOnlyKey(secret)),
  }
}

export function lotusRpc(rpcUrl: string) {
  return async <T>(method: string, params: unknown[] = []): Promise<T> => {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Basic ${Buffer.from(`${RPC_USER}:${RPC_PASSWORD}`).toString('base64')}`,
      },
      body: JSON.stringify({
        jsonrpc: '1.0',
        id: 'frank-regtest',
        method,
        params,
      }),
    })
    const body = (await response.json()) as {
      result: T
      error: { message: string } | null
    }
    if (body.error)
      throw new Error(`lotus-regtest ${method}: ${body.error.message}`)
    return body.result
  }
}

async function waitForChronikHeight(
  chronik: ChronikClient,
  height: number,
): Promise<void> {
  for (let i = 0; i < 300; i++) {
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
  throw new Error('lotus-regtest: Chronik did not index the tip in time')
}

/** Establish the relay pin and the node's RPC spelling from the same indexed block. */
export async function readLotusRegtestCheckpoint(
  chronik: ChronikClient,
  rpc: ReturnType<typeof lotusRpc>,
) {
  await waitForChronikHeight(chronik, CHECKPOINT_HEIGHT)
  const [{ blockInfo }, rpcHash] = await Promise.all([
    chronik.block(CHECKPOINT_HEIGHT),
    rpc<string>('getblockhash', [CHECKPOINT_HEIGHT]),
  ])
  if (
    blockInfo?.height !== CHECKPOINT_HEIGHT ||
    !/^[0-9a-f]{64}$/i.test(blockInfo.hash)
  ) {
    throw new Error(
      'lotus-regtest: Chronik did not return the checkpoint block',
    )
  }
  // The installed Chronik SDK projects the block's protobuf digest as conventional hex.
  const hash = blockInfo.hash.toLowerCase()
  const digest = legacyChronikTxid(hash)
  const checkpoint = { height: CHECKPOINT_HEIGHT, hash }
  if (hash === digest)
    throw new Error(
      'lotus-regtest: checkpoint cannot distinguish RPC hash order',
    )
  const normalizedRpcHash =
    typeof rpcHash === 'string' ? rpcHash.toLowerCase() : undefined
  if (normalizedRpcHash === hash)
    return { checkpoint, formatRpcHash: legacyChronikTxid }
  if (normalizedRpcHash === digest)
    return { checkpoint, formatRpcHash: (id: string) => id }
  throw new Error(
    'lotus-regtest: RPC and Chronik disagree on the checkpoint block',
  )
}

/** Mines `blocks` to the faucet and waits until Chronik's confirmed index has them. */
export async function lotusMine(
  node: LotusNodeEndpoints,
  blocks: number,
): Promise<void> {
  const rpc = lotusRpc(node.rpcUrl)
  const chronik = new ChronikClient({ baseUrl: node.chronikUrl })
  await rpc('generatetoaddress', [blocks, faucet().address])
  await waitForChronikHeight(chronik, await rpc<number>('getblockcount'))
}

/**
 * Pays `atoms` to `address` from one of the faucet's matured coinbases and mines it. `skip`
 * names coins this process already spent (the confirmed-only index still lists a mempool spend).
 */
export async function faucetPay(
  node: LotusNodeEndpoints,
  address: string,
  atoms: bigint,
  skip: Set<string> = new Set(),
): Promise<string> {
  const rpc = lotusRpc(node.rpcUrl)
  const chronik = new ChronikClient({ baseUrl: node.chronikUrl })
  const { formatRpcHash } = await readLotusRegtestCheckpoint(chronik, rpc)
  const { secret, root } = faucet()
  const tip = await rpc<number>('getblockcount')
  const records: LotusOutputRecord[] = []
  let cursor = ''
  do {
    const page = await chronik.branchUtxos({
      anyBranch: [root],
      pageSize: 100,
      ...(cursor ? { cursor } : {}),
    })
    records.push(...page.items.map(output => output.record))
    cursor = page.exhausted ? '' : page.nextCursor
  } while (cursor)
  const quote = await requireLotusFeeRate(
    chronikLotusIndexer({ url: node.chronikUrl }),
  )
  const fee = keyhashPaymentFee(1, 2, quote)
  const minimum = minimumPayment(quote)
  if (atoms < minimum)
    throw new Error(`The faucet payment must be at least ${minimum} atoms`)
  const coin = records.find(
    record =>
      record.creation?.txIndex === 0 &&
      Number(record.creation.height) <= tip + 1 - COINBASE_MATURITY &&
      !skip.has(`${record.txid}:${record.outIdx}`) &&
      record.value >= atoms + fee + minimum,
  )
  if (!coin)
    throw new Error(
      `The faucet has no matured coinbase of at least ${atoms} atoms left`,
    )
  const tx = signKeyhashPayment({
    network: 'regtest',
    inputs: [
      { txid: coin.txid, outIdx: coin.outIdx, value: coin.value, secret },
    ],
    outputs: [
      { value: atoms, root: lotusAddressRoot('regtest', address.trim()) },
      { value: coin.value - atoms - fee, root },
    ],
  })
  skip.add(`${coin.txid}:${coin.outIdx}`)
  const accepted = await rpc<string>('sendrawtransaction', [tx.raw])
  if (accepted !== formatRpcHash(tx.txid))
    throw new Error('lotusd reported another txid')
  await lotusMine(node, 1)
  return tx.txid
}

export async function startLotusRegtest(options: {
  stateDir: string
  blockIntervalMs?: number
  env?: Record<string, string | undefined>
}): Promise<LotusRegtest> {
  const env = options.env ?? process.env
  const lotusd = env.LOTUSD_BIN
  if (!lotusd || !existsSync(lotusd))
    throw new Error(
      'lotus-regtest needs LOTUSD_BIN set to a Chronik-enabled lotusd executable',
    )
  const help = execFileSync(lotusd, ['-help-debug'], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  const launchArgs = /^[ \t]+-regtestlaunchissuance[ \t]*$/m.test(help)
    ? ['-regtestlaunchissuance=1']
    : []
  const dataDir = join(options.stateDir, LOTUS_REGTEST_CHAIN)
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const logPath = join(options.stateDir, 'logs', `${LOTUS_REGTEST_CHAIN}.log`)
  const [rpcPort, chronikPort, p2pPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
  ]
  const supervisor = new Supervisor(env, () => {})
  const killNow = () => supervisor.killAllNow()
  process.prependListener('exit', killNow)
  const node = supervisor.start({
    name: LOTUS_REGTEST_CHAIN,
    command: lotusd,
    args: [
      '-regtest',
      ...launchArgs,
      `-datadir=${dataDir}`,
      '-server',
      '-listen=0',
      '-networkactive=0',
      '-gbtwithoutpeers=1',
      '-acceptnonstdtxn=0',
      `-port=${p2pPort}`,
      `-rpcuser=${RPC_USER}`,
      `-rpcpassword=${RPC_PASSWORD}`,
      `-rpcport=${rpcPort}`,
      '-rpcbind=127.0.0.1',
      '-rpcallowip=127.0.0.1',
      '-txindex=1',
      '-chronik=1',
      `-chronikbind=127.0.0.1:${chronikPort}`,
    ],
    cwd: dataDir,
    logPath,
    env: {},
  })
  const endpoints = {
    rpcUrl: `http://127.0.0.1:${rpcPort}/`,
    chronikUrl: `http://127.0.0.1:${chronikPort}`,
  }
  const rpc = lotusRpc(endpoints.rpcUrl)

  let timer: NodeJS.Timeout | undefined
  let stopped: Promise<void> | undefined
  // One node conversation at a time: the timer, `fund` and `mine` never interleave.
  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }
  const stop = () =>
    (stopped ??= (async () => {
      if (timer) clearInterval(timer)
      await queue.catch(() => undefined)
      if (!node.hasExited()) {
        await rpc('stop').catch(() => undefined)
        await Promise.race([node.exited, sleep(20_000)])
      }
      await supervisor.stopAll()
      process.off('exit', killNow)
      for (const port of [rpcPort, chronikPort])
        if (await isListening(port))
          throw new Error(
            `${LOTUS_REGTEST_CHAIN}: port ${port} is still open after stop`,
          )
    })())

  try {
    const deadline = Date.now() + 60_000
    for (;;) {
      if (node.hasExited())
        throw new Error(`lotusd exited during startup; see ${logPath}`)
      try {
        await rpc('getblockcount')
        break
      } catch {
        if (Date.now() > deadline)
          throw new Error(`lotusd did not answer in time; see ${logPath}`)
        await sleep(250)
      }
    }
    await lotusMine(endpoints, START_BLOCKS)
    const { checkpoint } = await readLotusRegtestCheckpoint(
      new ChronikClient({ baseUrl: endpoints.chronikUrl }),
      rpc,
    )
    const spent = new Set<string>()
    timer = setInterval(() => {
      void exclusive(() => lotusMine(endpoints, 1)).catch(() => undefined)
    }, options.blockIntervalMs ?? 3000)
    timer.unref()
    return {
      chainIdentifier: LOTUS_REGTEST_CHAIN,
      checkpoint,
      relay: {
        section: 'bitcoin_proxy',
        row: [
          '[[registry.bitcoin_proxy.chains]]',
          `id = "${LOTUS_REGTEST_CHAIN}"`,
          `chronik_upstream_env = "${CHRONIK_ENV}"`,
          `checkpoint_height = ${checkpoint.height}`,
          `checkpoint_hash = "${checkpoint.hash}"`,
        ].join('\n'),
        env: { [CHRONIK_ENV]: endpoints.chronikUrl },
      },
      ...endpoints,
      logPath,
      rpc,
      fund: (address, atoms) =>
        exclusive(() => faucetPay(endpoints, address, atoms, spent)),
      mine: (blocks = 1) => exclusive(() => lotusMine(endpoints, blocks)),
      stop,
    }
  } catch (err) {
    await stop().catch(() => undefined)
    throw err
  }
}
