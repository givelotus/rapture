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
 * - The fee inputs come from status fields 11 and 14. The installed client library
 *   omits them, so the wallet reads those fields directly from the same response.
 *
 * The base URL is a relay's `/api/v1/chain-rpc/<chain>/chronik` proxy or, in tests, the node's own
 * Chronik. Nothing here parses a transaction.
 */
import {
  ChronikBroadcastRefusedError,
  ChronikClient,
  ChronikHttpError,
  LotusProto,
  type LotusOutputRecord,
  type LotusSnapshot,
  type LotusSnapshotSession,
} from '@givelotus/chronik-client'

import type { LotusFeeRate } from './fees'
import {
  fromHex,
  legacyChronikTxid,
  toHex,
  type LotusChainBinding,
} from './network'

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
  /** Unspent mempool outputs (both `TX_STATUS_UNCONFIRMED` and `TX_STATUS_FROZEN`) locked to any of `roots`. */
  listMempoolOutputs?(
    roots: readonly string[],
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

const TX_STATUS_FROZEN = 1n

function readProtoFields(
  buffer: Uint8Array,
  malformed: () => Error,
  visit: (field: number, value: bigint | Uint8Array) => void,
): void {
  const varint = (at: number): [bigint, number] => {
    let value = 0n
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = buffer[at++]
      if (byte === undefined || (shift === 63n && byte > 1)) throw malformed()
      value |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) return [value, at]
    }
    throw malformed()
  }
  let at = 0
  while (at < buffer.length) {
    let tag: bigint
    ;[tag, at] = varint(at)
    if (tag < 8n || tag > 0xffff_ffffn) throw malformed()
    const field = Number(tag >> 3n)
    const wire = Number(tag & 7n)
    if (wire === 0) {
      let value: bigint
      ;[value, at] = varint(at)
      visit(field, value)
    } else if (wire === 2) {
      let length: bigint
      ;[length, at] = varint(at)
      const end = at + Number(length)
      if (length > BigInt(buffer.length - at)) throw malformed()
      visit(field, buffer.subarray(at, end))
      at = end
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4
      if (at > buffer.length) throw malformed()
    } else throw malformed()
  }
}

/**
 * Decode mempool outputs (`BranchQueryResponse.unconfirmed_items`, field 9) from a
 * `/branches/outputs` protobuf reply. By default only Snowstorm-frozen outputs
 * (`TX_STATUS_FROZEN = 1`) are included; pass `{ includeUnfrozen: true }` to also decode
 * plain unconfirmed mempool outputs (`TX_STATUS_UNCONFIRMED = 0`, `frozen: false`) for
 * immediate pending-balance display on networks below Snowstorm quorum.
 */
export function decodeMempoolBranchOutputs(
  roots: readonly string[],
  bytes: Uint8Array,
  options?: { includeUnfrozen?: boolean; includeBranchRoot?: boolean },
): LotusIndexedCoin[] {
  const includeUnfrozen = options?.includeUnfrozen === true
  const malformed = () =>
    new Error('Lotus Chronik returned a malformed branch outputs response')
  const coins: LotusIndexedCoin[] = []
  readProtoFields(bytes, malformed, (field, value) => {
    if (field !== 9 || !(value instanceof Uint8Array)) return
    let recordBytes: Uint8Array | undefined
    readProtoFields(value, malformed, (matchField, matchVal) => {
      if (matchField === 1 && matchVal instanceof Uint8Array)
        recordBytes = matchVal
    })
    if (!recordBytes) return
    let txStatus = 0n
    let hasUnconfirmedSpend = false
    readProtoFields(recordBytes, malformed, (recField, recVal) => {
      if (recField === 17 && typeof recVal === 'bigint') txStatus = recVal
      if (recField === 18 && recVal instanceof Uint8Array)
        hasUnconfirmedSpend = true
    })
    const isFrozen = txStatus === TX_STATUS_FROZEN
    if (!isFrozen && !includeUnfrozen) return
    const raw = LotusProto.LotusOutputRecord.decode(recordBytes)
    const txid = toHex(raw.txid)
    if (!HASH32.test(txid)) return
    const normalized: LotusOutputRecord = {
      txid,
      outIdx: raw.outIdx,
      flags: raw.flags,
      value: raw.value,
      hasToken: raw.hasToken,
      tokenId: toHex(raw.tokenId),
      isBurn: raw.isBurn,
      hasState: raw.hasState,
      stateRoot: toHex(raw.stateRoot),
      branches: raw.branches.map(branch => toHex(branch)),
      paths: raw.paths.map(path => [...path.indices]),
      isLegacy: raw.isLegacy,
      legacyScript: toHex(raw.legacyScript),
      creation: undefined,
      spend: undefined,
    }
    const matchedRoot = roots.find(root =>
      matchesSingleKeyhash(root, normalized),
    )
    if (!matchedRoot) return
    coins.push({
      txid,
      outIdx: raw.outIdx,
      value: raw.value,
      height: -1,
      coinbase: false,
      spent: hasUnconfirmedSpend,
      frozen: isFrozen,
      ...(options?.includeBranchRoot ? { branchRoot: matchedRoot } : {}),
    })
  })
  return coins
}

/**
 * Decode Snowstorm-frozen mempool outputs (`BranchQueryResponse.unconfirmed_items`, field 9,
 * with `LotusOutputRecord.tx_status == TX_STATUS_FROZEN (1)`) from a `/branches/outputs`
 * protobuf reply. Plain unfrozen mempool outputs (`TX_STATUS_UNCONFIRMED = 0`) are ignored.
 */
