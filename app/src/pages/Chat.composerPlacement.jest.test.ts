/** @jest-environment node */
// The layout shell already reserves space for the open drawer. The in-flow footer
// shares the conversation's horizontal bounds and moves with the mobile keyboard.
import fs from 'fs'
import path from 'path'
import * as sass from 'sass'
import { parse } from '@vue/compiler-sfc'

const SRC = path.join(__dirname, '..')

function scopedCss(file: string): string {
  const { descriptor } = parse(fs.readFileSync(file, 'utf8'), {
    filename: file,
  })
  return descriptor.styles
    .map(style =>
      style.lang === 'scss'
        ? sass.compileString(style.content, { syntax: 'scss' }).css
        : style.content,
    )
    .join('\n')
}

/** Declarations of every rule whose selector list targets the composer footer box itself
 * (`sass` output is flat: `selectors { decls }`). */
function composerFooterDecls(css: string): Record<string, string> {
  const decls: Record<string, string> = {}
  for (const [, selectors, body] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const own = selectors.split(',').some(s => /\.chat-footer$/.test(s.trim()))
    if (!own) continue
    for (const decl of body.split(';')) {
      const colon = decl.indexOf(':')
      if (colon < 0) continue
      decls[decl.slice(0, colon).trim()] = decl.slice(colon + 1).trim()
    }
  }
  return decls
}

it('keeps the composer in the conversation column without a second drawer offset', () => {
  const decls = composerFooterDecls(scopedCss(path.join(SRC, 'pages/Chat.vue')))
  expect(decls.position).toMatch(/^relative/)
  expect(decls.left).toMatch(/^auto/)
  expect(decls.width).toMatch(/^auto/)
  expect(decls['margin-left']).toBeUndefined()
  expect(decls['padding-left']).toBeUndefined()
})

it('no global stylesheet re-places the composer footer', () => {
  const appScss = fs.readFileSync(path.join(SRC, 'css/app.scss'), 'utf8')
  const css = sass.compileString(appScss, {
    syntax: 'scss',
    loadPaths: [path.join(SRC, 'css')],
  }).css
  expect(composerFooterDecls(css)).toEqual({})
})

/** (ids, classes/attributes/pseudo-classes, types) of a plain compound selector chain. */
function specificity(selector: string): [number, number, number] {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length
  const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? [])
    .length
  const types = (
    selector.replace(/[#.:][\w-]+|\[[^\]]+\]/g, ' ').match(/[a-z][\w-]*/gi) ??
    []
  ).length
  return [ids, classes, types]
}
const outranks = (a: number[], b: number[]) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** Selectors (as compiled) of the rules that set `bottom` on a footer with !important. */
function footerBottomSelectors(css: string): string[] {
  const out: string[] = []
  for (const [, selectors, body] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (!/(^|;)\s*bottom:[^;]*!important/.test(body)) continue
    for (const s of selectors.split(',')) {
      if (/\.(ui-footer|q-footer|chat-footer|chat-input-bar)$/.test(s.trim()))
        out.push(s.trim())
    }
  }
  return out
}

it('the composer rule outranks the global keyboard `bottom` on .ui-layout .ui-footer', () => {
  // A scoped rule gains the component's [data-v-…] attribute on its last compound selector.
  const own = footerBottomSelectors(scopedCss(path.join(SRC, 'pages/Chat.vue')))
    .filter(s => /\.chat-footer$/.test(s))
    .map(s => `${s}[data-v-x]`)
  expect(own.length).toBeGreaterThan(0)

  const appScss = fs.readFileSync(path.join(SRC, 'css/app.scss'), 'utf8')
  const globals = [
    ...footerBottomSelectors(
      sass.compileString(appScss, {
        syntax: 'scss',
        loadPaths: [path.join(SRC, 'css')],
      }).css,
    ),
    ...footerBottomSelectors(
      scopedCss(path.join(SRC, 'layouts/MainLayout.vue')),
    ),
  ].filter(s => /\.ui-footer$/.test(s))
  expect(globals).toContain('.ui-layout .ui-footer')

  expect(specificity('.ui-layout .ui-footer')).toEqual([0, 2, 0])
  for (const ours of own) {
    for (const theirs of globals) {
      expect([ours, outranks(specificity(ours), specificity(theirs))]).toEqual([
        ours,
        true,
      ])
    }
  }
})
