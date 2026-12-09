<template>
  <component
    :is="rootTag"
    ref="rootEl"
    class="ui-btn"
    :class="rootClasses"
    v-bind="rootAttrs"
    :aria-disabled="isDisabled ? 'true' : undefined"
    :aria-busy="loading ? 'true' : undefined"
    :title="tooltip || undefined"
    :data-tooltip="tooltip || undefined"
    :data-no-caps="noCaps ? 'true' : undefined"
    @click="onClick"
  >
    <span class="ui-btn__content">
      <UiSpinner v-if="loading" class="ui-btn__spinner" :size="spinnerSize" />
      <template v-else>
        <UiIcon
          v-if="icon"
          :name="icon"
          :size="iconSize"
          :left="hasLabelOrSlot"
        />
        <span v-if="label && !$slots.default" class="ui-btn__label">{{
          label
        }}</span>
        <slot />
        <UiIcon
          v-if="iconRight"
          :name="iconRight"
          :size="iconSize"
          :right="hasLabelOrSlot"
        />
      </template>
    </span>
  </component>
</template>

<script setup lang="ts">
import { computed, ref, useSlots } from 'vue'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import UiIcon from './UiIcon.vue'
import UiSpinner from './UiSpinner.vue'

const props = withDefaults(
  defineProps<{
    label?: string
    icon?: string
    iconRight?: string
    color?: string
    textColor?: string
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | string
    type?: 'button' | 'submit' | 'reset' | 'a'
    to?: RouteLocationRaw
    href?: string
    target?: string
    rel?: string
    flat?: boolean
    outline?: boolean
    unelevated?: boolean
    round?: boolean
    rounded?: boolean
    dense?: boolean
    noCaps?: boolean
    stretch?: boolean
    loading?: boolean
    disable?: boolean
    disabled?: boolean
    tooltip?: string
  }>(),
  {
    label: undefined,
    icon: undefined,
    iconRight: undefined,
    color: undefined,
    textColor: undefined,
    size: 'md',
    type: 'button',
    to: undefined,
    href: undefined,
    target: undefined,
    rel: undefined,
    flat: false,
    outline: false,
    unelevated: false,
    round: false,
    rounded: false,
    dense: false,
    noCaps: true,
    stretch: false,
    loading: false,
    disable: false,
    disabled: false,
    tooltip: undefined,
  },
)

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

const slots = useSlots()
const rootEl = ref<HTMLElement | null>(null)

const isDisabled = computed(
  () => props.disable || props.disabled || props.loading,
)

const isRouterLink = computed(() => props.to !== undefined && !isDisabled.value)
const isAnchor = computed(
  () =>
    !isRouterLink.value &&
    !isDisabled.value &&
    (props.href !== undefined || props.type === 'a'),
)

const rootTag = computed(() => {
  if (isRouterLink.value) return RouterLink
  if (isAnchor.value) return 'a'
  return 'button'
})

const computedRel = computed(() => {
  if (props.rel) return props.rel
  if (props.target === '_blank') return 'noopener noreferrer'
  return undefined
})

const rootAttrs = computed(() => {
  if (isRouterLink.value) {
    return {
      to: props.to,
      ...(props.target ? { target: props.target } : {}),
      ...(computedRel.value ? { rel: computedRel.value } : {}),
    }
  }
  if (isAnchor.value) {
    return {
      ...(props.href !== undefined ? { href: props.href } : {}),
      ...(props.target ? { target: props.target } : {}),
      ...(computedRel.value ? { rel: computedRel.value } : {}),
    }
  }
  return {
    type: props.type === 'a' ? 'button' : props.type,
    disabled: isDisabled.value,
  }
})

const hasLabelOrSlot = computed(() => Boolean(props.label || slots.default))

const iconSize = computed(() => {
  if (props.size === 'xs') return '14px'
  if (props.size === 'sm') return '16px'
  if (props.size === 'lg') return '22px'
  if (props.size === 'xl') return '26px'
  return '18px'
})

const spinnerSize = computed(() => {
  if (props.size === 'xs' || props.size === 'sm') return '14px'
  return '18px'
})

const rootClasses = computed(() => {
  const classes: string[] = [`ui-btn--size-${props.size}`]
  if (props.flat) classes.push('ui-btn--flat')
  if (props.outline) classes.push('ui-btn--outline')
  if (props.unelevated) classes.push('ui-btn--unelevated')
  if (props.round) classes.push('ui-btn--round')
  if (props.rounded) classes.push('ui-btn--rounded')
  if (props.dense) classes.push('ui-btn--dense')
  if (props.stretch) classes.push('ui-btn--stretch')
  if (isDisabled.value) classes.push('ui-btn--disabled')
  if (props.color) {
    classes.push(
      props.flat || props.outline
        ? `ui-btn--color-${props.color}`
        : `ui-btn--filled-${props.color}`,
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
    event.stopPropagation()
    return
  }
  emit('click', event)
}

function focus(): void {
  const target = rootEl.value as HTMLElement | { $el?: HTMLElement } | null
  if (!target) return
  if ('focus' in target && typeof target.focus === 'function') {
    target.focus()
    return
  }
  if ('$el' in target && target.$el && typeof target.$el.focus === 'function') {
    target.$el.focus()
  }
}

defineExpose({ focus, el: rootEl })
</script>
