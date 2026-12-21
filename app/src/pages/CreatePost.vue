<template>
  <!-- Rendered inside ForumLayout.vue's page container; do not nest a second layout container. -->
  <UiCard class="create-post-card q-ma-none">
    <div
      v-if="parentDigest && !parentMessage"
      class="q-pa-md"
      role="status"
      aria-live="polite"
      data-test="parent-resolution-status"
    >
      <span v-if="parentLoading">
        {{ $t('stampPreparation.replyParentLoading') }}
      </span>
      <span v-else>
        {{ $t('stampPreparation.replyParentUnavailable') }}
      </span>
      <UiButton
        ref="retryParentButton"
        class="q-ml-sm"
        flat
        dense
        :label="$t('stampPreparation.retryReplyParent')"
        :disable="parentLoading"
        :loading="parentLoading"
        @click="loadParent"
        data-test="retry-parent"
      />
    </div>
    <UiForm class="create-post-form" @submit="post">
      <UiCardSection class="create-post-fields">
        <div class="create-post-meta-grid" data-test="post-meta-grid">
          <UiInput
            :label="$t('forum.offering')"
            v-model="offering"
            data-test="post-offering"
            :suffix="chainUnit"
            :rules="[validateOffering]"
            lazy-rules
            @update:model-value="offeringEdited = true"
          />
          <UiCombobox
            :label="$t('forum.topic')"
            :placeholder="$t('forum.topic')"
            data-test="post-topic"
            :disabled="!!parentDigest"
            :model-value="topic"
            :options="filteredTopics"
            :empty-text="$t('forum.noResults')"
            allow-custom
            :rules="[validateTopicRule]"
            lazy-rules
            @update:model-value="setTopic"
            @update:search-term="onTopicSearchTerm"
            @create-value="handleCreateTopic"
          />
        </div>
        <UiInput
          :label="$t('forum.postTitle')"
          v-model="title"
          data-test="post-title"
        />
        <UiInput
          :label="$t('forum.url')"
          v-model="url"
          data-test="post-url"
          :rules="[
            val => !val || validateUrl(String(val)) || $t('forum.invalidUrl'),
          ]"
          lazy-rules
        />
        <div class="create-post-editor">
          <div class="post-editor-header row items-center justify-between">
            <div
              class="post-editor-tabs row items-center no-wrap"
              role="tablist"
              :aria-label="$t('forum.message')"
            >
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                role="tab"
                :aria-selected="editorTab === 'write'"
                :color="editorTab === 'write' ? 'primary' : undefined"
                :class="[
                  'post-editor-tab',
                  { 'post-editor-tab--active': editorTab === 'write' },
                ]"
                :label="$t('forum.message')"
                data-test="editor-tab-write"
                @click="editorTab = 'write'"
              />
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                role="tab"
                :aria-selected="editorTab === 'preview'"
                :color="editorTab === 'preview' ? 'primary' : undefined"
                :class="[
                  'post-editor-tab',
                  { 'post-editor-tab--active': editorTab === 'preview' },
                ]"
                :label="$t('forum.messagePreview')"
                data-test="editor-tab-preview"
                @click="editorTab = 'preview'"
              />
            </div>
            <div
              v-show="editorTab === 'write'"
              class="post-editor-toolbar row items-center q-gutter-xs"
              role="toolbar"
              :aria-label="$t('forum.editor.toolbar')"
            >
              <UiTooltip :text="$t('forum.editor.bold')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="format_bold"
                  :aria-label="$t('a11y.formatBold')"
                  data-test="format-bold"
                  @mousedown.prevent
                  @click="applyFormat('bold')"
                />
              </UiTooltip>
              <UiTooltip :text="$t('forum.editor.italic')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="format_italic"
                  :aria-label="$t('a11y.formatItalic')"
                  data-test="format-italic"
                  @mousedown.prevent
                  @click="applyFormat('italic')"
                />
              </UiTooltip>
              <UiTooltip :text="$t('forum.editor.heading')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="title"
                  :aria-label="$t('a11y.formatHeading')"
                  data-test="format-heading"
                  @mousedown.prevent
                  @click="applyFormat('heading')"
                />
              </UiTooltip>
              <UiTooltip :text="$t('forum.editor.quote')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="format_quote"
                  :aria-label="$t('a11y.formatQuote')"
                  data-test="format-quote"
                  @mousedown.prevent
                  @click="applyFormat('quote')"
                />
              </UiTooltip>
              <UiTooltip :text="$t('forum.editor.code')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="code"
                  :aria-label="$t('a11y.formatCode')"
                  data-test="format-code"
                  @mousedown.prevent
                  @click="applyFormat('code')"
                />
              </UiTooltip>
              <UiTooltip :text="$t('forum.editor.bullet')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="format_list_bulleted"
                  :aria-label="$t('a11y.formatBullet')"
                  data-test="format-bullet"
                  @mousedown.prevent
                  @click="applyFormat('bullet')"
                />
              </UiTooltip>
              <UiTooltip :text="$t('forum.editor.link')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="link"
                  :aria-label="$t('a11y.formatLink')"
                  data-test="format-link"
                  @mousedown.prevent
                  @click="applyFormat('link')"
                />
              </UiTooltip>
              <UiSeparator
                vertical
                inset
                class="q-mx-xs post-editor-toolbar-divider"
              />
              <UiTooltip :text="$t('forum.editor.attachImage')">
                <UiButton
                  flat
                  dense
                  round
                  size="sm"
                  icon="image"
                  :aria-label="$t('a11y.attachPostImage')"
                  :loading="attachingImage"
                  data-test="attach-post-image"
                  @mousedown.prevent
                  @click="triggerImageUpload"
                />
              </UiTooltip>
              <input
                ref="imageFileInput"
                type="file"
                accept="image/*"
                class="hidden"
                data-test="post-image-input"
                @change="onImageFileSelected"
              />
            </div>
          </div>
          <div
            v-if="attachments.length > 0"
            class="attachment-chips-bar row items-center q-gutter-xs q-py-xs"
            data-test="attachment-chips-bar"
          >
            <UiTooltip
              v-for="att in attachments"
              :key="att.id"
              :text="$t('forum.editor.removeAttachment')"
            >
              <UiChip
                removable
                dense
                outline
                color="primary"
                class="attachment-chip"
                data-test="attachment-chip"
                :data-attachment-id="att.id"
                @remove="removeAttachment(att.id)"
              >
                <UiAvatar
                  size="18px"
                  square
                  class="attachment-chip__thumb q-mr-xs"
                >
                  <img :src="att.dataUrl" alt="" />
                </UiAvatar>
                <span class="ellipsis" style="max-width: 140px">{{
                  att.name
                }}</span>
                <span class="text-caption create-post-muted q-ml-xs"
                  >({{ formatAttachmentSize(att.sizeBytes) }})</span
                >
              </UiChip>
            </UiTooltip>
          </div>
          <div v-show="editorTab === 'write'" class="create-post-write-pane">
            <UiInput
              ref="messageInput"
              :label="$t('forum.message')"
              v-model="message"
              data-test="post-message"
              type="textarea"
              class="create-post-textarea"
              @paste="onMessagePaste"
              @drop.prevent="onMessageDrop"
            />
          </div>
          <div
            v-if="editorTab === 'preview'"
            class="create-post-preview-pane"
            role="tabpanel"
            data-test="post-preview-pane"
          >
            <span
              v-if="message.trim()"
              class="mdstyle"
              v-external-images
              v-html="markedMessage"
            />
            <span v-else class="text-caption create-post-muted">
              {{ $t('forum.messagePreview') }}
            </span>
          </div>
        </div>
      </UiCardSection>
      <UiCardActions align="right" class="create-post-actions">
        <div
          v-if="preparationStatus"
          class="text-caption q-mr-sm row items-center"
          role="status"
          data-test="post-status"
        >
          <UiSpinner
            v-if="!postSlow"
            size="1.2em"
            color="primary"
            class="q-mr-xs"
          />
          <UiIcon v-else name="hourglass_empty" class="q-mr-xs" />
          <span>{{ preparationStatus }}</span>
        </div>
        <div
          v-else-if="postFailure"
          class="text-caption text-negative q-mr-sm row items-center"
          role="alert"
          data-test="post-failed"
        >
          <UiIcon name="error_outline" class="q-mr-xs" />
          <span>{{ postFailure }}</span>
        </div>
        <div
          v-if="outcomeUnknown"
          class="text-caption q-mr-sm"
          role="status"
          data-test="post-outcome-unknown"
        >
          {{ $t('stampPreparation.postOutcomeUnknown') }}
        </div>
        <UiButton
          v-if="outcomeUnknown"
          :label="$t('stampPreparation.refreshStatus')"
          data-test="post-status-refresh"
          :loading="refreshingStatus"
          :disable="refreshingStatus"
          @click="refreshPostStatus"
        />
        <UiButton
          ref="composeFocusTarget"
          @click="back"
          flat
          :label="$t('forum.back')"
          color="primary"
          class="q-ma-sm"
          :disable="posting"
          data-test="compose-focus-target"
        />
        <UiButton
          type="submit"
          data-test="post-submit"
          :label="$t('forum.post')"
          color="primary"
          class="q-ma-sm"
          :disable="
            posting ||
            outcomeUnknown ||
            (!!parentDigest && !parentMessage) ||
            !canSubmitPost
          "
          :loading="posting"
        />
      </UiCardActions>
    </UiForm>
  </UiCard>

  <UiCard class="q-ma-sm" v-if="parentMessage">
    <UiCardSection>{{ $t('forum.replyingTo') }}</UiCardSection>
    <a-message
      :message="parentMessage"
      :show-replies="false"
      :show-parent-link="false"
      :compact="true"
    />
  </UiCard>
