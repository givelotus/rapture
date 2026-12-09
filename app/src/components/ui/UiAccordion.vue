<template>
  <AccordionRoot
    v-if="isMultiItem"
    :type="type"
    :collapsible="type === 'single' ? collapsible : undefined"
    :disabled="disabled"
    :model-value="multiModelValue"
    :default-value="multiDefaultValue"
    class="ui-accordion"
    @update:model-value="handleMultiUpdate"
  >
    <AccordionItem
      v-for="item in items"
      :key="item.value"
      :value="item.value"
      :disabled="item.disabled"
      class="ui-accordion__item"
    >
      <AccordionHeader class="ui-accordion__header">
        <AccordionTrigger class="ui-accordion__trigger">
          <div class="ui-accordion__trigger-text">
            <span class="ui-accordion__label">{{ item.label }}</span>
            <span v-if="item.caption" class="ui-accordion__caption">
              {{ item.caption }}
            </span>
          </div>
          <svg
            class="ui-accordion__chevron"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              d="m6 9 6 6 6-6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionContent class="ui-accordion__content">
        <div class="ui-accordion__body">
          <slot :name="`item-${item.value}`" :item="item">
            <slot name="content" :item="item">{{ item.content }}</slot>
          </slot>
        </div>
      </AccordionContent>
    </AccordionItem>
  </AccordionRoot>

  <AccordionRoot
    v-else
    type="single"
    :collapsible="collapsible"
    :disabled="disabled"
    :model-value="singleRootValue"
    :default-value="
      modelValue === undefined
        ? defaultOpen
          ? SINGLE_ITEM_VALUE
          : ''
        : undefined
    "
    class="ui-accordion ui-accordion--single"
    @update:model-value="handleSingleUpdate"
  >
    <AccordionItem :value="SINGLE_ITEM_VALUE" class="ui-accordion__item">
      <AccordionHeader class="ui-accordion__header">
        <AccordionTrigger class="ui-accordion__trigger">
          <div class="ui-accordion__trigger-text">
            <slot name="header">
              <span class="ui-accordion__label">{{ label }}</span>
              <span v-if="caption" class="ui-accordion__caption">
                {{ caption }}
              </span>
            </slot>
          </div>
          <svg
            class="ui-accordion__chevron"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              d="m6 9 6 6 6-6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionContent class="ui-accordion__content">
        <div class="ui-accordion__body">
          <slot />
        </div>
      </AccordionContent>
    </AccordionItem>
  </AccordionRoot>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionRoot,
  AccordionTrigger,
} from 'reka-ui'

export interface UiAccordionItem {
  value: string
  label: string
  caption?: string
  content?: string
  disabled?: boolean
}

const SINGLE_ITEM_VALUE = 'item'

const props = withDefaults(
  defineProps<{
    items?: UiAccordionItem[]
    type?: 'single' | 'multiple'
    collapsible?: boolean
    disabled?: boolean
    modelValue?: boolean | string | string[]
    defaultValue?: string | string[]
    defaultOpen?: boolean
    label?: string
    caption?: string
  }>(),
  {
    items: undefined,
    type: 'single',
    collapsible: true,
    disabled: false,
    modelValue: undefined,
    defaultValue: undefined,
    defaultOpen: false,
    label: undefined,
    caption: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean | string | string[]]
}>()

const isMultiItem = computed(() =>
  Boolean(props.items && props.items.length > 0),
)

const singleRootValue = computed<string | undefined>(() => {
  if (props.modelValue === undefined) return undefined
  return props.modelValue ? SINGLE_ITEM_VALUE : ''
})

const multiModelValue = computed<string | string[] | undefined>(() => {
  if (props.modelValue === undefined || typeof props.modelValue === 'boolean') {
    return undefined
  }
  return props.modelValue
})

const multiDefaultValue = computed<string | string[] | undefined>(() => {
  if (multiModelValue.value !== undefined) return undefined
  return props.defaultValue
})

function handleSingleUpdate(val: string | string[] | undefined) {
  emit('update:modelValue', val === SINGLE_ITEM_VALUE)
}

function handleMultiUpdate(val: string | string[] | undefined) {
  emit('update:modelValue', val ?? (props.type === 'multiple' ? [] : ''))
}
</script>
