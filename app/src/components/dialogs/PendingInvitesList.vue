<template>
  <div
    v-if="invites.length > 0"
    class="pending-invites-section"
    data-test="pending-invites-section"
  >
    <div class="row items-center justify-between pending-invites-header">
      <div
        class="text-subtitle2 text-weight-bold"
        data-test="pending-invites-title"
      >
        {{ $t('identityQr.pendingInvitesTitle') }}
      </div>
      <span class="text-caption pending-invites-count">
        {{ invites.length }}
      </span>
    </div>

    <div
      v-if="feedbackMessage"
      role="status"
      aria-live="polite"
      class="text-caption pending-invites-feedback"
      :class="feedbackTone === 'error' ? 'text-negative' : 'text-positive'"
      :data-test="
        feedbackTone === 'error'
          ? 'pending-invite-error'
          : 'pending-invite-feedback'
      "
    >
      {{ feedbackMessage }}
    </div>

    <div class="pending-invites-list">
      <div
        v-for="invite in invites"
        :key="invite.id"
        class="pending-invite-item rounded-borders"
        :data-invite-id="invite.id"
        data-test="pending-invite-item"
      >
        <div class="row items-center justify-between no-wrap q-gutter-xs">
          <div class="col ellipsis pending-invite-summary">
            <div class="row items-center no-wrap pending-invite-heading">
              <span
                class="text-body2 text-weight-bold"
                data-test="pending-invite-amount"
              >
                {{ invite.amountDisplay }}
              </span>
              <span
                class="pending-invite-badge text-caption"
                :class="`pending-invite-badge--${invite.status}`"
                data-test="pending-invite-status"
              >
                {{ statusLabel(invite.status) }}
              </span>
            </div>
            <div
              v-if="invite.note"
              class="text-caption ellipsis pending-invite-meta"
              data-test="pending-invite-note"
            >
              {{ invite.note }}
            </div>
            <div
              class="text-caption pending-invite-meta"
              data-test="pending-invite-time"
            >
              {{ formatInviteTimestamp(invite.createdAt) }}
            </div>
          </div>
        </div>

        <div class="pending-invite-actions">
          <template v-if="invite.status === 'pending'">
            <UiButton
              outline
              dense
              no-caps
              size="sm"
              icon="content_copy"
              color="primary"
              class="pending-invite-action-btn"
              :label="$t('identityQr.copyInviteAction')"
              :aria-label="$t('identityQr.copyInviteAction')"
              data-test="pending-invite-copy-btn"
              @click="copyInvite(invite)"
            />
            <UiButton
              outline
              dense
              no-caps
              size="sm"
              icon="qr_code_2"
              color="primary"
              class="pending-invite-action-btn"
              :label="
                expandedQrId === invite.id
                  ? $t('identityQr.hideQrAction')
                  : $t('identityQr.showQrAction')
              "
              :aria-label="
                expandedQrId === invite.id
                  ? $t('identityQr.hideQrAction')
                  : $t('identityQr.showQrAction')
              "
              data-test="pending-invite-qr-btn"
              @click="toggleQr(invite.id)"
            />
            <UiButton
              unelevated
              dense
              no-caps
              size="sm"
              icon="replay"
              color="primary"
              class="pending-invite-action-btn"
              :disable="reclaimingId !== null"
              :label="
                reclaimingId === invite.id
                  ? $t('identityQr.reclaimingAction')
                  : $t('identityQr.reclaimAction')
              "
              :aria-label="
                reclaimingId === invite.id
                  ? $t('identityQr.reclaimingAction')
                  : $t('identityQr.reclaimAction')
              "
              data-test="pending-invite-reclaim-btn"
              @click="reclaimInvite(invite)"
            >
              <UiSpinner
                v-if="reclaimingId === invite.id"
                size="12px"
                class="q-ml-xs"
              />
            </UiButton>
          </template>
          <UiButton
            v-else
            flat
            dense
            no-caps
            size="sm"
            icon="close"
            color="primary"
            class="pending-invite-action-btn"
            :label="$t('identityQr.dismissAction')"
            :aria-label="$t('identityQr.dismissAction')"
            data-test="pending-invite-dismiss-btn"
            @click="dismissInvite(invite.id)"
          />
        </div>

        <div
          v-if="expandedQrId === invite.id && invite.status === 'pending'"
          class="pending-invite-qr-wrapper column items-center"
          data-test="pending-invite-qr-container"
        >
          <div
            class="pending-invite-qr-frame bg-white rounded-borders shadow-1 text-center"
          >
            <qrcode-vue
              :value="invite.url"
              :size="168"
              level="M"
              data-test="pending-invite-qr"
            />
            <div class="text-caption pending-invite-qr-caption">
              {{ $t('identityQr.scanClaimLinkPrompt') }}
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, getCurrentInstance, PropType, ref } from 'vue'
import QrcodeVue from 'qrcode.vue'
import { UiButton, UiSpinner } from 'src/components/ui'
import { copyToClipboard } from 'src/utils/clipboard'
import {
  addressCopiedNotify,
  errorNotify,
  infoNotify,
} from 'src/utils/notifications'
import {
  removePendingInvite,
  type PendingInviteEntry,
  type PendingInviteScope,
  type PendingInviteStatus,
} from 'src/accounts/pending-invites'
import {
  reclaimPendingInvite,
  type ClaimSweepRunner,
} from 'src/utils/claim-sweep'

