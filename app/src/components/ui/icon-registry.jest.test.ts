/** @jest-environment jsdom */

import fs from 'fs'
import path from 'path'
import { mount } from '@vue/test-utils'
import {
  FA_PLUG_CIRCLE_PLUS_ICON,
  FA_PLUG_ICON,
} from 'src/utils/extension-download'
import {
  PUSH_PIN_ICON,
  UI_ICON_REGISTRY,
  isRawSvgPathSpec,
  parseSvgIconSpec,
  resolveSvgIcon,
} from './icon-registry'
import { UiIcon } from './index'

const APP_SRC_DIR = path.resolve(__dirname, '../..')

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectSourceFiles(full, out)
    } else if (
      /\.(vue|ts|js)$/.test(entry.name) &&
      !/\.jest\.test\./.test(entry.name) &&
      !/\.spec\./.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

function collectReferencedIconNames(): string[] {
  const files = collectSourceFiles(APP_SRC_DIR)
  const names = new Set<string>()

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')

    // 1. Static <UiIcon name="..."> (exclude :name="...")
    for (const match of content.matchAll(
      /<(?:UiIcon|ui-icon)\b[^>]*?(?<![:\w-])name="([a-z0-9_]+)"/g,
    )) {
      names.add(match[1])
    }

    // 2. Static icon="..." / icon-right="..." / dropdown-icon="..." / clear-icon="..." / expand-icon="..." (exclude :icon="...")
    for (const match of content.matchAll(
      /(?<![:\w-])(?:icon|icon-right|dropdown-icon|clear-icon|checked-icon|unchecked-icon|expand-icon)="([a-z0-9_]+)"/g,
    )) {
      names.add(match[1])
    }

    // 3. Config tables & object literals (`icon: 'check_circle'`)
    for (const match of content.matchAll(/\bicon:\s*['"]([a-z0-9_]+)['"]/g)) {
      names.add(match[1])
    }

    // 4. Inline ternary / conditional bindings on :name / :icon / :icon-right
    for (const match of content.matchAll(
      /(?:<(?:q-icon|UiIcon|ui-icon)\b[^>]*?:name|:icon(?:-right)?)="([^"]+)"/g,
    )) {
      const expr = match[1]
      for (const literal of expr.matchAll(/['"]([a-z][a-z0-9_]+)['"]/g)) {
        // Ignore enum discriminator strings on the left of `===`
        const before = expr.slice(0, literal.index).trimEnd()
        if (before.endsWith('===') || before.endsWith('!==')) continue
        names.add(literal[1])
      }
    }
  }

  return [...names].sort()
}

describe('UI Icon SVG Registry (C9)', () => {
  it('contains every Material Icon literal and dynamic config-table icon referenced in app/src/', () => {
    const referenced = collectReferencedIconNames()
    expect(referenced.length).toBeGreaterThanOrEqual(170)

    const missing = referenced.filter(name => !(name in UI_ICON_REGISTRY))
    expect(missing).toEqual([])
  })

  it('produces valid non-empty SVG paths and viewBox for every registered icon', () => {
    const entries = Object.entries(UI_ICON_REGISTRY)
    expect(entries.length).toBeGreaterThanOrEqual(178)

    for (const [name, spec] of entries) {
      const parsed = resolveSvgIcon(name)
      expect(parsed).not.toBeNull()
      expect(parsed?.viewBox).toBeTruthy()
      expect(parsed?.paths.length).toBeGreaterThan(0)
      for (const segment of parsed?.paths ?? []) {
        expect(segment.d).toMatch(/^[Mm]\s*[-+]?(?:\d|\.\d)/)
      }
      expect(spec.length).toBeGreaterThan(0)
    }
  })

  it('resolves m-prefixed Material icons (menu, mail, menu_book, more_vert) to real SVG paths and rejects unknown names', () => {
    for (const name of ['menu', 'mail', 'menu_book', 'more_vert']) {
      expect(isRawSvgPathSpec(name)).toBe(false)
      const parsed = resolveSvgIcon(name)
      expect(parsed).not.toBeNull()
      expect(parsed?.paths.length).toBeGreaterThan(0)
      for (const segment of parsed?.paths ?? []) {
        expect(segment.d).toMatch(/^[Mm]\s*[-+]?(?:\d|\.\d)/)
        expect(segment.d).not.toBe(name)
      }

      const wrapper = mount(UiIcon, { props: { name } })
      expect(wrapper.attributes('data-icon-name')).toBe(name)
      const paths = wrapper.findAll('path')
      expect(paths.length).toBeGreaterThan(0)
      for (const pathEl of paths) {
        expect(pathEl.attributes('d')).toMatch(/^[Mm]\s*[-+]?(?:\d|\.\d)/)
      }
      wrapper.unmount()
    }

    expect(isRawSvgPathSpec('missing_icon')).toBe(false)
    expect(isRawSvgPathSpec('Menu')).toBe(false)
    expect(resolveSvgIcon('missing_icon')).toBeNull()
    const unknownWrapper = mount(UiIcon, { props: { name: 'missing_icon' } })
    expect(unknownWrapper.find('svg').exists()).toBe(false)
    unknownWrapper.unmount()
  })

  it('parses raw M...|viewBox SVG path specs for FA_PLUG_ICON and FA_PLUG_CIRCLE_PLUS_ICON', () => {
    expect(isRawSvgPathSpec(FA_PLUG_ICON)).toBe(true)
    expect(isRawSvgPathSpec(FA_PLUG_CIRCLE_PLUS_ICON)).toBe(true)
    expect(isRawSvgPathSpec('settings')).toBe(false)

    const plug = parseSvgIconSpec(FA_PLUG_ICON)
    expect(plug.viewBox).toBe('0 0 384 512')
    expect(plug.paths).toHaveLength(1)
    expect(plug.paths[0].d.startsWith('M96 0')).toBe(true)

    const plugPlus = resolveSvgIcon(FA_PLUG_CIRCLE_PLUS_ICON)
    expect(plugPlus).not.toBeNull()
    expect(plugPlus?.viewBox).toBe('0 0 576 512')
    expect(plugPlus?.paths).toHaveLength(1)
  })

  it('renders registry icons and raw M...|viewBox specs inside UiIcon.vue', () => {
    const namedWrapper = mount(UiIcon, {
      props: { name: 'check_circle', size: 'sm', color: 'positive' },
    })
    expect(namedWrapper.find('svg').attributes('viewBox')).toBe('0 0 24 24')
    expect(namedWrapper.findAll('path').length).toBeGreaterThan(0)
    expect(namedWrapper.classes()).toContain('text-positive')
    expect(namedWrapper.attributes('aria-hidden')).toBe('true')
    namedWrapper.unmount()

    const rawWrapper = mount(UiIcon, {
      props: {
        name: FA_PLUG_CIRCLE_PLUS_ICON,
        size: '20px',
        ariaLabel: 'Install extension',
      },
    })
    expect(rawWrapper.find('svg').attributes('viewBox')).toBe('0 0 576 512')
    expect(rawWrapper.find('svg').attributes('fill')).toBe('currentColor')
    const rawPaths = rawWrapper.findAll('path')
    expect(rawPaths.length).toBe(1)
    expect(rawPaths[0].attributes('d')).toMatch(/^M96 0/)
    expect(rawWrapper.attributes('role')).toBe('img')
    expect(rawWrapper.attributes('aria-label')).toBe('Install extension')
    expect(rawWrapper.attributes('aria-hidden')).toBeUndefined()
    rawWrapper.unmount()

    const plugWrapper = mount(UiIcon, {
      props: {
        name: FA_PLUG_ICON,
        size: '18px',
      },
    })
    expect(plugWrapper.find('svg').attributes('viewBox')).toBe('0 0 384 512')
    expect(plugWrapper.find('svg').attributes('fill')).toBe('currentColor')
    expect(plugWrapper.findAll('path')).toHaveLength(1)
    expect(plugWrapper.find('path').attributes('d')).toMatch(/^M96 0/)
    plugWrapper.unmount()

    expect(isRawSvgPathSpec(PUSH_PIN_ICON)).toBe(true)
    const pinParsed = parseSvgIconSpec(PUSH_PIN_ICON)
    expect(pinParsed.viewBox).toBe('0 0 24 24')
    expect(pinParsed.paths).toHaveLength(1)
    const pinWrapper = mount(UiIcon, {
      props: {
        name: PUSH_PIN_ICON,
        size: '16px',
      },
    })
    expect(pinWrapper.find('svg').attributes('viewBox')).toBe('0 0 24 24')
    expect(pinWrapper.findAll('path')).toHaveLength(1)
    expect(pinWrapper.find('path').attributes('d')).toMatch(/^M16 9V4/)
    pinWrapper.unmount()
  })
})
