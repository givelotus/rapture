import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import nodePolyfills from 'rollup-plugin-polyfill-node'
import inject from '@rollup/plugin-inject'
import stdLibBrowser from 'node-stdlib-browser'
import { generateSW } from 'workbox-build'
import publicClientEnv from './config/public-client-env.cjs'
import relayDevProxyConfig from './config/relay-dev-proxy.cjs'
import brandConfig from './config/brand.cjs'
import manualChunksConfig from './config/manual-chunks.cjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const { filterPublicClientEnv } = publicClientEnv
const { relayDevProxy } = relayDevProxyConfig
const { resolveAppBrand } = brandConfig
const { resolveManualChunk, stripSourceMappingUrlComments } = manualChunksConfig

function resolveGitCommitHash(env: Record<string, string | undefined>): string {
  if (env.QCLI_GIT_COMMIT_HASH) return env.QCLI_GIT_COMMIT_HASH
  for (const p of [
    path.join(__dirname, 'private-build/source.json'),
    path.join(__dirname, '../private-build/source.json'),
  ]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
      const hash =
        parsed.public_source_sha || parsed.commitSha || parsed.resolvedOrigin
      if (hash) return hash
    } catch {
      // ignore missing source.json
    }
  }
  try {
    return execSync('git rev-parse HEAD', { cwd: __dirname }).toString().trim()
  } catch {
    return 'unknown'
  }
}

const CJS_FILES = ['**/*.cjs']

function protobufCjsInterop(): Plugin {
  return {
    name: 'frank:protobuf-cjs-interop',
    transform(code, id) {
      if (!id.endsWith('_pb.js')) return null
      return {
        code: `import __jspb__ from 'google-protobuf'
const module = { exports: {} }
const exports = module.exports
function require(name) {
  if (name === 'google-protobuf') return __jspb__
  throw new Error('protobufCjsInterop: unexpected require(' + JSON.stringify(name) + ') in ' + ${JSON.stringify(
    id,
  )})
}
${code}
export default module.exports
`,
        map: null,
      }
    },
  }
}

let isDocsDevRunningCache: boolean | null = null
let lastDocsDevCheckTime = 0

function checkDocsDevServer(port: number, timeout = 100): Promise<boolean> {
  const now = Date.now()
  if (now - lastDocsDevCheckTime < 2000 && isDocsDevRunningCache !== null) {
    return Promise.resolve(isDocsDevRunningCache)
  }
  return new Promise(resolve => {
    const s = net.createConnection({ port, host: '127.0.0.1', timeout })
    const onDone = (success: boolean) => {
      s.destroy()
      isDocsDevRunningCache = success
      lastDocsDevCheckTime = Date.now()
      resolve(success)
    }
    s.on('connect', () => onDone(true))
    s.on('error', () => onDone(false))
    s.on('timeout', () => onDone(false))
  })
}

function serveDocsPlugin(): Plugin {
  const docsDir = path.resolve(__dirname, 'public/docs')
  const docsDevPort = Number(
    process.env.FRANK_DOCS_DEV_PORT || process.env.FRANK_DOCS_PORT || 5173,
  )
  return {
    name: 'frank:serve-docs',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || ''
        const [pathname, search] = rawUrl.split('?')
        if (!pathname.startsWith('/docs')) return next()

        const devRunning = await checkDocsDevServer(docsDevPort)
        if (devRunning) return next()

        if (pathname === '/docs') {
          res.writeHead(301, {
            Location: '/docs/' + (search ? '?' + search : ''),
          })
          res.end()
          return
        }

        const subPath = pathname.slice('/docs/'.length)
        const candidate = path.join(docsDir, subPath)

        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return next()
        }

        if (fs.existsSync(path.join(candidate, 'index.html'))) {
          const suffix = pathname.endsWith('/') ? 'index.html' : '/index.html'
          req.url = pathname + suffix + (search ? '?' + search : '')
          return next()
        }

        if (fs.existsSync(candidate + '.html')) {
          req.url = pathname + '.html' + (search ? '?' + search : '')
          return next()
        }

        if (fs.existsSync(path.join(docsDir, '404.html'))) {
          req.url = '/docs/404.html' + (search ? '?' + search : '')
          return next()
        }

        next()
      })
    },
  }
}

interface BrandConfig {
  id: string
  productName: string
  shortName: string
  description: string
  themeColor: string
  backgroundColor: string
  pwaId?: string
  defaultColorScheme?: string
  accountSyncOrigin?: string
  heroLogo: string
  sidebarLogo: string
  wordmark?: string
  lightArtwork?: { icon: string; wordmark: string }
  palette?: {
    light: { background: string; accentText?: string }
    dark: { background: string; accentText?: string }
  }
  publicIcons?: Record<string, string>
}

