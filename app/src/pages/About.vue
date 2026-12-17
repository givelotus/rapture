<template>
  <div class="about-container column full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          @click="toggleSettingsDrawerOpen"
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          :aria-expanded="myDrawerOpen"
        />
        <UiButton
          class="q-px-sm"
          flat
          dense
          icon="arrow_back"
          :aria-label="$t('setup.back')"
          data-testid="about-back-btn"
          @click="handleBack"
        />
        <h1 class="col ellipsis h6 q-ma-none q-ml-sm">
          {{ $t('about.title') }}
        </h1>
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="q-pa-md col full-height overflow-y-auto about-page"
        :style-fn="pageStyle"
      >
        <!-- Hero section -->
        <div
          class="column items-center q-mb-lg text-center about-hero"
          data-test="about-hero"
        >
          <UiAvatar size="80px" class="q-mb-sm shadow-2">
            <img
              v-if="lightIcon && !isDarkTheme"
              :src="lightIcon"
              :alt="$t('about.appName')"
            />
            <img v-else src="@brand-hero-logo" :alt="$t('about.appName')" />
          </UiAvatar>
          <div class="text-h4 text-weight-bold">
            {{ $t('about.appName') }}
          </div>
          <!-- Tapping the version seven times shows the Developer section. -->
          <div
            class="text-caption about-muted"
            data-test="about-commit-hash"
            @click="tapVersion"
          >
            v{{ appVersion }} ({{ commitHash }})
          </div>
          <div class="row q-gutter-xs q-mt-xs justify-center items-center">
            <UiButton
              flat
              dense
              no-caps
              size="sm"
              color="primary"
              icon="refresh"
              :label="$t('about.checkForUpdates')"
              :loading="checkingForUpdate"
              @click="handleCheckForUpdate"
              data-test="check-for-update-btn"
            />
            <UiButton
              flat
              dense
              no-caps
              size="sm"
              class="about-muted"
              icon="cleaning_services"
              :label="$t('about.reloadAndClearCache')"
              @click="handleReloadAndClearCache"
              data-test="reload-clear-cache-btn"
            />
          </div>
          <div class="text-subtitle1 about-muted q-mt-xs">
            {{ $t('about.tagline', { network: primaryNetworkName }) }}
          </div>
          <div class="row q-gutter-xs q-mt-sm justify-center">
            <UiChip dense outline color="primary" icon="bolt">
              {{ $t(networkBadgeKey) }}
            </UiChip>
            <UiChip dense outline color="secondary" icon="mail">
              {{ $t('about.badgeStamp') }}
            </UiChip>
            <UiChip dense outline color="accent" icon="lock">
              {{ $t('about.badgeEncrypted') }}
            </UiChip>
            <UiChip
              dense
              outline
              class="about-identity-badge"
              icon="key"
              data-test="about-permissionless-badge"
            >
              {{ $t('about.badgePermissionless') }}
            </UiChip>
          </div>
        </div>

        <!-- Frank Overview Card -->
        <UiCard flat bordered class="q-mb-md" data-test="about-frank">
          <UiCardSection>
            <div class="text-h6 q-mb-sm">{{ $t('about.frankTitle') }}</div>
            <p class="text-body2 about-body q-mb-sm">
              {{ $t('about.frankIntro', { network: primaryNetworkName }) }}
            </p>
            <p class="text-body2 about-body q-mb-none">
              {{ $t('about.frankAccounts') }}
            </p>
          </UiCardSection>
        </UiCard>

        <!-- Stamp Protocol Card -->
        <UiCard flat bordered class="q-mb-md" data-test="about-stamp">
          <UiCardSection>
            <div class="text-h6 q-mb-sm">{{ $t('about.stampTitle') }}</div>
            <p class="text-body2 about-body q-mb-md">
              {{ $t('about.stampIntro') }}
            </p>

            <div class="column q-gutter-y-sm">
              <div class="row no-wrap items-start">
                <UiIcon
                  name="payments"
                  color="primary"
                  size="24px"
                  class="q-mr-sm q-mt-xs"
                />
                <div>
                  <div class="text-weight-bold text-body2">
                    {{ $t('about.stampDMsTitle') }}
                  </div>
                  <div class="text-caption about-muted">
                    {{ $t('about.stampDMsDesc') }}
                  </div>
                </div>
              </div>

              <div class="row no-wrap items-start">
                <UiIcon
                  name="local_fire_department"
                  color="negative"
                  size="24px"
                  class="q-mr-sm q-mt-xs"
                />
                <div>
                  <div class="text-weight-bold text-body2">
                    {{ $t('about.stampTopicsTitle') }}
                  </div>
                  <div class="text-caption about-muted">
                    {{ $t('about.stampTopicsDesc', { unit: stampUnit }) }}
                  </div>
                </div>
              </div>

              <div class="row no-wrap items-start">
                <UiIcon
                  name="security"
                  color="secondary"
                  size="24px"
                  class="q-mr-sm q-mt-xs"
                />
                <div>
                  <div class="text-weight-bold text-body2">
                    {{ $t('about.stampPrivacyTitle') }}
                  </div>
                  <div class="text-caption about-muted">
                    {{ $t('about.stampPrivacyDesc') }}
                  </div>
                </div>
              </div>
            </div>
          </UiCardSection>
        </UiCard>

        <wallet-reconcile-card v-if="developerShown" />

        <section data-test="third-party-notices">
          <h2 class="text-h6 q-mt-none">{{ $t('about.thirdPartyTitle') }}</h2>

          <h3 class="text-subtitle1">{{ $t('about.dklsName') }}</h3>
          <p data-test="dkls-modified">
            {{ $t('about.dklsModified', { date: changedOn }) }}
          </p>
          <p data-test="dkls-changes">{{ $t('about.dklsChanges') }}</p>
          <p data-test="dkls-non-commercial" class="text-weight-medium">
            {{ $t('about.dklsNonCommercial') }}
          </p>
          <p data-test="dkls-notice" lang="en">{{ notice }}</p>
          <p data-test="dkls-source">
            {{ $t('about.dklsSource', { path: sourcePath }) }}
          </p>

          <h3 class="text-subtitle1">{{ $t('about.licenseHeading') }}</h3>
          <p>{{ $t('about.licenseIntro') }}</p>
          <div
            data-test="dkls-license"
            class="about-license"
            lang="en"
            tabindex="0"
            :aria-label="$t('about.licenseHeading')"
          >
            <p
              v-for="(paragraph, pIndex) in licenseParagraphs"
              :key="pIndex"
              class="about-license__paragraph"
            >
              <template v-for="(segment, sIndex) in paragraph" :key="sIndex">
                <strong v-if="segment.bold">{{ segment.text }}</strong>
                <span v-else>{{ segment.text }}</span>
              </template>
            </p>
          </div>
        </section>
      </UiPage>
    </UiPageContainer>
    <UiDialog
      v-model:open="clearCacheDialogOpen"
      :dismissible="false"
      :hide-header="true"
      data-test="about-clear-cache-dialog"
    >
      <UiCard>
        <UiCardSection>
          <div class="text-h6">{{ $t('about.reloadAndClearCache') }}</div>
        </UiCardSection>
        <UiCardSection>
          <p class="q-ma-none">{{ $t('about.clearCacheConfirm') }}</p>
        </UiCardSection>
        <UiCardActions align="right">
          <UiButton
            flat
            :label="$t('SettingPanel.cancel')"
            data-test="about-clear-cache-cancel"
            @click="clearCacheDialogOpen = false"
          />
          <UiButton
            flat
            color="negative"
            :label="$t('about.clearCacheConfirmAction')"
            data-test="about-clear-cache-confirm"
            @click="confirmReloadAndClearCache"
          />
        </UiCardActions>
      </UiCard>
    </UiDialog>
  </div>
