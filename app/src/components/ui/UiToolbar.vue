<template>
  <div v-if="isNativeShell" class="ui-toolbar" v-bind="$attrs">
    <slot />
  </div>
  <q-toolbar v-else :inset="inset" v-bind="$attrs">
    <slot />
  </q-toolbar>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLayoutShell } from './UiLayoutShell'

withDefaults(
  defineProps<{
    inset?: boolean
  }>(),
  {
    inset: false,
  },
)

const shell = useUiLayoutShell()
const isNativeShell = computed(() => Boolean(shell?.isNativeShell))
</script>
