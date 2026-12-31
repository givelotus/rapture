/**
 * What the Lotus wallet reads from a Lotus node's Chronik, and the one implementation of it.
 *
 * - Unspent coins, address history, and status come from the unified bare-root Lotus confirmed-index
 *   routes (`/status`, `/branches/utxos`, `/branches/outputs`) over binary Protobuf via
 *   `@givelotus/chronik-client`. Spend selection consumes only the confirmed snapshot items.
 * - Whether the node knows a transaction (mempool or block) and broadcasting use core Chronik
 *   `GET /tx/:id` and `POST /broadcast-tx`, which the Lotus node serves for native v7 transactions
 *   too. Those routes print ids byte-reversed; this file converts, so everything above it uses
 *   wire-order ids.
 * - The checkpoint check uses core Chronik `GET /block/:height`.
 * - The fee inputs and mempool/frozen branch outputs come from `@givelotus/chronik-client`
 *   (`client.status()` and `client.branchOutputs()`).
 *
 * The base URL is a relay's `/api/v1/chain-rpc/<chain>/chronik` proxy or, in tests, the node's own
 * Chronik. Nothing here parses a transaction.
 */
import {
  type BranchMatch,
  ChronikBroadcastRefusedError,
  ChronikClient,
  ChronikHttpError,
  type LotusOutputRecord,
  type LotusSnapshot,
  type LotusSnapshotSession,
  reverseHex32,
} from '@givelotus/chronik-client'

import type { LotusFeeRate } from './fees'
import type { LotusChainBinding } from './network'

export type { LotusFeeRate } from './fees'

export interface LotusIndexedCoin {
  /** Wire-order txid. */
  readonly txid: string
  readonly outIdx: number
  readonly value: bigint
  readonly height: number
  /** A coinbase output (the block's first transaction): spendable only once mature. */
  readonly coinbase: boolean
  /** True when `/branches/outputs` confirms this output has a confirmed spend (`record.spend !== undefined`). */
  readonly spent?: boolean
  /** True when the output comes from a Snowstorm-frozen mempool transaction (`TX_STATUS_FROZEN`). */
  readonly frozen?: boolean
  /** Matched single-keyhash branch root when queried in a multi-root mempool batch. */
  readonly branchRoot?: string
}

/** The node answered and refused the transaction; it was not accepted by this call. */
export class LotusBroadcastRefused extends Error {
  constructor(readonly reason?: string) {
    super(
      reason
        ? `The network refused the transaction: ${reason}`
        : 'The network refused the transaction',
    )
    this.name = 'LotusBroadcastRefused'
  }
}

export interface LotusCoinReader {
  /** Confirmed unspent native coins locked to exactly `root` (one branch, path `[[0]]`). */
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>
  /** True once a confirmed output was ever locked to `root`. */
  hasHistory(root: string): Promise<boolean>
  /**
   * Subset of `roots` that have at least one confirmed output. Optional batch form of
   * {@link hasHistory} so discovery probes a full gap window in one snapshot request.
   */
  findRootsWithHistory?(roots: readonly string[]): Promise<ReadonlySet<string>>
  /** Every confirmed native output ever locked to exactly `root`, spent or not (History). */
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>
  /** Height of the tip the confirmed index has reached. */
  tipHeight(): Promise<number>
}

export interface LotusCoinSnapshot extends LotusCoinReader {
  readonly tipBlockId: string
  readonly session: LotusSnapshotSession
  assertView(snapshot: LotusSnapshot | undefined): void
}

export interface LotusIndexer extends LotusCoinReader {
  readCoinSnapshot?(
    root: string,
    binding?: LotusChainBinding,
  ): Promise<LotusCoinSnapshot>
  /** Snowstorm-frozen mempool outputs (`TX_STATUS_FROZEN`) locked to exactly `root`. */
  listFrozenOutputs?(root: string): Promise<readonly LotusIndexedCoin[]>
  /** Mempool outputs (both `TX_STATUS_UNCONFIRMED` and `TX_STATUS_FROZEN`) locked to any of `roots`.
   * Returns only unspent outputs by default; pass `{ includeSpent: true }` to include outputs
   * already spent in the mempool (e.g. when re-verifying a claimed stamp spent by a chained tx). */
  listMempoolOutputs?(
    roots: readonly string[],
    options?: { readonly includeSpent?: boolean },
  ): Promise<readonly LotusIndexedCoin[]>
  /** `confirmed` when mined, `pending` while in the mempool, `unknown` when the node lacks it. */
  transactionState(txid: string): Promise<'confirmed' | 'pending' | 'unknown'>
  /** Submit the signed bytes and verify the reply against their wire-order transaction ID. */
  broadcast(rawHex: string, expectedTxid: string): Promise<void>
  /** Hash of the block at `height`, in the node's display order. */
  blockHash(height: number): Promise<string>
  /**
   * The node's relay fee rate for the next block. A caller pricing a transaction supplies
   * its chain binding. Returns `undefined` if the quote or its expected binding is unavailable.
   */
  feeRate(expected?: LotusChainBinding): Promise<LotusFeeRate | undefined>
  /** Snapshot-pinned Lotus Chronik endpoint used only for verified payment-code recovery. */
  readonly paymentCodeApi?: {
    readonly base: string
    readonly fetcher: typeof fetch
  }
}

