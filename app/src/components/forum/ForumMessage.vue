<template>
  <UiCard
    class="forum-post-card q-pa-none"
    :class="{ 'q-ma-sm': !compact }"
    flat
    bordered
  >
    <UiCardSection class="column q-pa-none post-main-content">
      <forum-parent-link
        v-if="parentDigest && showParentLink"
        :digest="parentDigest"
        :label="parentLabel"
        class="q-px-md q-pt-sm"
      />
      <div
        class="post-meta-header q-px-md q-pt-sm q-pb-xs row items-center justify-between wrap"
        style="gap: 4px"
      >
        <div
          class="row items-center wrap text-caption forum-meta-secondary author-pill"
          style="gap: 4px"
        >
          <UiTooltip :content="fullTimestamp">
            <span class="text-caption forum-meta-muted row items-center">
              <span>{{ timestamp }}</span>
            </span>
          </UiTooltip>
          <span>{{ submittedByLabel }}</span>
          <UiButton
            no-caps
            flat
            dense
            size="sm"
            :to="authorRoute(message)"
            :disable="!authorRoute(message)"
            class="author-btn q-px-xs"
          >
            <div
              class="text-weight-bold"
              :class="{ 'font-mono': isAuthorAddress(message) }"
            >
              {{ authorName(message) }}
            </div>
          </UiButton>
          <account-badge
            v-if="authorAddress(message)"
            :address="authorAddress(message)"
            :account-type="authorProfile(message)?.accountType"
            :bot-role="authorProfile(message)?.botRole"
            :is-bot="authorProfile(message)?.isBot"
          />
        </div>
        <UiChip
          v-if="message.topic"
          outline
          dense
          size="sm"
          color="primary"
          class="topic-chip cursor-pointer q-ma-none"
          clickable
          @click.prevent="$emit('set-topic', message.topic)"
        >
          #{{ message.topic }}
        </UiChip>
      </div>

      <template
        v-for="(entry, index) in message.entries.filter(
          entry => entry.kind === 'post' || entry.kind === 'game',
        )"
        :key="index"
      >
        <div
          v-if="
            entry.kind === 'post' &&
            (displayTitle(entry.title) || safeExternalUrl(entry.url))
          "
          class="row items-center justify-between q-px-md q-pt-xs q-pb-xs"
        >
          <div class="col-grow post-title-wrap">
            <a
              v-if="safeExternalUrl(entry.url)"
              :href="safeExternalUrl(entry.url)!"
              target="_blank"
              rel="noopener noreferrer"
              class="text-subtitle1 text-weight-bold post-title post-title--external"
              data-test="post-external-link"
              @click="openPostUrl(entry.url, $event)"
            >
              <span>{{
                displayTitle(entry.title) || safeExternalUrl(entry.url)
              }}</span>
              <UiIcon
                name="open_in_new"
                size="15px"
                class="q-ml-xs post-external-icon"
              />
              <span
                v-if="externalUrlHost(entry.url)"
                class="post-url-domain text-caption forum-meta-muted q-ml-xs"
                data-test="post-url-domain"
                >({{ externalUrlHost(entry.url) }})</span
              >
            </a>
            <span
              v-else-if="displayTitle(entry.title)"
              class="text-subtitle1 text-weight-bold post-title-text"
            >
              {{ displayTitle(entry.title) }}
            </span>
          </div>
        </div>
        <div
          class="q-px-md q-pt-xs q-pb-sm col-grow post-body"
          v-if="entry.kind === 'post'"
        >
          <div
            class="mdstyle text-body2"
            v-external-images
            v-html="markedMessage(entry.message, entry.title)"
          />
          <game-announcement-card
            v-if="getAnnouncement(entry)"
            :announcement="getAnnouncement(entry)!"
          />
        </div>

        <div
          v-if="entry.kind === 'game'"
          class="row items-center justify-between q-px-md q-pt-xs q-pb-xs"
        >
          <div class="col-grow post-title-wrap">
            <span class="text-subtitle1 text-weight-bold post-title-text">
              {{
                entry.title || getAnnouncement(entry)?.gameName || 'Game Table'
              }}
            </span>
          </div>
        </div>
        <div
          class="q-px-md q-pt-xs q-pb-sm col-grow post-body"
          v-if="entry.kind === 'game'"
        >
          <div
            v-if="entry.message"
            class="mdstyle text-body2"
            v-external-images
            v-html="markedMessage(entry.message, entry.title)"
          />
          <game-announcement-card
            v-if="getAnnouncement(entry)"
            :announcement="getAnnouncement(entry)!"
          />
        </div>
      </template>

      <UiCardActions
        class="post-footer q-px-md q-py-sm row items-center wrap"
        style="gap: 8px"
      >
        <div
          class="forum-vote-pill row items-center no-wrap"
          data-test="forum-vote-pill"
        >
          <UiButton
            flat
            dense
            round
            size="sm"
            icon="arrow_upward"
            :aria-label="$t('a11y.voteUp')"
            :disable="isVoting || historicalForum"
            @click="addVotes(1)"
            data-test="forum-vote-up"
            class="vote-btn upvote-btn"
          />
          <div
            class="vote-weight-pill text-caption text-weight-bold text-center q-px-xs"
            :title="formatExactVoteWeight(displayedVoteWeight)"
          >
            {{ formatVoteWeight(displayedVoteWeight) }}
          </div>
          <UiButton
            flat
            dense
            round
            size="sm"
            icon="arrow_downward"
            :aria-label="$t('a11y.voteDown')"
            :disable="isVoting || historicalForum"
            @click="addVotes(-1)"
            data-test="forum-vote-down"
            class="vote-btn downvote-btn"
          />
        </div>

        <UiTooltip :content="`${message.replies.length} replies`">
          <UiButton
            unelevated
            rounded
            dense
            size="sm"
            no-caps
            icon="chat_bubble_outline"
            class="forum-action-pill comments-btn text-caption q-px-sm"
            :label="String(message.replies.length)"
            :aria-label="`${message.replies.length} replies`"
            :to="`/forum/${message.payloadDigest}`"
          />
        </UiTooltip>

        <UiButton
          v-if="!historicalForum"
          unelevated
          rounded
          dense
          size="sm"
          no-caps
          icon="reply"
          label="Reply"
          class="forum-action-pill reply-btn text-caption q-px-sm"
          :to="`/new-post/${message.payloadDigest}`"
        />

        <div
          v-if="voteStatus"
          class="text-caption text-italic row items-center"
          role="status"
          data-test="vote-status"
        >
          <UiIcon
            v-if="voteFailedShown"
            name="error_outline"
            color="negative"
            size="1.2em"
            class="q-mr-xs"
            data-test="vote-failed"
          />
          <UiIcon
            v-else-if="voteSlow"
            name="hourglass_empty"
            color="warning"
            size="1.2em"
            class="q-mr-xs"
          />
          <UiSpinner v-else size="1.2em" color="primary" class="q-mr-xs" />
          <span>{{ voteStatus }}</span>
        </div>
      </UiCardActions>

      <a-message-replies :messages="message.replies" v-if="showReplies" />
    </UiCardSection>
  </UiCard>
