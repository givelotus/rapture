<template>
  <div
    v-if="showing"
    class="ui-inner-loading"
    role="status"
    aria-live="polite"
    aria-busy="true"
  >
    <slot>
      <UiSpinner :size="size" :color="color" />
      <div v-if="label" class="ui-inner-loading__label" :class="labelClass">
        {{ label }}
      </div>
    </slot>
  </div>
</template>

<script setup lang="ts">
import UiSpinner from './UiSpinner.vue'

withDefaults(
  defineProps<{
    showing?: boolean
    label?: string
    labelClass?: string
    color?: string
    size?: string
  }>(),
  {
    showing: false,
    label: undefined,
    labelClass: undefined,
    color: 'primary',
    size: '32px',
  },
)
</script>
