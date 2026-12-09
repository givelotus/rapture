<template>
  <span class="ui-badge" :class="rootClasses" :style="rootStyle">
    <slot>{{ label }}</slot>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    label?: string | number
    color?: string
    textColor?: string
    floating?: boolean
    transparent?: boolean
    rounded?: boolean
    outline?: boolean
    align?: 'top' | 'middle' | 'bottom'
  }>(),
  {
    label: undefined,
    color: 'primary',
    textColor: undefined,
    floating: false,
    transparent: false,
    rounded: false,
    outline: false,
    align: undefined,
  },
)

const rootClasses = computed(() => {
  const classes: string[] = []
  if (props.floating) classes.push('ui-badge--floating')
  if (props.transparent) classes.push('ui-badge--transparent')
  if (props.rounded) classes.push('ui-badge--rounded')
  if (props.outline) classes.push('ui-badge--outline')
  if (props.color) {
    classes.push(
      props.outline
        ? `ui-badge--outline-${props.color}`
        : `ui-badge--bg-${props.color}`,
    )
  }
  if (props.textColor) {
    classes.push(`text-${props.textColor}`)
  }
  return classes
})

const rootStyle = computed(() => {
  if (!props.align) return undefined
  return { verticalAlign: props.align }
})
</script>
