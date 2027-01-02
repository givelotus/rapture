<template>
  <UiPageContainer class="col full-height">
    <UiPage class="chat-page-background">
      <div
        class="column items-center q-py-sm q-px-md"
        data-test="contact-profile-card"
      >
        <div
          class="text-h6 q-mt-md"
          :style="contactNameColorStyle"
          data-test="info-contact-name"
        >
          {{
            (contact?.profile?.name &&
            contact.profile.name.trim() &&
            contact.profile.name.trim() !== 'Loading...'
              ? contact.profile.name
              : null) ||
            curatedContact?.profile?.name?.trim() ||
            curatedContact?.name ||
            displayAddress ||
            $t('chatRightDrawer.unknownContact')
          }}
        </div>
        <div
          v-if="verifiedUsername || contact?.profile?.username"
          class="q-mt-xs"
          data-test="info-contact-username"
        >
          <username-handle
            v-if="verifiedUsername"
            :username="verifiedUsername"
          />
          <template v-else>{{ contact.profile.username }}</template>
        </div>
        <div
          v-if="showNotInContacts"
          class="q-mt-xs"
          data-test="info-not-in-contacts"
        >
          <UiBadge
            outline
            color="warning"
            class="info-not-in-contacts-badge"
            :label="$t('chatMessage.notInContacts')"
          />
        </div>
        <UiBanner
          v-if="contact?.profile?.usernameReassigned"
          dense
          rounded
          class="bg-warning text-black q-mt-sm text-center"
          style="max-width: 400px"
          data-test="info-contact-username-reassigned"
        >
          {{
            $t('chatRightDrawer.usernameReassigned', {
              username: contact.profile.addedByUsername,
            })
          }}
        </UiBanner>
        <div
          v-if="contactBio"
          class="text-body2 info-contact-bio q-mt-xs text-center"
          style="max-width: 400px"
          data-test="info-contact-bio"
        >
          {{ contactBio }}
        </div>
        <UiButton
          flat
          dense
          no-caps
          icon="file_copy"
          :label="displayAddress"
          class="text-caption q-mt-xs"
          data-test="info-contact-address"
          :aria-label="$t('a11y.copyAddress')"
          @click="copyAddress()"
        />
        <div
          v-if="contactLinks.length > 0"
          class="q-mt-sm row q-gutter-xs justify-center items-center"
          data-test="info-contact-links"
        >
          <UiButton
            v-for="(link, index) in contactLinks"
            :key="index"
            flat
            dense
            no-caps
            size="sm"
            color="primary"
            :icon="getLinkIcon(link.type)"
            :label="link.label || link.url"
            :href="formatLinkUrl(link.url)"
            target="_blank"
            type="a"
            class="text-caption"
            data-test="info-contact-link-item"
          />
        </div>
        <div
          class="q-mt-md row q-gutter-sm justify-center items-center info-action-row"
        >
          <UiButton
            color="primary"
            rounded
            no-caps
            icon="chat"
            :label="$t('chat.sendMessage') || $t('chatList.directMessages')"
            data-test="info-start-chat"
            @click="$emit('chat', address)"
          />
          <UiButton
            v-if="showNotInContacts"
            outline
            color="primary"
            rounded
            no-caps
            icon="person_add"
            :loading="addingContact"
            :disable="addingContact"
            :label="$t('chatRightDrawer.addToContacts')"
            data-test="info-add-contact"
            @click="addToContacts"
          />
        </div>
      </div>

      <UiSeparator />

      <UiList padding>
        <UiListItem clickable @click="notifications = !notifications">
          <template #avatar>
            <UiIcon
              :name="notifications ? 'notifications_none' : 'notifications_off'"
            />
          </template>
          {{ $t('chatRightDrawer.notifications') }}
          <template #side>
            <UiSwitch
              v-model="notifications"
              :aria-label="$t('chatRightDrawer.notifications')"
              @click.stop
            />
          </template>
        </UiListItem>
        <div
          v-if="targetConversationId"
          class="row q-px-md q-pb-sm q-gutter-xs"
          data-test="chat-info-mute-controls"
        >
          <UiButton
            v-if="isMuted"
            flat
            dense
            no-caps
            size="sm"
            color="primary"
            icon="notifications"
            :label="$t('chatListMenu.unmute')"
            data-test="chat-info-unmute"
            @click="setMute('unmute')"
          />
          <template v-else>
            <UiButton
              flat
              dense
              no-caps
              size="sm"
              icon="notifications_off"
              :label="$t('chatListMenu.mute1h')"
              data-test="chat-info-mute-1h"
              @click="setMute('1h')"
            />
            <UiButton
              flat
              dense
              no-caps
              size="sm"
              icon="notifications_off"
              :label="$t('chatListMenu.mute8h')"
              data-test="chat-info-mute-8h"
              @click="setMute('8h')"
            />
            <UiButton
              flat
              dense
              no-caps
              size="sm"
              icon="notifications_off"
              :label="$t('chatListMenu.muteForever')"
              data-test="chat-info-mute-forever"
              @click="setMute('forever')"
            />
          </template>
        </div>
        <UiListItem
          v-if="targetConversationId"
          clickable
          data-test="chat-info-mention-override-row"
          @click="notifyOnMentionsWhenMuted = !notifyOnMentionsWhenMuted"
        >
          <template #avatar>
            <UiIcon name="notifications" />
          </template>
          <div>
            <div>{{ $t('chatRightDrawer.notifyOnMentionsWhenMuted') }}</div>
            <div class="text-caption info-contact-bio">
              {{ $t('chatRightDrawer.notifyOnMentionsCaption') }}
            </div>
          </div>
          <template #side>
            <UiSwitch
              v-model="notifyOnMentionsWhenMuted"
              data-test="chat-info-mention-override"
              :aria-label="$t('chatRightDrawer.notifyOnMentionsWhenMuted')"
              @click.stop
            />
          </template>
        </UiListItem>

        <UiSeparator spaced inset />

        <UiListItem
          clickable
          :disable="!conversationId"
          @click="confirmClearOpen = !!conversationId"
        >
          <template #avatar>
            <UiIcon name="clear_all" />
          </template>
          {{ $t('chatRightDrawer.clearHistory') }}
        </UiListItem>

        <UiListItem
          clickable
          :disable="!canDelete"
          data-test="info-delete-contact"
          @click="confirmDeleteOpen = canDelete"
        >
          <template #avatar>
            <UiIcon name="delete" color="negative" />
          </template>
          <span class="text-negative">
            {{
              isSavedContact
                ? $t('chatRightDrawer.deleteContactAndConversations')
                : $t('chatListMenu.deleteChat')
            }}
          </span>
        </UiListItem>
      </UiList>

      <div
        v-show="confirmClearOpen"
        class="q-px-md q-pb-md"
        data-test="info-clear-history-sheet"
      >
        <clear-history-dialog
          :address="conversationId"
          :name="contact?.profile?.name ?? ''"
          @cancel="confirmClearOpen = false"
          @cleared="confirmClearOpen = false"
        />
      </div>
      <div
        v-if="confirmDeleteOpen"
        class="q-px-md q-pb-md"
        data-test="info-delete-contact-sheet"
      >
        <delete-contact-dialog
          :address="address"
          :name="contact?.profile?.name ?? ''"
          :conversation-id="targetConversationId"
          :conversation-only="!isSavedContact"
          @cancel="confirmDeleteOpen = false"
          @deleted="contactDeleted"
        />
      </div>
    </UiPage>
  </UiPageContainer>