export function decodeFrozenBranchOutputs(
  root: string,
  bytes: Uint8Array,
): LotusIndexedCoin[] {
  return decodeMempoolBranchOutputs([root], bytes, { includeUnfrozen: false })
}

/** Read the relay rate, floor rate, dust limit, and quoted tip identity. */
export function decodeLotusStatusFeeRate(
  bytes: Uint8Array,
): LotusFeeRate | undefined {
  const malformed = () => new Error('Lotus Chronik returned a malformed status')
  let message: Uint8Array | undefined
  let dustLimitAtoms = 0n
  readProtoFields(bytes, malformed, (field, value) => {
    if (field === 11 && value instanceof Uint8Array) message = value
    if (field === 14 && typeof value === 'bigint') dustLimitAtoms = value
  })
  if (!message) return undefined
  let atomsPerKcu = 0n
  let floorAtomsPerKcu = 0n
  let height = 0n
  let tipBlockId: string | undefined
  readProtoFields(message, malformed, (field, value) => {
    if (field === 4) {
      if (!(value instanceof Uint8Array) || value.length !== 32)
        throw malformed()
      tipBlockId = toHex(value)
    }
    if (typeof value !== 'bigint') return
    if (field === 1) atomsPerKcu = value
    if (field === 2) height = value
    if (field === 3) floorAtomsPerKcu = value
  })
  if (
    floorAtomsPerKcu <= 0n ||
    floorAtomsPerKcu > atomsPerKcu ||
    dustLimitAtoms <= 0n
  )
    return undefined
  if (height > BigInt(Number.MAX_SAFE_INTEGER)) throw malformed()
  return {
    atomsPerKcu,
    floorAtomsPerKcu,
    dustLimitAtoms,
    height: Number(height),
    ...(tipBlockId === undefined ? {} : { tipBlockId }),
  }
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
      const body = LotusProto.BranchQueryRequest.encode({
        anyBranch: [fromHex(root, 32)],
        positions: [],
        pageSize: 100,
        cursor: '',
      }).finish()
      const response = await doFetch(`${base}/branches/outputs`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-protobuf',
          'accept': 'application/x-protobuf',
        },
        body: Uint8Array.from(body),
      })
      if (!response.ok) {
        throw new Error(
          `Lotus Chronik POST /branches/outputs failed: HTTP ${response.status}`,
        )
      }
      const contentType = (response.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim()
      if (contentType.toLowerCase() !== 'application/x-protobuf') {
        throw new Error(
          'Lotus Chronik returned a branch outputs response that is not Protobuf',
        )
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      return decodeFrozenBranchOutputs(root, bytes)
    },
    async listMempoolOutputs(roots) {
      if (roots.length === 0) return []
      const body = LotusProto.BranchQueryRequest.encode({
        anyBranch: roots.map(root => fromHex(root, 32)),
        positions: [],
        pageSize: 100,
        cursor: '',
      }).finish()
      const response = await doFetch(`${base}/branches/outputs`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-protobuf',
          'accept': 'application/x-protobuf',
        },
        body: Uint8Array.from(body),
      })
      if (!response.ok) {
        throw new Error(
          `Lotus Chronik POST /branches/outputs failed: HTTP ${response.status}`,
        )
      }
      const contentType = (response.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim()
      if (contentType.toLowerCase() !== 'application/x-protobuf') {
        throw new Error(
          'Lotus Chronik returned a branch outputs response that is not Protobuf',
        )
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      return decodeMempoolBranchOutputs(roots, bytes, {
        includeUnfrozen: true,
        includeBranchRoot: true,
      }).filter(coin => !coin.spent)
    },
    hasHistory: async root => (await readCoinSnapshot(root)).hasHistory(root),
    async transactionState(txid) {
      // The current node takes native digests. Some older nodes take display
      // order at this route. In both cases client 0.1 displays the reply reversed.
      const displayTxid = legacyChronikTxid(txid)
      for (const pathTxid of new Set([txid, displayTxid])) {
        try {
          const tx = await client.tx(pathTxid)
          if (tx.txid !== displayTxid) {
            throw new Error('Lotus Chronik returned a different transaction')
          }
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
      const displayTxid = legacyChronikTxid(expectedTxid)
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
      const response = await doFetch(`${base}/status`, {
        method: 'GET',
        headers: { accept: 'application/x-protobuf' },
      })
      if (!response.ok)
        throw new Error(
          `Lotus Chronik status request failed: HTTP ${response.status}`,
        )
      const contentType = (response.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim()
      if (contentType.toLowerCase() !== 'application/x-protobuf')
        throw new Error('Lotus Chronik returned a status that is not Protobuf')
      const bytes = new Uint8Array(await response.arrayBuffer())
      const quote = decodeLotusStatusFeeRate(bytes)
      if (!quote) return undefined
      const { authoritativeAnchor, binding } =
        LotusProto.LotusStatusResponse.decode(bytes)
      if (
        expected &&
        (!binding ||
          toHex(binding.chainId) !== expected.chainId ||
          toHex(binding.genesis) !== expected.genesis)
      ) {
        return undefined
      }
      // The authoritative tip and the quote can represent different chain views.
      if (
        authoritativeAnchor?.blockId.length !== 32 ||
        authoritativeAnchor.height !== BigInt(quote.height)
      ) {
        return undefined
      }
      const tipBlockId = toHex(authoritativeAnchor.blockId)
      // Older nodes supply only the quote height. Use the independent digest when present
      // even when both heights are equal, since a replacement block may have the same height.
      if (quote.tipBlockId !== undefined && quote.tipBlockId !== tipBlockId)
        return undefined
      return { ...quote, tipBlockId }
    },
  }
}
