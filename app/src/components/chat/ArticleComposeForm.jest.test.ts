/** @jest-environment jsdom */

import fs from 'node:fs'
import path from 'node:path'
import { mount } from '@vue/test-utils'
import type { ArticlePayload } from '@frank/wallet/message-item-plugins/article'
import ArticleComposeForm from './ArticleComposeForm.vue'

describe('ArticleComposeForm', () => {
  it('uses shared MarkdownEditor with compact icon-only toolbar and no visible Markdown Body label', async () => {
    const wrapper = mount(ArticleComposeForm, {
      props: {
        initialArticleId: 'art-layout-01',
        initialAuthorName: 'Ada Lovelace',
      },
    })

    expect(wrapper.find('[data-testid="markdown-editor"]').exists()).toBe(true)
    expect(
      wrapper.find('[data-testid="article-compose-toolbar"]').exists(),
    ).toBe(true)

    // No visible "Markdown Body" label rendered above the textarea
    const visibleLabels = wrapper
      .findAll('label')
      .map(el => el.text().trim())
      .filter(Boolean)
    expect(visibleLabels).not.toContain('Markdown Body')

    // Screen-reader aria-label is still present on the textarea
    const textarea = wrapper.find(
      '[data-testid="article-compose-body"] textarea',
    )
    expect(textarea.exists()).toBe(true)
    expect(textarea.attributes('aria-label')).toBe('Markdown Body')

    // Toolbar buttons are compact icon-only (no text labels inflating toolbar width)
    for (const id of [
      'bold',
      'italic',
      'heading',
      'quote',
      'code',
      'list',
      'link',
    ]) {
      const btn = wrapper.find(`[data-testid="article-toolbar-${id}"]`)
      expect(btn.exists()).toBe(true)
      expect(btn.text().trim()).toBe('')
      expect(btn.attributes('aria-label')).toBeTruthy()
    }

    // Inline Write / Preview tab works inside the composer
    await textarea.setValue('# Draft\n\n**Hello** world')
    await wrapper
      .find('[data-testid="markdown-editor-tab-preview"]')
      .trigger('click')
    expect(
      wrapper.find('[data-testid="markdown-editor-preview"]').html(),
    ).toContain('<strong>Hello</strong>')

    // Switch back to Write, set title, and emit send payload
    await wrapper
      .find('[data-testid="markdown-editor-tab-write"]')
      .trigger('click')
    await wrapper
      .find('[data-testid="article-compose-title"] input')
      .setValue('Compact Composer')
    await wrapper
      .find('[data-testid="article-compose-submit"]')
      .trigger('click')

    const emitted = wrapper.emitted('send')?.[0]?.[0] as
      ArticlePayload | undefined
    expect(emitted).toBeDefined()
    expect(emitted?.title).toBe('Compact Composer')
    expect(emitted?.markdownBody).toBe('# Draft\n\n**Hello** world')
  })

  it('constrains card width to its container without viewport-based vw overflow or negative gutter margins', () => {
    const source = fs.readFileSync(
      path.join(__dirname, 'ArticleComposeForm.vue'),
      'utf8',
    )
    expect(source).toContain('width: 100%;')
    expect(source).toContain('max-width: 100%;')
    expect(source).toContain('min-width: 0;')
    expect(source).toContain('box-sizing: border-box;')
    expect(source).toContain('overflow-x: hidden;')
    expect(source).not.toMatch(/width:\s*min\([^)]*vw/)
    expect(source).not.toContain('q-gutter-sm')
  })
})
