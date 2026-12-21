<template>
  <div class="markdown-editor" data-testid="markdown-editor">
    <div
      class="markdown-editor__toolbar"
      role="toolbar"
      :aria-label="toolbarAriaLabel"
      :data-testid="toolbarTestId"
    >
      <div class="markdown-editor__actions">
        <UiTooltip
          v-for="tool in toolbarActions"
          :key="tool.id"
          :content="tool.tooltip"
        >
          <UiButton
            flat
            dense
            round
            size="sm"
            :icon="tool.icon"
            :aria-label="tool.ariaLabel"
            :title="tool.tooltip"
            :disable="disable || activeTab === 'preview'"
            :data-testid="tool.testId"
            class="markdown-editor__toolbar-btn"
            @mousedown.prevent
            @click="applyFormat(tool.id)"
          />
        </UiTooltip>
        <slot name="toolbar-end" />
      </div>

      <div
        v-if="showPreviewTab"
        class="markdown-editor__tabs"
        role="tablist"
        :aria-label="tabsAriaLabel"
      >
        <button
          type="button"
          role="tab"
          class="markdown-editor__tab"
          :class="{ 'markdown-editor__tab--active': activeTab === 'write' }"
          :aria-selected="activeTab === 'write'"
          data-testid="markdown-editor-tab-write"
          @click="activeTab = 'write'"
        >
          {{ writeTabLabel }}
        </button>
        <button
          type="button"
          role="tab"
          class="markdown-editor__tab"
          :class="{ 'markdown-editor__tab--active': activeTab === 'preview' }"
          :aria-selected="activeTab === 'preview'"
          data-testid="markdown-editor-tab-preview"
          @click="activeTab = 'preview'"
        >
          {{ previewTabLabel }}
        </button>
      </div>
    </div>

    <slot name="before-input" />

    <UiInput
      v-if="activeTab === 'write'"
      ref="bodyInput"
      :model-value="modelValue"
      outlined
      type="textarea"
      :rows="rows"
      :disable="disable"
      :placeholder="placeholder"
      :aria-label="resolvedAriaLabel"
      :input-style="textareaInlineStyle"
      :data-testid="inputTestId"
      class="markdown-editor__input"
      @update:model-value="onModelUpdate"
      @paste="$emit('paste', $event)"
      @drop="$emit('drop', $event)"
      @focus="$emit('focus', $event)"
      @blur="$emit('blur', $event)"
    />

    <div
      v-else
      class="markdown-editor__preview"
      :style="previewInlineStyle"
      :data-testid="previewTestId"
    >
      <slot name="preview" :content="modelValue">
        <div
          v-if="modelValue.trim().length > 0"
          v-external-images
          class="mdstyle markdown-editor__preview-content"
          v-html="renderedPreviewHtml"
        />
        <div
          v-else
          class="text-caption markdown-editor__preview-empty"
          data-testid="markdown-editor-preview-empty"
        >
          {{ resolvedEmptyPreviewText }}
        </div>
      </slot>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, type CSSProperties } from 'vue'
import { UiButton, UiInput, UiTooltip } from 'src/components/ui'
import { renderMarkdown } from 'src/utils/markdown'

export type MarkdownFormatAction =
  'bold' | 'italic' | 'heading' | 'quote' | 'code' | 'list' | 'link'

interface ToolbarButtonDescriptor {
  id: MarkdownFormatAction
  icon: string
  tooltip: string
  ariaLabel: string
  testId: string
}

