import {
  getChainRegistryEntry,
  getCustomRelayBaseUrl,
  setCustomRelayBaseUrl,
} from '@frank/wallet/chain'
import { getRelayClient } from '../composables/useRelayClient'
import { messages } from '../i18n'
import {
  listIdentityProfiles,
  upsertIdentityProfiles,
  type IdentityProfile,
} from '../accounts/identity-profiles'
import { useAppearanceStore } from '../stores/appearance'
import { useContactStore } from '../stores/contacts'
import { ETHEREUM_ADDRESS_REGEX, useSettingsStore } from '../stores/settings'
import { isColorScheme, schemeIsDark, type ColorScheme } from './color-scheme'
import { VALID_UI_SCALES, type UiScaleSetting } from './mobile-viewport-scale'
import { applyTheme, SIGNET_THEMES, type ThemeChoice } from './theme'

export const SYNC_BUNDLE_VERSION = 2
export const MAX_MUTED_CONTACTS = 100
export const MAX_SYNC_IDENTITY_PROFILES = 64

export interface PortableAppearanceSettings {
  colorScheme?: ColorScheme
  theme?: ThemeChoice
  locale?: string
  uiScale?: UiScaleSetting
}

export interface PortablePrivacySettings {
  notificationFeeThresholdAvu?: number
  allowContactNotificationBypass?: boolean
  emailGatewayOverride?: { address: string } | null
  /** Bounded list of contact addresses with notifications muted (`notify: false`). */
  mutedContacts?: string[]
}

/**
 * Portable, non-custodial user preferences safe to transfer during cross-device
 * pairing. Wallet spend inventories, UTXO/nonce caches, and operation journals
 * are NEVER included (wallets derive deterministically and reconcile fresh).
 */
export interface PortableSyncSettings {
  customRelayBaseUrl?: string
  chainIdentifier?: string
  profileHandle?: string
  appearance?: PortableAppearanceSettings
  privacy?: PortablePrivacySettings
}

export interface AccountSyncBundle extends Record<string, unknown> {
  version: number
  exportedAtMs: number
  accountAddress: string
  displayName: string
  backupShares: string[]
  customRelayBaseUrl?: string
  settings?: PortableSyncSettings
  /** Optional list of non-secret identity slot profiles derived from the same master seed. */
  identityProfiles?: IdentityProfile[]
}

function isValidThemeChoice(value: unknown): value is ThemeChoice {
  return (
    typeof value === 'string' &&
    (value === 'brand' ||
      Object.prototype.hasOwnProperty.call(SIGNET_THEMES, value))
  )
}

function isValidLocale(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(messages, value)
  )
}

function isValidUiScale(value: unknown): value is UiScaleSetting {
  return (VALID_UI_SCALES as readonly unknown[]).includes(value)
}

/**
 * Validates an HTTP(S) relay base URL. Rejects credentials, non-HTTP(S) schemes,
 * and malformed URLs.
 */
export function sanitizeRelayBaseUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 512) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined
    }
    if (parsed.username || parsed.password) {
      return undefined
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

/**
 * Validates a canonical protocol chain identifier strictly against the shared
 * chain registry. Unknown or alias values are rejected (never defaulted).
 */
export function sanitizeCanonicalChainIdentifier(
  value: unknown,
): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  try {
    const entry = getChainRegistryEntry(trimmed)
    if (!entry || entry.id !== trimmed) return undefined
    return entry.id
  } catch {
    return undefined
  }
}

/**
 * Strictly validates and sanitizes portable settings from an incoming sync
 * bundle. Unknown keys, wallet-inventory fields, and malformed values are
 * silently stripped so receiving devices never apply corrupt preferences.
 */
