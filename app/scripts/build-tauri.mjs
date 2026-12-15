import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, '..')
const tauriDir = path.join(appDir, 'src-tauri')

const VALID_BRANDS = new Set(['rapture', 'frank'])
const VALID_CHANNELS = new Set(['direct', 'store'])

function parseArg(prefix) {
  const match = process.argv.slice(2).find(arg => arg.startsWith(prefix))
  return match ? match.slice(prefix.length) : undefined
}

const brand = parseArg('--brand=') || process.env.APP_BRAND || 'rapture'
const channel = parseArg('--channel=') || 'direct'
const isDev = process.argv.slice(2).includes('--dev')
const skipFrontend = process.argv.slice(2).includes('--skip-frontend')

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

const tauriSubcommand = isDev ? 'dev' : 'build'
const tauriArgs = [
  tauriSubcommand,
  '--config',
  brandConfigPath,
  '--config',
  channelConfigPath,
]

console.log(
  `[build:tauri] Running Tauri ${tauriSubcommand} (brand=${brand}, channel=${channel})`,
)

// Prefer local/global `tauri` CLI, falling back to `cargo tauri`.
const probeTauri = spawnSync('tauri', ['--version'], { stdio: 'ignore' })
const cmd = probeTauri.status === 0 ? 'tauri' : 'cargo'
const finalArgs = probeTauri.status === 0 ? tauriArgs : ['tauri', ...tauriArgs]

const res = spawnSync(cmd, finalArgs, {
  cwd: appDir,
  stdio: 'inherit',
  env,
})
process.exit(res.status ?? 1)
