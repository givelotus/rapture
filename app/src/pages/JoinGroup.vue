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
import { i18n } from 'src/boot/i18n'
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
import { messagingWallet } from '../utils/identity-session'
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
    // The app's i18n runs in legacy mode, where useI18n() throws; read the shared instance.
    const t = (key: string, named?: Record<string, unknown>) =>
      named ? i18n.global.t(key, named) : i18n.global.t(key)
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

    const isSignedIn = computed(() => accountStatus.status === 'ready')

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
      try {
        const wallet = messagingWallet() as unknown as {
          identity?: { toPrivateKeyHex?: () => string }
        }
        const identityKeyHex = wallet?.identity?.toPrivateKeyHex?.()
        if (!identityKeyHex) {
          throw new Error(t('groupChat.inviteIdentityUnavailable'))
        }
        const client = new GroupRelayClient(payload.value.homeRelay)
        await client.submitGroupJoinRequest(payload.value.groupId, {
          inviteToken: hexToBytes(payload.value.inviteToken),
          identityPrivateKey: hexToBytes(identityKeyHex),
        })
        requestSubmitted.value = true
      } catch (err) {
        requestError.value =
          err instanceof Error && err.message
            ? err.message
            : t('groupChat.inviteRequestFailed')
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
      isSignedIn,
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
