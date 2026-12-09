import fs from 'node:fs'
import path from 'node:path'

const cssDir = __dirname
const srcDir = path.resolve(cssDir, '..')

const QUASAR_NON_COLOR_UTILITY_PATTERNS: RegExp[] = [
  /^(row|column|flex|flex-center|flex-break|inline-block|block|hidden|invisible)$/,
  /^(fixed|absolute|relative-position|sticky)(-(top|bottom|left|right|center|full|top-left|top-right|bottom-left|bottom-right))?$/,
  /^(col|offset)(-(auto|grow|shrink|xs|sm|md|lg|xl|\d+))*$/,
  /^(items|justify|content|self)-(start|end|center|baseline|stretch|between|around|evenly)$/,
  /^(wrap|no-wrap|reverse-wrap|order-first|order-last|order-none)$/,
  /^q-(p|m)[atrblxy]?-(none|auto|xs|sm|md|lg|xl)$/,
  /^q-gutter-(x-|y-)?(none|xs|sm|md|lg|xl)$/,
  /^q-col-gutter-(x-|y-)?(none|xs|sm|md|lg|xl)$/,
  /^text-(h[1-6]|subtitle[12]|body[12]|caption|overline|center|left|right|justify|bold|italic|no-wrap|uppercase|lowercase|capitalize|strike|weight-(thin|light|regular|medium|bold|bolder))$/,
  /^(full-width|full-height|fit|window-height|window-width)$/,
  /^(ellipsis|ellipsis-2-lines|ellipsis-3-lines)$/,
  /^(rounded-borders|no-border|no-border-radius|no-box-shadow|no-shadow|no-padding|no-margin|shadow-\d+|inset-shadow(-down)?)$/,
  /^(cursor-pointer|cursor-not-allowed|cursor-inherit|cursor-none|non-selectable|all-pointer-events|no-pointer-events)$/,
  /^(overflow-hidden|overflow-hidden-y|overflow-auto|scroll|scroll-y|scroll-x|no-scroll|hide-scrollbar)$/,
  /^(float-left|float-right|vertical-top|vertical-middle|vertical-bottom|z-top|z-max|z-marginals|z-notify|z-fullscreen|z-inherit)$/,
  /^(rotate-45|rotate-90|rotate-135|rotate-180|rotate-225|rotate-270|rotate-315|flip-horizontal|flip-vertical)$/,
  /^(xs|sm|md|lg|xl|lt-sm|lt-md|lt-lg|lt-xl|gt-xs|gt-sm|gt-md|gt-lg)$/,
]

const BANNED_MATERIAL_PALETTE_SELECTOR =
  /\.(?:text|bg)-(?:red|pink|purple|deep-purple|indigo|blue|light-blue|cyan|teal|green|light-green|lime|yellow|amber|orange|deep-orange|brown|grey|blue-grey)(?:-\d+)?\b|\.(?:text|bg)-(?:primary|secondary|accent|dark)-\d+\b/i

const REQUIRED_SEMANTIC_COLOR_CLASSES = [
  'text-primary',
  'text-secondary',
  'text-accent',
  'text-positive',
  'text-negative',
  'text-warning',
  'text-dark',
  'text-white',
  'text-black',
  'bg-primary',
  'bg-accent',
  'bg-positive',
  'bg-negative',
  'bg-warning',
  'bg-dark',
  'bg-white',
  'bg-transparent',
]

function walkVueFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkVueFiles(fullPath, out)
    } else if (fullPath.endsWith('.vue')) {
      out.push(fullPath)
    }
  }
  return out
}

function extractTemplateClassTokens(vueSource: string): string[] {
  const start = vueSource.indexOf('<template')
  const end = vueSource.lastIndexOf('</template>')
  if (start === -1 || end === -1) {
    return []
  }
  const tpl = vueSource.slice(start, end + '</template>'.length)
  const tokens: string[] = []

  const pushTokens = (raw: string) => {
    for (const token of raw.trim().split(/\s+/)) {
      if (token && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(token)) {
        tokens.push(token)
      }
    }
  }

  for (const re of [
    /(?<![:\w-])class\s*=\s*"([^"]+)"/g,
    /(?<![:\w-])class\s*=\s*'([^']+)'/g,
    /[a-z-]+-class\s*=\s*"([^"]+)"/g,
  ]) {
    let match: RegExpExecArray | null
    while ((match = re.exec(tpl)) !== null) {
      pushTokens(match[1])
    }
  }

  const dynamicClassRe = /(?::class|v-bind:class)\s*=\s*"([^"]+)"/g
  let dynMatch: RegExpExecArray | null
  while ((dynMatch = dynamicClassRe.exec(tpl)) !== null) {
    const expr = dynMatch[1]
    const literalRe = /'([^']+)'/g
    let litMatch: RegExpExecArray | null
    while ((litMatch = literalRe.exec(expr)) !== null) {
      pushTokens(litMatch[1])
    }
  }

  return tokens
}

