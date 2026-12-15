/** @jest-environment node */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import type { FrankSolanaWalletStandard } from './inpage'

it('packages a standalone inpage provider that returns Wallet Standard signature bytes for every browser', async () => {
  // Run the real packager with no PWA assets, keeping all outputs in this fixture.
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'frank-inpage-bundle-'))
  const appDir = path.resolve(__dirname, '..')
  try {
    fs.mkdirSync(path.join(fixture, 'scripts'))
    fs.symlinkSync(
      path.join(appDir, 'config'),
      path.join(fixture, 'config'),
      'dir',
    )
    fs.copyFileSync(
      path.join(appDir, 'scripts/build-extension.mjs'),
      path.join(fixture, 'scripts/build-extension.mjs'),
    )
    fs.copyFileSync(
      path.join(appDir, 'package.json'),
      path.join(fixture, 'package.json'),
    )
    fs.symlinkSync(
      path.join(appDir, 'src-bex'),
      path.join(fixture, 'src-bex'),
      'dir',
    )
    fs.symlinkSync(
      path.dirname(require.resolve('typescript/package.json')) + '/..',
      path.join(fixture, 'node_modules'),
      'dir',
    )
    execFileSync(
      process.execPath,
      [
        path.join(fixture, 'scripts/build-extension.mjs'),
        '--skip-pwa-build',
        '--zip',
      ],
      {
        env: {
          ...process.env,
          APP_BRAND: 'rapture',
          APP_BRAND_NAME: 'Rapture',
          APP_DIST_DIR: path.join(fixture, 'missing-pwa'),
        },
        stdio: 'pipe',
        timeout: 30000,
      },
    )

    for (const target of ['chrome', 'firefox', 'safari']) {
      const targetDir = path.join(fixture, 'dist/extensions', target)
      const manifest = JSON.parse(
        fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf8'),
      )
      expect(manifest.name).toBe('Rapture')
      if (target === 'firefox') {
        expect(manifest.browser_specific_settings).toEqual({
          gecko: {
            id: 'rapture@rapture.im',
            strict_min_version: '140.0',
            data_collection_permissions: {
              required: ['none'],
            },
          },
        })
      }
      expect(
        fs.readFileSync(path.join(targetDir, 'approval.html'), 'utf8'),
      ).toContain('<title>Rapture – Approve request</title>')
      const archive = path.join(
        fixture,
        'dist/extensions',
        `rapture-extension-${target}.zip`,
      )
      const script = execFileSync('unzip', ['-p', archive, 'inpage.js'], {
        encoding: 'utf8',
      })
      expect(script).toBe(
        fs.readFileSync(
          path.join(fixture, 'dist/extensions', target, 'inpage.js'),
          'utf8',
        ),
      )

      const calls: unknown[] = []
      const page = Object.assign(new EventTarget(), {
        postMessage(request: {
          channel: string
          id: string
          payload: { method: string; params: unknown }
        }) {
          calls.push(request.payload)
          const result =
            request.payload.method === 'solana_connect'
              ? { address: 'dummy-account', publicKey: Array(32).fill(0) }
              : '1'.repeat(63) + '2'
          page.dispatchEvent(
            new MessageEvent('message', {
              data: {
                channel: request.channel,
                direction: 'to-inpage',
                type: 'rpc-response',
                id: request.id,
                result,
              },
            }),
          )
        },
      })
      let wallet: FrankSolanaWalletStandard | undefined
      page.addEventListener('wallet-standard:register-wallet', event => {
        const register = (event as CustomEvent).detail
        register({
          register: (registered: FrankSolanaWalletStandard) => {
            wallet = registered
          },
        })
      })
      // Classic page script: deliberately provide no Node loader or dynamic-import resolver.
      vm.runInNewContext(
        script,
        { window: page, CustomEvent, Uint8Array, console },
        { filename: `${target}/inpage.js` },
      )
      expect(wallet).toBeDefined()
      const { accounts } = await wallet!.features['standard:connect'].connect()
      const account = accounts[0]
      const results = await wallet!.features[
        'solana:signAndSendTransaction'
      ].signAndSendTransaction({
        account,
        chain: 'solana:devnet',
        transaction: new Uint8Array([1, 2, 3]),
      })
      expect(calls).toEqual([
        { method: 'solana_connect', params: undefined },
        {
          method: 'solana_signAndSendTransaction',
          params: {
            transaction: [1, 2, 3],
            account: 'dummy-account',
            chain: 'solana:devnet',
          },
        },
      ])
      expect(results).toEqual([
        {
          signature: Uint8Array.from([...Array(63).fill(0), 1]),
          account,
          chain: 'solana:devnet',
        },
      ])
      expect(script).not.toMatch(/\bimport\s*\(/)
    }
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}, 45000)

