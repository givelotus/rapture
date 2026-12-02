import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from 'vitepress'
import brandConfig from '../../../app/config/brand.cjs'

const docsRoot = fileURLToPath(new URL('../', import.meta.url))
const appAssets = new URL('../../../app/src/assets/', import.meta.url)

for (const [brandId, productName] of [
  ['rapture', 'Rapture'],
  ['signet', 'Signet'],
  [undefined, 'Frank'],
]) {
  test(`documentation uses the app profile for ${productName}`, async t => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'cashweb-docs-brand-'))
    t.after(() => rmSync(outDir, { recursive: true, force: true }))
    const env = {
      APP_BRAND: brandId,
      QCLI_APP_BRAND: undefined,
      APP_BRAND_NAME: undefined,
      QCLI_APP_BRAND_NAME: undefined,
      DOCS_OUT_DIR: outDir,
      DOCS_BASE: '/docs/',
    }
    for (const [key, value] of Object.entries(env)) {
      const previous = process.env[key]
      t.after(() => {
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      })
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }

    const config = await resolveConfig(docsRoot, 'build', 'production')
    const expectedName = `${productName} & CashWeb`
    assert.equal(config.site.title, expectedName)
    assert.equal(config.site.themeConfig.siteTitle, `${productName} Docs`)
    assert.equal(config.site.themeConfig.logo, '/brand-logo.png')
    assert.ok(
      config.site.head.some(
        ([tag, attrs]) =>
          tag === 'link' &&
          attrs.rel === 'icon' &&
          attrs.href === '/docs/brand-logo.png',
      ),
    )
    const home = config.transformPageData({
      relativePath: 'index.md',
      frontmatter: { hero: { text: 'Documentation' } },
    })
    assert.deepEqual(home.frontmatter.hero, {
      name: `${productName} &amp; CashWeb`,
      text: 'Documentation',
    })
    const guide = config.transformPageData({
      relativePath: 'guide/introduction.md',
      frontmatter: {},
    })
    assert.equal(guide.title, `${expectedName} Developer Guide`)
    assert.equal(config.outDir, outDir)
    config.buildEnd(config)
    const icon =
      brandConfig.resolveAppBrand().publicIcons['icons/favicon-32x32.png']
    assert.deepEqual(
      readFileSync(path.join(outDir, 'brand-logo.png')),
      readFileSync(new URL(icon, appAssets)),
    )
  })
}
