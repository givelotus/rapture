<template>
  <div class="forum-layout-root column no-wrap full-height">
    <UiDrawer
      v-model="showForumDrawer"
      side="right"
      bordered
      class="forum-settings-drawer"
      :breakpoint="drawerBreakpoint"
    >
      <forum-drawer />
    </UiDrawer>

    <UiHeader class="forum-layout-header">
      <UiToolbar class="q-pl-sm">
        <UiButton
          v-if="isThreadRoute"
          class="q-px-sm no-shrink"
          flat
          dense
          @click="navigateBack"
          icon="arrow_back"
          :aria-label="$t('a11y.backToForum')"
          data-test="forum-back"
        />
        <!-- A thread or new post gets back, and only back; the navigation menu belongs to
        top-level pages so back and hamburger never appear side-by-side. -->
        <UiButton
          v-else
          v-show="narrow || !myDrawerOpen"
          class="q-px-sm no-shrink"
          flat
          dense
          @click="toggleSettingsDrawerOpen"
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          :aria-expanded="myDrawerOpen"
          data-test="forum-menu"
        />
        <!-- Narrow: the title is just "#topic" and gives way (ellipsis) before any button does. -->
        <div class="ui-toolbar__title h6 forum-toolbar-title">
          <div
            v-if="narrow"
            class="ellipsis"
            :class="{ 'cursor-pointer': isThreadRoute }"
            data-test="forum-compact-title"
            @click="isThreadRoute && navigateBack()"
          >
            <template v-if="isNewPostRoute">{{ $t('forum.newPost') }}</template>
            <template v-else-if="selectedTopic">#{{ selectedTopic }}</template>
            <template v-else-if="isThreadRoute">{{
              $t('forum.thread')
            }}</template>
            <template v-else>{{ $t('leftDrawer.forum') }}</template>
          </div>
          <div
            v-else-if="isThreadRoute"
            class="row items-center no-wrap cursor-pointer"
            @click="navigateBack"
            data-test="forum-breadcrumb"
          >
            <span>{{ $t('leftDrawer.forum') }}</span>
            <UiIcon name="chevron_right" size="1em" class="q-mx-xs" />
            <span v-if="isNewPostRoute" data-test="forum-new-post-title">{{
              $t('forum.newPost')
            }}</span>
            <span v-else-if="selectedTopic" data-test="forum-thread-topic">
              #{{ selectedTopic }}
            </span>
            <span v-else class="text-body2 forum-thread-label">{{
              $t('forum.thread')
            }}</span>
          </div>
          <div
            v-else-if="selectedTopic"
            class="row items-center no-wrap"
            data-test="forum-topic-header"
          >
            <span
              class="cursor-pointer"
              @click="clearTopic"
              data-test="forum-breadcrumb-root"
              >{{ $t('leftDrawer.forum') }}</span
            >
            <UiIcon name="chevron_right" size="1em" class="q-mx-xs" />
            <span data-test="forum-active-topic">#{{ selectedTopic }}</span>
          </div>
          <span v-else>{{ $t('leftDrawer.forum') }}</span>
        </div>
        <!-- Writing a post: the forum's list controls do not apply. -->
        <UiButton
          v-if="!isNewPostRoute"
          icon="refresh"
          :aria-label="$t('a11y.forumRefresh')"
          flat
          class="q-mx-none q-pa-sm no-shrink"
          data-test="forum-refresh"
          :loading="isRefreshing"
          @click="refreshContent"
        />
        <UiButton
          v-if="!isNewPostRoute && !historicalForum"
          flat
          icon="post_add"
          class="q-mx-none q-pa-sm no-shrink"
          to="/new-post"
          :aria-label="$t('a11y.newPost')"
        />
        <extension-popout-btn class="no-shrink" />
        <UiButton
          v-if="!isNewPostRoute"
          icon="settings"
          flat
          :aria-label="$t('a11y.forumSettings')"
          :aria-expanded="showForumDrawer"
          class="q-mx-none q-pa-sm no-shrink"
          @click="showForumDrawer = !showForumDrawer"
        />
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="overflow-hidden">
      <UiPage class="full-height">
        <UiScrollArea
          ref="chatScroll"
          class="q-px-sm absolute full-width full-height"
          data-scroll-key="forum"
          @wheel.capture="pullWithWheel"
          :content-style="{
            display: 'flex',
            flexDirection: 'column',
            minHeight: '100%',
          }"
        >
          <div
            class="forum-refresh-surface"
            data-test="forum-pull-to-refresh"
            @touchstart.capture="onTouchStart"
            @touchmove.capture="onTouchMove"
            @touchend.capture="onTouchEnd"
            @touchcancel.capture="onTouchCancel"
          >
            <div v-if="historicalForum" class="q-pa-sm q-mb-sm" role="status">
              {{ $t('forum.previousTestnet') }}
            </div>
            <router-view @set-topic="setTopic" />
          </div>
        </UiScrollArea>
        <div
          v-if="
            activePullDistance > 0 ||
            wheelRefreshing ||
            touchRefreshing ||
            refreshResult
          "
          class="forum-wheel-refresh row no-wrap items-center shadow-2"
          :class="refreshResult === 'error' ? 'text-negative' : 'text-primary'"
          data-test="forum-wheel-refresh"
          aria-hidden="true"
        >
          <UiSpinner v-if="wheelRefreshing || touchRefreshing" size="24px" />
          <UiIcon
            v-else-if="refreshResult"
            :name="
              refreshResult === 'success' ? 'check_circle' : 'error_outline'
            "
            size="24px"
          />
          <UiProgress
            v-else
            :value="Math.min(1, activePullDistance / 100)"
            size="4px"
            rounded
            class="forum-pull-progress"
          />
          <span>{{
            refreshAnnouncement ||
            (pullReady
              ? $t('forum.releaseToRefresh')
              : $t('forum.pullToRefresh'))
          }}</span>
        </div>
        <span
          class="forum-refresh-announcement"
          data-test="forum-refresh-announcement"
          role="status"
          aria-live="polite"
          >{{ refreshAnnouncement }}</span
        >
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { defineComponent, onBeforeUnmount } from 'vue'

