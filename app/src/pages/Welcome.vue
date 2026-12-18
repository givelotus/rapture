<template>
  <div class="welcome-container column full-height">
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
          data-test="welcome-menu"
        />
        <div class="ui-toolbar__title col ellipsis h6">
          {{ $t('welcome.title') }}
        </div>
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col full-height">
      <UiPage
        class="q-pa-md welcome-page col full-height overflow-y-auto"
        :style-fn="pageStyle"
        data-test="welcome-scroll"
      >
        <!-- Hero Section -->
        <div
          class="column items-center q-mb-xl text-center welcome-hero"
          data-test="welcome-hero"
        >
          <template v-if="showBrandWordmark">
            <img
              v-if="lightWordmark && !isDarkTheme"
              :src="lightWordmark"
              class="brand-wordmark brand-wordmark--themed q-mb-md"
              :alt="$t('about.appName')"
            />
            <img
              v-else
              src="@brand-wordmark"
              class="brand-wordmark q-mb-md"
              :class="{ 'brand-wordmark--themed': lightWordmark }"
              :alt="$t('about.appName')"
            />
          </template>
          <template v-else>
            <UiAvatar size="96px" class="q-mb-md shadow-3">
              <img src="@brand-hero-logo" :alt="$t('about.appName')" />
            </UiAvatar>
            <div class="text-h3 text-weight-bolder tracking-tight">
              {{ $t('about.appName') }}
            </div>
          </template>
          <div
            class="text-h6 text-primary text-weight-bold q-mt-xs"
            data-test="welcome-tagline"
          >
            {{ $t('welcome.tagline') }}
          </div>
          <div class="text-subtitle1 welcome-text-secondary q-mt-xs">
            {{ $t('welcome.subtitle', { network: primaryNetworkName }) }}
          </div>
          <div class="row q-gutter-xs q-mt-sm justify-center">
            <UiChip dense outline color="primary" icon="bolt">
              {{ primaryNetworkName }}
            </UiChip>
            <UiChip dense outline color="secondary" icon="mail">
              {{ $t('about.badgeStamp') }}
            </UiChip>
            <UiChip dense outline color="accent" icon="lock">
              {{ $t('about.badgeEncrypted') }}
            </UiChip>
            <UiChip dense outline class="welcome-identity-badge" icon="key">
              {{ $t('about.badgePermissionless') }}
            </UiChip>
          </div>

          <p class="text-body1 welcome-text-primary q-mt-md welcome-intro-text">
            {{ $t('welcome.introText') }}
          </p>

          <!-- Primary Call to Actions -->
          <!-- A signed-in user already has an account: no offer to make or receive another. -->
          <div class="welcome-actions q-mt-md">
            <UiButton
              v-if="!signedIn"
              color="primary"
              unelevated
              no-caps
              class="welcome-action welcome-action--create"
              icon="login"
              :label="$t('welcome.createAccount')"
              to="/setup"
              data-test="btn-create-account"
            />
            <UiButton
              v-if="!signedIn"
              color="secondary"
              outline
              no-caps
              class="welcome-action"
              icon="devices"
              :label="$t('welcome.pairDevice')"
              to="/pair-device/receive"
              data-test="btn-pair-device"
            />
            <UiButton
              v-if="!signedIn"
              color="secondary"
              outline
              no-caps
              class="welcome-action"
              icon="settings_backup_restore"
              :label="$t('welcome.restoreBackup')"
              to="/setup?mode=restore"
              data-test="btn-restore-backup"
            />
            <UiButton
              v-if="!signedIn && accountSyncAvailable"
              color="secondary"
              outline
              no-caps
              class="welcome-action"
              icon="extension"
              :label="$t('welcome.pairWithPin')"
              data-test="btn-connect-extension"
              to="/account-sync/receive"
            />
            <UiButton
              v-if="openFullTabAvailable"
              color="secondary"
              outline
              no-caps
              class="welcome-action"
              icon="open_in_new"
              :label="$t('welcome.openExtensionTab')"
              data-test="btn-open-extension-tab"
              @click="openFullTab"
            />
            <UiButton
              color="primary"
              outline
              no-caps
              class="welcome-action"
              icon="dynamic_feed"
              :label="$t('welcome.browseForum')"
              to="/forum"
              data-test="btn-browse-forum"
            />
          </div>

          <!-- Bundled Browser Extension Download Disclosure (when viewing on web/PWA) -->
          <div v-if="offerExtensionDownload" class="q-mt-md">
            <UiButton
              flat
              dense
              no-caps
              class="welcome-docs welcome-text-secondary"
              icon="extension"
              :icon-right="
                extensionDownloadOpen ? 'expand_less' : 'expand_more'
              "
              :label="$t('welcome.getBrowserExtension')"
              :aria-expanded="extensionDownloadOpen"
              data-test="btn-toggle-extension-download"
              @click="extensionDownloadOpen = !extensionDownloadOpen"
            />
            <div
              v-if="extensionDownloadOpen"
              class="welcome-extension-download q-mt-xs q-pa-sm rounded-borders"
              data-test="welcome-download-extension-section"
            >
              <div class="row items-center justify-center q-gutter-xs">
                <UiButton
                  color="primary"
                  flat
                  dense
                  no-caps
                  icon="download"
                  :label="$t(selectedExtensionInfo.labelKey)"
                  :href="selectedExtensionInfo.url"
                  :download="selectedExtensionInfo.filename"
                  data-test="btn-download-extension"
                  @click="selectExtensionTarget(selectedExtensionTarget)"
                />
                <UiButton
                  v-for="targetItem in allExtensionTargets"
                  :key="targetItem.target"
                  flat
                  dense
                  no-caps
                  size="sm"
                  :color="
                    selectedExtensionTarget === targetItem.target
                      ? 'primary'
                      : undefined
                  "
                  :class="{
                    'welcome-text-secondary':
                      selectedExtensionTarget !== targetItem.target,
                  }"
                  :label="targetItem.shortLabel"
                  :href="targetItem.url"
                  :download="targetItem.filename"
                  :data-test="`btn-download-extension-${targetItem.target}`"
                  @click="selectExtensionTarget(targetItem.target)"
                />
              </div>
              <div
                class="text-caption welcome-text-secondary q-mt-xs"
                data-test="welcome-extension-install-hint"
              >
                {{ $t(selectedExtensionInfo.installHintKey) }}
              </div>
            </div>
          </div>

          <div class="q-mt-md">
            <UiButton
              flat
              dense
              no-caps
              class="welcome-docs welcome-text-secondary"
              icon="menu_book"
              icon-right="open_in_new"
              :label="$t('welcome.readDocs')"
              :href="docsUrl"
              target="_blank"
              rel="noopener noreferrer"
              data-test="btn-read-docs"
            />
          </div>
        </div>

        <!-- How Frank Works / Core Pillars Grid -->
        <div class="q-mb-xl" data-test="welcome-features">
          <div class="text-h5 text-weight-bold q-mb-md text-center">
            {{ $t('welcome.howItWorks') }}
          </div>

          <div class="row q-col-gutter-md">
            <!-- Pillar 1: Free Speech Is Not Free -->
            <div class="col-12 col-md-6">
              <UiCard flat bordered class="feature-card full-height">
                <UiCardSection>
                  <div class="row items-center q-mb-sm">
                    <UiAvatar
                      color="primary"
                      text-color="white"
                      icon="payments"
                      size="40px"
                      class="q-mr-sm"
                    />
                    <div class="text-h6 text-weight-bold">
                      {{ $t('welcome.pillarFreeSpeechTitle') }}
                    </div>
                  </div>
                  <p class="text-body2 welcome-text-secondary q-mb-none">
                    {{ $t('welcome.pillarFreeSpeechDesc') }}
                  </p>
                </UiCardSection>
              </UiCard>
            </div>

            <!-- Pillar 2: Ambient Privacy & DKSAP -->
            <div class="col-12 col-md-6">
              <UiCard flat bordered class="feature-card full-height">
                <UiCardSection>
                  <div class="row items-center q-mb-sm">
                    <UiAvatar
                      icon="security"
                      size="40px"
                      class="q-mr-sm welcome-pillar-avatar--secondary"
                    />
                    <div class="text-h6 text-weight-bold">
                      {{ $t('welcome.pillarPrivacyTitle') }}
                    </div>
                  </div>
                  <p class="text-body2 welcome-text-secondary q-mb-none">
                    {{ $t('welcome.pillarPrivacyDesc') }}
                  </p>
                </UiCardSection>
              </UiCard>
            </div>

            <!-- Pillar 3: Zero-PII Sovereign Identity -->
            <div class="col-12 col-md-6">
              <UiCard flat bordered class="feature-card full-height">
                <UiCardSection>
                  <div class="row items-center q-mb-sm">
                    <UiAvatar
                      icon="key"
                      size="40px"
                      class="q-mr-sm welcome-pillar-avatar--dark"
                    />
                    <div class="text-h6 text-weight-bold">
                      {{ $t('welcome.pillarIdentityTitle') }}
                    </div>
                  </div>
                  <p class="text-body2 welcome-text-secondary q-mb-none">
                    {{ $t('welcome.pillarIdentityDesc') }}
                  </p>
                </UiCardSection>
              </UiCard>
            </div>

            <!-- Pillar 4: Federated Mailbox Relays -->
            <div class="col-12 col-md-6">
              <UiCard flat bordered class="feature-card full-height">
                <UiCardSection>
                  <div class="row items-center q-mb-sm">
                    <UiAvatar
                      icon="hub"
                      size="40px"
                      class="q-mr-sm welcome-pillar-avatar--accent"
                    />
                    <div class="text-h6 text-weight-bold">
                      {{ $t('welcome.pillarRelayTitle') }}
                    </div>
                  </div>
                  <p class="text-body2 welcome-text-secondary q-mb-none">
                    {{ $t('welcome.pillarRelayDesc') }}
                  </p>
                </UiCardSection>
              </UiCard>
            </div>
          </div>
        </div>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, ref } from 'vue'
