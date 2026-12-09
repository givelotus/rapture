<template>
  <div
    class="ui-toolbar"
    :class="{ 'ui-toolbar--inset': inset }"
    v-bind="$attrs"
  >
    <slot />
  </div>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
withDefaults(
  defineProps<{
    inset?: boolean
  }>(),
  {
    inset: false,
  },
)
</script>
