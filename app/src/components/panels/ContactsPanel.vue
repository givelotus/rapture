<template>
  <div
    class="full-width column col"
    data-testid="contacts-panel"
    data-test="contacts-panel"
  >
    <UiScrollArea
      class="q-px-none col full-width contacts-scroll-area"
      data-scroll-key="contacts-list"
      :content-style="{ width: '100%', minWidth: '100%' }"
    >
      <UiList class="full-width">
        <UiSeparator />
        <UiListItem class="full-width">
          <div class="row items-center full-width no-wrap">
            <div class="col">
              <span
                v-if="showTitle"
                class="text-subtitle1 text-weight-medium"
                >{{ $t('contactBookDialog.contacts') }}</span
              >
            </div>
            <div class="row items-center no-wrap contacts-header-actions">
              <UiButton
                dense
                flat
                icon="qr_code"
                class="contacts-header-action"
                :aria-label="$t('contactBookDialog.myQrCode')"
                data-test="panel-my-qr"
                @click="openMyQr"
              />
              <UiButton
                dense
                flat
                icon="add"
                class="contacts-header-action"
                :aria-label="$t('a11y.addContact')"
                data-test="panel-add-contact"
                @click="openAddContact"
              />
            </div>
          </div>
        </UiListItem>
        <UiSeparator />

        <!-- Search input -->
        <UiListItem class="q-px-sm q-py-xs full-width">
          <UiInput
            v-model="search"
            dense
            outlined
            rounded
            clearable
            class="full-width"
            data-test="contact-search-input"
            :placeholder="$t('contactBookDialog.search')"
          >
            <template #prepend>
              <UiIcon name="search" size="xs" />
            </template>
          </UiInput>
        </UiListItem>

        <!-- Contacts list -->
        <template v-if="filteredContacts.length > 0">
          <div
            v-if="search && (networkResults.length > 0 || isSearchingNetwork)"
            class="text-caption text-uppercase q-py-xs q-px-sm contacts-muted"
          >
            {{ $t('contactBookDialog.contacts') }}
          </div>
          <UiListItem
            v-for="item in filteredContacts"
            :key="item.address"
            clickable
            class="contacts-result-row q-py-sm full-width"
            data-test="contact-list-row"
            :data-official-suggestion="item.suggestion ? 'true' : undefined"
            @click="openProfile(item.address)"
          >
            <template #avatar>
              <UiAvatar rounded size="40px">
                <img
                  :src="
                    profileAvatar(item.contact?.profile?.avatar, item.address)
                  "
                />
              </UiAvatar>
            </template>
            <div class="col" style="min-width: 0">
              <div class="name-with-badge">
                <div class="text-weight-medium ellipsis">
                  {{ contactDisplayName(item) }}
                </div>
                <account-badge
                  :address="item.address"
                  :name="contactDisplayName(item)"
                  :account-type="item.contact?.profile?.accountType"
                  :bot-role="item.contact?.profile?.botRole"
                  :is-bot="item.contact?.profile?.isBot"
                />
              </div>
              <div class="text-caption contacts-muted ellipsis">
                <username-handle
                  v-if="item.verifiedUsername"
                  :username="item.verifiedUsername"
                />
                <template v-else-if="item.username"
                  >@{{ item.username }}</template
                >
                <template v-else>{{
                  formatContactAddrCompact(
                    item.address,
                    item.contact?.profile?.pubKey,
                  )
                }}</template>
              </div>
            </div>
            <template #side>
              <div
                class="row items-center no-wrap"
                style="padding-left: 4px"
                @click.stop
              >
                <UiButton
                  v-if="item.suggestion"
                  flat
                  round
                  dense
                  size="sm"
                  icon="person_add"
                  color="primary"
                  :aria-label="$t('a11y.addContact')"
                  data-test="save-curated-contact"
                  @click.stop="saveRecommendation(item.suggestion)"
                />
                <UiButton
                  flat
                  round
                  dense
                  size="sm"
                  icon="chat"
                  color="primary"
                  :aria-label="$t('chatList.directMessages')"
                  @click.stop="startChat(item.address)"
                />
                <UiMenu align="end">
                  <template #trigger>
                    <UiButton
                      flat
                      round
                      dense
                      size="sm"
                      icon="more_vert"
                      class="q-ml-xs contacts-muted"
                      :aria-label="
                        $t('a11y.contactActions', {
                          name: contactDisplayName(item),
                        })
                      "
                      aria-haspopup="menu"
                      data-test="contact-actions"
                      @click.stop
                    />
                  </template>
                  <template #default="{ close }">
                    <UiList dense @click.stop @keydown.stop>
                      <UiListItem
                        clickable
                        role="menuitem"
                        data-test="contact-delete-menu"
                        @click.stop="removeContactRow(item, close)"
                      >
                        <template #avatar>
                          <UiIcon v-if="item.suggestion" name="close" />
                          <UiIcon v-else name="delete" color="negative" />
                        </template>
                        {{
                          item.suggestion
                            ? $t('remove')
                            : $t('a11y.deleteContact', {
                                name: contactDisplayName(item),
                              })
                        }}
                      </UiListItem>
                    </UiList>
                  </template>
                </UiMenu>
              </div>
            </template>
          </UiListItem>
        </template>

        <!-- Directory Search Loading -->
        <UiListItem v-if="isSearchingNetwork" class="q-py-xs full-width">
          <template #avatar>
            <div style="min-width: 44px; padding-right: 8px">
              <UiSpinner size="24px" color="primary" />
            </div>
          </template>
          <span class="text-caption contacts-muted">{{
            $t('newContactDialog.loading')
          }}</span>
        </UiListItem>

        <!-- Directory Search Results -->
        <template v-if="networkResults.length > 0">
          <UiSeparator v-if="filteredContacts.length > 0" class="q-my-xs" />
          <div
            class="text-caption text-uppercase q-py-xs q-px-sm contacts-muted"
          >
            Directory
          </div>
          <UiListItem
            v-for="res in networkResults"
            :key="res.address"
            clickable
            class="contacts-result-row q-py-sm full-width"
            data-test="directory-search-result"
            @click="addAndOpenProfile(res)"
          >
            <template #avatar>
              <UiAvatar rounded size="40px">
                <img :src="profileAvatar(res.avatar, res.address)" />
              </UiAvatar>
            </template>
            <div class="col" style="min-width: 0">
              <div class="name-with-badge">
                <div class="text-weight-medium ellipsis">
                  {{
                    res.name ||
                    formatContactAddrCompact(res.address, res.pubKey)
                  }}
                </div>
                <account-badge
                  :address="res.address"
                  :name="res.name"
                  :account-type="res.accountType"
                  :bot-role="res.botRole"
                  :is-bot="res.bot"
                />
              </div>
              <div class="text-caption contacts-muted ellipsis">
                <username-handle
                  v-if="res.username"
                  :username="res.username"
                  class="q-mr-xs"
                />{{ formatContactAddrCompact(res.address, res.pubKey) }}
              </div>
            </div>
            <template #side>
              <div class="row items-center no-wrap" style="padding-left: 4px">
                <UiButton
                  flat
                  round
                  dense
                  size="sm"
                  icon="person_add"
                  color="primary"
                  :aria-label="$t('a11y.addContact')"
                  @click.stop="addNetworkContact(res)"
                />
                <UiButton
                  flat
                  round
                  dense
                  size="sm"
                  icon="chat"
                  color="primary"
                  class="q-ml-xs"
                  :aria-label="$t('chatList.directMessages')"
                  @click.stop="addAndStartChat(res)"
                />
              </div>
            </template>
          </UiListItem>
        </template>

        <UiListItem
          v-if="
            filteredContacts.length === 0 &&
            networkResults.length === 0 &&
            !isSearchingNetwork
          "
        >
          <div class="contacts-muted text-center q-pa-md full-width">
            {{
              search
                ? $t('contactItem.notFound')
                : $t('contactBookDialog.empty')
            }}
          </div>
        </UiListItem>
      </UiList>
    </UiScrollArea>
    <div
      v-if="deleteTarget"
      class="q-pa-sm"
      data-testid="contacts-inline-delete"
    >
      <delete-contact-dialog
        :address="deleteTarget.address"
        :name="deleteTarget.name"
        @cancel="deleteTarget = null"
        @deleted="deleteTarget = null"
      />
    </div>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { useBreakpoints } from 'src/utils/platform'