export function sanitizePortableSyncSettings(
  raw: unknown,
  topLevelRelayUrl?: unknown,
): PortableSyncSettings {
  const result: PortableSyncSettings = {}
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}

  const relayUrl =
    sanitizeRelayBaseUrl(obj.customRelayBaseUrl) ??
    sanitizeRelayBaseUrl(topLevelRelayUrl)
  if (relayUrl) {
    result.customRelayBaseUrl = relayUrl
  }

  const chainId = sanitizeCanonicalChainIdentifier(obj.chainIdentifier)
  if (chainId) {
    result.chainIdentifier = chainId
  }

  if (
    typeof obj.profileHandle === 'string' &&
    /^[a-zA-Z0-9_.-]{1,64}$/.test(obj.profileHandle.trim())
  ) {
    result.profileHandle = obj.profileHandle.trim()
  }

  if (
    obj.appearance &&
    typeof obj.appearance === 'object' &&
    !Array.isArray(obj.appearance)
  ) {
    const rawApp = obj.appearance as Record<string, unknown>
    const appearance: PortableAppearanceSettings = {}
    if (isColorScheme(rawApp.colorScheme)) {
      appearance.colorScheme = rawApp.colorScheme
    }
    if (isValidThemeChoice(rawApp.theme)) {
      appearance.theme = rawApp.theme
    }
    if (isValidLocale(rawApp.locale)) {
      appearance.locale = rawApp.locale
    }
    if (isValidUiScale(rawApp.uiScale)) {
      appearance.uiScale = rawApp.uiScale
    }
    if (Object.keys(appearance).length > 0) {
      result.appearance = appearance
    }
  }

  if (
    obj.privacy &&
    typeof obj.privacy === 'object' &&
    !Array.isArray(obj.privacy)
  ) {
    const rawPrivacy = obj.privacy as Record<string, unknown>
    const privacy: PortablePrivacySettings = {}
    if (
      typeof rawPrivacy.notificationFeeThresholdAvu === 'number' &&
      Number.isFinite(rawPrivacy.notificationFeeThresholdAvu) &&
      rawPrivacy.notificationFeeThresholdAvu >= 0
    ) {
      privacy.notificationFeeThresholdAvu =
        rawPrivacy.notificationFeeThresholdAvu
    }
    if (typeof rawPrivacy.allowContactNotificationBypass === 'boolean') {
      privacy.allowContactNotificationBypass =
        rawPrivacy.allowContactNotificationBypass
    }
    if (rawPrivacy.emailGatewayOverride === null) {
      privacy.emailGatewayOverride = null
    } else if (
      rawPrivacy.emailGatewayOverride &&
      typeof rawPrivacy.emailGatewayOverride === 'object' &&
      !Array.isArray(rawPrivacy.emailGatewayOverride)
    ) {
      const gw = rawPrivacy.emailGatewayOverride as Record<string, unknown>
      if (
        !('chainIdentifier' in gw) &&
        typeof gw.address === 'string' &&
        ETHEREUM_ADDRESS_REGEX.test(gw.address)
      ) {
        privacy.emailGatewayOverride = { address: gw.address }
      }
    }
    if (Array.isArray(rawPrivacy.mutedContacts)) {
      const seen = new Set<string>()
      const muted: string[] = []
      for (const entry of rawPrivacy.mutedContacts) {
        if (muted.length >= MAX_MUTED_CONTACTS) break
        if (typeof entry !== 'string') continue
        const trimmed = entry.trim()
        if (
          trimmed.length > 0 &&
          trimmed.length <= 128 &&
          /^[a-zA-Z0-9:_-]+$/.test(trimmed) &&
          !seen.has(trimmed)
        ) {
          seen.add(trimmed)
          muted.push(trimmed)
        }
      }
      if (muted.length > 0) {
        privacy.mutedContacts = muted
      }
    }
    if (Object.keys(privacy).length > 0) {
      result.privacy = privacy
    }
  }

  return result
}

/**
 * Collects safe, portable user preferences from the current device for
 * inclusion in an encrypted account sync bundle.
 */