import { useMyDrawerOpen } from '../composables/useMyDrawerOpen'
import { storeToRefs } from 'pinia'

import { useForumStore } from 'src/stores/forum'
import { useTopicStore } from 'src/stores/topics'
import { peekAccountWallet } from 'src/composables/useAccountWallet'
import { accountStatus } from 'src/accounts/session'
import type { RelayProtocolClient } from '@frank/wallet/chain'
import { getRelayClient } from 'src/composables/useRelayClient'

import ForumDrawer from '../components/panels/ForumDrawer.vue'
import ExtensionPopoutBtn from '../components/navigation/ExtensionPopoutBtn.vue'
import { DRAWER_BREAKPOINT, isNarrowWidth } from '../utils/layout'
import { getEffectiveScreenWidth } from '../utils/mobile-viewport-scale'
import { backDismissible, goBack } from '../utils/navigation'
import { routeForumTopic, showForumTopic } from '../utils/forum-topic'
import { useBreakpoints } from 'src/utils/platform'
import {
  UiButton,
  UiDrawer,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiProgress,
  UiScrollArea,
  UiSpinner,
  UiToolbar,
} from 'src/components/ui'

const MIN_REFRESH_FEEDBACK_MS = 700
const RESULT_FEEDBACK_MS = 900
const WHEEL_RELEASE_DELAY_MS = 300
const TOUCH_PULL_THRESHOLD_PX = 80

type RefreshFeedbackContext = {
  topic: string
  duration: number
  revision: number
  status: typeof accountStatus.status
  chain: RelayProtocolClient
}

