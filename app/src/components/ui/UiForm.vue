<template>
  <form
    ref="formEl"
    class="ui-form"
    novalidate
    @submit.prevent="onNativeSubmit"
    @reset="onNativeReset"
  >
    <slot />
  </form>
</template>

<script setup lang="ts">
import { onMounted, provide, ref } from 'vue'
import { UI_FORM_KEY } from './ui-form-context'
import type { UiFormFieldRegistration } from './ui-form-context'

const props = withDefaults(
  defineProps<{
    autofocus?: boolean
    greedy?: boolean
    noErrorFocus?: boolean
  }>(),
  {
    autofocus: false,
    greedy: false,
    noErrorFocus: false,
  },
)

const emit = defineEmits<{
  (e: 'submit', event?: Event): void
  (e: 'reset', event?: Event): void
  (e: 'validation-success'): void
  (e: 'validation-error', field: UiFormFieldRegistration): void
}>()

const formEl = ref<HTMLFormElement | null>(null)
const fields = new Set<UiFormFieldRegistration>()

provide(UI_FORM_KEY, {
  registerField(field: UiFormFieldRegistration): () => void {
    fields.add(field)
    return () => {
      fields.delete(field)
    }
  },
})

function focusFirstField(): void {
  const first = formEl.value?.querySelector<HTMLElement>(
    'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )
  first?.focus()
}

onMounted(() => {
  if (props.autofocus) {
    focusFirstField()
  }
})

async function validate(shouldFocus?: boolean): Promise<boolean> {
  const focusOnError = shouldFocus ?? !props.noErrorFocus
  let firstInvalid: UiFormFieldRegistration | null = null

  for (const field of Array.from(fields)) {
    const ok = await field.validate()
    if (!ok) {
      if (!firstInvalid) {
        firstInvalid = field
      }
      if (!props.greedy) {
        break
      }
    }
  }

  if (firstInvalid) {
    if (focusOnError) {
      firstInvalid.focus?.()
    }
    emit('validation-error', firstInvalid)
    return false
  }

  emit('validation-success')
  return true
}

function resetValidation(): void {
  for (const field of Array.from(fields)) {
    field.resetValidation()
  }
}

async function submit(event?: Event): Promise<boolean> {
  if (event && typeof event.preventDefault === 'function') {
    event.preventDefault()
  }
  const valid = await validate()
  if (valid) {
    emit('submit', event)
  }
  return valid
}

function onNativeSubmit(event: Event): void {
  void submit(event)
}

function onNativeReset(event: Event): void {
  resetValidation()
  emit('reset', event)
}

defineExpose({
  validate,
  resetValidation,
  submit,
  focus: focusFirstField,
})
</script>
