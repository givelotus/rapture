<template>
  <div
    class="ui-card__actions"
    :class="[
      `ui-card__actions--align-${align}`,
      { 'ui-card__actions--vertical': vertical },
    ]"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    align?:
      | 'left'
      | 'center'
      | 'right'
      | 'between'
      | 'around'
      | 'evenly'
      | 'stretch'
    vertical?: boolean
  }>(),
  {
    align: 'left',
    vertical: false,
  },
)
</script>
