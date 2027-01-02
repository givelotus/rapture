<template>
  <div class="column full-height overflow-hidden">
    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage class="join-group-page q-pa-md flex flex-center">
        <UiCard
          flat
          bordered
          class="join-group-card full-width"
          data-test="join-group-page"
        >
          <UiCardSection v-if="invalidLink">
            <UiBanner role="alert" data-test="join-group-invalid">
              {{ $t('groupChat.inviteLinkInvalid') }}
            </UiBanner>
          </UiCardSection>

          <UiCardSection v-else-if="loadingPreview" class="text-center q-pa-lg">
            <div class="text-body2" data-test="join-group-loading">
              {{ $t('groupChat.inviteLoadingPreview') }}
            </div>
          </UiCardSection>

          <UiCardSection v-else-if="previewError">
            <UiBanner role="alert" data-test="join-group-preview-error">
              {{ previewError }}
            </UiBanner>
          </UiCardSection>

          <template v-else-if="preview">
            <UiCardSection class="row items-center q-gutter-md">
              <UiAvatar
                rounded
                size="56px"
                :color="previewAvatarSrc ? undefined : 'primary'"
                :text-color="previewAvatarSrc ? undefined : 'white'"
                :icon="previewAvatarSrc ? undefined : 'group'"
                data-test="join-group-avatar"
              >
                <img v-if="previewAvatarSrc" :src="previewAvatarSrc" />
              </UiAvatar>
              <div class="col">
                <div class="text-h6" data-test="join-group-name">
                  {{ preview.groupName }}
                </div>
                <div
                  class="text-caption join-group-muted"
                  data-test="join-group-members"
                >
                  {{
                    $t('groupChat.membersHeading', {
                      count: preview.memberCount,
                    })
                  }}
                </div>
              </div>
            </UiCardSection>

            <UiCardSection
              v-if="preview.description"
              class="q-pt-none text-body2"
              data-test="join-group-description"
            >
              {{ preview.description }}
            </UiCardSection>

            <UiSeparator />

            <UiCardSection v-if="requestError">
              <UiBanner role="alert" data-test="join-group-request-error">
                {{ requestError }}
                <template v-if="needsUnlock" #action>
                  <UiButton
                    flat
                    dense
                    no-caps
                    color="primary"
                    :label="$t('groupChat.inviteUnlockToJoinBtn')"
                    data-test="join-group-error-unlock-btn"
                    @click="goToOnboard"
                  />
                </template>
              </UiBanner>
            </UiCardSection>

            <UiCardSection v-if="requestSubmitted">
              <UiBanner role="status" data-test="join-group-pending">
                {{ $t('groupChat.inviteRequestPending') }}
              </UiBanner>
            </UiCardSection>

            <UiCardActions align="right" class="q-pa-md">
              <UiButton
                v-if="alreadyJoined"
                color="primary"
                unelevated
                no-caps
                :label="$t('groupChat.inviteOpenGroupBtn')"
                data-test="join-group-open-btn"
                @click="openGroup"
              />
              <UiButton
                v-else-if="isLocked"
                color="primary"
                unelevated
                no-caps
                :label="$t('groupChat.inviteUnlockToJoinBtn')"
                data-test="join-group-unlock-btn"
                @click="goToOnboard"
              />
              <UiButton
                v-else-if="!isSignedIn"
                color="primary"
                unelevated
                no-caps
                :label="$t('groupChat.inviteSignInToJoinBtn', { brand })"
                data-test="join-group-signin-btn"
                @click="goToOnboard"
              />
              <UiButton
                v-else
                color="primary"
                unelevated
                no-caps
                :disable="submitting || requestSubmitted"
                :loading="submitting"
                :label="
                  requestSubmitted
                    ? $t('groupChat.inviteRequestedBtn')
                    : $t('groupChat.inviteRequestJoinBtn')
                "
                data-test="join-group-submit-btn"
                @click="submitJoinRequest"
              />
            </UiCardActions>
          </template>
        </UiCard>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTranslate } from '../composables/useTranslate'
import {
  deriveGroupInviteKeys,
  groupConversationUuid,
  hexToBytes,
} from '@frank/cashweb/groups/group-crypto'
import { GroupRelayClient } from '@frank/cashweb/groups/group-relay-client'
import {
  UiAvatar,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiPage,
  UiPageContainer,
  UiSeparator,
} from '../components/ui'
import { accountStatus } from '../accounts/session'
import { getActiveBrand } from '../config/brand'
import { useChatStore } from '../stores/chats'
import { TabRpcError } from '../utils/tab-rpc'
import {
  decryptGroupInvitePreview,
  groupAvatarDataUrl,
  parseGroupInvitePayload,
  type GroupInviteLinkPayload,
  type GroupInvitePreviewData,
} from '../utils/group-invite-link'

