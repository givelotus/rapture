<template>
  <component
    :is="tag"
    class="ui-skeleton"
    :class="[
      `ui-skeleton--${type}`,
      `ui-skeleton--anim-${animation}`,
      { 'ui-skeleton--square': square },
    ]"
    :style="rootStyle"
    aria-hidden="true"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    tag?: string
    type?: 'text' | 'rect' | 'circle' | 'QAvatar' | 'QBtn' | 'QChip'
    width?: string
    height?: string
    size?: string
    square?: boolean
    animation?: 'wave' | 'pulse' | 'none'
  }>(),
  {
    tag: 'div',
    type: 'rect',
    width: undefined,
    height: undefined,
    size: undefined,
    square: false,
    animation: 'pulse',
  },
)

const rootStyle = computed(() => {
  const style: Record<string, string> = {}
  if (props.size) {
    style.width = props.size
    style.height = props.size
  } else {
    if (props.width) style.width = props.width
    if (props.height) style.height = props.height
  }
  return style
})
</script>
