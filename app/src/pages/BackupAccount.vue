<template>
  <div class="backup-container column full-height">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          flat
          dense
          class="q-px-sm"
          icon="arrow_back"
          :aria-label="$t('settings.back')"
          data-test="backup-back"
          @click="cancel"
        />
        <div class="col ellipsis h6 q-ml-sm">
          {{ $t('accountRecovery.backup_account_codex32') }}
        </div>
        <extension-popout-btn />
        <!-- Phones: back only; the navigation menu belongs to top-level pages. -->
        <UiButton
          v-if="!narrow"
          flat
          dense
          class="q-px-sm"
          icon="menu"
          :aria-label="$t('settings.openMenu')"
          data-test="backup-menu"
          @click="$emit('toggleMyDrawerOpen')"
        />
      </UiToolbar>
    </UiHeader>
    <UiPageContainer class="backup-page-container col full-height">
      <UiPage
        class="backup-page q-ma-none col full-height"
        data-test="backup-account-page"
      >
        <UiCard flat class="backup-card bg-transparent">
          <UiCardSection class="backup-section backup-header-section">
            <div v-if="!backupUnavailable" class="backup-controls">
              <UiButton
                outline
                no-caps
                size="sm"
                color="primary"
                :label="
                  $t('accountRecovery.threshold_of_total', { threshold, count })
                "
                :disable="backupLoading"
                data-test="codex32-scheme-btn"
                @click="cyclePreset"
              />
              <UiButton
                outline
                round
                dense
                size="sm"
                icon="tune"
                color="primary"
                class="backup-scheme-edit-btn"
                :tooltip="$t('accountRecovery.configure_scheme')"
                :aria-label="$t('accountRecovery.configure_scheme')"
                :disable="backupLoading"
                data-test="codex32-custom-scheme-btn"
                @click="toggleCustomConfig"
              />
            </div>
            <div
              v-if="backupShares.length > 0"
              class="text-caption backup-muted q-mt-xs"
              data-test="backup-explainer"
            >
              {{
                $t('accountRecovery.codex32_threshold_explainer', {
                  threshold,
                  count,
                })
              }}
              {{ $t('accountRecovery.codex32_backup_sets_do_not_mix') }}
            </div>
          </UiCardSection>

          <UiCardSection
            v-if="showCustomConfig && !backupUnavailable"
            class="backup-section"
            data-test="custom-scheme-section"
          >
            <div class="custom-scheme-box q-pa-sm rounded-borders q-mb-sm">
              <div class="text-caption text-weight-medium q-mb-xs">
                {{ $t('accountRecovery.custom_threshold_shares') }}
              </div>
              <div class="backup-custom-controls">
                <div class="backup-custom-input">
                  <UiInput
                    v-model.number="customThreshold"
                    type="number"
                    dense
                    outlined
                    :min="1"
                    :max="9"
                    :label="$t('accountRecovery.threshold')"
                    data-test="input-threshold"
                  />
                </div>
                <div class="backup-custom-input">
                  <UiInput
                    v-model.number="customCount"
                    type="number"
                    dense
                    outlined
                    :min="customThreshold || 1"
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
                    :disable="!isCustomValid || backupLoading"
                    @click="applyCustom"
                  />
                </div>
                <UiButton
                  flat
                  no-caps
                  :label="$t('accountRecovery.cancel_scheme')"
                  data-test="cancel-custom-scheme"
                  @click="showCustomConfig = false"
                />
              </div>
            </div>
          </UiCardSection>

          <UiCardSection class="backup-section backup-shares-section">
            <div
              v-if="backupLoading"
              class="text-center q-pa-lg"
              data-test="backup-loading"
            >
              <UiSpinner color="primary" size="2.5em" />
              <div class="q-mt-md text-body2">
                {{ $t('accountRecovery.generating_codex32_backup_shares') }}
              </div>
            </div>
            <div
              v-else-if="backupUnavailable"
              role="alert"
              class="text-body2 q-pa-sm"
              data-test="backup-unavailable"
            >
              {{ $t('accountRecovery.codex32_backup_unavailable_for_account') }}
            </div>
            <div
              v-else-if="backupError"
              class="text-negative q-pa-sm"
              data-test="backup-error"
            >
              {{ backupError }}
            </div>
            <div v-else class="q-gutter-y-sm" data-test="backup-shares-list">
              <div class="text-caption backup-muted" data-test="backup-privacy">
                {{ $t('accountRecovery.recovery_shares_privacy') }}
              </div>
              <div
                v-for="(share, index) in backupShares"
                :key="index"
                class="share-card q-pa-sm rounded-borders"
              >
                <div class="backup-share-heading q-mb-xs">
                  <div class="text-weight-bold text-caption">
                    {{
                      `${$t('accountRecovery.share')} ${index + 1} / ${
                        backupShares.length
                      }`
                    }}
                  </div>
                  <UiButton
                    flat
                    dense
                    no-caps
                    size="sm"
                    color="primary"
                    icon="content_copy"
                    :label="$t('accountRecovery.copy_share')"
                    data-test="copy-share"
                    @click="copyShare(share, index)"
                  />
                </div>

                <div
                  class="backup-share-value text-caption text-mono"
                  data-test="codex32-share"
                >
                  {{ share }}
                </div>
              </div>
              <div
                v-if="copyStatus"
                role="status"
                class="text-caption text-positive q-mt-xs text-right"
                data-test="copy-status"
              >
                {{ copyStatus }}
              </div>
            </div>
          </UiCardSection>

          <UiCardSection
            v-if="!backupUnavailable"
            class="backup-section q-pt-none"
          >
            <UiAccordion
              v-model="showVerifySection"
              :label="$t('accountRecovery.verify_shards_title')"
              data-test="verify-shards-expansion"
            >
              <div class="verify-shards-box q-pa-sm rounded-borders q-mt-xs">
                <div class="text-caption backup-muted">
                  {{ $t('accountRecovery.verify_shards_explainer') }}
                </div>
                <UiInput
                  v-model="verifyInput"
                  type="textarea"
                  outlined
                  dense
                  :label="
                    $t('accountRecovery.saved_codex32_shares_one_per_line')
                  "
                  :maxlength="7000"
                  autocomplete="off"
                  data-test="verify-shards-input"
                />
                <div class="verify-shards-actions">
                  <UiButton
                    unelevated
                    no-caps
                    size="sm"
                    color="primary"
                    :label="$t('accountRecovery.verify_shards_button')"
                    data-test="verify-shards-btn"
                    :disable="
                      !String(verifyInput || '').trim() || verifyLoading
                    "
                    :loading="verifyLoading"
                    @click="verifyShards"
                  />
                  <UiButton
                    v-if="verifyInput"
                    flat
                    no-caps
                    size="sm"
                    :label="$t('accountRecovery.verify_shards_clear')"
                    data-test="clear-verify-input"
                    @click="clearVerify"
                  />
                </div>
                <div
                  v-if="verifySuccess"
                  role="status"
                  class="text-caption text-positive"
                  data-test="verify-success"
                >
                  {{ $t('accountRecovery.verify_shards_success') }}
                </div>
                <div
                  v-else-if="verifyError"
                  role="alert"
                  class="text-caption text-negative"
                  data-test="verify-error"
                >
                  {{ verifyError }}
                </div>
              </div>
            </UiAccordion>
          </UiCardSection>

          <UiCardActions align="right" class="q-pa-none">
            <UiButton
              flat
              no-caps
              class="backup-back-btn"
              :label="$t('settings.back')"
              data-test="backup-done"
              @click="cancel"
            />
          </UiCardActions>
        </UiCard>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import ExtensionPopoutBtn from '../components/navigation/ExtensionPopoutBtn.vue'
