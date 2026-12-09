<template>
  <ContextMenuRoot :modal="modal" @update:open="handleOpenChange">
    <ContextMenuTrigger
      v-if="$slots.trigger"
      as-child
      :disabled="disabled"
      v-bind="$attrs"
    >
      <slot name="trigger" />
    </ContextMenuTrigger>

    <ContextMenuPortal>
      <ContextMenuContent
        ref="contentRef"
        data-ui-overlay="context-menu"
        :data-persistent="persistent ? 'true' : undefined"
        :aria-label="ariaLabel"
        class="ui-context-menu__content"
        :class="contentClass"
        @escape-key-down="onEscapeKeyDown"
        @pointer-down-outside="onOutsideInteract"
        @interact-outside="onOutsideInteract"
      >
        <template v-if="items && items.length > 0">
          <template v-for="(item, index) in items" :key="item.id ?? index">
            <ContextMenuSeparator
              v-if="item.separator"
              class="ui-menu__separator"
            />
            <ContextMenuLabel
              v-else-if="item.groupLabel"
              class="ui-menu__label"
            >
              {{ item.label }}
            </ContextMenuLabel>
            <ContextMenuItem
              v-else
              :disabled="item.disabled"
              class="ui-menu__item"
              :class="{ 'ui-menu__item--danger': item.danger }"
              @select="() => onSelectItem(item)"
            >
              {{ item.label }}
            </ContextMenuItem>
          </template>
        </template>
        <slot :close="closeMenu" />
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { ref } from 'vue'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuPortal,
  ContextMenuRoot,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from 'reka-ui'
import {
  coordinateOverlayEscape,
  providePopupClose,
  resolveOverlayElement,
  useTopMostEscapeGuard,
} from './popup-close'

export interface UiContextMenuItem {
  id?: string
  label?: string
  disabled?: boolean
  danger?: boolean
  separator?: boolean
  groupLabel?: boolean
  onSelect?: () => void
}

const props = withDefaults(
  defineProps<{
    items?: UiContextMenuItem[]
    disabled?: boolean
    modal?: boolean
    persistent?: boolean
    ariaLabel?: string
    contentClass?: string
  }>(),
  {
    items: undefined,
    disabled: false,
    modal: false,
    persistent: false,
    ariaLabel: undefined,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  'select': [item: UiContextMenuItem]
}>()

const contentRef = ref<unknown>(null)
const isOpen = ref(false)

function handleOpenChange(nextOpen: boolean) {
  isOpen.value = nextOpen
  emit('update:open', nextOpen)
}

function closeMenu() {
  const wasOpen = isOpen.value
  const el = resolveOverlayElement(contentRef.value)
  handleOpenChange(false)
  if (el && wasOpen) {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    )
  }
}

providePopupClose(closeMenu)

useTopMostEscapeGuard({
  isOpen: () => isOpen.value,
  getElement: () => resolveOverlayElement(contentRef.value),
  isPersistent: () => props.persistent,
  onDismiss: closeMenu,
})

function onSelectItem(item: UiContextMenuItem) {
  if (item.disabled) return
  item.onSelect?.()
  emit('select', item)
}

function onEscapeKeyDown(event: KeyboardEvent) {
  coordinateOverlayEscape(event, resolveOverlayElement(contentRef.value), {
    persistent: props.persistent,
  })
}

function onOutsideInteract(event: Event) {
  if (props.persistent) {
    event.preventDefault()
  }
}

defineExpose({
  close: closeMenu,
})
</script>
