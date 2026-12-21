/** @jest-environment jsdom */

import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import MarkdownEditor from './MarkdownEditor.vue'

describe('MarkdownEditor', () => {
  it('renders a compact icon-only formatting toolbar without visible button labels or a visible Markdown Body label', () => {
    const wrapper = mount(MarkdownEditor, {
      props: {
        modelValue: '',
        ariaLabel: 'Markdown Body',
        placeholder: 'Write here…',
      },
    })

    const toolbar = wrapper.find('[data-testid="markdown-editor-toolbar"]')
    expect(toolbar.exists()).toBe(true)

    const toolIds = [
      'bold',
      'italic',
      'heading',
      'quote',
      'code',
      'list',
      'link',
    ]
    for (const id of toolIds) {
      const btn = wrapper.find(`[data-testid="markdown-toolbar-${id}"]`)
      expect(btn.exists()).toBe(true)
      expect(btn.attributes('aria-label')).toBeTruthy()
      expect(btn.attributes('title')).toBeTruthy()
      // Icon-only: no visible text label inflating toolbar width
      expect(btn.text().trim()).toBe('')
    }

    // No visible <label> above the textarea; screen reader label lives on textarea aria-label
    expect(wrapper.find('label').exists()).toBe(false)
    const textarea = wrapper.find(
      '[data-testid="markdown-editor-input"] textarea',
    )
    expect(textarea.exists()).toBe(true)
    expect(textarea.attributes('aria-label')).toBe('Markdown Body')

    const styleAttr = textarea.attributes('style') ?? ''
    expect(styleAttr).toContain('overflow-y: auto')
    expect(styleAttr).toContain('min-width: 0')
    expect(styleAttr).toContain('width: 100%')
    expect(wrapper.vm.textareaInlineStyle.overscrollBehavior).toBe('auto')
  })

  it('applies all 7 markdown formatting actions and wraps selected text', async () => {
    const Host = defineComponent({
      components: { MarkdownEditor },
      data() {
        return { value: 'hello world' }
      },
      render() {
        return h(MarkdownEditor, {
          'modelValue': this.value,
          'onUpdate:modelValue': (next: string) => {
            this.value = next
          },
        })
      },
    })

    const wrapper = mount(Host)
    const textareaEl = wrapper.find('textarea').element as HTMLTextAreaElement
    textareaEl.setSelectionRange(0, 5)

    await wrapper.find('[data-testid="markdown-toolbar-bold"]').trigger('click')
    expect(wrapper.vm.value).toBe('**hello** world')

    // Reset and test multiline code block wrapping
    wrapper.vm.value = 'line1\nline2'
    await wrapper.vm.$nextTick()
    textareaEl.setSelectionRange(0, 11)
    await wrapper.find('[data-testid="markdown-toolbar-code"]').trigger('click')
    expect(wrapper.vm.value).toBe('```\nline1\nline2\n```\n')

    // Test inserting defaults when nothing is selected
    wrapper.vm.value = ''
    await wrapper.vm.$nextTick()
    for (const id of ['heading', 'italic', 'quote', 'list', 'link']) {
      await wrapper
        .find(`[data-testid="markdown-toolbar-${id}"]`)
        .trigger('click')
    }
    expect(wrapper.vm.value).toContain('## Section heading')
    expect(wrapper.vm.value).toContain('*italic text*')
    expect(wrapper.vm.value).toContain('> Quoted insight')
    expect(wrapper.vm.value).toContain('- List item')
    expect(wrapper.vm.value).toContain('[link text](https://example.com)')
  })

  it('toggles between Write and Preview tabs, renders sanitized Markdown, and disables toolbar in Preview', async () => {
    const wrapper = mount(MarkdownEditor, {
      props: {
        modelValue:
          '# Title\n\n**Bold** and [safe](https://example.com) and [bad](javascript:alert(1))',
      },
    })

    const writeTab = wrapper.find('[data-testid="markdown-editor-tab-write"]')
    const previewTab = wrapper.find(
      '[data-testid="markdown-editor-tab-preview"]',
    )
    expect(writeTab.attributes('aria-selected')).toBe('true')
    expect(previewTab.attributes('aria-selected')).toBe('false')
    expect(wrapper.find('[data-testid="markdown-editor-input"]').exists()).toBe(
      true,
    )

    await previewTab.trigger('click')
    expect(writeTab.attributes('aria-selected')).toBe('false')
    expect(previewTab.attributes('aria-selected')).toBe('true')
    expect(wrapper.find('[data-testid="markdown-editor-input"]').exists()).toBe(
      false,
    )

    const preview = wrapper.find('[data-testid="markdown-editor-preview"]')
    expect(preview.exists()).toBe(true)
    expect(preview.html()).toContain('<strong>Bold</strong>')
    expect(preview.html()).toContain('https://example.com')
    expect(preview.html()).not.toContain('javascript:')

    // Toolbar buttons disabled in Preview mode
    const boldBtn = wrapper.find('[data-testid="markdown-toolbar-bold"]')
    expect(boldBtn.attributes('disabled')).toBeDefined()

    // Switch back to Write
    await writeTab.trigger('click')
    expect(wrapper.find('[data-testid="markdown-editor-input"]').exists()).toBe(
      true,
    )
  })

  it('shows empty preview message when body is blank and supports extension slots', async () => {
    const wrapper = mount(MarkdownEditor, {
      props: {
        modelValue: '   ',
        emptyPreviewText: 'Custom empty state',
      },
      slots: {
        'toolbar-end': '<button data-testid="custom-toolbar-btn">Img</button>',
        'before-input': '<div data-testid="custom-chips">Chips</div>',
      },
    })

    expect(wrapper.find('[data-testid="custom-toolbar-btn"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-testid="custom-chips"]').exists()).toBe(true)

    await wrapper
      .find('[data-testid="markdown-editor-tab-preview"]')
      .trigger('click')
    expect(
      wrapper.find('[data-testid="markdown-editor-preview-empty"]').text(),
    ).toBe('Custom empty state')
  })
})
