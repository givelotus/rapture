<template>
  <UiPageContainer class="col full-height overflow-hidden">
    <UiPage
      class="account-sync-page q-pa-md"
      :style-fn="pageStyleFn"
      data-test="account-sync-send"
    >
      <main class="account-sync-content">
        <template v-if="complete">
          <UiIcon name="check_circle" color="positive" size="48px" />
          <h1 class="text-h5">{{ $t('accountSync.sent') }}</h1>
          <UiButton
            unelevated
            no-caps
            color="primary"
            :label="$t('accountSync.done')"
            to="/profile"
            replace
            data-test="sync-done"
          />
        </template>
        <template v-else>
          <UiButton
            flat
            no-caps
            icon="arrow_back"
            :label="$t('accountSync.back')"
            data-test="sync-back"
            @click="returnTo(router, '/profile')"
          />
          <h1 class="text-h5">{{ $t('accountSync.send') }}</h1>
          <template v-if="needsPersistentView">
            <p role="status" data-test="sync-promotion-status">
              {{
                $t(
                  promoted
                    ? 'accountSync.continueInTab'
                    : 'accountSync.openingPersistentView',
                )
              }}
            </p>
            <p v-if="promotionError" role="alert" class="text-negative">
              {{ promotionError }}
            </p>
            <UiButton
              v-if="!promoted"
              unelevated
              no-caps
              color="primary"
              :label="$t('accountSync.openPersistentView')"
              :loading="promoting"
              :disabled="promoting"
              data-test="sync-promotion-retry"
              @click="promoteToPersistentView"
            />
          </template>
          <template v-else-if="!syncAvailable">
            <p role="status" data-test="sync-unavailable-message">
              {{ $t('accountSync.unavailableSender') }}
            </p>
            <div class="row q-gutter-sm q-mt-md">
              <UiButton
                unelevated
                no-caps
                color="primary"
                icon="devices"
                :label="$t('accountSync.pairAnotherDevice')"
                to="/pair"
                data-test="sync-pair-device"
              />
              <UiButton
                outline
                no-caps
                color="primary"
                icon="shield"
                :label="$t('accountSync.backupAccount')"
                to="/backup"
                data-test="sync-backup-account"
              />
            </div>
          </template>
          <template v-else>
            <p>{{ $t('accountSync.senderIntro') }}</p>
            <p
              v-if="busy && !view?.pin"
              role="status"
              data-test="sync-pin-loading"
            >
              {{ $t('accountSync.preparingPin') }}
            </p>
            <div v-if="view?.pin" class="q-my-lg" data-test="sync-pin-block">
              <p>
                {{
                  $t(
                    view.status === 'new-pin'
                      ? 'accountSync.newPinAfterMismatch'
                      : 'accountSync.showPin',
                  )
                }}
              </p>
              <output
                class="account-sync-pin text-h3 text-weight-bold"
                data-test="sync-sender-pin"
                >{{ view.pin }}</output
              >
              <p class="text-caption q-mt-md">
                {{ $t('accountSync.pinPrivate') }}
              </p>
            </div>
            <p
              v-if="view?.status === 'expired' || view?.status === 'ended'"
              role="status"
            >
              {{ $t(`accountSync.${view.status}`) }}
            </p>
            <p
              v-if="error"
              role="alert"
              class="text-negative"
              data-test="sync-sender-error"
            >
              {{ error }}
            </p>
            <UiButton
              v-if="!view?.pin && !busy"
              unelevated
              no-caps
              color="primary"
              :label="$t('accountSync.showPinAction')"
              data-test="sync-show-pin"
              @click="showPin"
            />
          </template>
          <UiButton
            flat
            no-caps
            :label="$t('accountSync.cancel')"
            data-test="sync-cancel"
            @click="returnTo(router, '/profile')"
          />
        </template>
      </main>
    </UiPage>
  </UiPageContainer>
</template>

<script setup lang="ts">
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { returnTo } from '../utils/navigation'
import { useAccountSyncSender } from '../composables/useAccountSyncSender'
import { viewportPageStyle } from '../utils/layout'

const pageStyleFn = viewportPageStyle as UiPageStyleFn
import {
  UiButton,
  UiIcon,
  UiPage,
  UiPageContainer,
  type UiPageStyleFn,
} from 'src/components/ui'

// Back and Cancel return to the profile the sync was opened from; neither leaves an entry.
const router = useRouter()
const {
  view,
  busy,
  error,
  complete,
  syncAvailable,
  showPin,
  cancel,
  needsPersistentView,
  promoting,
  promoted,
  promotionError,
  promoteToPersistentView,
} = useAccountSyncSender()
onBeforeRouteLeave(() => cancel())
</script>

<style scoped>
.account-sync-page {
  overflow-y: auto;
  overflow-x: hidden;
}
.account-sync-content {
  width: 100%;
  max-width: 32rem;
  margin: 0 auto;
  padding-bottom: calc(5rem + env(safe-area-inset-bottom, 0px));
}
.account-sync-pin {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.16em;
  overflow-wrap: anywhere;
}
</style>
