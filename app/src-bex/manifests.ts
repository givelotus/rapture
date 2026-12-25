export type ExtensionTarget = 'chrome' | 'firefox' | 'safari'

export interface ExtensionContentScript {
  matches: string[]
  js: string[]
  run_at: 'document_start' | 'document_idle' | 'document_end'
  world?: 'MAIN' | 'ISOLATED'
}

export const EXTENSION_CONTENT_MATCHES = [
  'https://*/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
]

export const EXTENSION_STORE_CONTENT_MATCHES = ['https://*/*']

export function buildContentScripts(
  target: ExtensionTarget = 'chrome',
  storeBuild = false,
): ExtensionContentScript[] {
  const matches = storeBuild
    ? [...EXTENSION_STORE_CONTENT_MATCHES]
    : [...EXTENSION_CONTENT_MATCHES]
  if (target === 'safari') {
    return [
      {
        matches,
        js: ['content.js'],
        run_at: 'document_start',
      },
    ]
  }
  return [
    {
      matches: [...matches],
      js: ['inpage.js'],
      run_at: 'document_start',
      world: 'MAIN',
    },
    {
      matches: [...matches],
      js: ['content.js'],
      run_at: 'document_start',
      world: 'ISOLATED',
    },
  ]
}

/**
 * Toolbar/extension icons. These are transparent marks published by the brand
 * build (config/brands.json `publicIcons` -> vite.config.ts
 * brandPublicIconsPlugin). The `icons/icon-*.png` launcher icons are opaque
 * ink-on-paper squares for home screens and must not be used here: browsers
 * (Safari especially) draw them as a coloured square in the toolbar.
 */
export const EXTENSION_ICONS: Record<string, string> = {
  '16': 'icons/extension-16x16.png',
  '32': 'icons/extension-32x32.png',
  '48': 'icons/extension-48x48.png',
  '64': 'icons/extension-64x64.png',
  '128': 'icons/extension-128x128.png',
}

/**
 * Safari draws a greyscale (single-ink) toolbar icon as a mask, tinted with the system accent on
 * a highlight square while the extension is active on the page. Its icons carry real colour so it
 * shows them as they are: the same mark in Carnelian (scripts/generate-safari-toolbar-icons.cjs,
 * published by config/brands.json `publicIcons`).
 */
export const SAFARI_EXTENSION_ICONS: Record<string, string> = {
  '16': 'icons/extension-safari-16x16.png',
  '32': 'icons/extension-safari-32x32.png',
  '64': 'icons/extension-safari-64x64.png',
  '128': 'icons/extension-safari-128x128.png',
}

/**
 * Toolbar paths have no query string. The Safari shell embeds the app in a
 * fixed-size frame so its content-sized popup does not repeatedly measure the
 * app's layout. extension-boot.js records popup mode before the app boots.
 */
export const EXTENSION_POPUP_PATH = 'index.html'
export const SAFARI_POPUP_PATH = 'popup.html'

export interface ExtensionManifestOptions {
  geckoId?: string
  storeBuild?: boolean
}

export function buildExtensionManifest(
  target: ExtensionTarget,
  version = '0.4.2',
  productName = 'Frank',
  options: ExtensionManifestOptions = {},
): Record<string, unknown> {
  const storeBuild = Boolean(options.storeBuild)
  const contentMatches = storeBuild
    ? [...EXTENSION_STORE_CONTENT_MATCHES]
    : [...EXTENSION_CONTENT_MATCHES]
  const baseAction = {
    default_popup: EXTENSION_POPUP_PATH,
    default_title: productName,
    default_icon: { ...EXTENSION_ICONS },
  }
  const baseManifest: Record<string, unknown> = {
    manifest_version: 3,
    name: productName,
    version,
    description: `${productName} encrypted messenger, privacy pool, and dApp bridge companion`,
    icons: { ...EXTENSION_ICONS },
    action: baseAction,
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    host_permissions: contentMatches,
    content_scripts: buildContentScripts(target, storeBuild),
  }

  if (target === 'chrome') {
    return {
      ...baseManifest,
      permissions: [
        'storage',
        'sidePanel',
        'activeTab',
        'scripting',
        'offscreen',
        'alarms',
      ],
      background: {
        service_worker: 'background.js',
        type: 'module',
      },
      side_panel: {
        default_path: 'index.html?extMode=sidepanel',
      },
    }
  }

  if (target === 'firefox') {
    return {
      ...baseManifest,
      browser_specific_settings: {
        gecko: {
          id: options.geckoId || 'frank@signet.mx',
          strict_min_version: '140.0',
          data_collection_permissions: {
            required: ['none'],
          },
        },
      },
      permissions: ['storage', 'activeTab', 'scripting', 'alarms'],
      background: {
        scripts: ['background.js'],
        type: 'module',
      },
      sidebar_action: {
        default_panel: 'index.html?extMode=sidebar',
        default_title: productName,
        default_icon: { ...EXTENSION_ICONS },
      },
    }
  }

  if (target === 'safari') {
    return {
      ...baseManifest,
      icons: { ...SAFARI_EXTENSION_ICONS },
      action: {
        ...baseAction,
        default_popup: SAFARI_POPUP_PATH,
        default_icon: { ...SAFARI_EXTENSION_ICONS },
      },
      permissions: ['storage', 'activeTab', 'scripting', 'alarms'],
      background: {
        service_worker: 'background.js',
      },
      web_accessible_resources: [
        {
          resources: ['inpage.js'],
          matches: ['<all_urls>'],
        },
      ],
    }
  }

  throw new Error(`Unsupported extension target: ${String(target)}`)
}
