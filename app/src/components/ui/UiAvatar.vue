<template>
  <div class="ui-avatar" :class="rootClasses" :style="rootStyle">
    <div class="ui-avatar__content">
      <UiIcon v-if="icon && !$slots.default" :name="icon" />
      <slot v-else />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import UiIcon from './UiIcon.vue'

const SIZE_MAP: Record<string, string> = {
  xs: '24px',
  sm: '32px',
  md: '40px',
  lg: '48px',
  xl: '64px',
}

const props = withDefaults(
  defineProps<{
    size?: string
    fontSize?: string
    color?: string
    textColor?: string
    icon?: string
    square?: boolean
    rounded?: boolean
  }>(),
  {
    size: '40px',
    fontSize: undefined,
    color: undefined,
    textColor: undefined,
    icon: undefined,
    square: false,
    rounded: false,
  },
)

const rootClasses = computed(() => {
  const classes: string[] = []
  if (props.square) classes.push('ui-avatar--square')
  if (props.rounded) classes.push('ui-avatar--rounded')
  if (props.color) classes.push(`ui-avatar--bg-${props.color}`)
  if (props.textColor) classes.push(`text-${props.textColor}`)
  return classes
})

const rootStyle = computed(() => {
  const resolvedSize = SIZE_MAP[props.size] ?? props.size
  const style: Record<string, string> = {
    width: resolvedSize,
    height: resolvedSize,
    fontSize: props.fontSize ?? `calc(${resolvedSize} * 0.5)`,
  }
  return style
})
</script>