import {
  useContactStore,
  ContactState,
  type CuratedDefaultProvenance,
  pendingRelayData,
} from 'src/stores/contacts'
import { profileAvatar } from 'src/utils/avatar'
import {
  loadMonadChainConfigFromEnv,
  onCustomRelayChange,
} from '@frank/wallet/chain'
import { getRelayClient } from 'src/composables/useRelayClient'
import { openChat, openContactProfile } from 'src/utils/routes'
import { isNarrowWidth } from 'src/utils/layout'
import DeleteContactDialog from 'src/components/dialogs/DeleteContactDialog.vue'
import {
  formatContactDisplayAddress,
  isOwnAddress,
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
  type PubKeyInput,
} from 'src/utils/own-address'
import {
  searchMonadProfiles,
  decodeProfileBytes,
} from '@frank/wallet/evm-identity'
import {
  searchUsernames,
  usernamesOfAddresses,
} from '@frank/cashweb/relay/username-client'
import AccountBadge from 'src/components/contacts/AccountBadge.vue'
import UsernameHandle from 'src/components/contacts/UsernameHandle.vue'
import {
  confirmedRelayUsernameOf,
  rememberRelayUsernames,
} from 'src/utils/contact-username'
import {
  UiAvatar,
  UiButton,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiMenu,
  UiScrollArea,
  UiSeparator,
  UiSpinner,
} from 'src/components/ui'