</template>

<script lang="ts">
import moment from 'moment'
import { accountStatus } from 'src/accounts/session'
import { defineComponent } from 'vue'
import type { PropType } from 'vue'
import { storeToRefs } from 'pinia'

import { renderMarkdown } from '../../utils/markdown'
import { isDarkTheme } from '../../utils/theme'
import { vExternalImages } from '../../utils/external-images'

import AMessageReplies from './ForumMessageReplies.vue'
import ForumParentLink from './ForumParentLink.vue'
import GameAnnouncementCard from 'components/topic/GameAnnouncementCard.vue'
import AccountBadge from 'src/components/contacts/AccountBadge.vue'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiChip,
  UiIcon,
  UiSpinner,
  UiTooltip,
} from 'src/components/ui'
import {
  authorDisplayProfile,
  getCachedAuthorDisplayProfile,
  prefetchAuthorDisplayProfiles,
} from 'src/utils/author-display-profile'
import { parseGameAnnouncement } from 'src/utils/game-announcement'

import { MessageWithReplies, useForumStore } from 'src/stores/forum'
import { useContactStore } from 'src/stores/contacts'
import { useProfileStore } from 'src/stores/my-profile'
import { useAccountWallet } from 'src/composables/useAccountWallet'
import {
  notifyBurnFailure,
  BurnRefreshError,
} from 'src/utils/burn-refresh-error'
import { useStampChain } from 'src/composables/useStampChain'
import { formatCompactAmount, formatRawAmount } from 'src/utils/chain-amount'
import { openExternalUrl } from 'src/utils/external-url'
import { FORUM_SLOW_MS, forumFailureText } from 'src/utils/forum-failure'
import {
  formatContactDisplayAddress,
  isKnownOwnAddress,
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
  useReactiveOwnAddresses,
  type PubKeyInput,
} from 'src/utils/own-address'

