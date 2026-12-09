<template>
  <div class="ui-page-container" data-ui-page-container v-bind="$attrs">
    <slot />
  </div>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts"></script>
