<template>
  <div class="docs-view-container column full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          @click="toggleSettingsDrawerOpen"
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          :aria-expanded="myDrawerOpen"
        />
        <div class="col ellipsis h6 q-ml-sm">{{ $t('docs.header') }}</div>
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="docs-container column items-center justify-center q-pa-lg"
        :style-fn="pageStyle"
      >
        <UiCard flat bordered class="docs-external-card">
          <UiCardSection class="column items-center text-center q-gutter-md">
            <UiIcon name="menu_book" size="48px" color="primary" />
            <div class="text-h6">{{ $t('docs.header') }}</div>
            <p class="text-body2 docs-description q-ma-none">
              {{ $t('docs.externalDescription') }}
            </p>
            <UiButton
              color="primary"
              unelevated
              icon-right="open_in_new"
              :label="$t('docs.openInTab')"
              :href="docsUrl"
              target="_blank"
              rel="noopener noreferrer"
              data-test="docs-external-link"
            />
            <div class="text-caption docs-url" data-test="docs-external-url">
              {{ docsUrl }}
            </div>
          </UiCardSection>
        </UiCard>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, getCurrentInstance } from 'vue'
import { useRoute } from 'vue-router'
import { useMyDrawerOpen } from '../composables/useMyDrawerOpen'
import { getBrandDocsUrl } from 'src/config/brand'
import { viewportPageStyle } from 'src/utils/layout'
import {
  UiButton,
  UiCard,
  UiCardSection,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'

/**
 * Optional documentation subpage from `?page=`, relative to the brand's public `/docs/` root.
 */
function docsPage(raw: unknown): string {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  // Relative to the docs root and nowhere else: no scheme, no host, no way up.
  if (/^[/\\]|:|\.\./.test(trimmed)) return ''
  return trimmed
}

export default defineComponent({
  name: 'DocsView',
  components: {
    UiButton,
    UiCard,
    UiCardSection,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiToolbar,
  },
  emits: ['toggleMyDrawerOpen'],
  setup(_, { emit }) {
    const route = useRoute()
    const instance = getCurrentInstance()
    const baseDocsUrl = getBrandDocsUrl()
    const docsUrl = computed(() => {
      const currentRoute =
        route ??
        (
          instance?.proxy as {
            $route?: { query?: Record<string, unknown> }
          } | null
        )?.$route
      const page = docsPage(currentRoute?.query?.page)
      return page ? `${baseDocsUrl}${page}` : baseDocsUrl
    })

    return {
      docsUrl,
      myDrawerOpen: useMyDrawerOpen(),
      pageStyle: viewportPageStyle as UiPageStyleFn,
      toggleSettingsDrawerOpen() {
        emit('toggleMyDrawerOpen')
      },
    }
  },
})
</script>

<style scoped>
.docs-container {
  height: 100%;
  background: var(--q-color-background);
}

.docs-external-card {
  width: 100%;
  max-width: 460px;
}

.docs-description,
.docs-url {
  color: var(--q-color-text-secondary, rgba(128, 128, 128, 0.9));
  word-break: break-all;
}
</style>