</template>

<script lang="ts">
import { computed, defineComponent, ref, watch } from 'vue'
import { copyToClipboard } from 'src/utils/clipboard'

import ClearHistoryDialog from '../dialogs/ClearHistoryDialog.vue'
import DeleteContactDialog from '../dialogs/DeleteContactDialog.vue'
import { useContactStore } from 'src/stores/contacts'
import { type ConversationMuteDuration, useChatStore } from 'src/stores/chats'
import { getRelayClient } from 'src/composables/useRelayClient'
import {
  formatContactDisplayAddress,
  isOwnAddress,
} from 'src/utils/own-address'
import { pubKeyToColor } from 'src/utils/formatting'
import { profileAvatar } from 'src/utils/avatar'
import {
  addressCopiedNotify,
  errorNotify,
  infoNotify,
} from '../../utils/notifications'
import UsernameHandle from '../contacts/UsernameHandle.vue'
import { confirmedRelayUsernameOf } from '../../utils/contact-username'
import {
  UiBadge,
  UiBanner,
  UiButton,
  UiIcon,
  UiList,
  UiListItem,
  UiPage,
  UiPageContainer,
  UiSeparator,
  UiSwitch,
} from 'src/components/ui'

/**
 * The full-pane "Info" view for a chat -- replaces `ChatRightDrawer.vue`'s narrow side drawer
 * (direct user feedback: a contact's info deserves the same amount of screen space a chat itself
 * gets, not a cramped sidebar squeezed in next to it). `ChatLayout.vue` swaps this in for
 * `<router-view>` entirely rather than rendering both side by side -- see that file's own
 * `infoOpen` state.
 */
