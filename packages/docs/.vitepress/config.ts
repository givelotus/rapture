import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'
import brandConfig from '../../../app/config/brand.cjs'
import { markdownItKatex } from './theme/markdown-katex'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const base = process.env.DOCS_BASE || '/docs/'
const brand = brandConfig.resolveAppBrand()
const docsName = `${brand.productName} & CashWeb`
// VitePress renders its navigation, hero, and footer labels as HTML.
const brandNameHtml = brand.productName
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
const docsNameHtml = `${brandNameHtml} &amp; CashWeb`
const logoFile = 'brand-logo.png'
const logoPath = `${base.replace(/\/?$/, '/')}${logoFile}`
const logo = readFileSync(
  path.resolve(
    __dirname,
    '../../../app/src/assets',
    brand.publicIcons['icons/favicon-32x32.png'] ??
      brand.publicIcons['icons/icon-128x128.png'],
  ),
)
const marketingOrigin = process.env.DOCS_MARKETING_ORIGIN
const marketingDocsUrl = marketingOrigin
  ? new URL(base, marketingOrigin)
  : undefined
const cashwebSpecPage = 'protocol/cashweb-full-spec.md'
const cashwebSpecSource = new URL(
  'https://github.com/givelotus/rapture/blob/main/docs/CASHWEB-PROTOCOL-SPEC.md',
)

