<template>
  <component
    :is="tag"
    class="ui-card"
    :class="{
      'ui-card--flat': flat,
      'ui-card--bordered': bordered,
      'ui-card--square': square,
    }"
  >
    <slot />
  </component>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    tag?: string
    flat?: boolean
    bordered?: boolean
    square?: boolean
  }>(),
  {
    tag: 'div',
    flat: false,
    bordered: false,
    square: false,
  },
)
</script>