import { getActiveBrand, getBrandDocsUrl } from '../config/brand'
import { useStampChain } from '../composables/useStampChain'
import lightWordmark from '@brand-light-wordmark.png'
import { useMyDrawerOpen } from '../composables/useMyDrawerOpen'
import {
  isBrowserExtensionRuntime,
  isAccountSyncAvailable,
  openExtensionTab,
} from '../../src-bex/runtime-adapter'
import {
  canInstallDesktopExtension,
  detectPreferredExtensionTarget,
  EXTENSION_DOWNLOAD_TARGETS,
  type ExtensionTargetBrowser,
  getExtensionDownloadInfo,
} from '../utils/extension-download'

import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardSection,
  UiChip,
  UiHeader,
  UiPage,
  UiPageContainer,
  UiToolbar,
} from 'src/components/ui'
import { isDarkTheme } from 'src/utils/theme'

export default defineComponent({
  name: 'WelcomePage',
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardSection,
    UiChip,
    UiHeader,
    UiPage,
    UiPageContainer,
    UiToolbar,
  },
  emits: ['toggleMyDrawerOpen', 'setupCompleted'],
  computed: {
    signedIn(): boolean {
      return Boolean(
        (this as unknown as { $status?: { setup?: boolean } }).$status?.setup,
      )
    },
  },
  setup(_, { emit }) {
    const selectedExtensionTarget = ref<ExtensionTargetBrowser>(
      detectPreferredExtensionTarget(),
    )
    const extensionDownloadOpen = ref(false)
    const isExtension = isBrowserExtensionRuntime()
    const openFullTabAvailable =
      isExtension &&
      new URLSearchParams(window.location.search).get('extMode') !== 'tab'
    const offerExtensionDownload = !isExtension && canInstallDesktopExtension()
    const selectedExtensionInfo = computed(() =>
      getExtensionDownloadInfo(selectedExtensionTarget.value),
    )
    const allExtensionTargets = [
      EXTENSION_DOWNLOAD_TARGETS.chrome,
      EXTENSION_DOWNLOAD_TARGETS.firefox,
      EXTENSION_DOWNLOAD_TARGETS.safari,
    ]

    const brand = getActiveBrand()
    const docsUrl = getBrandDocsUrl(brand)
    const { stampChain } = useStampChain()
    const primaryNetworkName = computed(() => stampChain.value.displayName)
    return {
      docsUrl,
      isDarkTheme,
      primaryNetworkName,
      showBrandWordmark: Boolean(brand.wordmark),
      lightWordmark: brand.lightArtwork ? lightWordmark : undefined,
      myDrawerOpen: useMyDrawerOpen(),
      offerExtensionDownload,
      extensionDownloadOpen,
      openFullTabAvailable,
      accountSyncAvailable: isAccountSyncAvailable(),
      openFullTab: () => openExtensionTab(),
      selectedExtensionTarget,
      selectedExtensionInfo,
      allExtensionTargets,
      selectExtensionTarget(target: ExtensionTargetBrowser) {
        selectedExtensionTarget.value = target
      },
      pageStyle(offset: number, viewportHeight: number) {
        const height = `${Math.max(0, viewportHeight - offset)}px`
        return { height, minHeight: height }
      },
      toggleSettingsDrawerOpen() {
        emit('toggleMyDrawerOpen')
      },
    }
  },
})
</script>

