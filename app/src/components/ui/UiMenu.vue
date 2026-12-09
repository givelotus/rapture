<template>
  <DropdownMenuRoot
    :open="isControlled ? open : internalOpen"
    :modal="modal"
    @update:open="handleOpenChange"
  >
    <DropdownMenuTrigger v-if="$slots.trigger" as-child v-bind="$attrs">
      <slot name="trigger" />
    </DropdownMenuTrigger>

    <DropdownMenuPortal>
      <DropdownMenuContent
        ref="contentRef"
        data-ui-overlay="menu"
        :data-persistent="persistent ? 'true' : undefined"
        :side="side"
        :align="align"
        :side-offset="sideOffset"
        :aria-label="ariaLabel"
        class="ui-menu__content"
        :class="contentClass"
        @escape-key-down="onEscapeKeyDown"
        @pointer-down-outside="onOutsideInteract"
        @interact-outside="onOutsideInteract"
      >
        <template v-if="items && items.length > 0">
          <template v-for="(item, index) in items" :key="item.id ?? index">
            <DropdownMenuSeparator
              v-if="item.separator"
              class="ui-menu__separator"
            />
            <DropdownMenuLabel
              v-else-if="item.groupLabel"
              class="ui-menu__label"
            >
              {{ item.label }}
            </DropdownMenuLabel>
            <DropdownMenuItem
              v-else
              :disabled="item.disabled"
              class="ui-menu__item"
              :class="{ 'ui-menu__item--danger': item.danger }"
              @select="() => onSelectItem(item)"
            >
              {{ item.label }}
            </DropdownMenuItem>
          </template>
        </template>
        <slot :close="closeMenu" />
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from 'reka-ui'
import {
  coordinateOverlayEscape,
  providePopupClose,
  resolveOverlayElement,
  useTopMostEscapeGuard,
} from './popup-close'

export interface UiMenuItem {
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
    open?: boolean
    defaultOpen?: boolean
    items?: UiMenuItem[]
    side?: 'top' | 'right' | 'bottom' | 'left'
    align?: 'start' | 'center' | 'end'
    sideOffset?: number
    modal?: boolean
    persistent?: boolean
    ariaLabel?: string
    contentClass?: string
  }>(),
  {
    open: undefined,
    defaultOpen: false,
    items: undefined,
    side: 'bottom',
    align: 'start',
    sideOffset: 6,
    modal: false,
    persistent: false,
    ariaLabel: undefined,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  'select': [item: UiMenuItem]
}>()

const internalOpen = ref(props.defaultOpen)
const contentRef = ref<unknown>(null)
const isControlled = computed(() => props.open !== undefined)

function handleOpenChange(nextOpen: boolean) {
  if (!isControlled.value) {
    internalOpen.value = nextOpen
  }
  emit('update:open', nextOpen)
}

function closeMenu() {
  handleOpenChange(false)
}

providePopupClose(closeMenu)

useTopMostEscapeGuard({
  isOpen: () => (isControlled.value ? Boolean(props.open) : internalOpen.value),
  getElement: () => resolveOverlayElement(contentRef.value),
  isPersistent: () => props.persistent,
  onDismiss: closeMenu,
})

function onSelectItem(item: UiMenuItem) {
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
