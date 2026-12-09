<template>
  <div class="ui-input" :class="rootClasses">
    <div v-if="$slots.before" class="ui-input__before">
      <slot name="before" />
    </div>

    <div class="ui-input__inner">
      <label v-if="label" :for="inputId" class="ui-input__label">
        {{ label }}
      </label>

      <div class="ui-input__control">
        <div v-if="$slots.prepend" class="ui-input__prepend">
          <slot name="prepend" />
        </div>

        <span v-if="prefix" class="ui-input__affix ui-input__prefix">
          {{ prefix }}
        </span>

        <textarea
          v-if="isTextarea"
          :id="inputId"
          ref="nativeEl"
          class="ui-input__native ui-input__textarea"
          :class="inputClass"
          :style="textareaStyle"
          :value="stringValue"
          :name="name"
          :placeholder="placeholder"
          :rows="rows"
          :readonly="readonly"
          :disabled="isDisabled"
          :maxlength="maxlength"
          :autocomplete="autocomplete"
          :autofocus="autofocus"
          :aria-invalid="hasError ? 'true' : undefined"
          :aria-describedby="describedById"
          :aria-label="ariaLabel"
          @input="onTextInput"
          @focus="onFocus"
          @blur="onBlur"
          @keydown="emit('keydown', $event)"
          @keyup="emit('keyup', $event)"
        />

        <input
          v-else-if="type === 'file'"
          :id="inputId"
          ref="nativeEl"
          type="file"
          class="ui-input__native ui-input__file"
          :class="inputClass"
          :style="inputStyle"
          :name="name"
          :accept="accept"
          :multiple="multiple"
          :disabled="isDisabled"
          :aria-invalid="hasError ? 'true' : undefined"
          :aria-describedby="describedById"
          :aria-label="ariaLabel"
          @change="onFileChange"
          @focus="onFocus"
          @blur="onBlur"
        />

        <input
          v-else
          :id="inputId"
          ref="nativeEl"
          :type="type"
          class="ui-input__native"
          :class="inputClass"
          :style="inputStyle"
          :value="stringValue"
          :name="name"
          :placeholder="placeholder"
          :readonly="readonly"
          :disabled="isDisabled"
          :maxlength="maxlength"
          :min="min"
          :max="max"
          :step="step"
          :autocomplete="autocomplete"
          :inputmode="inputmode"
          :autofocus="autofocus"
          :aria-invalid="hasError ? 'true' : undefined"
          :aria-describedby="describedById"
          :aria-label="ariaLabel"
          @input="onTextInput"
          @focus="onFocus"
          @blur="onBlur"
          @keydown="emit('keydown', $event)"
          @keyup="emit('keyup', $event)"
        />

        <span v-if="suffix" class="ui-input__affix ui-input__suffix">
          {{ suffix }}
        </span>

        <button
          v-if="clearable && hasValue && !readonly && !isDisabled"
          type="button"
          class="ui-input__clear"
          :aria-label="t('clear')"
          @click="onClear"
        >
          <UiIcon name="cancel" size="16px" />
        </button>

        <div v-if="$slots.append" class="ui-input__append">
          <slot name="append" />
        </div>
      </div>

      <div v-if="showBottom" :id="bottomId" class="ui-input__bottom">
        <div
          v-if="hasError && activeErrorMessage"
          class="ui-input__error"
          role="alert"
        >
          {{ activeErrorMessage }}
        </div>
        <div v-else-if="$slots.hint || hint" class="ui-input__hint">
          <slot name="hint">{{ hint }}</slot>
        </div>
        <div v-if="counter" class="ui-input__counter">
          {{ counterText }}
        </div>
      </div>
    </div>

    <div v-if="$slots.after" class="ui-input__after">
      <slot name="after" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { CSSProperties } from 'vue'
import { useTranslate } from '../../composables/useTranslate'
import UiIcon from './UiIcon.vue'
import { runValidationRules, useUiFormField } from './ui-form-context'
import type { UiValidationRule } from './ui-form-context'

const t = useTranslate()

let nextInputUid = 0

type InputModelValue = string | number | File | File[] | null | undefined

