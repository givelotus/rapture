<template>
  <div class="ui-switch-row" :class="{ 'ui-switch-row--disabled': disabled }">
    <SwitchRoot
      :id="controlId"
      :model-value="modelValue"
      :default-value="modelValue === undefined ? defaultValue : undefined"
      :disabled="disabled"
      :name="name"
      :aria-label="ariaLabel"
      class="ui-switch"
      @update:model-value="val => emit('update:modelValue', Boolean(val))"
    >
      <SwitchThumb class="ui-switch__thumb" />
    </SwitchRoot>

    <div v-if="label || description || $slots.default" class="ui-switch__text">
      <label :for="controlId" class="ui-switch__label">
        <slot>{{ label }}</slot>
      </label>
      <p v-if="description" class="ui-switch__description">
        {{ description }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import { SwitchRoot, SwitchThumb } from 'reka-ui'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    defaultValue?: boolean
    label?: string
    description?: string
    disabled?: boolean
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
</script>
