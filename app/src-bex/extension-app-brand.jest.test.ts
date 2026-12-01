/** @jest-environment node */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('extension packaging selects app assets for the same brand', () => {
  let fixture: string
  let script: string
  let environment: NodeJS.ProcessEnv

  beforeEach(() => {
    fixture = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'extension-app-brand-')),
    )
    const appDir = path.resolve(__dirname, '..')
    fs.mkdirSync(path.join(fixture, 'scripts'))
    fs.mkdirSync(path.join(fixture, 'src'))
    fs.mkdirSync(path.join(fixture, 'bin'))
    script = path.join(fixture, 'scripts/build-extension.mjs')
    fs.copyFileSync(path.join(appDir, 'scripts/build-extension.mjs'), script)
    fs.copyFileSync(
      path.join(appDir, 'package.json'),
      path.join(fixture, 'package.json'),
    )
    fs.symlinkSync(
      path.join(appDir, 'config'),
      path.join(fixture, 'config'),
      'dir',
    )
    fs.symlinkSync(
      path.dirname(require.resolve('typescript/package.json')) + '/..',
      path.join(fixture, 'node_modules'),
      'dir',
    )
    environment = {
      ...process.env,
      APP_BRAND: 'rapture',
      PATH: path.join(fixture, 'bin') + path.delimiter + process.env.PATH,
    }
    delete environment.APP_DIST_DIR
    delete environment.JEST_WORKER_ID

    // A fake yarn records the requested rebuild and intentionally leaves the
    // existing assets in place. The real packager must revalidate and stop.
    fs.writeFileSync(
      path.join(fixture, 'bin/yarn'),
      '#!/bin/sh\nprintf "%s\\n" "$@" > rebuild.txt\n',
      { mode: 0o755 },
    )
  })

  afterEach(() => {
    fs.rmSync(fixture, { recursive: true, force: true })
  })

  function writeApp(relativeDirectory: string, html: string, mtime: Date) {
    const directory = path.join(fixture, relativeDirectory)
    fs.mkdirSync(directory, { recursive: true })
    const index = path.join(directory, 'index.html')
    fs.writeFileSync(index, html)
    fs.utimesSync(index, mtime, mtime)
  }

  function run(...args: string[]) {
    return spawnSync(process.execPath, [script, '--target=chrome', ...args], {
      env: environment,
      encoding: 'utf8',
      timeout: 5_000,
    })
  }

  it.each([
    ['<html data-app-brand=signet>', 'signet'],
    ['<html>', 'unmarked'],
  ])('rejects %s with --skip-pwa-build', (html, marker) => {
    writeApp('dist/pwa', html, new Date())
    const result = run('--skip-pwa-build')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `Expected "rapture" app assets, but found brand "${marker}"`,
    )
    expect(fs.existsSync(path.join(fixture, 'rebuild.txt'))).toBe(false)
  })

  it('rebuilds a mismatched newest app and checks the newly generated assets', () => {
    writeApp('dist/pwa', '<html data-app-brand="rapture">', new Date(0))
    writeApp('dist/spa', '<html data-app-brand="signet">', new Date())
    // Simulate yarn generating the wrong PWA, so the fixture never bundles.
    fs.appendFileSync(
      path.join(fixture, 'bin/yarn'),
      'printf "<html data-app-brand=signet>" > dist/pwa/index.html\n',
    )
    const result = run()
    expect(fs.readFileSync(path.join(fixture, 'rebuild.txt'), 'utf8')).toBe(
      'build:pwa\n--skip-extensions\n',
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'Expected "rapture" app assets, but found brand "signet"',
    )
    expect(result.stderr).toContain('dist/pwa')
  })

  it('uses APP_DIST_DIR alone when explicitly selected', () => {
    writeApp('dist/spa', '<html data-app-brand=rapture>', new Date())
    environment.APP_DIST_DIR = 'dist/explicit'
    writeApp('dist/explicit', '<html data-app-brand=signet>', new Date(0))
    const result = run('--skip-pwa-build')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('dist/explicit')
    expect(result.stderr).toContain('found brand "signet"')
  })
})