</template>

<script lang="ts">
import { goBack } from 'src/utils/navigation'
import { isDarkTheme } from 'src/utils/theme'
import { defineComponent, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiChip,
  UiCombobox,
  UiForm,
  UiIcon,
  UiInput,
  UiSeparator,
  UiSpinner,
  UiTooltip,
} from 'src/components/ui'

import { renderMarkdown } from '../utils/markdown'
import { vExternalImages } from '../utils/external-images'
import {
  applyMarkdownFormat,
  compressPostImage,
  insertImageMarkdown,
  expandAttachmentTokens,
  removeAttachmentReferences,
  tokenizeAttachmentDataUrls,
  formatAttachmentSize,
  type MarkdownFormatAction,
  type PostAttachment,
} from 'src/utils/post-editor'
import { useForumStore } from 'src/stores/forum'
import { useAccountWallet } from 'src/composables/useAccountWallet'
import type { ChainAdapter } from '@frank/wallet/chain/chain-adapter'
import {
  getActiveStampChain,
  useStampChain,
} from 'src/composables/useStampChain'
import type { WalletHandle } from '@frank/wallet/chain'
import { displayToRawAmount } from 'src/utils/chain-amount'
import { accountStatus } from '../accounts/session'
import type { ForumPostReservationStatus } from 'src/stores/forum'

