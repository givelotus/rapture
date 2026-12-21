import { readViteEnv } from '@frank/wallet/chain/vite-env'
import rawBrands from '../../config/brands.json'
import type { ColorScheme } from '../utils/color-scheme'
import type { ThemePalette } from '../utils/theme'

export interface AppBrandProfile {
  readonly id: string
  readonly productName: string
  readonly shortName: string
  readonly description: string
  readonly appId: string
  readonly themeColor: string
  readonly backgroundColor: string
  readonly heroLogo: string
  readonly sidebarLogo: string
  readonly wordmark?: string
  readonly defaultColorScheme?: ColorScheme
  readonly lightArtwork?: {
    readonly icon: string
    readonly wordmark: string
  }
  readonly pwaId?: string
  readonly accountSyncOrigin?: string
  readonly defaultMailDomain?: string
  readonly defaultRelayUrl?: string
  readonly docsUrl?: string
  readonly geckoId?: string
  readonly safariAppName?: string
  readonly safariBundleIdentifier?: string
  readonly palette?: ThemePalette
  readonly publicIcons: Readonly<Record<string, string>>
}

export const BUILTIN_BRANDS: Readonly<Record<string, AppBrandProfile>> =
  rawBrands as Readonly<Record<string, AppBrandProfile>>

function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function readEnvValue(
  key: string,
  env?: Record<string, string | undefined>,
): string | undefined {
  if (env && key in env) {
    return env[key]
  }
  const viteVal = readViteEnv(key)
  if (typeof viteVal === 'string' && viteVal) {
    return viteVal
  }
  if (typeof process !== 'undefined' && process.env && process.env[key]) {
    return process.env[key]
  }
  return undefined
}

export function resolveAppBrand(
  env?: Record<string, string | undefined>,
): AppBrandProfile {
  const rawBrand = (
    readEnvValue('APP_BRAND', env) ||
    readEnvValue('QCLI_APP_BRAND', env) ||
    'frank'
  ).trim()

  const normalizedId =
    rawBrand
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'frank'

  const defaultFrank = BUILTIN_BRANDS.frank!
  const base: AppBrandProfile = BUILTIN_BRANDS[normalizedId] ?? {
    id: normalizedId,
    productName: titleCaseSlug(rawBrand),
    shortName: titleCaseSlug(rawBrand),
    description: defaultFrank.description,
    appId: `org.cashweb.${normalizedId.replace(/-/g, '')}`,
    themeColor: defaultFrank.themeColor,
    backgroundColor: defaultFrank.backgroundColor,
    heroLogo: defaultFrank.heroLogo,
    sidebarLogo: defaultFrank.sidebarLogo,
    publicIcons: defaultFrank.publicIcons,
  }

  const customName = (
    readEnvValue('APP_BRAND_NAME', env) ||
    readEnvValue('QCLI_APP_BRAND_NAME', env) ||
    ''
  ).trim()
  const productName = customName || base.productName
  const shortName =
    (readEnvValue('APP_BRAND_SHORT_NAME', env) || '').trim() ||
    customName ||
    base.shortName
  const description =
    (readEnvValue('APP_BRAND_DESCRIPTION', env) || '').trim() ||
    base.description
  const appId = (readEnvValue('APP_BRAND_ID', env) || '').trim() || base.appId
  const geckoId =
    (readEnvValue('APP_BRAND_GECKO_ID', env) || '').trim() || base.geckoId
  const docsUrl =
    (readEnvValue('APP_BRAND_DOCS_URL', env) || '').trim() || base.docsUrl
  const defaultMailDomain =
    (
      readEnvValue('APP_BRAND_MAIL_DOMAIN', env) ||
      readEnvValue('QCLI_APP_BRAND_MAIL_DOMAIN', env) ||
      ''
    ).trim() || base.defaultMailDomain
  const defaultRelayUrl =
    (
      readEnvValue('APP_BRAND_RELAY_URL', env) ||
      readEnvValue('QCLI_APP_BRAND_RELAY_URL', env) ||
      ''
    ).trim() || base.defaultRelayUrl
  const themeColor =
    (readEnvValue('APP_BRAND_THEME_COLOR', env) || '').trim() || base.themeColor
  const backgroundColor =
    (readEnvValue('APP_BRAND_BACKGROUND_COLOR', env) || '').trim() ||
    base.backgroundColor
  const heroLogo =
    (readEnvValue('APP_BRAND_HERO_LOGO', env) || '').trim() || base.heroLogo
  const sidebarLogo =
    (readEnvValue('APP_BRAND_SIDEBAR_LOGO', env) || '').trim() ||
    base.sidebarLogo

  return {
    id: base.id,
    productName,
    shortName,
    description,
    appId,
    themeColor,
    backgroundColor,
    heroLogo,
    sidebarLogo,
    publicIcons: base.publicIcons ?? {},
    ...(base.palette ? { palette: base.palette } : {}),
    ...(base.wordmark ? { wordmark: base.wordmark } : {}),
    ...(base.defaultColorScheme
      ? { defaultColorScheme: base.defaultColorScheme }
      : {}),
    ...(base.lightArtwork ? { lightArtwork: base.lightArtwork } : {}),
    ...(base.pwaId ? { pwaId: base.pwaId } : {}),
    ...(base.accountSyncOrigin
      ? { accountSyncOrigin: base.accountSyncOrigin }
      : {}),
    ...(defaultMailDomain ? { defaultMailDomain } : {}),
    ...(defaultRelayUrl ? { defaultRelayUrl } : {}),
    ...(docsUrl ? { docsUrl } : {}),
    ...(geckoId ? { geckoId } : {}),
    ...(base.safariAppName ? { safariAppName: base.safariAppName } : {}),
    ...(base.safariBundleIdentifier
      ? { safariBundleIdentifier: base.safariBundleIdentifier }
      : {}),
  }
}

