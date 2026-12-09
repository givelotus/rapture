import { applyLocale } from './apply-locale'
import { i18n } from '../boot/i18n'
import { messages, defaultLocale } from '../i18n'

let previousLocale: string
beforeEach(() => {
  previousLocale = i18n.global.locale
})
afterEach(() => {
  i18n.global.locale = previousLocale
})

describe('applyLocale', () => {
  it('synchronously sets vue-i18n locale for every known locale', () => {
    for (const locale of ['en-us', 'fr-fr'] as const) {
      let setLocaleCalledWith: string | undefined

      const result = applyLocale({
        setI18nLocale: value => {
          setLocaleCalledWith = value
        },
        locale,
      })

      expect(i18n.mode).toBe('legacy')
      expect(i18n.global.locale).toBe(locale)
      expect(i18n.global.t('startupFailure.title')).toBe(
        messages[locale].startupFailure.title,
      )
      expect(setLocaleCalledWith).toBe(locale)
      expect(result).toBeUndefined()
    }
  })

  it('falls back to the default locale messages for an unrecognized locale', () => {
    const result = applyLocale({
      setI18nLocale: () => undefined,
      locale: 'xx-xx',
    })

    expect(result).toBeUndefined()
    expect(i18n.global.locale).toBe('xx-xx')
    expect(i18n.global.t('startupFailure.title')).toBe(
      messages[defaultLocale].startupFailure.title,
    )
  })

  it('safely handles setI18nLocale throwing (e.g. this.$i18n is undefined)', () => {
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)

    expect(() => {
      applyLocale({
        setI18nLocale: () => {
          throw new TypeError(
            "undefined is not an object (evaluating 'this.$i18n.locale = value')",
          )
        },
        locale: 'fr-fr',
      })
    }).not.toThrow()

    expect(i18n.global.locale).toBe('fr-fr')
    warnSpy.mockRestore()
  })

  it('works when setI18nLocale is omitted', () => {
    expect(() => {
      applyLocale({
        locale: 'en-us',
      })
    }).not.toThrow()

    expect(i18n.global.locale).toBe('en-us')
  })
})
