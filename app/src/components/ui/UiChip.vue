<template>
  <component
    :is="clickable ? 'button' : 'div'"
    class="ui-chip"
    :class="rootClasses"
    :type="clickable ? 'button' : undefined"
    :disabled="clickable && isDisabled ? true : undefined"
    :aria-disabled="isDisabled ? 'true' : undefined"
    @click="onClick"
  >
    <UiIcon
      v-if="icon"
      :name="icon"
      size="16px"
      class="ui-chip__icon ui-chip__icon--left"
    />
    <span class="ui-chip__content">
      <slot>{{ label }}</slot>
    </span>
    <UiIcon
      v-if="iconRight"
      :name="iconRight"
      size="16px"
      class="ui-chip__icon ui-chip__icon--right"
    />
    <button
      v-if="removable"
      type="button"
      class="ui-chip__remove"
      :disabled="isDisabled"
      :aria-label="t('remove')"
      @click.stop="onRemove"
    >
      <UiIcon name="cancel" size="16px" />
    </button>
  </component>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useTranslate } from '../../composables/useTranslate'
import UiIcon from './UiIcon.vue'

const t = useTranslate()

const props = withDefaults(
  defineProps<{
    label?: string | number
    icon?: string
    iconRight?: string
    color?: string
    textColor?: string
    size?: 'xs' | 'sm' | 'md' | 'lg' | string
    dense?: boolean
    square?: boolean
    outline?: boolean
    clickable?: boolean
    removable?: boolean
    selected?: boolean
    disable?: boolean
    disabled?: boolean
  }>(),
  {
    label: undefined,
    icon: undefined,
    iconRight: undefined,
    color: undefined,
    textColor: undefined,
    size: 'md',
    dense: false,
    square: false,
    outline: false,
    clickable: false,
    removable: false,
    selected: false,
    disable: false,
    disabled: false,
  },
)

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
  (e: 'remove'): void
}>()

const isDisabled = computed(() => props.disable || props.disabled)

const rootClasses = computed(() => {
  const classes: string[] = [`ui-chip--size-${props.size}`]
  if (props.dense) classes.push('ui-chip--dense')
  if (props.square) classes.push('ui-chip--square')
  if (props.outline) classes.push('ui-chip--outline')
  if (props.clickable) classes.push('ui-chip--clickable')
  if (props.selected) classes.push('ui-chip--selected')
  if (isDisabled.value) classes.push('ui-chip--disabled')
  if (props.color) {
    classes.push(
      props.outline
        ? `ui-chip--outline-${props.color}`
        : `ui-chip--bg-${props.color}`,
    )
  }
  if (props.textColor) {
    classes.push(`text-${props.textColor}`)
  }
  return classes
})

function onClick(event: MouseEvent): void {
  if (isDisabled.value) {
    event.preventDefault()
    return
  }
  if (props.clickable) emit('click', event)
}

function onRemove(): void {
  if (isDisabled.value) return
  emit('remove')
}
</script>
