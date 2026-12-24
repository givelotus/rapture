/**
 * @jest-environment jsdom
 */
import {
  applyTheme,
  DEFAULT_SIGNET_THEME,
  getDefaultTheme,
  getThemeOptions,
  SIGNET_THEMES,
  SignetStone,
} from './theme'
import lightIcon from '@brand-light-icon.png'

jest.mock('@brand-light-icon.png', () => ({
  __esModule: true,
  default: '/assets/crest-light.unit-test.png',
}))

describe('Signet Stone Themes', () => {
  beforeEach(() => {
    document.body.removeAttribute('data-signet-theme')
    document.body.removeAttribute('style')
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('style')
  })

  it('defaults to carnelian with elevated headers instead of primary fill', () => {
    expect(DEFAULT_SIGNET_THEME).toBe('carnelian')
    expect(SIGNET_THEMES.carnelian.primary).toBe('#c8431e')
    expect(SIGNET_THEMES.carnelian.dark.messageSent).toBe('#b23b1a')
    expect(SIGNET_THEMES.carnelian.light.messageSent).toBe('#b23b1a')

    applyTheme('carnelian', true)
    expect(document.body.style.getPropertyValue('--q-color-bg-header')).toBe(
      SIGNET_THEMES.carnelian.dark.messageReceived,
    )
    expect(
      document.body.style.getPropertyValue('--q-color-bg-header'),
    ).not.toBe(SIGNET_THEMES.carnelian.primary)
    expect(document.body.style.getPropertyValue('--q-color-header-text')).toBe(
      SIGNET_THEMES.carnelian.dark.text,
    )

    applyTheme('carnelian', false)
    expect(document.body.style.getPropertyValue('--q-color-bg-header')).toBe(
      '#ffffff',
    )
    expect(document.body.style.getPropertyValue('--q-color-header-text')).toBe(
      SIGNET_THEMES.carnelian.light.text,
    )
  })

  it('updates the themed favicon when the resolved mode changes', () => {
    const favicon = document.createElement('link')
    favicon.id = 'brand-mode-favicon'
    favicon.rel = 'icon'
    favicon.dataset.darkHref = 'icons/favicon-32x32.png'
    document.head.append(favicon)
    try {
      applyTheme('carnelian', true)
      expect(favicon.getAttribute('href')).toBe(favicon.dataset.darkHref)
      applyTheme('carnelian', false)
      expect(favicon.getAttribute('href')).toBe(lightIcon)
      applyTheme('carnelian', true)
      expect(favicon.getAttribute('href')).toBe(favicon.dataset.darkHref)
    } finally {
      favicon.remove()
    }
  })

  it('defines all 5 classical stones plus classic', () => {
    const expected: SignetStone[] = [
      'carnelian',
      'lapis',
      'bloodstone',
      'onyx',
      'sardonyx',
      'classic',
    ]
    for (const key of expected) {
      expect(SIGNET_THEMES[key]).toBeDefined()
      expect(SIGNET_THEMES[key].primary).toBeTruthy()
      expect(SIGNET_THEMES[key].dark.background).toBeTruthy()
      expect(SIGNET_THEMES[key].light.background).toBeTruthy()
    }
  })

  it('applies a brand palette in both modes and respects a selected theme', () => {
    const savedBrand = process.env.APP_BRAND
    process.env.APP_BRAND = 'rapture'
    try {
      expect(getDefaultTheme()).toBe('brand')
      expect(getThemeOptions().map(option => option.id)).toContain('carnelian')
      applyTheme()
      expect(document.body.dataset.signetTheme).toBe('brand')
      expect(document.body.style.getPropertyValue('--q-color-background')).toBe(
        '#FAF7FA',
      )
      expect(document.body.style.getPropertyValue('--q-primary')).toBe(
        '#C93B7C',
      )
      expect(
        document.body.style.getPropertyValue('--q-theme-header-text'),
      ).toBe('#18141E')
      applyTheme('brand', true)
      expect(document.body.style.getPropertyValue('--q-color-background')).toBe(
        '#0B0E14',
      )
      expect(
        document.body.style.getPropertyValue('--q-theme-header-text'),
      ).toBe('#F8FAFC')
      expect(
        document.body.style.getPropertyValue('--q-theme-primary-text'),
      ).toBe('#F472B6')
      applyTheme('brand', false)
      expect(
        document.body.style.getPropertyValue('--q-theme-header-text'),
      ).toBe('#18141E')
      applyTheme('carnelian', true)
      expect(document.body.dataset.signetTheme).toBe('carnelian')
      expect(document.body.style.getPropertyValue('--q-primary')).toBe(
        '#c8431e',
      )
    } finally {
      if (savedBrand === undefined) delete process.env.APP_BRAND
      else process.env.APP_BRAND = savedBrand
    }
  })

  it('applies theme attributes and custom properties to document.body and documentElement', () => {
    applyTheme('lapis', true)
    expect(document.body.getAttribute('data-signet-theme')).toBe('lapis')
    expect(document.body.style.getPropertyValue('--q-primary')).toBe(
      SIGNET_THEMES.lapis.primary,
    )
    expect(document.body.style.getPropertyValue('--q-secondary')).toBe(
      SIGNET_THEMES.lapis.secondary,
    )
    expect(document.body.style.getPropertyValue('--q-accent')).toBe(
      SIGNET_THEMES.lapis.accent,
    )
    expect(document.documentElement.style.getPropertyValue('--q-primary')).toBe(
      SIGNET_THEMES.lapis.primary,
    )
    expect(
      document.documentElement.style.getPropertyValue('--q-secondary'),
    ).toBe(SIGNET_THEMES.lapis.secondary)
    expect(document.documentElement.style.getPropertyValue('--q-accent')).toBe(
      SIGNET_THEMES.lapis.accent,
    )
    expect(document.body.style.getPropertyValue('--q-color-background')).toBe(
      SIGNET_THEMES.lapis.dark.background,
    )
    expect(document.body.style.getPropertyValue('--q-message-color-sent')).toBe(
      SIGNET_THEMES.lapis.dark.messageSent,
    )
  })

  it('updates primary and secondary variables when changing stones', () => {
    applyTheme('bloodstone', false)
    expect(document.body.style.getPropertyValue('--q-primary')).toBe(
      SIGNET_THEMES.bloodstone.primary,
    )
    expect(document.body.style.getPropertyValue('--q-secondary')).toBe(
      SIGNET_THEMES.bloodstone.secondary,
    )

    applyTheme('onyx', false)
    expect(document.body.style.getPropertyValue('--q-primary')).toBe(
      SIGNET_THEMES.onyx.primary,
    )
    expect(document.body.style.getPropertyValue('--q-secondary')).toBe(
      SIGNET_THEMES.onyx.secondary,
    )
  })

  it('falls back to default carnelian on unknown theme name', () => {
    applyTheme('unknown-stone' as unknown as SignetStone, false)
    expect(document.body.getAttribute('data-signet-theme')).toBe('carnelian')
    expect(document.body.style.getPropertyValue('--q-color-background')).toBe(
      SIGNET_THEMES.carnelian.light.background,
    )
  })

  it('switches between light and dark palettes and syncs body--dark / body--light classes', () => {
    applyTheme('bloodstone', false)
    expect(document.body.style.getPropertyValue('--q-color-background')).toBe(
      SIGNET_THEMES.bloodstone.light.background,
    )
    expect(document.body.classList.contains('body--light')).toBe(true)
    expect(document.body.classList.contains('body--dark')).toBe(false)
    expect(document.body.getAttribute('data-theme-mode')).toBe('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')

    applyTheme('bloodstone', true)
    expect(document.body.style.getPropertyValue('--q-color-background')).toBe(
      SIGNET_THEMES.bloodstone.dark.background,
    )
    expect(document.body.classList.contains('body--dark')).toBe(true)
    expect(document.body.classList.contains('body--light')).toBe(false)
    expect(document.body.getAttribute('data-theme-mode')).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })
})
