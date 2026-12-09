<template>
  <component
    :is="tag"
    class="ui-card__section"
    :class="{ 'ui-card__section--horizontal': horizontal }"
  >
    <slot />
  </component>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    tag?: string
    horizontal?: boolean
  }>(),
  {
    tag: 'div',
    horizontal: false,
  },
)
</script>
