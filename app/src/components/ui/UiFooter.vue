<template>
  <footer
    v-show="modelValue"
    ref="footerEl"
    class="ui-footer"
    :class="{
      'ui-footer--bordered': bordered,
      'ui-footer--elevated': elevated,
    }"
    data-ui-footer
    v-bind="$attrs"
  >
    <slot />
  </footer>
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
const footerEl = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null

function reportHeight() {
  if (!shell) return
  if (!props.modelValue || !footerEl.value) {
    shell.setFooterHeight?.(0)
    return
  }
  shell.setFooterHeight?.(footerEl.value.getBoundingClientRect().height)
}

onMounted(() => {
  reportHeight()
  if (typeof ResizeObserver !== 'undefined' && footerEl.value) {
    resizeObserver = new ResizeObserver(() => reportHeight())
    resizeObserver.observe(footerEl.value)
  }
})

watch(
  () => props.modelValue,
  () => reportHeight(),
)

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  shell?.setFooterHeight?.(0)
})
</script>