export const DEFAULT_DOCS_URL = 'https://rapture.im/docs/'
export const DEFAULT_MAIL_DOMAIN = 'rapture.im'
export const DEFAULT_RELAY_URL = 'https://relay.rapture.im'

export function getActiveBrand(): AppBrandProfile {
  return resolveAppBrand()
}

export function getBrandDocsUrl(
  brand: Pick<AppBrandProfile, 'docsUrl'> = getActiveBrand(),
): string {
  const raw = brand.docsUrl?.trim() || DEFAULT_DOCS_URL
  return raw.endsWith('/') ? raw : `${raw}/`
}

export function getBrandMailDomain(
  brand: Pick<AppBrandProfile, 'defaultMailDomain'> = getActiveBrand(),
): string {
  return brand.defaultMailDomain?.trim().toLowerCase() || DEFAULT_MAIL_DOMAIN
}

export function getBrandRelayUrl(
  brand: Pick<AppBrandProfile, 'defaultRelayUrl'> = getActiveBrand(),
): string {
  const raw = brand.defaultRelayUrl?.trim() || DEFAULT_RELAY_URL
  return raw.replace(/\/+$/, '')
}

/**
 * Recursively substitutes the default product name ("Frank") in locale
 * message dictionaries with the active brand's `productName`.
 * When `productName === 'Frank'`, returns the input dictionary untouched.
 */
export function applyBrandToLocaleMessages<T>(
  messages: T,
  productName = getActiveBrand().productName,
): T {
  if (!productName || productName === 'Frank') {
    return messages
  }
  if (typeof messages === 'string') {
    return messages.replace(/\bFrank\b/g, productName) as unknown as T
  }
  if (Array.isArray(messages)) {
    return messages.map(item =>
      applyBrandToLocaleMessages(item, productName),
    ) as unknown as T
  }
  if (messages && typeof messages === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(
      messages as Record<string, unknown>,
    )) {
      out[key] = applyBrandToLocaleMessages(value, productName)
    }
    return out as T
  }
  return messages
}
