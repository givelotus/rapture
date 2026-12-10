import fs from 'node:fs'
import path from 'node:path'

const appDir = path.resolve(__dirname, '../../..')

describe('post-Quasar extension and Electron build scripts', () => {
  test('package.json defines prebuild:electron and has no Quasar dependencies', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'),
    )
    expect(pkg.scripts['prebuild:electron']).toBe('yarn prepare:packages')
    expect(pkg.scripts['build:electron']).toBe(
      'node scripts/build-electron.mjs',
    )
    expect(pkg.scripts['build:extensions']).toBe(
      'node scripts/build-extension.mjs',
    )

    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
      ...(pkg.optionalDependencies ?? {}),
    }
    const quasarDeps = Object.keys(allDeps).filter(name =>
      /(^|\/)@?quasar/i.test(name),
    )
    expect(quasarDeps).toEqual([])
  })

  test('extension and Electron build scripts contain zero Quasar references', () => {
    const files = [
      'scripts/build-extension.mjs',
      'scripts/build-electron.mjs',
      'src-bex/manifests.ts',
      'src-electron/electron-main.js',
      'src-electron/electron-preload.js',
      'src-electron/test/custody-smoke.mjs',
    ]
    for (const rel of files) {
      const content = fs.readFileSync(path.join(appDir, rel), 'utf8')
      expect(content).not.toMatch(/quasar|vendor-quasar|@quasar|\.q-radio/i)
    }
  })

  test('manual-chunks maps UI primitives to vendor-ui and never vendor-quasar', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { resolveManualChunk } = require(path.join(
      appDir,
      'config/manual-chunks.cjs',
    ))
    expect(resolveManualChunk('/repo/node_modules/reka-ui/dist/index.js')).toBe(
      'vendor-ui',
    )
    expect(
      resolveManualChunk('/repo/node_modules/@floating-ui/dom/dist/index.js'),
    ).toBe('vendor-ui')
    expect(
      resolveManualChunk(
        path.posix.join('/repo/node_modules', 'quasar', 'dist', 'quasar.js'),
      ),
    ).toBeUndefined()
  })
})
