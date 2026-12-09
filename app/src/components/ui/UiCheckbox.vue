<template>
  <div
    class="ui-checkbox-row"
    :class="{
      'ui-checkbox-row--disabled': disabled,
      'ui-checkbox-row--dense': dense,
    }"
  >
    <CheckboxRoot
      :id="controlId"
      v-bind="$attrs"
      :model-value="modelValue"
      :default-value="modelValue === undefined ? defaultValue : undefined"
      :disabled="disabled"
      :name="name"
      :aria-label="ariaLabel"
      class="ui-checkbox"
      @update:model-value="handleUpdate"
    >
      <CheckboxIndicator class="ui-checkbox__indicator">
        <svg
          v-if="modelValue === 'indeterminate'"
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          aria-hidden="true"
        >
          <path d="M3 8h10" stroke-linecap="round" />
        </svg>
        <svg
          v-else
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          aria-hidden="true"
        >
          <path
            d="M3.5 8.5 6.5 11.5 12.5 4.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </CheckboxIndicator>
    </CheckboxRoot>

    <div
      v-if="label || description || $slots.default"
      class="ui-checkbox__text"
    >
      <label :for="controlId" class="ui-checkbox__label">
        <slot>{{ label }}</slot>
      </label>
      <p v-if="description" class="ui-checkbox__description">
        {{ description }}
      </p>
    </div>
  </div>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed, useId } from 'vue'
import { CheckboxIndicator, CheckboxRoot } from 'reka-ui'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean | 'indeterminate'
    defaultValue?: boolean | 'indeterminate'
    label?: string
    description?: string
    disabled?: boolean
    dense?: boolean
    id?: string
    name?: string
    ariaLabel?: string
  }>(),
  {
    modelValue: undefined,
    defaultValue: false,
    label: undefined,
    description: undefined,
    disabled: false,
    dense: false,
    id: undefined,
    name: undefined,
    ariaLabel: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const fallbackId = useId()
const controlId = computed(() => props.id ?? fallbackId)

function handleUpdate(val: boolean | 'indeterminate') {
  emit('update:modelValue', val === true)
}
</script>
