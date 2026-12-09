<template>
  <div
    class="ui-layout"
    data-ui-layout
    :style="layoutShellStyle"
    v-bind="$attrs"
  >
    <slot />
  </div>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import {
  createUiLayoutShellContext,
  provideUiLayoutShell,
} from './UiLayoutShell'

defineProps<{
  view?: string
}>()

const shell = createUiLayoutShellContext()
provideUiLayoutShell(shell)

const layoutShellStyle = computed(() => ({
  '--ui-header-height': `${shell.headerHeight.value}px`,
  '--ui-footer-height': `${shell.footerHeight.value}px`,
  '--ui-drawer-left-width': `${shell.leftDrawerWidth.value}px`,
  '--ui-drawer-right-width': `${shell.rightDrawerWidth.value}px`,
}))
</script>