export default defineComponent({
  // Phone Back closes these overlays (utils/navigation).
  mixins: [
    backDismissible({
      isOpen: vm => Boolean(vm.showForumDrawer && vm.narrow),
      close: vm => {
        vm.showForumDrawer = false
      },
    }),
  ],
  data() {
    return {
      showForumDrawer: false,
      drawerBreakpoint: DRAWER_BREAKPOINT,
      wheelPullDistance: 0,
      wheelStartedAtTop: false,
      wheelLastAt: 0,
      wheelCooldownUntil: 0,
      wheelRefreshing: false,
      wheelRefreshRevision: 0,
      wheelReleaseTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      touchPullDistance: 0,
      touchStartedAtTop: false,
      touchStartX: 0,
      touchStartY: 0,
      touchRefreshing: false,
      refreshResult: '' as '' | 'success' | 'error',
      refreshResultTimer: undefined as
        ReturnType<typeof setTimeout> | undefined,
    }
  },
  setup() {
    // legacy UI ignores a pan that starts on a natively draggable image/link,
    // including touch pans. Suspend native drag for this touch only; mouse
    // dragging and the element's original attribute survive the gesture.
    let touchDragTarget: HTMLElement | undefined
    let touchDragAttribute: string | null = null
    function restoreTouchDrag() {
      if (!touchDragTarget) return
      if (touchDragAttribute === null) {
        touchDragTarget.removeAttribute('draggable')
      } else {
        touchDragTarget.setAttribute('draggable', touchDragAttribute)
      }
      touchDragTarget = undefined
    }
    function prepareTouchRefresh(event: TouchEvent) {
      restoreTouchDrag()
      const target = event.target
      if (target instanceof HTMLElement && target.draggable) {
        touchDragTarget = target
        touchDragAttribute = target.getAttribute('draggable')
        target.draggable = false
      }
    }
    onBeforeUnmount(restoreTouchDrag)

    const forumStore = useForumStore()
    const topicStore = useTopicStore()
    const {
      topics,
      selectedTopic,
      duration,
      outageStatus,
      isRefreshing,
      historicalForum,
    } = storeToRefs(forumStore)
    const breakpoints = useBreakpoints()

    return {
      prepareTouchRefresh,
      restoreTouchDrag,
      myDrawerOpen: useMyDrawerOpen(),
      screenWidth: breakpoints.width,
      refreshMessages: forumStore.refreshMessages,
      getRefreshRequestToken: forumStore.getRefreshRequestToken,
      setSelectedTopic: forumStore.setSelectedTopic,
      // Ticket #72: `refreshDiscoveredTopics` merges relay-discovered topics into `useTopicStore`
      // (the store `AddTopic.vue` and the drawers' topic lists read from, distinct from this
      // layout's own `forumStore`) alongside its hardcoded `defaultTopics` fallback. Wired here
      // (this layout's `mounted()` below) rather than at global app startup: unlike ticket #49's
      // curated contacts (which matter immediately, before the user picks a screen), a topic list
      // is only relevant once someone has actually opened the Forum -- this layout wraps every
      // Forum-area route (`Forum.vue` and the post pages via `router-view`), so its `mounted()` hook is
      // this codebase's real "the user opened the Forum" moment.
      refreshDiscoveredTopics: topicStore.refreshDiscoveredTopics,
      topics,
      storeSelectedTopic: selectedTopic,
      duration,
      outageStatus,
      isRefreshing,
      historicalForum,
    }
  },
  components: {
    ForumDrawer,
    ExtensionPopoutBtn,
    UiButton,
    UiDrawer,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiProgress,
    UiScrollArea,
    UiSpinner,
    UiToolbar,
  },
  emits: ['toggleMyDrawerOpen'],
  created() {
    // The topic filter is the forum's address (`?topic=`): the store follows it.
    this.followRouteTopic()
  },
  mounted() {
    void this.refreshContent()
    // Fire-and-forget: `refreshDiscoveredTopics` already fails soft (never throws, see
    // `stores/topics.ts`), so there's nothing meaningful to await or catch here -- matches
    // `refreshContent`'s own un-awaited call just above.
    this.refreshDiscoveredTopics()
  },
  beforeUnmount() {
    this.clearWheelFeedback()
  },
  watch: {
    '$route.fullPath'() {
      this.clearWheelFeedback()
      if (this.followRouteTopic()) void this.refreshContent()
    },
  },
  methods: {
    clearWheelFeedback() {
      this.resetWheelPull()
      this.resetTouchPull()
      this.wheelRefreshRevision++
      this.wheelRefreshing = false
      this.touchRefreshing = false
      this.clearRefreshResult()
    },
    resetTouchPull() {
      this.touchPullDistance = 0
      this.touchStartedAtTop = false
      this.touchStartX = 0
      this.touchStartY = 0
    },
    getScrollTarget(): HTMLElement | null {
      return (
        (
          this.$refs.chatScroll as
            { getScrollTarget(): HTMLElement | null } | undefined
        )?.getScrollTarget() ?? null
      )
    },
    onTouchStart(event: TouchEvent) {
      this.prepareTouchRefresh(event)
      this.resetTouchPull()
      if (
        this.isNewPostRoute ||
        !event.touches ||
        event.touches.length !== 1 ||
        this.isRefreshing ||
        this.wheelRefreshing ||
        this.touchRefreshing
      )
        return
      const scroll = this.getScrollTarget()
      if (scroll && scroll.scrollTop !== 0) return
      const touch = event.touches[0]
      this.touchStartedAtTop = true
      this.touchStartX = touch.clientX
      this.touchStartY = touch.clientY
    },
    onTouchMove(event: TouchEvent) {
      if (
        !this.touchStartedAtTop ||
        !event.touches ||
        event.touches.length !== 1 ||
        this.isRefreshing ||
        this.wheelRefreshing ||
        this.touchRefreshing
      )
        return
      const scroll = this.getScrollTarget()
      if (scroll && scroll.scrollTop !== 0) {
        this.resetTouchPull()
        return
      }
      const touch = event.touches[0]
      const dx = touch.clientX - this.touchStartX
      const dy = touch.clientY - this.touchStartY
      if (dy <= 0 || Math.abs(dx) >= dy) {
        this.touchPullDistance = 0
        return
      }
      this.touchPullDistance = Math.min(140, dy)
      if (dy > 8 && event.cancelable) event.preventDefault()
    },
    onTouchEnd() {
      this.restoreTouchDrag()
      const ready =
        this.touchStartedAtTop &&
        this.touchPullDistance >= TOUCH_PULL_THRESHOLD_PX
      this.resetTouchPull()
      if (
        !ready ||
        this.isRefreshing ||
        this.wheelRefreshing ||
        this.touchRefreshing
      )
        return
      this.touchRefreshing = true
      this.pullToRefresh(() => {
        this.touchRefreshing = false
      })
    },
    onTouchCancel() {
      this.restoreTouchDrag()
      this.resetTouchPull()
    },
    clearRefreshResult() {
      if (this.refreshResultTimer !== undefined)
        clearTimeout(this.refreshResultTimer)
      this.refreshResultTimer = undefined
      this.refreshResult = ''
    },
    showRefreshResult(succeeded: boolean) {
      this.clearRefreshResult()
      this.refreshResult = succeeded ? 'success' : 'error'
      this.refreshResultTimer = setTimeout(() => {
        this.refreshResult = ''
        this.refreshResultTimer = undefined
      }, RESULT_FEEDBACK_MS)
    },
    async waitForRefreshFeedback(startedAt: number) {
      const remaining =
        MIN_REFRESH_FEEDBACK_MS - (performance.now() - startedAt)
      if (remaining > 0)
        await new Promise<void>(resolve => setTimeout(resolve, remaining))
    },
    captureRefreshContext(): RefreshFeedbackContext {
      return {
        topic: this.selectedTopic,
        duration: this.duration,
        revision: accountStatus.revision,
        status: accountStatus.status,
        chain: getRelayClient(),
      }
    },
    canShowRefreshResult(
      context: RefreshFeedbackContext,
      succeeded: boolean | undefined,
      requestToken: object | undefined,
    ): succeeded is boolean {
      return (
        succeeded !== undefined &&
        requestToken !== undefined &&
        this.getRefreshRequestToken() === requestToken &&
        !this.isRefreshing &&
        this.selectedTopic === context.topic &&
        this.duration === context.duration &&
        accountStatus.revision === context.revision &&
        accountStatus.status === context.status &&
        getRelayClient() === context.chain &&
        (succeeded === false || this.outageStatus === 'ok')
      )
    },
    resetWheelPull() {
      if (this.wheelReleaseTimer !== undefined)
        clearTimeout(this.wheelReleaseTimer)
      this.wheelReleaseTimer = undefined
      this.wheelPullDistance = 0
      this.wheelStartedAtTop = false
      this.wheelLastAt = 0
    },
    pullWithWheel(event: WheelEvent) {
      if (this.isNewPostRoute) {
        this.resetWheelPull()
        return
      }
      const scroll = (
        this.$refs.chatScroll as { getScrollTarget(): HTMLElement } | undefined
      )?.getScrollTarget()
      if (!scroll) return
      const now = performance.now()
      // A wheel burst has no release event. A quiet interval marks finger lift;
      // a burst that began below the top never turns into a refresh on reaching it.
      if (
        this.wheelLastAt === 0 ||
        now - this.wheelLastAt > WHEEL_RELEASE_DELAY_MS
      ) {
        this.resetWheelPull()
        this.wheelStartedAtTop = scroll.scrollTop === 0
      }
      this.wheelLastAt = now
      if (this.wheelReleaseTimer !== undefined)
        clearTimeout(this.wheelReleaseTimer)
      this.wheelReleaseTimer = undefined
      if (
        event.ctrlKey ||
        (event.target instanceof Element &&
          Boolean(
            event.target.closest('input, textarea, [contenteditable="true"]'),
          )) ||
        event.deltaMode !== 0 ||
        event.deltaY >= 0 ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
        scroll.scrollTop !== 0 ||
        this.wheelRefreshing ||
        Boolean(this.refreshResult) ||
        this.isRefreshing ||
        now < this.wheelCooldownUntil
      ) {
        this.wheelStartedAtTop = false
        this.wheelPullDistance = 0
        return
      }
      if (!this.wheelStartedAtTop) return
      event.preventDefault()
      this.wheelPullDistance = Math.min(
        140,
        this.wheelPullDistance - event.deltaY,
      )
      this.wheelReleaseTimer = setTimeout(() => {
        const ready = this.wheelPullReady
        this.resetWheelPull()
        if (!ready || this.isRefreshing || this.wheelRefreshing) return
        this.wheelCooldownUntil = performance.now() + 1000
        this.wheelRefreshing = true
        const revision = ++this.wheelRefreshRevision
        const startedAt = performance.now()
        const context = this.captureRefreshContext()
        const refresh = this.refreshContent()
        const requestToken = this.getRefreshRequestToken()
        void (async () => {
          const succeeded = await refresh
          await this.waitForRefreshFeedback(startedAt)
          if (this.wheelRefreshRevision !== revision) return
          this.wheelRefreshing = false
          if (this.canShowRefreshResult(context, succeeded, requestToken))
            this.showRefreshResult(succeeded)
        })()
      }, WHEEL_RELEASE_DELAY_MS)
    },
    toggleSettingsDrawerOpen() {
      this.$emit('toggleMyDrawerOpen')
    },
    pullToRefresh(done?: () => void) {
      const wasTouchRefreshing = this.touchRefreshing
      this.clearWheelFeedback()
      this.touchRefreshing = wasTouchRefreshing
      const revision = ++this.wheelRefreshRevision
      const startedAt = performance.now()
      const context = this.captureRefreshContext()
      const refresh = this.refreshContent()
      const requestToken = this.getRefreshRequestToken()
      void (async () => {
        const succeeded = await refresh
        await this.waitForRefreshFeedback(startedAt)
        if (done) done()
        if (
          this.wheelRefreshRevision === revision &&
          this.canShowRefreshResult(context, succeeded, requestToken)
        )
          this.showRefreshResult(succeeded)
      })()
    },
    async refreshContent() {
      try {
        const wallet = peekAccountWallet()
        const applied = await this.refreshMessages({
          wallet,
          topic: this.selectedTopic,
        })
        return applied ? true : undefined
      } catch {
        // Handled: forumStore records outageStatus; no unhandled browser exception
        return false
      }
    },
    /** The topic a post names (its chip): the forum filtered to it. */
    async setTopic(text: string) {
      await showForumTopic(this.$router, text)
    },
    /**
     * On the forum's list, the store's topic is the one its address names. True when that
     * changed it (the posts are then read again).
     */
    followRouteTopic(): boolean {
      if (this.$route?.path !== '/forum') return false
      const topic = routeForumTopic(this.$route)
      if (topic === this.storeSelectedTopic) return false
      this.setSelectedTopic(topic)
      return true
    },
    // The thread's (or new post's) back arrow: Back, or the forum when this was opened directly.
    navigateBack() {
      goBack(this.$router, '/forum')
    },
    clearTopic() {
      void showForumTopic(this.$router, '')
    },
  },
  computed: {
    activePullDistance(): number {
      return Math.max(this.wheelPullDistance, this.touchPullDistance)
    },
    refreshAnnouncement(): string {
      if (this.wheelRefreshing || this.touchRefreshing)
        return this.$t('forum.refreshing')
      if (this.refreshResult === 'success') return this.$t('forum.refreshed')
      if (this.refreshResult === 'error') return this.$t('forum.refreshFailed')
      return ''
    },
    wheelPullReady(): boolean {
      return this.wheelPullDistance >= 100
    },
    pullReady(): boolean {
      return (
        this.wheelPullReady || this.touchPullDistance >= TOUCH_PULL_THRESHOLD_PX
      )
    },
    narrow(): boolean {
      return isNarrowWidth(getEffectiveScreenWidth(this.screenWidth))
    },
    isNewPostRoute(): boolean {
      return Boolean(this.$route?.path?.startsWith('/new-post'))
    },
    isThreadRoute(): boolean {
      return (
        Boolean(this.$route?.params?.payloadDigest) ||
        Boolean(this.$route?.params?.parentDigest) ||
        Boolean(
          this.$route?.path?.startsWith('/forum/') &&
          this.$route?.path !== '/forum',
        ) ||
        Boolean(this.$route?.path?.startsWith('/new-post'))
      )
    },
    selectedTopic(): string {
      return this.storeSelectedTopic
    },
  },
})
</script>