export default defineComponent({
  name: 'MarkdownEditor',
  components: {
    UiButton,
    UiInput,
    UiTooltip,
  },
  props: {
    modelValue: {
      type: String,
      default: '',
    },
    placeholder: {
      type: String,
      default: '',
    },
    ariaLabel: {
      type: String,
      default: '',
    },
    minHeight: {
      type: String,
      default: '180px',
    },
    maxHeight: {
      type: String,
      default: '360px',
    },
    rows: {
      type: Number,
      default: 8,
    },
    disable: {
      type: Boolean,
      default: false,
    },
    showPreviewTab: {
      type: Boolean,
      default: true,
    },
    dark: {
      type: Boolean,
      default: false,
    },
    lineBreaks: {
      type: Boolean,
      default: false,
    },
    emptyPreviewText: {
      type: String,
      default: '',
    },
    toolbarTestId: {
      type: String,
      default: 'markdown-editor-toolbar',
    },
    toolbarButtonTestIdPrefix: {
      type: String,
      default: 'markdown-toolbar-',
    },
    inputTestId: {
      type: String,
      default: 'markdown-editor-input',
    },
    previewTestId: {
      type: String,
      default: 'markdown-editor-preview',
    },
  },
  emits: ['update:modelValue', 'paste', 'drop', 'focus', 'blur'],
  data() {
    return {
      activeTab: 'write' as 'write' | 'preview',
    }
  },
  computed: {
    toolbarAriaLabel(): string {
      return this.translate('markdownEditor.toolbar', 'Formatting toolbar')
    },
    tabsAriaLabel(): string {
      return this.translate('markdownEditor.toolbar', 'Formatting toolbar')
    },
    writeTabLabel(): string {
      return this.translate('markdownEditor.writeTab', 'Write')
    },
    previewTabLabel(): string {
      return this.translate('markdownEditor.previewTab', 'Preview')
    },
    resolvedAriaLabel(): string {
      if (this.ariaLabel.trim().length > 0) {
        return this.ariaLabel
      }
      return this.translate('markdownEditor.bodyAriaLabel', 'Markdown body')
    },
    resolvedEmptyPreviewText(): string {
      if (this.emptyPreviewText.trim().length > 0) {
        return this.emptyPreviewText
      }
      return this.translate(
        'markdownEditor.emptyPreview',
        'Nothing to preview yet.',
      )
    },
    textareaInlineStyle(): CSSProperties {
      return {
        minHeight: this.minHeight,
        maxHeight: this.maxHeight,
        lineHeight: '1.6',
        overflowY: 'auto',
        overscrollBehavior: 'auto',
        resize: 'vertical',
        width: '100%',
        minWidth: '0',
        boxSizing: 'border-box',
      }
    },
    previewInlineStyle(): CSSProperties {
      return {
        minHeight: this.minHeight,
        maxHeight: this.maxHeight,
      }
    },
    renderedPreviewHtml(): string {
      return renderMarkdown(this.modelValue, this.dark, this.lineBreaks)
    },
    toolbarActions(): ToolbarButtonDescriptor[] {
      const prefix = this.toolbarButtonTestIdPrefix
      return [
        {
          id: 'bold',
          icon: 'format_bold',
          tooltip: this.translate('markdownEditor.bold', 'Bold'),
          ariaLabel: this.translate(
            'markdownEditor.boldAria',
            'Insert bold text',
          ),
          testId: `${prefix}bold`,
        },
        {
          id: 'italic',
          icon: 'format_italic',
          tooltip: this.translate('markdownEditor.italic', 'Italic'),
          ariaLabel: this.translate(
            'markdownEditor.italicAria',
            'Insert italic text',
          ),
          testId: `${prefix}italic`,
        },
        {
          id: 'heading',
          icon: 'title',
          tooltip: this.translate('markdownEditor.heading', 'Heading'),
          ariaLabel: this.translate(
            'markdownEditor.headingAria',
            'Insert heading',
          ),
          testId: `${prefix}heading`,
        },
        {
          id: 'quote',
          icon: 'format_quote',
          tooltip: this.translate('markdownEditor.quote', 'Quote'),
          ariaLabel: this.translate('markdownEditor.quoteAria', 'Insert quote'),
          testId: `${prefix}quote`,
        },
        {
          id: 'code',
          icon: 'code',
          tooltip: this.translate('markdownEditor.code', 'Code'),
          ariaLabel: this.translate('markdownEditor.codeAria', 'Insert code'),
          testId: `${prefix}code`,
        },
        {
          id: 'list',
          icon: 'format_list_bulleted',
          tooltip: this.translate('markdownEditor.list', 'Bullet list'),
          ariaLabel: this.translate(
            'markdownEditor.listAria',
            'Insert bullet list',
          ),
          testId: `${prefix}list`,
        },
        {
          id: 'link',
          icon: 'link',
          tooltip: this.translate('markdownEditor.link', 'Link'),
          ariaLabel: this.translate('markdownEditor.linkAria', 'Insert link'),
          testId: `${prefix}link`,
        },
      ]
    },
  },
  methods: {
    translate(
      key: string,
      fallback: string,
      values?: Record<string, unknown>,
    ): string {
      const internal = (
        this as unknown as {
          $?: {
            appContext?: {
              config?: { globalProperties?: Record<string, unknown> }
            }
          }
        }
      ).$
      const gp = internal?.appContext?.config?.globalProperties
      const t = gp?.$t as
        ((k: string, v?: Record<string, unknown>) => string) | undefined
      if (typeof t === 'function') {
        try {
          const result = t.call(this, key, values)
          if (
            typeof result === 'string' &&
            result !== key &&
            result.length > 0
          ) {
            return result
          }
        } catch {
          return fallback
        }
      }
      return fallback
    },
    onModelUpdate(value: unknown) {
      this.$emit('update:modelValue', typeof value === 'string' ? value : '')
    },
    getTextareaElement(): HTMLTextAreaElement | null {
      const refObj = this.$refs.bodyInput as
        | HTMLTextAreaElement
        | {
            $el?: HTMLElement
            nativeEl?: HTMLTextAreaElement | HTMLInputElement | null
            getNativeElement?: () => HTMLElement
          }
        | undefined
      if (!refObj) return null
      if (
        typeof HTMLTextAreaElement !== 'undefined' &&
        refObj instanceof HTMLTextAreaElement
      ) {
        return refObj
      }
      if ('nativeEl' in refObj && refObj.nativeEl?.tagName === 'TEXTAREA') {
        return refObj.nativeEl as HTMLTextAreaElement
      }
      if (
        'getNativeElement' in refObj &&
        typeof refObj.getNativeElement === 'function'
      ) {
        const el = refObj.getNativeElement()
        if (el && el.tagName === 'TEXTAREA') return el as HTMLTextAreaElement
      }
      if ('$el' in refObj && refObj.$el) {
        if (refObj.$el.tagName === 'TEXTAREA') {
          return refObj.$el as HTMLTextAreaElement
        }
        const nested = refObj.$el.querySelector?.('textarea')
        if (nested) return nested
      }
      return null
    },
    focus() {
      this.getTextareaElement()?.focus()
    },
    applyFormat(action: MarkdownFormatAction) {
      if (this.disable || this.activeTab !== 'write') return
      const textarea = this.getTextareaElement()
      const current = this.modelValue
      const start =
        textarea && typeof textarea.selectionStart === 'number'
          ? textarea.selectionStart
          : current.length
      const end =
        textarea && typeof textarea.selectionEnd === 'number'
          ? textarea.selectionEnd
          : current.length
      const selected = current.slice(start, end)
      const before = current.slice(0, start)
      const after = current.slice(end)
      const needsLeadingNewline =
        before.length > 0 && !before.endsWith('\n') ? '\n' : ''

      let insertion = ''
      switch (action) {
        case 'bold':
          insertion = `**${
            selected || this.translate('markdownEditor.sampleBold', 'bold text')
          }**`
          break
        case 'italic':
          insertion = `*${
            selected ||
            this.translate('markdownEditor.sampleItalic', 'italic text')
          }*`
          break
        case 'heading':
          insertion = `${needsLeadingNewline}## ${
            selected ||
            this.translate('markdownEditor.sampleHeading', 'Section heading')
          }\n`
          break
        case 'quote':
          insertion = `${needsLeadingNewline}> ${
            selected ||
            this.translate('markdownEditor.sampleQuote', 'Quoted insight')
          }\n`
          break
        case 'code':
          if (selected.includes('\n')) {
            insertion = `${needsLeadingNewline}\`\`\`\n${selected}\n\`\`\`\n`
          } else {
            insertion = `\`${
              selected || this.translate('markdownEditor.sampleCode', 'code')
            }\``
          }
          break
        case 'list':
          insertion = `${needsLeadingNewline}- ${
            selected ||
            this.translate('markdownEditor.sampleListItem', 'List item')
          }\n`
          break
        case 'link':
          insertion = `[${
            selected ||
            this.translate('markdownEditor.sampleLinkText', 'link text')
          }](https://example.com)`
          break
      }

      const nextValue = `${before}${insertion}${after}`
      const cursorPos = before.length + insertion.length
      this.$emit('update:modelValue', nextValue)
      void this.$nextTick(() => {
        const el = this.getTextareaElement()
        if (el && typeof el.setSelectionRange === 'function') {
          el.focus()
          el.setSelectionRange(cursorPos, cursorPos)
        }
      })
    },
  },
})
</script>

