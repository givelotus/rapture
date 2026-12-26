<template>
  <UiPageContainer>
    <UiPage class="q-ma-none q-pa-sm">
      <UiCard>
        <UiCardSection class="row items-center justify-between no-wrap">
          <div class="text-h6">
            {{
              isConversationMode
                ? $t('newContactDialog.startConversation')
                : $t('newContactDialog.newContact')
            }}
          </div>
          <extension-popout-btn />
        </UiCardSection>
        <UiCardSection class="q-pt-none">
          <div class="row items-center no-wrap q-gutter-x-xs">
            <UiInput
              class="col text-weight-medium"
              v-model="address"
              filled
              dense
              spellcheck="false"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              :placeholder="inputPlaceholder"
              :aria-busy="lookupPending"
              ref="addressRef"
              data-test="address-input"
              @keydown.enter.prevent="onEnter()"
            >
              <template v-if="selectedExistingAddress" #append>
                <UiButton
                  round
                  dense
                  flat
                  icon="close"
                  size="sm"
                  :title="$t('newContactDialog.clearContact')"
                  data-test="clear-contact-btn"
                  @click="clearSelectedContact"
                />
              </template>
            </UiInput>
            <UiButton
              flat
              round
              dense
              color="primary"
              icon="qr_code_scanner"
              :aria-label="$t('qrScanner.open')"
              :title="$t('qrScanner.open')"
              data-test="add-contact-scan"
              @click="showMyQrDialog = !showMyQrDialog"
            />
          </div>

          <!-- Existing contact suggestions dropdown / list -->
          <div
            v-if="showSuggestions"
            class="existing-contacts-dropdown q-mt-xs rounded-borders shadow-2"
            data-test="existing-contacts-suggestions"
          >
            <UiList separator dense>
              <div
                class="text-caption add-contact-muted q-px-md q-py-xs"
                role="presentation"
              >
                {{ $t('newContactDialog.existingContacts') }}
              </div>
              <UiListItem
                v-for="item in matchingExistingContacts"
                :key="item.address"
                clickable
                class="q-py-sm"
                data-test="existing-contact-item"
                @click="selectExistingContact(item.address, item.contact, true)"
              >
                <template #avatar>
                  <UiAvatar size="32px">
                    <img
                      v-if="item.contact.profile?.avatar"
                      :src="item.contact.profile.avatar"
                    />
                    <UiIcon
                      v-else
                      :name="
                        item.contact.profile?.isBot ? 'smart_toy' : 'person'
                      "
                      color="primary"
                    />
                  </UiAvatar>
                </template>
                <div class="text-weight-bold">
                  {{
                    item.contact.profile?.name ||
                    formatShortAddress(
                      formatDisplayAddress(
                        item.address,
                        item.contact.profile?.pubKey,
                      ),
                    )
                  }}
                  <username-handle
                    v-if="item.contact.profile?.username"
                    :username="item.contact.profile.username"
                    class="q-ml-xs"
                  />
                </div>
                <div class="text-caption add-contact-muted font-mono">
                  {{
                    formatShortAddress(
                      formatDisplayAddress(
                        item.address,
                        item.contact.profile?.pubKey,
                      ),
                    )
                  }}
                </div>
                <template #side>
                  <UiIcon name="arrow_forward" size="xs" color="primary" />
                </template>
              </UiListItem>
            </UiList>
          </div>

          <UiInput
            v-if="isConversationMode"
            v-model="topic"
            filled
            dense
            class="q-mt-sm"
            :label="$t('newContactDialog.topicOptional')"
            :placeholder="$t('newContactDialog.topicPlaceholder')"
            data-test="topic-input"
            @keydown.enter.prevent="onEnter()"
          />
        </UiCardSection>
        <div class="q-sr-only" role="status" aria-live="polite">
          <span v-if="lookupPending">{{ $t('newContactDialog.loading') }}</span>
          <span v-else-if="isSecurityBlocked">
            {{ securityBlockTitle }}:
            {{ $t(`newContactDialog.lookup.${lookupFailure}`) }}
          </span>
          <span v-else-if="showNotFound">{{
            $t('newContactDialog.notFound')
          }}</span>
          <span v-else-if="contact">{{
            $t('newContactDialog.found', {
              name: contact.profile?.name ?? '',
            })
          }}</span>
          <span v-else-if="isEmailRecipient">{{ emailAffordanceLabel }}</span>
        </div>
        <Transition name="add-contact-slide">
          <UiCardSection class="q-py-none" v-if="lookupPending">
            <UiListItem>
              <template #avatar>
                <UiSkeleton type="QAvatar" animation="none" />
              </template>
              <div>
                <UiSkeleton type="text" animation="none" />
              </div>
              <div class="q-mt-xs">
                <UiSkeleton type="text" animation="none" />
              </div>
            </UiListItem>
          </UiCardSection>
          <UiCardSection
            v-else-if="isSecurityBlocked"
            class="q-py-none"
            role="alert"
            data-test="open-handle-security-warning"
          >
            <UiListItem
              class="rounded-borders add-contact-security-warning q-my-xs"
            >
              <template #avatar>
                <UiIcon color="negative" name="gpp_bad" size="xl" />
              </template>
              <div class="text-weight-bold text-negative">
                {{ securityBlockTitle }}
              </div>
              <div
                class="text-caption add-contact-muted"
                data-test="contact-lookup-reason"
              >
                {{ $t(`newContactDialog.lookup.${lookupFailure}`) }}
              </div>
            </UiListItem>
          </UiCardSection>
          <UiCardSection class="q-py-none" v-else-if="showNotFound">
            <UiListItem>
              <template #avatar>
                <UiIcon color="negative" name="error" size="xl" />
              </template>
              <div>{{ $t('newContactDialog.notFound') }}</div>
              <div
                v-if="lookupFailure"
                class="text-caption add-contact-muted"
                data-test="contact-lookup-reason"
              >
                {{ $t(`newContactDialog.lookup.${lookupFailure}`) }}
              </div>
            </UiListItem>
          </UiCardSection>
          <UiCardSection
            v-else-if="contact"
            class="q-py-none"
            data-test="selected-contact-section"
          >
            <UiListItem>
              <template #avatar>
                <UiAvatar v-if="contact?.profile?.avatar" rounded>
                  <img :src="contact?.profile?.avatar" />
                </UiAvatar>
                <UiAvatar
                  v-else
                  rounded
                  color="primary"
                  text-color="white"
                  :icon="contact?.profile?.isBot ? 'smart_toy' : 'person'"
                />
              </template>
              <div class="text-weight-bold">
                {{
                  contact?.profile?.name ||
                  formatShortAddress(selectedDisplayAddress)
                }}
                <username-handle
                  v-if="contact?.profile?.username"
                  :username="contact.profile.username"
                  class="q-ml-xs"
                />
              </div>
              <div
                v-if="selectedDisplayAddress"
                class="text-caption add-contact-muted font-mono add-contact-full-address"
                data-test="selected-contact-address"
              >
                {{ selectedDisplayAddress }}
              </div>
              <template v-if="isExistingContact" #side>
                <UiBadge
                  color="positive"
                  outline
                  :label="$t('newContactDialog.existingContact')"
                  data-test="existing-contact-badge"
                />
              </template>
            </UiListItem>
          </UiCardSection>
          <UiCardSection
            v-else-if="isEmailRecipient"
            class="q-py-none"
            data-test="email-recipient-section"
          >
            <UiListItem
              clickable
              @click="startEmailThread"
              class="rounded-borders add-contact-email-affordance text-primary q-my-sm cursor-pointer"
              data-test="email-affordance-item"
            >
              <template #avatar>
                <UiAvatar color="primary" text-color="white" icon="mail" />
              </template>
              <div class="text-weight-bold" data-test="email-affordance-label">
                {{ emailAffordanceLabel }}
              </div>
              <div class="text-caption">
                {{ $t('newContactDialog.sendEmailViaGateway') }}
              </div>
              <template #side>
                <UiIcon name="arrow_forward" color="primary" />
              </template>
            </UiListItem>
          </UiCardSection>
        </Transition>
        <UiCardActions align="between">
          <UiButton
            flat
            no-caps
            icon="qr_code_2"
            color="primary"
            :label="$t('newContactDialog.showMyQr')"
            data-test="add-contact-show-my-qr"
            @click="showMyQrDialog = true"
          />
          <div class="row items-center q-gutter-sm">
            <UiButton
              :label="$t('newContactDialog.cancel')"
              flat
              no-caps
              class="add-contact-cancel-btn"
              data-test="add-contact-cancel-btn"
              @click="cancel()"
            />
            <template v-if="isEmailRecipient">
              <UiButton
                color="primary"
                no-caps
                icon="mail"
                :label="$t('newContactDialog.startEmail')"
                data-test="start-email-thread-btn"
                @click="startEmailThread"
              />
            </template>
            <template v-else-if="isConversationMode">
              <UiButton
                :disable="!canAdd"
                no-caps
                :label="$t('newContactDialog.startConversationBtn')"
                color="primary"
                data-test="start-conversation-btn"
                @click="addContactAndOpenChat()"
              />
            </template>
            <template v-else>
              <UiButton
                :disable="!canAdd"
                :label="$t('newContactDialog.add')"
                no-caps
                color="primary"
                data-test="add-contact-btn"
                @click="addContactOnly()"
              />
            </template>
          </div>
        </UiCardActions>
      </UiCard>
      <qr-scanner-dialog
        v-model="showScanner"
        :network-name="scannerNetwork"
        :context="scannerContext"
        :validate-address="validateScannedAddress"
        @scan="onScannedTarget"
      />
      <identity-qr-dialog
        v-model="showMyQrDialog"
        inline
        class="q-mt-md"
        @scan="onScannedTarget"
      />
    </UiPage>
  </UiPageContainer>
