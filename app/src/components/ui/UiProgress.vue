<template>
  <div
    class="ui-progress"
    :class="rootClasses"
    :style="rootStyle"
    role="progressbar"
    :aria-valuemin="0"
    :aria-valuemax="100"
    :aria-valuenow="indeterminate ? undefined : Math.round(clampedValue * 100)"
  >
    <div class="ui-progress__track" :class="trackClasses">
      <div class="ui-progress__bar" :class="barClasses" :style="barStyle" />
    </div>
    <div v-if="$slots.default" class="ui-progress__content">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    value?: number
    size?: string
    color?: string
    trackColor?: string
    indeterminate?: boolean
    rounded?: boolean
    stripe?: boolean
  }>(),
  {
    value: 0,
    size: '4px',
    color: 'primary',
    trackColor: undefined,
    indeterminate: false,
    rounded: false,
    stripe: false,
  },
)

const clampedValue = computed(() => {
  const v = Number.isFinite(props.value) ? props.value : 0
  return Math.min(1, Math.max(0, v))
})

const rootClasses = computed(() => ({
  'ui-progress--indeterminate': props.indeterminate,
  'ui-progress--rounded': props.rounded,
  'ui-progress--stripe': props.stripe,
}))

const rootStyle = computed(() => ({
  height: props.size,
}))

const trackClasses = computed(() =>
  props.trackColor ? [`ui-progress__track--${props.trackColor}`] : [],
)

const barClasses = computed(() =>
  props.color ? [`ui-progress__bar--${props.color}`] : [],
)

const barStyle = computed(() => {
  if (props.indeterminate) return undefined
  return {
    transform: `scaleX(${clampedValue.value})`,
  }
})
</script>
