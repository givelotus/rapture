<template>
  <SliderRoot
    v-bind="$attrs"
    :model-value="sliderValue"
    :default-value="modelValue === undefined ? [defaultValue] : undefined"
    :min="min"
    :max="max"
    :step="step"
    :disabled="disabled"
    :orientation="orientation"
    :name="name"
    class="ui-slider"
    :class="{
      'ui-slider--dense': dense,
      'ui-slider--disabled': disabled,
      [`ui-slider--${orientation}`]: true,
    }"
    @update:model-value="handleValueUpdate"
    @value-commit="handleValueCommit"
  >
    <SliderTrack class="ui-slider__track">
      <SliderRange class="ui-slider__range" />
    </SliderTrack>
    <SliderThumb
      class="ui-slider__thumb"
      :aria-label="ariaLabel"
      :aria-labelledby="ariaLabelledby"
    />
  </SliderRoot>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { SliderRange, SliderRoot, SliderThumb, SliderTrack } from 'reka-ui'

const props = withDefaults(
  defineProps<{
    modelValue?: number
    defaultValue?: number
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    dense?: boolean
    orientation?: 'horizontal' | 'vertical'
    name?: string
    ariaLabel?: string
    ariaLabelledby?: string
  }>(),
  {
    modelValue: undefined,
    defaultValue: 0,
    min: 0,
    max: 100,
    step: 1,
    disabled: false,
    dense: false,
    orientation: 'horizontal',
    name: undefined,
    ariaLabel: undefined,
    ariaLabelledby: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
  'change': [value: number]
}>()

const sliderValue = computed<number[] | undefined>(() =>
  props.modelValue === undefined ? undefined : [props.modelValue],
)

function handleValueUpdate(values: number[] | undefined) {
  const next = values?.[0]
  if (typeof next === 'number') {
    emit('update:modelValue', next)
  }
}

function handleValueCommit(values: number[]) {
  const next = values[0]
  if (typeof next === 'number') {
    emit('change', next)
  }
}
</script>
