<template>
  <DialogRoot
    :open="isControlled ? open : internalOpen"
    :modal="modal"
    @update:open="handleOpenChange"
  >
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>

    <DialogPortal>
      <DialogOverlay class="ui-dialog__overlay" />
      <DialogContent
        ref="contentRef"
        data-ui-overlay="dialog"
        :data-persistent="!dismissible ? 'true' : undefined"
        class="ui-dialog__content"
        :class="[`ui-dialog__content--${size}`, contentClass]"
        v-bind="$attrs"
        @escape-key-down="onEscapeKeyDown"
        @pointer-down-outside="onOutsideInteract"
        @interact-outside="onOutsideInteract"
      >
        <div v-if="showVisibleHeader" class="ui-dialog__header">
          <div class="ui-dialog__headings">
            <DialogTitle v-if="title || $slots.title" class="ui-dialog__title">
              <slot name="title">{{ title }}</slot>
            </DialogTitle>
            <VisuallyHidden v-else>
              <DialogTitle>{{ resolvedFallbackTitle }}</DialogTitle>
            </VisuallyHidden>
            <DialogDescription
              v-if="description || $slots.description"
              class="ui-dialog__description"
            >
              <slot name="description">{{ description }}</slot>
            </DialogDescription>
            <VisuallyHidden v-else>
              <DialogDescription />
            </VisuallyHidden>
          </div>
          <DialogClose
            v-if="showClose && dismissible"
            class="ui-dialog__close"
            :aria-label="resolvedCloseLabel"
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path
                d="M18 6 6 18M6 6l12 12"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </DialogClose>
        </div>
        <template v-else>
          <VisuallyHidden>
            <DialogTitle>{{ resolvedFallbackTitle }}</DialogTitle>
          </VisuallyHidden>
          <VisuallyHidden>
            <DialogDescription>{{ description || '' }}</DialogDescription>
          </VisuallyHidden>
        </template>

        <div class="ui-dialog__body">
          <slot :close="closeDialog" />
        </div>

        <div v-if="$slots.footer" class="ui-dialog__footer">
          <slot name="footer" :close="closeDialog" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script lang="ts">
export type { UiDialogSize } from '@givelotus/ui'

export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, ref, useSlots } from 'vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  VisuallyHidden,
} from 'reka-ui'
import {
  coordinateOverlayEscape,
  providePopupClose,
  resolveOverlayElement,
  useUiTranslate,
  type UiDialogSize,
} from '@givelotus/ui'

const props = withDefaults(
  defineProps<{
    open?: boolean
    defaultOpen?: boolean
    title?: string
    description?: string
    size?: UiDialogSize
    closeLabel?: string
    showClose?: boolean
    hideHeader?: boolean
    modal?: boolean
    dismissible?: boolean
    contentClass?: string
  }>(),
  {
    open: undefined,
    defaultOpen: false,
    title: undefined,
    description: undefined,
    size: 'md',
    closeLabel: undefined,
    showClose: true,
    hideHeader: false,
    modal: true,
    dismissible: true,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
}>()

const slots = useSlots()
const translate = useUiTranslate()
const internalOpen = ref(props.defaultOpen)
const contentRef = ref<unknown>(null)
const isControlled = computed(() => props.open !== undefined)

const showVisibleHeader = computed(
  () =>
    !props.hideHeader &&
    Boolean(
      props.title ||
      props.description ||
      slots.title ||
      (props.showClose && props.dismissible),
    ),
)

const resolvedCloseLabel = computed(() =>
  translate('close', props.closeLabel, 'Close'),
)

const resolvedFallbackTitle = computed(
  () => props.title || translate('dialog', undefined, 'Dialog'),
)

function handleOpenChange(nextOpen: boolean) {
  if (!isControlled.value) {
    internalOpen.value = nextOpen
  }
  emit('update:open', nextOpen)
}

function closeDialog() {
  if (!props.dismissible) return
  handleOpenChange(false)
}

providePopupClose(closeDialog)

function onEscapeKeyDown(event: KeyboardEvent) {
  coordinateOverlayEscape(event, resolveOverlayElement(contentRef.value), {
    persistent: !props.dismissible,
  })
}

function onOutsideInteract(event: Event) {
  if (!props.dismissible) {
    event.preventDefault()
  }
}

defineExpose({
  close: closeDialog,
})
</script>