export default defineComponent({
  setup() {
    const forumStore = useForumStore()
    const contactStore = useContactStore()
    let profileStore:
      ReturnType<typeof useProfileStore> | { profile: Record<string, unknown> }
    try {
      profileStore = useProfileStore()
    } catch {
      profileStore = { profile: {} }
    }
    const { messages, topics, selectedTopic, historicalForum } =
      storeToRefs(forumStore)
    const { stampChain } = useStampChain()

    return {
      stampChain,
      storeMessages: messages,
      getMessage: forumStore.getMessage,
      forumStore,
      isOwnPost: (digest?: string) =>
        typeof forumStore?.isOwnPost === 'function'
          ? forumStore.isOwnPost(digest)
          : false,
      topics,
      getContactProfile: contactStore.getContactProfile,
      haveContact: contactStore.haveContact,
      selectedTopic,
      historicalForum,
      addOffering: forumStore.addOffering,
      applyOptimisticVote: forumStore.applyOptimisticVote,
      rollbackOptimisticVote: forumStore.rollbackOptimisticVote,
      setStampPreparationStatus: forumStore.setStampPreparationStatus,
      myProfile: profileStore,
      profileStore,
      ownAddress: useReactiveOwnCanonicalAddress(),
      ownAddresses: useReactiveOwnAddresses(),
    }
  },
  props: {
    message: {
      default: () => ({
        poster: undefined,
        voteWeightWei: '0',
        replies: [],
        entries: [],
        payloadDigest: undefined,
        topic: '',
      }),
      type: Object as PropType<MessageWithReplies>,
    },
    // Nested replies sit inside their parent's card, so they skip the "reply to" link.
    showParentLink: {
      default: true,
      type: Boolean,
    },
    showReplies: {
      default: true,
      type: Boolean,
    },
    compact: {
      default: false,
      type: Boolean,
    },
  },
  directives: { externalImages: vExternalImages },
  components: {
    AMessageReplies,
    ForumParentLink,
    GameAnnouncementCard,
    AccountBadge,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiChip,
    UiIcon,
    UiSpinner,
    UiTooltip,
  },
  data() {
    return {
      timeoutId: undefined as ReturnType<typeof setTimeout> | undefined,
      voteAmount: 0n,
      localVoteDelta: 0n,
      isVoting: false,
      votePreparationStatus: null as string | null,
      /** The last vote's failure in plain words, shown until the next vote. */
      voteFailure: null as string | null,
      voteSlow: false,
      voteActive: true,
      voteTarget: null as string | null,
      voteOwnerRevision: null as number | null,
      voteOwnerStatus: null as string | null,
    }
  },
  emits: ['set-topic'],
  mounted() {
    this.prefetchMessageAuthorProfiles()
  },
  watch: {
    'message.poster'() {
      this.prefetchMessageAuthorProfiles()
    },
    'message.replies'() {
      this.prefetchMessageAuthorProfiles()
    },
  },
  unmounted() {
    this.voteActive = false
    if (this.timeoutId) clearTimeout(this.timeoutId)
    if (this.voteAmount !== 0n && this.voteTarget) {
      this.rollbackOptimisticVote?.({
        payloadDigest: this.voteTarget,
        deltaWei: this.voteAmount,
      })
      this.voteAmount = 0n
      this.localVoteDelta = 0n
    }
    if (this.isVoting || this.voteAmount !== 0n) {
      this.setStampPreparationStatus?.(null)
    }
  },
  methods: {
    prefetchMessageAuthorProfiles() {
      const posters: string[] = []
      if (this.message?.poster && !this.isAuthorMe(this.message)) {
        posters.push(this.message.poster)
      }
      if (Array.isArray(this.message?.replies)) {
        for (const reply of this.message.replies) {
          if (reply?.poster && !this.isAuthorMe(reply)) {
            posters.push(reply.poster)
          }
        }
      }
      if (posters.length > 0) {
        void prefetchAuthorDisplayProfiles(posters)
      }
    },
    formatVoteWeight(value: string) {
      return formatCompactAmount(this.stampChain, value)
    },
    formatExactVoteWeight(value: string) {
      return formatRawAmount(this.stampChain, value)
    },
    safeExternalUrl(url?: string): string | null {
      const trimmed = String(url ?? '').trim()
      if (!trimmed) return null
      try {
        const parsed = new URL(trimmed)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return parsed.href
        }
        return null
      } catch {
        return null
      }
    },
    externalUrlHost(url?: string): string {
      const safe = this.safeExternalUrl(url)
      if (!safe) return ''
      try {
        return new URL(safe).hostname.replace(/^www\./, '')
      } catch {
        return ''
      }
    },
    openPostUrl(url: string | undefined, event: MouseEvent) {
      const safe = this.safeExternalUrl(url)
      if (!safe) return
      event.preventDefault()
      openExternalUrl(safe)
    },
    getAnnouncement(entry?: Parameters<typeof parseGameAnnouncement>[0]) {
      return parseGameAnnouncement(entry, this.message)
    },
    displayTitle(title?: string): string {
      const t = String(title ?? '').trim()
      if (!t || t.toLowerCase() === 'untitled') return ''
      return t
    },
    markedMessage(text?: string, title?: string) {
      let cleaned = (text ?? '').replace(
        /<!--\s*GAME_ANNOUNCEMENT:.*?-->/gs,
        '',
      )
      const trimmedTitle = String(title ?? '').trim()
      if (trimmedTitle) {
        const leadingTrimmed = cleaned.trimStart()
        if (leadingTrimmed.startsWith(trimmedTitle)) {
          const rest = leadingTrimmed.slice(trimmedTitle.length)
          if (rest.startsWith('\n') || rest.startsWith('\r\n')) {
            cleaned = rest.replace(/^(\r?\n)+/, '')
          }
        }
      }
      return renderMarkdown(cleaned, isDarkTheme.value)
    },
    formatAddress(address?: string, pubKey?: PubKeyInput): string {
      if (!address || typeof address !== 'string') {
        return 'Anonymous'
      }
      const trimmed = address.trim()
      if (!trimmed) {
        return 'Anonymous'
      }
      const display =
        pubKey && typeof formatContactDisplayAddress === 'function'
          ? formatContactDisplayAddress(trimmed, pubKey)
          : trimmed
      if (display.length <= 14) {
        return display
      }
      return `${display.slice(0, 8)}...${display.slice(-6)}`
    },
    isAuthorMe(message?: MessageWithReplies): boolean {
      const msg = message ?? this.message
      if (!msg) return false
      const msgFlags = msg as MessageWithReplies & {
        isOwn?: boolean
        isLocal?: boolean
        own?: boolean
      }
      if (msgFlags.isOwn || msgFlags.isLocal || msgFlags.own) {
        return true
      }
      if (
        msg.payloadDigest &&
        (this.isOwnPost?.(msg.payloadDigest) ||
          this.forumStore?.isOwnPost?.(msg.payloadDigest))
      ) {
        return true
      }
      const poster = msg.poster
      if (poster) {
        if (isKnownOwnAddress(poster, this.ownAddresses)) {
          return true
        }
        const own =
          typeof this.ownAddress === 'object' &&
          this.ownAddress !== null &&
          'value' in this.ownAddress
            ? (this.ownAddress as { value?: string }).value
            : this.ownAddress
        if (
          own &&
          (sameCanonicalAddress(poster, own) ||
            poster.toLowerCase() === String(own).toLowerCase())
        ) {
          return true
        }
        const profileAddr = (
          this.myProfile?.profile as { address?: string } | undefined
        )?.address
        if (
          profileAddr &&
          (sameCanonicalAddress(poster, profileAddr) ||
            poster.toLowerCase() === String(profileAddr).toLowerCase())
        ) {
          return true
        }
      }
      return false
    },
    authorName(message?: MessageWithReplies): string {
      const msg = message ?? this.message
      if (!msg) return 'Anonymous'
      if (this.isAuthorMe(msg)) {
        const profile = authorDisplayProfile(this.myProfile?.profile)
        return profile.name || profile?.username || 'You'
      }
      const profile = this.authorProfile(msg)
      if (profile?.name && profile.name !== 'Loading...') {
        return profile.name
      }
      if (profile?.username) {
        return profile.username.startsWith('@')
          ? profile.username
          : `@${profile.username}`
      }
      if (msg.poster) {
        return this.formatAddress(msg.poster, profile?.pubKey)
      }
      return 'Anonymous'
    },
    authorRoute(message?: MessageWithReplies): string | undefined {
      const msg = message ?? this.message
      if (!msg) return undefined
      if (this.isAuthorMe(msg)) {
        return '/profile'
      }
      if (msg.poster) {
        return `/chat/${msg.poster}`
      }
      return undefined
    },
    isAuthorAddress(message?: MessageWithReplies): boolean {
      const msg = message ?? this.message
      if (!msg || this.isAuthorMe(msg)) return false
      const profile = this.authorProfile(msg)
      if (
        (profile?.name && profile.name !== 'Loading...') ||
        profile?.username
      ) {
        return false
      }
      return Boolean(msg.poster)
    },
    authorAddress(message?: MessageWithReplies): string {
      const msg = message ?? this.message
      if (this.isAuthorMe(msg)) {
        const profileAddr = (
          this.myProfile?.profile as { address?: string } | undefined
        )?.address
        if (profileAddr) return profileAddr
        const own =
          typeof this.ownAddress === 'object' &&
          this.ownAddress !== null &&
          'value' in this.ownAddress
            ? (this.ownAddress as { value?: string }).value
            : this.ownAddress
        return own || msg?.poster || ''
      }
      return msg?.poster || ''
    },
    authorProfile(message?: MessageWithReplies) {
      const msg = message ?? this.message
      if (this.isAuthorMe(msg)) {
        return authorDisplayProfile(this.myProfile?.profile)
      }
      if (!msg?.poster) {
        return undefined
      }
      const contactProfile = this.haveContact(msg.poster)
        ? authorDisplayProfile(this.getContactProfile(msg.poster))
        : undefined
      const cachedProfile = getCachedAuthorDisplayProfile(msg.poster)
      if (!contactProfile && !cachedProfile) {
        return undefined
      }
      const contactName =
        contactProfile?.name && contactProfile.name !== 'Loading...'
          ? contactProfile.name
          : undefined
      const cachedName =
        cachedProfile?.name && cachedProfile.name !== 'Loading...'
          ? cachedProfile.name
          : undefined
      const name = contactName || cachedName
      const username = contactProfile?.username || cachedProfile?.username
      const accountType =
        contactProfile?.accountType ?? cachedProfile?.accountType
      const botRole = contactProfile?.botRole ?? cachedProfile?.botRole
      const isBot = contactProfile?.isBot ?? cachedProfile?.isBot
      const pubKey = contactProfile?.pubKey ?? cachedProfile?.pubKey
      if (
        !name &&
        !username &&
        accountType === undefined &&
        botRole === undefined &&
        isBot === undefined &&
        !pubKey
      ) {
        return undefined
      }
      return {
        ...(name ? { name } : {}),
        ...(username ? { username } : {}),
        ...(accountType !== undefined ? { accountType } : {}),
        ...(botRole !== undefined ? { botRole } : {}),
        ...(isBot !== undefined ? { isBot } : {}),
        ...(pubKey ? { pubKey } : {}),
      }
    },
    resolveVoteUnitValue(): bigint {
      const customDisplay = String(
        this.forumStore?.voteAmountDisplay ?? '',
      ).trim()
      if (customDisplay) {
        try {
          const parsed = this.stampChain.fromDisplayAmount(customDisplay)
          if (parsed > 0n) {
            return parsed
          }
        } catch {
          // Fall back to defaultTopicVoteAtomic
        }
      }
      return this.stampChain.defaultTopicVoteAtomic
    },
    addVotes(direction: number) {
      if (this.historicalForum) return
      if (
        this.voteTarget !== this.message.payloadDigest ||
        this.voteOwnerRevision !== accountStatus.revision ||
        this.voteOwnerStatus !== accountStatus.status
      ) {
        if (this.voteAmount !== 0n && this.voteTarget) {
          this.rollbackOptimisticVote?.({
            payloadDigest: this.voteTarget,
            deltaWei: this.voteAmount,
          })
        }
        this.voteAmount = 0n
        this.localVoteDelta = 0n
      }
      this.voteTarget = this.message.payloadDigest
      this.voteOwnerRevision = accountStatus.revision
      this.voteOwnerStatus = accountStatus.status

      const delta = BigInt(direction) * this.resolveVoteUnitValue()
      this.voteAmount += delta
      this.localVoteDelta += delta
      if (this.message?.payloadDigest) {
        this.applyOptimisticVote?.({
          payloadDigest: this.message.payloadDigest,
          deltaWei: delta,
        })
      }
      this.setStampPreparationStatus?.(this.$t('stampPreparation.voting'))

      if (this.timeoutId) {
        clearTimeout(this.timeoutId)
      }
      const digest = this.message.payloadDigest
      const revision = accountStatus.revision
      const status = accountStatus.status
      this.timeoutId = setTimeout(() => {
        if (
          !this.voteActive ||
          this.message.payloadDigest !== digest ||
          accountStatus.revision !== revision ||
          accountStatus.status !== status
        ) {
          if (this.voteAmount !== 0n && digest) {
            this.rollbackOptimisticVote?.({
              payloadDigest: digest,
              deltaWei: this.voteAmount,
            })
          }
          this.voteAmount = 0n
          this.localVoteDelta = 0n
          this.setStampPreparationStatus?.(null)
          return
        }
        void (async () => {
          if (this.voteAmount === 0n) {
            return
          }
          console.log('Adding votes', {
            payloadDigest: this.message?.payloadDigest,
            satoshis: this.voteAmount,
          })
          // The votes being sent are consumed either way: a failed burn is reported, never
          // silently kept and re-sent on top of the next click (ticket #273).
          const satoshis = this.voteAmount
          this.voteAmount = 0n
          this.isVoting = true
          this.voteFailure = null
          this.voteSlow = false
          const votingStatus = this.$t('stampPreparation.voting')
          this.votePreparationStatus = votingStatus
          this.setStampPreparationStatus?.(votingStatus)
          // A vote that takes this long says so rather than spinning without end.
          const slowTimer = setTimeout(() => {
            if (!this.isVoting || this.message.payloadDigest !== digest) return
            const slow = this.$t('stampPreparation.voteSlow')
            this.voteSlow = true
            this.votePreparationStatus = slow
            this.setStampPreparationStatus?.(slow)
          }, FORUM_SLOW_MS)
          try {
            const wallet = await useAccountWallet()
            if (
              !this.voteActive ||
              this.message.payloadDigest !== digest ||
              accountStatus.revision !== revision ||
              accountStatus.status !== status
            ) {
              this.rollbackOptimisticVote?.({
                payloadDigest: digest,
                deltaWei: satoshis,
              })
              this.localVoteDelta = 0n
              this.setStampPreparationStatus?.(null)
              return
            }
            await this.addOffering({
              wallet,
              payloadDigest: digest,
              satoshis,
            })
            this.localVoteDelta = 0n
          } catch (err) {
            if (!(err instanceof BurnRefreshError)) {
              this.rollbackOptimisticVote?.({
                payloadDigest: digest,
                deltaWei: satoshis,
              })
              this.localVoteDelta = 0n
            }
            if (!(err instanceof BurnRefreshError))
              this.voteFailure = forumFailureText(err, key => this.$t(key))
            notifyBurnFailure(err, key => this.$t(key))
          } finally {
            clearTimeout(slowTimer)
            this.voteSlow = false
            this.isVoting = false
            this.votePreparationStatus = null
            this.setStampPreparationStatus?.(null)
          }
        })()
      }, 1_000)
    },
  },
  computed: {
    submittedByLabel(): string {
      return 'submitted by'
    },
    displayedVoteWeight(): string {
      const storeMessage = this.message?.payloadDigest
        ? this.getMessage(this.message.payloadDigest)
        : undefined
      if (storeMessage?.voteWeightWei !== undefined) {
        return storeMessage.voteWeightWei
      }
      return (
        BigInt(this.message?.voteWeightWei || '0') + this.localVoteDelta
      ).toString()
    },
    voteFailedShown(): boolean {
      return !!this.voteFailure && !this.isVoting && this.voteAmount === 0n
    },
    voteStatus(): string | null {
      if (this.voteFailedShown) {
        return this.voteFailure
      }
      if (this.votePreparationStatus) {
        return this.votePreparationStatus
      }
      if (this.isVoting || this.voteAmount !== 0n) {
        return this.$t('stampPreparation.voting')
      }
      return null
    },
    timestamp() {
      if (!this.message || !this.message.timestamp) {
        return ''
      }
      return moment(this.message.timestamp).fromNow()
    },
    fullTimestamp() {
      return this.message
        ? moment(this.message?.timestamp).format('YYYY-MM-DD HH:mm:ss')
        : ''
    },
    parentDigest() {
      return this.message?.parentDigest
    },
    parentMessage() {
      return this.parentDigest ? this.getMessage(this.parentDigest) : null
    },
    parentLabel(): string {
      const parent = this.parentMessage
      if (!parent) return ''
      const title = parent.entries.find(entry => entry.kind === 'post')?.title
      return this.displayTitle(title) || this.authorName(parent)
    },
    messages() {
      return this.storeMessages.filter((message: MessageWithReplies) =>
        message.entries.some(entry => entry.kind === 'post'),
      )
    },
  },
})
</script>