function renderIndexHtml(html: string, brand: BrandConfig): string {
  const vars = {
    productName: brand.productName,
    productDescription: brand.description,
    brandId: brand.id,
    startupColorScheme: brand.defaultColorScheme ?? 'system',
    hasLightBrandArtwork: Boolean(brand.lightArtwork),
    startupLightBackground:
      brand.palette?.light.background ?? brand.backgroundColor,
    startupLightAccent: brand.palette?.light.accentText ?? brand.themeColor,
    startupDarkBackground: brand.palette?.dark.background ?? '#121212',
    startupDarkAccent: brand.palette?.dark.accentText ?? '#fff',
  }

  let result = html
  // Evaluate <% if (...) { %> ... <% } else { %> ... <% } %> blocks
  result = result.replace(
    /<%\s*if\s*\(([^)]+)\)\s*\{\s*%>([\s\S]*?)<%\s*\}\s*else\s*\{\s*%>([\s\S]*?)<%\s*\}\s*%>/g,
    (_match, cond, ifBody, elseBody) => {
      const fn = new Function(...Object.keys(vars), `return Boolean(${cond})`)
      return fn(...Object.values(vars)) ? ifBody : elseBody
    },
  )
  // Evaluate <%= expr %> expressions
  result = result.replace(/<%=\s*([^%]+?)\s*%>/g, (_match, expr) => {
    const fn = new Function(...Object.keys(vars), `return (${expr})`)
    return String(fn(...Object.values(vars)) ?? '')
  })
  return result
}

function indexHtmlEjsPlugin(
  brand: BrandConfig,
  appMode: 'pwa' | 'spa' | 'electron',
): Plugin {
  return {
    name: 'frank:index-html-ejs',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        let rendered = renderIndexHtml(html, brand)
        if (appMode !== 'pwa') {
          rendered = rendered.replace(
            /\s*<link[^>]*\brel=["']?manifest["']?[^>]*>/gi,
            '',
          )
        }
        return rendered
      },
    },
  }
}

function brandPublicIconsPlugin(brand: BrandConfig): Plugin {
  const assetsDir = path.resolve(__dirname, 'src/assets')
  const iconEntries = Object.entries(brand.publicIcons || {})
  return {
    name: 'app:brand-public-icons',
    configureServer(server) {
      if (iconEntries.length === 0) return
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0].replace(/^\/+/, '')
        const mappedRel = brand.publicIcons?.[pathname]
        if (!mappedRel) return next()
        const absPath = path.join(assetsDir, mappedRel)
        if (!fs.existsSync(absPath)) return next()
        const ext = path.extname(absPath).toLowerCase()
        const mime =
          ext === '.svg'
            ? 'image/svg+xml'
            : ext === '.ico'
            ? 'image/x-icon'
            : 'image/png'
        res.setHeader('Content-Type', mime)
        fs.createReadStream(absPath).pipe(res)
      })
    },
    writeBundle(options) {
      const outDir = options?.dir
      if (!outDir || iconEntries.length === 0) return
      for (const [publicRel, assetRel] of iconEntries) {
        const srcPath = path.join(assetsDir, assetRel)
        const destPath = path.join(outDir, publicRel)
        if (fs.existsSync(srcPath)) {
          fs.mkdirSync(path.dirname(destPath), { recursive: true })
          fs.copyFileSync(srcPath, destPath)
        }
      }
    },
  }
}

function brandPushWorkerPlugin(brand: BrandConfig): Plugin {
  const pushWorker = fs.readFileSync(
    path.resolve(__dirname, 'src-pwa/push-sw.js'),
    'utf8',
  )
  return {
    name: 'app:brand-push-worker',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'push-sw.js',
        source: `var appProductName = ${JSON.stringify(
          brand.productName,
        )};\n${pushWorker}`,
      })
    },
  }
}