</template>

<script lang="ts">
import { computed, defineAsyncComponent, defineComponent, ref } from 'vue'
import { version as appVersion } from '../../package.json'

import { getActiveBrand } from '../config/brand'
import { useStampCurrency } from '../composables/useStampCurrency'
import lightIcon from '@brand-light-icon.png'
import { useRouter } from 'vue-router'
import { useMyDrawerOpen } from '../composables/useMyDrawerOpen'
import { viewportPageStyle } from 'src/utils/layout'
import { goBack } from 'src/utils/navigation'
import { translateMessage } from 'src/i18n'
import {
  checkForAppUpdate,
  forceCacheRefresh,
  isUpdateAvailable,
} from 'src/utils/pwa'
import {
  SILENCE_LABORATORIES_CHANGED_ON,
  SILENCE_LABORATORIES_LICENSE,
  SILENCE_LABORATORIES_NOTICE,
  SILENCE_LABORATORIES_SOURCE_PATH,
} from '../licenses/silence-laboratories'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiChip,
  UiDialog,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiToolbar,
  toastController,
  type UiPageStyleFn,
} from 'src/components/ui'
import { isDarkTheme } from 'src/utils/theme'

/**
 * About: the notices Frank owes for third-party software it ships. Today
 * that is one component, the modified Silence Laboratories DKLs23 library
 * used for two-party signing. Its licence requires that users are told it is
 * used, that it was changed and by whom, and that they get the licence text.
 */
/** Taps on the version line that show the Developer section (an ordinary hidden menu). */
const DEVELOPER_TAPS = 7

interface LicenseSegment {
  readonly text: string
  readonly bold?: boolean
}

/**
 * Render the verbatim Silence Laboratories LICENSE.md text into clean paragraphs and bold
 * runs without mutating the canonical shipped string constant or using `v-html`.
 */
