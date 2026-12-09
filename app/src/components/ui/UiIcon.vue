<template>
  <span
    class="ui-icon"
    :class="rootClasses"
    :style="rootStyle"
    :role="ariaLabel ? 'img' : undefined"
    :aria-label="ariaLabel || undefined"
    :aria-hidden="ariaLabel ? undefined : 'true'"
    :data-icon-name="iconNameAttr"
  >
    <svg
      v-if="parsed"
      class="ui-icon__svg"
      :viewBox="parsed.viewBox"
      fill="currentColor"
      focusable="false"
      aria-hidden="true"
    >
      <path
        v-for="(p, idx) in parsed.paths"
        :key="idx"
        :d="p.d"
        :style="p.style"
      />
    </svg>
    <slot v-else />
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { isRawSvgPathSpec, resolveSvgIcon } from './icon-registry'

const SIZE_MAP: Record<string, string> = {
  xs: '14px',
  sm: '18px',
  md: '22px',
  lg: '28px',
  xl: '36px',
}

const props = withDefaults(
  defineProps<{
    name?: string
    size?: string
    color?: string
    left?: boolean
    right?: boolean
    ariaLabel?: string
  }>(),
  {
    name: '',
    size: undefined,
    color: undefined,
    left: false,
    right: false,
    ariaLabel: undefined,
  },
)

const parsed = computed(() => resolveSvgIcon(props.name))

const iconNameAttr = computed(() => {
  if (!props.name) return undefined
  return isRawSvgPathSpec(props.name) ? 'custom-svg' : props.name
})

const rootClasses = computed(() => {
  const classes: string[] = []
  if (props.left) classes.push('ui-icon--left')
  if (props.right) classes.push('ui-icon--right')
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
  const style: Record<string, string> = {}
  if (props.size) {
    style.fontSize = SIZE_MAP[props.size] ?? props.size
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