import { useTopicStore } from 'src/stores/topics'
import { topicOptions } from 'src/utils/topic-options'
import AMessage from '../components/forum/ForumMessage.vue'
import { errorNotify, infoNotify } from 'src/utils/notifications'
import { submitPost } from 'src/utils/submit-post'
import { FORUM_SLOW_MS, forumFailureText } from 'src/utils/forum-failure'
import {
  clearForumPostDraft,
  loadForumPostDraft,
  saveForumPostDraft,
} from 'src/utils/draft-storage'

function validateTopic(value: unknown): true | string {
  if (typeof value !== 'string' || !/^[a-z0-9.-]+$/.test(value)) {
    return 'Only numbers, lowercase, periods and dashes allowed'
  }
  return (
    !value.split('.').some(segment => segment.length === 0) ||
    'Topic segments not allowed to be empty'
  )
}

function validateTopicInput(value: unknown): true | string {
  if (value === null || value === undefined || value === '') return true
  return validateTopic(value)
}

export default defineComponent({
  setup() {
    const forum = useForumStore()
    const walletRevision = ref(0)
    watch(
      () => [accountStatus.revision, accountStatus.status],
      () => {
        walletRevision.value += 1
      },
    )
    const { topics, getMessage, selectedTopic, historicalForum } =
      storeToRefs(forum)
    const { stampChain } = useStampChain()
    return {
      topicStore: useTopicStore(),
      stampChain,
      getMessage: getMessage,
      availableTopics: topics,
      selectedTopic,
      historicalForum,
      walletRevision,
      pushNewTopic: forum.pushNewTopic,
      postMessage: forum.putMessage,
      fetchMessage: forum.fetchMessage,
      getPostReservationId: forum.getPostReservationId,
      reservePostSubmission: forum.reservePostSubmission,
      releasePostSubmission: forum.releasePostSubmission,
      markPostSubmissionOutcomeUnknown: forum.markPostSubmissionOutcomeUnknown,
      getPostReservationStatus: forum.getPostReservationStatus,
    }
  },
  directives: { externalImages: vExternalImages },
  components: {
    AMessage,
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiChip,
    UiCombobox,
    UiForm,
    UiIcon,
    UiInput,
    UiSeparator,
    UiSpinner,
    UiTooltip,
  },
  emits: ['setTopic'],
  props: {},
  data() {
    const forum = useForumStore()
    const routeParent = this.$route.params.parentDigest
    const parentDigest =
      typeof routeParent === 'string' ? routeParent : undefined
    const destinationKey = parentDigest ? `reply:${parentDigest}` : 'top-level'
    const savedDraft = loadForumPostDraft(destinationKey)
    const topLevelTopic =
      !parentDigest && savedDraft?.topLevelTopicWasEdited && savedDraft.topic
        ? savedDraft.topic
        : forum.selectedTopic
    const chain = getActiveStampChain()
    return {
      offering:
        savedDraft?.offering ||
        chain.toDisplayAmount(chain.defaultTopicVoteAtomic),
      offeringEdited: Boolean(savedDraft?.offering),
      topic: parentDigest
        ? (forum.getMessage(parentDigest)?.topic ?? '')
        : topLevelTopic,
      topLevelTopic,
      topLevelTopicWasEdited: Boolean(
        !parentDigest && savedDraft?.topLevelTopicWasEdited,
      ),
      topics: [] as string[],
      topicSearchTerm: '',
      rejectedCustomTopic: null as string | null,
      title: savedDraft?.title ?? '',
      url: savedDraft?.url ?? null,
      message: savedDraft?.message ?? '',
      editorTab: 'write' as 'write' | 'preview',
      parentDigest,
      posting: false,
      attachingImage: false,
      outcomeUnknown: false,
      refreshingStatus: false,
      preparationStatus: null as string | null,
      postSlow: false,
      postFailure: null as string | null,
      activeSubmissionId: null as number | null,
      componentMounted: false,
      routeEpoch: 0,
      parentRouteEpoch: 0,
      parentLoading: false,
      nextParentRequestId: 0,
      activeParentRequestId: null as number | null,
      nextParentFocusHandoffId: 0,
      parentFocusHandoffId: null as number | null,
      activeWallet: null as WalletHandle | null,
      attachments: savedDraft?.attachments ?? ([] as PostAttachment[]),
    }
  },
  mounted() {
    this.componentMounted = true
    if (this.parentDigest && !this.parentMessage) {
      void this.loadParent()
    } else {
      void this.syncSubmissionUi(this.parentDigest)
    }
  },
  beforeUnmount() {
    this.componentMounted = false
    this.routeEpoch += 1
    this.parentRouteEpoch += 1
    this.activeSubmissionId = null
    this.refreshingStatus = false
    this.parentFocusHandoffId = null
  },
  computed: {
    effectiveStampChain(): ChainAdapter {
      return this.stampChain ?? getActiveStampChain()
    },
    chainUnit(): string {
      return this.effectiveStampChain.unit
    },
    currentReservationStatus(): ForumPostReservationStatus | undefined {
      if (!this.activeWallet) return undefined
      return this.getPostReservationStatus({
        wallet: this.activeWallet,
        destination: this.submissionDestination(this.parentDigest),
      })
    },
    // Topics seen in posts, plus the default and relay-discovered ones the topic store tracks.
    knownTopics(): string[] {
      return [...this.availableTopics, ...this.topicStore.getTopics]
    },
    filteredTopics(): string[] {
      return topicOptions('', this.knownTopics)
    },
    markedMessage() {
      const text: string = expandAttachmentTokens(
        this.message,
        this.attachments,
      )
      return renderMarkdown(text, isDarkTheme.value)
    },
    parentMessage() {
      return this.parentDigest ? this.getMessage(this.parentDigest) : undefined
    },
    currentReservationId() {
      if (!this.activeWallet) return undefined
      return this.getPostReservationId({
        wallet: this.activeWallet,
        destination: this.submissionDestination(this.parentDigest),
      })
    },
    canSubmitPost(): boolean {
      if (this.historicalForum) return false
      if (this.validateOffering(this.offering) !== true) return false
      if (validateTopic(this.topic) !== true) return false
      if (this.url && !this.validateUrl(this.url)) return false
      if (this.parentDigest) return true
      return (
        this.title.trim().length > 0 ||
        this.message.trim().length > 0 ||
        (this.url ?? '').trim().length > 0 ||
        this.attachments.length > 0
      )
    },
  },
  watch: {
    '$route.params.parentDigest'(nextParentDigest: unknown) {
      this.syncParentDigest(
        typeof nextParentDigest === 'string' ? nextParentDigest : undefined,
      )
    },
    'parentMessage'(nextParent: { topic: string } | undefined) {
      if (this.parentDigest && nextParent) {
        const retryButton = this.$refs.retryParentButton as
          { $el?: HTMLElement } | HTMLElement | undefined
        const retryElement =
          retryButton instanceof HTMLElement ? retryButton : retryButton?.$el
        const retryOwnedFocus = retryElement?.contains(document.activeElement)
        const handoffId = retryOwnedFocus
          ? ++this.nextParentFocusHandoffId
          : null
        const handoff =
          handoffId !== null
            ? {
                parentDigest: this.parentDigest,
                parentRouteEpoch: this.parentRouteEpoch,
                handoffId,
              }
            : null
        // A valid parent makes every in-flight request for this route redundant. Revoke its
        // completion authority before either the request that populated the shared store or a
        // newer retry can settle and interfere with the resolved-parent UI.
        this.activeParentRequestId = null
        this.parentFocusHandoffId = handoff?.handoffId ?? null
        this.parentLoading = false
        this.topic = nextParent.topic
        void this.syncSubmissionUi(this.parentDigest)
        if (handoff) void this.handoffResolvedParentFocus(handoff)
      }
    },
    'currentReservationId'(nextReservationId: number | undefined) {
      if (nextReservationId === undefined) {
        this.posting = false
        this.outcomeUnknown = false
        this.preparationStatus = null
      } else if (this.activeSubmissionId !== nextReservationId) {
        // A reservation this instance does not own is live for this destination
        // (remount, duplicate attempt, or a sibling instance). Render its state.
        this.syncCurrentReservationUi()
      }
    },
    'currentReservationStatus'(nextStatus) {
      // A reservation this instance does not own can flip from in-flight to
      // outcome-unknown while this page is mounted (the owner instance settles
      // elsewhere). Re-render the destination's truthful state.
      if (
        nextStatus !== undefined &&
        this.activeSubmissionId !== this.currentReservationId
      ) {
        this.syncCurrentReservationUi()
      }
    },
    'selectedTopic'(nextTopic: string) {
      if (!this.parentDigest && !this.topLevelTopicWasEdited) {
        this.topLevelTopic = nextTopic
        this.topic = nextTopic
      }
    },
    'walletRevision'() {
      this.refreshingStatus = false
      this.routeEpoch += 1
      this.activeSubmissionId = null
      this.activeWallet = null
      this.posting = false
      this.outcomeUnknown = false
      this.preparationStatus = null
      if (!this.parentDigest || this.parentMessage) {
        void this.syncSubmissionUi(this.parentDigest)
      }
    },
    'title'() {
      this.persistDraft()
    },
    'url'() {
      this.persistDraft()
    },
    'topic'() {
      this.persistDraft()
    },
    'effectiveStampChain.chainId'() {
      if (!this.offeringEdited) {
        this.offering = this.effectiveStampChain.toDisplayAmount(
          this.effectiveStampChain.defaultTopicVoteAtomic,
        )
      }
    },
    'offering'() {
      this.persistDraft()
    },
    'message'() {
      this.persistDraft()
    },
    'attachments': {
      deep: true,
      handler() {
        this.persistDraft()
      },
    },
  },
  methods: {
    persistDraft() {
      const dest = this.submissionDestination(this.parentDigest)
      saveForumPostDraft(dest, {
        title: this.title,
        url: this.url,
        topic: this.topic,
        topLevelTopicWasEdited: this.topLevelTopicWasEdited,
        offering: String(this.offering ?? ''),
        message: this.message,
        attachments: this.attachments,
      })
    },
    async refreshPostStatus() {
      if (this.refreshingStatus) return
      const routeEpoch = this.routeEpoch
      const revision = this.walletRevision
      const current = () =>
        this.componentMounted &&
        this.routeEpoch === routeEpoch &&
        this.walletRevision === revision
      this.refreshingStatus = true
      try {
        const wallet = await useAccountWallet()
        if (!current()) return
        await useForumStore().refreshOperationStatus({ wallet })
        // Reconciliation does not prove which session reservation completed; retain unknown
        // ownership until an exact operation result can identify it.
      } catch (error) {
        if (current()) {
          // Checking failed; the post's outcome is still unknown, so nothing here says it failed.
          errorNotify(error, {
            fallbackKey: 'stampPreparation.postStatusCheckFailed',
          })
        }
      } finally {
        if (current()) this.refreshingStatus = false
      }
    },
    validateOffering(value: unknown) {
      const invalid =
        typeof this.$t === 'function'
          ? this.$t('forum.invalidAmount')
          : 'Invalid amount'
      try {
        const str = String(value ?? '').trim()
        if (!str) return invalid
        const amount = displayToRawAmount(this.effectiveStampChain, str)
        return (amount > 0n && amount <= 9223372036854775807n) || invalid
      } catch {
        return invalid
      }
    },
    validateTopicRule(value: unknown): true | string {
      if (value === null || value === undefined || value === '') return true
      if (typeof value !== 'string' || !/^[a-z0-9.-]+$/.test(value)) {
        return typeof this.$t === 'function'
          ? this.$t('forum.topicInvalidChars')
          : 'Only numbers, lowercase, periods and dashes allowed'
      }
      if (value.split('.').some(segment => segment.length === 0)) {
        return typeof this.$t === 'function'
          ? this.$t('forum.topicEmptySegment')
          : 'Topic segments not allowed to be empty'
      }
      return true
    },
    submissionDestination(parentDigest: string | undefined) {
      return parentDigest ? `reply:${parentDigest}` : 'top-level'
    },
    syncCurrentReservationUi() {
      const reservationId = this.currentReservationId
      const outcomeUnknown =
        reservationId !== undefined &&
        this.currentReservationStatus === 'outcome-unknown'
      this.posting = reservationId !== undefined && !outcomeUnknown
      this.outcomeUnknown = outcomeUnknown
      this.preparationStatus = this.posting
        ? this.$t('stampPreparation.posting')
        : null
    },
    async syncSubmissionUi(parentDigest: string | undefined) {
      const requestedDestination = this.submissionDestination(parentDigest)
      const requestedEpoch = this.routeEpoch
      const requestedWalletRevision = this.walletRevision
      let walletPromise: ReturnType<typeof useAccountWallet>
      try {
        walletPromise = useAccountWallet()
        const wallet = await walletPromise
        if (
          !this.componentMounted ||
          this.routeEpoch !== requestedEpoch ||
          this.walletRevision !== requestedWalletRevision ||
          this.submissionDestination(this.parentDigest) !== requestedDestination
        ) {
          return
        }
        this.activeWallet = wallet
        this.syncCurrentReservationUi()
      } catch {
        if (
          this.componentMounted &&
          this.routeEpoch === requestedEpoch &&
          this.walletRevision === requestedWalletRevision &&
          this.submissionDestination(this.parentDigest) === requestedDestination
        ) {
          this.activeWallet = null
          this.syncCurrentReservationUi()
        }
      }
    },
    syncParentDigest(parentDigest: string | undefined) {
      this.persistDraft()
      this.refreshingStatus = false
      this.postFailure = null
      this.routeEpoch += 1
      this.parentRouteEpoch += 1
      this.parentFocusHandoffId = null
      this.parentDigest = parentDigest
      const savedDraft = loadForumPostDraft(
        this.submissionDestination(parentDigest),
      )
      if (savedDraft) {
        this.title = savedDraft.title
        this.url = savedDraft.url
        this.message = savedDraft.message
        this.attachments = savedDraft.attachments
      }
      if (parentDigest) {
        this.topic = this.getMessage(parentDigest)?.topic ?? ''
      } else {
        if (savedDraft?.topLevelTopicWasEdited && savedDraft.topic) {
          this.topLevelTopicWasEdited = true
          this.topLevelTopic = savedDraft.topic
        } else if (!this.topLevelTopicWasEdited) {
          this.topLevelTopic = this.selectedTopic
        }
        this.topic = this.topLevelTopic
      }
      if (parentDigest && !this.parentMessage) {
        this.activeWallet = null
        this.posting = false
        this.outcomeUnknown = false
        this.preparationStatus = null
        void this.loadParent()
      } else {
        this.parentLoading = false
        void this.syncSubmissionUi(parentDigest)
      }
    },
    async loadParent() {
      const requestedParent = this.parentDigest
      if (!requestedParent || this.getMessage(requestedParent)) return
      const requestedParentRouteEpoch = this.parentRouteEpoch
      const requestId = ++this.nextParentRequestId
      this.parentFocusHandoffId = null
      this.activeParentRequestId = requestId
      const retryButton = this.$refs.retryParentButton as
        { $el?: HTMLElement } | HTMLElement | undefined
      const retryElement =
        retryButton instanceof HTMLElement ? retryButton : retryButton?.$el
      const retryOwnedFocus = retryElement?.contains(document.activeElement)
      this.parentLoading = true
      try {
        await this.fetchMessage({
          payloadDigest: requestedParent,
          isCurrent: () =>
            this.componentMounted &&
            this.parentRouteEpoch === requestedParentRouteEpoch &&
            this.parentDigest === requestedParent &&
            this.activeParentRequestId === requestId,
        })
      } catch (err) {
        // The visible terminal state supplies the retry path.
        if (
          this.componentMounted &&
          this.parentRouteEpoch === requestedParentRouteEpoch &&
          this.parentDigest === requestedParent &&
          this.activeParentRequestId === requestId
        ) {
          // Relay text is not shown; the notice is the generic one.
          errorNotify(err)
        }
      } finally {
        const ownsParentRequest = () =>
          this.componentMounted &&
          this.parentRouteEpoch === requestedParentRouteEpoch &&
          this.parentDigest === requestedParent &&
          this.activeParentRequestId === requestId
        if (ownsParentRequest()) {
          this.parentLoading = false
          if (retryOwnedFocus) {
            await this.$nextTick()
            if (ownsParentRequest()) {
              const activeElement = document.activeElement
              const hasConnectedFocus =
                activeElement instanceof Element &&
                activeElement !== document.body &&
                activeElement.isConnected
              if (!hasConnectedFocus) {
                const focusTarget = this.parentMessage
                  ? this.$refs.composeFocusTarget
                  : this.$refs.retryParentButton
                const targetElement =
                  focusTarget instanceof HTMLElement
                    ? focusTarget
                    : (focusTarget as { $el?: HTMLElement } | undefined)?.$el
                targetElement?.focus()
              }
            }
          }
          if (ownsParentRequest()) this.activeParentRequestId = null
        }
      }
    },
    async handoffResolvedParentFocus(handoff: {
      parentDigest: string
      parentRouteEpoch: number
      handoffId: number
    }) {
      await this.$nextTick()
      if (this.parentFocusHandoffId !== handoff.handoffId) return
      this.parentFocusHandoffId = null
      if (
        !this.componentMounted ||
        this.parentRouteEpoch !== handoff.parentRouteEpoch ||
        this.parentDigest !== handoff.parentDigest ||
        !this.parentMessage
      ) {
        return
      }
      const activeElement = document.activeElement
      const hasConnectedFocus =
        activeElement instanceof Element &&
        activeElement !== document.body &&
        activeElement.isConnected
      if (!hasConnectedFocus) {
        const focusTarget = this.$refs.composeFocusTarget as
          { $el?: HTMLElement } | HTMLElement | undefined
        const targetElement =
          focusTarget instanceof HTMLElement ? focusTarget : focusTarget?.$el
        targetElement?.focus()
      }
    },
    setTopic(topic: string | null) {
      if (this.parentDigest) return
      if (topic !== null && this.rejectedCustomTopic === topic) {
        this.rejectedCustomTopic = null
        return
      }
      this.rejectedCustomTopic = null
      this.topLevelTopicWasEdited = true
      this.topLevelTopic = topic ?? ''
      this.topic = this.topLevelTopic
    },
    markTopicEdited() {
      if (!this.parentDigest) {
        this.topLevelTopicWasEdited = true
      }
    },
    onTopicSearchTerm(query: string) {
      this.topicSearchTerm = query
      this.markTopicEdited()
    },
    handleCreateTopic(val: string) {
      if (validateTopic(val) === true) {
        this.rejectedCustomTopic = null
        if (!this.availableTopics.includes(val)) {
          this.pushNewTopic(val)
        }
      } else {
        this.rejectedCustomTopic = val
      }
    },
    sameWalletIdentity(left: WalletHandle | null, right: WalletHandle) {
      return (
        left?.identity.address.raw.toLowerCase() ===
        right.identity.address.raw.toLowerCase()
      )
    },
    filterTopics(inputTopic: string, update: (arg: () => void) => void) {
      update(() => {
        this.topics = topicOptions(inputTopic, this.knownTopics)
      })
    },
    validateTopic,
    validateTopicInput,
    createValue(
      val: string,
      done: (item?: string, mode?: 'add' | 'add-unique' | 'toggle') => void,
    ) {
      if (validateTopic(val) === true) {
        if (!this.availableTopics.includes(val)) {
          this.pushNewTopic(val)
        }
        done(val, 'add-unique')
      }
    },
    async post() {
      if (this.parentDigest && !this.parentMessage) return

      const submittedTopic = this.topic
      const submittedParentDigest = this.parentDigest
      let submittedOffering: bigint
      try {
        submittedOffering = displayToRawAmount(
          this.effectiveStampChain,
          this.offering.toString(),
        )
      } catch (err) {
        // Wallet text is not shown; the notice is the generic one.
        errorNotify(err as Error)
        return
      }
      const submittedDestination = this.submissionDestination(
        submittedParentDigest,
      )
      const submissionEpoch = this.routeEpoch
      const submissionWalletRevision = this.walletRevision
      const trimmedUrl = typeof this.url === 'string' ? this.url.trim() : ''
      const entry = {
        kind: 'post' as const,
        title: this.title,
        url: trimmedUrl || undefined,
        message: expandAttachmentTokens(this.message, this.attachments),
      }
      let walletPromise: ReturnType<typeof useAccountWallet>
      let wallet: WalletHandle
      try {
        walletPromise = useAccountWallet()
        wallet = await walletPromise
      } catch (err) {
        // Wallet text is not shown; the notice is the generic one.
        errorNotify(err as Error)
        return
      }
      const ownsCurrentUi = () => {
        return (
          this.componentMounted &&
          this.routeEpoch === submissionEpoch &&
          this.walletRevision === submissionWalletRevision &&
          this.submissionDestination(this.parentDigest) === submittedDestination
        )
      }
      if (ownsCurrentUi()) {
        this.activeWallet = wallet
      }
      const submissionId = this.reservePostSubmission({
        wallet,
        destination: submittedDestination,
      })
      if (submissionId === undefined) {
        if (ownsCurrentUi()) this.syncCurrentReservationUi()
        return
      }
      const postingStatus = this.$t('stampPreparation.posting')
      if (ownsCurrentUi()) {
        this.activeSubmissionId = submissionId
        this.posting = true
        this.postSlow = false
        this.postFailure = null
        this.preparationStatus = postingStatus
      }
      const ownsSubmission = () =>
        this.componentMounted &&
        this.activeSubmissionId === submissionId &&
        this.routeEpoch === submissionEpoch
      // No indefinite spinner: after a while without an answer, say so.
      const slowTimer = setTimeout(() => {
        if (!ownsSubmission()) return
        this.postSlow = true
        this.preparationStatus = this.$t('stampPreparation.postSlow')
      }, FORUM_SLOW_MS)
      console.log('posting message', entry)
      let retainReservation = false
      let failure: unknown
      try {
        const outcome = await submitPost({
          submit: async () => {
            try {
              await this.postMessage({
                wallet,
                entry,
                satoshis: submittedOffering,
                topic: submittedTopic,
                parentDigest: submittedParentDigest,
              })
            } catch (err) {
              failure = err
              throw err
            }
          },
          errorNotify,
          infoNotify,
          failureText: err => forumFailureText(err, key => this.$t(key)),
          onOutcome: outcome => {
            retainReservation = outcome === 'unknown-outcome'
            if (outcome === 'retryable-failure' && ownsSubmission()) {
              this.postFailure = forumFailureText(failure, key => this.$t(key))
            }
            if (outcome === 'submitted') {
              clearForumPostDraft(submittedDestination)
            } else if (outcome === 'unknown-outcome') {
              // The paid call may have landed: keep the reservation but mark it
              // so every mounted instance of this destination renders the
              // terminal unknown state instead of a false ongoing post.
              this.markPostSubmissionOutcomeUnknown({
                wallet,
                destination: submittedDestination,
                reservationId: submissionId,
              })
            }
          },
          navigateBack: () => {
            if (
              this.componentMounted &&
              this.activeSubmissionId === submissionId &&
              this.routeEpoch === submissionEpoch &&
              this.sameWalletIdentity(this.activeWallet, wallet) &&
              this.submissionDestination(this.parentDigest) ===
                submittedDestination
            ) {
              this.back()
            }
          },
          messages: {
            created: this.$t('stampPreparation.postCreated', {
              topic: submittedTopic,
            }),
            refreshFailed: this.$t('stampPreparation.postedRefreshFailed'),
          },
        })
        retainReservation = outcome === 'unknown-outcome'
      } finally {
        clearTimeout(slowTimer)
        if (ownsSubmission()) this.postSlow = false
        if (!retainReservation) {
          this.releasePostSubmission({
            wallet,
            destination: submittedDestination,
            reservationId: submissionId,
          })
        }
        if (
          ownsCurrentUi() &&
          this.activeSubmissionId === submissionId &&
          this.sameWalletIdentity(this.activeWallet, wallet)
        ) {
          this.activeSubmissionId = null
          this.syncCurrentReservationUi()
        }
      }
    },
    getTextareaElement(): HTMLTextAreaElement | HTMLInputElement | null {
      const comp = this.$refs.messageInput as
        | {
            $el?: HTMLElement
            nativeEl?: HTMLTextAreaElement | HTMLInputElement
          }
        | HTMLTextAreaElement
        | HTMLInputElement
        | undefined
      if (!comp) return null
      if (
        comp instanceof HTMLTextAreaElement ||
        comp instanceof HTMLInputElement
      ) {
        return comp
      }
      if (comp.nativeEl) return comp.nativeEl
      if (comp.$el && typeof comp.$el.querySelector === 'function') {
        return comp.$el.querySelector('textarea, input')
      }
      return null
    },
    applyFormat(action: MarkdownFormatAction) {
      const textarea = this.getTextareaElement()
      const start = textarea?.selectionStart ?? this.message.length
      const end = textarea?.selectionEnd ?? this.message.length
      const res = applyMarkdownFormat(this.message, start, end, action)
      this.message = res.text
      this.$nextTick(() => {
        if (textarea && typeof textarea.focus === 'function') {
          textarea.focus()
          if (typeof textarea.setSelectionRange === 'function') {
            textarea.setSelectionRange(res.selectionStart, res.selectionEnd)
          }
        }
      })
    },
    triggerImageUpload() {
      const input = this.$refs.imageFileInput as HTMLInputElement | undefined
      if (input) {
        input.value = ''
        input.click()
      }
    },
    async onImageFileSelected(event: Event) {
      const target = event.target as HTMLInputElement
      const file = target?.files?.[0]
      if (file) {
        await this.attachImageFile(file)
      }
    },
    async onMessagePaste(event: ClipboardEvent) {
      const items = event.clipboardData?.items
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile()
            if (file) {
              event.preventDefault()
              await this.attachImageFile(file)
              return
            }
          }
        }
      }

      const text =
        typeof event.clipboardData?.getData === 'function'
          ? event.clipboardData.getData('text/plain')
          : undefined
      if (text && text.includes('data:image/')) {
        const tokenized = tokenizeAttachmentDataUrls(text, this.attachments)
        if (tokenized.attachments.length > this.attachments.length) {
          event.preventDefault()
          this.attachments = tokenized.attachments
          const textarea = this.getTextareaElement()
          const start = textarea?.selectionStart ?? this.message.length
          const end = textarea?.selectionEnd ?? this.message.length
          const before = this.message.slice(0, start)
          const after = this.message.slice(end)
          this.message = before + tokenized.text + after
          const newPos = start + tokenized.text.length
          this.$nextTick(() => {
            if (textarea && typeof textarea.focus === 'function') {
              textarea.focus()
              if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(newPos, newPos)
              }
            }
          })
        }
      }
    },
    async onMessageDrop(event: DragEvent) {
      const files = event.dataTransfer?.files
      if (!files || files.length === 0) return
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        if (file.type.startsWith('image/')) {
          event.preventDefault()
          await this.attachImageFile(file)
          return
        }
      }
    },
    async attachImageFile(file: File) {
      if (!file.type.startsWith('image/')) {
        errorNotify(new Error('forum.editor.invalidImageType'), {
          safeMessage: this.$t('forum.editor.invalidImageType'),
        })
        return
      }
      this.attachingImage = true
      try {
        const compressed = await compressPostImage(file)
        const textarea = this.getTextareaElement()
        const start = textarea?.selectionStart ?? this.message.length
        const end = textarea?.selectionEnd ?? this.message.length
        const alt = file.name ? file.name.replace(/\.[^/.]+$/, '') : 'image'

        let maxId = 0
        for (const att of this.attachments) {
          const n = parseInt(att.id, 10)
          if (!isNaN(n) && n > maxId) maxId = n
        }
        const nextId = String(maxId + 1)
        const attachment: PostAttachment = {
          id: nextId,
          name: file.name || `image-${nextId}`,
          dataUrl: compressed.dataUrl,
          sizeBytes:
            compressed.bytes ??
            Math.round(
              ((compressed.dataUrl.split(',')[1] || '').length * 3) / 4,
            ),
        }
        this.attachments.push(attachment)

        const res = insertImageMarkdown(
          this.message,
          start,
          end,
          alt,
          `attachment:${nextId}`,
        )
        this.message = res.text
        this.$nextTick(() => {
          if (textarea && typeof textarea.focus === 'function') {
            textarea.focus()
            if (typeof textarea.setSelectionRange === 'function') {
              textarea.setSelectionRange(res.selectionStart, res.selectionEnd)
            }
          }
        })
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes('exceeds')) {
          errorNotify(new Error('forum.editor.imageTooLarge'), {
            safeMessage: this.$t('forum.editor.imageTooLarge'),
          })
        } else {
          errorNotify(new Error('forum.editor.imageError'), {
            safeMessage: this.$t('forum.editor.imageError'),
          })
        }
      } finally {
        this.attachingImage = false
      }
    },
    removeAttachment(id: string) {
      this.attachments = this.attachments.filter(a => a.id !== id)
      this.message = removeAttachmentReferences(this.message, id)
    },
    formatAttachmentSize(bytes: number) {
      return formatAttachmentSize(bytes)
    },
    back() {
      goBack(
        this.$router,
        this.parentDigest ? `/forum/${this.parentDigest}` : '/forum',
      )
    },
    validateUrl(val: string) {
      try {
        const parsed = new URL(val.trim())
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch {
        return false
      }
    },
  },
})
</script>