<style lang="scss" scoped>
.forum-meta-secondary,
.forum-meta-muted {
  color: var(--q-color-text-secondary);
}

.forum-post-card {
  border-radius: 12px;
  border: 1px solid var(--q-color-border, rgba(0, 0, 0, 0.08));
  background: var(--q-card-bg, #ffffff);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
  transition:
    transform 0.15s ease,
    box-shadow 0.15s ease,
    border-color 0.15s ease;
  overflow: hidden;

  &:hover {
    border-color: rgba(0, 0, 0, 0.16);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.06);
  }
}

body.body--dark .forum-post-card {
  background: #1c1613;
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);

  &:hover {
    border-color: rgba(255, 255, 255, 0.18);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  }
}

.forum-vote-pill {
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.05);
  padding: 2px 6px;
}

body.body--dark .forum-vote-pill {
  background: rgba(255, 255, 255, 0.08);
}

.forum-action-pill {
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.05);
  color: inherit;
  transition:
    background 0.15s ease,
    color 0.15s ease;
  &:hover:not(:disabled) {
    background: rgba(0, 0, 0, 0.1);
  }
}

body.body--dark .forum-action-pill {
  background: rgba(255, 255, 255, 0.08);
  &:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.14);
  }
}

.vote-btn {
  opacity: 0.7;
  transition:
    opacity 0.15s ease,
    color 0.15s ease,
    background 0.15s ease;
  &:hover:not(:disabled) {
    opacity: 1;
  }
}
.upvote-btn:hover:not(:disabled) {
  color: #ff5722 !important;
  background: rgba(255, 87, 34, 0.1);
}
.downvote-btn:hover:not(:disabled) {
  color: #7c4dff !important;
  background: rgba(124, 77, 255, 0.1);
}

.vote-weight-pill {
  font-size: 0.75rem;
  letter-spacing: -0.02em;
}

.post-title {
  color: var(--q-color-text);
  text-decoration: none;
  transition: color 0.15s ease;
}

.post-title:hover {
  color: var(--q-primary);
  text-decoration: underline;
}

.post-title--external {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
}

.post-external-icon {
  vertical-align: -2px;
  opacity: 0.72;
}

.post-url-domain {
  font-weight: 400;
}

.topic-chip {
  font-weight: 600;
  transition: opacity 0.15s ease;
  &:hover {
    opacity: 0.85;
  }
}

:deep() .mdstyle img {
  max-width: 100%;
  max-height: 448px;
}
:deep() .mdstyle pre,
code,
table {
  max-width: 100%;
  white-space: pre-wrap;
}
:deep() .mdstyle p {
  max-width: 100%;
  word-break: break-word;
  line-height: 1.5;
  margin-bottom: 0.5rem;
}
:deep() .mdstyle h1,
h2,
h3,
h4 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
</style>
