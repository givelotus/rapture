<template>
  <UiCard class="article-compose-card" data-testid="article-compose-form">
    <UiCardSection class="article-compose-header">
      <div
        class="text-h6 text-weight-bold article-compose-heading"
        data-testid="article-compose-heading"
      >
        {{ headingText }}
      </div>
      <UiButton
        flat
        dense
        no-caps
        color="primary"
        class="article-compose-preview-btn"
        :label="previewToggleLabel"
        :aria-label="previewToggleLabel"
        data-testid="article-compose-preview-toggle"
        @click="showPreview = !showPreview"
      />
    </UiCardSection>

    <UiSeparator />

    <UiCardSection v-if="!showPreview" class="article-compose-fields">
      <UiInput
        v-model="title"
        outlined
        dense
        class="article-compose-field"
        :maxlength="200"
        :label="titleLabel"
        :placeholder="titlePlaceholder"
        data-testid="article-compose-title"
      />

      <div class="article-compose-meta-grid">
        <UiInput
          v-model="summary"
          outlined
          dense
          class="article-compose-field"
          :maxlength="500"
          :label="summaryLabel"
          :placeholder="summaryPlaceholder"
          data-testid="article-compose-summary"
        />
        <UiInput
          v-model="authorName"
          outlined
          dense
          class="article-compose-field"
          :maxlength="120"
          :label="authorLabel"
          :placeholder="authorPlaceholder"
          data-testid="article-compose-author"
        />
      </div>

      <MarkdownEditor
        v-model="markdownBody"
        :placeholder="bodyPlaceholder"
        :aria-label="bodyAriaLabel"
        :empty-preview-text="emptyPreviewText"
        toolbar-test-id="article-compose-toolbar"
        toolbar-button-test-id-prefix="article-toolbar-"
        input-test-id="article-compose-body"
      />

      <UiInput
        v-model="tagsInput"
        outlined
        dense
        class="article-compose-field"
        :label="tagsLabel"
        :placeholder="tagsPlaceholder"
        data-testid="article-compose-tags"
      />

      <div
        v-if="validationError"
        class="text-negative text-caption"
        role="alert"
        data-testid="article-compose-error"
      >
        {{ validationError }}
      </div>
    </UiCardSection>

    <UiCardSection
      v-else
      class="article-compose-preview-section"
      data-testid="article-compose-preview"
    >
      <article-reader-pane
        v-if="previewPayload"
        :article="previewPayload"
        @close="showPreview = false"
      />
      <div
        v-else
        class="text-caption article-compose-empty-preview"
        data-testid="article-compose-preview-empty"
      >
        {{ emptyPreviewText }}
      </div>
    </UiCardSection>

    <UiSeparator />

    <UiCardActions
      align="right"
      class="q-px-md q-py-sm article-compose-actions"
    >
      <UiButton
        flat
        no-caps
        :label="cancelLabel"
        :aria-label="cancelLabel"
        data-testid="article-compose-cancel"
        @click="onCancel"
      />
      <UiButton
        unelevated
        no-caps
        color="primary"
        class="article-compose-submit-btn"
        :disable="!canSubmit"
        :label="sendLabel"
        :aria-label="sendLabel"
        data-testid="article-compose-submit"
        @click="onSubmit"
      />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import {
  ARTICLE_MAX_BODY_UTF8_BYTES,
  ARTICLE_MAX_TAGS,
  ARTICLE_MAX_TAG_CHARS,
  readArticlePayload,
  type ArticlePayload,
} from '@frank/wallet/message-item-plugins/article'
import MarkdownEditor from 'src/components/common/MarkdownEditor.vue'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiInput,
  UiSeparator,
} from 'src/components/ui'
import ArticleReaderPane from './ArticleReaderPane.vue'