</template>

<script lang="ts">
import { getActiveBrand } from 'src/config/brand'
import { defineComponent, markRaw, onBeforeUnmount, ref } from 'vue'
import {
  UiAvatar,
  UiBadge,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiPage,
  UiPageContainer,
  UiSkeleton,
  toastController,
} from 'src/components/ui'

import {
  ContactState,
  defaultRelayData,
  shortAddressLabel,
  useContactStore,
} from 'src/stores/contacts'
import { useChatStore } from 'src/stores/chats'
import type { ChainAddress } from '@frank/wallet/chain'
import {
  getMessagingChain,
  getRelayClient,
  onMessagingChainChange,
} from 'src/composables/useRelayClient'
import {
  identityLotusAddress,
  parseLotusKeyhashAddress,
} from '@frank/wallet/lotus/network'
import {
  formatContactDisplayAddress,
  getOwnCanonicalAddress,
  isOwnAddress,
  type PubKeyInput,
} from 'src/utils/own-address'
import { profilePubKeyFromBytes } from 'src/utils/profile-pubkey'
import { openChat } from 'src/utils/routes'
import { goBack, returnTo } from 'src/utils/navigation'
import { errorNotify } from 'src/utils/notifications'
import { useSettingsStore } from 'src/stores/settings'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function emailGatewayUnavailableKey(status?: string): string {
  switch (status) {
    case 'loading':
      return 'newContactDialog.emailStartGatewayLoading'
    case 'changed':
      return 'newContactDialog.emailStartGatewayChanged'
    case 'error':
      return 'newContactDialog.emailStartGatewayError'
    default:
      return 'newContactDialog.emailStartGatewayUnavailable'
  }
}

