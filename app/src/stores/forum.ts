import { defineStore } from 'pinia'
import { readStoreJson } from 'src/boot/pinia'
import { reactive, toRaw } from 'vue'
import { uniq } from 'ramda'

import type { TopicBroadcastClient, WalletHandle } from '@frank/wallet/chain'
import { getRelayClient } from 'src/composables/useRelayClient'

import type { ForumMessage, ForumMessageEntry } from '@frank/wallet/forum-model'
import { refreshAfterBurn } from 'src/utils/burn-refresh-error'
import { DEFAULT_TOPIC_NAMES } from 'src/stores/default-topics'
import { accountStatus } from 'src/accounts/session'
import { resolveForumRoute } from 'src/accounts/forum-route'
import {
  tryReconcileLotusForum,
  trySubmitLotusForumPost,
  trySubmitLotusForumVote,
} from 'src/accounts/lotus-payments'
import { SortMode } from 'src/utils/sorting'
import { notifyOwnAddressesChanged } from 'src/utils/own-address'
import { prefetchAuthorDisplayProfiles } from 'src/utils/author-display-profile'

export type MessageWithReplies = ForumMessage & {
  replies: MessageWithReplies[]
  timestamp: Date | string
}

export type ForumOutageStatus = 'ok' | 'degraded' | 'outage'

export interface State {
  messages: MessageWithReplies[]
  index: Record<string, MessageWithReplies | undefined>
  topics: string[]
  selectedTopic: string
  sortMode: SortMode
  duration: number
  voteThreshold: string
  votePercentile: number | null
  voteAmountDisplay: string
  /** Ticket #61: distinguishes "still fetching" from "fetched, genuinely no posts" -- Forum.vue's
   * own perpetual loading spinner (found live) couldn't tell the two apart before this existed. */
  hasFetchedOnce: boolean
  outageStatus: ForumOutageStatus
  historicalForum: boolean
  isRefreshing: boolean
  stampPreparationStatus: string | null
  ownPostDigests: string[]
}

export type ForumPostReservationStatus = 'in-flight' | 'outcome-unknown'

type ForumPostReservation = {
  id: number
  status: ForumPostReservationStatus
}

// Session-only economic ownership for paid forum submissions. This deliberately lives outside
// Pinia's persisted State: it must survive page unmount/remount, but a process restart must not
// manufacture a crash-retry policy or a durable operation journal. The public chain identity is
// stable across independently-created handles for the same account and contains no seed material.
const forumPostReservations = reactive(new Map<string, ForumPostReservation>())
let nextForumPostReservationId = 0

function forumPostReservationKey(
  wallet: WalletHandle,
  destination: string,
): string {
  return `${wallet.identity.address.raw.toLowerCase()}\u0000${destination}`
}

// Request authority is session-only and never serialized with observations.
const refreshContexts = new WeakMap<object, object>()
const viewRequests = new WeakMap<object, Map<string, object>>()

/** A persisted forum row in the current string-backed format; legacy number-backed rows are not. */
export function isCanonicalRestoredForumRow(row: unknown): row is ForumMessage {
  if (!row || typeof row !== 'object') return false
  const r = row as Record<string, unknown>
  return (
    !('satoshis' in r) &&
    typeof r.payloadDigest === 'string' &&
    r.payloadDigest.length > 0 &&
    typeof r.topic === 'string' &&
    r.topic.length > 0 &&
    typeof r.poster === 'string' &&
    typeof r.voteWeightWei === 'string' &&
    /^(0|[1-9][0-9]*)$/.test(r.voteWeightWei) &&
    Array.isArray(r.entries)
  )
}

