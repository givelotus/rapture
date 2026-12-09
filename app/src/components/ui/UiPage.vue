<template>
  <main
    v-if="isNativeShell"
    class="ui-page"
    :class="{ 'ui-page--padding': padding }"
    :style="nativePageStyle"
    v-bind="$attrs"
  >
    <slot />
  </main>
  <q-page v-else :padding="padding" :style-fn="styleFn" v-bind="$attrs">
    <slot />
  </q-page>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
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
const isNativeShell = computed(() => Boolean(shell?.isNativeShell))

const nativePageStyle = computed(() => {
  if (!isNativeShell.value || !props.styleFn) return undefined
  const offset =
    (shell?.headerHeight.value ?? 0) + (shell?.footerHeight.value ?? 0)
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0
  return props.styleFn(offset, viewportHeight)
})
</script>
