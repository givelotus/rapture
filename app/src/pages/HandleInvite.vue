<template>
  <div>
    <UiHeader>
      <UiToolbar>
        <UiButton
          flat
          dense
          no-caps
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          :aria-expanded="drawerExpanded"
          data-test="handle-invite-menu"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <div class="ui-toolbar__title col ellipsis">
          {{ $t('onboard.toolbarTitle') }}
        </div>
      </UiToolbar>
    </UiHeader>

    <UiPageContainer>
      <UiPage class="q-pa-md flex flex-center">
        <UiCard
          flat
          bordered
          class="handle-invite-card full-width q-pa-lg"
          data-test="handle-invite-card"
        >
          <UiCardSection class="q-pb-sm">
            <UiBadge
              color="primary"
              text-color="white"
              class="q-py-xs q-px-sm q-mb-md text-weight-medium"
              data-test="handle-invite-badge"
            >
              {{ $t('onboard.headerBadge') }}
            </UiBadge>
          </UiCardSection>

          <UiCardSection
            v-if="loading"
            class="column items-center q-py-lg"
            data-test="handle-invite-loading"
          >
            <UiSkeleton size="64px" class="q-mb-md" />
            <div class="text-body2 handle-invite-secondary">
              {{ $t('newContactDialog.loading') }}
            </div>
          </UiCardSection>

          <UiCardSection
            v-else-if="errorMessage"
            class="q-pt-xs"
            data-test="handle-invite-error-section"
          >
            <UiBanner
              dense
              rounded
              class="q-pa-md"
              data-test="handle-invite-error"
            >
              <div role="alert" class="text-body2 text-negative">
                {{ errorMessage }}
              </div>
            </UiBanner>
          </UiCardSection>

          <template v-else-if="resolvedAddress">
            <UiCardSection
              class="column items-center text-center q-pt-xs q-pb-md"
              data-test="handle-invite-preview"
            >
              <UiAvatar
                size="72px"
                class="q-mb-md shadow-1"
                data-test="handle-invite-avatar"
              >
                <img v-if="profileAvatar" :src="profileAvatar" alt="" />
                <UiIcon v-else name="person" size="38px" color="primary" />
              </UiAvatar>

              <h1
                class="text-h6 text-weight-bold q-my-none"
                data-test="handle-invite-heading"
              >
                {{
                  canonicalHandle
                    ? $t('handleInvite.chatWithHandle', {
                        name: displayPeerName,
                        handle: canonicalHandle,
                      })
                    : $t('handleInvite.chatWithName', {
                        name: displayPeerName,
                      })
                }}
              </h1>

              <div
                class="text-subtitle2 handle-invite-secondary q-mt-xs"
                data-test="handle-invite-handle"
              >
                {{ canonicalHandle }}
              </div>

              <p
                v-if="profileBio"
                class="text-body2 handle-invite-secondary q-mt-sm q-mb-none"
                data-test="handle-invite-bio"
              >
                {{ profileBio }}
              </p>

              <div
                class="text-caption handle-invite-address q-mt-sm"
                data-test="handle-invite-address"
              >
                {{ displayAddress }}
              </div>
            </UiCardSection>

            <UiCardSection class="q-pt-none">
              <p
                v-if="isSignedIn"
                class="text-caption handle-invite-secondary text-center q-mb-sm"
                data-test="handle-invite-signed-in"
              >
                {{ $t('onboard.signedInAs') }}
                <strong>{{ signedInLabel }}</strong>
              </p>
              <UiButton
                color="primary"
                no-caps
                unelevated
                class="full-width q-py-sm text-weight-bold"
                :label="primaryActionLabel"
                data-test="handle-invite-continue-btn"
                @click="continueToChatOrOnboard"
              />
            </UiCardSection>
          </template>
        </UiCard>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
/**
 * Shareable Handle Invite Landing Page (`/u/:handle` & `/@:handle` — Wave 2 C10).
 *
 * Resolves `open-handle/1` handles via `@givelotus/open-handle` (`resolveAppOpenHandle`),
 * displays a clean profile preview card, and routes directly to `/chat/<addr>` when signed in
 * or `/onboard` when new.
 */
