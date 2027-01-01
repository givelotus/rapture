<template>
  <div class="contact-address-input" data-test="contact-address-input">
    <div class="contact-address-input__row items-end">
      <UiInput
        :model-value="modelValue"
        filled
        dense
        spellcheck="false"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        class="contact-address-input__field"
        :label="label"
        :placeholder="resolvedPlaceholder"
        :disable="busy || resolving"
        :error="Boolean(formattedError)"
        :error-message="formattedError"
        :data-test="inputDataTest"
        @update:model-value="onInputUpdate"
        @focus="onFocus"
        @blur="onBlur"
        @keydown.enter.prevent="submitCurrent"
      >
        <template v-if="resolving" #append>
          <UiSpinner size="16px" color="primary" />
        </template>
      </UiInput>
      <UiButton
        v-if="showAction"
        color="primary"
        unelevated
        no-caps
        dense
        class="contact-address-input__btn"
        :icon="actionIcon"
        :disable="!canSubmit || busy || resolving"
        :loading="busy || resolving"
        :label="actionLabel || $t('contactAddressInput.addAction')"
        :data-test="buttonDataTest"
        @click="submitCurrent"
      />
    </div>

    <div
      v-if="showDropdown"
      class="contact-address-input__dropdown rounded-borders shadow-2"
      data-test="contact-address-suggestions"
    >
      <UiList bordered separator dense>
        <UiListItem
          v-for="entry in filteredSuggestions"
          :key="entry.address"
          clickable
          data-test="contact-address-suggestion-item"
          @mousedown.prevent="selectSuggestion(entry)"
          @click="selectSuggestion(entry)"
        >
          <template #avatar>
            <UiAvatar size="28px" color="primary" text-color="white">
              <img v-if="entry.avatar" :src="entry.avatar" />
              <UiIcon
                v-else
                :name="entry.isBot ? 'smart_toy' : 'person'"
                size="16px"
              />
            </UiAvatar>
          </template>
          <div class="row items-center q-gutter-xs">
            <span class="text-weight-medium">
              {{ entry.name || entry.shortDisplay }}
            </span>
            <span
              v-if="entry.username"
              class="text-caption contact-address-input__muted"
            >
              @{{ entry.username }}
            </span>
            <UiBadge
              v-if="entry.isBot"
              outline
              color="secondary"
              :label="$t('contactAddressInput.botBadge')"
            />
          </div>
          <div class="text-caption font-mono contact-address-input__muted">
            {{ entry.shortDisplay }}
          </div>
        </UiListItem>
      </UiList>
    </div>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  onBeforeUnmount,
  ref,
  watch,
  type PropType,
} from 'vue'
import { isValidCanonicalUsername } from '@frank/codec'
import { OpenHandleError } from '@frank/cashweb/directory'
import { getRelayClient } from '../../composables/useRelayClient'
import {
  UiAvatar,
  UiBadge,
  UiButton,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiSpinner,
} from 'src/components/ui'
import {
  isChainAddress,
  toChainDisplayAddress,
} from '../../utils/chain-address'
import { resolveUsername } from '../../utils/contact-username'
import { resolveAppOpenHandle } from '../../utils/frank-domain-discovery'
import { sameCanonicalAddress } from '../../utils/own-address'
import { sameIdentityKey } from '../../utils/pubkey-identity'
import {
  filterContactDirectoryEntries,
  getActiveStampAddressPrefix,
  type ContactDirectoryEntry,
} from '../../utils/contact-directory-entries'

export interface ContactAddressSelection {
  address: string
  label?: string
  username?: string
}

const USERNAME_RELAY_RE = /^@?([a-z0-9._-]+)@([^\s@]+)$/i

function normalizeRelayUrlFromHost(rawHost: string): string | null {
  const trimmed = rawHost.trim().replace(/\/+$/, '')
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
  }
  const isLoopback =
    /^localhost(?::\d+)?$/i.test(trimmed) ||
    /^127\.0\.0\.1(?::\d+)?$/.test(trimmed) ||
    /^\[::1\](?::\d+)?$/.test(trimmed)
  return `${isLoopback ? 'http' : 'https'}://${trimmed}`
}