export default withMermaid(
  defineConfig({
    title: docsName,
    description:
      'Protocol Specifications, High-Assurance Architecture, and Developer Documentation',
    base,
    outDir:
      process.env.DOCS_OUT_DIR ||
      path.resolve(__dirname, '../../../app/public/docs'),
    cleanUrls: true,
    lastUpdated: true,

    sitemap: marketingDocsUrl
      ? {
          hostname: marketingDocsUrl.href,
          transformItems(items) {
            return [
              { url: new URL('/', marketingDocsUrl).href },
              ...items.map(item => ({
                ...item,
                url: new URL(item.url, marketingDocsUrl).href,
              })),
            ]
          },
        }
      : undefined,
    transformHead({ page }) {
      if (!marketingDocsUrl || page === '404.md') return []

      const route = page.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')
      return [
        [
          'link',
          { rel: 'canonical', href: new URL(route, marketingDocsUrl).href },
        ],
      ]
    },
    transformPageData({ relativePath, frontmatter }) {
      if (relativePath === 'index.md') {
        return {
          frontmatter: {
            ...frontmatter,
            hero: { ...frontmatter.hero, name: docsNameHtml },
          },
        }
      }
      if (relativePath === 'guide/introduction.md') {
        return { title: `${docsName} Developer Guide`, titleTemplate: false }
      }
    },
    buildEnd({ outDir }) {
      writeFileSync(path.join(outDir, logoFile), logo)
    },

    head: [
      ['link', { rel: 'icon', type: 'image/png', href: logoPath }],
      [
        'link',
        {
          rel: 'stylesheet',
          href: 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css',
        },
      ],
      ['meta', { name: 'theme-color', content: brand.themeColor }],
    ],

    markdown: {
      lineNumbers: true,
      config: md => {
        md.use(markdownItKatex)
        // The included spec's links refer to the repository files beside its source.
        md.core.ruler.after('inline', 'cashweb-spec-source-links', state => {
          if (state.env.relativePath !== cashwebSpecPage) return

          for (const block of state.tokens) {
            for (const token of block.children ?? []) {
              if (token.type !== 'link_open') continue
              const href = token.attrGet('href')
              if (!href || /^(#|\/|[a-z][a-z0-9+.-]*:)/i.test(href)) continue

              const sourceUrl = new URL(href, cashwebSpecSource)
              if (sourceUrl.pathname.endsWith('/')) {
                sourceUrl.pathname = sourceUrl.pathname.replace(
                  '/blob/main/',
                  '/tree/main/',
                )
              }
              token.attrSet('href', sourceUrl.href)
            }
          }
        })
      },
    },

    mermaid: {
      theme: 'dark',
      securityLevel: 'loose',
    },

    vite: {
      plugins: [
        {
          name: 'docs-brand-logo',
          configureServer(server) {
            server.middlewares.use(logoPath, (_request, response) => {
              response.setHeader('Content-Type', 'image/png')
              response.end(logo)
            })
          },
        },
      ],
      optimizeDeps: {
        include: ['fastdom', 'mermaid'],
      },
    },

    themeConfig: {
      logo: `/${logoFile}`,
      siteTitle: `${brandNameHtml} Docs`,

      search: {
        provider: 'local',
        options: {
          detailedView: true,
        },
      },

      nav: [
        { text: 'Guide', link: '/guide/introduction' },
        { text: 'Protocol Specs', link: '/protocol/dns-routing' },
        {
          text: 'AVU Energy Standard',
          link: '/architecture/avu-energy-oracle',
        },
        { text: 'CBOR & CDDL', link: '/cbor/spec' },
        { text: 'Architecture', link: '/architecture/clustered-relay' },
        { text: 'Client SDKs', link: '/sdks/frank-codec' },
      ],

      sidebar: [
        {
          text: `${docsNameHtml} Guide`,
          collapsed: false,
          items: [
            {
              text: 'Introduction & Architecture Overview',
              link: '/guide/introduction',
            },
          ],
        },
        {
          text: 'Core Protocol Specifications',
          collapsed: false,
          items: [
            {
              text: 'Open Handle Discovery (open-handle/1)',
              link: '/protocol/open-handle-discovery',
            },
            {
              text: 'Dual-Protocol DNS Routing (Legacy SRV + MX)',
              link: '/protocol/dns-routing',
            },
            {
              text: 'Forwarding Envelope (Type 13)',
              link: '/protocol/forwarding-envelope',
            },
            {
              text: 'Encrypted Blob Storage & Attachments',
              link: '/protocol/blob-storage',
            },
            {
              text: 'Cashweb Protocol Overview',
              link: '/protocol/cashweb-spec',
            },
            {
              text: 'CashWeb Protocol Specification',
              link: '/protocol/cashweb-full-spec',
            },
            {
              text: 'Continue with Rapture',
              link: '/sdks/cashweb-sign-in',
            },
            {
              text: 'DKSAP Stamp Derivation & DLEQ',
              link: '/protocol/stamp-derivation',
            },
            {
              text: 'Cross-Chain Atomic Swaps',
              link: '/protocol/atomic-swaps',
            },
            {
              text: 'Codex32 Paper Backup & Recovery',
              link: '/protocol/codex32-backup',
            },
            {
              text: 'Ambient Privacy & Graph Entropy',
              link: '/protocol/ambient-privacy',
            },
          ],
        },
        {
          text: 'Thermodynamic Energy Standard (AVU)',
          collapsed: false,
          items: [
            {
              text: 'AVU Specification & PoW Derivation',
              link: '/architecture/avu-energy-oracle',
            },
          ],
        },
        {
          text: 'Deterministic CBOR v1 (FRNK)',
          collapsed: false,
          items: [
            { text: 'Specification Overview', link: '/cbor/spec' },
            {
              text: 'Common Schema (common.cddl)',
              link: '/cbor/common-cddl',
            },
            {
              text: 'Direct Message Schema (direct-message.cddl)',
              link: '/cbor/dm-cddl',
            },
            {
              text: 'Directory Schema (directory.cddl)',
              link: '/cbor/directory-cddl',
            },
            { text: 'Test Vectors & Conformance', link: '/cbor/vectors' },
          ],
        },
        {
          text: 'Relay & Backend Infrastructure',
          collapsed: false,
          items: [
            {
              text: 'Clustered Relay Architecture',
              link: '/architecture/clustered-relay',
            },
            {
              text: 'Backend Daemon Topology',
              link: '/architecture/backend-topology',
            },
            {
              text: 'Inbound/Outbound Email Gateway',
              link: '/architecture/email-gateway',
            },
            {
              text: 'Prometheus Metrics & Health',
              link: '/architecture/metrics',
            },
          ],
        },
        {
          text: 'Client & Backend SDKs',
          collapsed: false,
          items: [
            {
              text: '@frank/codec (TS CBOR Reference)',
              link: '/sdks/frank-codec',
            },
            {
              text: 'frank-cbor (Rust Zero-Copy Parser)',
              link: '/sdks/rust-cbor',
            },
            { text: '@frank/cashweb (Client SDK)', link: '/sdks/cashweb' },
            {
              text: '@frank/wallet (EVM + UTXO Engine)',
              link: '/sdks/wallet',
            },
            {
              text: '@frank/crypto-box (AEAD & KEM)',
              link: '/sdks/crypto-box',
            },
            {
              text: '@frank/nakamoto (Typed UTXO Engine)',
              link: '/sdks/nakamoto',
            },
            {
              text: '@frank/bot-framework (Autonomous Bot SDK)',
              link: '/sdks/bot-framework',
            },
            {
              text: '@frank/threshold-ecdsa (2-Party Threshold ECDSA)',
              link: '/sdks/threshold-ecdsa',
            },
            {
              text: '@frank/adaptor-signatures (ECDSA Adaptor Signatures)',
              link: '/sdks/adaptor-signatures',
            },
            {
              text: '@frank/joint-signer (Pluggable 2-Party Signer)',
              link: '/sdks/joint-signer',
            },
          ],
        },
      ],

      footer: {
        message: `${docsNameHtml} High-Assurance Protocol Documentation`,
        copyright: 'Copyright © 2026 Contributors. Licensed under MIT.',
      },
    },
  }),
)