import {
  computed,
  defineComponent,
  onBeforeUnmount,
  PropType,
  ref,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  normalizeOpenHandle,
  OpenHandleError,
  type OpenHandleResolutionResult,
} from '@frank/cashweb/directory'
import type { ChainAddress } from '@frank/wallet/chain'
import { getRelayClient } from '../composables/useRelayClient'
import {
  identityLotusAddress,
  isLotusKeyhashAddress,
  parseLotusKeyhashAddress,
} from '@frank/wallet/lotus/network'
import {
  formatContactDisplayAddress,
  isOwnAddress,
} from 'src/utils/own-address'
import { accountStatus } from 'src/accounts/session'
import { getActiveBrand, getBrandMailDomain } from 'src/config/brand'
import { useMyDrawerOpen } from 'src/composables/useMyDrawerOpen'
import { useTranslate } from 'src/composables/useTranslate'
import { isChainAddress, toChainDisplayAddress } from 'src/utils/chain-address'
import { resolveUsername } from 'src/utils/contact-username'
import { fetchContactProfile } from 'src/utils/directory-peer'
import { assertDiscoveryRelay } from 'src/utils/frank-discovery-relay'
import {
  discoverFrankDomain,
  isBareDomainHandle,
  resolveAppOpenHandle,
  splitDomainHandle,
} from 'src/utils/frank-domain-discovery'
import {
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardSection,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiSkeleton,
  UiToolbar,
} from 'src/components/ui'

export type HandleInviteResolver = (
  handle: string,
) => Promise<OpenHandleResolutionResult | null>