function isSameAddress(first: string, second: string): boolean {
  if (first.toLowerCase() === second.toLowerCase()) return true
  try {
    if (
      typeof sameIdentityKey === 'function' &&
      sameIdentityKey(first, second)
    ) {
      return true
    }
  } catch {
    // ignore
  }
  try {
    if (
      typeof sameCanonicalAddress === 'function' &&
      sameCanonicalAddress(first, second)
    ) {
      return true
    }
  } catch {
    // ignore
  }
  return false
}

function parseHandleCandidate(
  input: string,
):
  | { kind: 'address'; value: string }
  | { kind: 'username-relay'; username: string; relayHost: string }
  | { kind: 'username'; username: string }
  | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (isChainAddress(trimmed)) {
    return { kind: 'address', value: trimmed }
  }
  const relayMatch = USERNAME_RELAY_RE.exec(trimmed)
  if (relayMatch) {
    const username = relayMatch[1].toLowerCase()
    const relayHost = relayMatch[2]
    if (isValidCanonicalUsername(username) && relayHost.includes('.')) {
      return { kind: 'username-relay', username, relayHost }
    }
    if (
      isValidCanonicalUsername(username) &&
      (/^(?:https?:\/\/|localhost(?::\d+)?$)/i.test(relayHost) ||
        /^127\.0\.0\.1(?::\d+)?$/.test(relayHost))
    ) {
      return { kind: 'username-relay', username, relayHost }
    }
    return null
  }
  const bare = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
  if (bare && isValidCanonicalUsername(bare.toLowerCase())) {
    return { kind: 'username', username: bare.toLowerCase() }
  }
  return null
}

function safeCanonicalizeAddress(address: string): string {
  try {
    if (typeof toChainDisplayAddress === 'function') {
      return toChainDisplayAddress(address)
    }
  } catch {
    // fall back to trimmed address
  }
  return address.trim()
}

