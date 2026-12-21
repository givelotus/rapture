<template>
  <div
    role="region"
    :aria-label="ui.panelAriaLabel"
    class="dapp-bridge-panel column no-wrap"
    data-testid="dapp-bridge-panel"
  >
    <div class="dapp-bridge-header row items-center justify-between">
      <div class="row items-center q-gutter-x-xs">
        <UiIcon :name="plugIcon" size="18px" color="primary" />
        <div class="text-subtitle1 text-weight-bold">
          {{ ui.headerTitle }}
        </div>
      </div>
      <UiBadge
        color="primary"
        class="dapp-runtime-badge"
        data-testid="dapp-runtime-mode"
        :label="runtimeBadgeLabel"
      />
    </div>

    <!-- Install Browser Extension Card (shown in Standalone PWA) -->
    <UiCard
      v-if="!isExtensionRuntime && hasBundledExtensionDownloads"
      flat
      bordered
      data-testid="dapp-extension-download-card"
    >
      <UiCardSection>
        <div class="row items-center justify-between q-mb-xs">
          <div class="row items-center q-gutter-x-sm">
            <UiIcon :name="plugIcon" size="20px" color="primary" />
            <div class="text-subtitle2 text-weight-bold">
              {{ ui.installExtensionTitle }}
            </div>
          </div>
          <UiBadge
            outline
            color="primary"
            :label="selectedExtensionInfo.shortLabel"
          />
        </div>
        <div class="text-caption dapp-muted q-mb-sm">
          {{ ui.installExtensionSubtitle }}
        </div>
        <div class="row items-center q-gutter-sm">
          <UiButton
            v-for="targetItem in allExtensionTargets"
            :key="targetItem.target"
            :unelevated="selectedExtensionTarget === targetItem.target"
            :outline="selectedExtensionTarget !== targetItem.target"
            no-caps
            size="sm"
            icon="download"
            :color="
              selectedExtensionTarget === targetItem.target
                ? 'primary'
                : undefined
            "
            :label="targetItem.shortLabel"
            :aria-label="$t(targetItem.labelKey)"
            :href="targetItem.url"
            :download="targetItem.filename"
            :data-testid="`dapp-download-${targetItem.target}-btn`"
            @click="selectExtensionTarget(targetItem.target)"
          />
        </div>
        <div
          class="text-caption dapp-muted q-mt-sm"
          data-testid="dapp-extension-install-hint"
        >
          {{ $t(selectedExtensionInfo.installHintKey) }}
        </div>
      </UiCardSection>
    </UiCard>

    <!-- Active dApp Persona EOA Card (#1708) -->
    <UiCard flat bordered data-testid="dapp-persona-card">
      <UiCardSection class="q-pb-xs">
        <div class="row items-center justify-between">
          <div class="text-subtitle2 text-weight-medium">
            {{ personaTitleText }}
          </div>
        </div>
        <div
          v-if="personaIndex === 0"
          class="text-caption dapp-muted q-mt-xs"
          data-testid="dapp-persona-subtitle"
        >
          {{ $t('dappBridge.defaultPersonaSubtitle') }}
        </div>
        <div
          class="text-caption text-mono q-mt-xs"
          data-testid="dapp-persona-address"
        >
          {{ activePersonaAddress }}
        </div>
        <details
          class="dapp-technical-details q-mt-xs"
          data-testid="dapp-persona-technical-details"
        >
          <summary class="text-caption dapp-muted cursor-pointer">
            {{ $t('accountRecovery.advanced_details') }}
          </summary>
          <div
            class="text-caption dapp-muted text-mono q-mt-xs"
            data-testid="dapp-persona-path"
          >
            {{ activeDerivationPath }}
          </div>
        </details>

        <div
          v-if="personaOptionItems.length > 1"
          class="q-mt-sm"
          data-testid="dapp-persona-selector"
        >
          <select
            class="dapp-persona-dropdown full-width q-mb-xs"
            data-testid="dapp-persona-dropdown"
            :aria-label="ui.selectPersonaAriaLabel"
            :value="personaIndex"
            @change="onPersonaDropdownChange"
          >
            <option
              v-for="item in personaOptionItems"
              :key="`opt-${item.index}`"
              :value="item.index"
            >
              {{ item.dropdownLabel }}
            </option>
          </select>
          <div class="row items-center q-gutter-xs">
            <UiButton
              v-for="item in personaOptionItems"
              :key="item.index"
              :unelevated="item.index === personaIndex"
              :outline="item.index !== personaIndex"
              dense
              no-caps
              size="sm"
              :color="item.index === personaIndex ? 'primary' : undefined"
              :data-testid="item.testId"
              :label="item.label"
              @click="selectPersona(item.index)"
            />
          </div>
        </div>
      </UiCardSection>

      <UiCardSection v-if="showFunding" class="row q-col-gutter-sm q-pt-xs">
        <div class="col-6">
          <div class="text-caption dapp-muted">
            {{ ui.personaBalanceLabel }}
          </div>
          <div
            class="text-body2 text-weight-bold"
            data-testid="dapp-persona-balance"
          >
            {{ formattedPersonaBalance }}
          </div>
        </div>
        <div class="col-6">
          <div class="text-caption dapp-muted">
            {{ ui.walletBalanceLabel }}
          </div>
          <div
            class="text-body2 text-weight-bold"
            data-testid="dapp-wallet-balance"
          >
            {{ formattedWalletBalance }}
          </div>
        </div>
      </UiCardSection>

      <UiCardSection
        v-if="showFunding && !fundingSupported"
        class="q-pt-none text-caption dapp-muted"
        data-testid="dapp-funding-unsupported"
      >
        {{ ui.fundingUnsupported }}
      </UiCardSection>

      <UiCardSection
        v-if="showFunding && sweepReview"
        class="q-pt-none"
        data-testid="dapp-sweep-review"
      >
        <div class="text-body2">
          {{ sweepReviewText }}
        </div>
        <div class="row q-gutter-sm q-mt-sm">
          <UiButton
            unelevated
            dense
            no-caps
            color="primary"
            data-testid="dapp-sweep-confirm-btn"
            :label="ui.sweepConfirmBtn"
            :loading="sweeping"
            @click="confirmSweep"
          />
          <UiButton
            flat
            dense
            no-caps
            data-testid="dapp-sweep-cancel-btn"
            :label="ui.cancelBtn"
            :disable="sweeping"
            @click="sweepReview = null"
          />
        </div>
      </UiCardSection>

      <UiCardSection
        v-if="showFunding && fundingMessage"
        class="q-pt-none text-caption"
        :class="fundingMessage.kind === 'error' ? 'text-negative' : ''"
        role="status"
        data-testid="dapp-funding-message"
      >
        {{ fundingMessage.text }}
      </UiCardSection>

      <UiCardActions class="dapp-persona-actions q-px-md q-pb-md">
        <UiButton
          outline
          no-caps
          size="sm"
          color="primary"
          data-testid="dapp-create-burner-btn"
          :label="ui.createBurnerBtn"
          @click="createBurnerPersona"
        />
        <UiButton
          v-if="showFunding"
          outline
          no-caps
          size="sm"
          color="primary"
          data-testid="dapp-topup-persona-btn"
          :label="ui.topUpFromWalletBtn"
          :disable="!topUpRoute"
          :to="topUpRoute"
        />
        <UiButton
          v-if="showFunding"
          outline
          no-caps
          size="sm"
          color="primary"
          data-testid="dapp-sweep-back-btn"
          :label="ui.sendBackToWalletBtn"
          :disable="!fundingSupported || sweeping"
          :loading="preparingSweep"
          @click="reviewSweep"
        />
      </UiCardActions>
    </UiCard>

    <!-- dApp requests wait in the extension's approval window, not here -->
    <UiCard
      v-if="dappRequestsWaiting > 0"
      flat
      bordered
      data-testid="dapp-requests-waiting"
    >
      <UiCardSection class="row items-center q-gutter-x-sm">
        <UiIcon name="pending_actions" color="warning" size="20px" />
        <div class="text-body2">
          {{ dappRequestsWaitingText }}
        </div>
      </UiCardSection>
    </UiCard>

    <!-- WalletConnect pairing approval (#1709) -->
    <UiCard
      v-if="currentApproval"
      flat
      bordered
      data-testid="dapp-approval-card"
    >
      <UiCardSection>
        <div class="row items-center justify-between">
          <div class="text-subtitle2 text-weight-bold">
            {{ ui.approvalTitle }}
          </div>
          <UiBadge
            color="positive"
            data-testid="dapp-approval-origin"
            :label="currentApproval.origin"
          />
        </div>

        <div class="q-mt-sm text-body2" data-testid="dapp-approval-method">
          {{ approvalMethodSummary }}
        </div>

        <!-- Per-Site Unlinkable Persona vs Shared Primary Persona choice on Connect -->
        <div
          v-if="isConnectApproval"
          class="q-mt-sm q-pa-sm rounded-borders dapp-connect-persona-box"
          data-testid="dapp-connect-persona-choice"
        >
          <div class="text-caption text-weight-bold q-mb-xs">
            {{ ui.connectPersonaChoiceLabel }}
          </div>
          <div class="row q-gutter-xs q-mb-xs">
            <UiButton
              :unelevated="useBurnerForConnect"
              :outline="!useBurnerForConnect"
              dense
              no-caps
              size="sm"
              :color="useBurnerForConnect ? 'positive' : undefined"
              data-testid="dapp-connect-mode-burner"
              :label="ui.connectBurnerOptionLabel"
              @click="setConnectBurnerMode(true)"
            />
            <UiButton
              :unelevated="!useBurnerForConnect"
              :outline="useBurnerForConnect"
              dense
              no-caps
              size="sm"
              :color="!useBurnerForConnect ? 'primary' : undefined"
              data-testid="dapp-connect-mode-primary"
              :label="ui.connectPrimaryOptionLabel"
              @click="setConnectBurnerMode(false)"
            />
          </div>
          <div class="text-caption dapp-muted">
            {{ connectAddressSharedCaption }}
          </div>
          <div
            class="text-caption text-mono text-weight-medium"
            data-testid="dapp-connect-preview-address"
          >
            {{ previewConnectAddress }}
          </div>
        </div>
      </UiCardSection>

      <UiCardActions align="right" class="q-px-md q-pb-md">
        <UiButton
          flat
          color="negative"
          data-testid="dapp-reject-btn"
          :label="ui.rejectBtn"
          @click="rejectCurrentRequest"
        />
        <UiButton
          unelevated
          color="positive"
          v-if="isConnectApproval"
          data-testid="dapp-approve-btn"
          :label="ui.approveBtn"
          @click="approveCurrentRequest"
        />
      </UiCardActions>
    </UiCard>

    <!-- Privacy & Provider Visibility + Connected Sites -->
    <UiCard flat bordered data-testid="dapp-privacy-card">
      <UiCardSection>
        <div class="row items-center justify-between q-mb-xs">
          <div class="text-subtitle2 text-weight-medium">
            {{ ui.privacySectionTitle }}
          </div>
          <UiBadge
            :color="announceModeBadgeColor"
            data-testid="dapp-announce-mode-badge"
            :label="announceModeBadgeLabel"
          />
        </div>
        <div class="text-caption dapp-muted q-mb-sm">
          {{ ui.privacySectionSubtitle }}
        </div>
        <div class="row items-center q-gutter-xs">
          <UiButton
            :unelevated="announceMode === 'always'"
            :outline="announceMode !== 'always'"
            dense
            no-caps
            size="sm"
            :color="announceMode === 'always' ? 'primary' : undefined"
            data-testid="dapp-announce-mode-always"
            :label="ui.announceAlwaysBtn"
            @click="setAnnounceMode('always')"
          />
          <UiButton
            :unelevated="announceMode === 'connected-only'"
            :outline="announceMode !== 'connected-only'"
            dense
            no-caps
            size="sm"
            :color="announceMode === 'connected-only' ? 'positive' : undefined"
            data-testid="dapp-announce-mode-connected-only"
            :label="ui.announceConnectedOnlyBtn"
            @click="setAnnounceMode('connected-only')"
          />
          <UiButton
            :unelevated="announceMode === 'stealth'"
            :outline="announceMode !== 'stealth'"
            dense
            no-caps
            size="sm"
            :color="announceMode === 'stealth' ? 'warning' : undefined"
            data-testid="dapp-announce-mode-stealth"
            :label="ui.announceStealthBtn"
            @click="setAnnounceMode('stealth')"
          />
        </div>

        <UiSeparator class="dapp-section-separator" />

        <div class="text-caption text-weight-bold dapp-connected-sites-title">
          {{ ui.connectedSitesTitle }}
        </div>
        <div
          v-if="connectedSiteItems.length === 0"
          class="text-caption dapp-muted"
          data-testid="dapp-no-connected-sites"
        >
          {{ ui.noConnectedSitesText }}
        </div>
        <div
          v-else
          class="column q-gutter-y-xs"
          data-testid="dapp-connected-sites-list"
        >
          <div
            v-for="site in connectedSiteItems"
            :key="site.origin"
            class="row items-center justify-between q-pa-xs rounded-borders dapp-connected-site-row"
            data-testid="dapp-connected-site-row"
          >
            <div class="column">
              <div class="row items-center q-gutter-x-xs">
                <span
                  class="text-caption text-weight-bold"
                  data-testid="dapp-connected-site-origin"
                >
                  {{ site.origin }}
                </span>
                <UiBadge
                  :color="site.isBurner ? 'positive' : 'primary'"
                  :label="site.badgeLabel"
                />
              </div>
              <div
                class="text-caption text-mono dapp-muted"
                data-testid="dapp-connected-site-address"
              >
                {{ site.address }}
              </div>
            </div>
            <UiButton
              flat
              dense
              no-caps
              size="sm"
              color="negative"
              data-testid="dapp-disconnect-origin-btn"
              :label="ui.disconnectSiteBtn"
              @click="disconnectOrigin(site.origin)"
            />
          </div>
        </div>
      </UiCardSection>
    </UiCard>

    <UiCard flat bordered data-testid="dapp-pwa-sync-section">
      <UiCardSection>
        <div class="text-subtitle2 text-weight-medium">
          {{ $t('accountSync.title') }}
        </div>
        <p
          v-if="accountSyncAvailable"
          class="text-body2 q-mt-sm q-mb-none"
          data-testid="dapp-account-sync-help"
        >
          {{ $t('accountSync.browserHelp', { origin: accountSyncWebOrigin }) }}
        </p>
        <UiButton
          v-if="accountSyncAvailable"
          unelevated
          no-caps
          color="primary"
          icon="sync"
          class="q-mt-md"
          :label="$t('accountSync.send')"
          to="/account-sync/send"
          data-testid="dapp-sync-account-btn"
        />
        <template v-else>
          <p
            class="text-body2 q-mt-sm q-mb-none"
            data-testid="dapp-account-sync-unavailable"
          >
            {{ $t('accountSync.unavailableSender') }}
          </p>
          <UiButton
            unelevated
            no-caps
            color="primary"
            icon="devices"
            class="q-mt-md"
            :label="$t('accountSync.pairAnotherDevice')"
            to="/pair"
            data-testid="dapp-pair-device-btn"
          />
        </template>
        <div class="text-subtitle2 text-weight-medium q-mt-md">
          {{ $t('accountSync.walletConnectTitle') }}
        </div>
        <p
          class="text-body2 q-mt-sm q-mb-none"
          data-testid="dapp-wc-unsupported"
        >
          {{ $t('accountSync.walletConnectUnsupported') }}
        </p>
      </UiCardSection>
    </UiCard>
  </div>
</template>

<script lang="ts">
import { getActiveBrand } from 'src/config/brand'
import {
  computed,
  defineComponent,
  getCurrentInstance,
  onBeforeUnmount,
  onMounted,
  PropType,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { Signature, Transaction } from 'ethers'
import { getChainRegistryEntry } from '@frank/wallet/chain'
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain/evm-chain'
import { RELAY_RPC_MAX_BATCH_CALLS } from '@frank/wallet/evm-provider'
import {
  formatDisplayAmount,
  registryAmountAdapter,
} from 'src/utils/chain-amount'
import { DAPP_PERSONA_SHARED_BRANCH } from '@frank/wallet/dapp-bridge/persona-keys'
import {
  accountSession,
  accountStatus,
  type DappPersonaSigner,
} from 'src/accounts/session'
import {
  ACCOUNT_SYNC_WEB_ORIGIN,
  getExtensionRuntime,
  isAccountSyncAvailable,
  onRuntimeMessage,
  RuntimeEnvironmentKind,
  sendRuntimeMessage,
} from '../../../src-bex/runtime-adapter'
import { isDappApprovalsChangedMessage } from 'src/utils/dapp-approval-surface'
import {
  DappProviderAnnounceMode,
  FRANK_DAPP_BRIDGE_CHANNEL,
} from '../../../src-bex/inpage'
import {
  normalizeBridgeOrigin,
  OriginPersonaBinding,
} from '../../../src-bex/background'
import { useBalance } from 'src/composables/useBalance'
import { useReactiveOwnCanonicalAddress } from 'src/utils/own-address'
import {
  detectPreferredExtensionTarget,
  EXTENSION_DOWNLOAD_TARGETS,
  type ExtensionTargetBrowser,
  FA_PLUG_CIRCLE_PLUS_ICON,
  getExtensionDownloadInfo,
  hasBundledExtensionDownloads,
} from 'src/utils/extension-download'
import {
  UiBadge,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiIcon,
  UiSeparator,
} from 'src/components/ui'

export interface DappApprovalItem {
  id: string
  kind?: 'connect' | 'sign' | 'transaction' | 'permissions'
  origin: string
  method:
    | 'connect'
    | 'eth_requestAccounts'
    | 'wallet_requestPermissions'
    | 'personal_sign'
    | 'eth_signTypedData_v4'
    | 'eth_sendTransaction'
    | string
  params?: unknown
  summary?: string
}

export interface DiscoveredPersonaActivity {
  index: number
  address: string
  /** The balance the chain reported, in the network's base unit. */
  balanceWei: bigint
  txCount: number
  used: boolean
}

/** How often, and how many times, a sweep's receipt is asked for before its persona's balance
 * is read again (about a minute in all). */
const SWEEP_RECEIPT_POLL_MS = 1_000
const SWEEP_RECEIPT_POLLS = 60
/** How long one chain read may take before it is given up. */
const RPC_TIMEOUT_MS = 15_000

function shortHexAddress(addr: string): string {
  if (!addr || addr.length < 12) return addr
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`
}

/**
 * The relay's JSON-RPC route for one network, by canonical identifier. Undefined without a
 * relay: persona balances are then not read, never read from another network's public node.
 */
/** The host's relay, the same one the account's EVM wallets read the chain through. */
function hostRelayBaseUrl(): string | undefined {
  return loadMonadChainConfigFromEnv()?.relayBaseUrl
}

export function personaRpcUrl(
  relayBaseUrl: string | undefined,
  chainIdentifier: string,
): string | undefined {
  const relayBase = (relayBaseUrl || '').trim().replace(/\/+$/, '')
  if (!relayBase || !chainIdentifier) return undefined
  return `${relayBase}/api/v1/chain-rpc/${encodeURIComponent(
    chainIdentifier,
  )}/rpc`
}

/**
 * Scans shared persona slots for on-chain activity. `slotAddresses[i]` is the custody-derived
 * address of slot `i`; the scan covers exactly those slots.
 */
export async function discoverUsedPersonasOnChain(
  slotAddresses: readonly string[],
  options: {
    rpcUrl: string
    gapLimit?: number
    knownMaxIndex?: number
    fetchImpl?: typeof fetch
  },
): Promise<DiscoveredPersonaActivity[]> {
  if (
    slotAddresses.length === 0 ||
    !slotAddresses.every(addr => /^0x[0-9a-fA-F]{40}$/.test(addr))
  )
    return []
  const fetchFn =
    options.fetchImpl ??
    (typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : undefined)
  if (!fetchFn) return []

  const rpcUrl = options.rpcUrl
  const maxScan = slotAddresses.length - 1
  const gapLimit = options.gapLimit ?? 5
  const discovered: DiscoveredPersonaActivity[] = []

  try {
    const batchPayload: Array<{
      jsonrpc: '2.0'
      id: number
      method: string
      params: unknown[]
    }> = []
    for (let i = 0; i <= maxScan; i += 1) {
      const addr = slotAddresses[i]
      batchPayload.push({
        jsonrpc: '2.0',
        id: i * 2 + 2,
        method: 'eth_getBalance',
        params: [addr, 'latest'],
      })
      batchPayload.push({
        jsonrpc: '2.0',
        id: i * 2 + 3,
        method: 'eth_getTransactionCount',
        params: [addr, 'latest'],
      })
    }

    // The relay refuses a batch over its limit whole, so send the scan in batches it accepts.
    // A batch that fails leaves its slots unknown; the others still count.
    const byId = new Map<number, string>()
    for (
      let start = 0;
      start < batchPayload.length;
      start += RELAY_RPC_MAX_BATCH_CALLS
    ) {
      const chunk = batchPayload.slice(start, start + RELAY_RPC_MAX_BATCH_CALLS)
      try {
        const res = await fetchFn(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(chunk),
        })
        if (!res.ok) continue
        const json = await res.json()
        if (!Array.isArray(json)) continue
        for (const entry of json) {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof entry.id === 'number' &&
            typeof entry.result === 'string'
          ) {
            byId.set(entry.id, entry.result)
          }
        }
      } catch {
        // A transient failure leaves this batch's slots unknown.
      }
    }

    let consecutiveUnused = 0
    for (let i = 0; i <= maxScan; i += 1) {
      const balHex = byId.get(i * 2 + 2)
      // A slot whose balance the node did not return is unknown, never zero.
      if (balHex === undefined) continue
      const txHex = byId.get(i * 2 + 3) ?? '0x0'
      let balWei = 0n
      let txCount = 0
      try {
        balWei = BigInt(balHex)
      } catch {
        balWei = 0n
      }
      try {
        txCount = Number.parseInt(txHex, 16) || 0
      } catch {
        txCount = 0
      }
      const used = balWei > 0n || txCount > 0
      if (i === 0 || used || i <= (options.knownMaxIndex ?? 0)) {
        discovered.push({
          index: i,
          address: slotAddresses[i],
          balanceWei: balWei,
          txCount,
          used,
        })
      }
      if (i > 0) {
        if (used) {
          consecutiveUnused = 0
        } else {
          consecutiveUnused += 1
          if (
            consecutiveUnused >= gapLimit &&
            i >= (options.knownMaxIndex ?? 0)
          ) {
            break
          }
        }
      }
    }
  } catch {
    // Ignore transient RPC discovery errors
  }

  return discovered
}

export default defineComponent({
  name: 'DappBridgePanel',
  components: {
    UiBadge,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiIcon,
    UiSeparator,
  },
  props: {
    /** The canonical network personas are funded and read on: the composition's choice. */
    chainIdentifier: {
      type: String,
      required: true,
    },
    // Wallet details opt in to funding. On the web, dApp Connect is for setup.
    showFundingOnWeb: Boolean,
    initialApprovals: {
      type: Array as PropType<DappApprovalItem[]>,
      default: () => [],
    },
    initialOriginPersonas: {
      type: Object as PropType<Record<string, OriginPersonaBinding>>,
      default: () => ({}),
    },
    initialAnnounceMode: {
      type: String as PropType<DappProviderAnnounceMode>,
      default: 'always',
    },
    runtimeKindOverride: {
      type: String as PropType<RuntimeEnvironmentKind | ''>,
      default: '',
    },
  },
  emits: [
    'create-burner',
    'select-persona',
    'sweep-to-pool',
    'reject-request',
    'disconnect-origin',
    'update-announce-mode',
  ],
  setup(props, { emit }) {
    const instance = getCurrentInstance()
    const t = (key: string, params?: Record<string, unknown>): string => {
      const fn = instance?.proxy?.$t as
        ((k: string, p?: Record<string, unknown>) => string) | undefined
      return fn ? fn(key, params) : key
    }
    const productName = getActiveBrand().productName
    const detectedRuntimeKind = computed<RuntimeEnvironmentKind>(
      () => props.runtimeKindOverride || getExtensionRuntime().kind,
    )
    const isExtensionRuntime = computed(
      () => detectedRuntimeKind.value !== 'pwa',
    )
    // The host and its funding mode are fixed for the life of the panel.
    const showFunding = isExtensionRuntime.value || props.showFundingOnWeb
    const liveWalletBalanceWei = showFunding ? useBalance().total : undefined
    const ownCanonicalAddress = useReactiveOwnCanonicalAddress()
    // Persona keys stay in custody: this capability yields addresses and signatures only.
    const personaSigner = shallowRef<DappPersonaSigner | null>(null)
    const personaAddressesBySlot = ref<Record<number, string>>({})

    const personaIndex = ref(0)
    const maxPersonaIndex = ref(0)
    // What the chain last reported for each persona slot; absent until read.
    const personaBalancesByIndex = ref<Record<number, bigint>>({})
    // Each balance read of a slot takes the next number; a reply is shown only while its read
    // is still the newest of that slot, so an older reply never overwrites a newer one.
    const balanceReadSeq: Record<number, number> = {}
    function startBalanceRead(slot: number): number {
      balanceReadSeq[slot] = (balanceReadSeq[slot] ?? 0) + 1
      return balanceReadSeq[slot]
    }
    function isNewestBalanceRead(slot: number, read: number): boolean {
      return balanceReadSeq[slot] === read
    }
    // Reads stop when the panel goes: its timers and requests are not left running.
    const panelLifetime = new AbortController()
    const usedPersonasByIndex = ref<Record<number, boolean>>({})

    const useBurnerForConnect = ref(true)
    const announceMode = ref<DappProviderAnnounceMode>(
      props.initialAnnounceMode || 'always',
    )
    const originPersonasMap = ref<Record<string, OriginPersonaBinding>>({
      ...(props.initialOriginPersonas ?? {}),
    })

    const personaBalanceWei = computed<bigint | undefined>(
      () => personaBalancesByIndex.value[personaIndex.value],
    )

    // The network's facts from the registry: personas are plain accounts on one EVM network.
    const chainEntry = computed(() =>
      getChainRegistryEntry(props.chainIdentifier),
    )
    const amounts = computed(() => registryAmountAdapter(props.chainIdentifier))
    const fundingSupported = computed(
      () =>
        chainEntry.value?.id === props.chainIdentifier &&
        chainEntry.value.family === 'evm' &&
        chainEntry.value.nativeChainId !== undefined &&
        amounts.value !== undefined &&
        !!personaRpcUrl(hostRelayBaseUrl(), props.chainIdentifier),
    )
    const formatWei = (wei: bigint | undefined) =>
      wei === undefined || !amounts.value
        ? '—'
        : formatDisplayAmount(amounts.value, wei)
    const approvals = ref<DappApprovalItem[]>([...props.initialApprovals])
    const dappRequestsWaiting = ref(0)

    const resolvedRootAddress = computed(() => ownCanonicalAddress.value || '')

    async function requirePersonaSigner(): Promise<DappPersonaSigner> {
      if (personaSigner.value) return personaSigner.value
      const signer = await accountSession.createDappPersonaSigner()
      personaSigner.value = signer
      return signer
    }

    /** Custody-derived addresses of shared slots 0..maxSlot, cached per account. */
    async function loadSlotAddresses(maxSlot: number): Promise<string[]> {
      const signer = await requirePersonaSigner()
      const missing: number[] = []
      for (let slot = 0; slot <= maxSlot; slot += 1)
        if (!personaAddressesBySlot.value[slot]) missing.push(slot)
      if (missing.length > 0) {
        const derived = await signer.addresses(
          missing.map(slot => ({ kind: 'shared', slot }) as const),
        )
        const next = { ...personaAddressesBySlot.value }
        missing.forEach((slot, i) => {
          next[slot] = derived[i]
        })
        personaAddressesBySlot.value = next
      }
      return Array.from(
        { length: maxSlot + 1 },
        (_, slot) => personaAddressesBySlot.value[slot],
      )
    }

    function slotAddress(slot: number): string {
      return personaAddressesBySlot.value[slot] ?? ''
    }

    function personaStorageKey(rootAddr: string): string {
      return `frank:dapp-personas:${rootAddr.toLowerCase()}`
    }

    function persistPersonaMetadata() {
      const root = resolvedRootAddress.value
      if (!root || typeof window === 'undefined' || !window.localStorage) return
      try {
        window.localStorage.setItem(
          personaStorageKey(root),
          JSON.stringify({
            maxPersonaIndex: maxPersonaIndex.value,
            selectedIndex: personaIndex.value,
            usedByIndex: usedPersonasByIndex.value,
          }),
        )
      } catch {
        // Ignore storage errors
      }
    }

    function restorePersonaMetadata(root: string) {
      if (!root || typeof window === 'undefined' || !window.localStorage) return
      try {
        const raw = window.localStorage.getItem(personaStorageKey(root))
        if (!raw) return
        const parsed = JSON.parse(raw)
        if (
          typeof parsed?.maxPersonaIndex === 'number' &&
          parsed.maxPersonaIndex > maxPersonaIndex.value
        ) {
          maxPersonaIndex.value = parsed.maxPersonaIndex
        }
        if (
          typeof parsed?.selectedIndex === 'number' &&
          parsed.selectedIndex >= 0 &&
          parsed.selectedIndex <= maxPersonaIndex.value
        ) {
          personaIndex.value = parsed.selectedIndex
        }
        if (parsed?.usedByIndex && typeof parsed.usedByIndex === 'object') {
          usedPersonasByIndex.value = {
            ...usedPersonasByIndex.value,
            ...parsed.usedByIndex,
          }
        }
      } catch {
        // Ignore storage errors
      }
    }

    async function runAutomaticPersonaDiscovery(root: string) {
      if (!root || !/^0x[0-9a-fA-F]{40,64}$/.test(root)) return
      restorePersonaMetadata(root)
      let slotAddresses: string[]
      try {
        slotAddresses = await loadSlotAddresses(
          Math.max(10, maxPersonaIndex.value),
        )
      } catch {
        return // No unlocked account: no persona addresses to scan.
      }
      const rpcUrl = personaRpcUrl(hostRelayBaseUrl(), props.chainIdentifier)
      if (!rpcUrl || !fundingSupported.value) return
      const reads = slotAddresses.map((_, index) => startBalanceRead(index))
      const results = await discoverUsedPersonasOnChain(slotAddresses, {
        rpcUrl,
        knownMaxIndex: maxPersonaIndex.value,
      })
      if (results.length === 0) return
      const nextBalances = { ...personaBalancesByIndex.value }
      const nextUsed = { ...usedPersonasByIndex.value }
      let highestIdx = maxPersonaIndex.value
      for (const item of results) {
        if (
          item.index === 0 ||
          item.used ||
          item.index <= maxPersonaIndex.value
        ) {
          if (
            reads[item.index] === undefined ||
            isNewestBalanceRead(item.index, reads[item.index])
          )
            nextBalances[item.index] = item.balanceWei
          if (item.used && item.index > 0) {
            nextUsed[item.index] = true
          }
          if (
            item.index > highestIdx &&
            (item.used || item.index <= maxPersonaIndex.value)
          ) {
            highestIdx = item.index
          }
        }
      }
      personaBalancesByIndex.value = nextBalances
      usedPersonasByIndex.value = nextUsed
      if (highestIdx > maxPersonaIndex.value) {
        maxPersonaIndex.value = highestIdx
      }
      persistPersonaMetadata()
    }

    // The wallet's own balance on this network, as the wallet reports it.
    const walletBalanceWei = computed<bigint | undefined>(
      () => liveWalletBalanceWei?.value ?? undefined,
    )

    const personaOptionItems = computed(() => {
      const items: Array<{
        index: number
        label: string
        dropdownLabel: string
        testId: string
      }> = []
      for (let i = 0; i <= maxPersonaIndex.value; i += 1) {
        const bal = personaBalancesByIndex.value[i]
        const used = Boolean(usedPersonasByIndex.value[i]) || (bal ?? 0n) > 0n
        const addr = slotAddress(i)
        const name =
          i === 0
            ? t('dappBridge.personaDefaultSlot')
            : t('dappBridge.personaBurnerSlot', { index: i })
        const usedWord = t('dappBridge.personaUsed')
        const label =
          showFunding && bal !== undefined && bal > 0n
            ? `${name} (${formatWei(bal)})`
            : i > 0 && used
              ? `${name} (${usedWord})`
              : name
        const statusSuffix = [
          showFunding ? formatWei(bal) : undefined,
          i > 0 && used ? usedWord : undefined,
        ]
          .filter(Boolean)
          .join(' · ')
        const dropdownLabel = `${name} — ${shortHexAddress(addr)}${
          statusSuffix ? ` (${statusSuffix})` : ''
        }`
        items.push({
          index: i,
          label,
          dropdownLabel,
          testId: `dapp-select-persona-${i}`,
        })
      }
      return items
    })

    const ui = computed(() => ({
      panelAriaLabel: t('dappBridge.panelAriaLabel', { brand: productName }),
      headerTitle: t('dappBridge.headerTitle'),
      installExtensionTitle: t('dappBridge.installExtensionTitle', {
        brand: productName,
      }),
      installExtensionSubtitle: t('dappBridge.installExtensionSubtitle', {
        brand: productName,
      }),
      selectPersonaAriaLabel: t('dappBridge.selectPersonaAriaLabel'),
      personaBalanceLabel: t('dappBridge.personaBalanceLabel'),
      walletBalanceLabel: chainEntry.value
        ? t('dappBridge.networkWalletBalanceLabel', {
            network: chainEntry.value.name,
          })
        : t('dappBridge.walletBalanceLabel'),
      createBurnerBtn: t('dappBridge.createBurnerBtn'),
      topUpFromWalletBtn: t('dappBridge.topUpFromWalletBtn'),
      sendBackToWalletBtn: t('dappBridge.sendBackToWalletBtn'),
      sweepConfirmBtn: t('dappBridge.sweepConfirmBtn'),
      cancelBtn: t('dappBridge.cancelBtn'),
      fundingUnsupported: t('dappBridge.fundingUnsupported'),
      approvalTitle: t('dappBridge.approvalTitle'),
      connectPersonaChoiceLabel: t('dappBridge.connectPersonaChoiceLabel'),
      connectBurnerOptionLabel: t('dappBridge.connectBurnerOptionLabel'),
      connectPrimaryOptionLabel: t('dappBridge.connectPrimaryOptionLabel'),
      approveBtn: t('dappBridge.approveBtn'),
      rejectBtn: t('dappBridge.rejectBtn'),
      privacySectionTitle: t('dappBridge.privacySectionTitle'),
      privacySectionSubtitle: t('dappBridge.privacySectionSubtitle'),
      announceAlwaysBtn: t('dappBridge.announceAlwaysBtn'),
      announceConnectedOnlyBtn: t('dappBridge.announceConnectedOnlyBtn'),
      announceStealthBtn: t('dappBridge.announceStealthBtn'),
      connectedSitesTitle: t('dappBridge.connectedSitesTitle'),
      noConnectedSitesText: t('dappBridge.noConnectedSitesText'),
      disconnectSiteBtn: t('dappBridge.disconnectSiteBtn'),
    }))

    const plugIcon = FA_PLUG_CIRCLE_PLUS_ICON
    const selectedExtensionTarget = ref<ExtensionTargetBrowser>(
      detectPreferredExtensionTarget(),
    )
    const selectedExtensionInfo = computed(() =>
      getExtensionDownloadInfo(selectedExtensionTarget.value),
    )
    const allExtensionTargets = [
      EXTENSION_DOWNLOAD_TARGETS.chrome,
      EXTENSION_DOWNLOAD_TARGETS.firefox,
      EXTENSION_DOWNLOAD_TARGETS.safari,
    ]
    function selectExtensionTarget(target: ExtensionTargetBrowser) {
      selectedExtensionTarget.value = target
    }

    const runtimeBadgeLabel = computed(() => {
      switch (detectedRuntimeKind.value) {
        case 'chrome-extension':
          return t('dappBridge.runtimeChromeExtension')
        case 'firefox-extension':
          return t('dappBridge.runtimeFirefoxExtension')
        case 'safari-extension':
          return t('dappBridge.runtimeSafariExtension')
        default:
          // The host this page is actually served from, never an assumed one.
          return typeof window !== 'undefined' && window.location?.host
            ? t('dappBridge.runtimeStandalonePwaHost', {
                host: window.location.host,
              })
            : t('dappBridge.runtimeStandalonePwa')
      }
    })

    const activeDerivationPath = computed(
      () => `${DAPP_PERSONA_SHARED_BRANCH}/${personaIndex.value}'`,
    )

    const primaryPersonaAddress = computed(() => slotAddress(0))

    const activePersonaAddress = computed(() => slotAddress(personaIndex.value))

    // Keep the selected slots' addresses derived for the open account.
    watch(
      [maxPersonaIndex, () => accountStatus.status],
      ([maxSlot, status]) => {
        if (status !== 'ready') return
        void loadSlotAddresses(maxSlot).catch(() => undefined)
      },
      { immediate: true },
    )

    const personaTitleText = computed(() =>
      personaIndex.value === 0
        ? t('dappBridge.defaultPersonaTitle')
        : t('dappBridge.burnerPersonaTitle', { index: personaIndex.value }),
    )

    const formattedPersonaBalance = computed(() =>
      formatWei(personaBalanceWei.value),
    )
    const formattedWalletBalance = computed(() =>
      formatWei(walletBalanceWei.value),
    )

    const currentApproval = computed<DappApprovalItem | null>(
      () => approvals.value[0] ?? null,
    )

    const isConnectApproval = computed(() => {
      const req = currentApproval.value
      if (!req) return false
      return (
        req.kind === 'connect' ||
        req.kind === 'permissions' ||
        req.method === 'connect' ||
        req.method === 'eth_requestAccounts' ||
        req.method === 'wallet_requestPermissions'
      )
    })

    /** Custody-derived per-site persona address of the request being shown, by origin. */
    const sitePersonaAddresses = ref<Record<string, string>>({})

    async function resolveSitePersonaAddress(origin: string): Promise<string> {
      const known = sitePersonaAddresses.value[origin]
      if (known) return known
      const signer = await requirePersonaSigner()
      const [address] = await signer.addresses([{ kind: 'site', origin }])
      sitePersonaAddresses.value = {
        ...sitePersonaAddresses.value,
        [origin]: address,
      }
      return address
    }

    const previewConnectAddress = computed(() => {
      const req = currentApproval.value
      if (!req || !useBurnerForConnect.value) {
        return primaryPersonaAddress.value
      }
      const normOrigin =
        normalizeBridgeOrigin(req.origin) || req.origin.trim().toLowerCase()
      return sitePersonaAddresses.value[normOrigin] ?? ''
    })

    watch(
      [currentApproval, useBurnerForConnect, () => accountStatus.status],
      ([req, useBurner]) => {
        if (!req || !useBurner) return
        const normOrigin =
          normalizeBridgeOrigin(req.origin) || req.origin.trim().toLowerCase()
        void resolveSitePersonaAddress(normOrigin).catch(() => undefined)
      },
      { immediate: true },
    )

    const dappRequestsWaitingText = computed(() =>
      dappRequestsWaiting.value === 1
        ? t('dappBridge.requestsWaitingSingular', { brand: productName })
        : t('dappBridge.requestsWaitingPlural', {
            count: dappRequestsWaiting.value,
            brand: productName,
          }),
    )

    const connectAddressSharedCaption = computed(() => {
      const req = currentApproval.value
      const originLabel = req?.origin || t('dappBridge.thisSiteFallback')
      return useBurnerForConnect.value
        ? t('dappBridge.connectBurnerCaption', { origin: originLabel })
        : t('dappBridge.connectPrimaryCaption', { origin: originLabel })
    })

    const announceModeBadgeLabel = computed(() => {
      if (announceMode.value === 'connected-only') {
        return t('dappBridge.announceBadgeConnectedOnly')
      }
      if (announceMode.value === 'stealth') {
        return t('dappBridge.announceBadgeStealth')
      }
      return t('dappBridge.announceBadgeAlways')
    })

    const announceModeBadgeColor = computed(() => {
      if (announceMode.value === 'connected-only') return 'positive'
      if (announceMode.value === 'stealth') return 'warning'
      return 'primary'
    })

    const connectedSiteItems = computed(() =>
      Object.entries(originPersonasMap.value).map(([origin, binding]) => ({
        origin,
        address: binding.address,
        index: binding.index,
        label: binding.label,
        isBurner: binding.isBurner,
        badgeLabel: binding.isBurner
          ? t('dappBridge.badgeUnlinkableBurner')
          : t('dappBridge.badgeSharedPrimary'),
      })),
    )

    const approvalMethodSummary = computed(() => {
      const req = currentApproval.value
      if (!req) return ''
      return req.summary
        ? `${req.method} — ${req.summary}`
        : t('dappBridge.approvalMethodLabel', { method: req.method })
    })

    function setConnectBurnerMode(useBurner: boolean) {
      useBurnerForConnect.value = useBurner
    }

    async function setAnnounceMode(mode: DappProviderAnnounceMode) {
      announceMode.value = mode
      emit('update-announce-mode', { announceMode: mode })
      if (isExtensionRuntime.value) {
        try {
          await sendRuntimeMessage({
            channel: FRANK_DAPP_BRIDGE_CHANNEL,
            type: 'set-announce-mode',
            announceMode: mode,
          })
        } catch {
          // Ignore in non-extension contexts
        }
      }
    }

    async function disconnectOrigin(origin: string) {
      const norm = normalizeBridgeOrigin(origin) || origin
      const next = { ...originPersonasMap.value }
      delete next[norm]
      delete next[origin]
      originPersonasMap.value = next
      emit('disconnect-origin', { origin: norm })
      if (isExtensionRuntime.value) {
        try {
          await sendRuntimeMessage({
            channel: FRANK_DAPP_BRIDGE_CHANNEL,
            type: 'disconnect-origin',
            origin: norm,
          })
        } catch {
          // Ignore in non-extension contexts
        }
      }
    }

    async function syncActivePersonaToBackground(address: string) {
      if (!isExtensionRuntime.value) return
      const nativeChainId = chainEntry.value?.nativeChainId
      if (!fundingSupported.value || nativeChainId === undefined) return
      try {
        const totalWei =
          (personaBalanceWei.value ?? 0n) + (walletBalanceWei.value ?? 0n)
        await sendRuntimeMessage({
          channel: FRANK_DAPP_BRIDGE_CHANNEL,
          type: 'set-active-persona',
          address,
          poolBalanceWeiHex: '0x' + totalWei.toString(16),
          chainIdentifier: props.chainIdentifier,
          chainIdHex: '0x' + BigInt(nativeChainId).toString(16),
        })
      } catch {
        // Ignore in non-extension contexts
      }
    }

    watch(
      [activePersonaAddress, personaBalanceWei, walletBalanceWei],
      ([newAddress]) => {
        if (newAddress) {
          void syncActivePersonaToBackground(newAddress)
        }
      },
      { immediate: true },
    )

    watch(
      resolvedRootAddress,
      newRoot => {
        if (newRoot) {
          void runAutomaticPersonaDiscovery(newRoot)
        }
      },
      { immediate: true },
    )

    async function refreshBridgeState() {
      try {
        // The type arguments are the request's, then the reply's.
        const res = await sendRuntimeMessage<
          unknown,
          {
            result?: {
              ok?: boolean
              activePersonaAddress?: string
              announceMode?: DappProviderAnnounceMode
              originPersonas?: Record<string, OriginPersonaBinding>
              pendingApprovals?: Array<{
                id: string
                kind?: 'connect' | 'sign' | 'transaction' | 'permissions'
                origin: string
                method: string
                params?: unknown
              }>
            }
          }
        >({
          channel: FRANK_DAPP_BRIDGE_CHANNEL,
          type: 'get-bridge-state',
        })
        if (
          res?.result?.announceMode === 'always' ||
          res?.result?.announceMode === 'connected-only' ||
          res?.result?.announceMode === 'stealth'
        ) {
          announceMode.value = res.result.announceMode
        }
        if (
          res?.result?.originPersonas &&
          typeof res.result.originPersonas === 'object' &&
          Object.keys(props.initialOriginPersonas ?? {}).length === 0
        ) {
          originPersonasMap.value = { ...res.result.originPersonas }
        }
        // dApp requests are answered in the extension's approval window;
        // this panel only says how many wait there.
        const pendingList = res?.result?.pendingApprovals
        dappRequestsWaiting.value = Array.isArray(pendingList)
          ? pendingList.length
          : 0
      } catch {
        // Ignore runtime bridge query failure
      }
    }

    let offApprovalsChanged: (() => void) | undefined
    onMounted(() => {
      if (!isExtensionRuntime.value) return
      offApprovalsChanged = onRuntimeMessage(message => {
        if (isDappApprovalsChangedMessage(message)) void refreshBridgeState()
        return undefined
      })
      void refreshBridgeState()
    })
    onBeforeUnmount(() => {
      offApprovalsChanged?.()
      panelLifetime.abort()
    })

    function selectPersona(index: number) {
      if (index < 0 || index > maxPersonaIndex.value) return
      personaIndex.value = index
      persistPersonaMetadata()
      emit('select-persona', {
        index: personaIndex.value,
        path: activeDerivationPath.value,
        address: activePersonaAddress.value,
      })
    }

    function onPersonaDropdownChange(event: Event) {
      const target = event.target as HTMLSelectElement | null
      const parsed = Number.parseInt(target?.value ?? '0', 10)
      if (!Number.isNaN(parsed)) {
        selectPersona(parsed)
      }
    }

    function createBurnerPersona() {
      const nextIndex = maxPersonaIndex.value + 1
      maxPersonaIndex.value = nextIndex
      personaIndex.value = nextIndex
      persistPersonaMetadata()
      const payload = {
        index: personaIndex.value,
        path: activeDerivationPath.value,
        address: activePersonaAddress.value,
      }
      emit('create-burner', payload)
    }

    /**
     * Topping up a persona is an ordinary payment from the wallet to the persona's address: the
     * Send page, with its review of the exact amount and fee, its confirmation, its errors and
     * its place in History. Nothing moves until the user confirms there.
     */
    const topUpRoute = computed(() =>
      fundingSupported.value && activePersonaAddress.value
        ? {
            path: '/send',
            query: {
              chainIdentifier: props.chainIdentifier,
              to: activePersonaAddress.value,
            },
          }
        : undefined,
    )

    interface SweepReview {
      slot: number
      from: string
      to: string
      valueWei: bigint
      feeWei: bigint
      transaction: Transaction
      rpcUrl: string
    }
    const sweepReview = shallowRef<SweepReview | null>(null)
    const preparingSweep = ref(false)
    const sweeping = ref(false)
    const fundingMessage = ref<{ kind: 'info' | 'error'; text: string } | null>(
      null,
    )
    const sweepReviewText = computed(() => {
      const review = sweepReview.value
      if (!review) return ''
      return t('dappBridge.sweepReviewText', {
        amount: formatWei(review.valueWei),
        to: shortHexAddress(review.to),
        fee: formatWei(review.feeWei),
      })
    })

    async function rpc<T>(
      rpcUrl: string,
      method: string,
      params: unknown[],
    ): Promise<T> {
      // Given up after RPC_TIMEOUT_MS, or at once when the panel goes.
      const request = new AbortController()
      const giveUp = () => request.abort()
      const timer = setTimeout(giveUp, RPC_TIMEOUT_MS)
      panelLifetime.signal.addEventListener('abort', giveUp)
      let response: Response
      try {
        response = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: request.signal,
        })
      } catch (error) {
        if (request.signal.aborted)
          throw new Error('The network did not answer in time.')
        throw error
      } finally {
        clearTimeout(timer)
        panelLifetime.signal.removeEventListener('abort', giveUp)
      }
      if (!response.ok)
        throw new Error(`The network did not answer (${response.status}).`)
      const body = (await response.json()) as {
        result?: T
        error?: { message?: string }
      }
      if (body.error)
        throw new Error(
          body.error.message || 'The network refused the request.',
        )
      if (body.result === undefined)
        throw new Error('The network gave no answer.')
      return body.result
    }

    async function refreshPersonaBalance(slot: number, address: string) {
      const rpcUrl = personaRpcUrl(hostRelayBaseUrl(), props.chainIdentifier)
      if (!rpcUrl) return
      const read = startBalanceRead(slot)
      const balance = BigInt(
        await rpc<string>(rpcUrl, 'eth_getBalance', [address, 'latest']),
      )
      if (!isNewestBalanceRead(slot, read)) return
      personaBalancesByIndex.value = {
        ...personaBalancesByIndex.value,
        [slot]: balance,
      }
    }

    /** Waits until `txHash` is in a block (or the wait runs out), then reads the persona's
     * balance from the chain again. */
    async function readBalanceAfterInclusion(
      rpcUrl: string,
      txHash: string,
      slot: number,
      address: string,
    ) {
      for (let attempt = 0; attempt < SWEEP_RECEIPT_POLLS; attempt += 1) {
        if (panelLifetime.signal.aborted) return
        const receipt = await rpc<unknown>(
          rpcUrl,
          'eth_getTransactionReceipt',
          [txHash],
        ).catch(() => null)
        if (receipt || panelLifetime.signal.aborted) break
        await new Promise(resolve => setTimeout(resolve, SWEEP_RECEIPT_POLL_MS))
      }
      if (panelLifetime.signal.aborted) return
      await refreshPersonaBalance(slot, address)
    }

    /** Reads the persona's balance and the fee now, and shows the exact amount to confirm. */
    async function reviewSweep() {
      fundingMessage.value = null
      sweepReview.value = null
      const slot = personaIndex.value
      const from = activePersonaAddress.value
      const rpcUrl = personaRpcUrl(hostRelayBaseUrl(), props.chainIdentifier)
      const nativeChainId = chainEntry.value?.nativeChainId
      if (!fundingSupported.value || !from || !rpcUrl || !nativeChainId) return
      preparingSweep.value = true
      try {
        const wallet = await accountSession.getWallet()
        if (wallet.chainIdentifier !== props.chainIdentifier)
          throw new Error('Your wallet is open on another network.')
        const to = (await wallet.getReceiveAddress()).raw
        const read = startBalanceRead(slot)
        const [balanceHex, nonceHex, gasPriceHex] = await Promise.all([
          rpc<string>(rpcUrl, 'eth_getBalance', [from, 'latest']),
          rpc<string>(rpcUrl, 'eth_getTransactionCount', [from, 'pending']),
          rpc<string>(rpcUrl, 'eth_gasPrice', []),
        ])
        const balance = BigInt(balanceHex)
        if (isNewestBalanceRead(slot, read))
          personaBalancesByIndex.value = {
            ...personaBalancesByIndex.value,
            [slot]: balance,
          }
        const gasLimit = 21_000n
        const maxFeePerGas = BigInt(gasPriceHex)
        // Monad charges the whole gas limit: this is the fee, not just its ceiling.
        const feeWei = gasLimit * maxFeePerGas
        if (balance <= feeWei) {
          fundingMessage.value = {
            kind: 'info',
            text:
              balance === 0n
                ? 'This persona holds nothing to sweep.'
                : `This persona holds ${formatWei(
                    balance,
                  )}, less than the network fee of ${formatWei(feeWei)}.`,
          }
          return
        }
        const valueWei = balance - feeWei
        const transaction = Transaction.from({
          type: 2,
          chainId: BigInt(nativeChainId),
          to,
          value: valueWei,
          nonce: Number(BigInt(nonceHex)),
          gasLimit,
          maxFeePerGas,
          maxPriorityFeePerGas:
            maxFeePerGas > 2_000_000_000n ? 2_000_000_000n : maxFeePerGas,
        })
        if (personaIndex.value !== slot) return
        sweepReview.value = {
          slot,
          from,
          to,
          valueWei,
          feeWei,
          transaction,
          rpcUrl,
        }
      } catch (error) {
        fundingMessage.value = {
          kind: 'error',
          text: `Could not prepare the sweep: ${
            error instanceof Error ? error.message : String(error)
          }`,
        }
      } finally {
        preparingSweep.value = false
      }
    }

    /** Signs exactly the reviewed transaction with the persona key and hands it to the network. */
    async function confirmSweep() {
      const review = sweepReview.value
      if (!review || sweeping.value) return
      sweeping.value = true
      fundingMessage.value = null
      let txHash: string | undefined
      try {
        const personas = await requirePersonaSigner()
        const transaction = review.transaction.clone()
        transaction.signature = Signature.from(
          await personas.signDigest(
            { kind: 'shared', slot: review.slot },
            transaction.unsignedHash,
          ),
        )
        if (transaction.from?.toLowerCase() !== review.from.toLowerCase())
          throw new Error('The persona key does not match this address.')
        txHash = transaction.hash ?? undefined
        await rpc<string>(review.rpcUrl, 'eth_sendRawTransaction', [
          transaction.serialized,
        ])
        sweepReview.value = null
        fundingMessage.value = {
          kind: 'info',
          text: `Sent ${formatWei(
            review.valueWei,
          )} to your wallet. Transaction ${txHash}.`,
        }
        emit('sweep-to-pool', { txHash, valueWei: review.valueWei })
        // The chain owns the balance: read it again once the sweep is in a block. Read at once,
        // it would still be the amount before the sweep, and that figure would stay on screen.
        if (txHash)
          void readBalanceAfterInclusion(
            review.rpcUrl,
            txHash,
            review.slot,
            review.from,
          ).catch(() => undefined)
      } catch (error) {
        sweepReview.value = null
        // Once handed to the network a refused answer does not prove nothing was sent.
        fundingMessage.value = {
          kind: 'error',
          text: `The sweep was not confirmed: ${
            error instanceof Error ? error.message : String(error)
          }${
            txHash
              ? ` Check the persona balance before trying again (transaction ${txHash}).`
              : ''
          }`,
        }
      } finally {
        sweeping.value = false
      }
    }

    // The selected persona's balance is read from the chain each time it is selected: a figure
    // read earlier may be out of date.
    if (showFunding) {
      watch(
        [activePersonaAddress, fundingSupported],
        ([address, supported]) => {
          const slot = personaIndex.value
          if (!address || !supported) return
          void refreshPersonaBalance(slot, address).catch(() => undefined)
        },
        { immediate: true },
      )
    }

    /** Only connections can be approved here; Frank has no signer for websites yet. */
    async function approveCurrentRequest() {
      const req = currentApproval.value
      if (!req || !isConnectApproval.value) return
      const normOrigin =
        normalizeBridgeOrigin(req.origin) || req.origin.trim().toLowerCase()
      const chosenUseBurner = useBurnerForConnect.value
      // The connect address is a custody derivation; without one there is nothing to approve.
      let chosenConnectAddr = ''
      try {
        chosenConnectAddr = chosenUseBurner
          ? await resolveSitePersonaAddress(normOrigin)
          : ((await loadSlotAddresses(0))[0] ?? '')
      } catch {
        chosenConnectAddr = ''
      }
      if (!chosenConnectAddr || currentApproval.value !== req) return
      approvals.value.shift()

      const nextBurnerIdx = chosenUseBurner
        ? Math.max(
            1,
            ...Object.values(originPersonasMap.value).map(b => b.index + 1),
          )
        : 0
      const binding: OriginPersonaBinding = {
        address: chosenConnectAddr,
        index: nextBurnerIdx,
        label: chosenUseBurner
          ? `${normOrigin} Burner #${nextBurnerIdx}`
          : 'Primary dApp Persona',
        isBurner: chosenUseBurner,
      }
      if (normOrigin) {
        originPersonasMap.value = {
          ...originPersonasMap.value,
          [normOrigin]: binding,
        }
      }
    }

    async function rejectCurrentRequest() {
      const req = currentApproval.value
      if (!req) return
      approvals.value.shift()
      emit('reject-request', {
        request: req,
      })
    }

    return {
      accountSyncWebOrigin: ACCOUNT_SYNC_WEB_ORIGIN,
      accountSyncAvailable: isAccountSyncAvailable(),
      ui,
      plugIcon,
      selectedExtensionTarget,
      selectedExtensionInfo,
      allExtensionTargets,
      selectExtensionTarget,
      personaIndex,
      personaOptionItems,
      useBurnerForConnect,
      announceMode,
      announceModeBadgeLabel,
      announceModeBadgeColor,
      connectedSiteItems,
      isExtensionRuntime,
      hasBundledExtensionDownloads,
      runtimeBadgeLabel,
      activeDerivationPath,
      activePersonaAddress,
      personaTitleText,
      formattedPersonaBalance,
      formattedWalletBalance,
      currentApproval,
      isConnectApproval,
      previewConnectAddress,
      dappRequestsWaiting,
      dappRequestsWaitingText,
      connectAddressSharedCaption,
      approvalMethodSummary,
      setConnectBurnerMode,
      setAnnounceMode,
      disconnectOrigin,
      selectPersona,
      onPersonaDropdownChange,
      createBurnerPersona,
      showFunding,
      fundingSupported,
      topUpRoute,
      sweepReview,
      sweepReviewText,
      preparingSweep,
      sweeping,
      fundingMessage,
      reviewSweep,
      confirmSweep,
      approveCurrentRequest,
      rejectCurrentRequest,
    }
  },
})
</script>

