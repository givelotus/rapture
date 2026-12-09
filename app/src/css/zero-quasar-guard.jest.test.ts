/**
 * Wave 5 (C20) Zero-Quasar Guard.
 *
 * Ensures Quasar, its CLI/Vite plugins, its UMD test bundles, `<q-*>` component
 * tags, `#q-app/*` virtual module imports, and `$q` runtime injections cannot
 * regress back into `app/`.
 */
import fs from 'node:fs'
import path from 'node:path'

const APP_ROOT = path.resolve(__dirname, '../..')

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.quasar',
  'docs',
])

const SCANNED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.vue',
  '.scss',
  '.css',
  '.html',
  '.json',
])

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full, out)
    } else if (SCANNED_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full)
    }
  }
  return out
}

const GUARD_REL = 'src/css/zero-quasar-guard.jest.test.ts'

const FORBIDDEN_PATTERNS: ReadonlyArray<{
  name: string
  regex: RegExp
  skip?: (relPath: string) => boolean
}> = [
  {
    name: 'quasar or @quasar/* package import/mock',
    regex:
      /(?:from\s+['"]@?quasar(?:\/[^'"]*)?['"]|require(?:Actual)?\(\s*['"]@?quasar(?:\/[^'"]*)?['"]\s*\)|jest\.mock\(\s*['"]@?quasar(?:\/[^'"]*)?['"])/,
  },
  {
    name: '#q-app/* virtual module import',
    regex: /#q-app\//,
  },
  {
    name: 'quasar/dist/* or quasar.umd*.js reference',
    regex: /quasar\/dist\/|quasar\.umd[^'"\s]*\.js/,
  },
  {
    name: '<q-*> Quasar component tag',
    regex: /<q-[a-z][a-z0-9-]*/i,
    // `no-undismissable-menus.jest.test.ts` constructs a synthetic test fixture string
    // for its own AST/regex scanner; skip only that synthetic fixture test.
    skip: rel => rel === 'src/utils/no-undismissable-menus.jest.test.ts',
  },
  {
    name: '$q runtime injection or mock',
    regex: /(?<![\w$])\$q\b/,
  },
]

describe('Zero-Quasar guard (Wave 5 / C20)', () => {
  it('removes app/quasar.config.js and all Quasar/Webpack deps from app/package.json', () => {
    expect(fs.existsSync(path.join(APP_ROOT, 'quasar.config.js'))).toBe(false)
    expect(fs.existsSync(path.join(APP_ROOT, 'quasar.extensions.json'))).toBe(
      false,
    )
    expect(fs.existsSync(path.join(APP_ROOT, 'quasar.testing.json'))).toBe(
      false,
    )
    expect(
      fs.existsSync(path.join(APP_ROOT, 'src/css/quasar.variables.scss')),
    ).toBe(false)

    const pkg = JSON.parse(
      fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      scripts?: Record<string, string>
    }
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    }
    const forbiddenDeps = [
      'quasar',
      '@quasar/extras',
      '@quasar/app-vite',
      '@quasar/app-webpack',
      'webpack',
      'workbox-webpack-plugin',
      'worker-loader',
      'babel-loader',
      'copy-webpack-plugin',
      'eslint-webpack-plugin',
      'node-polyfill-webpack-plugin',
    ]
    for (const dep of forbiddenDeps) {
      expect(allDeps[dep]).toBeUndefined()
    }
    for (const [scriptName, cmd] of Object.entries(pkg.scripts ?? {})) {
      expect({ scriptName, hasQuasar: /\bquasar\b/i.test(cmd) }).toEqual({
        scriptName,
        hasQuasar: false,
      })
    }
  })

  it('contains zero Quasar imports, UMD bundles, #q-app/* imports, <q-*> tags, or $q references across app/', () => {
    const scanRoots = [
      path.join(APP_ROOT, 'src'),
      path.join(APP_ROOT, 'src-pwa'),
      path.join(APP_ROOT, 'src-electron'),
      path.join(APP_ROOT, 'src-bex'),
      path.join(APP_ROOT, 'scripts'),
      path.join(APP_ROOT, 'config'),
      path.join(APP_ROOT, 'test'),
    ]
    const files = [
      ...scanRoots.flatMap(dir => walk(dir)),
      path.join(APP_ROOT, 'index.html'),
      path.join(APP_ROOT, 'vite.config.ts'),
      path.join(APP_ROOT, 'jest.config.js'),
    ].filter(f => fs.existsSync(f))

    const violations: string[] = []
    for (const absPath of files) {
      const relPath = path.relative(APP_ROOT, absPath).split(path.sep).join('/')
      if (relPath === GUARD_REL) continue
      const content = fs.readFileSync(absPath, 'utf8')
      const lines = content.split(/\r?\n/)
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.skip?.(relPath)) continue
        for (let i = 0; i < lines.length; i++) {
          if (pattern.regex.test(lines[i])) {
            violations.push(
              `${relPath}:${i + 1} [${pattern.name}]: ${lines[i].trim()}`,
            )
          }
        }
      }
    }

    expect(violations).toEqual([])
  })
})
