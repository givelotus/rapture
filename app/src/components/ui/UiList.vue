<template>
  <component
    :is="tag"
    class="ui-list"
    :class="{
      'ui-list--bordered': bordered,
      'ui-list--dense': dense,
      'ui-list--separator': separator,
      'ui-list--padding': padding,
    }"
    role="list"
  >
    <slot />
  </component>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    tag?: string
    bordered?: boolean
    dense?: boolean
    separator?: boolean
    padding?: boolean
  }>(),
  {
    tag: 'div',
    bordered: false,
    dense: false,
    separator: false,
    padding: false,
  },
)
</script>
