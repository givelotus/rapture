<template>
  <main
    class="ui-page"
    :class="{ 'ui-page--padding': padding }"
    :style="nativePageStyle"
    data-ui-page
    v-bind="$attrs"
  >
    <slot />
  </main>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useUiLayoutShell } from './UiLayoutShell'
import type { UiPageStyleFn } from './UiLayoutShell'

const props = withDefaults(
  defineProps<{
    padding?: boolean
    styleFn?: UiPageStyleFn
  }>(),
  {
    padding: false,
    styleFn: undefined,
  },
)

const shell = useUiLayoutShell()
const viewportHeight = ref(
  typeof window !== 'undefined' ? window.innerHeight : 0,
)

function updateHeight() {
  if (typeof window !== 'undefined') {
    viewportHeight.value = window.innerHeight
  }
}

onMounted(() => {
  updateHeight()
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', updateHeight, { passive: true })
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', updateHeight)
  }
})

const nativePageStyle = computed(() => {
  if (!props.styleFn) return undefined
  const offset =
    (shell?.headerHeight.value ?? 0) + (shell?.footerHeight.value ?? 0)
  return props.styleFn(offset, viewportHeight.value)
})
</script>