const ZERO_TOKEN = '00'.repeat(32)
const HASH32 = /^[0-9a-f]{64}$/

function matchesSingleKeyhash(
  root: string,
  record: LotusOutputRecord,
): boolean {
  return (
    record.flags === 0 &&
    !record.isLegacy &&
    !record.hasState &&
    !record.isBurn &&
    !record.hasToken &&
    (record.tokenId === '' || record.tokenId === ZERO_TOKEN) &&
    record.branches.length === 1 &&
    record.branches[0] === root &&
    record.paths.length === 1 &&
    record.paths[0]?.length === 1 &&
    record.paths[0][0] === 0
  )
}

function selectMempoolCoins(
  roots: readonly string[],
  matches: readonly BranchMatch[],
  options: { includeUnfrozen: boolean; includeBranchRoot: boolean },
): LotusIndexedCoin[] {
  const coins: LotusIndexedCoin[] = []
  for (const { record } of matches) {
    const isFrozen = record.txStatus === 'frozen'
    if (
      !isFrozen &&
      (!options.includeUnfrozen || record.txStatus !== 'unconfirmed')
    )
      continue
    if (!HASH32.test(record.txid)) continue
    const matchedRoot = roots.find(root => matchesSingleKeyhash(root, record))
    if (!matchedRoot) continue
    coins.push({
      txid: record.txid,
      outIdx: record.outIdx,
      value: record.value,
      height: -1,
      coinbase: false,
      spent: record.unconfirmedSpend !== undefined,
      frozen: isFrozen,
      ...(options.includeBranchRoot ? { branchRoot: matchedRoot } : {}),
    })
  }
  return coins
}

