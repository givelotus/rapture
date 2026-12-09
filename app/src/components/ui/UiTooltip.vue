<template>
  <TooltipProvider v-if="!hasProvider" :delay-duration="delayDuration ?? 250">
    <TooltipRoot
      :open="disabled ? false : open"
      :default-open="open === undefined && !disabled ? defaultOpen : undefined"
      :delay-duration="delayDuration"
      :disabled="disabled"
      @update:open="val => emit('update:open', val)"
    >
      <TooltipTrigger as-child>
        <slot />
      </TooltipTrigger>
      <TooltipPortal>
        <TooltipContent
          :side="side"
          :side-offset="sideOffset"
          class="ui-tooltip__content"
          :class="contentClass"
        >
          <slot name="content">{{ content }}</slot>
          <TooltipArrow class="ui-tooltip__arrow" :width="10" :height="5" />
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
  </TooltipProvider>
  <TooltipRoot
    v-else
    :open="disabled ? false : open"
    :default-open="open === undefined && !disabled ? defaultOpen : undefined"
    :delay-duration="delayDuration"
    :disabled="disabled"
    @update:open="val => emit('update:open', val)"
  >
    <TooltipTrigger as-child>
      <slot />
    </TooltipTrigger>
    <TooltipPortal>
      <TooltipContent
        :side="side"
        :side-offset="sideOffset"
        class="ui-tooltip__content"
        :class="contentClass"
      >
        <slot name="content">{{ content }}</slot>
        <TooltipArrow class="ui-tooltip__arrow" :width="10" :height="5" />
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>
</template>

<script setup lang="ts">
import {
  injectTooltipProviderContext,
  TooltipArrow,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
} from 'reka-ui'

withDefaults(
  defineProps<{
    content?: string
    side?: 'top' | 'right' | 'bottom' | 'left'
    sideOffset?: number
    delayDuration?: number
    disabled?: boolean
    open?: boolean
    defaultOpen?: boolean
    contentClass?: string
  }>(),
  {
    content: undefined,
    side: 'top',
    sideOffset: 6,
    delayDuration: undefined,
    disabled: false,
    open: undefined,
    defaultOpen: false,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
}>()

const hasProvider = injectTooltipProviderContext(null) !== null
</script>