import {
  UiAccordion,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiHeader,
  UiInput,
  UiPage,
  UiPageContainer,
  UiSpinner,
  UiToolbar,
} from 'src/components/ui'
import { useCodex32Backup } from '../composables/useCodex32Backup'
import { copySensitiveToClipboard } from '../utils/clipboard'
import { goBack } from '../utils/navigation'
import {
  isAccountBackedUp,
  verifyAccountBackup,
} from '../accounts/backup-status'
import { accountStatus } from '../accounts/session'
import { recoveryErrorMessage } from '../accounts/ceremony'
import { useBreakpoints } from '../utils/platform'
import { isNarrowWidth } from '../utils/layout'
import { getEffectiveScreenWidth } from '../utils/mobile-viewport-scale'

defineEmits<{
  (e: 'toggleMyDrawerOpen'): void
  (e: 'toggleContactDrawerOpen'): void
  (e: 'setupNavigationLocked'): void
  (e: 'setupCompleted'): void
}>()

const router = useRouter()
const breakpoints = useBreakpoints()
const narrow = computed(() =>
  isNarrowWidth(getEffectiveScreenWidth(breakpoints.width.value)),
)
const {
  backupLoading,
  backupError,
  backupUnavailable,
  backupShares,
  threshold,
  count,
  cycleScheme,
  setScheme,
  generateShares,
  clearShares,
} = useCodex32Backup()

