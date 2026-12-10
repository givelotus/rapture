<template>
  <BaseUiDialog
    :open="open"
    :default-open="defaultOpen"
    :title="title"
    :description="description"
    :size="size"
    :close-label="closeLabel"
    :show-close="showClose"
    :hide-header="hideHeader"
    :modal="modal"
    :dismissible="dismissible"
    :content-class="contentClass"
    v-bind="$attrs"
    @update:open="emit('update:open', $event)"
  >
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
  </BaseUiDialog>
</template>

<script lang="ts">
export type { UiDialogSize } from '@givelotus/ui'

export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { UiDialog as BaseUiDialog, type UiDialogSize } from '@givelotus/ui'

withDefaults(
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
</script>