function emailStartFailureKey(error: Error, gatewayStatus?: string): string {
  const message = error.message
  if (/invalid email/i.test(message)) {
    return 'newContactDialog.emailStartInvalidRecipient'
  }
  if (/no email gateway/i.test(message)) {
    return emailGatewayUnavailableKey(gatewayStatus)
  }
  if (/invalid .*address|invalid gateway/i.test(message)) {
    return 'newContactDialog.emailStartInvalidGateway'
  }
  return 'newContactDialog.emailStartFailed'
}

// Pastes (the usual way a complete address arrives) look up immediately; edits made while a
// lookup is scheduled, in flight, or just fired wait this long so a burst yields one fetch.
const LOOKUP_DEBOUNCE_MS = 250

import {
  contactLookupFailure,
  fetchContactProfile,
  type ContactLookupFailure,
} from 'src/utils/directory-peer'
import { accountSession } from 'src/accounts/session'
import QrScannerDialog from 'src/components/dialogs/QrScannerDialog.vue'
import IdentityQrDialog from 'src/components/dialogs/IdentityQrDialog.vue'
import UsernameHandle from 'src/components/contacts/UsernameHandle.vue'
import ExtensionPopoutBtn from 'src/components/navigation/ExtensionPopoutBtn.vue'
import { OpenHandleError } from '@frank/cashweb/directory'
import {
  discoverFrankDomain,
  isBareDomainHandle,
  resolveAppOpenHandle,
  splitDomainHandle,
} from 'src/utils/frank-domain-discovery'
import { discoverWellKnown } from 'src/utils/frank-wellknown-discovery'
import { assertDiscoveryRelay } from 'src/utils/frank-discovery-relay'
import { relayHandleOf, resolveUsername } from 'src/utils/contact-username'
import { extractClaimLinkRouteTarget } from 'src/utils/claim-link-target'
import { isValidCanonicalUsername } from '@frank/codec'

type AddContactLookupFailure =
  ContactLookupFailure | 'key-changed' | 'handle-revoked'

type AcceptedLookup = {
  resolvedAddress: string
  contact: Partial<ContactState>
}

