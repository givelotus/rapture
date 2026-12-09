<template>
  <div v-if="isNativeShell" class="ui-page-container" v-bind="$attrs">
    <slot />
  </div>
  <q-page-container v-else v-bind="$attrs">
    <slot />
  </q-page-container>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLayoutShell } from './UiLayoutShell'

const shell = useUiLayoutShell()
const isNativeShell = computed(() => Boolean(shell?.isNativeShell))
</script>
