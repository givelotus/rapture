<template>
  <svg
    class="ui-spinner"
    :class="rootClasses"
    :style="rootStyle"
    viewBox="0 0 24 24"
    role="progressbar"
    aria-busy="true"
    :aria-label="ariaLabel"
  >
    <circle
      class="ui-spinner__track"
      cx="12"
      cy="12"
      r="9.5"
      fill="none"
      :stroke-width="thickness"
    />
    <circle
      class="ui-spinner__arc"
      cx="12"
      cy="12"
      r="9.5"
      fill="none"
      :stroke-width="thickness"
      stroke-linecap="round"
    />
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const SIZE_MAP: Record<string, string> = {
  xs: '14px',
  sm: '18px',
  md: '24px',
  lg: '32px',
  xl: '44px',
}

const props = withDefaults(
  defineProps<{
    size?: string
    color?: string
    thickness?: number
    ariaLabel?: string
  }>(),
  {
    size: '24px',
    color: undefined,
    thickness: 2.5,
    ariaLabel: 'Loading',
  },
)

const rootClasses = computed(() => {
  const classes: string[] = []
  if (
    props.color &&
    !props.color.startsWith('#') &&
    !props.color.startsWith('rgb') &&
    !props.color.startsWith('var(')
  ) {
    classes.push(`text-${props.color}`)
  }
  return classes
})

const rootStyle = computed(() => {
  const resolved = SIZE_MAP[props.size] ?? props.size
  const style: Record<string, string> = {
    width: resolved,
    height: resolved,
  }
  if (
    props.color &&
    (props.color.startsWith('#') ||
      props.color.startsWith('rgb') ||
      props.color.startsWith('var('))
  ) {
    style.color = props.color
  }
  return style
})
</script>