/** Build rows, index and acyclic reply links privately, then publish in one Pinia patch. */
export function forumSnapshot(rows: ForumMessage[]): {
  messages: MessageWithReplies[]
  index: Record<string, MessageWithReplies>
} {
  const index: Record<string, MessageWithReplies> = Object.create(null)
  for (const row of rows) index[row.payloadDigest] = { ...row, replies: [] }
  const messages = Object.values(index)
  const acyclic = new Map<string, boolean>()
  for (const row of messages) {
    const trail = new Set<string>()
    let ancestor: MessageWithReplies | undefined = row
    while (
      ancestor &&
      !acyclic.has(ancestor.payloadDigest) &&
      !trail.has(ancestor.payloadDigest)
    ) {
      trail.add(ancestor.payloadDigest)
      ancestor = ancestor.parentDigest
        ? index[ancestor.parentDigest]
        : undefined
    }
    const valid = !ancestor || acyclic.get(ancestor.payloadDigest) === true
    for (const digest of trail) acyclic.set(digest, valid)
    if (valid && row.parentDigest && index[row.parentDigest])
      index[row.parentDigest].replies.push(row)
  }
  return { messages, index }
}

/** Snapshot messages already contain every reply as a flat row. */
function collectPosterAddresses(
  messages: ReadonlyArray<{ poster?: string }>,
): string[] {
  return messages.flatMap(row =>
    typeof row.poster === 'string' && row.poster.trim()
      ? [row.poster.trim()]
      : [],
  )
}

// All app Forum queries share one staging slot, including overlapping refresh generations.
// Queued obsolete requests never start another client snapshot.
let forumReadTail = Promise.resolve()
export async function stageForumQuery<T>(
  read: () => Promise<T>,
  isCurrent: () => boolean,
): Promise<T | undefined> {
  const previous = forumReadTail
  let release!: () => void
  forumReadTail = new Promise<void>(resolve => {
    release = resolve
  })
  await previous
  try {
    return isCurrent() ? await read() : undefined
  } finally {
    release()
  }
}

let resending: Promise<void> | undefined

type ForumRoute = Awaited<ReturnType<typeof resolveForumRoute>>

async function reconcileKeptOperations(
  wallet: WalletHandle,
  forum: ForumRoute,
): Promise<void> {
  if (forum.lotus) {
    await tryReconcileLotusForum({
      relayBaseUrl: forum.relayBaseUrl,
      resolveNetwork: async () => forum.network,
    })
  } else {
    await getRelayClient().topics.reconcileOperations({ wallet })
  }
}

/** Resends the wallet's kept Forum operations, one pass at a time, without blocking the caller. */
function resendKeptOperations(wallet: WalletHandle, forum: ForumRoute): void {
  if (resending) return
  resending = reconcileKeptOperations(wallet, forum)
    .catch((error: unknown) => {
      console.warn('Kept Forum operations are still pending', error)
    })
    .finally(() => {
      resending = undefined
    })
}

