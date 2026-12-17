<template>
  <UiBadge
    v-if="badgeInfo"
    :color="badgeInfo.color"
    :outline="badgeInfo.outline"
    :class="['account-badge q-ml-xs text-bold', badgeInfo.toneClass]"
    :title="$t(badgeInfo.i18nKey)"
    :data-test="badgeInfo.testId"
    :data-testid="badgeInfo.testId"
  >
    <UiIcon
      v-if="badgeInfo.icon"
      :name="badgeInfo.icon"
      size="11px"
      class="q-mr-xs"
    />
    <span class="account-badge__label">{{ $t(badgeInfo.i18nKey) }}</span>
  </UiBadge>
</template>

<script lang="ts">
import { computed, defineComponent } from 'vue'
import { useContactStore } from 'src/stores/contacts'
import { inferCuratedBotAttributes } from 'src/utils/curated-bots'
import { UiBadge, UiIcon } from '../ui'

export default defineComponent({
  name: 'AccountBadge',
  components: {
    UiBadge,
    UiIcon,
  },
  props: {
    address: {
      type: String,
      default: '',
    },
    name: {
      type: String,
      default: '',
    },
    accountType: {
      type: Number,
      default: undefined,
    },
    botRole: {
      type: Number,
      default: undefined,
    },
    isBot: {
      type: Boolean,
      default: undefined,
    },
    curated: {
      type: Boolean,
      default: undefined,
    },
  },
  setup(props) {
    const contactStore = useContactStore()

    const badgeInfo = computed(() => {
      const isCurated =
        props.curated !== undefined
          ? props.curated
          : props.address && typeof contactStore.isCurated === 'function'
            ? contactStore.isCurated(props.address)
            : false

      let resolvedType = props.accountType
      let resolvedRole = props.botRole
      let resolvedIsBot = props.isBot

      if (
        isCurated &&
        (resolvedType === undefined || resolvedType === 0) &&
        resolvedRole === undefined
      ) {
        let contactName = props.name || ''
        if (
          !contactName &&
          props.address &&
          typeof contactStore.getContact === 'function'
        ) {
          const contact = contactStore.getContact(props.address)
          if (contact?.profile) {
            contactName = contact.profile.name || ''
            if (resolvedType === undefined || resolvedType === 0) {
              resolvedType = contact.profile.accountType
            }
            if (resolvedRole === undefined) {
              resolvedRole = contact.profile.botRole
            }
            if (resolvedIsBot === undefined) {
              resolvedIsBot = contact.profile.isBot
            }
          }
        }
        if (
          !contactName &&
          props.address &&
          Array.isArray(contactStore.curatedDefaults)
        ) {
          const entry = contactStore.curatedDefaults.find(
            d =>
              d.address &&
              d.address.toLowerCase() === props.address.toLowerCase(),
          )
          if (entry?.name) {
            contactName = entry.name
          }
        }
        if (
          contactName &&
          (resolvedType === undefined || resolvedType === 0) &&
          resolvedRole === undefined
        ) {
          const inferred = inferCuratedBotAttributes(contactName)
          if (inferred.accountType !== undefined) {
            resolvedType = inferred.accountType
          }
          if (inferred.botRole !== undefined) {
            resolvedRole = inferred.botRole
          }
          if (inferred.isBot !== undefined && resolvedIsBot === undefined) {
            resolvedIsBot = inferred.isBot
          }
        }
      }

      const type =
        resolvedType !== undefined ? resolvedType : resolvedIsBot ? 1 : 0

      const role = resolvedRole

      if (isCurated) {
        if (type === 2 && role === 2) {
          return {
            i18nKey: 'profile.badgeFaucet',
            icon: 'payments',
            color: undefined,
            toneClass: 'account-badge--faucet',
            outline: false,
            testId: 'badge-official-faucet',
          }
        }
        if (type === 1 && role === 1) {
          return {
            i18nKey: 'profile.badgeAi',
            icon: 'auto_awesome',
            color: undefined,
            toneClass: 'account-badge--ai',
            outline: false,
            testId: 'badge-official-ai',
          }
        }
        if ((type === 1 || type === 2) && role === 3) {
          return {
            i18nKey: 'profile.badgeOfficialGame',
            icon: 'casino',
            color: 'negative',
            toneClass: 'account-badge--game',
            outline: false,
            testId: 'badge-official-game',
          }
        }
        if ((type === 1 || type === 2) && role === 5) {
          return {
            i18nKey: 'profile.badgeOfficialMerchant',
            icon: 'storefront',
            color: 'positive',
            toneClass: 'account-badge--merchant',
            outline: false,
            testId: 'badge-official-merchant',
          }
        }
        if ((type === 1 || type === 2) && role === 6) {
          return {
            i18nKey: 'profile.badgeOfficialModerator',
            icon: 'shield',
            color: undefined,
            toneClass: 'account-badge--moderator',
            outline: false,
            testId: 'badge-official-moderator',
          }
        }
        if ((type === 1 || type === 2) && role === 7) {
          return {
            i18nKey: 'profile.badgeOfficialAnnouncer',
            icon: 'campaign',
            color: undefined,
            toneClass: 'account-badge--announcer',
            outline: false,
            testId: 'badge-official-announcer',
          }
        }
        if ((type === 1 || type === 2) && role === 4) {
          return {
            i18nKey: 'profile.badgeOfficialBridge',
            icon: 'swap_horiz',
            color: undefined,
            toneClass: 'account-badge--bridge',
            outline: false,
            testId: 'badge-official-bridge',
          }
        }
        if (type === 1) {
          return {
            i18nKey: 'profile.badgeOfficialBot',
            icon: 'smart_toy',
            color: undefined,
            toneClass: 'account-badge--bot',
            outline: false,
            testId: 'badge-official-bot',
          }
        }
        if (type === 2) {
          return {
            i18nKey: 'profile.badgeOfficialService',
            icon: 'build',
            color: undefined,
            toneClass: 'account-badge--service',
            outline: false,
            testId: 'badge-official-service',
          }
        }
        return {
          i18nKey: 'profile.badgeOfficial',
          icon: 'verified',
          color: 'primary',
          toneClass: 'account-badge--official',
          outline: false,
          testId: 'badge-official',
        }
      }

      // Not curated
      if (type === 1 || type === 2 || props.isBot) {
        if (role === 1) {
          return {
            i18nKey: 'profile.botRoleAssistant',
            icon: 'auto_awesome',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-ai',
          }
        }
        if (role === 2) {
          return {
            i18nKey: 'profile.botRoleFaucet',
            icon: 'payments',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-faucet',
          }
        }
        if (role === 3) {
          return {
            i18nKey: 'profile.badgeGame',
            icon: 'casino',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-game',
          }
        }
        if (role === 5) {
          return {
            i18nKey: 'profile.badgeMerchant',
            icon: 'storefront',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-merchant',
          }
        }
        if (role === 6) {
          return {
            i18nKey: 'profile.badgeModerator',
            icon: 'shield',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-moderator',
          }
        }
        if (role === 7) {
          return {
            i18nKey: 'profile.badgeAnnouncer',
            icon: 'campaign',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-announcer',
          }
        }
        if (role === 4) {
          return {
            i18nKey: 'profile.badgeBridge',
            icon: 'swap_horiz',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-bridge',
          }
        }
        if (type === 2) {
          return {
            i18nKey: 'profile.accountTypeService',
            icon: 'build',
            color: undefined,
            toneClass: 'account-badge--uncurated',
            outline: true,
            testId: 'badge-service',
          }
        }
        return {
          i18nKey: 'profile.badgeBot',
          icon: 'smart_toy',
          color: undefined,
          toneClass: 'account-badge--uncurated',
          outline: true,
          testId: 'badge-bot',
        }
      }

      if (type === 3) {
        return {
          i18nKey: 'profile.accountTypeOrganization',
          icon: 'corporate_fare',
          color: undefined,
          toneClass: 'account-badge--uncurated',
          outline: true,
          testId: 'badge-org',
        }
      }

      return null
    })

    return {
      badgeInfo,
    }
  },
})
</script>

<style scoped>
.account-badge {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  justify-content: flex-start;
  font-size: 10px;
  padding: 2px 5px;
  line-height: 1.1;
  vertical-align: middle;
  border-radius: 4px;
}

.account-badge__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.account-badge--faucet {
  background: var(--q-secondary);
  color: var(--q-on-primary-color-text, #ffffff);
}

.account-badge--ai {
  background: var(--q-accent);
  color: var(--q-on-primary-color-text, #ffffff);
}

.account-badge--moderator {
  background: var(--q-info);
  color: var(--q-on-primary-color-text, #ffffff);
}

.account-badge--announcer {
  background: var(--q-warning);
  color: var(--q-color-text);
}

.account-badge--bridge {
  background: var(--q-secondary);
  color: var(--q-on-primary-color-text, #ffffff);
}

.account-badge--bot {
  background: var(--q-accent);
  color: var(--q-on-primary-color-text, #ffffff);
}

.account-badge--service {
  background: var(--q-secondary);
  color: var(--q-on-primary-color-text, #ffffff);
}

.account-badge--uncurated {
  color: var(--q-color-text-secondary);
  border-color: var(--q-color-text-secondary);
}
</style>
