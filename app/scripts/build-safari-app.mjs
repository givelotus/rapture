import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import brandConfig from '../config/brand.cjs'

const { resolveAppBrand } = brandConfig

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, '..')

export function resolveSafariAppConfig(env = process.env) {
  const brand = resolveAppBrand(env)
  const appName =
    brand.safariAppName ||
    (brand.id === 'frank' ? 'Frank Wallet' : brand.productName)
  const bundleIdentifier =
    brand.safariBundleIdentifier ||
    (brand.id === 'frank' ? 'mx.signet.frank.safari' : `${brand.appId}.safari`)
  return { brand, appName, bundleIdentifier }
}

function runOrExit(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: appDir,
    stdio: 'inherit',
    env,
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

export function buildSafariApp(argv = process.argv.slice(2)) {
  const { appName, bundleIdentifier } = resolveSafariAppConfig()
  const developerDir =
    process.env.DEVELOPER_DIR || '/Applications/Xcode.app/Contents/Developer'
  const xcodeEnv = { ...process.env, DEVELOPER_DIR: developerDir }

  runOrExit(
    process.execPath,
    [
      path.join(__dirname, 'build-extension.mjs'),
      '--target=safari',
      ...argv,
    ],
    process.env,
  )

  const distExtensionsDir = process.env.APP_EXTENSIONS_DIST_DIR
    ? path.resolve(appDir, process.env.APP_EXTENSIONS_DIST_DIR)
    : path.join(appDir, 'dist', 'extensions')
  const safariDist = path.join(distExtensionsDir, 'safari')
  const xcodeLocation = path.join(distExtensionsDir, 'safari-xcode')

  runOrExit(
    'xcrun',
    [
      'safari-web-extension-converter',
      safariDist,
      '--project-location',
      xcodeLocation,
      '--app-name',
      appName,
      '--bundle-identifier',
      bundleIdentifier,
      '--swift',
      '--force',
      '--no-open',
    ],
    xcodeEnv,
  )

  const xcodeproj = path.join(xcodeLocation, appName, `${appName}.xcodeproj`)
  runOrExit(
    'xcodebuild',
    [
      '-project',
      xcodeproj,
      '-scheme',
      `${appName} (macOS)`,
      '-configuration',
      'Debug',
      'CODE_SIGN_IDENTITY=-',
      'CODE_SIGNING_REQUIRED=NO',
      'CODE_SIGNING_ALLOWED=NO',
      'build',
    ],
    xcodeEnv,
  )
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) ===
    fs.realpathSync(fileURLToPath(import.meta.url))
) {
  buildSafariApp()
}
