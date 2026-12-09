<template>
  <header
    v-show="modelValue"
    ref="headerEl"
    class="ui-header"
    :class="{
      'ui-header--bordered': bordered,
      'ui-header--elevated': elevated,
    }"
    data-ui-header
    v-bind="$attrs"
  >
    <slot />
  </header>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiLayoutShell } from './UiLayoutShell'

const props = withDefaults(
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

defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const shell = useUiLayoutShell()
const headerEl = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null

function reportHeight() {
  if (!shell) return
  if (!props.modelValue || !headerEl.value) {
    shell.setHeaderHeight?.(0)
    return
  }
  shell.setHeaderHeight?.(headerEl.value.getBoundingClientRect().height)
}

onMounted(() => {
  reportHeight()
  if (typeof ResizeObserver !== 'undefined' && headerEl.value) {
    resizeObserver = new ResizeObserver(() => reportHeight())
    resizeObserver.observe(headerEl.value)
  }
})

watch(
  () => props.modelValue,
  () => reportHeight(),
)

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  shell?.setHeaderHeight?.(0)
})
</script>