<style lang="scss" scoped>
.markdown-editor {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border-radius: 10px;
}

.markdown-editor__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 4px 8px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.18);
  border-bottom: none;
  border-radius: 10px 10px 0 0;
}

.markdown-editor__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.markdown-editor__toolbar-btn {
  border-radius: 6px;
  color: #334155;
  flex-shrink: 0;
}

.markdown-editor__tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.06);
  flex-shrink: 0;
}

.markdown-editor__tab {
  appearance: none;
  border: none;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;

  &:hover {
    color: #0f172a;
  }

  &--active {
    background: #ffffff;
    color: #0f172a;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
  }
}

.markdown-editor__input {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;

  :deep(.ui-input__inner),
  :deep(.ui-input__control) {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    box-sizing: border-box;
  }

  :deep(.ui-input__control) {
    border-top-left-radius: 0 !important;
    border-top-right-radius: 0 !important;
  }

  :deep(textarea.ui-input__textarea) {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    overflow-y: auto;
    overscroll-behavior: auto;
  }
}

.markdown-editor__preview {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 12px 14px;
  border: 1px solid rgba(15, 23, 42, 0.18);
  border-radius: 0 0 10px 10px;
  background: #ffffff;
  overflow-y: auto;
  overscroll-behavior: auto;
  overflow-wrap: anywhere;
}

.markdown-editor__preview-content {
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}

.markdown-editor__preview-empty {
  color: var(--q-color-text-secondary, #64748b);
}

.body--dark .markdown-editor {
  .markdown-editor__toolbar {
    background: #1e293b;
    border-color: rgba(255, 255, 255, 0.18);
  }

  .markdown-editor__toolbar-btn {
    color: #e2e8f0;
  }

  .markdown-editor__tabs {
    background: rgba(255, 255, 255, 0.08);
  }

  .markdown-editor__tab {
    color: #cbd5e1;

    &:hover {
      color: #f8fafc;
    }

    &--active {
      background: #0f172a;
      color: #f8fafc;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
    }
  }

  .markdown-editor__preview {
    background: #0f172a;
    border-color: rgba(255, 255, 255, 0.18);
    color: #f8fafc;
  }
}
</style>
