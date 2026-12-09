<template>
  <footer v-if="isNativeShell" class="ui-footer" v-bind="$attrs">
    <slot />
  </footer>
  <q-footer
    v-else
    :model-value="modelValue"
    :bordered="bordered"
    :elevated="elevated"
    :reveal="reveal"
    v-bind="$attrs"
    @update:model-value="(val: boolean) => emit('update:modelValue', val)"
  >
    <slot />
  </q-footer>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLayoutShell } from './UiLayoutShell'

withDefaults(
  defineProps<{
    modelValue?: boolean
    bordered?: boolean
    elevated?: boolean
    reveal?: boolean
  }>(),
  {
    modelValue: true,
    bordered: false,
    elevated: false,
    reveal: false,
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const shell = useUiLayoutShell()
const isNativeShell = computed(() => Boolean(shell?.isNativeShell))
</script>
