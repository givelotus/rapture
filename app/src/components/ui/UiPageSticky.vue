<template>
  <div
    v-if="isNativeShell"
    class="ui-page-sticky"
    :class="`ui-page-sticky--${position}`"
    :style="nativeOffsetStyle"
    v-bind="$attrs"
  >
    <slot />
  </div>
  <q-page-sticky
    v-else
    :position="position"
    :offset="offset"
    :expand="expand"
    v-bind="$attrs"
  >
    <slot />
  </q-page-sticky>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLayoutShell } from './UiLayoutShell'

const props = withDefaults(
  defineProps<{
    position?:
      | 'top-right'
      | 'top-left'
      | 'bottom-right'
      | 'bottom-left'
      | 'top'
      | 'right'
      | 'bottom'
      | 'left'
    offset?: [number, number]
    expand?: boolean
  }>(),
  {
    position: 'bottom-right',
    offset: () => [0, 0],
    expand: false,
  },
)

const shell = useUiLayoutShell()
const isNativeShell = computed(() => Boolean(shell?.isNativeShell))

const nativeOffsetStyle = computed(() => {
  const [x, y] = props.offset
  if (!x && !y) return undefined
  return {
    transform: `translate(${x}px, ${y}px)`,
  }
})
</script>
