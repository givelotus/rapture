import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, '..')
const tauriDir = path.join(appDir, 'src-tauri')

const VALID_BRANDS = new Set(['rapture', 'frank'])
const VALID_CHANNELS = new Set(['direct', 'store'])

const rawArgs = process.argv.slice(2)
let brand = process.env.APP_BRAND || 'rapture'
let channel = 'direct'
let isDev = false
let skipFrontend = false
let dryRun = false
const forwardedArgs = []

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i]
  if (arg === '--') {
    forwardedArgs.push(...rawArgs.slice(i + 1))
    break
  }
  if (arg.startsWith('--brand=')) {
    brand = arg.slice('--brand='.length)
    continue
  }
  if (arg === '--brand' && i + 1 < rawArgs.length) {
    brand = rawArgs[++i]
    continue
  }
  if (arg.startsWith('--channel=')) {
    channel = arg.slice('--channel='.length)
    continue
  }
  if (arg === '--channel' && i + 1 < rawArgs.length) {
    channel = rawArgs[++i]
    continue
  }
  if (arg === '--dev') {
    isDev = true
    continue
  }
  if (arg === '--skip-frontend') {
    skipFrontend = true
    continue
  }
  if (arg === '--dry-run') {
    dryRun = true
    continue
  }
  forwardedArgs.push(arg)
}

if (!VALID_BRANDS.has(brand)) {
  console.error(
    `[build:tauri] Unsupported brand "${brand}". Expected one of: ${[...VALID_BRANDS].join(', ')}`,
  )
  process.exit(1)
}
if (!VALID_CHANNELS.has(channel)) {
  console.error(
    `[build:tauri] Unsupported channel "${channel}". Expected one of: ${[...VALID_CHANNELS].join(', ')}`,
  )
  process.exit(1)
}

const brandConfigPath = path.join(tauriDir, `tauri.${brand}.conf.json`)
const channelConfigPath = path.join(tauriDir, `tauri.${channel}.conf.json`)

if (!fs.existsSync(brandConfigPath)) {
  console.error(`[build:tauri] Missing brand overlay: ${brandConfigPath}`)
  process.exit(1)
}
if (!fs.existsSync(channelConfigPath)) {
  console.error(`[build:tauri] Missing channel overlay: ${channelConfigPath}`)
  process.exit(1)
}

const env = {
  ...process.env,
  APP_BRAND: brand,
  APP_MODE: 'spa',
  QCLI_MONAD_RELAY_BASE_URL:
    process.env.QCLI_MONAD_RELAY_BASE_URL ||
    (brand === 'rapture' ? 'https://relay.rapture.im' : ''),
}

const tauriSubcommand = isDev ? 'dev' : 'build'
const tauriArgs = [
  tauriSubcommand,
  '--config',
  brandConfigPath,
  '--config',
  channelConfigPath,
  ...forwardedArgs,
]

// Prefer local/global `tauri` CLI, falling back to `cargo tauri`.
const probeTauri = spawnSync('tauri', ['--version'], { stdio: 'ignore' })
const cmd = probeTauri.status === 0 ? 'tauri' : 'cargo'
const finalArgs = probeTauri.status === 0 ? tauriArgs : ['tauri', ...tauriArgs]

if (dryRun) {
  console.log(
    JSON.stringify(
      {
        cwd: appDir,
        brand,
        channel,
        skipFrontend: isDev || skipFrontend,
        cmd,
        args: finalArgs,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

if (!isDev && !skipFrontend) {
  console.log(`[build:tauri] Building SPA frontend for brand="${brand}"...`)
  const spaRes = spawnSync('yarn', ['build:spa'], {
    cwd: appDir,
    stdio: 'inherit',
    env,
  })
  if ((spaRes.status ?? 0) !== 0) {
    process.exit(spaRes.status ?? 1)
  }
}

console.log(
  `[build:tauri] Running Tauri ${tauriSubcommand} (brand=${brand}, channel=${channel})`,
)

const res = spawnSync(cmd, finalArgs, {
  cwd: appDir,
  stdio: 'inherit',
  env,
})
process.exit(res.status ?? 1)