function parseLicenseMarkdown(raw: string): LicenseSegment[][] {
  const normalized = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\*\*\*\*/g, '')
    .replace(/\*\*Indemnity\*\*You\b/, '**Indemnity**\n\nYou')
    .replace(/\\([\\[\]@:_*.])/g, '$1')
    .replace(/_(\.)_/g, '$1')

  return normalized
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean)
    .map(block => {
      const segments: LicenseSegment[] = []
      const pattern = /\*\*([^*]+)\*\*/g
      let lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = pattern.exec(block)) !== null) {
        if (match.index > lastIndex) {
          segments.push({ text: block.slice(lastIndex, match.index) })
        }
        segments.push({ text: match[1] ?? '', bold: true })
        lastIndex = pattern.lastIndex
      }
      if (lastIndex < block.length) {
        segments.push({ text: block.slice(lastIndex) })
      }
      return segments
    })
}

export default defineComponent({
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiChip,
    UiDialog,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiToolbar,
    WalletReconcileCard: defineAsyncComponent(
      () => import('src/components/settings/WalletReconcileCard.vue'),
    ),
  },
  emits: ['toggleMyDrawerOpen'],
  setup(_, { emit }) {
    const router = useRouter()
    const developerShown = ref(false)
    const clearCacheDialogOpen = ref(false)
    let versionTaps = 0
    function tapVersion() {
      if (developerShown.value) return
      versionTaps += 1
      if (versionTaps < DEVELOPER_TAPS) return
      developerShown.value = true
      toastController.info(
        translateMessage('walletMaintenance.developerRevealed'),
        { timeout: 2000 },
      )
    }
    const rawHash = import.meta.env.QCLI_GIT_COMMIT_HASH || 'unknown'
    const commitHash = rawHash !== 'unknown' ? rawHash.substring(0, 7) : rawHash
    const checkingForUpdate = ref(false)

    async function handleCheckForUpdate() {
      if (checkingForUpdate.value) return
      checkingForUpdate.value = true

      try {
        let updateFound = false
        let checkSucceeded = false
        if (isUpdateAvailable()) {
          updateFound = true
          checkingForUpdate.value = false
          return
        }

        const checkPromise = checkForAppUpdate()
          .then(reg => {
            checkSucceeded = reg !== null
            if (reg?.waiting || isUpdateAvailable()) {
              updateFound = true
            }
          })
          .catch(() => undefined)

        await new Promise(resolve => setTimeout(resolve, 2000))
        await checkPromise

        if (isUpdateAvailable()) {
          updateFound = true
        }

        if (!updateFound) {
          toastController.show({
            message: translateMessage(
              checkSucceeded
                ? 'about.alreadyLatestVersion'
                : 'about.updateCheckUnavailable',
            ),
            tone: checkSucceeded ? 'positive' : 'warning',
            timeout: 2500,
          })
        }
      } finally {
        checkingForUpdate.value = false
      }
    }

    function handleReloadAndClearCache() {
      clearCacheDialogOpen.value = true
    }

    function confirmReloadAndClearCache() {
      clearCacheDialogOpen.value = false
      void forceCacheRefresh()
    }

    const { stampCurrency, isLotusStamp } = useStampCurrency()
    const primaryNetworkName = computed(() =>
      isLotusStamp.value ? 'Lotus' : 'Monad',
    )
    const networkBadgeKey = computed(() =>
      isLotusStamp.value ? 'about.badgeLotus' : 'about.badgeMonad',
    )
    const stampUnit = computed(() => stampCurrency.value.unit)
    const licenseParagraphs = parseLicenseMarkdown(SILENCE_LABORATORIES_LICENSE)

    return {
      primaryNetworkName,
      networkBadgeKey,
      stampUnit,
      lightIcon: getActiveBrand().lightArtwork ? lightIcon : undefined,
      pageStyle: viewportPageStyle as UiPageStyleFn,
      appVersion,
      commitHash,
      myDrawerOpen: useMyDrawerOpen(),
      notice: SILENCE_LABORATORIES_NOTICE,
      license: SILENCE_LABORATORIES_LICENSE,
      licenseParagraphs,
      sourcePath: SILENCE_LABORATORIES_SOURCE_PATH,
      changedOn: SILENCE_LABORATORIES_CHANGED_ON,
      checkingForUpdate,
      clearCacheDialogOpen,
      developerShown,
      isDarkTheme,
      tapVersion,
      handleCheckForUpdate,
      handleReloadAndClearCache,
      confirmReloadAndClearCache,
      handleBack() {
        goBack(router, '/settings')
      },
      toggleSettingsDrawerOpen() {
        emit('toggleMyDrawerOpen')
      },
    }
  },
})
</script>

<style lang="scss" scoped>
.about-container {
  height: 100%;
  min-height: 0;
}
.about-page {
  max-width: 60rem;
  height: 100%;
  min-height: 0 !important;
  overflow-y: auto;
}
.about-identity-badge {
  color: var(--q-color-text);
}
.about-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}
.about-body {
  color: var(--q-color-text);
}
.about-license {
  overflow-wrap: anywhere;
  max-height: 60vh;
  overflow-y: auto;
  padding: 0.75rem;
  border: 1px solid currentColor;
  border-radius: 4px;
  font-size: 0.85rem;
  line-height: 1.5;
}
.about-license__paragraph {
  margin: 0 0 0.75em;
  white-space: pre-line;
}
.about-license__paragraph:last-child {
  margin-bottom: 0;
}
</style>
