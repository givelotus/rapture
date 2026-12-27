<template>
  <UiDialog
    :open="modelValue"
    :dismissible="false"
    hide-header
    :show-close="false"
    size="md"
    @update:open="$emit('update:modelValue', $event)"
  >
    <UiCard
      style="min-width: 350px; max-width: 600px"
      data-test="backup-codex32-dialog"
    >
      <UiCardSection>
        <div class="row items-center justify-between no-wrap">
          <div class="text-h6">
            {{ $t('accountRecovery.backup_account_codex32') }}
          </div>
          <div class="row items-center q-gutter-xs">
            <UiButton
              outline
              no-caps
              size="sm"
              color="primary"
              :label="`${threshold} of ${count}`"
              :disable="loading"
              data-test="codex32-scheme-btn"
              @click="$emit('cycle-scheme')"
            />
            <UiTooltip :content="$t('accountRecovery.configure_scheme')">
              <UiButton
                flat
                round
                dense
                size="sm"
                icon="tune"
                color="primary"
                :disable="loading"
                data-test="codex32-custom-scheme-btn"
                @click="toggleCustomConfig"
              />
            </UiTooltip>
          </div>
        </div>
        <div class="text-caption codex32-muted q-mt-xs">
          {{
            $t('accountRecovery.codex32_threshold_explainer', {
              threshold,
              count,
            })
          }}
        </div>
      </UiCardSection>

      <UiCardSection
        v-if="showCustomConfig"
        class="q-py-none"
        data-test="custom-scheme-section"
      >
        <div class="codex32-surface q-pa-sm rounded-borders q-mb-sm">
          <div class="text-caption text-weight-medium q-mb-xs">
            {{ $t('accountRecovery.custom_threshold_shares') }}
          </div>
          <div class="row items-center q-gutter-sm">
            <div class="col">
              <UiInput
                v-model.number="customThreshold"
                type="number"
                dense
                outlined
                :min="2"
                :max="9"
                :label="$t('accountRecovery.threshold')"
                data-test="input-threshold"
              />
            </div>
            <div class="col">
              <UiInput
                v-model.number="customCount"
                type="number"
                dense
                outlined
                :min="customThreshold || 2"
                :max="31"
                :label="$t('accountRecovery.total_shares')"
                data-test="input-count"
              />
            </div>
            <div class="col-auto">
              <UiButton
                unelevated
                no-caps
                size="sm"
                color="primary"
                :label="$t('accountRecovery.apply')"
                data-test="apply-custom-scheme"
                :disable="!isCustomValid || loading"
                @click="applyCustom"
              />
            </div>
          </div>
        </div>
      </UiCardSection>

      <UiCardSection class="q-pt-none">
        <div v-if="loading" class="text-center q-pa-md">
          <UiSpinner color="primary" size="2em" />
          <div class="q-mt-sm">
            {{ $t('accountRecovery.generating_codex32_backup_shares') }}
          </div>
        </div>
        <div
          v-else-if="error"
          class="text-negative q-pa-sm"
          data-test="backup-error"
        >
          {{ error }}
        </div>
        <div v-else class="q-gutter-y-sm">
          <div
            v-for="(share, index) in shares"
            :key="index"
            class="q-pa-sm codex32-surface rounded-borders"
          >
            <div class="text-weight-bold text-caption q-mb-xs">
              {{
                `${$t('accountRecovery.share')} ${index + 1} / ${shares.length}`
              }}
            </div>
            <div
              class="text-caption text-mono"
              style="word-break: break-all; font-family: monospace"
              data-test="codex32-share"
            >
              {{ share }}
            </div>
            <div class="row justify-end q-mt-xs">
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                color="primary"
                :label="$t('accountRecovery.copy_share')"
                data-test="copy-share"
                @click="copyShare(share, index)"
              />
            </div>
          </div>
          <div
            v-if="copyStatus"
            role="status"
            class="text-caption text-positive q-mt-xs text-right"
          >
            {{ copyStatus }}
          </div>
        </div>
      </UiCardSection>

      <UiCardActions align="right">
        <UiButton
          flat
          no-caps
          :label="$t('close')"
          color="primary"
          data-test="close-backup-dialog"
          @click="$emit('close')"
        />
      </UiCardActions>
    </UiCard>
  </UiDialog>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { copySensitiveToClipboard } from 'src/utils/clipboard'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
  UiInput,
  UiSpinner,
  UiTooltip,
} from 'src/components/ui'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    loading: boolean
    error: string
    shares: readonly string[]
    threshold?: number
    count?: number
  }>(),
  {
    threshold: 2,
    count: 3,
  },
)

const emit = defineEmits([
  'update:modelValue',
  'close',
  'cycle-scheme',
  'change-scheme',
])

const copyStatus = ref('')
const showCustomConfig = ref(false)
const customThreshold = ref(props.threshold)
const customCount = ref(props.count)

watch(
  () => [props.threshold, props.count],
  ([newT, newC]) => {
    customThreshold.value = newT ?? 2
    customCount.value = newC ?? 3
  },
)

const isCustomValid = computed(() => {
  const t = Number(customThreshold.value)
  const c = Number(customCount.value)
  return (
    Number.isInteger(t) &&
    Number.isInteger(c) &&
    t >= 2 &&
    t <= 9 &&
    c >= t &&
    c <= 31
  )
})

function toggleCustomConfig() {
  showCustomConfig.value = !showCustomConfig.value
  if (showCustomConfig.value) {
    customThreshold.value = props.threshold
    customCount.value = props.count
  }
}

function applyCustom() {
  if (!isCustomValid.value) return
  emit(
    'change-scheme',
    Number(customThreshold.value),
    Number(customCount.value),
  )
  showCustomConfig.value = false
}

async function copyShare(share: string, index: number) {
  try {
    await copySensitiveToClipboard(share)
    copyStatus.value = `Share ${index + 1} copied (clears in 30s).`
  } catch {
    copyStatus.value = 'Failed to copy share.'
  }
}
</script>

<style lang="scss" scoped>
.codex32-muted {
  color: var(--q-color-text-secondary);
}

.codex32-surface {
  background: var(--q-color-bg-active);
}
</style>