<style scoped>
.forum-layout-root {
  flex: 1 1 0%;
  min-height: 0;
  width: 100%;
  height: 100%;
}

/* Span the Forum header across the docked right settings drawer (hHh layout)
   so there is never an empty cutout above the right drawer. */
.forum-layout-root :deep(.forum-layout-header) {
  width: calc(100% + var(--ui-drawer-right-width, 0px));
  margin-right: calc(-1 * var(--ui-drawer-right-width, 0px));
}

.forum-layout-root :deep(.forum-settings-drawer) {
  background: var(
    --q-color-bg-surface,
    var(--ui-surface-subtle, var(--q-color-background, #ffffff))
  );
  border-inline-start: 1px solid
    var(--ui-border-subtle, var(--q-color-border, rgba(128, 128, 128, 0.2)));
  border-inline-end: 0;
}

.forum-thread-label {
  opacity: 0.78;
}

.forum-pull-progress {
  width: 24px;
}

.forum-wheel-refresh {
  gap: 8px;
  position: absolute;
  z-index: 2;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 32px);
  padding: 8px 12px;
  border-radius: 24px;
  background: var(--q-color-bg-surface, var(--q-color-background));
  pointer-events: none;
}

.forum-refresh-surface {
  flex: 1;
}

.forum-refresh-announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.forum-toolbar-title {
  min-width: 0;
}
</style>
