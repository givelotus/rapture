import fs from 'node:fs'
import path from 'node:path'

const cssDir = __dirname

describe('Light Mode & segmented toggle CSS contracts (#2187)', () => {
  const lightModeScss = fs.readFileSync(
    path.join(cssDir, 'light-mode.scss'),
    'utf8',
  )
  const darkModeScss = fs.readFileSync(
    path.join(cssDir, 'dark-mode.scss'),
    'utf8',
  )
  const appScss = fs.readFileSync(path.join(cssDir, 'app.scss'), 'utf8')
  const profileVue = fs.readFileSync(
    path.join(cssDir, '../components/Profile.vue'),
    'utf8',
  )

  it('defines --q-color-text-secondary in both light and dark modes and styles settings captions/chevrons', () => {
    expect(lightModeScss).toContain('--q-color-text-secondary:')
    expect(darkModeScss).toContain('--q-color-text-secondary:')
    expect(lightModeScss).toContain('.q-item__label--caption')
    expect(lightModeScss).toContain(
      '.q-item__section--side:not(.q-item__section--avatar)',
    )
    expect(lightModeScss).toContain('color: var(--q-color-text-secondary)')
  })

  it('styles segmented button groups cleanly without clipping active segment highlights', () => {
    expect(appScss).toContain('.q-btn-group')
    expect(appScss).toContain('border-radius: 0;')
    expect(lightModeScss).toContain('.q-btn-toggle')
  })

  it('keeps Profile tab panels opaque and ellipsizes the identity address input', () => {
    expect(profileVue).toContain('background: var(--q-color-background);')
    expect(profileVue).toContain('text-overflow: ellipsis;')
    expect(profileVue).toContain('white-space: nowrap;')
    expect(profileVue).toContain('.identity-address-input')
  })
})