export default defineComponent({
  components: {
    IdentityQrDialog,
    QrScannerDialog,
    UsernameHandle,
    ExtensionPopoutBtn,
    UiAvatar,
    UiBadge,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiPage,
    UiPageContainer,
    UiSkeleton,
  },
  data() {
    return {
      address: (this.$route?.query?.to as string) || '',
      topic: (this.$route?.query?.topic as string) || '',
      acceptedLookup: null as AcceptedLookup | null,
      selectedExistingAddress: null as string | null,
      showMyQrDialog: false,
      // Bumped on every address change; a lookup may only publish a result while its own
      // generation is still the latest, which is the single staleness mechanism.
      lookupGeneration: 0,
      lookupPending: false,
      emailFallbackAllowed: false,
      // Why the directory has no usable entry for the typed address, when it said so.
      lookupFailure: null as AddContactLookupFailure | null,
    }
  },
  setup() {
    const contactStore = useContactStore()
    const showScanner = ref(false)
    onBeforeUnmount(
      onMessagingChainChange(() => {
        showScanner.value = false
      }),
    )

    return {
      contactStore,
      showScanner,
      addressRef: ref<InstanceType<typeof UiInput> | null>(null),
      // Plain (non-reactive) bookkeeping: setup state is not deeply reactive.
      lookupSchedule: {
        timer: null as ReturnType<typeof setTimeout> | null,
        lastFiredAt: -Infinity,
      },
      addContactToStore: contactStore.addContact,
    }
  },
  computed: {
    scannerNetwork(): string {
      return getMessagingChain().name
    },
    isConversationMode(): boolean {
      return this.$route?.path === '/new-conversation'
    },
    isContactMode(): boolean {
      return !this.isConversationMode
    },
    isSecurityBlocked(): boolean {
      return (
        this.lookupFailure === 'key-changed' ||
        this.lookupFailure === 'handle-revoked'
      )
    },
    securityBlockTitle(): string {
      return this.lookupFailure === 'key-changed'
        ? this.$t('newContactDialog.lookup.keyChangedTitle')
        : this.$t('newContactDialog.lookup.handleRevokedTitle')
    },
    isEmailRecipient(): boolean {
      return (
        this.isConversationMode &&
        this.emailFallbackAllowed &&
        !this.lookupPending &&
        !this.isSecurityBlocked &&
        EMAIL_REGEX.test(this.address.trim())
      )
    },
    emailAddress(): string {
      return this.address.trim()
    },
    emailAffordanceLabel(): string {
      return `Start Email Thread to ${this.emailAddress} (via ${
        getActiveBrand().productName
      } Email Gateway)`
    },
    inputPlaceholder(): string {
      return this.$t('newContactDialog.enterAddressOrEmail')
    },
    allContacts(): Record<string, ContactState | undefined> {
      try {
        const store = this.contactStore || useContactStore()
        if (
          typeof store.getContacts === 'object' &&
          store.getContacts !== null
        ) {
          return store.getContacts
        }
        if (typeof store.contacts === 'object' && store.contacts !== null) {
          return store.contacts
        }
      } catch {
        // Pinia not active
      }
      return {}
    },
    matchingExistingContacts(): Array<{
      address: string
      contact: ContactState
    }> {
      const q = this.address.trim().toLowerCase()
      // "@name" is a username: who holds it is the relay's answer (see the address watcher),
      // never a guess from the names saved contacts happen to carry.
      if (!q || EMAIL_REGEX.test(q) || q.startsWith('@')) {
        return []
      }
      const entries = Object.entries(this.allContacts)
      const matches: Array<{ address: string; contact: ContactState }> = []

      for (const [addr, contact] of entries) {
        if (!contact) continue
        const name = contact.profile?.name?.toLowerCase() || ''
        const signedName = contact.profile?.signedName?.toLowerCase() || ''
        const addressLower = addr.toLowerCase()
        const displayLower = this.formatDisplayAddress(
          addr,
          contact.profile?.pubKey,
        ).toLowerCase()

        if (
          name.includes(q) ||
          signedName.includes(q) ||
          addressLower.includes(q) ||
          displayLower.includes(q)
        ) {
          matches.push({ address: addr, contact })
        }
      }
      return matches
    },
    showSuggestions(): boolean {
      return (
        !this.selectedExistingAddress &&
        this.matchingExistingContacts.length > 0 &&
        !this.isEmailRecipient &&
        this.address.trim() !== ''
      )
    },
    isExistingContact(): boolean {
      if (!this.acceptedLookup?.resolvedAddress) return false
      return Boolean(this.allContacts[this.acceptedLookup.resolvedAddress])
    },
    canAdd(): boolean {
      return (
        !this.isSecurityBlocked &&
        (this.acceptedLookup !== null ||
          this.matchingExistingContacts.length === 1)
      )
    },
    contact(): Partial<ContactState> | null {
      return this.acceptedLookup?.contact ?? null
    },
    selectedDisplayAddress(): string {
      const addr = this.acceptedLookup?.resolvedAddress || ''
      if (!addr) return ''
      return this.formatDisplayAddress(addr, this.contact?.profile?.pubKey)
    },
    showNotFound(): boolean {
      return (
        !this.lookupPending &&
        !this.isSecurityBlocked &&
        this.contact === null &&
        !this.isEmailRecipient &&
        this.matchingExistingContacts.length === 0 &&
        this.address.trim() !== ''
      )
    },
  },
  watch: {
    '$route.query.to'(newTo: unknown) {
      if (typeof newTo === 'string' && newTo.trim() && newTo !== this.address) {
        this.address = newTo
      }
    },
    'address'(newAddress: string) {
      const generation = ++this.lookupGeneration
      const busy =
        this.lookupPending ||
        Date.now() - this.lookupSchedule.lastFiredAt < LOOKUP_DEBOUNCE_MS
      this.cancelScheduledLookup()

      if (this.selectedExistingAddress) {
        const selected = this.allContacts[this.selectedExistingAddress]
        const text = newAddress.trim().toLowerCase()
        const matchesSelected =
          text === this.selectedExistingAddress.toLowerCase() ||
          (selected?.profile?.name &&
            text === selected.profile.name.toLowerCase()) ||
          (selected?.profile?.username &&
            text.replace(/^@/, '') === selected.profile.username.toLowerCase())
        if (!matchesSelected) {
          this.selectedExistingAddress = null
          this.acceptedLookup = null
        } else {
          return
        }
      }

      this.acceptedLookup = null
      this.lookupPending = false
      this.lookupFailure = null
      this.emailFallbackAllowed = false

      if (newAddress.trim() === '') {
        return
      }
      const claimTarget = extractClaimLinkRouteTarget(newAddress)
      if (claimTarget) {
        void this.$router.replace(claimTarget)
        return
      }
      if (EMAIL_REGEX.test(newAddress.trim())) {
        this.lookupPending = true
        const fire = () => {
          this.lookupSchedule.timer = null
          this.lookupSchedule.lastFiredAt = Date.now()
          void this.lookupDomainHandle(generation, newAddress.trim())
        }
        if (busy)
          this.lookupSchedule.timer = setTimeout(fire, LOOKUP_DEBOUNCE_MS)
        else fire()
        return
      }

      // "@name": ask the relay who holds the name. The answer is an address; from there on the
      // contact is that address, whatever the name points to later.
      if (newAddress.trim().startsWith('@')) {
        this.lookupPending = true
        const fireUsername = () => {
          this.lookupSchedule.timer = null
          this.lookupSchedule.lastFiredAt = Date.now()
          void this.lookupByUsername(generation, newAddress.trim())
        }
        if (busy) {
          this.lookupSchedule.timer = setTimeout(
            fireUsername,
            LOOKUP_DEBOUNCE_MS,
          )
        } else {
          fireUsername()
        }
        return
      }

      // Check if it's an exact match for an existing contact
      const exactContact = this.findExactExistingContact(newAddress)
      if (exactContact) {
        this.selectExistingContact(
          exactContact.address,
          exactContact.contact,
          false,
        )
        return
      }

      const normalizedAddress = this.canonicalizeAddress(newAddress)
      if (!normalizedAddress) {
        const trimmed = newAddress.trim()
        // Bare domain handle (e.g. "example.com" -> "_@example.com" per open-handle/1 §2.2).
        if (
          this.matchingExistingContacts.length === 0 &&
          isBareDomainHandle(trimmed)
        ) {
          this.lookupPending = true
          const fireBareDomain = () => {
            this.lookupSchedule.timer = null
            this.lookupSchedule.lastFiredAt = Date.now()
            void this.lookupDomainHandle(generation, trimmed)
          }
          if (busy) {
            this.lookupSchedule.timer = setTimeout(
              fireBareDomain,
              LOOKUP_DEBOUNCE_MS,
            )
          } else {
            fireBareDomain()
          }
          return
        }
        // Not an address: a bare "name" that fits the username rules is a username, the same
        // as "@name", unless it matches saved contacts, whose suggestions are shown instead
        // (type "@name" to ask the relay regardless). Anything else stays unresolved.
        if (
          this.matchingExistingContacts.length === 0 &&
          isValidCanonicalUsername(trimmed.toLowerCase())
        ) {
          this.lookupPending = true
          const fireBareUsername = () => {
            this.lookupSchedule.timer = null
            this.lookupSchedule.lastFiredAt = Date.now()
            void this.lookupByUsername(generation, trimmed)
          }
          if (busy) {
            this.lookupSchedule.timer = setTimeout(
              fireBareUsername,
              LOOKUP_DEBOUNCE_MS,
            )
          } else {
            fireBareUsername()
          }
        }
        return
      }
      this.lookupPending = true
      const fire = () => {
        this.lookupSchedule.timer = null
        this.lookupSchedule.lastFiredAt = Date.now()
        void this.lookup(
          generation,
          normalizedAddress.chainAddress,
          normalizedAddress.resolvedAddress,
        )
      }
      if (busy) {
        this.lookupSchedule.timer = setTimeout(fire, LOOKUP_DEBOUNCE_MS)
      } else {
        fire()
      }
    },
  },
  methods: {
    onScannedTarget(value: string) {
      const claimTarget = extractClaimLinkRouteTarget(value)
      if (claimTarget) {
        void this.$router.replace(claimTarget)
        return
      }
      this.address = value
    },
    findExactExistingContact(
      query: string,
    ): { address: string; contact: ContactState } | null {
      const q = query.trim().toLowerCase()
      if (!q || EMAIL_REGEX.test(q) || q.startsWith('@')) return null

      for (const [addr, contact] of Object.entries(this.allContacts)) {
        if (!contact) continue
        const name = contact.profile?.name?.toLowerCase()
        const signedName = contact.profile?.signedName?.toLowerCase()
        const addressLower = addr.toLowerCase()
        const displayLower = this.formatDisplayAddress(
          addr,
          contact.profile?.pubKey,
        ).toLowerCase()

        if (
          (name && name === q) ||
          (signedName && signedName === q) ||
          addressLower === q ||
          displayLower === q
        ) {
          return { address: addr, contact }
        }
      }
      return null
    },
    selectExistingContact(
      resolvedAddress: string,
      contact: ContactState,
      updateInput = true,
    ) {
      this.cancelScheduledLookup()
      this.lookupPending = false
      this.lookupFailure = null
      this.selectedExistingAddress = resolvedAddress
      this.acceptedLookup = {
        resolvedAddress,
        contact: {
          profile: {
            ...defaultRelayData.profile,
            ...contact.profile,
          },
        },
      }
      if (updateInput) {
        this.address =
          contact.profile?.name ||
          (contact.profile?.username
            ? contact.profile.username
            : resolvedAddress)
      }
    },
    clearSelectedContact() {
      this.selectedExistingAddress = null
      this.acceptedLookup = null
      this.address = ''
    },
    formatDisplayAddress(addr: string, pubKey?: PubKeyInput): string {
      if (!addr) return ''
      if (typeof formatContactDisplayAddress === 'function') {
        return formatContactDisplayAddress(addr, pubKey)
      }
      return addr
    },
    formatShortAddress(addr: string): string {
      if (!addr) return ''
      if (typeof shortAddressLabel === 'function') {
        return shortAddressLabel(addr)
      }
      return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
    },
    async checkIsSelfAddress(candidate: string): Promise<boolean> {
      const trimmed = candidate.trim()
      if (!trimmed) return false
      try {
        if (typeof isOwnAddress === 'function') {
          return await isOwnAddress(trimmed)
        }
        const own = await getOwnCanonicalAddress()
        return Boolean(
          own && own.trim().toLowerCase() === trimmed.toLowerCase(),
        )
      } catch {
        return false
      }
    },
    scannerContext(): string | undefined {
      const state = accountSession.state
      if (state.status !== 'ready') return undefined
      return `${state.revision}:${getRelayClient().chainIdentifier}:${this.$route.fullPath}`
    },
    validateScannedAddress(value: string): boolean {
      return this.canonicalizeAddress(value) !== null
    },
    canonicalizeAddress(address: string) {
      const trimmed = address.trim()
      if (!trimmed) return null
      try {
        const relay = getRelayClient()
        const chainAddress = relay.parseAddress(trimmed)
        if (chainAddress) {
          return {
            chainAddress,
            resolvedAddress: relay.formatAddress(chainAddress),
          }
        }
      } catch {
        // fall through to Lotus keyhash check
      }
      const parsedLotus = parseLotusKeyhashAddress(trimmed)
      if (parsedLotus) {
        return {
          chainAddress: { raw: parsedLotus.address },
          resolvedAddress: parsedLotus.address,
        }
      }
      return null
    },
    cancelScheduledLookup() {
      if (this.lookupSchedule.timer !== null) {
        clearTimeout(this.lookupSchedule.timer)
        this.lookupSchedule.timer = null
      }
    },
    async lookupDomainHandle(generation: number, typed: string) {
      const chainIdentifier = getRelayClient().chainIdentifier
      const current = () =>
        generation === this.lookupGeneration &&
        getRelayClient().chainIdentifier === chainIdentifier
      const isEmailFormat = EMAIL_REGEX.test(typed)
      try {
        const openHandleResult = await resolveAppOpenHandle(typed)
        if (!current()) return
        if (openHandleResult) {
          const relayEndpoint =
            openHandleResult.record.messaging?.cashweb?.relay ??
            openHandleResult.discovery.relay ??
            openHandleResult.discovery.relays?.[0]?.endpoint
          const payments = openHandleResult.record.payments
          const paymentCandidates = payments
            ? [
                payments[chainIdentifier]?.address,
                ...Object.values(payments).map(p => p?.address),
              ]
            : []
          for (const candidate of paymentCandidates) {
            if (typeof candidate !== 'string' || !candidate.trim()) continue
            const normalized = this.canonicalizeAddress(candidate)
            if (!normalized) continue
            await this.lookup(
              generation,
              normalized.chainAddress,
              normalized.resolvedAddress,
              openHandleResult.handle.handle,
              relayEndpoint,
            )
            return
          }
          if (relayEndpoint) {
            await assertDiscoveryRelay(relayEndpoint, chainIdentifier)
            if (!current()) return
            const holder = await resolveUsername(
              openHandleResult.handle.local,
              relayEndpoint,
            )
            if (!current()) return
            if (holder) {
              const normalized = this.canonicalizeAddress(holder.address)
              if (
                !normalized ||
                holder.username !== openHandleResult.handle.local
              )
                throw new Error('Invalid username response')
              await this.lookup(
                generation,
                normalized.chainAddress,
                normalized.resolvedAddress,
                openHandleResult.handle.handle,
                relayEndpoint,
              )
              return
            }
          }
          if (isEmailFormat) {
            this.emailFallbackAllowed = true
          }
          return
        }

        const { username, domain } = splitDomainHandle(typed)
        const relays = await discoverFrankDomain(domain)
        if (!current()) return
        if (!relays.length) {
          if (isEmailFormat) {
            this.emailFallbackAllowed = true
          }
          return
        }
        // A reachable native service that has no such username may offer email explicitly.
        // A failed discovery/relay/profile check never downgrades to email.
        let failure: unknown
        let triedWellKnown = false
        for (let index = 0; index < relays.length; index++) {
          const relay = relays[index]
          try {
            await assertDiscoveryRelay(relay.endpoint, chainIdentifier)
            if (!current()) return
            const holder = await resolveUsername(username, relay.endpoint)
            if (!current()) return
            if (!holder) {
              if (isEmailFormat) {
                this.emailFallbackAllowed = true
              }
              return
            }
            const normalized = this.canonicalizeAddress(holder.address)
            if (!normalized || holder.username !== username)
              throw new Error('Invalid username response')
            await this.lookup(
              generation,
              normalized.chainAddress,
              normalized.resolvedAddress,
              undefined,
              relay.endpoint,
            )
            return
          } catch (error) {
            failure = error
            if (index === relays.length - 1 && !triedWellKnown) {
              triedWellKnown = true
              try {
                const fallback = await discoverWellKnown(domain)
                if (!current()) return
                // A failing SRV target can still have a valid domain-authenticated HTTPS
                // route (for example behind a reverse proxy). Never retry the same target.
                const known = new Set(
                  relays.map(candidate => candidate.endpoint),
                )
                relays.push(
                  ...(fallback?.relays ?? []).filter(
                    candidate => !known.has(candidate.endpoint),
                  ),
                )
              } catch {
                /* Preserve native failure; this is never email absence. */
              }
            }
          }
        }
        throw failure ?? new Error('No reachable relay')
      } catch (error) {
        if (!current()) return
        if (error instanceof OpenHandleError) {
          if (error.code === 'KEY_CHANGED') {
            this.lookupFailure = 'key-changed'
            return
          }
          if (error.code === 'HANDLE_REVOKED') {
            this.lookupFailure = 'handle-revoked'
            return
          }
          if (
            error.code === 'ERR_SEQ_ROLLBACK' ||
            error.code === 'INVALID_SIGNATURE' ||
            error.code === 'HANDLE_MISMATCH' ||
            error.code === 'INVALID_RECORD' ||
            error.code === 'UNSUPPORTED_ALGORITHM' ||
            error.code === 'DISCOVERY_AMBIGUOUS'
          ) {
            this.lookupFailure = 'refused'
            return
          }
        }
        this.lookupFailure = 'unreachable'
      } finally {
        if (current()) this.lookupPending = false
      }
    },
    /** Resolve a typed "@name" through the relay's name store, then look that address up. */
    async lookupByUsername(generation: number, typed: string) {
      try {
        const holder = await resolveUsername(typed)
        if (generation !== this.lookupGeneration) {
          return
        }
        const normalized = holder && this.canonicalizeAddress(holder.address)
        if (!holder || !normalized) {
          this.lookupPending = false
          return
        }
        const existing = this.allContacts[normalized.resolvedAddress]
        if (existing) {
          // Already a contact: it stays as it was added.
          this.selectExistingContact(
            normalized.resolvedAddress,
            existing,
            false,
          )
          return
        }
        await this.lookup(
          generation,
          normalized.chainAddress,
          normalized.resolvedAddress,
          holder.username,
        )
      } catch {
        if (generation === this.lookupGeneration) {
          this.lookupPending = false
          this.lookupFailure = 'unreachable'
        }
      }
    },
    /** `resolvedUsername`: the name the relay resolved to this address, when the user typed
     * one. It is recorded as the name the contact was added by. */
    async lookup(
      generation: number,
      chainAddress: ChainAddress,
      resolvedAddress: string,
      resolvedUsername?: string,
      relayBaseUrl?: string,
    ) {
      const chainIdentifier = getRelayClient().chainIdentifier
      const current = () =>
        generation === this.lookupGeneration &&
        getRelayClient().chainIdentifier === chainIdentifier
      try {
        if (!current()) {
          return
        }
        if (await this.checkIsSelfAddress(resolvedAddress)) {
          if (current()) {
            this.lookupPending = false
            this.lookupFailure = 'refused'
          }
          return
        }
        if (!current()) {
          return
        }
        const profileInfo = await fetchContactProfile(
          chainAddress,
          relayBaseUrl ? { relayBaseUrl } : undefined,
        )
        if (!current()) {
          return
        }
        this.lookupPending = false
        if (!profileInfo) {
          this.lookupFailure = contactLookupFailure(chainAddress)
          return
        }
        const parsedLotus = parseLotusKeyhashAddress(resolvedAddress)
        const returnedProfileAddress = getRelayClient().formatAddress(
          profileInfo.address,
        )
        let canonicalStoreAddress: string
        if (parsedLotus) {
          // Verify that the returned profile's pubKey actually derives the requested Lotus address.
          let derivedLotus: string | null = null
          try {
            derivedLotus = identityLotusAddress(
              profileInfo.pubKey,
              parsedLotus.network,
            )
          } catch {
            derivedLotus = null
          }
          if (!derivedLotus || derivedLotus !== parsedLotus.address) {
            return
          }
          canonicalStoreAddress = returnedProfileAddress
        } else {
          if (returnedProfileAddress !== resolvedAddress) {
            return
          }
          canonicalStoreAddress = resolvedAddress
        }
        if (await this.checkIsSelfAddress(canonicalStoreAddress)) {
          if (current()) {
            this.lookupFailure = 'refused'
          }
          return
        }
        if (!current()) {
          return
        }
        // The handle shown is the one the relay says this address holds, never the one its
        // profile declares.
        const username =
          resolvedUsername ??
          (await relayHandleOf(canonicalStoreAddress))?.username ??
          null
        if (!current()) {
          return
        }
        this.acceptedLookup = {
          resolvedAddress: canonicalStoreAddress,
          contact: {
            profile: {
              ...defaultRelayData.profile,
              name: profileInfo.name ?? '',
              signedName: profileInfo.name ?? null,
              username,
              addedByUsername: resolvedUsername ?? null,
              bio: profileInfo.bio ?? '',
              avatar: profileInfo.avatar ?? '',
              isBot: profileInfo.bot === true,
              accountType: profileInfo.accountType,
              botRole: profileInfo.botRole,
              pubKey: markRaw(profilePubKeyFromBytes(profileInfo.pubKey)),
            },
          },
        }
      } catch {
        if (current()) {
          this.lookupPending = false
          this.lookupFailure = 'unreachable'
        }
      }
    },
    onEnter() {
      if (this.isEmailRecipient) {
        this.startEmailThread()
      } else if (this.canAdd) {
        if (this.isConversationMode) {
          this.addContactAndOpenChat()
        } else {
          this.addContactOnly()
        }
      } else if (this.matchingExistingContacts.length > 0) {
        const first = this.matchingExistingContacts[0]
        this.selectExistingContact(first.address, first.contact, true)
        if (this.isConversationMode) {
          this.addContactAndOpenChat()
        } else {
          this.addContactOnly()
        }
      }
    },
    startEmailThread() {
      if (!this.isConversationMode) return
      if (!this.isEmailRecipient) {
        return
      }
      const settingsStore = useSettingsStore()
      const gatewayAddress = settingsStore.emailGatewayAddress
      if (!gatewayAddress) {
        errorNotify(new Error('No email gateway is available for this relay'), {
          fallbackKey: emailGatewayUnavailableKey(
            settingsStore.emailGatewayStatus,
          ),
        })
        return
      }
      try {
        const chatStore = useChatStore()
        const conversation = chatStore.createEmailConversation({
          recipientEmail: this.emailAddress,
          gatewayAddress,
          subject: this.topic.trim() || undefined,
        })
        chatStore.setActiveConversation(conversation.id)
        // The conversation takes the form's place: Back from it skips the finished form.
        void openChat(this.$router, conversation.id, { replace: true })
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        errorNotify(error, {
          fallbackKey: emailStartFailureKey(
            error,
            settingsStore.emailGatewayStatus,
          ),
        })
      }
    },
    addContactOnly() {
      if (!this.acceptedLookup && this.matchingExistingContacts.length === 1) {
        const single = this.matchingExistingContacts[0]
        this.selectExistingContact(single.address, single.contact, true)
      }
      if (!this.canAdd || !this.acceptedLookup) {
        return
      }
      const { resolvedAddress, contact } = this.acceptedLookup as AcceptedLookup
      this.addContactToStore({ address: resolvedAddress, contact })
      toastController.positive(this.$t('newContactDialog.contactAdded'), {
        timeout: 2000,
      })
      this.cancel(`/chat/${resolvedAddress}`)
    },
    addContactAndOpenChat() {
      if (!this.isConversationMode) return
      if (!this.acceptedLookup && this.matchingExistingContacts.length === 1) {
        const single = this.matchingExistingContacts[0]
        this.selectExistingContact(single.address, single.contact, true)
      }
      if (!this.canAdd || !this.acceptedLookup) {
        return
      }
      const { resolvedAddress, contact } = this.acceptedLookup as AcceptedLookup
      this.addContactToStore({ address: resolvedAddress, contact })
      if (this.isConversationMode) {
        const chatStore = useChatStore()
        const subject = this.topic.trim()
        // Without a subject this is the peer's one default thread, the same on every device;
        // a conversation the user gives a subject is a new, independent one.
        const conversation = subject
          ? chatStore.createConversation({
              kind: 'direct',
              name: subject,
              participants: [resolvedAddress],
              address: resolvedAddress,
            })
          : chatStore.openDirectConversation(resolvedAddress)
        // The peer's thread the user dismissed from the Screener: starting a conversation
        // with the peer takes it back.
        if (conversation.screenerStatus === 'dismissed')
          chatStore.setScreenerStatus(conversation.id, 'approved')
        chatStore.setActiveConversation(conversation.id)
        // The conversation takes the form's place: Back from it skips the finished form.
        void openChat(this.$router, conversation.id, { replace: true })
        return
      }
    },
    addContact() {
      if (this.isConversationMode) {
        this.addContactAndOpenChat()
      } else {
        this.addContactOnly()
      }
    },
    /**
     * Leave the page for where the user came from. With no page to go back to (a direct link),
     * go to `fallback`, or the conversation list. Never guess a chat from the chat store: the
     * most recent conversation may be a group or a thread whose id is not a peer address.
     */
    cancel(fallback?: string) {
      const from = this.$route?.query?.from
      if (
        typeof from === 'string' &&
        from.startsWith('/') &&
        !from.startsWith('//')
      ) {
        returnTo(this.$router, from)
        return
      }
      goBack(this.$router, fallback ?? '/chat')
    },
  },
  mounted() {
    if (this.address.trim()) {
      const initial = this.address
      this.address = ''
      void this.$nextTick(() => {
        this.address = initial
      })
    }
    this.addressRef?.focus()
  },
  beforeUnmount() {
    ++this.lookupGeneration
    this.cancelScheduledLookup()
  },
})
</script>

<style scoped>
/* A full 0x address is wider than a phone: it wraps inside the card. */
.add-contact-full-address {
  overflow-wrap: anywhere;
  word-break: break-all;
}
.existing-contacts-dropdown {
  max-height: 200px;
  overflow-y: auto;
  background-color: var(--q-color-bg-surface);
  color: var(--q-color-text);
}
.add-contact-muted {
  color: var(--q-color-text-secondary);
}
.add-contact-email-affordance {
  background-color: color-mix(in srgb, var(--q-primary) 10%, transparent);
}
.add-contact-security-warning {
  background-color: color-mix(in srgb, var(--q-negative) 12%, transparent);
}
.add-contact-slide-enter-active,
.add-contact-slide-leave-active {
  transition: opacity 0.15s ease;
}
.add-contact-slide-enter-from,
.add-contact-slide-leave-to {
  opacity: 0;
}
</style>