it('produces byte-for-byte identical zip archives regardless of file creation order', () => {
  const { pathToFileURL } = require('node:url')
  const scriptUrl = pathToFileURL(
    path.resolve(__dirname, '../scripts/build-extension.mjs'),
  ).href
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import crypto from 'node:crypto';
       import fs from 'node:fs';
       import os from 'node:os';
       import path from 'node:path';
       import { createZipArchiveFromDirectory, writeOffscreenWarmupFiles } from ${JSON.stringify(
         scriptUrl,
       )};
       const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-zip-det-'));
       try {
         const dirA = path.join(root, 'a');
         const dirB = path.join(root, 'b');
         fs.mkdirSync(path.join(dirA, 'assets'), { recursive: true });
         fs.mkdirSync(path.join(dirB, 'assets'), { recursive: true });
         for (const [name, body] of [['z.js', 'console.log(1)'], ['a.js', 'console.log(2)'], ['m.css', 'body{}']]) {
           fs.writeFileSync(path.join(dirA, 'assets', name), body);
         }
         for (const [name, body] of [['m.css', 'body{}'], ['a.js', 'console.log(2)'], ['z.js', 'console.log(1)']]) {
           fs.writeFileSync(path.join(dirB, 'assets', name), body);
         }
         writeOffscreenWarmupFiles(dirA, 'Rapture');
         writeOffscreenWarmupFiles(dirB, 'Rapture');
         const zipA = createZipArchiveFromDirectory(dirA, path.join(root, 'a.zip'));
         const zipB = createZipArchiveFromDirectory(dirB, path.join(root, 'b.zip'));
         const hashA = crypto.createHash('sha256').update(fs.readFileSync(zipA)).digest('hex');
         const hashB = crypto.createHash('sha256').update(fs.readFileSync(zipB)).digest('hex');
         process.stdout.write(JSON.stringify({ equal: hashA === hashB, hashA, hashB }));
       } finally {
         fs.rmSync(root, { recursive: true, force: true });
       }`,
    ],
    { encoding: 'utf8' },
  )
  const parsed = JSON.parse(result)
  expect(parsed.equal).toBe(true)
})

it('resolves Safari app name and bundle identifier from the active brand', () => {
  const { pathToFileURL } = require('node:url')
  const safariScriptUrl = pathToFileURL(
    path.resolve(__dirname, '../scripts/build-safari-app.mjs'),
  ).href
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { resolveSafariAppConfig } from ${JSON.stringify(
        safariScriptUrl,
      )};
       const frank = resolveSafariAppConfig({});
       const rapture = resolveSafariAppConfig({ APP_BRAND: 'rapture' });
       process.stdout.write(JSON.stringify({
         frank: { appName: frank.appName, bundleIdentifier: frank.bundleIdentifier },
         rapture: { appName: rapture.appName, bundleIdentifier: rapture.bundleIdentifier },
       }));`,
    ],
    { encoding: 'utf8' },
  )
  expect(JSON.parse(result)).toEqual({
    frank: {
      appName: 'Frank Wallet',
      bundleIdentifier: 'mx.signet.frank.safari',
    },
    rapture: {
      appName: 'Rapture',
      bundleIdentifier: 'im.rapture.safari',
    },
  })
})
