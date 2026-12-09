/**
 * Applies a committed locale to vue-i18n's global locale state (and the document `lang` attribute
 * when running in a browser). Takes an optional plain setter callback (not a ref directly) so it
 * works the same from a Composition-API ref (`v => (i18nLocale.value = v)`) and from Options-API's
 * `this.$i18n.locale` property (`v => (this.$i18n.locale = v)`).
 */
import { i18n } from 'src/boot/i18n'

export function applyLocale(params: {
  /** @deprecated Retained as optional no-op for callers not yet migrated off `$q`. */
  $q?: unknown
  setI18nLocale?: (locale: string) => void
  locale: string
}): void {
  try {
    if (params.setI18nLocale) {
      params.setI18nLocale(params.locale)
    }
  } catch (error) {
    console.warn('[applyLocale] setI18nLocale callback failed:', error)
  }

  try {
    i18n.global.locale = params.locale
  } catch (error) {
    console.warn('[applyLocale] i18n.global.locale sync failed:', error)
  }

  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = params.locale
    }
  } catch (error) {
    console.warn(
      '[applyLocale] document.documentElement.lang sync failed:',
      error,
    )
  }
}
