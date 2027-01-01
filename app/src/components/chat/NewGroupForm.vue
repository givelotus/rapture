<template>
  <UiCard flat bordered class="new-group-form" data-test="new-group-form">
    <!-- The page's app header carries the title and the back arrow (which calls `cancel`). -->
    <UiCardSection class="q-gutter-sm">
      <UiInput
        v-model="groupName"
        filled
        dense
        :autofocus="!narrow"
        :label="$t('groupChat.groupNameLabel')"
        :placeholder="$t('groupChat.groupNamePlaceholder')"
        data-test="group-name-input"
        data-testid="group-name-input"
      />

      <ContactAddressInput
        v-model="memberFilter"
        mode="filter"
        :entries="allContacts"
        :exclude-addresses="selectedAddresses"
        :label="$t('groupChat.selectMembersLabel')"
        :action-label="$t('groupChat.addByAddressBtn')"
        action-icon="person_add"
        input-data-test="group-member-search"
        button-data-test="group-add-address-btn"
        @select="onSelectTypedMember"
      />

      <div
        v-if="selectedAddresses.length > 0"
        class="row items-center q-gutter-xs q-pt-xs"
        data-test="selected-group-members"
      >
        <UiChip
          v-for="addr in selectedAddresses"
          :key="addr"
          removable
          dense
          color="primary"
          text-color="white"
          data-test="selected-group-member-chip"
          @remove="toggleMember(addr)"
        >
          {{ displayMemberLabel(addr) }}
        </UiChip>
      </div>

      <UiList
        v-if="filteredContacts.length > 0"
        bordered
        separator
        dense
        class="rounded-borders"
        style="max-height: 200px; overflow-y: auto"
        data-test="group-contacts-list"
      >
        <UiListItem
          v-for="entry in filteredContacts"
          :key="entry.address"
          clickable
          data-test="group-contact-item"
          @click="toggleMember(entry.address)"
        >
          <template #avatar>
            <UiCheckbox
              :model-value="isSelected(entry.address)"
              @click.stop
              @update:model-value="toggleMember(entry.address)"
            />
          </template>
          <div class="row items-center q-gutter-xs">
            <span class="text-weight-medium">
              {{
                entry.name || entry.shortDisplay || formatShort(entry.address)
              }}
            </span>
            <span
              v-if="entry.username"
              class="text-caption new-group-form__addr"
              data-test="group-contact-username"
            >
              @{{ entry.username }}
            </span>
            <UiBadge
              v-if="entry.isBot"
              outline
              color="secondary"
              :label="$t('contactAddressInput.botBadge')"
              data-test="group-contact-bot-badge"
            />
          </div>
          <div class="text-caption font-mono new-group-form__addr">
            {{ entry.shortDisplay || formatShort(entry.address) }}
          </div>
        </UiListItem>
      </UiList>

      <div class="new-group-advanced">
        <UiButton
          flat
          dense
          no-caps
          color="primary"
          :icon-right="showAdvanced ? 'expand_less' : 'expand_more'"
          :label="$t('groupChat.relayPricingOptions')"
          :aria-expanded="showAdvanced"
          data-test="group-advanced-toggle"
          @click="showAdvanced = !showAdvanced"
        />
        <div v-show="showAdvanced" class="q-gutter-sm q-pt-xs">
          <UiCombobox
            v-model="relayBaseUrl"
            :options="relayOptions"
            allow-custom
            :loading="discoveringRelays"
            :label="$t('groupChat.hostingRelayLabel')"
            data-test="group-relay-input"
            data-testid="group-relay-select"
            @create-value="onCreateRelayOrigin"
            @update:search-term="relayInput = $event"
          />
          <div
            v-if="discoveryFailed"
            class="text-caption"
            role="status"
            data-test="group-relay-discovery-error"
          >
            {{ $t('groupChat.discoveryFailed') }}
          </div>
          <!-- The creator sets what one write costs; members see it before they write. -->
          <UiInput
            v-model="writePrice"
            filled
            dense
            inputmode="decimal"
            :disable="!relayTerms"
            :label="$t('groupChat.writePriceInputLabel', { unit: priceUnit })"
            :hint="
              relayTerms
                ? $t('groupChat.writePriceHint', { minimum: minimumLabel })
                : termsFailed
                  ? $t('groupChat.writePriceTermsFailed')
                  : ''
            "
            :error="priceInvalid"
            :error-message="
              $t('groupChat.writePriceInvalid', { minimum: minimumLabel })
            "
            data-test="group-write-price-input"
            data-testid="group-write-price-input"
          >
            <template v-if="loadingTerms" #append>
              <UiSpinner size="16px" color="primary" />
            </template>
          </UiInput>
        </div>
      </div>
    </UiCardSection>

    <UiBanner
      v-if="creationError"
      tone="error"
      class="text-negative"
      role="alert"
      data-test="group-creation-error"
      >{{
        creationError.startsWith('groupChat.')
          ? $t(creationError)
          : creationError
      }}</UiBanner
    >
    <UiCardActions align="right" class="q-px-md q-pb-md">
      <UiButton
        flat
        no-caps
        :label="$t('groupChat.cancel')"
        data-test="cancel-create-group"
        @click="cancel"
      />
      <UiButton
        color="primary"
        unelevated
        no-caps
        :loading="creating"
        :disable="!canSubmit || creating"
        :label="
          creating
            ? $t('groupChat.creatingGroup')
            : $t('groupChat.createGroupBtn')
        "
        data-test="create-group-submit"
        data-testid="create-group-submit"
        @click="submitCreateGroup"
      />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  ref,
  onBeforeUnmount,
  onMounted,
  watch,
  type PropType,
} from 'vue'
import { useRouter } from 'vue-router'
import { getRelayClient } from '../../composables/useRelayClient'
import {
  discoverRelayOrigins,
  isLoopbackHttpOrigin,
} from '@frank/cashweb/relay/relay-discovery'
import { normalizeGroupRelayOrigin } from '@frank/cashweb/groups'
import { accountSession } from '../../accounts/session'
import { messagingState } from '../../utils/messaging-state'
import { useChatStore } from '../../stores/chats'
import { useContactStore, type ContactState } from '../../stores/contacts'
import {
  isChainAddress,
  toChainDisplayAddress,
} from '../../utils/chain-address'
import {
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
} from '../../utils/own-address'
import {
  buildContactDirectoryEntries,
  filterContactDirectoryEntries,
  type ContactDirectoryEntry,
} from '../../utils/contact-directory-entries'
import ContactAddressInput, {
  type ContactAddressSelection,
} from '../common/ContactAddressInput.vue'
import { openChat } from '../../utils/routes'
import { errorNotify } from '../../utils/notifications'
import { registryAmountAdapter } from '../../utils/chain-amount'
import {
  groupWritePriceLabel,
  parseGroupWritePriceInput,
} from '../../utils/group-write-price'
import { profilePubKey, shortDisplayAddress } from '../../utils/short-address'
import { isNarrowWidth } from '../../utils/layout'
import {
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiCheckbox,
  UiChip,
  UiCombobox,
  UiInput,
  UiList,
  UiListItem,
  UiSpinner,
} from 'src/components/ui'
import { getEffectiveScreenWidth } from '../../utils/mobile-viewport-scale'