function extractDefinedClassSelectors(scssSource: string): Set<string> {
  // Strip single-line and block comments before extracting class selectors.
  const withoutComments = scssSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
  const defined = new Set<string>()
  const selectorRe = /\.([a-zA-Z_-][a-zA-Z0-9_-]*)(?=[\s,:{.>+~])/g
  let match: RegExpExecArray | null
  while ((match = selectorRe.exec(withoutComments)) !== null) {
    defined.add(match[1])
  }
  return defined
}

describe('Wave 2A CSS utility & base token extraction (C7)', () => {
  const utilitiesScss = fs.readFileSync(
    path.join(cssDir, 'utilities.scss'),
    'utf8',
  )
  const baseTokensScss = fs.readFileSync(
    path.join(cssDir, 'base-tokens.scss'),
    'utf8',
  )
  const definedUtilities = extractDefinedClassSelectors(utilitiesScss)

  it('covers every non-color Quasar layout, spacing, and typography utility referenced in app/src/**/*.vue', () => {
    const vueFiles = walkVueFiles(srcDir)
    expect(vueFiles.length).toBeGreaterThan(0)

    const referenced = new Set<string>()
    for (const file of vueFiles) {
      const source = fs.readFileSync(file, 'utf8')
      for (const token of extractTemplateClassTokens(source)) {
        if (QUASAR_NON_COLOR_UTILITY_PATTERNS.some(re => re.test(token))) {
          referenced.add(token)
        }
      }
    }

    expect(referenced.size).toBeGreaterThan(0)

    const missing = [...referenced]
      .filter(cls => !definedUtilities.has(cls))
      .sort()

    expect(missing).toEqual([])
  })

  it('defines all required semantic status and brand color utilities backed by CSS custom properties', () => {
    for (const cls of REQUIRED_SEMANTIC_COLOR_CLASSES) {
      expect(definedUtilities.has(cls)).toBe(true)
    }

    const tokenBacked = [
      ['.text-primary', 'var(--q-primary)'],
      ['.text-secondary', 'var(--q-secondary)'],
      ['.text-accent', 'var(--q-accent)'],
      ['.text-positive', 'var(--q-positive)'],
      ['.text-negative', 'var(--q-negative)'],
      ['.text-warning', 'var(--q-warning)'],
      ['.text-dark', 'var(--q-dark)'],
      ['.bg-primary', 'var(--q-primary)'],
      ['.bg-accent', 'var(--q-accent)'],
      ['.bg-positive', 'var(--q-positive)'],
      ['.bg-negative', 'var(--q-negative)'],
      ['.bg-warning', 'var(--q-warning)'],
      ['.bg-dark', 'var(--q-dark)'],
    ]

    for (const [selector, tokenVar] of tokenBacked) {
      const escapedSelector = selector.replace('.', '\\.')
      const escapedVar = tokenVar.replace(/[()]/g, '\\$&')
      expect(utilitiesScss).toMatch(
        new RegExp(`${escapedSelector}\\s*\\{[^}]*${escapedVar}`, 'm'),
      )
    }
  })

  it('contains zero banned Material light-mode palette color classes', () => {
    const utilitiesWithoutComments = utilitiesScss
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
    const baseWithoutComments = baseTokensScss
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')

    expect(utilitiesWithoutComments).not.toMatch(
      BANNED_MATERIAL_PALETTE_SELECTOR,
    )
    expect(baseWithoutComments).not.toMatch(BANNED_MATERIAL_PALETTE_SELECTOR)
  })

  it('contains zero hardcoded Carnelian brand hex colors in base-tokens.scss or utilities.scss', () => {
    expect(baseTokensScss.toLowerCase()).not.toContain('#c8431e')
    expect(baseTokensScss.toLowerCase()).not.toContain('#9c2e14')
    expect(utilitiesScss.toLowerCase()).not.toContain('#c8431e')
    expect(utilitiesScss.toLowerCase()).not.toContain('#9c2e14')
  })

  it('defines :root semantic status/dark tokens, border-box reset, and local body font-family in base-tokens.scss', () => {
    expect(baseTokensScss).toContain(':root')
    expect(baseTokensScss).toContain('--q-positive:')
    expect(baseTokensScss).toContain('--q-negative:')
    expect(baseTokensScss).toContain('--q-info:')
    expect(baseTokensScss).toContain('--q-warning:')
    expect(baseTokensScss).toContain('--q-dark:')
    expect(baseTokensScss).toContain('box-sizing: border-box;')
    expect(baseTokensScss).toMatch(
      /body\s*\{[\s\S]*font-family:[^;]*-apple-system/i,
    )
    expect(baseTokensScss).toMatch(
      /body\s*\{[\s\S]*font-family:[^;]*sans-serif/i,
    )
  })

  it('contains zero external font URLs or remote stylesheet imports', () => {
    for (const content of [baseTokensScss, utilitiesScss]) {
      expect(content).not.toMatch(/fonts\.googleapis\.com/i)
      expect(content).not.toMatch(/fonts\.gstatic\.com/i)
      expect(content).not.toMatch(/https?:\/\//i)
      expect(content).not.toMatch(/@import\s+url\(/i)
    }
  })
})