const props = withDefaults(
  defineProps<{
    modelValue?: InputModelValue
    type?:
      | 'text'
      | 'password'
      | 'textarea'
      | 'email'
      | 'search'
      | 'tel'
      | 'file'
      | 'number'
      | 'url'
      | 'time'
      | 'date'
    label?: string
    name?: string
    placeholder?: string
    hint?: string
    prefix?: string
    suffix?: string
    accept?: string
    multiple?: boolean
    rows?: number | string
    autogrow?: boolean
    outlined?: boolean
    filled?: boolean
    standout?: boolean | string
    borderless?: boolean
    dense?: boolean
    square?: boolean
    rounded?: boolean
    clearable?: boolean
    readonly?: boolean
    disable?: boolean
    disabled?: boolean
    autofocus?: boolean
    counter?: boolean
    maxlength?: number | string
    min?: number | string
    max?: number | string
    step?: number | string
    autocomplete?: string
    inputmode?:
      | 'none'
      | 'text'
      | 'decimal'
      | 'numeric'
      | 'tel'
      | 'search'
      | 'email'
      | 'url'
    rules?: UiValidationRule<InputModelValue>[]
    lazyRules?: boolean | 'ondemand'
    error?: boolean
    errorMessage?: string
    hideBottomSpace?: boolean
    inputClass?: string | string[] | Record<string, boolean>
    inputStyle?: string | CSSProperties
    ariaLabel?: string
    forId?: string
  }>(),
  {
    modelValue: '',
    type: 'text',
    label: undefined,
    name: undefined,
    placeholder: undefined,
    hint: undefined,
    prefix: undefined,
    suffix: undefined,
    accept: undefined,
    multiple: false,
    rows: 3,
    autogrow: false,
    outlined: false,
    filled: false,
    standout: false,
    borderless: false,
    dense: false,
    square: false,
    rounded: false,
    clearable: false,
    readonly: false,
    disable: false,
    disabled: false,
    autofocus: false,
    counter: false,
    maxlength: undefined,
    min: undefined,
    max: undefined,
    step: undefined,
    autocomplete: undefined,
    inputmode: undefined,
    rules: undefined,
    lazyRules: false,
    error: undefined,
    errorMessage: undefined,
    hideBottomSpace: false,
    inputClass: undefined,
    inputStyle: undefined,
    ariaLabel: undefined,
    forId: undefined,
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: InputModelValue): void
  (e: 'focus', event: FocusEvent): void
  (e: 'blur', event: FocusEvent): void
  (e: 'clear', previousValue: InputModelValue): void
  (e: 'keydown', event: KeyboardEvent): void
  (e: 'keyup', event: KeyboardEvent): void
}>()

const uid = ++nextInputUid
const inputId = computed(() => props.forId || `ui-input-${uid}`)
const bottomId = computed(() => `${inputId.value}-bottom`)

const nativeEl = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const isFocused = ref(false)
const internalError = ref(false)
const internalErrorMessage = ref('')
const autogrowHeight = ref<string | undefined>(undefined)

const isTextarea = computed(() => props.type === 'textarea' || props.autogrow)
const isDisabled = computed(() => props.disable || props.disabled)

const stringValue = computed(() => {
  if (props.modelValue === null || props.modelValue === undefined) return ''
  if (typeof props.modelValue === 'string') return props.modelValue
  if (typeof props.modelValue === 'number') return String(props.modelValue)
  return ''
})

const hasValue = computed(() => {
  if (props.modelValue === null || props.modelValue === undefined) return false
  if (Array.isArray(props.modelValue)) return props.modelValue.length > 0
  return String(props.modelValue).length > 0
})

const hasError = computed(() =>
  props.error !== undefined ? props.error : internalError.value,
)

const activeErrorMessage = computed(() =>
  props.error !== undefined
    ? props.errorMessage ?? ''
    : internalErrorMessage.value || props.errorMessage || '',
)

const counterText = computed(() => {
  const len = stringValue.value.length
  return props.maxlength !== undefined
    ? `${len} / ${props.maxlength}`
    : `${len}`
})

const showBottom = computed(() => {
  if (hasError.value && activeErrorMessage.value) return true
  if (props.hint || props.counter) return true
  if (!props.hideBottomSpace && (props.rules?.length ?? 0) > 0) return true
  return false
})

const describedById = computed(() =>
  showBottom.value ? bottomId.value : undefined,
)

