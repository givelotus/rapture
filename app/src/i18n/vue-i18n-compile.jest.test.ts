import { createI18n } from 'vue-i18n'
import enUS from './en-us'
import frFR from './fr-fr'

const messages = {
  'en-us': enUS,
  'fr-fr': frFR,
}

function collectKeys(
  obj: Record<string, unknown>,
  prefix = '',
): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = []
  for (const [k, v] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      entries.push({ key: fullKey, value: v })
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectKeys(v as Record<string, unknown>, fullKey))
    }
  }
  return entries
}

describe('vue-i18n message compilation', () => {
  for (const [locale, localeMessages] of Object.entries(messages)) {
    it(`compiles every ${locale} message without vue-i18n syntax errors`, () => {
      const i18n = createI18n({
        legacy: false,
        locale,
        fallbackLocale: locale,
        messages: { [locale]: localeMessages },
        missingWarn: false,
        fallbackWarn: false,
      })

      const failures: string[] = []
      const entries = collectKeys(localeMessages as Record<string, unknown>)
      expect(entries.length).toBeGreaterThan(100)

      for (const { key, value } of entries) {
        try {
          const rendered = i18n.global.t(key, {
            handle: 'alice',
            count: 2,
            date: 'today',
            amount: '10',
            unit: 'XPI',
            url: 'https://relay.rapture.im',
            shares: '1, 2',
            n: 2,
          })
          if (typeof rendered !== 'string') {
            failures.push(`${key}: non-string result`)
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          failures.push(`${key} (${JSON.stringify(value)}): ${msg}`)
        }
      }

      expect(failures).toEqual([])
    })
  }
})
