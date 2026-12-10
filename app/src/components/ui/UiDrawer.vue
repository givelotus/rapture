<template>
  <BaseUiDrawer
    :model-value="modelValue"
    :side="side"
    :width="width"
    :breakpoint="breakpoint"
    :viewport-width="resolvedViewportWidth"
    :show-if-above="showIfAbove"
    :bordered="bordered"
    :elevated="elevated"
    :overlay="overlay"
    :behavior="behavior"
    v-bind="$attrs"
    :data-state="undefined"
    @update:model-value="emit('update:modelValue', $event)"
    @show="emit('show')"
    @hide="emit('hide')"
  >
    <slot />
  </BaseUiDrawer>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { UiDrawer as BaseUiDrawer } from '@givelotus/ui'
import { useBreakpoints } from 'src/utils/platform'
import { getEffectiveScreenWidth } from 'src/utils/mobile-viewport-scale'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    side?: 'left' | 'right'
    width?: number
    breakpoint?: number
    viewportWidth?: number
    showIfAbove?: boolean
    bordered?: boolean
    elevated?: boolean
    overlay?: boolean
    behavior?: 'default' | 'desktop' | 'mobile'
  }>(),
  {
    modelValue: false,
    side: 'left',
    width: 300,
    breakpoint: 1023,
    viewportWidth: undefined,
    showIfAbove: false,
    bordered: false,
    elevated: false,
    overlay: false,
    behavior: 'default',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'show'): void
  (e: 'hide'): void
}>()

const breakpoints = useBreakpoints()
const resolvedViewportWidth = computed(
  () => props.viewportWidth ?? getEffectiveScreenWidth(breakpoints.width.value),
)
</script>