const rootClasses = computed(() => ({
  'ui-input--outlined': props.outlined,
  'ui-input--filled': props.filled,
  'ui-input--standout': Boolean(props.standout),
  'ui-input--borderless': props.borderless,
  'ui-input--dense': props.dense,
  'ui-input--square': props.square,
  'ui-input--rounded': props.rounded,
  'ui-input--focused': isFocused.value,
  'ui-input--error': hasError.value,
  'ui-input--disabled': isDisabled.value,
  'ui-input--readonly': props.readonly,
  'ui-input--textarea': isTextarea.value,
  'ui-input--autogrow': props.autogrow,
}))

const textareaStyle = computed(() => {
  const base =
    typeof props.inputStyle === 'object' && props.inputStyle !== null
      ? { ...props.inputStyle }
      : {}
  if (props.autogrow && autogrowHeight.value) {
    return {
      ...base,
      height: autogrowHeight.value,
      overflowY: 'hidden' as const,
    }
  }
  return props.inputStyle
})

function syncAutogrowHeight(): void {
  if (!props.autogrow) return
  const el = nativeEl.value
  if (!el || el.tagName !== 'TEXTAREA') return
  el.style.height = 'auto'
  const nextHeight = el.scrollHeight
  if (nextHeight > 0) {
    autogrowHeight.value = `${nextHeight}px`
    el.style.height = autogrowHeight.value
  }
}

async function validate(
  val: InputModelValue = props.modelValue,
): Promise<boolean> {
  const result = await runValidationRules(val, props.rules)
  internalError.value = !result.valid
  internalErrorMessage.value = result.message
  return result.valid
}

function resetValidation(): void {
  internalError.value = false
  internalErrorMessage.value = ''
}

function focus(): void {
  nativeEl.value?.focus()
}

function blur(): void {
  nativeEl.value?.blur()
}

function select(): void {
  if (nativeEl.value && typeof nativeEl.value.select === 'function') {
    nativeEl.value.select()
  }
}

function openPicker(event?: Event): void {
  if (event && typeof event.preventDefault === 'function') {
    event.preventDefault()
  }
  const el = nativeEl.value
  if (!el || isDisabled.value) return
  if (
    el instanceof HTMLInputElement &&
    typeof el.showPicker === 'function' &&
    props.type !== 'file'
  ) {
    try {
      el.showPicker()
      return
    } catch {
      // Fallback to click() when showPicker is blocked or unsupported.
    }
  }
  el.click()
}

function pickFiles(event?: Event): void {
  openPicker(event)
}

useUiFormField({
  validate: () => validate(props.modelValue),
  resetValidation,
  focus,
})

function onTextInput(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  const raw = target.value
  const nextVal: InputModelValue =
    props.type === 'number' && raw !== '' ? Number(raw) : raw
  emit('update:modelValue', nextVal)
  if (props.autogrow) {
    void nextTick(syncAutogrowHeight)
  }
  if (!props.lazyRules) {
    void validate(nextVal)
  }
}

function onFileChange(event: Event): void {
  const target = event.target as HTMLInputElement
  const fileList = target.files
  let nextVal: InputModelValue = null
  if (fileList && fileList.length > 0) {
    nextVal = props.multiple ? Array.from(fileList) : fileList[0] ?? null
  }
  emit('update:modelValue', nextVal)
  if (!props.lazyRules) {
    void validate(nextVal)
  }
}

function onFocus(event: FocusEvent): void {
  isFocused.value = true
  emit('focus', event)
}

function onBlur(event: FocusEvent): void {
  isFocused.value = false
  emit('blur', event)
  if (props.lazyRules === true) {
    void validate(props.modelValue)
  }
}

function onClear(): void {
  const prev = props.modelValue
  emit('update:modelValue', '')
  emit('clear', prev)
  resetValidation()
  if (props.autogrow) {
    void nextTick(syncAutogrowHeight)
  }
}

watch(
  () => props.modelValue,
  () => {
    if (props.autogrow) {
      void nextTick(syncAutogrowHeight)
    }
  },
)

onMounted(() => {
  if (props.autogrow) {
    syncAutogrowHeight()
  }
  if (props.autofocus) {
    focus()
  }
})

defineExpose({
  focus,
  blur,
  select,
  validate,
  resetValidation,
  openPicker,
  pickFiles,
  nativeEl,
})
</script>
