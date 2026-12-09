<template>
  <div
    class="ui-scroll-area"
    :class="{ 'ui-scroll-area--horizontal': horizontal }"
  >
    <div
      ref="targetEl"
      class="ui-scroll-area__target"
      data-scroll-target=""
      :data-scroll-key="dataScrollKey"
      @scroll="onScroll"
    >
      <div class="ui-scroll-area__content" :style="resolvedContentStyle">
        <slot />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { CSSProperties } from 'vue'

export interface UiScrollInfo {
  verticalPosition: number
  verticalPercentage: number
  verticalSize: number
  verticalContainerSize: number
  horizontalPosition: number
  horizontalPercentage: number
  horizontalSize: number
  horizontalContainerSize: number
}

const props = withDefaults(
  defineProps<{
    contentStyle?: string | CSSProperties
    contentActiveStyle?: string | CSSProperties
    thumbStyle?: CSSProperties
    barStyle?: CSSProperties
    visible?: boolean
    horizontal?: boolean
    dataScrollKey?: string
  }>(),
  {
    contentStyle: undefined,
    contentActiveStyle: undefined,
    thumbStyle: undefined,
    barStyle: undefined,
    visible: undefined,
    horizontal: false,
    dataScrollKey: undefined,
  },
)

const emit = defineEmits<{
  (e: 'scroll', info: UiScrollInfo): void
}>()

const targetEl = ref<HTMLElement | null>(null)

const resolvedContentStyle = computed(() => props.contentStyle)

function computePercentage(
  pos: number,
  size: number,
  containerSize: number,
): number {
  const max = size - containerSize
  if (max <= 0) return 0
  return Math.min(1, Math.max(0, pos / max))
}

function getScrollMetrics(el: HTMLElement): UiScrollInfo {
  const verticalPosition = el.scrollTop
  const verticalSize = el.scrollHeight
  const verticalContainerSize = el.clientHeight
  const horizontalPosition = el.scrollLeft
  const horizontalSize = el.scrollWidth
  const horizontalContainerSize = el.clientWidth

  return {
    verticalPosition,
    verticalPercentage: computePercentage(
      verticalPosition,
      verticalSize,
      verticalContainerSize,
    ),
    verticalSize,
    verticalContainerSize,
    horizontalPosition,
    horizontalPercentage: computePercentage(
      horizontalPosition,
      horizontalSize,
      horizontalContainerSize,
    ),
    horizontalSize,
    horizontalContainerSize,
  }
}

function onScroll(): void {
  const el = targetEl.value
  if (!el) return
  emit('scroll', getScrollMetrics(el))
}

function getScrollTarget(): HTMLElement | null {
  return targetEl.value
}

function setScrollPosition(
  axis: 'vertical' | 'horizontal',
  offset: number,
  duration?: number,
): void {
  const el = targetEl.value
  if (!el) return
  const behavior: ScrollBehavior = duration && duration > 0 ? 'smooth' : 'auto'

  if (typeof el.scrollTo === 'function' && behavior === 'smooth') {
    if (axis === 'horizontal') {
      el.scrollTo({ left: offset, behavior })
    } else {
      el.scrollTo({ top: offset, behavior })
    }
    return
  }

  if (axis === 'horizontal') {
    el.scrollLeft = offset
  } else {
    el.scrollTop = offset
  }
}

function getScrollPosition(): { top: number; left: number } {
  const el = targetEl.value
  return {
    top: el ? el.scrollTop : 0,
    left: el ? el.scrollLeft : 0,
  }
}

defineExpose({
  getScrollTarget,
  setScrollPosition,
  getScrollPosition,
})
</script>