export const useForumStore = defineStore('forum', {
  state: (): State => ({
    messages: [],
    index: {},
    topics: [],
    selectedTopic: '',
    sortMode: 'hot',
    // 1 week
    duration: 1000 * 60 * 60 * 24 * 7,
    voteThreshold: '0',
    votePercentile: null,
    voteAmountDisplay: '',
    hasFetchedOnce: false,
    outageStatus: 'ok',
    historicalForum: false,
    isRefreshing: false,
    stampPreparationStatus: null,
    ownPostDigests: [],
  }),
  getters: {
    getMessage(state) {
      return (messageDigest?: string) => {
        if (
          !messageDigest ||
          !Object.prototype.hasOwnProperty.call(state.index, messageDigest)
        ) {
          return null
        }
        const message = state.index[messageDigest]
        if (
          !message ||
          message.payloadDigest !== messageDigest ||
          typeof message.topic !== 'string' ||
          typeof message.voteWeightWei !== 'string' ||
          !Array.isArray(message.entries)
        ) {
          return null
        }
        return message
      }
    },
  },
  actions: {
    getRefreshRequestToken(): object | undefined {
      return refreshContexts.get(toRaw(this.$state))
    },
    getPostReservationId({
      wallet,
      destination,
    }: {
      wallet: WalletHandle
      destination: string
    }): number | undefined {
      return forumPostReservations.get(
        forumPostReservationKey(wallet, destination),
      )?.id
    },
    reservePostSubmission({
      wallet,
      destination,
    }: {
      wallet: WalletHandle
      destination: string
    }): number | undefined {
      const reservationKey = forumPostReservationKey(wallet, destination)
      if (forumPostReservations.has(reservationKey)) return undefined
      const id = ++nextForumPostReservationId
      forumPostReservations.set(reservationKey, { id, status: 'in-flight' })
      return id
    },
    releasePostSubmission({
      wallet,
      destination,
      reservationId,
    }: {
      wallet: WalletHandle
      destination: string
      reservationId: number
    }): boolean {
      const reservationKey = forumPostReservationKey(wallet, destination)
      const reservation = forumPostReservations.get(reservationKey)
      if (reservation?.id !== reservationId) {
        return false
      }
      return forumPostReservations.delete(reservationKey)
    },
    markPostSubmissionOutcomeUnknown({
      wallet,
      destination,
      reservationId,
    }: {
      wallet: WalletHandle
      destination: string
      reservationId: number
    }): boolean {
      const reservationKey = forumPostReservationKey(wallet, destination)
      const reservation = forumPostReservations.get(reservationKey)
      if (reservation?.id !== reservationId) {
        return false
      }
      reservation.status = 'outcome-unknown'
      return true
    },
    getPostReservationStatus({
      wallet,
      destination,
    }: {
      wallet: WalletHandle
      destination: string
    }): ForumPostReservationStatus | undefined {
      return forumPostReservations.get(
        forumPostReservationKey(wallet, destination),
      )?.status
    },
    setSortMode(sortMode: SortMode) {
      this.sortMode = sortMode
    },
    setDuration(duration: number) {
      this.invalidateRefresh()
      this.duration = duration
    },
    setVoteThreshold(voteThreshold: string) {
      this.voteThreshold = String(voteThreshold)
    },
    setVotePercentile(votePercentile: number | null) {
      if (votePercentile === null || votePercentile === undefined) {
        this.votePercentile = null
        return
      }
      const clamped = Math.min(100, Math.max(0, Math.round(votePercentile)))
      this.votePercentile = Number.isFinite(clamped) ? clamped : null
    },
    setVoteAmountDisplay(voteAmountDisplay: string) {
      this.voteAmountDisplay = String(voteAmountDisplay ?? '').trim()
    },
    recordOwnPost(payloadDigest: string) {
      if (!this.ownPostDigests) {
        this.ownPostDigests = []
      }
      const normalized = payloadDigest.toLowerCase().replace(/^0x/, '')
      if (
        !this.ownPostDigests.some(
          d =>
            typeof d === 'string' &&
            d.toLowerCase().replace(/^0x/, '') === normalized,
        )
      ) {
        this.ownPostDigests.push(payloadDigest)
      }
    },
    isOwnPost(payloadDigest?: string): boolean {
      if (!payloadDigest) return false
      const normalized = payloadDigest.toLowerCase().replace(/^0x/, '')
      const digests = this.ownPostDigests || []
      return digests.some(
        d =>
          typeof d === 'string' &&
          d.toLowerCase().replace(/^0x/, '') === normalized,
      )
    },

    setEntries(messages: ForumMessage[]) {
      const snapshot = forumSnapshot(messages)
      void prefetchAuthorDisplayProfiles(
        collectPosterAddresses(snapshot.messages),
      )

      const currentMessages = this.messages
      if (
        currentMessages &&
        currentMessages.length === snapshot.messages.length &&
        currentMessages.every((m, i) => {
          const s = snapshot.messages[i]
          return (
            m.payloadDigest === s.payloadDigest &&
            m.poster === s.poster &&
            m.voteWeightWei === s.voteWeightWei &&
            m.replies?.length === s.replies?.length &&
            (m.timestamp === s.timestamp ||
              (m.timestamp instanceof Date &&
                s.timestamp instanceof Date &&
                m.timestamp.getTime() === s.timestamp.getTime()))
          )
        })
      ) {
        return
      }

      this.$patch(state => {
        state.messages = snapshot.messages
        state.index = snapshot.index
        state.topics = uniq(snapshot.messages.map(message => message.topic))
      })
    },
    setMessage(message: ForumMessage) {
      this.setEntries([
        ...this.messages.filter(
          row => row.payloadDigest !== message.payloadDigest,
        ),
        message,
      ])
    },
    setHistoricalForum(historical: boolean) {
      if (this.historicalForum === historical) return
      this.setEntries([])
      this.historicalForum = historical
    },
    invalidateRefresh() {
      refreshContexts.delete(toRaw(this.$state))
      viewRequests.delete(toRaw(this.$state))
      this.isRefreshing = false
    },
    setSelectedTopic(topic: string) {
      this.invalidateRefresh()
      this.selectedTopic = topic
    },
    pushNewTopic(topic: string) {
      this.topics.push(topic)
    },
    /**
     * Topic names one refresh asks the relay for (ticket #365). The relay only serves posts for an
     * exact topic name, so "all topics" means: the default topics, every topic the relay has
     * discovered, and any topic we already hold posts for. A non-empty `selected` narrows this to
     * that topic plus the known topics it prefixes (matching `Forum.vue`'s prefix filter).
     */
    async topicsToFetch(
      selected: string,
      isCurrent: () => boolean = () => true,
      reads?: Pick<TopicBroadcastClient, 'discoverTopics'>,
    ): Promise<string[]> {
      const discovered = await stageForumQuery(
        async () =>
          (reads ?? (await resolveForumRoute()).topics).discoverTopics(),
        isCurrent,
      )
      if (!discovered) return []
      const activeDiscovered = discovered
        .filter(entry => entry.postCount !== '0')
        .map(entry => entry.topic)
      const known = [
        ...(activeDiscovered.length > 0
          ? activeDiscovered
          : DEFAULT_TOPIC_NAMES),
        ...this.topics,
      ]
      const wanted = selected
        ? [selected, ...known.filter(name => name.startsWith(selected))]
        : known
      return uniq(wanted.filter(name => name !== ''))
    },
    async refreshMessages({
      wallet,
      topic,
    }: {
      topic: string
      wallet?: WalletHandle
    }) {
      const token = {
        wallet: wallet ? wallet.identity.address.raw.toLowerCase() : 'public',
        chain: getRelayClient(),
        revision: accountStatus.revision,
        status: accountStatus.status,
        selected: this.selectedTopic,
        duration: this.duration,
      }
      refreshContexts.set(toRaw(this.$state), token)
      const current = () =>
        refreshContexts.get(toRaw(this.$state)) === token &&
        getRelayClient() === token.chain &&
        accountStatus.revision === token.revision &&
        accountStatus.status === token.status &&
        this.selectedTopic === token.selected &&
        this.duration === token.duration
      this.isRefreshing = true
      try {
        // Bucket the since timestamp to 1 minute so fast topic switching or reloads
        // reuse the relay's cached query snapshot rather than exhausting its 16-slot capacity.
        const from = Math.floor((Date.now() - this.duration) / 60000) * 60000
        const forum = await resolveForumRoute()
        if (!current()) return false
        this.setHistoricalForum(forum.historical)
        // Keep existing signed operations while the relay serves the previous testnet.
        if (wallet && !forum.historical) resendKeptOperations(wallet, forum)
        const { topics } = forum
        const names = await this.topicsToFetch(topic, current, topics)
        if (!current()) return false
        // Sequential query staging bounds aggregate memory instead of allocating one full
        // 64 MiB client snapshot per discovered topic. Accumulate across topics and publish
        // once so mounted forum posts do not re-index and re-render N times per refresh.
        let failures = 0
        let succeeded = 0
        let firstError: unknown
        let nextMessages: ForumMessage[] = [...this.messages]
        for (const name of names) {
          try {
            const entries = await stageForumQuery(
              () =>
                topics.fetchByTopic({
                  wallet,
                  topic: name,
                  sinceMs: from,
                }),
              current,
            )
            if (!current()) return false
            if (!entries) throw new Error('Incomplete Forum query')
            nextMessages = [
              ...nextMessages.filter(message => message.topic !== name),
              ...entries,
            ]
            succeeded++
            if (
              entries.length > 0 &&
              this.messages.length === 0 &&
              names.length > 1
            ) {
              this.setEntries(nextMessages)
              this.hasFetchedOnce = true
            }
          } catch (error) {
            if (!current()) return false
            failures++
            firstError ??= error
          }
        }
        if (!current()) return false
        if (succeeded > 0 || names.length === 0) {
          this.setEntries(nextMessages)
        }
        this.hasFetchedOnce = true
        this.outageStatus =
          failures === 0
            ? 'ok'
            : failures === names.length
              ? 'outage'
              : 'degraded'
        if (failures) throw firstError
        return true
      } catch (error) {
        if (!current()) return false
        this.hasFetchedOnce = true
        if (this.outageStatus !== 'degraded') this.outageStatus = 'outage'
        throw error
      } finally {
        if (current()) this.isRefreshing = false
      }
    },
    async refreshOperationStatus({ wallet }: { wallet: WalletHandle }) {
      const forum = await resolveForumRoute()
      if (!forum.historical) await reconcileKeptOperations(wallet, forum)
    },
    async putMessage({
      wallet,
      entry,
      satoshis,
      topic,
      parentDigest,
    }: {
      wallet: WalletHandle
      entry: ForumMessageEntry
      satoshis: bigint
      topic: string
      parentDigest?: string
    }) {
      if (satoshis <= 0n || satoshis > 9223372036854775807n)
        throw new Error('Invalid Forum post amount')
      const forum = await resolveForumRoute()
      if (forum.historical)
        throw new Error(
          'Posting is paused while the forum shows the previous Lotus testnet',
        )
      let payloadDigest: string
      if (forum.lotus) {
        const lotusResult = await trySubmitLotusForumPost({
          relayBaseUrl: forum.relayBaseUrl,
          resolveNetwork: async () => forum.network,
          wallet,
          topic,
          entries: [entry],
          amountAtomic: satoshis,
          parentDigest,
        })
        if (!lotusResult.handled)
          throw new Error('Open your Lotus wallet to post in this forum')
        payloadDigest = lotusResult.payloadDigest
      } else {
        const result = await getRelayClient().topics.post({
          wallet,
          topic,
          entries: [entry],
          direction: 'up',
          voteWeightWei: satoshis,
          parentDigest,
        })
        payloadDigest = result.payloadDigest
      }
      this.recordOwnPost(payloadDigest)
      notifyOwnAddressesChanged()
      await refreshAfterBurn('post', () => this.fetchMessage({ payloadDigest }))
    },
    async fetchMessage({
      payloadDigest,
      isCurrent,
    }: {
      payloadDigest: string
      isCurrent?: () => boolean
    }) {
      // Note: `ActiveChain.topics.fetchOne` takes no `wallet` -- reading a public topic post
      // never needed a sender identity to begin with.
      const token = refreshContexts.get(toRaw(this.$state))
      const revision = accountStatus.revision
      const status = accountStatus.status
      const selected = this.selectedTopic
      const chain = getRelayClient()
      const request = {}
      const requests =
        viewRequests.get(toRaw(this.$state)) ?? new Map<string, object>()
      viewRequests.set(toRaw(this.$state), requests)
      requests.set(payloadDigest, request)
      const current = () =>
        (!isCurrent || isCurrent()) &&
        viewRequests.get(toRaw(this.$state)) === requests &&
        requests.get(payloadDigest) === request &&
        refreshContexts.get(toRaw(this.$state)) === token &&
        accountStatus.revision === revision &&
        accountStatus.status === status &&
        getRelayClient() === chain &&
        this.selectedTopic === selected
      const message = await stageForumQuery(async () => {
        const forum = await resolveForumRoute()
        if (!current()) return
        this.setHistoricalForum(forum.historical)
        return forum.topics.fetchOne(payloadDigest)
      }, current)
      if (!message) {
        console.log('could not fetch message', payloadDigest)
        return
      }
      if (isCurrent && !isCurrent()) return
      if (
        viewRequests.get(toRaw(this.$state)) !== requests ||
        requests.get(payloadDigest) !== request ||
        refreshContexts.get(toRaw(this.$state)) !== token ||
        accountStatus.revision !== revision ||
        accountStatus.status !== status ||
        getRelayClient() !== chain ||
        this.selectedTopic !== selected
      )
        return
      this.setMessage(message)
      // Need to refetch so we get the right proxy object
      return this.getMessage(payloadDigest)
    },
    setStampPreparationStatus(status: string | null) {
      this.stampPreparationStatus = status
    },
    applyOptimisticVote({
      payloadDigest,
      deltaWei,
    }: {
      payloadDigest: string
      deltaWei: bigint
    }) {
      const msg = this.index[payloadDigest]
      if (msg) {
        const current = BigInt(msg.voteWeightWei || '0')
        msg.voteWeightWei = (current + deltaWei).toString()
      }
      const inList = this.messages.find(m => m.payloadDigest === payloadDigest)
      if (inList && inList !== msg) {
        const current = BigInt(inList.voteWeightWei || '0')
        inList.voteWeightWei = (current + deltaWei).toString()
      }
    },
    rollbackOptimisticVote({
      payloadDigest,
      deltaWei,
    }: {
      payloadDigest: string
      deltaWei: bigint
    }) {
      this.applyOptimisticVote({ payloadDigest, deltaWei: -deltaWei })
    },
    async addOffering({
      wallet,
      payloadDigest,
      satoshis,
    }: {
      wallet: WalletHandle
      payloadDigest: string
      satoshis: bigint
    }) {
      console.log('voting towards message', payloadDigest, satoshis)
      const direction = satoshis >= 0n ? 'up' : 'down'
      const amountAtomic = satoshis < 0n ? -satoshis : satoshis
      const forum = await resolveForumRoute()
      if (forum.historical)
        throw new Error(
          'Voting is paused while the forum shows the previous Lotus testnet',
        )
      if (forum.lotus) {
        const lotusResult = await trySubmitLotusForumVote({
          relayBaseUrl: forum.relayBaseUrl,
          resolveNetwork: async () => forum.network,
          payloadDigest,
          direction,
          amountAtomic,
        })
        if (!lotusResult.handled)
          throw new Error('Open your Lotus wallet to vote in this forum')
      } else {
        await getRelayClient().topics.vote({
          wallet,
          payloadDigest,
          direction,
          voteWeightWei: amountAtomic,
        })
      }
      await refreshAfterBurn('vote', () => this.fetchMessage({ payloadDigest }))
    },
  },
  storage: {
    save(storage, _mutation, state): Promise<void> {
      const messages = state.messages.map(
        ({ replies: _replies, ...row }) => row,
      )
      return storage.put(
        'forum',
        JSON.stringify({ ...state, messages, index: {} }),
      )
    },
    async restore(storage): Promise<Partial<State>> {
      const deserializedForum =
        (await readStoreJson<State>(storage, 'forum')) ?? ({} as State)
      const rawMessages = Array.isArray(deserializedForum.messages)
        ? deserializedForum.messages
        : []
      const snapshot = forumSnapshot(
        rawMessages.filter(isCanonicalRestoredForumRow),
      )
      const restoredIndex: Record<string, MessageWithReplies> = {}
      for (const [digest, entry] of Object.entries(snapshot.index)) {
        if (digest in Object.prototype) continue
        Object.defineProperty(restoredIndex, digest, {
          value: entry,
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
      return {
        ...deserializedForum,
        // Restore canonical string-backed rows for instant stale-while-revalidate display while excluding legacy number-backed rows.
        messages: snapshot.messages,
        index: restoredIndex,
        voteThreshold:
          typeof deserializedForum.voteThreshold === 'string'
            ? deserializedForum.voteThreshold
            : '0',
        votePercentile:
          typeof deserializedForum.votePercentile === 'number' &&
          Number.isFinite(deserializedForum.votePercentile)
            ? Math.min(
                100,
                Math.max(0, Math.round(deserializedForum.votePercentile)),
              )
            : null,
        voteAmountDisplay:
          typeof deserializedForum.voteAmountDisplay === 'string'
            ? deserializedForum.voteAmountDisplay
            : '',
        hasFetchedOnce: snapshot.messages.length > 0,
        outageStatus: 'ok',
        historicalForum: deserializedForum.historicalForum === true,
        isRefreshing: false,
        stampPreparationStatus: null,
        ownPostDigests: Array.isArray(deserializedForum.ownPostDigests)
          ? deserializedForum.ownPostDigests
          : [],
      }
    },
  },
})
