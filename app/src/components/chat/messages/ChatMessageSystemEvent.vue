<template>
  <div
    class="chat-system-event full-width row justify-center q-my-xs"
    data-testid="chat-system-event"
    role="note"
  >
    <span class="chat-system-event__pill text-caption text-center">
      {{ label }}
    </span>
  </div>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type { GroupSystemEventItem } from '@frank/cashweb/types/messages'
import { useContactStore } from '../../../stores/contacts'
import {
  isRawEvmAddress,
  isShortenedRawEvmAddress,
  profilePubKey,
  shortDisplayAddress,
} from '../../../utils/short-address'

export default defineComponent({
  name: 'ChatMessageSystemEvent',
  props: {
    item: {
      type: Object as PropType<GroupSystemEventItem>,
      required: true,
    },
    senderAddress: {
      type: String,
      default: '',
    },
  },
  setup() {
    const contacts = useContactStore()
    return { contacts }
  },
  computed: {
    actorName(): string {
      return this.resolveDisplayName(this.senderAddress)
    },
    memberName(): string {
      return this.resolveDisplayName(
        this.item.targetAddress || this.senderAddress,
      )
    },
    label(): string {
      if (this.item.summary) {
        return this.item.summary
      }
      switch (this.item.kind) {
        case 'member-joined':
          return this.$t('groupChat.systemEventMemberJoined', {
            member: this.memberName,
          })
        case 'member-removed':
          return this.$t('groupChat.systemEventMemberRemoved', {
            member: this.memberName,
          })
        case 'member-left':
          return this.$t('groupChat.systemEventMemberLeft', {
            member: this.memberName,
          })
        case 'admin-promoted':
          return this.$t('groupChat.systemEventAdminPromoted', {
            member: this.memberName,
          })
        case 'admin-demoted':
          return this.$t('groupChat.systemEventAdminDemoted', {
            member: this.memberName,
          })
        case 'metadata-updated':
          return this.$t('groupChat.systemEventMetadataUpdated', {
            actor: this.actorName,
          })
        case 'message-pinned':
          return this.$t('groupChat.systemEventMessagePinned', {
            actor: this.actorName,
          })
        default:
          return this.item.kind
      }
    },
  },
  methods: {
    resolveDisplayName(address: string | undefined): string {
      if (!address) return ''
      const contact = this.contacts.getContact?.(address)
      const profile = this.contacts.getContactProfile?.(address)
      const rawName = contact?.profile?.name || profile?.name
      const trimmed = typeof rawName === 'string' ? rawName.trim() : ''
      if (
        trimmed &&
        trimmed !== 'Loading...' &&
        !isRawEvmAddress(trimmed) &&
        !isShortenedRawEvmAddress(trimmed)
      ) {
        return trimmed
      }
      const pubKey = profilePubKey(contact?.profile) ?? profilePubKey(profile)
      return shortDisplayAddress(
        address,
        pubKey,
        this.$t('groupChat.unnamedMember'),
      )
    },
  },
})
</script>

<style scoped>
.chat-system-event__pill {
  display: inline-block;
  padding: 3px 12px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.14);
  color: var(--q-color-text-secondary, inherit);
  max-width: 90%;
}
</style>