function pwaManifestAndWorkboxPlugin(
  brand: BrandConfig,
  outDir: string,
): Plugin {
  const baseManifestPath = path.resolve(__dirname, 'src-pwa/manifest.json')
  return {
    name: 'app:pwa-manifest-and-workbox',
    apply: 'build',
    async closeBundle() {
      const manifest = JSON.parse(fs.readFileSync(baseManifestPath, 'utf8'))
      if (brand.pwaId) manifest.id = brand.pwaId
      manifest.name = brand.productName
      manifest.short_name = brand.shortName
      manifest.description = brand.description
      manifest.theme_color = brand.themeColor
      manifest.background_color = brand.backgroundColor
      manifest.display = 'standalone'
      manifest.display_override = ['standalone', 'minimal-ui']
      fs.writeFileSync(
        path.join(outDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2) + '\n',
      )

      await generateSW({
        globDirectory: outDir,
        swDest: path.join(outDir, 'sw.js'),
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,json,wasm}'],
        globIgnores: [
          '**/*.map',
          'sw.js',
          'workbox-*.js',
          'push-sw.js',
          'docs/**',
          'downloads/**',
          'cashweb-sign-in-assets/**',
        ],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [
          /sw\.js$/,
          /workbox-(.)*\.js$/,
          /^\/(?:pay|secure)\//,
          /^\/onboard\/claim\//,
          /^\/docs(?:\/|$)/,
          /^\/downloads(?:\/|$)/,
          /^\/sign-in(?:[/?]|$)/,
          /^\/cashweb-sign-in-assets(?:\/|$)/,
        ],
        skipWaiting: false,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        importScripts: ['push-sw.js'],
      })
    },
  }
}