export default defineComponent({
  name: 'ContactAddressInput',
  components: {
    UiAvatar,
    UiBadge,
    UiButton,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiSpinner,
  },
  props: {
    modelValue: { type: String, default: '' },
    mode: {
      type: String as PropType<'filter' | 'picker'>,
      default: 'picker',
    },
    entries: {
      type: Array as PropType<ContactDirectoryEntry[]>,
      default: () => [],
    },
    excludeAddresses: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    label: { type: String, default: undefined },
    actionLabel: { type: String, default: undefined },
    actionIcon: { type: String, default: undefined },
    busy: { type: Boolean, default: false },
    inputDataTest: { type: String, default: 'contact-address-input-field' },
    buttonDataTest: { type: String, default: 'contact-address-submit-btn' },
  },
  emits: {
    'update:modelValue': (_value: string) => true,
    'select': (_selection: ContactAddressSelection) => true,
  },
  setup(props, { emit }) {
    const focused = ref(false)
    const resolving = ref(false)
    const resolutionError = ref('')
    const selectedEntry = ref<ContactDirectoryEntry | null>(null)
    let blurTimer: ReturnType<typeof setTimeout> | null = null
    let lookupSeq = 0

    const addressPrefix = computed(() => getActiveStampAddressPrefix())

    const parsedCandidate = computed(() =>
      parseHandleCandidate(props.modelValue),
    )

    const isExcluded = (addr: string): boolean =>
      props.excludeAddresses.some(ex => isSameAddress(ex, addr))

    const filteredSuggestions = computed(() => {
      if (props.mode !== 'picker') return []
      return filterContactDirectoryEntries(
        props.entries,
        props.modelValue,
        props.excludeAddresses,
      )
    })

    const showDropdown = computed(
      () =>
        props.mode === 'picker' &&
        focused.value &&
        !selectedEntry.value &&
        filteredSuggestions.value.length > 0,
    )

    const canSubmit = computed(() => {
      if (selectedEntry.value) {
        return !isExcluded(selectedEntry.value.address)
      }
      const candidate = parsedCandidate.value
      if (!candidate) return false
      if (candidate.kind === 'address') {
        return !isExcluded(candidate.value)
      }
      // In filter mode, only offer "Add" for explicit handles (`@name` or `name@relay`) or
      // bare usernames that don't match an existing contact in the list below.
      if (props.mode === 'filter' && candidate.kind === 'username') {
        const trimmed = props.modelValue.trim()
        if (trimmed.startsWith('@')) return true
        return (
          filterContactDirectoryEntries(
            props.entries,
            trimmed,
            props.excludeAddresses,
          ).length === 0
        )
      }
      return true
    })

    const showAction = computed(() => {
      if (props.mode === 'picker') return true
      return canSubmit.value
    })

    watch(
      () => props.modelValue,
      next => {
        lookupSeq += 1
        resolving.value = false
        resolutionError.value = ''
        if (!selectedEntry.value) return
        const trimmed = next.trim().toLowerCase()
        const matchesSelected =
          trimmed === selectedEntry.value.address.toLowerCase() ||
          trimmed === selectedEntry.value.displayAddress.toLowerCase() ||
          (selectedEntry.value.name &&
            trimmed === selectedEntry.value.name.toLowerCase()) ||
          (selectedEntry.value.username &&
            trimmed.replace(/^@/, '') ===
              selectedEntry.value.username.toLowerCase())
        if (!matchesSelected) {
          selectedEntry.value = null
        }
      },
    )

    const onInputUpdate = (val: unknown) => {
      const next =
        typeof val === 'string' || typeof val === 'number' ? String(val) : ''
      emit('update:modelValue', next)
    }

    const onFocus = () => {
      if (blurTimer) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
      focused.value = true
    }

    const onBlur = () => {
      blurTimer = setTimeout(() => {
        focused.value = false
        blurTimer = null
      }, 150)
    }

    onBeforeUnmount(() => {
      if (blurTimer) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
      lookupSeq += 1
    })

    const selectSuggestion = (entry: ContactDirectoryEntry) => {
      if (blurTimer) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
      selectedEntry.value = entry
      focused.value = false
      resolutionError.value = ''
      emit(
        'update:modelValue',
        entry.name || entry.displayAddress || entry.address,
      )
    }

    async function resolveTypedInput(
      raw: string,
    ): Promise<ContactAddressSelection | null> {
      const candidate = parseHandleCandidate(raw)
      if (!candidate) return null

      if (candidate.kind === 'address') {
        const canonical = safeCanonicalizeAddress(candidate.value)
        return { address: canonical }
      }

      if (candidate.kind === 'username') {
        const holder = await resolveUsername(candidate.username)
        if (!holder) return null
        return {
          address: safeCanonicalizeAddress(holder.address),
          username: holder.username,
        }
      }

      // username@relay
      const handle = `${candidate.username}@${candidate.relayHost}`
      const directUrl = /^https?:\/\//i.test(candidate.relayHost)
        ? candidate.relayHost.replace(/\/+$/, '')
        : null

      if (directUrl) {
        const holder = await resolveUsername(candidate.username, directUrl)
        if (!holder) return null
        return {
          address: safeCanonicalizeAddress(holder.address),
          username: `${holder.username}@${candidate.relayHost}`,
        }
      }

      // Try open-handle/1 resolution first; never bypass OpenHandleError security/integrity errors.
      const isLoopbackHost =
        /^localhost(?::\d+)?$/i.test(candidate.relayHost) ||
        /^127\.0\.0\.1(?::\d+)?$/.test(candidate.relayHost) ||
        /^\[::1\](?::\d+)?$/.test(candidate.relayHost)

      if (!isLoopbackHost && typeof resolveAppOpenHandle === 'function') {
        let openHandle = null
        try {
          openHandle = await resolveAppOpenHandle(handle)
        } catch (error) {
          if (
            error instanceof OpenHandleError ||
            (error instanceof Error && error.name === 'OpenHandleError')
          ) {
            throw error
          }
          // Fall through to direct relay hostname lookup for non-OpenHandleError failures
        }
        if (openHandle) {
          const payments = openHandle.record.payments
          if (payments) {
            let activeChainId: string | undefined
            try {
              activeChainId = getRelayClient?.()?.chainIdentifier
            } catch {
              activeChainId = undefined
            }
            const paymentCandidates = [
              ...(activeChainId ? [payments[activeChainId]] : []),
              ...Object.values(payments),
            ]
            for (const entry of paymentCandidates) {
              if (entry?.address && isChainAddress(entry.address)) {
                return {
                  address: safeCanonicalizeAddress(entry.address),
                  username: openHandle.handle.handle,
                }
              }
            }
          }
          const relayEndpoint =
            openHandle.record.messaging?.cashweb?.relay ??
            openHandle.discovery.relay ??
            openHandle.discovery.relays?.[0]?.endpoint
          if (relayEndpoint) {
            const holder = await resolveUsername(
              openHandle.handle.local,
              relayEndpoint,
            )
            if (holder) {
              return {
                address: safeCanonicalizeAddress(holder.address),
                username: openHandle.handle.handle,
              }
            }
          }
          return null
        }
      }

      const fallbackRelay = normalizeRelayUrlFromHost(candidate.relayHost)
      if (!fallbackRelay) return null
      const holder = await resolveUsername(candidate.username, fallbackRelay)
      if (!holder) return null
      return {
        address: safeCanonicalizeAddress(holder.address),
        username: `${holder.username}@${candidate.relayHost}`,
      }
    }

    const submitCurrent = async () => {
      if (props.busy || resolving.value) return
      resolutionError.value = ''

      if (selectedEntry.value) {
        if (isExcluded(selectedEntry.value.address)) return
        const picked = selectedEntry.value
        selectedEntry.value = null
        emit('select', {
          address: picked.address,
          label: picked.name || undefined,
          username: picked.username || undefined,
        })
        return
      }

      const raw = props.modelValue.trim()
      if (!raw || !canSubmit.value) return

      const candidate = parseHandleCandidate(raw)
      if (!candidate) return

      if (candidate.kind === 'address') {
        const canonical = safeCanonicalizeAddress(candidate.value)
        if (isExcluded(canonical)) return
        emit('select', { address: canonical })
        return
      }

      const seq = ++lookupSeq
      resolving.value = true
      try {
        const resolved = await resolveTypedInput(raw)
        if (seq !== lookupSeq) return
        if (!resolved) {
          resolutionError.value = `contactAddressInput.notFound:${raw}`
          return
        }
        if (isExcluded(resolved.address)) {
          emit('update:modelValue', '')
          return
        }
        emit('select', resolved)
      } catch {
        if (seq !== lookupSeq) return
        resolutionError.value = `contactAddressInput.lookupFailed:${raw}`
      } finally {
        if (seq === lookupSeq) resolving.value = false
      }
    }

    return {
      addressPrefix,
      focused,
      resolving,
      resolutionError,
      selectedEntry,
      filteredSuggestions,
      showDropdown,
      canSubmit,
      showAction,
      onInputUpdate,
      onFocus,
      onBlur,
      selectSuggestion,
      submitCurrent,
    }
  },
  computed: {
    resolvedPlaceholder(): string {
      return this.$t('contactAddressInput.placeholder', {
        prefix: this.addressPrefix,
      })
    },
    formattedError(): string {
      if (!this.resolutionError) return ''
      if (this.resolutionError.startsWith('contactAddressInput.notFound:')) {
        return this.$t('contactAddressInput.notFound', {
          query: this.resolutionError.slice(
            'contactAddressInput.notFound:'.length,
          ),
        })
      }
      if (
        this.resolutionError.startsWith('contactAddressInput.lookupFailed:')
      ) {
        return this.$t('contactAddressInput.lookupFailed', {
          query: this.resolutionError.slice(
            'contactAddressInput.lookupFailed:'.length,
          ),
        })
      }
      return this.resolutionError
    },
  },
})
</script>

<style scoped>
.contact-address-input {
  position: relative;
  width: 100%;
}

.contact-address-input__row {
  display: flex;
  align-items: flex-end;
  flex-wrap: nowrap;
  gap: 8px;
}

.contact-address-input__field {
  flex: 1 1 auto;
  min-width: 0;
}

.contact-address-input__btn {
  flex: 0 0 auto;
  height: 34px;
  min-height: 34px;
}

.contact-address-input__dropdown {
  margin-top: 4px;
  max-height: 220px;
  overflow-y: auto;
  background: var(--q-color-surface, var(--ui-surface, #ffffff));
}

.contact-address-input__muted {
  color: var(--q-color-text-secondary, currentColor);
  opacity: 0.78;
}
</style>