export function collectPortableSyncSettings(): PortableSyncSettings {
  const raw: Record<string, unknown> = {}

  try {
    const customRelay = getCustomRelayBaseUrl?.()
    if (customRelay) raw.customRelayBaseUrl = customRelay
  } catch {
    // Ignore when chain module is partially mocked in unit tests
  }

  try {
    const chainId = getRelayClient()?.chainIdentifier
    if (chainId) raw.chainIdentifier = chainId
  } catch {
    // Ignore when chain module is partially mocked in unit tests
  }

  try {
    const appearance = useAppearanceStore()
    raw.appearance = {
      colorScheme: appearance.colorScheme,
      theme: appearance.theme,
      locale: appearance.locale,
      uiScale: appearance.uiScale,
    }
  } catch {
    // Pinia may not be active in standalone unit tests
  }

  try {
    const settings = useSettingsStore()
    const mutedContacts: string[] = []
    try {
      const contactStore = useContactStore()
      for (const [addr, contact] of Object.entries(
        contactStore.contacts ?? {},
      )) {
        if (mutedContacts.length >= MAX_MUTED_CONTACTS) break
        if (contact && contact.notify === false && addr) {
          mutedContacts.push(addr)
        }
      }
    } catch {
      // Ignore if contacts store is unavailable
    }
    raw.privacy = {
      notificationFeeThresholdAvu: settings.notificationFeeThresholdAvu,
      allowContactNotificationBypass: settings.allowContactNotificationBypass,
      emailGatewayOverride: settings.emailGatewayOverride
        ? { address: settings.emailGatewayOverride.address }
        : null,
      ...(mutedContacts.length > 0 ? { mutedContacts } : {}),
    }
  } catch {
    // Pinia may not be active in standalone unit tests
  }

  return sanitizePortableSyncSettings(raw)
}

/**
 * Strictly validates and sanitizes a list of non-secret identity profiles from
 * an incoming pairing payload. Invalid entries, unsafe relay URLs, and duplicate
 * slots are silently dropped.
 */
export function sanitizeIdentityProfiles(raw: unknown): IdentityProfile[] {
  if (!Array.isArray(raw)) return []
  const seenSlots = new Set<number>()
  const seenIds = new Set<string>()
  const result: IdentityProfile[] = []
  for (const entry of raw) {
    if (result.length >= MAX_SYNC_IDENTITY_PROFILES) break
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    if (
      typeof obj.id !== 'string' ||
      obj.id.trim().length === 0 ||
      obj.id.trim().length > 64 ||
      typeof obj.slotIndex !== 'number' ||
      !Number.isSafeInteger(obj.slotIndex) ||
      obj.slotIndex < 0 ||
      obj.slotIndex > 0x7fffffff ||
      typeof obj.label !== 'string' ||
      obj.label.trim().length === 0 ||
      obj.label.trim().length > 120 ||
      (obj.networkMode !== 'mainnet' && obj.networkMode !== 'testnet') ||
      typeof obj.createdAt !== 'number' ||
      !Number.isFinite(obj.createdAt)
    ) {
      continue
    }
    const id = obj.id.trim()
    if (seenSlots.has(obj.slotIndex) || seenIds.has(id)) continue
    const relayUrl =
      obj.relayUrl !== undefined
        ? sanitizeRelayBaseUrl(obj.relayUrl)
        : undefined
    seenSlots.add(obj.slotIndex)
    seenIds.add(id)
    result.push({
      id,
      slotIndex: obj.slotIndex,
      label: obj.label.trim(),
      networkMode: obj.slotIndex === 0 ? 'mainnet' : obj.networkMode,
      ...(relayUrl !== undefined ? { relayUrl } : {}),
      createdAt: obj.createdAt,
    })
  }
  return result
}

/**
 * Builds an encrypted-ready account sync bundle containing the account root
 * shares, display name, sanitized portable settings, and non-secret identity profiles.
 */
