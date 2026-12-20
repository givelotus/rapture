/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

it.each(['', 'lotus-testnet', 'monad-testnet'])(
  'passes the Rapture PWA wallet override %j through to Vite unchanged',
  override => {
    const bin = mkdtempSync(join(tmpdir(), 'rapture-pwa-env-'))
    try {
      writeFileSync(
        join(bin, 'yarn'),
        '#!/bin/sh\nprintf "vite-base=<%s>\\n" "$QCLI_FRANK_BASE_CHAIN"\nexit 79\n',
        { mode: 0o755 },
      )
      const build = spawnSync(
        process.execPath,
        [
          resolve(__dirname, '../../scripts/build-pwa.mjs'),
          '--skip-extensions',
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: bin + ':' + process.env.PATH,
            APP_BRAND: 'rapture',
            QCLI_MONAD_RPC_CHAIN: 'monad-testnet',
            QCLI_FRANK_BASE_CHAIN: override,
          },
        },
      )
      expect(build.error).toBeUndefined()
      expect(build.status).toBe(79)
      expect(build.stdout.split('\n')).toContain(`vite-base=<${override}>`)
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  },
)