export default defineComponent({
  name: 'JoinGroupPage',
  components: {
    UiAvatar,
    UiBanner,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiPage,
    UiPageContainer,
    UiSeparator,
  },
  setup() {
    const route = useRoute()
    const router = useRouter()
    const t = useTranslate()
    const chatStore = useChatStore()
    const brand = getActiveBrand().productName

    const payload = ref<GroupInviteLinkPayload | null>(null)
    const invalidLink = ref(false)
    const loadingPreview = ref(false)
    const preview = ref<GroupInvitePreviewData | null>(null)
    const previewError = ref('')
    const submitting = ref(false)
    const requestSubmitted = ref(false)
    const requestError = ref('')
    const needsUnlock = ref(false)

    const isSignedIn = computed(() => accountStatus.status === 'ready')
    const isLocked = computed(
      () =>
        accountStatus.status === 'locked' ||
        (accountStatus as { locked?: boolean }).locked === true,
    )

    const groupConvId = computed(() =>
      payload.value ? groupConversationUuid(payload.value.groupId) : '',
    )

    const existingConversation = computed(() =>
      groupConvId.value
        ? chatStore.conversations[groupConvId.value]
        : undefined,
    )

    const alreadyJoined = computed(
      () => existingConversation.value?.membershipStatus === 'joined',
    )

    const previewAvatarSrc = computed(() =>
      groupAvatarDataUrl(preview.value?.avatar),
    )

    const openGroup = () => {
      if (!groupConvId.value) return
      void router.push(`/chat/${encodeURIComponent(groupConvId.value)}`)
    }

    const goToOnboard = () => {
      void router.push({
        path: '/onboard',
        query: { redirect: route.fullPath },
      })
    }

    const loadPreview = async () => {
      const rawParam = Array.isArray(route.query.p)
        ? route.query.p[0]
        : route.query.p
      if (typeof rawParam !== 'string' || !rawParam.trim()) {
        invalidLink.value = true
        return
      }
      let decoded: GroupInviteLinkPayload
      try {
        decoded = parseGroupInvitePayload(rawParam)
      } catch {
        invalidLink.value = true
        return
      }
      payload.value = decoded
      invalidLink.value = false
      loadingPreview.value = true
      previewError.value = ''
      try {
        const inviteKeys = deriveGroupInviteKeys(
          hexToBytes(decoded.inviteToken),
        )
        const client = new GroupRelayClient(decoded.homeRelay)
        const wire = await client.getGroupInvitePreview(
          decoded.groupId,
          inviteKeys.inviteId,
        )
        preview.value = decryptGroupInvitePreview(
          decoded.groupId,
          wire.encryptedPreview,
          decoded.previewKey,
        )
      } catch {
        previewError.value = t('groupChat.inviteExpiredOrRevoked')
      } finally {
        loadingPreview.value = false
      }
    }

    const submitJoinRequest = async () => {
      if (!payload.value || submitting.value || requestSubmitted.value) return
      submitting.value = true
      requestError.value = ''
      needsUnlock.value = false
      try {
        await chatStore.submitGroupJoinRequest({
          groupId: payload.value.groupId,
          homeRelay: payload.value.homeRelay,
          inviteToken: payload.value.inviteToken,
        })
        requestSubmitted.value = true
      } catch (err) {
        if (err instanceof TabRpcError && err.code === 'IDENTITY_UNAVAILABLE') {
          needsUnlock.value = true
          requestError.value = t('groupChat.inviteIdentityUnavailable')
        } else {
          requestError.value =
            err instanceof Error && err.message
              ? err.message
              : t('groupChat.inviteRequestFailed')
        }
      } finally {
        submitting.value = false
      }
    }

    // Automatically navigate into the group once an admin approves and the welcome arrives.
    watch(
      () => existingConversation.value?.membershipStatus,
      status => {
        if (requestSubmitted.value && status === 'joined') {
          openGroup()
        }
      },
    )

    onMounted(() => {
      void loadPreview()
    })

    return {
      brand,
      invalidLink,
      loadingPreview,
      preview,
      previewError,
      previewAvatarSrc,
      submitting,
      requestSubmitted,
      requestError,
      needsUnlock,
      isSignedIn,
      isLocked,
      alreadyJoined,
      openGroup,
      goToOnboard,
      submitJoinRequest,
    }
  },
})
</script>

<style scoped>
.join-group-page {
  overflow-y: auto;
}

.join-group-card {
  max-width: 440px;
}

.join-group-muted {
  color: var(--q-color-text-secondary, currentColor);
  opacity: 0.78;
}
</style>