export default defineComponent({
  name: 'NewGroupForm',
  components: {
    ContactAddressInput,
    UiBadge,
    UiBanner,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiCheckbox,
    UiChip,
    UiCombobox,
    UiInput,
    UiList,
    UiListItem,
    UiSpinner,
  },
  props: {
    initialMembers: { type: Array as PropType<string[]>, default: () => [] },
  },
  emits: ['cancel'],
  setup(props, { emit }) {
    const chatStore = useChatStore()
    let contactStore: ReturnType<typeof useContactStore> | null = null
    try {
      contactStore = useContactStore()
    } catch {
      contactStore = null
    }
    const router = useRouter()
    // A phone does not open the keyboard (and hide the bottom bar) before the user picks a field.
    const narrow = isNarrowWidth(
      getEffectiveScreenWidth(
        typeof window !== 'undefined' ? window.innerWidth : 1024,
      ),
    )
    const showAdvanced = ref(!narrow)
    const groupName = ref('')
    const memberFilter = ref('')
    const selectedAddresses = ref<string[]>(
      Array.from(new Set(props.initialMembers)),
    )
    const relayBaseUrl = ref('')
    const relayInput = ref('')
    const relayOptions = ref<string[]>([])
    const discoveringRelays = ref(false)
    const discoveryFailed = ref(false)
    const creating = ref(false)
    const creationError = ref('')
    const revision = accountSession.state.revision
    const account = accountSession.state.account
    const chainIdentifier = getRelayClient().chainIdentifier
    let installedHome = ''
    let active = true
    const discovery = new AbortController()
    const sameSession = () =>
      active &&
      accountSession.state.revision === revision &&
      accountSession.state.account === account &&
      getRelayClient().chainIdentifier === chainIdentifier &&
      messagingState.status === 'ready'
    const currentHome = () => {
      if (!sameSession()) return false
      try {
        return chatStore.getGroupHomeRelay() === installedHome
      } catch {
        return false
      }
    }
    try {
      installedHome = chatStore.getGroupHomeRelay()
      relayBaseUrl.value = installedHome
      relayOptions.value = [installedHome]
    } catch (error) {
      creationError.value =
        error instanceof Error ? error.message : String(error)
    }
    watch(
      () => [
        accountSession.state.revision,
        accountSession.state.account,
        getRelayClient().chainIdentifier,
        messagingState.status,
      ],
      () => {
        if (!sameSession()) {
          active = false
          discovery.abort()
          discoveringRelays.value = false
          relayOptions.value = []
          creationError.value = 'groupChat.sessionChanged'
        }
      },
    )
    onMounted(async () => {
      if (!installedHome) return
      discoveringRelays.value = true
      try {
        const hints = await discoverRelayOrigins({
          baseUrl: installedHome,
          fetch: (...args) => fetch(...args),
          signal: discovery.signal,
          // A home relay on loopback HTTP is a local setup (the lab, a dev relay); its own
          // origin and peers are loopback too. A public home keeps HTTPS public hints only.
          allowLoopbackHttp: isLoopbackHttpOrigin(installedHome),
        })
        if (currentHome())
          relayOptions.value = Array.from(new Set([installedHome, ...hints]))
      } catch {
        if (currentHome()) discoveryFailed.value = true
      } finally {
        if (sameSession()) discoveringRelays.value = false
      }
    })
    onBeforeUnmount(() => {
      active = false
      discovery.abort()
    })
    const addRelayOrigin = (
      value: string,
      done: (value?: string, mode?: 'add-unique') => void,
    ) => {
      try {
        const origin = normalizeGroupRelayOrigin(value.trim())
        done(origin, 'add-unique')
      } catch {
        creationError.value = 'groupChat.invalidRelay'
        done()
      }
    }
    const onCreateRelayOrigin = (value: string) => {
      addRelayOrigin(value, origin => {
        if (!origin) return
        if (!relayOptions.value.includes(origin)) {
          relayOptions.value = [...relayOptions.value, origin]
        }
        relayBaseUrl.value = origin
        relayInput.value = origin
      })
    }

    const ownAddress =
      typeof useReactiveOwnCanonicalAddress === 'function'
        ? useReactiveOwnCanonicalAddress()
        : ref<string | null>(null)
    const resolvedLabels = ref<Record<string, string>>({})

    const allContacts = computed<ContactDirectoryEntry[]>(() => {
      const contacts = (contactStore?.contacts ??
        contactStore?.getContacts ??
        {}) as Record<string, ContactState | undefined>
      return buildContactDirectoryEntries({
        contacts,
        conversations: chatStore.conversations,
        getContact: contactStore?.getContact,
        ownAddress: ownAddress.value,
      })
    })

    const filteredContacts = computed(() =>
      filterContactDirectoryEntries(allContacts.value, memberFilter.value),
    )

    const isSelected = (address: string): boolean =>
      selectedAddresses.value.some(a => sameCanonicalAddress(a, address))

    const toggleMember = (address: string) => {
      const canonical = isChainAddress(address)
        ? toChainDisplayAddress(address)
        : address.trim()
      if (!canonical) return
      const idx = selectedAddresses.value.findIndex(a =>
        sameCanonicalAddress(a, canonical),
      )
      if (idx >= 0) {
        selectedAddresses.value.splice(idx, 1)
      } else {
        selectedAddresses.value.push(canonical)
      }
    }

    const onSelectTypedMember = (selection: ContactAddressSelection) => {
      const canonical = isChainAddress(selection.address)
        ? toChainDisplayAddress(selection.address)
        : selection.address.trim()
      if (!canonical) return
      if (!isSelected(canonical)) {
        selectedAddresses.value.push(canonical)
      }
      if (selection.label || selection.username) {
        resolvedLabels.value = {
          ...resolvedLabels.value,
          [canonical.toLowerCase()]:
            selection.label ||
            (selection.username ? `@${selection.username}` : ''),
        }
      }
      memberFilter.value = ''
    }

    const canAddTypedAddress = computed(() => {
      const candidate = memberFilter.value.trim()
      return Boolean(
        candidate && isChainAddress(candidate) && !isSelected(candidate),
      )
    })

    const tryAddTypedAddress = () => {
      const candidate = memberFilter.value.trim()
      if (!candidate || !isChainAddress(candidate)) return
      toggleMember(candidate)
      memberFilter.value = ''
    }

    // The hosting relay's network and least price, read before the creator picks a price.
    const writePrice = ref('')
    const relayTerms = ref<{
      relay: string
      network: string
      minPriceWei: bigint
    }>()
    const loadingTerms = ref(false)
    const termsFailed = ref(false)
    const chosenRelay = () => {
      try {
        return normalizeGroupRelayOrigin(
          relayInput.value.trim() || relayBaseUrl.value.trim(),
        )
      } catch {
        return ''
      }
    }
    let termsRequest = 0
    const loadTerms = async () => {
      const relay = chosenRelay()
      if (!relay || relayTerms.value?.relay === relay) return
      const request = ++termsRequest
      const previousMinimum = relayTerms.value
        ? groupWritePriceLabel(
            relayTerms.value.network,
            relayTerms.value.minPriceWei,
          )
        : undefined
      relayTerms.value = undefined
      termsFailed.value = false
      loadingTerms.value = true
      try {
        const terms = await chatStore.groupRelayWriteTerms(relay)
        if (request !== termsRequest || !sameSession()) return
        relayTerms.value = { relay, ...terms }
        const chain = registryAmountAdapter(terms.network)
        // The relay's minimum is the starting price; a price the creator typed stays unless it
        // was the previous relay's minimum.
        if (
          chain &&
          (!writePrice.value.trim() ||
            `${writePrice.value.trim()} ${chain.unit}` === previousMinimum)
        )
          writePrice.value = chain.toDisplayAmount(terms.minPriceWei)
      } catch {
        if (request === termsRequest && sameSession()) termsFailed.value = true
      } finally {
        if (request === termsRequest) loadingTerms.value = false
      }
    }
    watch([relayBaseUrl, relayInput], () => void loadTerms())
    onMounted(() => void loadTerms())
    const priceUnit = computed(() =>
      relayTerms.value
        ? (registryAmountAdapter(relayTerms.value.network)?.unit ?? '')
        : '',
    )
    const minimumLabel = computed(() =>
      relayTerms.value
        ? groupWritePriceLabel(
            relayTerms.value.network,
            relayTerms.value.minPriceWei,
          )
        : '',
    )
    const writePriceWei = computed(() =>
      relayTerms.value
        ? parseGroupWritePriceInput(relayTerms.value.network, writePrice.value)
        : undefined,
    )
    const priceInvalid = computed(
      () =>
        Boolean(relayTerms.value) &&
        (writePriceWei.value === undefined ||
          writePriceWei.value < relayTerms.value!.minPriceWei),
    )

    const canSubmit = computed(() => {
      return Boolean(
        groupName.value.trim().length > 0 &&
        installedHome &&
        sameSession() &&
        relayTerms.value?.relay === chosenRelay() &&
        !priceInvalid.value,
      )
    })

    const formatShort = (addr: string) => {
      const pubKey = profilePubKey(contactStore?.getContactProfile?.(addr))
      return shortDisplayAddress(addr, pubKey)
    }

    const displayMemberLabel = (addr: string) => {
      const found = allContacts.value.find(c =>
        sameCanonicalAddress(c.address, addr),
      )
      if (found?.name) return found.name
      if (found?.username) return `@${found.username}`
      const remembered = resolvedLabels.value[addr.toLowerCase()]
      if (remembered) return remembered
      return found?.shortDisplay || formatShort(addr)
    }

    const cancel = () => {
      active = false
      discovery.abort()
      emit('cancel')
    }

    const submitCreateGroup = async () => {
      if (!canSubmit.value || creating.value) return
      if (!currentHome()) {
        creationError.value = 'groupChat.sessionChanged'
        return
      }
      creating.value = true
      creationError.value = ''
      try {
        const members = [...selectedAddresses.value]
        if (canAddTypedAddress.value) {
          members.push(toChainDisplayAddress(memberFilter.value.trim()))
        }
        const conv = await chatStore.createGroupConversation({
          groupName: groupName.value.trim(),
          memberAddresses: members,
          relayUrl: normalizeGroupRelayOrigin(
            relayInput.value.trim() || relayBaseUrl.value.trim(),
          ),
          writePriceWei: writePriceWei.value,
        })
        // Leaving the page must not redirect a newer draft when creation settles.
        if (!currentHome()) return
        // The group exists, but its relay refused the creator's price: say so.
        if (conv.groupState?.writePriceRefusal)
          errorNotify(new Error('Group write price refused'), {
            fallbackKey: 'groupChat.writePriceRefusedAtCreation',
          })
        chatStore.setActiveConversation(conv.id)
        await openChat(router, conv.id, { replace: true })
      } catch (err) {
        if (currentHome()) {
          creationError.value = err instanceof Error ? err.message : String(err)
          errorNotify(err instanceof Error ? err : new Error(String(err)))
        }
      } finally {
        creating.value = false
      }
    }

    return {
      groupName,
      memberFilter,
      selectedAddresses,
      relayBaseUrl,
      relayInput,
      relayOptions,
      discoveringRelays,
      discoveryFailed,
      addRelayOrigin,
      onCreateRelayOrigin,
      creating,
      filteredContacts,
      allContacts,
      isSelected,
      toggleMember,
      onSelectTypedMember,
      canAddTypedAddress,
      tryAddTypedAddress,
      canSubmit,
      formatShort,
      displayMemberLabel,
      cancel,
      narrow,
      showAdvanced,
      creationError,
      submitCreateGroup,
      writePrice,
      relayTerms,
      loadingTerms,
      termsFailed,
      priceUnit,
      minimumLabel,
      priceInvalid,
    }
  },
})
</script>

<style scoped>
.new-group-form {
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
}
.new-group-form :deep(.ui-btn) {
  min-height: 44px;
}
.new-group-form :deep(.ui-btn--round) {
  min-width: 44px;
}
.new-group-form :deep(.ui-combobox__control),
.new-group-form :deep(.ui-combobox__input),
.new-group-form :deep(.ui-combobox__toggle) {
  min-height: 44px;
}
.new-group-advanced__summary {
  cursor: pointer;
  min-height: 44px;
  display: flex;
  align-items: center;
  color: var(--q-color-text-secondary);
  user-select: none;
}
.new-group-form :deep(.ui-list-item) {
  min-height: 44px;
}
.new-group-form :deep(.ui-input),
.new-group-form :deep(.ui-list-item__main) {
  min-width: 0;
}
.new-group-form :deep(.ui-chip) {
  max-width: 100%;
}
.new-group-form :deep(.ui-chip__content) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.new-group-form__addr {
  color: var(--q-color-text-secondary);
}
</style>
