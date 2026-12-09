<template>
  <ToastProvider v-if="!hasProvider" :swipe-direction="swipeDirection">
    <ToastRoot
      v-for="toast in toasts"
      :key="toast.id"
      :open="toast.open"
      :duration="toast.duration"
      :data-tone="toast.tone"
      :data-toast-id="toast.id"
      class="ui-toast"
      :class="`ui-toast--${toast.tone}`"
      @update:open="open => handleOpenChange(toast.id, open)"
    >
      <div class="ui-toast__body">
        <ToastTitle v-if="toast.title" class="ui-toast__title">
          {{ toast.title }}
        </ToastTitle>
        <ToastDescription class="ui-toast__description">
          {{ toast.message }}
        </ToastDescription>
      </div>

      <div v-if="toast.actions.length > 0" class="ui-toast__actions">
        <ToastAction
          v-for="(action, idx) in toast.actions"
          :key="`${toast.id}-action-${idx}`"
          :alt-text="action.altText ?? action.label"
          as-child
        >
          <button
            type="button"
            class="ui-toast__action"
            @click="() => action.onClick()"
          >
            {{ action.label }}
          </button>
        </ToastAction>
      </div>

      <ToastClose
        v-if="toast.dismissible"
        class="ui-toast__close"
        :aria-label="resolvedCloseLabel"
      >
        <svg
          viewBox="0 0 24 24"
          width="16"
          height="16"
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
      </ToastClose>
    </ToastRoot>

    <ToastViewport class="ui-toast__viewport" />
  </ToastProvider>

  <template v-else>
    <ToastRoot
      v-for="toast in toasts"
      :key="toast.id"
      :open="toast.open"
      :duration="toast.duration"
      :data-tone="toast.tone"
      :data-toast-id="toast.id"
      class="ui-toast"
      :class="`ui-toast--${toast.tone}`"
      @update:open="open => handleOpenChange(toast.id, open)"
    >
      <div class="ui-toast__body">
        <ToastTitle v-if="toast.title" class="ui-toast__title">
          {{ toast.title }}
        </ToastTitle>
        <ToastDescription class="ui-toast__description">
          {{ toast.message }}
        </ToastDescription>
      </div>

      <div v-if="toast.actions.length > 0" class="ui-toast__actions">
        <ToastAction
          v-for="(action, idx) in toast.actions"
          :key="`${toast.id}-action-${idx}`"
          :alt-text="action.altText ?? action.label"
          as-child
        >
          <button
            type="button"
            class="ui-toast__action"
            @click="() => action.onClick()"
          >
            {{ action.label }}
          </button>
        </ToastAction>
      </div>

      <ToastClose
        v-if="toast.dismissible"
        class="ui-toast__close"
        :aria-label="resolvedCloseLabel"
      >
        <svg
          viewBox="0 0 24 24"
          width="16"
          height="16"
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
      </ToastClose>
    </ToastRoot>

    <ToastViewport class="ui-toast__viewport" />
  </template>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue'
import {
  injectToastProviderContext,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastRoot,
  ToastTitle,
  ToastViewport,
} from 'reka-ui'
import { useToast } from './useToast'

const props = withDefaults(
  defineProps<{
    swipeDirection?: 'right' | 'left' | 'up' | 'down'
    closeLabel?: string
  }>(),
  {
    swipeDirection: 'right',
    closeLabel: undefined,
  },
)

const { toasts, dismiss } = useToast()
const hasProvider = injectToastProviderContext(null) !== null
const instance = getCurrentInstance()

const resolvedCloseLabel = computed(() => {
  if (props.closeLabel) return props.closeLabel
  const translator = instance?.appContext.config.globalProperties.$t as
    | ((key: string) => string)
    | undefined
  return typeof translator === 'function' ? translator('close') : 'Close'
})

function handleOpenChange(id: string, open: boolean) {
  if (!open) {
    dismiss(id)
  }
}
</script>