export default defineComponent({
  name: 'ChatInfoView',
  components: {
    ClearHistoryDialog,
    DeleteContactDialog,
    UsernameHandle,
    UiBadge,
    UiBanner,
    UiButton,
    UiIcon,
    UiList,
    UiListItem,
    UiPage,
    UiPageContainer,
    UiSeparator,
    UiSwitch,
  },
  emits: ['deleted', 'chat'],
  setup(props) {
    const contactStore = useContactStore()
    const chatStore = useChatStore()
    const isSelf = ref<boolean | null>(null)
    let ownCheckSeq = 0
    watch(
      () => props.address,
      async addr => {
        const seq = ++ownCheckSeq
        if (!addr) {
          isSelf.value = false
          return
        }
        isSelf.value = null
        try {
          const own = await isOwnAddress(addr)
          if (seq === ownCheckSeq) {
            isSelf.value = own
          }
        } catch {
          if (seq === ownCheckSeq) {
            isSelf.value = false
          }
        }
      },
      { immediate: true },
    )
    const isSavedContact = computed(() =>
      Boolean(props.address && contactStore.isContact?.(props.address)),
    )
    const showNotInContacts = computed(
      () =>
        Boolean(props.address) &&
        !isSavedContact.value &&
        isSelf.value === false,
    )
    const curatedContact = computed(() =>
      contactStore.curatedDefaults?.find(
        entry => entry.address.toLowerCase() === props.address.toLowerCase(),
      ),
    )
    return {
      contactStore,
      setNotify: contactStore.setNotify,
      getNotify: contactStore.getNotify,
      chatStore,
      profileAvatar,
      curatedContact,
      isSelf,
      isSavedContact,
      showNotInContacts,
      verifiedUsername: computed(() => {
        const confirmed = confirmedRelayUsernameOf(props.address)
        return confirmed === undefined
          ? curatedContact.value?.username
          : confirmed
      }),
    }
  },
  props: {
    conversationId: { type: String, default: '' },
    address: {
      type: String,
      default: () => '',
    },
    contact: {
      type: Object,
      default: () => ({
        profile: { name: '', avatar: '', pubKey: null },
      }),
    },
  },
  data() {
    return {
      confirmClearOpen: false,
      confirmDeleteOpen: false,
      addingContact: false,
    }
  },
  computed: {
    canDelete(): boolean {
      return Boolean(
        this.address && (this.isSavedContact || this.targetConversationId),
      )
    },
    targetConversationId(): string {
      if (this.conversationId) return this.conversationId
      const matching = this.chatStore
        .getConversationsForAddress?.(this.address)
        ?.find(c => c.kind === 'direct')
      return matching?.id ?? ''
    },
    isMuted(): boolean {
      if (this.targetConversationId) {
        return this.chatStore.isMuted?.(this.targetConversationId) ?? false
      }
      return (this.getNotify(this.address) ?? true) === false
    },
    notifications: {
      get(): boolean {
        return !this.isMuted
      },
      set(value: boolean) {
        if (this.targetConversationId) {
          this.setMute(value ? 'unmute' : 'forever')
          return
        }
        this.setNotify({ address: this.address, value: Boolean(value) })
      },
    },
    notifyOnMentionsWhenMuted: {
      get(): boolean {
        if (!this.targetConversationId) return true
        return (
          this.chatStore.getNotifyOnMentionWhenMuted?.(
            this.targetConversationId,
          ) ?? true
        )
      },
      set(value: boolean) {
        if (!this.targetConversationId) return
        this.chatStore.setConversationMentionNotify?.({
          conversationId: this.targetConversationId,
          enabled: Boolean(value),
        })
      },
    },
    displayAddress(): string {
      const pubKey = this.contact?.profile?.pubKey
      if (pubKey && typeof formatContactDisplayAddress === 'function') {
        const lotus = formatContactDisplayAddress(this.address, pubKey)
        if (lotus && lotus !== this.address) return lotus
      }
      const relay = getRelayClient()
      const parsed = relay.parseAddress(this.address)
      return parsed ? relay.formatAddress(parsed) : this.address
    },
    contactBio(): string | undefined {
      return (
        this.contact?.profile?.bio ||
        this.curatedContact?.profile?.bio ||
        undefined
      )
    },
    contactLinks(): Array<{ type: string; url: string; label?: string }> {
      const savedLinks = this.contact?.profile?.links
      const links =
        Array.isArray(savedLinks) && savedLinks.length
          ? savedLinks
          : this.curatedContact?.profile?.links
      return Array.isArray(links) ? links.filter(l => Boolean(l && l.url)) : []
    },
    // Same spoofing/impersonation cue as ChatLayout.vue's own header -- see that file's header
    // comment on `contactColorStyle` for the full "why."
    contactNameColorStyle() {
      const pubKey = this.contact?.profile?.pubKey
      if (!pubKey) return {}
      return { color: pubKeyToColor(pubKey.toBuffer()) }
    },
  },
  methods: {
    addToContacts() {
      if (
        !this.address ||
        this.addingContact ||
        this.isSavedContact ||
        this.isSelf !== false
      ) {
        return
      }
      this.addingContact = true
      try {
        const rawName = this.contact?.profile?.name?.trim()
        const resolvedName =
          (rawName && rawName !== 'Loading...' ? rawName : null) ??
          this.curatedContact?.profile?.name?.trim() ??
          this.curatedContact?.name ??
          null
        const pubKey = this.contact?.profile?.pubKey ?? null
        const profile = {
          name: resolvedName,
          signedName: this.contact?.profile?.signedName ?? undefined,
          username:
            this.verifiedUsername === null
              ? null
              : (this.verifiedUsername ??
                this.contact?.profile?.username ??
                null),
          bio: this.contactBio ?? null,
          avatar: this.contact?.profile?.avatar ?? null,
          links: this.contactLinks.length ? this.contactLinks : undefined,
          pubKey,
          isBot: this.contact?.profile?.isBot,
          accountType: this.contact?.profile?.accountType,
          botRole: this.contact?.profile?.botRole,
          botKindInferred: this.contact?.profile?.botKindInferred,
        }
        this.contactStore.addContact({
          address: this.address,
          contact: { profile },
        })
        if (!pubKey || profile.isBot === undefined) {
          void this.contactStore.refresh?.(this.address)
        }
        infoNotify(this.$t('chatRightDrawer.contactAdded'))
      } catch (err) {
        errorNotify(err)
      } finally {
        this.addingContact = false
      }
    },
    setMute(duration: ConversationMuteDuration) {
      if (!this.targetConversationId) return
      this.chatStore.setConversationMute?.({
        conversationId: this.targetConversationId,
        duration,
      })
    },
    contactDeleted() {
      this.confirmDeleteOpen = false
      this.$emit('deleted')
    },
    copyAddress() {
      copyToClipboard(this.displayAddress)
        .then(() => addressCopiedNotify())
        .catch(() => {
          // fail
        })
    },
    getLinkIcon(type: string): string {
      switch (type) {
        case 'website':
          return 'language'
        case 'github':
          return 'code'
        case 'x':
          return 'tag'
        case 'telegram':
          return 'send'
        case 'discord':
          return 'chat'
        default:
          return 'link'
      }
    },
    formatLinkUrl(url: string): string {
      if (!url) return '#'
      if (/^https?:\/\//i.test(url)) return url
      return `https://${url}`
    },
  },
})
</script>

<style lang="scss" scoped>
.info-contact-bio {
  color: var(--q-color-text-secondary);
}

.info-action-row {
  flex-wrap: wrap;
}

.info-not-in-contacts-badge {
  font-weight: 500;
}
</style>