export default defineComponent({
  name: 'PendingInvitesList',
  components: {
    QrcodeVue,
    UiButton,
    UiSpinner,
  },
  props: {
    invites: {
      type: Array as PropType<readonly PendingInviteEntry[]>,
      required: true,
    },
    scope: {
      type: Object as PropType<PendingInviteScope>,
      required: true,
    },
    claimSweepRunner: {
      type: Function as PropType<ClaimSweepRunner | undefined>,
      default: undefined,
    },
  },
  setup(props) {
    const instance = getCurrentInstance()
    const expandedQrId = ref<string | null>(null)
    const reclaimingId = ref<string | null>(null)
    const feedbackMessage = ref('')
    const feedbackTone = ref<'info' | 'error'>('info')

    const t = (key: string, params?: Record<string, unknown>): string => {
      const fn = instance?.proxy?.$t as
        ((k: string, p?: Record<string, unknown>) => string) | undefined
      return fn ? fn(key, params) : key
    }

    const statusLabel = (status: PendingInviteStatus): string => {
      if (status === 'claimed') return t('identityQr.inviteStatusClaimed')
      if (status === 'reclaimed') return t('identityQr.inviteStatusReclaimed')
      return t('identityQr.inviteStatusPending')
    }

    const formatInviteTimestamp = (createdAt: number): string => {
      try {
        return new Date(createdAt).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      } catch {
        return ''
      }
    }

    const toggleQr = (id: string) => {
      expandedQrId.value = expandedQrId.value === id ? null : id
    }

    const copyInvite = async (invite: PendingInviteEntry) => {
      try {
        await copyToClipboard(invite.url)
        addressCopiedNotify()
      } catch (err) {
        errorNotify(err, {
          fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
        })
      }
    }

    const reclaimInvite = async (invite: PendingInviteEntry) => {
      if (reclaimingId.value !== null) return
      reclaimingId.value = invite.id
      feedbackMessage.value = ''
      try {
        const result = await reclaimPendingInvite(props.scope, invite, {
          sweepRunner: props.claimSweepRunner,
        })
        if (result.outcome === 'reclaimed') {
          if (expandedQrId.value === invite.id) {
            expandedQrId.value = null
          }
          const msg = t('identityQr.reclaimSuccess', {
            amount: result.amountDisplay,
          })
          feedbackTone.value = 'info'
          feedbackMessage.value = msg
          infoNotify(msg)
          return
        }
        if (result.outcome === 'already_claimed') {
          if (expandedQrId.value === invite.id) {
            expandedQrId.value = null
          }
          const msg = t('identityQr.reclaimAlreadyClaimed')
          feedbackTone.value = 'info'
          feedbackMessage.value = msg
          infoNotify(msg)
          return
        }
        const msg = t('identityQr.reclaimBelowFee')
        feedbackTone.value = 'error'
        feedbackMessage.value = msg
      } catch (err) {
        const msg = t('identityQr.reclaimFailed')
        feedbackTone.value = 'error'
        feedbackMessage.value = msg
        // Never pass invite.url into error diagnostics.
        errorNotify(err instanceof Error ? err.message : 'reclaim_failed', {
          fallbackKey: 'identityQr.reclaimFailed',
        })
      } finally {
        reclaimingId.value = null
      }
    }

    const dismissInvite = (id: string) => {
      if (expandedQrId.value === id) {
        expandedQrId.value = null
      }
      removePendingInvite(props.scope, id)
    }

    return {
      expandedQrId,
      reclaimingId,
      feedbackMessage,
      feedbackTone,
      statusLabel,
      formatInviteTimestamp,
      toggleQr,
      copyInvite,
      reclaimInvite,
      dismissInvite,
    }
  },
})
</script>

<style scoped>
.pending-invites-section {
  padding: 16px;
  border-radius: 14px;
  background: rgba(15, 23, 42, 0.04);
  border: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

body.body--dark .pending-invites-section {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.1);
}

.pending-invites-header {
  gap: 8px;
}

.pending-invites-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pending-invite-item {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.65);
}

body.body--dark .pending-invite-item {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(15, 23, 42, 0.35);
}

.pending-invite-summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pending-invite-heading {
  gap: 8px;
}

.pending-invite-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

.pending-invite-action-btn {
  padding: 4px 10px !important;
  border-radius: 8px !important;
}

.pending-invite-qr-wrapper {
  margin-top: 14px;
  padding: 8px 0 4px;
}

.pending-invite-qr-frame {
  padding: 14px;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  max-width: 100%;
}

.pending-invite-qr-caption {
  margin-top: 8px;
  color: #1f2937 !important;
}

.pending-invite-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.pending-invite-badge--pending {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

body.body--dark .pending-invite-badge--pending {
  color: #fbbf24;
}

.pending-invite-badge--claimed {
  background: rgba(16, 185, 129, 0.16);
  color: #047857;
}

body.body--dark .pending-invite-badge--claimed {
  color: #34d399;
}

.pending-invite-badge--reclaimed {
  background: rgba(100, 116, 139, 0.16);
  color: #475569;
}

body.body--dark .pending-invite-badge--reclaimed {
  color: #cbd5e1;
}

.pending-invite-meta {
  opacity: 0.78;
}

.pending-invites-count {
  opacity: 0.72;
}
</style>