const copyStatus = ref('')
const showCustomConfig = ref(false)
const customThreshold = ref(threshold.value)
const customCount = ref(count.value)

watch(
  () => [threshold.value, count.value],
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
    t >= 1 &&
    t <= 9 &&
    c >= t &&
    c <= 31 &&
    (t !== 1 || c === 1)
  )
})

function cyclePreset() {
  if (backupLoading.value) return
  showCustomConfig.value = false
  copyStatus.value = ''
  cycleScheme()
  void generateShares()
}

function toggleCustomConfig() {
  showCustomConfig.value = !showCustomConfig.value
  if (showCustomConfig.value) {
    customThreshold.value = threshold.value
    customCount.value = count.value
  }
}

function applyCustom() {
  if (!isCustomValid.value || backupLoading.value) return
  const nextThreshold = Number(customThreshold.value)
  const nextCount = Number(customCount.value)
  showCustomConfig.value = false
  if (nextThreshold === threshold.value && nextCount === count.value) return
  copyStatus.value = ''
  setScheme(nextThreshold, nextCount)
  void generateShares()
}

async function copyShare(share: string, index: number) {
  try {
    await copySensitiveToClipboard(share)
    copyStatus.value = `Share ${index + 1} copied (clears in 30s).`
  } catch {
    copyStatus.value = 'Failed to copy share.'
  }
}

function cancel() {
  goBack(router, '/settings')
}

// Shown and copied shares are not a backup until the user proves they saved them, so the
// verification step stays open until this account has passed it.
const showVerifySection = ref(
  !isAccountBackedUp(accountStatus.account?.receipt.context.accountId),
)
const verifyInput = ref('')
const verifyLoading = ref(false)
const verifySuccess = ref(false)
const verifyError = ref('')

function clearVerify() {
  verifyInput.value = ''
  verifySuccess.value = false
  verifyError.value = ''
}

async function verifyShards() {
  const input = String(verifyInput.value || '').trim()
  if (!input || verifyLoading.value) return
  verifyLoading.value = true
  verifySuccess.value = false
  verifyError.value = ''
  try {
    const account = accountStatus.account
    if (!account) throw new Error('No active account to verify.')
    verifyAccountBackup(account, input)
    verifySuccess.value = true
  } catch (err) {
    verifyError.value = recoveryErrorMessage(err)
  } finally {
    verifyLoading.value = false
  }
}

// Entering this dedicated backup route is the explicit request to display shares.
// The existing session checks custody readiness; leaving abandons even an in-flight set.
onMounted(() => {
  void generateShares()
})
onBeforeUnmount(clearShares)
</script>

<style lang="scss" scoped>
.backup-page-container {
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
}

.backup-page {
  flex: 1;
  min-height: 0 !important; // Override legacy UI's inline page min-height to allow inner scrolling.
  overflow-y: auto;
  padding: 16px;
  min-width: 0;
}

.backup-card {
  width: 100%;
  max-width: 680px;
  min-width: 0;
  margin: 0 auto;
}

.backup-section {
  padding: 0 0 16px;
  min-width: 0;
}

.backup-header-section {
  min-height: 84px;
}

.backup-shares-section {
  min-height: 330px;
}

.backup-controls,
.backup-custom-controls,
.backup-share-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.backup-share-heading {
  justify-content: space-between;
}

.backup-custom-input {
  flex: 1 1 120px;
  min-width: 0;
}

.backup-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}

.backup-scheme-edit-btn {
  min-width: 32px;
  min-height: 32px;
}

@media (max-width: 768px) {
  .backup-header-section {
    min-height: 185px;
    padding-block: 20px;
  }

  .backup-shares-section {
    min-height: 540px;
  }

  .share-card {
    margin-bottom: 16px;
    padding: 16px;
  }

  .backup-scheme-edit-btn {
    min-width: 44px;
    min-height: 44px;
  }
}

.backup-back-btn {
  color: var(--q-color-text-secondary, var(--q-color-text));
}

.share-card {
  min-width: 0;
}

.backup-share-value {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-family: monospace;
  user-select: all;
}

.verify-shards-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.verify-shards-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.share-card,
.custom-scheme-box,
.verify-shards-box {
  background: rgba(0, 0, 0, 0.04);
  border: 1px solid rgba(0, 0, 0, 0.08);
}

body.body--dark {
  .share-card,
  .custom-scheme-box,
  .verify-shards-box {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.1);
  }
}
</style>
