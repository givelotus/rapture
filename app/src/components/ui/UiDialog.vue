<template>
  <DialogRoot
    :open="open"
    :default-open="open === undefined ? defaultOpen : undefined"
    :modal="modal"
    @update:open="val => emit('update:open', val)"
  >
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>

    <DialogPortal>
      <DialogOverlay class="ui-dialog__overlay" />
      <DialogContent
        data-ui-overlay="dialog"
        class="ui-dialog__content"
        :class="[`ui-dialog__content--${size}`, contentClass]"
        @escape-key-down="onDismissEvent"
        @pointer-down-outside="onDismissEvent"
        @interact-outside="onDismissEvent"
      >
        <div
          v-if="
            !hideHeader &&
            (title || description || $slots.title || (showClose && dismissible))
          "
          class="ui-dialog__header"
        >
          <div class="ui-dialog__headings">
            <DialogTitle v-if="title || $slots.title" class="ui-dialog__title">
              <slot name="title">{{ title }}</slot>
            </DialogTitle>
            <DialogDescription
              v-if="description || $slots.description"
              class="ui-dialog__description"
            >
              <slot name="description">{{ description }}</slot>
            </DialogDescription>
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
          <DialogTitle v-if="title" class="q-sr-only">
            {{ title }}
          </DialogTitle>
          <DialogDescription v-if="description" class="q-sr-only">
            {{ description }}
          </DialogDescription>
        </template>

        <div class="ui-dialog__body">
          <slot />
        </div>

        <div v-if="$slots.footer" class="ui-dialog__footer">
          <slot name="footer" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from 'reka-ui'

export type UiDialogSize = 'sm' | 'md' | 'lg' | 'drawer'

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

const instance = getCurrentInstance()

const resolvedCloseLabel = computed(() => {
  if (props.closeLabel) return props.closeLabel
  const translator = instance?.appContext.config.globalProperties.$t as
    | ((key: string) => string)
    | undefined
  return typeof translator === 'function' ? translator('close') : 'Close'
})

function onDismissEvent(event: Event) {
  if (!props.dismissible) {
    event.preventDefault()
  }
}
</script>
