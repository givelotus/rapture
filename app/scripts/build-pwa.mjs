import { execSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import brandConfig from '../config/brand.cjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, '..')
const { BUILTIN_BRANDS, resolveAppBrand } = brandConfig

function resolveCommitHash() {
  if (process.env.QCLI_GIT_COMMIT_HASH) return process.env.QCLI_GIT_COMMIT_HASH
  for (const p of [
    path.join(appDir, 'private-build/source.json'),
    path.join(appDir, '../private-build/source.json'),
  ]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
      const hash =
        parsed.public_source_sha || parsed.commitSha || parsed.resolvedOrigin
      if (hash) return hash
    } catch (err) {}
  }
  try {
    return execSync('git rev-parse HEAD', { cwd: appDir }).toString().trim()
  } catch (err) {
    return 'unknown'
  }
}

const hash = resolveCommitHash()
process.env.QCLI_GIT_COMMIT_HASH = hash

const rawArgs = process.argv.slice(2)
const passthroughArgs = []
let cliBrand = undefined
let allBrands = false

let skipExtensions = false

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i]
  if (arg === '--all-brands') {
    allBrands = true
  } else if (arg === '--skip-extensions') {
    skipExtensions = true
  } else if (arg === '--brand' && rawArgs[i + 1]) {
    cliBrand = rawArgs[++i]
  } else if (arg.startsWith('--brand=')) {
    cliBrand = arg.slice('--brand='.length)
  } else {
    passthroughArgs.push(arg)
  }
}

function writeCashWebSignIn(distDir) {
  const source = path.join(appDir, 'src/cashweb-sign-in')
  const output = path.join(distDir, 'cashweb-sign-in-assets')
  fs.mkdirSync(output, { recursive: true })
  buildSync({
    entryPoints: [path.join(source, 'web.ts')],
    bundle: true,
    minify: true,
    platform: 'browser',
    target: 'es2020',
    outfile: path.join(output, 'web.js'),
  })
  for (const name of ['sign-in.html', 'style.css']) {
    fs.copyFileSync(path.join(source, name), path.join(output, name))
  }
}

const RAPTURE_DEFAULT_BASE_CHAIN = 'lotus-testnet'

function isMainnetRpcChain(rpcChain) {
  return typeof rpcChain === 'string' && rpcChain.trim().endsWith('-mainnet')
}

function buildBrandTarget(brandSlug, customDistDir) {
  const env = {
    ...process.env,
    ...(brandSlug ? { APP_BRAND: brandSlug } : {}),
    ...(customDistDir ? { APP_DIST_DIR: customDistDir } : {}),
  }
  const resolved = resolveAppBrand(env)
  if (
    resolved.id === 'rapture' &&
    !(env.QCLI_FRANK_BASE_CHAIN || '').trim() &&
    !isMainnetRpcChain(env.QCLI_MONAD_RPC_CHAIN)
  ) {
    env.QCLI_FRANK_BASE_CHAIN = RAPTURE_DEFAULT_BASE_CHAIN
  }
  console.log(
    `[build:pwa] Building brand "${resolved.productName}" (${resolved.id})${
      customDistDir ? ` -> ${customDistDir}` : ''
    }${
      env.QCLI_FRANK_BASE_CHAIN
        ? ` [base-chain: ${env.QCLI_FRANK_BASE_CHAIN}]`
        : ''
    }`,
  )
  const res = spawnSync(
    'yarn',
    ['vite', 'build', '--mode', 'pwa', ...passthroughArgs],
    {
      cwd: appDir,
      stdio: 'inherit',
      env: {
        ...env,
        APP_MODE: 'pwa',
      },
    },
  )
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
  // Vite copies public/docs fallback. Replace it with the built docs in this build's output.
  const docs = spawnSync('yarn', ['docs:dist'], {
    cwd: path.resolve(appDir, '..'),
    stdio: 'inherit',
    env: {
      ...env,
      DOCS_OUT_DIR: path.resolve(
        appDir,
        env.APP_DIST_DIR || 'dist/pwa',
        'docs',
      ),
    },
  })
  if (docs.status !== 0) {
    process.exit(docs.status ?? 1)
  }
  if (resolved.id === 'rapture') {
    writeCashWebSignIn(path.resolve(appDir, env.APP_DIST_DIR || 'dist/pwa'))
  }
  if (!skipExtensions) {
    const extRes = spawnSync(
      process.execPath,
      [path.join(__dirname, 'build-extension.mjs'), '--skip-pwa-build'],
      {
        cwd: appDir,
        stdio: 'inherit',
        env,
      },
    )
    if ((extRes.status ?? 0) !== 0) {
      process.exit(extRes.status ?? 1)
    }
  }
}

if (allBrands) {
  for (const brandId of Object.keys(BUILTIN_BRANDS)) {
    buildBrandTarget(brandId, `dist/pwa-${brandId}`)
  }
} else {
  buildBrandTarget(cliBrand, process.env.APP_DIST_DIR)
}
