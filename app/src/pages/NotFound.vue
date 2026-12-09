<template>
  <div class="not-found-container column full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          :aria-expanded="myDrawerOpen"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <div class="col ellipsis h6 q-ml-sm">{{ $t('notFound.title') }}</div>
      </UiToolbar>
    </UiHeader>
    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="q-pa-md column items-center justify-center text-center"
        :style-fn="pageStyle"
        data-test="not-found-page"
      >
        <UiIcon name="explore_off" size="64px" class="not-found-muted" />
        <h1 class="text-h6 q-mt-md q-mb-sm">{{ $t('notFound.title') }}</h1>
        <p class="text-body2 not-found-muted">{{ $t('notFound.message') }}</p>
        <UiButton
          unelevated
          color="primary"
          no-caps
          :label="$t('notFound.home')"
          data-test="not-found-home"
          @click="goHome"
        />
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { useRouter } from 'vue-router'
import { useMyDrawerOpen } from '../composables/useMyDrawerOpen'
import { viewportPageStyle } from '../utils/layout'
import {
  UiButton,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'

// Any address no route matches: the app's usual chrome, what happened, and a way home. Home
// replaces this entry, so Back does not return to the dead address.
export default defineComponent({
  name: 'NotFoundPage',
  components: {
    UiButton,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiToolbar,
  },
  emits: ['toggleMyDrawerOpen'],
  setup() {
    const router = useRouter()
    return {
      pageStyle: viewportPageStyle as UiPageStyleFn,
      myDrawerOpen: useMyDrawerOpen(),
      goHome() {
        void router.replace('/').catch(() => undefined)
      },
    }
  },
})
</script>

<style scoped>
.not-found-container {
  height: 100%;
  min-height: 0;
}
.not-found-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}
</style>
