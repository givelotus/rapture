<template>
  <div
    v-if="modelValue && isOverlay"
    class="ui-drawer__backdrop"
    data-ui-drawer-backdrop
    aria-hidden="true"
    @click="closeOverlay"
  />
  <aside
    v-show="modelValue"
    class="ui-drawer"
    :class="[
      `ui-drawer--${side}`,
      isOverlay ? 'ui-drawer--overlay' : 'ui-drawer--standard',
      {
        'ui-drawer--bordered': bordered,
        'ui-drawer--elevated': elevated,
      },
    ]"
    :style="drawerStyle"
    data-ui-drawer
    :data-ui-drawer-side="side"
    :data-ui-drawer-overlay="isOverlay ? 'true' : undefined"
    :data-ui-overlay="isOverlay && modelValue ? 'true' : undefined"
    v-bind="$attrs"
  >
    <div class="ui-drawer__content">
      <slot />
    </div>
  </aside>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch, watchEffect } from 'vue'
import { useBreakpoints } from 'src/utils/platform'
import { getEffectiveScreenWidth } from 'src/utils/mobile-viewport-scale'
import { useUiLayoutShell } from './UiLayoutShell'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    side?: 'left' | 'right'
    width?: number
    breakpoint?: number
    showIfAbove?: boolean
    bordered?: boolean
    elevated?: boolean
    overlay?: boolean
    behavior?: 'default' | 'desktop' | 'mobile'
  }>(),
  {
    modelValue: false,
    side: 'left',
    width: 300,
    breakpoint: 1023,
    showIfAbove: false,
    bordered: false,
    elevated: false,
    overlay: false,
    behavior: 'default',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'show'): void
  (e: 'hide'): void
}>()

const shell = useUiLayoutShell()
const breakpoints = useBreakpoints()

const effectiveWidth = computed(() =>
  getEffectiveScreenWidth(breakpoints.width.value),
)

const isOverlay = computed(() => {
  if (props.overlay || props.behavior === 'mobile') return true
  if (props.behavior === 'desktop') return false
  return effectiveWidth.value <= props.breakpoint
})

const drawerStyle = computed(() => ({
  width: `${props.width}px`,
}))

function closeOverlay() {
  if (props.modelValue) {
    emit('update:modelValue', false)
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.modelValue && isOverlay.value) {
    closeOverlay()
  }
}

watch(
  () => props.modelValue && isOverlay.value,
  active => {
    if (typeof window === 'undefined') return
    if (active) {
      window.addEventListener('keydown', onWindowKeydown)
    } else {
      window.removeEventListener('keydown', onWindowKeydown)
    }
  },
  { immediate: true },
)

watch(
  isOverlay,
  (nextOverlay, prevOverlay) => {
    if (!props.showIfAbove) return
    if (prevOverlay === undefined) {
      if (!nextOverlay && !props.modelValue) {
        emit('update:modelValue', true)
      }
      return
    }
    if (nextOverlay && !prevOverlay && props.modelValue) {
      emit('update:modelValue', false)
    } else if (!nextOverlay && prevOverlay && !props.modelValue) {
      emit('update:modelValue', true)
    }
  },
  { immediate: true },
)

watch(
  () => props.modelValue,
  (open, prev) => {
    if (prev === undefined) return
    if (open) emit('show')
    else emit('hide')
  },
)

watchEffect(() => {
  if (!shell) return
  const dockedWidth = !isOverlay.value && props.modelValue ? props.width : 0
  if (props.side === 'left') {
    shell.setLeftDrawerWidth?.(dockedWidth)
  } else {
    shell.setRightDrawerWidth?.(dockedWidth)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeydown)
  }
  if (!shell) return
  if (props.side === 'left') {
    shell.setLeftDrawerWidth?.(0)
  } else {
    shell.setRightDrawerWidth?.(0)
  }
})
</script>
