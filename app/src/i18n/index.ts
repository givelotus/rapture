import { getActivePinia } from 'pinia'
import enUS from './en-us'
import frFR from './fr-fr'

const defaultLocale = 'en-us'

const messages = {
  'en-us': enUS,
  'fr-fr': frFR,
}

const translatedLocaleOptions = [
  { value: 'en-us', label: 'English' },
  { value: 'fr-fr', label: 'Français' },
]

export function translateMessage(key: string, locale?: string): string {
  let targetLocale = locale
  if (!targetLocale) {
    try {
      const pinia = getActivePinia()
      if (pinia?.state?.value?.appearance?.locale) {
        targetLocale = pinia.state.value.appearance.locale as string
      }
    } catch {
      targetLocale = defaultLocale
    }
  }
  const normalized =
    targetLocale && targetLocale.toLowerCase().startsWith('fr')
      ? 'fr-fr'
      : 'en-us'
  const dict =
    (messages as Record<string, unknown>)[normalized] || messages[defaultLocale]
  const val = key
    .split('.')
    .reduce<unknown>(
      (acc, part) => (acc as Record<string, unknown>)?.[part],
      dict,
    )
  return typeof val === 'string' ? val : key
}

export { messages, defaultLocale, translatedLocaleOptions as localeOptions }