export default defineComponent({
  name: 'ArticleComposeForm',
  components: {
    ArticleReaderPane,
    MarkdownEditor,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiInput,
    UiSeparator,
  },
  props: {
    initialAuthorName: {
      type: String,
      default: '',
    },
    initialArticleId: {
      type: String,
      default: '',
    },
  },
  emits: ['send', 'cancel'],
  data() {
    return {
      title: '',
      summary: '',
      authorName: this.initialAuthorName,
      markdownBody: '',
      tagsInput: '',
      showPreview: false,
      validationError: '',
    }
  },
  computed: {
    parsedTags(): string[] {
      return this.tagsInput
        .split(',')
        .map(tag => tag.trim().replace(/^#+/, '').trim())
        .filter(tag => tag.length > 0)
    },
    canSubmit(): boolean {
      return this.title.trim().length > 0 && this.markdownBody.trim().length > 0
    },
    previewPayload(): ArticlePayload | null {
      try {
        return this.buildPayload()
      } catch {
        return null
      }
    },
    headingText(): string {
      return this.translate('article.composeHeading', 'Compose Article')
    },
    previewToggleLabel(): string {
      return this.showPreview
        ? this.translate('article.editMarkdown', 'Edit Markdown')
        : this.translate('article.previewArticle', 'Preview')
    },
    titleLabel(): string {
      return this.translate('article.titleLabel', 'Title')
    },
    titlePlaceholder(): string {
      return this.translate('article.titlePlaceholder', 'Article headline')
    },
    summaryLabel(): string {
      return this.translate('article.summaryLabel', 'Summary (optional)')
    },
    summaryPlaceholder(): string {
      return this.translate(
        'article.summaryPlaceholder',
        'Short preview shown in the conversation',
      )
    },
    authorLabel(): string {
      return this.translate('article.authorLabel', 'Author (optional)')
    },
    authorPlaceholder(): string {
      return this.translate('article.authorPlaceholder', 'Author or pen name')
    },
    bodyAriaLabel(): string {
      return this.translate('article.bodyLabel', 'Markdown Body')
    },
    bodyPlaceholder(): string {
      return this.translate(
        'article.bodyPlaceholder',
        '# Heading\n\nWrite your article in Markdown…',
      )
    },
    tagsLabel(): string {
      return this.translate(
        'article.tagsLabel',
        'Tags (optional, comma-separated)',
      )
    },
    tagsPlaceholder(): string {
      return this.translate('article.tagsPlaceholder', 'privacy, protocol')
    },
    emptyPreviewText(): string {
      return this.translate(
        'article.emptyPreview',
        'Enter a title and Markdown body to preview the article.',
      )
    },
    cancelLabel(): string {
      return this.translate('article.cancel', 'Cancel')
    },
    sendLabel(): string {
      return this.translate('article.sendArticle', 'Send Article')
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
    generateArticleId(): string {
      if (this.initialArticleId && this.initialArticleId.trim().length > 0) {
        return this.initialArticleId.trim().slice(0, 64)
      }
      const rand = Math.random().toString(36).slice(2, 10)
      return `art-${Date.now().toString(36)}-${rand}`.slice(0, 64)
    },
    buildPayload(): ArticlePayload {
      const candidate: ArticlePayload = {
        schemaVersion: 1,
        articleId: this.generateArticleId(),
        title: this.title.trim(),
        markdownBody: this.markdownBody,
        publishedAtIso: new Date().toISOString(),
      }
      if (this.summary.trim().length > 0) {
        candidate.summary = this.summary.trim()
      }
      if (this.authorName.trim().length > 0) {
        candidate.authorName = this.authorName.trim()
      }
      if (this.parsedTags.length > 0) {
        if (this.parsedTags.length > ARTICLE_MAX_TAGS) {
          throw new RangeError(`At most ${ARTICLE_MAX_TAGS} tags are allowed`)
        }
        for (const tag of this.parsedTags) {
          if (tag.length > ARTICLE_MAX_TAG_CHARS) {
            throw new RangeError(
              `Each tag must be at most ${ARTICLE_MAX_TAG_CHARS} characters`,
            )
          }
        }
        candidate.tags = this.parsedTags
      }
      const bodyBytes = new TextEncoder().encode(this.markdownBody).byteLength
      if (bodyBytes > ARTICLE_MAX_BODY_UTF8_BYTES) {
        throw new RangeError(
          `Markdown body exceeds ${ARTICLE_MAX_BODY_UTF8_BYTES} bytes`,
        )
      }
      return readArticlePayload(candidate)
    },
    onSubmit() {
      this.validationError = ''
      try {
        const payload = this.buildPayload()
        this.$emit('send', payload)
      } catch (err) {
        this.validationError =
          err instanceof Error
            ? err.message
            : this.translate('article.invalidPayload', 'Invalid article fields')
      }
    },
    onCancel() {
      this.$emit('cancel')
    },
  },
})
</script>

<style lang="scss" scoped>
.article-compose-card {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  overflow-x: hidden;
  border-radius: 18px;
  background: #ffffff;
  color: #0f172a;
  box-shadow: 0 18px 48px rgba(15, 23, 42, 0.18);

  :deep(.ui-input--outlined .ui-input__control) {
    border-radius: 10px !important;
  }
}

.article-compose-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding-bottom: 8px;
}

.article-compose-heading {
  min-width: 0;
  overflow-wrap: anywhere;
}

.article-compose-preview-btn {
  flex-shrink: 0;
}

.article-compose-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.article-compose-meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: 8px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

@media (max-width: 599px) {
  .article-compose-meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.article-compose-field {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;

  :deep(.ui-input__inner),
  :deep(.ui-input__control),
  :deep(.ui-input__native) {
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }
}

.article-compose-empty-preview {
  color: var(--q-color-text-secondary);
}

.article-compose-preview-section {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  min-height: 280px;
  max-height: 68vh;
  overflow-y: auto;
  overflow-x: hidden;
}

.article-compose-actions {
  flex-wrap: wrap;
  gap: 8px;
  max-width: 100%;
  box-sizing: border-box;
}

.article-compose-submit-btn {
  border-radius: 999px;
  padding: 4px 16px;
  font-weight: 600;
}

.body--dark .article-compose-card {
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(255, 255, 255, 0.12);
}
</style>