<style scoped>
.create-post-card {
  padding: 4px 8px;
}

.create-post-fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}

.create-post-meta-grid {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) minmax(200px, 2fr);
  gap: 12px;
  align-items: start;
}

.create-post-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.post-editor-header {
  gap: 8px;
  flex-wrap: wrap;
  border-bottom: 1px solid
    var(--ui-border-subtle, var(--q-color-border, rgba(128, 128, 128, 0.2)));
  padding-bottom: 4px;
}

.post-editor-tabs {
  gap: 4px;
}

.post-editor-tab {
  border-bottom: 2px solid transparent;
  border-radius: 0;
}

.post-editor-tab--active {
  border-bottom-color: var(--q-primary, var(--ui-accent-primary, currentColor));
  font-weight: 600;
}

.create-post-textarea :deep(textarea) {
  min-height: 220px;
  max-height: 55vh;
  overflow-y: auto;
  overscroll-behavior: auto;
  resize: vertical;
}

.attachment-chip {
  align-items: center;
  padding-top: 2px;
  padding-bottom: 2px;
}

.attachment-chip :deep(.ui-chip__content) {
  display: inline-flex;
  align-items: center;
  line-height: 1.2;
}

.attachment-chip__thumb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  border-radius: 3px;
  overflow: hidden;
  vertical-align: middle;
}