<style lang="scss" scoped>
.brand-wordmark {
  display: block;
  width: min(100%, 420px);
  height: auto;
  border-radius: 12px;
}

.brand-wordmark--themed {
  aspect-ratio: 3 / 1;
  object-fit: contain;
}

:global(body[data-signet-theme='brand'] .welcome-action--create) {
  background-color: var(--q-accent) !important;
  color: var(--q-theme-header) !important;
}

.welcome-container {
  height: 100%;
  min-height: 0;
}
.welcome-page {
  // Keep the document and its desktop drawer anchored while this page scrolls.
  overflow-y: auto;
  overscroll-behavior-y: contain;
  height: 100%;
  min-height: 0 !important;
}
.welcome-page > div {
  max-width: 56rem;
  margin-inline: auto;
}
.welcome-identity-badge {
  color: var(--q-color-text);
}
.welcome-intro-text {
  max-width: 42rem;
  line-height: 1.6;
}
.welcome-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  max-width: 100%;
}
.welcome-extension-download {
  max-width: 38rem;
  margin-inline: auto;
  border: 1px dashed rgba(128, 128, 128, 0.35);
}
.welcome-text-primary {
  color: var(--q-color-text);
}
.welcome-text-secondary {
  color: var(--q-color-text-secondary);
}
.welcome-pillar-avatar--secondary {
  background: var(--q-secondary);
  color: var(--q-on-primary-color-text, #ffffff);
}
.welcome-pillar-avatar--dark {
  background: var(--q-dark, #1d1d1d);
  color: var(--q-on-primary-color-text, #ffffff);
}
.welcome-pillar-avatar--accent {
  background: var(--q-accent);
  color: var(--q-on-primary-color-text, #ffffff);
}
.welcome-action,
.welcome-docs {
  max-width: 100%;
  font-size: 14px;
  font-weight: 400;
  line-height: 1.4;
  :deep(.ui-btn__content) {
    flex-wrap: nowrap;
  }
  :deep(.ui-icon) {
    flex-shrink: 0;
    font-size: 20px;
  }
}
.welcome-action {
  min-height: 40px;
  padding: 8px 14px;
}
.welcome-docs {
  min-height: 32px;
}
@media (max-width: 768px) {
  .welcome-action,
  .welcome-docs {
    min-height: 44px;
  }
}
.feature-card {
  transition:
    transform 0.15s ease,
    box-shadow 0.15s ease;
  border-radius: 8px;
  &:hover {
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
  }
}
</style>