export function chronikLotusIndexer(params: {
  /** Chronik base URL, without a trailing slash. */
  readonly url: string
  readonly fetch?: typeof fetch
}): LotusIndexer {
  const base = params.url.replace(/\/+$/, '')
  // The Chronik client keeps the function it is given on an object and calls it as that
  // object's method. A browser's `fetch` refuses any receiver but its own window ("Illegal
  // invocation") before it sends anything, so the bare global must never be handed over: every
  // read would fail in the web app while passing under Node, whose `fetch` ignores its receiver.
  const given = params.fetch
  const doFetch: typeof fetch = (input, init) =>
    given ? given(input, init) : fetch(input, init)
  const client = new ChronikClient({
    baseUrl: base,
    fetch: doFetch,
  })
  const nativeClient = new ChronikClient({
    baseUrl: base,
    fetch: doFetch,
    coreHashOrder: 'native',
  })

  const readCoinSnapshot = async (
    root: string,
    expected?: LotusChainBinding,
  ): Promise<LotusCoinSnapshot> => {
    const session = client.openSnapshot()
    const { snapshot: tip, coverage } = await session.branchOutputs({
      anyBranch: [root],
      pageSize: 1,
    })
    const height = Number(tip?.height)
    if (
      !tip ||
      !HASH32.test(tip.tip) ||
      !Number.isSafeInteger(height) ||
      height < 0 ||
      !HASH32.test(tip.chainId) ||
      !HASH32.test(tip.genesis) ||
      !HASH32.test(tip.profileId) ||
      !/^[0-9a-f]{32}$/.test(tip.serviceEpoch) ||
      !coverage?.complete ||
      coverage.fromHeight !== 0n ||
      coverage.throughHeight !== tip.height
    ) {
      throw new Error('Lotus Chronik confirmed index is not ready')
    }
    if (
      expected &&
      (tip.chainId !== expected.chainId || tip.genesis !== expected.genesis)
    ) {
      throw new Error('Lotus Chronik confirmed index is on a different chain')
    }

    const assertView = (view: LotusSnapshot | undefined) => {
      if (
        !view ||
        view.chainId !== tip.chainId ||
        view.genesis !== tip.genesis ||
        view.profileId !== tip.profileId ||
        view.tip !== tip.tip ||
        view.height !== tip.height ||
        view.serviceEpoch !== tip.serviceEpoch ||
        view.generation !== tip.generation
      ) {
        throw new Error(
          'Lotus Chronik confirmed view changed during the wallet read',
        )
      }
    }
    const list = async (
      unspentOnly: boolean,
      root: string,
    ): Promise<readonly LotusIndexedCoin[]> => {
      const query = { anyBranch: [root], pageSize: 100 }
      const result = await (unspentOnly
        ? session.collectBranchUtxos(query)
        : session.collectBranchOutputs(query))
      assertView(result.snapshot)
      const coins: LotusIndexedCoin[] = []
      for (const { record } of result.items) {
        if (
          (unspentOnly && record.spend !== undefined) ||
          !matchesSingleKeyhash(root, record)
        )
          continue
        const creation = record.creation
        if (
          !creation ||
          creation.height < 0n ||
          creation.height > tip.height ||
          !HASH32.test(record.txid)
        ) {
          throw new Error('Lotus Chronik returned an invalid confirmed output')
        }
        coins.push({
          txid: record.txid,
          outIdx: record.outIdx,
          value: record.value,
          height: Number(creation.height),
          coinbase: creation.txIndex === 0,
          spent: record.spend !== undefined,
        })
      }
      return coins
    }
    return {
      session,
      assertView,
      tipBlockId: tip.tip,
      listUnspent: root => list(true, root),
      listOutputs: root => list(false, root),
      async hasHistory(root) {
        const query = { anyBranch: [root], pageSize: 1 }
        const first = await session.branchOutputs(query)
        assertView(first.snapshot)
        if (first.items.length > 0) return true
        if (first.exhausted) return false
        const remaining = await session.collectBranchOutputs({
          ...query,
          pageSize: 100,
        })
        assertView(remaining.snapshot)
        return remaining.items.length > 0
      },
      async findRootsWithHistory(roots) {
        const unique = [...new Set(roots)]
        const found = new Set<string>()
        for (let offset = 0; offset < unique.length; offset += 32) {
          const chunk = unique.slice(offset, offset + 32)
          const remaining = new Set(chunk)
          let cursor = ''
          const seenCursors = new Set<string>()
          do {
            // Keep `anyBranch` constant across paginated requests for this chunk: Chronik's
            // continuation cursor commits to the canonical filter digest (`BranchFilter::Digest`).
            const page = await session.branchOutputs({
              anyBranch: chunk,
              pageSize: 100,
              ...(cursor ? { cursor } : {}),
            })
            assertView(page.snapshot)
            for (const { record } of page.items) {
              for (const branch of record.branches) {
                if (remaining.has(branch)) {
                  found.add(branch)
                  remaining.delete(branch)
                }
              }
            }
            if (remaining.size === 0 || page.exhausted) break
            if (!page.nextCursor || seenCursors.has(page.nextCursor)) {
              throw new Error(
                'Lotus Chronik returned an invalid history scan cursor',
              )
            }
            seenCursors.add(page.nextCursor)
            cursor = page.nextCursor
          } while (cursor)
        }
        return found
      },
      async tipHeight() {
        return height
      },
    }
  }

  return {
    paymentCodeApi: { base, fetcher: doFetch },
    readCoinSnapshot,
    listUnspent: async root => (await readCoinSnapshot(root)).listUnspent(root),
    listOutputs: async root => (await readCoinSnapshot(root)).listOutputs(root),
    async listFrozenOutputs(root) {
      const result = await client.branchOutputs({
        anyBranch: [root],
        pageSize: 100,
      })
      return selectMempoolCoins([root], result.unconfirmedItems, {
        includeUnfrozen: false,
        includeBranchRoot: false,
      })
    },
    async listMempoolOutputs(roots, options) {
      if (roots.length === 0) return []
      const unique = [...new Set(roots)]
      const all: LotusIndexedCoin[] = []
      for (let offset = 0; offset < unique.length; offset += 32) {
        const chunk = unique.slice(offset, offset + 32)
        const result = await client.branchOutputs({
          anyBranch: chunk,
          pageSize: 100,
        })
        const coins = selectMempoolCoins(chunk, result.unconfirmedItems, {
          includeUnfrozen: true,
          includeBranchRoot: true,
        })
        for (const coin of coins) {
          if (options?.includeSpent || !coin.spent) all.push(coin)
        }
      }
      return all
    },
    hasHistory: async root => (await readCoinSnapshot(root)).hasHistory(root),
    async transactionState(txid) {
      // Standard Lotus Chronik indexes `/tx/:id` by display order; legacy nodes
      // may use native digests. Try display order first to avoid 404 console spam.
      const displayTxid = reverseHex32(txid)
      const lookups: ReadonlyArray<readonly [ChronikClient, string]> =
        displayTxid === txid
          ? [[client, displayTxid]]
          : [
              [client, displayTxid],
              [nativeClient, txid],
            ]
      for (const [txClient, pathTxid] of lookups) {
        try {
          const tx = await txClient.tx(pathTxid)
          return tx.block === undefined ? 'pending' : 'confirmed'
        } catch (err) {
          // A redacted protobuf 404 is a confirmed miss. A bare 404 may mean
          // the route is unavailable, so keep the wallet's pending claim.
          if (!(
            err instanceof ChronikHttpError &&
            err.status === 404 &&
            !/failed: HTTP 404$/.test(err.message)
          )) {
            throw err
          }
        }
      }
      return 'unknown'
    },
    async broadcast(rawHex, expectedTxid) {
      const displayTxid = reverseHex32(expectedTxid)
      try {
        const result = await client.broadcastTx(rawHex)
        if (!/^[0-9a-f]{64}$/i.test(result.txid)) {
          throw new Error(
            'Lotus Chronik returned an invalid broadcast response',
          )
        }
        if (result.txid.toLowerCase() !== displayTxid) {
          throw new Error(
            'Lotus Chronik returned a different broadcast transaction ID',
          )
        }
      } catch (err) {
        if (err instanceof ChronikBroadcastRefusedError) {
          const reason = err.reason
            .replace(/^400:\s*/i, '')
            .replace(/^broadcast failed:\s*/i, '')
            .trim()
          // A node that already knows these exact bytes has accepted the same payment.
          // Keep its journal until confirmation, even if another indexer does not see it yet.
          if (
            /^(?:transaction already in (?:the )?block ?chain|txn-already-(?:known|in-mempool))\b/i.test(
              reason,
            )
          ) {
            return
          }
          if (reason && reason !== 'upstream Chronik error') {
            throw new LotusBroadcastRefused(reason)
          }
        }
        throw err
      }
    },
    async blockHash(height) {
      const block = await client.block(height)
      if (!/^[0-9a-f]{64}$/i.test(block.blockInfo.hash)) {
        throw new Error('Lotus Chronik returned an invalid block hash')
      }
      return block.blockInfo.hash
    },
    async tipHeight() {
      const status = await client.status()
      const rawHeight =
        status.indexedAnchor?.height ??
        status.authoritativeAnchor?.height ??
        status.coverage?.throughHeight
      const height = rawHeight !== undefined ? Number(rawHeight) : Number.NaN
      if (!status.ready || !Number.isSafeInteger(height)) {
        throw new Error('Lotus Chronik confirmed index is not ready')
      }
      return height
    },
    async feeRate(expected) {
      const status = await client.status()
      const quote = status.feeRate
      const dustLimitAtoms = status.dustLimitAtoms
      if (
        !quote ||
        dustLimitAtoms === undefined ||
        quote.floorAtomsPerKcu <= 0n ||
        quote.floorAtomsPerKcu > quote.atomsPerKcu ||
        dustLimitAtoms <= 0n
      ) {
        return undefined
      }
      if (
        quote.height > BigInt(Number.MAX_SAFE_INTEGER) ||
        (quote.blockId !== undefined && !HASH32.test(quote.blockId))
      ) {
        throw new Error('Lotus Chronik returned a malformed status')
      }
      if (
        expected &&
        (!status.binding ||
          status.binding.chainId !== expected.chainId ||
          status.binding.genesis !== expected.genesis)
      ) {
        return undefined
      }
      // The authoritative tip and the quote can represent different chain views.
      const anchor = status.authoritativeAnchor
      if (
        !anchor ||
        !HASH32.test(anchor.blockId) ||
        anchor.height !== quote.height
      ) {
        return undefined
      }
      const blockId = anchor.blockId
      // Older nodes supply only the quote height. Use the independent digest when present
      // even when both heights are equal, since a replacement block may have the same height.
      if (quote.blockId !== undefined && quote.blockId !== blockId) {
        return undefined
      }
      return {
        relayAtomsPerKcu: quote.atomsPerKcu,
        floorAtomsPerKcu: quote.floorAtomsPerKcu,
        dustLimitAtoms,
        height: Number(quote.height),
        blockId: quote.blockId ?? blockId,
      }
    },
  }
}
