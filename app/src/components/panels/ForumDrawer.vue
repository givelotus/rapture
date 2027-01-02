<template>
  <div class="column full-height">
    <UiScrollArea class="col">
      <UiList class="q-py-sm">
        <UiListItem>
          <div class="full-width q-px-sm column q-gutter-y-xs">
            <label
              id="forum-sort-label"
              for="forum-sort-select"
              class="ui-input__label"
            >
              Sort
            </label>
            <UiSelect
              id="forum-sort-select"
              v-model="sortMode"
              :options="sortModeOptions"
              aria-labelledby="forum-sort-label"
              trigger-class="full-width"
              data-test="forum-sort-select"
            />
          </div>
        </UiListItem>

        <UiListItem>
          <div class="full-width q-px-sm column q-gutter-y-xs">
            <label
              id="forum-duration-label"
              for="forum-duration-select"
              class="ui-input__label"
            >
              Duration
            </label>
            <UiSelect
              id="forum-duration-select"
              v-model="durationKey"
              :options="durationOptions"
              aria-labelledby="forum-duration-label"
              trigger-class="full-width"
              data-test="forum-duration-select"
            />
          </div>
        </UiListItem>

        <UiListItem>
          <div class="full-width q-px-sm">
            <div class="row items-center justify-between q-mb-xs">
              <span class="text-caption text-weight-medium">{{
                $t('forum.percentileFilter')
              }}</span>
              <span
                class="text-caption text-primary text-weight-bold"
                data-test="forum-percentile-label"
                >{{ percentileLabel }}</span
              >
            </div>
            <UiSlider
              v-model="sliderPercentile"
              :min="0"
              :max="100"
              :step="1"
              dense
              :aria-label="$t('forum.percentileFilter')"
              data-test="forum-percentile-slider"
              @update:model-value="onSliderChange"
            />
            <div class="row q-gutter-xs q-mt-xs justify-between">
              <UiButton
                v-for="preset in percentilePresets"
                :key="preset.value"
                size="xs"
                dense
                flat
                :color="
                  currentPercentile === preset.value ? 'primary' : undefined
                "
                :label="preset.label"
                @click="onSelectPercentile(preset.value)"
              />
            </div>
          </div>
        </UiListItem>

        <UiListItem>
          <div class="full-width q-px-sm">
            <UiInput
              v-model="threshold"
              class="q-pa-none"
              data-test="forum-threshold"
              :label="`Vote Threshold (${chainUnit})`"
            />
          </div>
        </UiListItem>

        <UiListItem>
          <div class="full-width q-px-sm">
            <UiInput
              v-model="voteAmount"
              class="q-pa-none"
              data-test="forum-vote-amount"
              data-testid="forum-vote-amount-input"
              :label="voteAmountLabel"
              :placeholder="defaultVoteAmountPlaceholder"
              clearable
            />
            <div class="row q-gutter-xs q-mt-xs justify-between">
              <UiButton
                v-for="preset in voteAmountPresets"
                :key="preset.label"
                size="xs"
                dense
                flat
                no-caps
                :color="
                  isVoteAmountPresetActive(preset.value) ? 'primary' : undefined
                "
                :label="preset.label"
                :data-test="`forum-vote-amount-preset-${
                  preset.value || 'default'
                }`"
                @click="onSelectVoteAmount(preset.value)"
              />
            </div>
          </div>
        </UiListItem>

        <UiListItem>
          <UiButton
            color="primary"
            class="q-mx-sm q-pa-sm"
            label="Create Post"
            to="/new-post"
          />
        </UiListItem>
      </UiList>
    </UiScrollArea>
  </div>
</template>

<script lang="ts">
import { useForumStore } from 'src/stores/forum'
import { useTopicStore } from 'src/stores/topics'
import { storeToRefs } from 'pinia'
import { computed, defineComponent, onMounted } from 'vue'

import { sortModes, SortMode } from '../../utils/sorting'
import { useAccountWallet } from 'src/composables/useAccountWallet'
import { useStampChain } from 'src/composables/useStampChain'
import { showForumTopic } from 'src/utils/forum-topic'
import {
  UiButton,
  UiInput,
  UiList,
  UiListItem,
  UiScrollArea,
  UiSelect,
  UiSlider,
} from 'src/components/ui'
import type { UiSelectOption } from 'src/components/ui'

const DURATIONS = [
  { label: '1 Day', value: 1000 * 60 * 60 * 24 * 1 },
  { label: '1 Week', value: 1000 * 60 * 60 * 24 * 7 },
  { label: '1 Month', value: 1000 * 60 * 60 * 24 * 31 },
]

const PERCENTILE_PRESETS = [
  { label: 'All', value: 0 },
  { label: '50%', value: 50 },
  { label: '25%', value: 75 },
  { label: '10%', value: 90 },
  { label: '5%', value: 95 },
]

const DEFAULT_VOTE_AMOUNT_PRESETS: readonly string[] = ['0.01', '0.1', '1']

export default defineComponent({
  setup() {
    const forum = useForumStore()
    const { stampChain } = useStampChain()
    const {
      topics,
      selectedTopic,
      sortMode,
      duration,
      voteThreshold,
      votePercentile,
      voteAmountDisplay,
      messages,
    } = storeToRefs(forum)

    const topicStore = useTopicStore()
    onMounted(() => {
      topicStore.refreshDiscoveredTopics()
    })
    const discoveredTopicNames = computed(() =>
      Object.keys(topicStore.topics).sort(),
    )

    const topicWeights = computed<bigint[]>(() => {
      const topic = selectedTopic.value
      const list = (messages?.value || []).filter(msg =>
        topic ? msg.topic.startsWith(topic) : true,
      )
      return list
        .map(msg => {
          try {
            return BigInt(msg.voteWeightWei)
          } catch {
            return 0n
          }
        })
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    })

    return {
      topics,
      discoveredTopicNames,
      discoveredTopics: computed(() =>
        topicStore.discoveryStatus === 'verified'
          ? topicStore.discoveredTopics
          : ({} as typeof topicStore.discoveredTopics),
      ),
      storeSelectedTopic: selectedTopic,
      storeSortMode: sortMode,
      storeDuration: duration,
      storeVoteThreshold: voteThreshold,
      storeVotePercentile: votePercentile,
      storeVoteAmountDisplay: voteAmountDisplay,
      topicWeights,
      stampChain,
      refreshMessages: forum.refreshMessages,
      setSortMode: forum.setSortMode,
      setDuration: forum.setDuration,
      setVoteThreshold: forum.setVoteThreshold,
      setVotePercentile: forum.setVotePercentile,
      setVoteAmountDisplay: forum.setVoteAmountDisplay,
    }
  },
  components: {
    UiButton,
    UiInput,
    UiList,
    UiListItem,
    UiScrollArea,
    UiSelect,
    UiSlider,
  },
  data() {
    return {
      sortModes: sortModes,
      durations: DURATIONS,
      percentilePresets: PERCENTILE_PRESETS,
      sliderPercentile: 0,
    }
  },
  watch: {
    currentPercentile: {
      immediate: true,
      handler(newVal: number) {
        this.sliderPercentile = newVal
      },
    },
    topicWeights: {
      handler() {
        if (
          this.storeVotePercentile !== null &&
          this.storeVotePercentile !== undefined
        ) {
          this.applyPercentileCutoff(this.storeVotePercentile)
        }
      },
    },
  },
  methods: {
    async refreshContent() {
      if (this.$route.path !== '/forum') {
        await this.$router.push('/forum')
      }
      try {
        const wallet = await useAccountWallet()
        await this.refreshMessages({ wallet, topic: this.selectedTopic })
      } catch {
        // Handled: forumStore records outageStatus; no unhandled browser exception
      }
    },
    // The topic is the forum's address (`?topic=`); the forum reads the posts again.
    async setTopic(text: string) {
      await showForumTopic(this.$router, text)
    },
    async onTopicClear() {
      await showForumTopic(this.$router, '')
    },
    onSliderChange(val: number | null) {
      if (val === null || val === undefined) return
      const p = Math.min(100, Math.max(0, Math.round(val)))
      this.sliderPercentile = p
      this.setVotePercentile?.(p)
      this.applyPercentileCutoff(p)
    },
    onSelectPercentile(val: number) {
      const p = Math.min(100, Math.max(0, Math.round(val)))
      this.sliderPercentile = p
      this.setVotePercentile?.(p)
      this.applyPercentileCutoff(p)
    },
    applyPercentileCutoff(percentile: number) {
      const p = Math.min(100, Math.max(0, percentile))
      if (p === 0 || !this.topicWeights || this.topicWeights.length === 0) {
        this.setVoteThreshold('0')
        return
      }
      const index = Math.min(
        this.topicWeights.length - 1,
        Math.floor((p / 100) * this.topicWeights.length),
      )
      const wei = this.topicWeights[index]
      if (wei === 0n) {
        this.setVoteThreshold('0')
        return
      }
      try {
        const display = this.stampChain.toDisplayAmount(wei)
        this.setVoteThreshold(display)
      } catch {
        this.setVoteThreshold('0')
      }
    },
    onSelectVoteAmount(val: string) {
      this.voteAmount = val
    },
    isVoteAmountPresetActive(val: string): boolean {
      return (this.storeVoteAmountDisplay ?? '') === val
    },
  },
  computed: {
    chainUnit(): string {
      return this.stampChain.unit
    },
    voteAmountLabel(): string {
      return `Vote Amount (${this.chainUnit})`
    },
    voteAmountPresets(): Array<{ label: string; value: string }> {
      const configured = this.stampChain.topicVotePresets
      const presets =
        configured && configured.length > 0
          ? configured
          : DEFAULT_VOTE_AMOUNT_PRESETS
      return [
        { label: 'Default', value: '' },
        ...presets.map(value => ({ label: value, value })),
      ]
    },
    defaultVoteAmountPlaceholder(): string {
      try {
        return this.stampChain.toDisplayAmount(
          this.stampChain.defaultTopicVoteAtomic,
        )
      } catch {
        // Fallback below
      }
      return '1'
    },
    currentPercentile(): number {
      if (
        this.storeVotePercentile !== null &&
        this.storeVotePercentile !== undefined
      ) {
        return this.storeVotePercentile
      }
      const current = this.storeVoteThreshold
      if (!current || current === '0') return 0
      if (!this.topicWeights || this.topicWeights.length === 0) return 0
      let raw: bigint
      try {
        raw = this.stampChain.fromDisplayAmount(current)
      } catch {
        return 0
      }
      if (raw <= 0n) return 0
      let below = 0
      for (const w of this.topicWeights) {
        if (w < raw) below++
      }
      const p = Math.round((below / this.topicWeights.length) * 100)
      return Math.min(100, Math.max(0, p))
    },
    percentileLabel(): string {
      const p = this.currentPercentile
      if (p <= 0) {
        return this.$t ? this.$t('forum.allPosts') : 'All posts'
      }
      const topPercent = Math.max(1, 100 - p)
      return `Top ${topPercent}%`
    },
    sortMode: {
      set(newVal?: string) {
        if (!newVal || !sortModes.includes(newVal as SortMode)) {
          return
        }
        this.setSortMode(newVal as SortMode)
      },
      get(): string {
        return this.storeSortMode
      },
    },
    selectedTopic(): string {
      return this.storeSelectedTopic
    },
    sortModeOptions(): UiSelectOption[] {
      return this.sortModes.map(mode => ({ value: mode, label: mode }))
    },
    durationOptions(): UiSelectOption[] {
      return this.durations.map(item => ({
        value: String(item.value),
        label: item.label,
      }))
    },
    durationKey: {
      set(newVal?: string) {
        const match = this.durations.find(
          item => String(item.value) === String(newVal ?? ''),
        )
        this.duration = match
      },
      get(): string {
        return this.duration ? String(this.duration.value) : ''
      },
    },
    duration: {
      set(newVal?: { label: string; value: number }) {
        this.setDuration(newVal?.value ?? 0)
        this.refreshContent()
      },
      get(): { label: string; value: number } | undefined {
        return DURATIONS.find(duration => duration.value === this.storeDuration)
      },
    },
    threshold: {
      set(newVal?: string) {
        this.setVotePercentile?.(null)
        const value = String(newVal ?? '0')
        try {
          this.stampChain.fromDisplayAmount(value)
          this.setVoteThreshold(value)
        } catch {
          this.setVoteThreshold('0')
        }
      },
      get(): string {
        return this.storeVoteThreshold.toString()
      },
    },
    voteAmount: {
      set(newVal?: string | null) {
        const trimmed = String(newVal ?? '').trim()
        if (!trimmed) {
          this.setVoteAmountDisplay?.('')
          return
        }
        try {
          const parsed = this.stampChain.fromDisplayAmount(trimmed)
          if (parsed > 0n) {
            this.setVoteAmountDisplay?.(trimmed)
          } else {
            this.setVoteAmountDisplay?.('')
          }
        } catch {
          this.setVoteAmountDisplay?.('')
        }
      },
      get(): string {
        return (this.storeVoteAmountDisplay ?? '').toString()
      },
    },
  },
})
</script>