<style scoped>
/* The page that places this panel owns its outer gutter, as it does for its other cards, so the
 * cards here line up with theirs. No card may be wider than the panel: a flex item is at least
 * as wide as its longest unbreakable content by default, and a 42-character address or a row of
 * download buttons would otherwise push it past a phone's right edge. */
.dapp-bridge-panel {
  gap: 16px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
}
.dapp-bridge-header {
  flex-wrap: wrap;
  gap: 8px;
}
.dapp-runtime-badge {
  margin-bottom: 4px;
}
.dapp-persona-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-start;
}
.dapp-section-separator {
  margin: 16px 0 12px;
}
.dapp-connected-sites-title {
  margin-bottom: 6px;
}
.dapp-bridge-panel > * {
  min-width: 0;
  max-width: 100%;
}
.dapp-bridge-panel .text-mono {
  overflow-wrap: anywhere;
}
.dapp-bridge-panel :deep(.ui-btn) {
  max-width: 100%;
}
.dapp-bridge-panel :deep(.ui-btn__label) {
  white-space: normal;
}
.dapp-muted {
  color: var(--q-color-text-secondary);
}
.dapp-persona-dropdown {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(128, 128, 128, 0.35);
  background: rgba(128, 128, 128, 0.08);
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.dapp-connect-persona-box,
.dapp-connected-site-row {
  border: 1px solid rgba(128, 128, 128, 0.25);
  background: rgba(128, 128, 128, 0.05);
}
</style>