function stripDanglingSourcemapsPlugin(isDev: boolean): Plugin {
  return {
    name: 'frank:strip-dangling-sourcemaps',
    transform(code) {
      if (typeof code !== 'string' || !code.includes('sourceMappingURL=')) {
        return null
      }
      return {
        code: stripSourceMappingUrlComments(code),
        map: null,
      }
    },
    generateBundle(_options, bundle) {
      if (isDev) return
      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith('.map')) {
          delete bundle[fileName]
          continue
        }
        if (item && item.type === 'chunk' && typeof item.code === 'string') {
          item.code = stripSourceMappingUrlComments(item.code)
          item.map = null
        } else if (
          item &&
          item.type === 'asset' &&
          typeof item.source === 'string' &&
          (fileName.endsWith('.js') || fileName.endsWith('.css'))
        ) {
          item.source = stripSourceMappingUrlComments(item.source)
        }
      }
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const loadedEnv = loadEnv(mode, __dirname, '')
  const mergedEnv: Record<string, string | undefined> = {
    ...loadedEnv,
    ...process.env,
  }
  const activeBrand: BrandConfig = resolveAppBrand(mergedEnv)
  const commitHash = resolveGitCommitHash(mergedEnv)
  const isDev = command === 'serve'

  const appMode: 'pwa' | 'spa' | 'electron' =
    mergedEnv.APP_MODE === 'electron' || mode === 'electron'
      ? 'electron'
      : mergedEnv.APP_MODE === 'spa' || mode === 'spa'
      ? 'spa'
      : 'pwa'

  const outDir = mergedEnv.APP_DIST_DIR
    ? path.resolve(__dirname, mergedEnv.APP_DIST_DIR)
    : appMode === 'electron'
    ? path.resolve(__dirname, 'dist/electron/UnPackaged')
    : appMode === 'spa'
    ? path.resolve(__dirname, 'dist/spa')
    : path.resolve(__dirname, 'dist/pwa')

  const rawClientEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(mergedEnv)) {
    if (key.startsWith('QCLI_') && value !== undefined) {
      rawClientEnv[`import.meta.env.${key}`] = JSON.stringify(value)
    }
  }
  rawClientEnv['import.meta.env.QCLI_GIT_COMMIT_HASH'] =
    JSON.stringify(commitHash)
  rawClientEnv['import.meta.env.QCLI_APP_BRAND'] = JSON.stringify(
    activeBrand.id,
  )
  rawClientEnv['import.meta.env.QCLI_APP_BRAND_NAME'] = JSON.stringify(
    activeBrand.productName,
  )
  rawClientEnv['import.meta.env.QCLI_ACCOUNT_SYNC_ORIGIN'] = JSON.stringify(
    activeBrand.accountSyncOrigin ?? '',
  )
  const publicClientDefines = filterPublicClientEnv(rawClientEnv, 'client')

  const globalPolyfills = nodePolyfills({
    include: null,
    exclude: CJS_FILES,
  }) as unknown as Plugin
  const globalInject = inject({
    Buffer: ['buffer', 'Buffer'],
    process: 'process',
    exclude: CJS_FILES,
  }) as unknown as Plugin

  return {
    root: __dirname,
    base: appMode === 'electron' ? './' : '/',
    envPrefix: [],
    define: {
      ...publicClientDefines,
      __APP_MODE__: JSON.stringify(appMode),
      __VUE_OPTIONS_API__: JSON.stringify(true),
      __VUE_PROD_DEVTOOLS__: JSON.stringify(false),
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: JSON.stringify(false),
      __INTLIFY_JIT_COMPILATION__: JSON.stringify(true),
      __INTLIFY_DROP_MESSAGE_COMPILER__: JSON.stringify(false),
    },
    plugins: [
      vue(),
      indexHtmlEjsPlugin(activeBrand, appMode),
      globalPolyfills,
      globalInject,
      protobufCjsInterop(),
      serveDocsPlugin(),
      brandPublicIconsPlugin(activeBrand),
      ...(appMode === 'pwa'
        ? [
            brandPushWorkerPlugin(activeBrand),
            pwaManifestAndWorkboxPlugin(activeBrand, outDir),
          ]
        : []),
      stripDanglingSourcemapsPlugin(isDev),
    ],
    resolve: {
      alias: {
        ...stdLibBrowser,
        '@brand-wordmark': path.resolve(
          __dirname,
          'src/assets',
          activeBrand.wordmark ?? activeBrand.heroLogo,
        ),
        '@brand-light-wordmark.png': path.resolve(
          __dirname,
          'src/assets',
          activeBrand.lightArtwork?.wordmark ??
            activeBrand.wordmark ??
            activeBrand.heroLogo,
        ),
        '@brand-light-icon.png': path.resolve(
          __dirname,
          'src/assets',
          activeBrand.lightArtwork?.icon ?? activeBrand.heroLogo,
        ),
        '@brand-hero-logo': path.resolve(
          __dirname,
          'src/assets',
          activeBrand.heroLogo,
        ),
        '@brand-sidebar-logo': path.resolve(
          __dirname,
          'src/assets',
          activeBrand.sidebarLogo,
        ),
        'bn.js': path.resolve(__dirname, '../packages/bn.js/lib/bn.js'),
        '@frank/account-recovery': path.resolve(
          __dirname,
          '../packages/account-recovery/src/index.ts',
        ),
        '@frank/account-vault': path.resolve(
          __dirname,
          '../packages/account-vault/src/index.ts',
        ),
        '@frank/domain-roots': path.resolve(
          __dirname,
          '../packages/domain-roots/src/index.ts',
        ),
        '@frank/codex32': path.resolve(
          __dirname,
          '../packages/codex32/src/index.ts',
        ),
        '@frank/cashweb': path.resolve(__dirname, '../packages/cashweb'),
        '@frank/wallet': path.resolve(__dirname, '../packages/wallet'),
        '@frank/price-feeds': path.resolve(
          __dirname,
          '../packages/price-feeds/src',
        ),
        '@frank/crypto-box': path.resolve(
          __dirname,
          '../packages/crypto-box/dist/index.js',
        ),
        '@frank/codec/cashweb-sign-in': path.resolve(
          __dirname,
          '../packages/frank-codec/src/cashweb-sign-in.ts',
        ),
        '@frank/codec': path.resolve(__dirname, '../packages/frank-codec/src'),
        'components': path.resolve(__dirname, 'src/components'),
        'layouts': path.resolve(__dirname, 'src/layouts'),
        'pages': path.resolve(__dirname, 'src/pages'),
        'assets': path.resolve(__dirname, 'src/assets'),
        'boot': path.resolve(__dirname, 'src/boot'),
        'stores': path.resolve(__dirname, 'src/stores'),
        'src': path.resolve(__dirname, 'src'),
        'app': __dirname,
      },
    },
    optimizeDeps: {
      include: [
        'bn.js',
        'bitcore-lib-xpi',
        'atob',
        'bluebird',
        'btoa',
        'crypto',
        'dompurify',
        'events',
        'node-emoji',
        'qrcode.vue',
        'vcf',
        'vue-i18n',
      ],
    },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2020',
      sourcemap: isDev,
      rollupOptions: {
        output: {
          sourcemap: isDev,
          manualChunks: resolveManualChunk,
        },
      },
    },
    server: {
      open: true,
      port: 8080,
      allowedHosts: true,
      fs: {
        strict: false,
      },
      proxy: {
        ...relayDevProxy(process.env, {
          FRANK_DEMO_RELAY_PORT: loadedEnv.FRANK_DEMO_RELAY_PORT,
          QCLI_MONAD_RELAY_BASE_URL: loadedEnv.QCLI_MONAD_RELAY_BASE_URL,
          QCLI_E2E_DEMO_RELAY_URL: loadedEnv.QCLI_E2E_DEMO_RELAY_URL,
        }),
        '/docs': {
          target: `http://127.0.0.1:${
            process.env.FRANK_DOCS_DEV_PORT ||
            process.env.FRANK_DOCS_PORT ||
            5173
          }`,
          changeOrigin: true,
          ws: true,
          async bypass(req) {
            const docsDevPort = Number(
              process.env.FRANK_DOCS_DEV_PORT ||
                process.env.FRANK_DOCS_PORT ||
                5173,
            )
            const devRunning = await checkDocsDevServer(docsDevPort)
            if (!devRunning) {
              return req.url
            }
            return null
          },
        },
      },
    },
  }
})