export function resolveDefaultBrandHandleDomain(): string {
  const brand = getActiveBrand()
  if (brand.defaultMailDomain) {
    const normalized = brand.defaultMailDomain.trim().toLowerCase()
    if (normalized && normalized.includes('.')) {
      return normalized
    }
  }
  if (brand.geckoId && brand.geckoId.includes('@')) {
    const domainPart = brand.geckoId.split('@')[1]?.trim().toLowerCase()
    if (domainPart && domainPart.includes('.')) {
      return domainPart
    }
  }
  if (brand.docsUrl) {
    try {
      const host = new URL(brand.docsUrl).hostname.toLowerCase()
      if (host && host.includes('.')) {
        return host
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (brand.accountSyncOrigin) {
    try {
      const host = new URL(brand.accountSyncOrigin).hostname.toLowerCase()
      const stripped = host.startsWith('app.') ? host.slice(4) : host
      if (stripped && stripped.includes('.')) {
        return stripped
      }
    } catch {
      // ignore invalid URL
    }
  }
  return getBrandMailDomain(brand)
}

function canonicalizeCandidateAddress(candidate: string): {
  resolvedAddress: string
  chainAddress?: ChainAddress
  isLotus?: boolean
} | null {
  const trimmed = candidate.trim()
  if (!trimmed) return null
  try {
    const relay = getRelayClient()
    const parsed = relay.parseAddress(trimmed)
    if (parsed) {
      return {
        resolvedAddress: relay.formatAddress(parsed),
        chainAddress: parsed,
      }
    }
  } catch {
    // fall through to Lotus / generic chain address check
  }
  const parsedLotus = parseLotusKeyhashAddress(trimmed)
  if (parsedLotus) {
    return {
      resolvedAddress: parsedLotus.address,
      chainAddress: { raw: parsedLotus.address },
      isLotus: true,
    }
  }
  if (isChainAddress(trimmed)) {
    return {
      resolvedAddress: toChainDisplayAddress(trimmed),
    }
  }
  return null
}

export default defineComponent({
  name: 'HandleInvitePage',
  components: {
    UiAvatar,
    UiBadge,
    UiBanner,
    UiButton,
    UiCard,
    UiCardSection,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiSkeleton,
    UiToolbar,
  },
  props: {
    myDrawerOpen: {
      type: Boolean,
      default: undefined,
    },
    openHandleResolver: {
      type: Function as PropType<HandleInviteResolver | undefined>,
      default: undefined,
    },
  },
  emits: ['toggleMyDrawerOpen'],
  setup(props) {
    const route = useRoute()
    const router = useRouter()
    const t = useTranslate()
    const injectedDrawerOpen = useMyDrawerOpen()
    const drawerExpanded = computed(
      () => props.myDrawerOpen ?? injectedDrawerOpen.value,
    )

    const loading = ref(true)
    const errorMessage = ref('')
    const canonicalHandle = ref('')
    const resolvedAddress = ref('')
    const displayAddressOverride = ref('')
    const resolvedRelay = ref('')
    const profileName = ref('')
    const profileBio = ref('')
    const profileAvatar = ref('')

    const displayAddress = computed(
      () => displayAddressOverride.value || resolvedAddress.value,
    )

    let disposed = false
    let lookupSeq = 0
    onBeforeUnmount(() => {
      disposed = true
      lookupSeq += 1
    })

    const isSignedIn = computed(() => accountStatus.status === 'ready')

    const signedInLabel = computed(
      () =>
        accountStatus.account?.displayName ||
        accountStatus.account?.descriptor ||
        t('onboard.localFrankAccount'),
    )

    const displayPeerName = computed(() => {
      if (profileName.value.trim()) {
        return profileName.value.trim()
      }
      if (canonicalHandle.value) {
        const atIdx = canonicalHandle.value.indexOf('@')
        return atIdx > 0
          ? canonicalHandle.value.slice(0, atIdx)
          : canonicalHandle.value
      }
      return displayAddress.value
    })

    const primaryActionLabel = computed(() =>
      isSignedIn.value ||
      accountStatus.status === 'locked' ||
      accountStatus.status === 'unavailable' ||
      accountStatus.status === 'standby'
        ? t('newContactDialog.startConversationBtn')
        : t('onboard.createAccountAndOpenChat'),
    )

    function mapOpenHandleError(error: unknown): string {
      if (error instanceof OpenHandleError) {
        if (error.code === 'KEY_CHANGED') {
          return t('newContactDialog.lookup.key-changed')
        }
        if (error.code === 'HANDLE_REVOKED') {
          return t('newContactDialog.lookup.handle-revoked')
        }
        if (error.code === 'INVALID_HANDLE' || error.code === 'NOT_FOUND') {
          return t('newContactDialog.notFound')
        }
        if (
          error.code === 'ERR_SEQ_ROLLBACK' ||
          error.code === 'INVALID_SIGNATURE' ||
          error.code === 'HANDLE_MISMATCH' ||
          error.code === 'INVALID_RECORD' ||
          error.code === 'UNSUPPORTED_ALGORITHM' ||
          error.code === 'DISCOVERY_AMBIGUOUS'
        ) {
          return t('newContactDialog.lookup.refused')
        }
      }
      return t('newContactDialog.lookup.unreachable')
    }

    async function enrichDisplayProfile(
      chainAddr: ChainAddress | undefined,
      relayBaseUrl: string | undefined,
      seq: number,
    ): Promise<boolean> {
      if (!chainAddr) return false
      try {
        const profile = await fetchContactProfile(
          chainAddr,
          relayBaseUrl ? { relayBaseUrl } : undefined,
        )
        if (disposed || seq !== lookupSeq || !profile) return false
        const parsedLotus = parseLotusKeyhashAddress(chainAddr.raw)
        if (parsedLotus) {
          if (!profile.pubKey || !profile.address) {
            return false
          }
          try {
            const derivedLotus = identityLotusAddress(
              profile.pubKey,
              parsedLotus.network,
            )
            if (derivedLotus !== parsedLotus.address) {
              return false
            }
          } catch {
            return false
          }
          const canonical = getRelayClient().formatAddress(profile.address)
          if (!canonical || isLotusKeyhashAddress(canonical)) {
            return false
          }
          resolvedAddress.value = canonical
          displayAddressOverride.value = parsedLotus.address
        } else if (profile.pubKey) {
          displayAddressOverride.value = formatContactDisplayAddress(
            resolvedAddress.value,
            profile.pubKey,
          )
        }
        if (typeof profile.name === 'string' && profile.name.trim()) {
          profileName.value = profile.name.trim()
        }
        if (typeof profile.bio === 'string' && profile.bio.trim()) {
          profileBio.value = profile.bio.trim()
        }
        if (typeof profile.avatar === 'string' && profile.avatar.trim()) {
          profileAvatar.value = profile.avatar.trim()
        }
        return true
      } catch {
        // Optional display metadata failure never blocks an authenticated handle resolution
        return false
      }
    }

    async function resolveHandleParam(rawParam: unknown) {
      const seq = ++lookupSeq
      loading.value = true
      errorMessage.value = ''
      canonicalHandle.value = ''
      resolvedAddress.value = ''
      displayAddressOverride.value = ''
      resolvedRelay.value = ''
      profileName.value = ''
      profileBio.value = ''
      profileAvatar.value = ''

      const raw =
        typeof rawParam === 'string'
          ? rawParam.trim()
          : Array.isArray(rawParam) && typeof rawParam[0] === 'string'
            ? rawParam[0].trim()
            : ''
      const cleaned = raw.replace(/^@+/, '').trim()
      if (!cleaned) {
        loading.value = false
        errorMessage.value = t('newContactDialog.notFound')
        return
      }

      const isCurrent = () => !disposed && seq === lookupSeq
      const directAddress = canonicalizeCandidateAddress(cleaned)
      if (directAddress) {
        const isSelfDirect =
          typeof isOwnAddress === 'function'
            ? await isOwnAddress(directAddress.resolvedAddress).catch(
                () => false,
              )
            : false
        if (!isCurrent()) return
        if (isSelfDirect) {
          errorMessage.value = t('newContactDialog.lookup.refused')
          loading.value = false
          return
        }
        resolvedAddress.value = directAddress.resolvedAddress
        if (directAddress.isLotus) {
          displayAddressOverride.value = directAddress.resolvedAddress
        }
        const enriched = await enrichDisplayProfile(
          directAddress.chainAddress,
          undefined,
          seq,
        )
        if (!isCurrent()) return
        if (directAddress.isLotus && !enriched) {
          resolvedAddress.value = ''
          displayAddressOverride.value = ''
          errorMessage.value = t('newContactDialog.notFound')
          loading.value = false
          return
        }
        const isSelfResolved =
          resolvedAddress.value && typeof isOwnAddress === 'function'
            ? await isOwnAddress(resolvedAddress.value).catch(() => false)
            : false
        if (!isCurrent()) return
        if (isSelfResolved) {
          resolvedAddress.value = ''
          displayAddressOverride.value = ''
          errorMessage.value = t('newContactDialog.lookup.refused')
          loading.value = false
          return
        }
        loading.value = false
        return
      }

      const isBareLocal = !cleaned.includes('@') && !isBareDomainHandle(cleaned)
      const defaultDomain = resolveDefaultBrandHandleDomain()
      const qualified = isBareLocal ? `${cleaned}@${defaultDomain}` : cleaned
      const chainIdentifier = getRelayClient().chainIdentifier

      try {
        const normalized = normalizeOpenHandle(qualified)
        const resolver = props.openHandleResolver ?? resolveAppOpenHandle
        const openHandleResult = await resolver(qualified)
        if (!isCurrent()) return

        if (openHandleResult) {
          const relayEndpoint =
            openHandleResult.record.messaging?.cashweb?.relay ??
            openHandleResult.discovery.relay ??
            openHandleResult.discovery.relays?.[0]?.endpoint ??
            ''
          const payments = openHandleResult.record.payments
          const cashwebAddress =
            typeof openHandleResult.record.messaging?.cashweb?.address ===
            'string'
              ? openHandleResult.record.messaging.cashweb.address
              : undefined
          const candidates = [
            payments?.[chainIdentifier]?.address,
            ...(payments ? Object.values(payments).map(p => p?.address) : []),
            cashwebAddress,
          ]

          const recordName =
            typeof openHandleResult.record.name === 'string'
              ? openHandleResult.record.name.trim()
              : typeof openHandleResult.record.display_name === 'string'
                ? openHandleResult.record.display_name.trim()
                : ''
          if (recordName) {
            profileName.value = recordName
          }

          for (const candidate of candidates) {
            if (typeof candidate !== 'string' || !candidate.trim()) continue
            const parsed = canonicalizeCandidateAddress(candidate)
            if (!parsed) continue
            canonicalHandle.value = openHandleResult.handle.isBareDomain
              ? openHandleResult.handle.domain
              : openHandleResult.handle.handle
            resolvedAddress.value = parsed.resolvedAddress
            resolvedRelay.value = relayEndpoint
            const enriched = await enrichDisplayProfile(
              parsed.chainAddress,
              relayEndpoint || undefined,
              seq,
            )
            if (!isCurrent()) return
            if (parsed.isLotus && !enriched) {
              resolvedAddress.value = ''
              displayAddressOverride.value = ''
              canonicalHandle.value = ''
              resolvedRelay.value = ''
              continue
            }
            if (isCurrent()) loading.value = false
            return
          }

          if (relayEndpoint) {
            await assertDiscoveryRelay(relayEndpoint, chainIdentifier)
            if (!isCurrent()) return
            const holder = await resolveUsername(
              openHandleResult.handle.local,
              relayEndpoint,
            )
            if (!isCurrent()) return
            const parsed =
              holder && canonicalizeCandidateAddress(holder.address)
            if (
              holder &&
              parsed &&
              holder.username === openHandleResult.handle.local
            ) {
              canonicalHandle.value = openHandleResult.handle.isBareDomain
                ? openHandleResult.handle.domain
                : openHandleResult.handle.handle
              resolvedAddress.value = parsed.resolvedAddress
              resolvedRelay.value = relayEndpoint
              await enrichDisplayProfile(
                parsed.chainAddress,
                relayEndpoint,
                seq,
              )
              if (isCurrent()) loading.value = false
              return
            }
          }

          errorMessage.value = t('newContactDialog.notFound')
          loading.value = false
          return
        }

        // Fallback when domain has no open-handle/1 record: discover domain relays or local relay username
        const { username, domain } = splitDomainHandle(qualified)
        const discoveredRelays = await discoverFrankDomain(domain).catch(
          () => [],
        )
        if (!isCurrent()) return

        for (const relay of discoveredRelays) {
          try {
            await assertDiscoveryRelay(relay.endpoint, chainIdentifier)
            if (!isCurrent()) return
            const holder = await resolveUsername(username, relay.endpoint)
            if (!isCurrent()) return
            const parsed =
              holder && canonicalizeCandidateAddress(holder.address)
            if (holder && parsed && holder.username === username) {
              canonicalHandle.value = normalized.isBareDomain
                ? normalized.domain
                : normalized.handle
              resolvedAddress.value = parsed.resolvedAddress
              resolvedRelay.value = relay.endpoint
              await enrichDisplayProfile(
                parsed.chainAddress,
                relay.endpoint,
                seq,
              )
              if (isCurrent()) loading.value = false
              return
            }
          } catch {
            // Try next discovered relay
          }
        }

        if (isBareLocal && !props.openHandleResolver) {
          const localHolder = await resolveUsername(cleaned)
          if (!isCurrent()) return
          const parsed =
            localHolder && canonicalizeCandidateAddress(localHolder.address)
          if (localHolder && parsed && localHolder.username === cleaned) {
            canonicalHandle.value = normalized.handle
            resolvedAddress.value = parsed.resolvedAddress
            await enrichDisplayProfile(parsed.chainAddress, undefined, seq)
            if (isCurrent()) loading.value = false
            return
          }
        }

        if (isCurrent()) {
          errorMessage.value = t('newContactDialog.notFound')
          loading.value = false
        }
      } catch (err) {
        if (!isCurrent()) return
        errorMessage.value = mapOpenHandleError(err)
        loading.value = false
      }
    }

    watch(
      () => route.params.handle,
      nextHandle => {
        void resolveHandleParam(nextHandle)
      },
      { immediate: true },
    )

    async function continueToChatOrOnboard() {
      if (!resolvedAddress.value) return
      if (accountStatus.status === 'ready') {
        await router.replace(
          `/chat/${encodeURIComponent(resolvedAddress.value)}`,
        )
        return
      }
      if (
        accountStatus.status === 'locked' ||
        accountStatus.status === 'unavailable' ||
        accountStatus.status === 'standby'
      ) {
        await router.push('/setup')
        return
      }
      const query: Record<string, string> = {
        peer: resolvedAddress.value,
      }
      if (displayPeerName.value) {
        query.peerName = displayPeerName.value
      }
      if (resolvedRelay.value) {
        query.relay = resolvedRelay.value
      }
      await router.replace({
        path: '/onboard',
        query,
      })
    }

    return {
      drawerExpanded,
      loading,
      errorMessage,
      canonicalHandle,
      resolvedAddress,
      displayAddress,
      profileBio,
      profileAvatar,
      isSignedIn,
      signedInLabel,
      displayPeerName,
      primaryActionLabel,
      continueToChatOrOnboard,
    }
  },
})
</script>

<style scoped>
.handle-invite-card {
  max-width: 480px;
  border-radius: 16px;
}

.handle-invite-secondary {
  opacity: 0.78;
}

.handle-invite-address {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  word-break: break-all;
  opacity: 0.7;
}
</style>
