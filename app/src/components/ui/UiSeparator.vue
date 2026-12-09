<template>
  <hr
    class="ui-separator"
    :class="{
      'ui-separator--vertical': vertical,
      'ui-separator--inset': inset,
      'ui-separator--spaced': spaced,
    }"
    :aria-orientation="vertical ? 'vertical' : 'horizontal'"
  />
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    vertical?: boolean
    inset?: boolean
    spaced?: boolean
  }>(),
  {
    vertical: false,
    inset: false,
    spaced: false,
  },
)
</script>