.attachment-chip__thumb :deep(img),
.attachment-chip__thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.create-post-preview-pane {
  min-height: 220px;
  padding: 12px;
  border: 1px solid
    var(--ui-border-subtle, var(--q-color-border, rgba(128, 128, 128, 0.2)));
  border-radius: 6px;
  background: var(--q-color-bg-surface, var(--ui-surface-subtle, transparent));
  overflow-wrap: break-word;
}

.create-post-actions {
  padding: 4px 12px 8px;
}

.create-post-muted {
  color: var(--q-color-text-secondary);
}
:deep() .mdstyle img {
  max-width: 100%;
  max-height: 448px;
}
:deep() .mdstyle pre code {
  /*overflow-wrap: break-word;*/
  max-width: 100%;
  white-space: pre-wrap;
}
:deep() .mdstyle table {
  /*overflow-wrap: break-word;*/
  max-width: 100%;
  white-space: pre-wrap;
}
:deep() .mdstyle p {
  max-width: 100%;
  word-break: break-word;
}
:deep() .mdstyle h1 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
:deep() .mdstyle h2 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
:deep() .mdstyle h3 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
:deep() .mdstyle h4 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}

@media (max-width: 600px) {
  .create-post-meta-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}

@media (max-width: 480px) {
  .post-editor-toolbar-divider {
    display: none;
  }
}
</style>
