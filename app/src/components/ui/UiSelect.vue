<template>
  <SelectRoot
    :model-value="modelValue"
    :default-value="modelValue === undefined ? defaultValue : undefined"
    :disabled="disabled"
    :name="name"
    @update:model-value="val => emit('update:modelValue', String(val))"
  >
    <SelectTrigger
      v-bind="$attrs"
      :id="id"
      class="ui-select__trigger"
      :class="triggerClass"
      :aria-label="ariaLabel"
    >
      <SelectValue :placeholder="placeholder" class="ui-select__value" />
      <svg
        class="ui-select__chevron"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </SelectTrigger>

    <SelectPortal>
      <SelectContent
        data-ui-overlay="select"
        class="ui-select__content"
        :class="contentClass"
        position="popper"
        :side-offset="6"
      >
        <SelectViewport class="ui-select__viewport">
          <template
            v-for="[groupName, groupItems] in groupedOptions"
            :key="groupName"
          >
            <SelectGroup v-if="groupName">
              <SelectLabel class="ui-select__group-label">
                {{ groupName }}
              </SelectLabel>
              <SelectItem
                v-for="opt in groupItems"
                :key="opt.value"
                :value="opt.value"
                :disabled="opt.disabled"
                class="ui-select__item"
              >
                <SelectItemText>{{ opt.label }}</SelectItemText>
                <SelectItemIndicator
                  class="ui-select__check"
                  aria-hidden="true"
                >
                  ✓
                </SelectItemIndicator>
              </SelectItem>
            </SelectGroup>
            <template v-else>
              <SelectItem
                v-for="opt in groupItems"
                :key="opt.value"
                :value="opt.value"
                :disabled="opt.disabled"
                class="ui-select__item"
              >
                <SelectItemText>{{ opt.label }}</SelectItemText>
                <SelectItemIndicator
                  class="ui-select__check"
                  aria-hidden="true"
                >
                  ✓
                </SelectItemIndicator>
              </SelectItem>
            </template>
          </template>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import {
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectLabel,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'

export interface UiSelectOption {
  value: string
  label: string
  disabled?: boolean
  group?: string
}

const props = withDefaults(
  defineProps<{
    options: UiSelectOption[]
    modelValue?: string
    defaultValue?: string
    placeholder?: string
    disabled?: boolean
    ariaLabel?: string
    name?: string
    id?: string
    triggerClass?: string
    contentClass?: string
  }>(),
  {
    modelValue: undefined,
    defaultValue: undefined,
    placeholder: undefined,
    disabled: false,
    ariaLabel: undefined,
    name: undefined,
    id: undefined,
    triggerClass: undefined,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const groupedOptions = computed(() => {
  const groups = new Map<string, UiSelectOption[]>()
  for (const opt of props.options) {
    const key = opt.group ?? ''
    const existing = groups.get(key) ?? []
    existing.push(opt)
    groups.set(key, existing)
  }
  return Array.from(groups.entries())
})
</script>
