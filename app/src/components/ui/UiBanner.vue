<template>
  <div class="ui-banner" :class="rootClasses" :role="role">
    <div v-if="$slots.avatar" class="ui-banner__avatar">
      <slot name="avatar" />
    </div>
    <div class="ui-banner__content">
      <slot />
    </div>
    <div v-if="$slots.action" class="ui-banner__actions">
      <slot name="action" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    tone?: 'neutral' | 'warning' | 'error' | 'info' | 'positive'
    dense?: boolean
    rounded?: boolean
    inlineActions?: boolean
    role?: string
  }>(),
  {
    tone: 'neutral',
    dense: false,
    rounded: false,
    inlineActions: false,
    role: 'status',
  },
)

const rootClasses = computed(() => [
  `ui-banner--${props.tone}`,
  {
    'ui-banner--dense': props.dense,
    'ui-banner--rounded': props.rounded,
    'ui-banner--inline-actions': props.inlineActions,
  },
])
</script>
