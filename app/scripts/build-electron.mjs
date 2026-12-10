import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import brandConfig from '../config/brand.cjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, '..')
const { resolveAppBrand } = brandConfig

const rawArgs = process.argv.slice(2)
const skipPackage = rawArgs.includes('--unpackaged-only')

const env = {
  ...process.env,
  APP_MODE: 'electron',
}
const activeBrand = resolveAppBrand(env)
const outDir = path.resolve(appDir, 'dist/electron/UnPackaged')

console.log(
  `[build:electron] Building renderer for "${activeBrand.productName}" (${activeBrand.id}) -> ${outDir}`,
)

const viteRes = spawnSync('yarn', ['vite', 'build', '--mode', 'electron'], {
  cwd: appDir,
  stdio: 'inherit',
  env,
})
if ((viteRes.status ?? 0) !== 0) {
  process.exit(viteRes.status ?? 1)
}

buildSync({
  entryPoints: [path.join(appDir, 'src-electron/electron-main.js')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron', 'electron-windows-badge'],
  outfile: path.join(outDir, 'electron-main.mjs'),
})

buildSync({
  entryPoints: [path.join(appDir, 'src-electron/electron-preload.js')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  outfile: path.join(outDir, 'electron-preload.cjs'),
})

const assetsSrc = path.join(appDir, 'src-electron/electron-assets')
const assetsDest = path.join(outDir, 'electron-assets')
if (fs.existsSync(assetsSrc)) {
  fs.cpSync(assetsSrc, assetsDest, { recursive: true })
}

const rootPkg = JSON.parse(
  fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'),
)
const electronPkg = {
  name: rootPkg.name,
  version: rootPkg.version,
  description: activeBrand.description,
  productName: activeBrand.productName,
  author: rootPkg.author,
  private: true,
  type: 'module',
  main: 'electron-main.mjs',
  dependencies: {
    'electron-windows-badge':
      rootPkg.dependencies['electron-windows-badge'] || '^1.1.0',
  },
}
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify(electronPkg, null, 2) + '\n',
)

if (!skipPackage) {
  const builderBin = path.join(
    appDir,
    'src-electron/node_modules/.bin/electron-builder',
  )
  const builderConfig = {
    appId: activeBrand.appId,
    productName: activeBrand.productName,
    directories: {
      app: outDir,
      output: path.resolve(appDir, 'dist/electron/Packaged'),
    },
    mac: {
      icon: path.join(appDir, 'src-electron/electron-assets/icons/icon.icns'),
    },
    extraFiles: [
      {
        from: path.join(appDir, 'src-electron/electron-assets/icons'),
        to: 'resources/icons',
      },
    ],
    publish: [],
    linux: {
      category: 'Utility',
      target: 'AppImage',
      icon: path.join(
        appDir,
        'src-electron/electron-assets/icons/linux-512x512.png',
      ),
    },
  }
  const configPath = path.join(
    appDir,
    'dist/electron/electron-builder.generated.json',
  )
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, JSON.stringify(builderConfig, null, 2) + '\n')

  if (fs.existsSync(builderBin)) {
    const buildRes = spawnSync(builderBin, ['--config', configPath], {
      cwd: appDir,
      stdio: 'inherit',
      env,
    })
    if ((buildRes.status ?? 0) !== 0) {
      process.exit(buildRes.status ?? 1)
    }
  } else {
    console.log(
      '[build:electron] UnPackaged bundle ready (install src-electron devDependencies to run electron-builder packaging).',
    )
  }
}