export function buildAccountSyncBundle(input: {
  accountAddress: string
  displayName: string
  backupShares: string[]
  settings?: PortableSyncSettings
  identityProfiles?: readonly IdentityProfile[]
  exportedAtMs?: number
}): AccountSyncBundle {
  const settings = input.settings ?? collectPortableSyncSettings()
  let rawProfiles = input.identityProfiles
  if (rawProfiles === undefined) {
    try {
      rawProfiles = listIdentityProfiles()
    } catch {
      rawProfiles = undefined
    }
  }
  const identityProfiles = sanitizeIdentityProfiles(rawProfiles)
  const bundle: AccountSyncBundle = {
    version: SYNC_BUNDLE_VERSION,
    exportedAtMs: input.exportedAtMs ?? Date.now(),
    accountAddress: input.accountAddress,
    displayName: input.displayName,
    backupShares: input.backupShares,
  }
  if (settings.customRelayBaseUrl) {
    bundle.customRelayBaseUrl = settings.customRelayBaseUrl
  }
  if (Object.keys(settings).length > 0) {
    bundle.settings = settings
  }
  if (identityProfiles.length > 0) {
    bundle.identityProfiles = identityProfiles
  }
  return bundle
}

/**
 * Validates and applies portable settings from a received sync bundle onto
 * this device's stores. Returns the sanitized settings object that was applied.
 */
export function applyPortableSyncSettings(
  bundle: Record<string, unknown> | null | undefined,
  options: { applyThemeDom?: boolean } = {},
): PortableSyncSettings {
  if (!bundle || typeof bundle !== 'object') return {}
  const sanitized = sanitizePortableSyncSettings(
    bundle.settings,
    bundle.customRelayBaseUrl,
  )

  if (sanitized.customRelayBaseUrl) {
    try {
      setCustomRelayBaseUrl(sanitized.customRelayBaseUrl)
    } catch {
      // Ignore if mocked or unavailable
    }
  }

  if (sanitized.appearance) {
    try {
      const appearance = useAppearanceStore()
      if (sanitized.appearance.colorScheme !== undefined) {
        appearance.setColorScheme(sanitized.appearance.colorScheme)
      }
      if (sanitized.appearance.theme !== undefined) {
        appearance.setTheme(sanitized.appearance.theme)
      }
      if (sanitized.appearance.locale !== undefined) {
        appearance.locale = sanitized.appearance.locale
      }
      if (sanitized.appearance.uiScale !== undefined) {
        appearance.setUiScale(sanitized.appearance.uiScale)
      }
      if (options.applyThemeDom !== false) {
        applyTheme(appearance.theme, schemeIsDark(appearance.colorScheme))
      }
    } catch {
      // Ignore in standalone test environments without Pinia
    }
  }

  if (sanitized.privacy) {
    try {
      const settings = useSettingsStore()
      if (sanitized.privacy.notificationFeeThresholdAvu !== undefined) {
        settings.setNotificationFeeThresholdAvu(
          sanitized.privacy.notificationFeeThresholdAvu,
        )
      }
      if (sanitized.privacy.allowContactNotificationBypass !== undefined) {
        settings.setAllowContactNotificationBypass(
          sanitized.privacy.allowContactNotificationBypass,
        )
      }
      if (sanitized.privacy.emailGatewayOverride !== undefined) {
        settings.emailGatewayOverride = sanitized.privacy.emailGatewayOverride
      }
      if (sanitized.privacy.mutedContacts?.length) {
        try {
          const contactStore = useContactStore()
          for (const addr of sanitized.privacy.mutedContacts) {
            if (contactStore.contacts?.[addr]) {
              contactStore.setNotify({ address: addr, value: false })
            }
          }
        } catch {
          // Ignore if contacts store is unavailable
        }
      }
    } catch {
      // Ignore in standalone test environments without Pinia
    }
  }

  if (bundle.identityProfiles !== undefined) {
    const sanitizedProfiles = sanitizeIdentityProfiles(bundle.identityProfiles)
    if (sanitizedProfiles.length > 0) {
      try {
        upsertIdentityProfiles(sanitizedProfiles)
      } catch {
        // Ignore if storage is unavailable
      }
    }
  }

  return sanitized
}