interface ContactRow {
  address: string
  contact?: ContactState
  suggestion?: CuratedDefaultProvenance
  username?: string
  verifiedUsername?: string
}

interface NetworkSearchResult {
  address: string
  name: string
  username?: string
  avatar?: string
  bio?: string
  bot?: boolean
  accountType?: number
  botRole?: number
  pubKey?: Uint8Array
}

export default defineComponent({
  components: {
    DeleteContactDialog,
    AccountBadge,
    UsernameHandle,
    UiAvatar,
    UiButton,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiMenu,
    UiScrollArea,
    UiSeparator,
    UiSpinner,
  },
  props: {
    showTitle: { type: Boolean, default: true },
  },
  emits: ['closeDrawer'],
  setup(props, { emit }) {
    const router = useRouter()
    const contactStore = useContactStore()
    const { getContacts } = storeToRefs(contactStore)
    const search = ref<string | null>('')
    const deleteTarget = ref<{ address: string; name: string } | null>(null)
    const showMyQrDialog = ref(false)
    const foundNetworkContacts = ref<NetworkSearchResult[]>([])
    const isSearchingNetwork = ref(false)

    function configuredRelay(): string | undefined {
      return loadMonadChainConfigFromEnv?.()
        ?.relayBaseUrl?.trim()
        .replace(/\/+$/, '')
    }

    const directoryRelay = ref(configuredRelay())
    const stopRelayWatch = onCustomRelayChange?.(() => {
      directoryRelay.value = configuredRelay()
    })
    onBeforeUnmount(() => stopRelayWatch?.())

    const breakpoints = useBreakpoints()

    function isNarrow(): boolean {
      return isNarrowWidth(breakpoints.width.value)
    }

    // The account itself is not one of its contacts, even when a record for it exists.
    const ownAddress = useReactiveOwnCanonicalAddress()
    const contactEntries = computed(() => {
      const contacts = getContacts.value ?? {}
      return Object.entries(contacts).filter(
        (entry): entry is [string, ContactState] =>
          Boolean(entry[1]) &&
          !(
            ownAddress.value && sameCanonicalAddress(entry[0], ownAddress.value)
          ),
      )
    })

    // What is typed in the search box. The clear button sets the box to null, not ''.
    const query = computed(() => (search.value ?? '').trim())
    const contactRows = computed<ContactRow[]>(() => {
      const suggested = new Map(
        (contactStore.curatedDefaults ?? []).map(
          entry => [entry.address.toLowerCase(), entry] as const,
        ),
      )
      const verifiedUsernameOf = (address: string) => {
        const confirmed = confirmedRelayUsernameOf(address)
        return confirmed === undefined
          ? suggested.get(address.toLowerCase())?.username
          : (confirmed ?? undefined)
      }
      const saved = contactEntries.value.map(([address, contact]) => {
        const verifiedUsername = verifiedUsernameOf(address)
        return {
          address,
          contact,
          username: verifiedUsername ?? contact.profile?.username ?? undefined,
          verifiedUsername,
        }
      })
      const dismissed = new Set(
        (contactStore.dismissedDefaults ?? []).map(address =>
          address.toLowerCase(),
        ),
      )
      const recommendations = Array.from(suggested.entries())
        .filter(
          ([address, entry]) =>
            !isContact(entry.address) &&
            !dismissed.has(address) &&
            !(
              ownAddress.value &&
              sameCanonicalAddress(entry.address, ownAddress.value)
            ),
        )
        .map(([, suggestion]) => {
          const verifiedUsername = verifiedUsernameOf(suggestion.address)
          return {
            address: suggestion.address,
            suggestion,
            username: verifiedUsername,
            verifiedUsername,
          }
        })
      return [...saved, ...recommendations]
    })

    const filteredContacts = computed(() => {
      const q = query.value.toLowerCase()
      if (!q) return contactRows.value
      return contactRows.value.filter(item => {
        const { address, contact, username } = item
        const name = contactDisplayName(item).toLowerCase()
        // A username is found with or without its leading "@".
        const usernames = [username, contact?.profile?.addedByUsername].map(
          value => value?.toLowerCase() ?? '',
        )
        const handle = q.startsWith('@') ? q.slice(1) : q
        const displayAddr =
          typeof formatContactDisplayAddress === 'function'
            ? formatContactDisplayAddress(
                address,
                contact?.profile?.pubKey,
              ).toLowerCase()
            : address.toLowerCase()
        return (
          name.includes(q) ||
          (handle !== '' && usernames.some(u => u.includes(handle))) ||
          address.toLowerCase().includes(q) ||
          displayAddr.includes(q)
        )
      })
    })

    const networkResults = computed(() =>
      foundNetworkContacts.value.filter(
        entry =>
          !filteredContacts.value.some(item =>
            sameCanonicalAddress(entry.address, item.address),
          ),
      ),
    )

    function formatAddr(address: string): string {
      const relay = getRelayClient()
      const parsed = relay.parseAddress(address)
      return parsed ? relay.formatAddress(parsed) : address
    }

    function formatAddrCompact(address: string): string {
      if (!address) return ''
      return address.length > 13
        ? `${address.slice(0, 6)}...${address.slice(-4)}`
        : address
    }

    function formatContactAddrCompact(
      address: string,
      pubKey?: PubKeyInput,
    ): string {
      if (!address) return ''
      const display =
        pubKey && typeof formatContactDisplayAddress === 'function'
          ? formatContactDisplayAddress(address, pubKey)
          : address
      return formatAddrCompact(display)
    }

    function contactDisplayName(item: ContactRow): string {
      const name = item.contact?.profile?.name ?? item.suggestion?.name
      if (
        !name ||
        name === 'Loading...' ||
        name === pendingRelayData.profile.name ||
        name.trim() === ''
      ) {
        return formatContactAddrCompact(
          item.address,
          item.contact?.profile?.pubKey,
        )
      }
      return name
    }

    onMounted(() => {
      for (const [address, contact] of contactEntries.value) {
        if (
          !contact.profile?.name ||
          contact.profile.name === 'Loading...' ||
          contact.profile.name === pendingRelayData.profile.name
        ) {
          if (typeof contactStore.refresh === 'function') {
            void contactStore.refresh(address)
          }
        }
      }
    })

    function isContact(addr: string): boolean {
      if (typeof contactStore.isContact === 'function') {
        return contactStore.isContact(addr)
      }
      const contacts = getContacts.value ?? {}
      return Boolean(contacts[addr] || contacts[addr.toLowerCase()])
    }

    watch(
      [query, directoryRelay],
      ([rawQ, relayBaseUrl], _, onCleanup) => {
        foundNetworkContacts.value = []
        const cleanQ = rawQ.startsWith('@') ? rawQ.slice(1) : rawQ
        isSearchingNetwork.value = Boolean(relayBaseUrl && cleanQ.length >= 2)
        if (!relayBaseUrl || cleanQ.length < 2) return

        // Cleanup identifies each request even when the same search returns to an earlier relay.
        let current = true
        const timer = setTimeout(async () => {
          try {
            // Two searches: unique usernames (the relay gives a name to one account only), and
            // display names, which are free text anyone can set.
            const [named, entries] = await Promise.all([
              searchUsernames({
                relayBaseUrl,
                prefix: cleanQ,
                limit: 10,
              }).catch(() => []),
              searchMonadProfiles({
                relayBaseUrl,
                prefix: cleanQ,
                limit: 10,
              }).catch(() => []),
            ])
            if (!current) return
            // The username shown for an account is only ever the one the relay says it holds,
            // never the one a profile claims for itself.
            const usernameOf = new Map<string, string | null>(
              named.map(user => [user.address, user.username]),
            )
            const unnamed = entries
              .map(entry => entry.address.toLowerCase())
              .filter(address => !usernameOf.has(address))
            if (unnamed.length > 0) {
              const held = await usernamesOfAddresses({
                relayBaseUrl,
                addresses: unnamed,
              }).catch(() => undefined)
              if (!current) return
              if (held) {
                for (const address of unnamed) usernameOf.set(address, null)
                for (const user of held)
                  usernameOf.set(user.address, user.username)
              }
            }
            rememberRelayUsernames(relayBaseUrl, usernameOf)
            const allEntries: { address: string; rawBytes: Uint8Array }[] = [
              ...named.map(user => ({
                address: user.address,
                rawBytes: user.profile ?? new Uint8Array(),
              })),
              ...entries.filter(
                entry =>
                  !named.some(
                    user => user.address === entry.address.toLowerCase(),
                  ),
              ),
            ]

            const results: NetworkSearchResult[] = []
            for (const entry of allEntries) {
              let name = formatAddrCompact(entry.address)
              const username =
                usernameOf.get(entry.address.toLowerCase()) ?? undefined
              let avatar: string | undefined
              let bio: string | undefined
              let bot = false
              let accountType: number | undefined
              let botRole: number | undefined
              let pubKey: Uint8Array | undefined
              if (entry.rawBytes && entry.rawBytes.length > 0) {
                try {
                  const decoded = decodeProfileBytes(entry.rawBytes, {
                    expectedAddress: entry.address,
                  })
                  pubKey = decoded.pubKey
                  if (decoded.name) {
                    name = decoded.name
                  } else if (pubKey) {
                    name = formatContactAddrCompact(entry.address, pubKey)
                  }
                  avatar = decoded.avatar
                  bio = decoded.bio
                  bot = Boolean(decoded.bot)
                  accountType = decoded.accountType
                  botRole = decoded.botRole
                } catch {
                  // Ignore profile decode errors
                }
              }
              const isLocal = isContact(entry.address)
              let isSelf = false
              try {
                isSelf = await isOwnAddress(entry.address)
              } catch {
                // Ignore
              }
              if (!current) return
              if (!isLocal && !isSelf) {
                results.push({
                  address: entry.address,
                  name,
                  username,
                  avatar,
                  bio,
                  bot,
                  accountType,
                  botRole,
                  pubKey,
                })
              }
            }
            foundNetworkContacts.value = results
          } catch (err) {
            if (current) console.warn('Network contact search error', err)
          } finally {
            if (current) isSearchingNetwork.value = false
          }
        }, 300)
        onCleanup(() => {
          current = false
          clearTimeout(timer)
        })
      },
      { flush: 'sync' },
    )

    function openProfile(address: string) {
      openContactProfile(router, address)
      if (isNarrow()) {
        emit('closeDrawer')
      }
    }

    function startChat(address: string) {
      openChat(router, address)
      if (isNarrow()) {
        emit('closeDrawer')
      }
    }

    function addNetworkContact(item: NetworkSearchResult) {
      if (typeof contactStore.addContact === 'function') {
        contactStore.addContact({
          address: item.address,
          contact: {
            ...pendingRelayData,
            profile: {
              ...(pendingRelayData?.profile ?? {}),
              name: item.name,
              username: item.username,
              // Pinned: this contact is this address from now on, whoever holds the name later.
              addedByUsername: item.username ?? null,
              bio: item.bio ?? '',
              avatar: item.avatar ?? null,
              pubKey: null,
              isBot: item.bot ?? false,
              accountType: item.accountType,
              botRole: item.botRole,
            },
          },
        })
      }
      if (typeof contactStore.refresh === 'function') {
        void contactStore.refresh(item.address)
      }
      foundNetworkContacts.value = foundNetworkContacts.value.filter(
        r => r.address.toLowerCase() !== item.address.toLowerCase(),
      )
    }

    function addAndStartChat(item: NetworkSearchResult) {
      addNetworkContact(item)
      openChat(router, item.address)
      if (isNarrow()) {
        emit('closeDrawer')
      }
    }

    function addAndOpenProfile(item: NetworkSearchResult) {
      addNetworkContact(item)
      openProfile(item.address)
    }

    function openAddContact() {
      const from =
        router.currentRoute?.value?.fullPath ||
        router.currentRoute?.value?.path ||
        ''
      const target = from
        ? `/add-contact?from=${encodeURIComponent(from)}`
        : '/add-contact'
      router.push(target)
    }

    function openMyQr() {
      showMyQrDialog.value = true
      const from =
        router.currentRoute?.value?.fullPath ||
        router.currentRoute?.value?.path ||
        ''
      const params = new URLSearchParams({ mode: 'contact' })
      if (from) {
        params.set('from', from)
      }
      router.push(`/qr?${params.toString()}`)
      if (isNarrow()) {
        emit('closeDrawer')
      }
    }

    function onQrScanned(scanned: string) {
      const trimmed = scanned.trim()
      if (!trimmed) return
      const from =
        router.currentRoute?.value?.fullPath ||
        router.currentRoute?.value?.path ||
        ''
      const params = new URLSearchParams({ to: trimmed })
      if (from) {
        params.set('from', from)
      }
      router.push(`/add-contact?${params.toString()}`)
      if (isNarrow()) {
        emit('closeDrawer')
      }
    }

    async function saveRecommendation(suggestion: CuratedDefaultProvenance) {
      await contactStore.saveCuratedContact(suggestion)
      if (contactStore.isContact(suggestion.address))
        void contactStore.refresh(suggestion.address)
    }

    function removeContactRow(item: ContactRow, closeMenu?: () => void) {
      closeMenu?.()
      if (item.suggestion) {
        contactStore.dismissCuratedContact(item.address)
        return
      }
      deleteTarget.value = {
        address: item.address,
        name: contactDisplayName(item),
      }
    }

    return {
      search,
      filteredContacts,
      networkResults,
      isSearchingNetwork,
      profileAvatar,
      formatAddr,
      formatAddrCompact,
      formatContactAddrCompact,
      openProfile,
      startChat,
      addNetworkContact,
      addAndStartChat,
      addAndOpenProfile,
      openAddContact,
      openMyQr,
      onQrScanned,
      saveRecommendation,
      removeContactRow,
      deleteTarget,
      showMyQrDialog,
      contactDisplayName,
    }
  },
})
</script>

<style scoped lang="scss">
:deep(.ui-scroll-area__content) {
  width: 100% !important;
  min-width: 100% !important;
}

.contacts-header-actions {
  gap: 8px;
}

.contacts-result-row {
  gap: 8px;
  padding-inline: 8px;
}

.contacts-muted {
  color: var(--q-color-text-secondary);
}

@media (max-width: 1023px) {
  .contacts-header-action {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
