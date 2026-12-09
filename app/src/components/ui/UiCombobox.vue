<template>
  <div
    class="ui-combobox"
    :class="{
      'ui-combobox--disabled': disabled,
      'ui-combobox--invalid': Boolean(errorMessage),
    }"
  >
    <label v-if="label" :for="inputId" class="ui-combobox__label">
      {{ label }}
    </label>
    <ComboboxRoot
      :model-value="currentValue"
      :open="isOpenControlled ? open : internalOpen"
      :disabled="disabled"
      :name="name"
      :ignore-filter="true"
      :reset-search-term-on-blur="false"
      :reset-search-term-on-select="false"
      @update:model-value="handleSelectValue"
      @update:open="handleOpenChange"
    >
      <ComboboxAnchor class="ui-combobox__anchor">
        <ComboboxInput
          :id="inputId"
          v-bind="$attrs"
          :model-value="searchQuery"
          :placeholder="placeholder"
          :disabled="disabled"
          :aria-label="ariaLabel ?? label"
          :aria-invalid="errorMessage ? 'true' : undefined"
          :aria-describedby="errorMessage ? errorId : undefined"
          class="ui-combobox__input"
          :class="inputClass"
          @update:model-value="handleSearchInput"
          @keydown.enter="onInputEnter"
          @blur="onInputBlur"
        />
        <span v-if="loading" class="ui-combobox__spinner" aria-hidden="true" />
        <ComboboxTrigger
          class="ui-combobox__trigger"
          :disabled="disabled"
          :aria-label="ariaLabel ?? label ?? 'Toggle options'"
        >
          <svg
            class="ui-combobox__chevron"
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
        </ComboboxTrigger>
      </ComboboxAnchor>

      <ComboboxPortal>
        <ComboboxContent
          ref="contentRef"
          data-ui-overlay="combobox"
          :data-persistent="persistent ? 'true' : undefined"
          position="popper"
          :side-offset="6"
          class="ui-combobox__content"
          :class="contentClass"
          @escape-key-down="onEscapeKeyDown"
          @pointer-down-outside="onOutsideInteract"
          @interact-outside="onOutsideInteract"
        >
          <ComboboxViewport class="ui-combobox__viewport">
            <template
              v-for="[groupName, groupItems] in groupedFilteredOptions"
              :key="groupName"
            >
              <ComboboxGroup v-if="groupName">
                <ComboboxLabel class="ui-combobox__group-label">
                  {{ groupName }}
                </ComboboxLabel>
                <ComboboxItem
                  v-for="opt in groupItems"
                  :key="opt.value"
                  :value="opt.value"
                  :disabled="opt.disabled"
                  class="ui-combobox__item"
                >
                  <span>{{ opt.label }}</span>
                  <ComboboxItemIndicator
                    class="ui-combobox__check"
                    aria-hidden="true"
                  >
                    ✓
                  </ComboboxItemIndicator>
                </ComboboxItem>
              </ComboboxGroup>
              <template v-else>
                <ComboboxItem
                  v-for="opt in groupItems"
                  :key="opt.value"
                  :value="opt.value"
                  :disabled="opt.disabled"
                  class="ui-combobox__item"
                >
                  <span>{{ opt.label }}</span>
                  <ComboboxItemIndicator
                    class="ui-combobox__check"
                    aria-hidden="true"
                  >
                    ✓
                  </ComboboxItemIndicator>
                </ComboboxItem>
              </template>
            </template>

            <ComboboxItem
              v-if="showCreateOption"
              :value="trimmedQuery"
              class="ui-combobox__item ui-combobox__item--create"
              data-test="combobox-create-option"
            >
              <span>{{ resolvedCreateLabel }}</span>
            </ComboboxItem>

            <ComboboxEmpty
              v-if="filteredOptions.length === 0 && !showCreateOption"
              class="ui-combobox__empty"
            >
              <slot name="empty">{{ emptyText }}</slot>
            </ComboboxEmpty>
          </ComboboxViewport>
        </ComboboxContent>
      </ComboboxPortal>
    </ComboboxRoot>

    <p
      v-if="errorMessage"
      :id="errorId"
      role="alert"
      class="ui-combobox__error"
    >
      {{ errorMessage }}
    </p>
  </div>
</template>

<script lang="ts">
export default {
  inheritAttrs: false,
}
</script>

<script setup lang="ts">
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from 'vue'
import {
  ComboboxAnchor,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxPortal,
  ComboboxRoot,
  ComboboxTrigger,
  ComboboxViewport,
} from 'reka-ui'
import {
  coordinateOverlayEscape,
  providePopupClose,
  resolveOverlayElement,
  useTopMostEscapeGuard,
} from './popup-close'

export interface UiComboboxOption {
  value: string
  label: string
  disabled?: boolean
  group?: string
}

export type UiComboboxRule = (
  val: string,
) => boolean | string | Promise<boolean | string>

interface UiFormFieldRegistration {
  validate: () => Promise<boolean> | boolean
  resetValidation: () => void
  focus?: () => void
}

interface UiFormContext {
  registerField?: (field: UiFormFieldRegistration) => (() => void) | void
  register?: (field: UiFormFieldRegistration) => (() => void) | void
  unregisterField?: (field: UiFormFieldRegistration) => void
  unregister?: (field: UiFormFieldRegistration) => void
}

const UI_FORM_SYMBOL = Symbol.for('frank:ui-form')

const props = withDefaults(
  defineProps<{
    options: Array<string | UiComboboxOption>
    modelValue?: string
    defaultValue?: string
    open?: boolean
    defaultOpen?: boolean
    label?: string
    placeholder?: string
    ariaLabel?: string
    emptyText?: string
    allowCustom?: boolean
    createLabel?: (query: string) => string
    rules?: UiComboboxRule[]
    lazyRules?: boolean
    disabled?: boolean
    loading?: boolean
    persistent?: boolean
    id?: string
    name?: string
    inputClass?: string
    contentClass?: string
  }>(),
  {
    modelValue: undefined,
    defaultValue: '',
    open: undefined,
    defaultOpen: false,
    label: undefined,
    placeholder: undefined,
    ariaLabel: undefined,
    emptyText: 'No results',
    allowCustom: false,
    createLabel: undefined,
    rules: undefined,
    lazyRules: false,
    disabled: false,
    loading: false,
    persistent: false,
    id: undefined,
    name: undefined,
    inputClass: undefined,
    contentClass: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:open': [open: boolean]
  'update:searchTerm': [query: string]
  'createValue': [value: string]
}>()

const fallbackId = useId()
const inputId = computed(() => props.id ?? fallbackId)
const errorId = computed(() => `${inputId.value}-error`)

const isValueControlled = computed(() => props.modelValue !== undefined)
const isOpenControlled = computed(() => props.open !== undefined)

const internalValue = ref(props.modelValue ?? props.defaultValue)
const lastEmittedValue = ref<string | null>(null)
const internalOpen = ref(props.defaultOpen)
const contentRef = ref<unknown>(null)
const errorMessage = ref<string | null>(null)
const hasInteracted = ref(false)

const currentValue = computed(() =>
  isValueControlled.value ? props.modelValue ?? '' : internalValue.value,
)

const normalizedOptions = computed<UiComboboxOption[]>(() =>
  props.options.map(entry =>
    typeof entry === 'string' ? { value: entry, label: entry } : entry,
  ),
)

function labelForValue(val: string): string {
  const match = normalizedOptions.value.find(opt => opt.value === val)
  return match ? match.label : val
}

const searchQuery = ref(labelForValue(currentValue.value))

watch(currentValue, nextVal => {
  const nextLabel = labelForValue(nextVal)
  if (searchQuery.value !== nextLabel) {
    searchQuery.value = nextLabel
  }
  if (hasInteracted.value || !props.lazyRules) {
    void validate()
  }
})

const trimmedQuery = computed(() => searchQuery.value.trim())

const filteredOptions = computed(() => {
  const query = trimmedQuery.value.toLowerCase()
  if (!query) return normalizedOptions.value
  return normalizedOptions.value.filter(
    opt =>
      opt.label.toLowerCase().includes(query) ||
      opt.value.toLowerCase().includes(query),
  )
})

const groupedFilteredOptions = computed(() => {
  const groups = new Map<string, UiComboboxOption[]>()
  for (const opt of filteredOptions.value) {
    const key = opt.group ?? ''
    const existing = groups.get(key) ?? []
    existing.push(opt)
    groups.set(key, existing)
  }
  return Array.from(groups.entries())
})

const hasExactMatch = computed(() => {
  const query = trimmedQuery.value.toLowerCase()
  if (!query) return true
  return normalizedOptions.value.some(
    opt =>
      opt.value.toLowerCase() === query || opt.label.toLowerCase() === query,
  )
})

const showCreateOption = computed(
  () =>
    props.allowCustom && trimmedQuery.value.length > 0 && !hasExactMatch.value,
)

const resolvedCreateLabel = computed(() =>
  props.createLabel
    ? props.createLabel(trimmedQuery.value)
    : trimmedQuery.value,
)

function handleOpenChange(nextOpen: boolean) {
  if (!isOpenControlled.value) {
    internalOpen.value = nextOpen
  }
  emit('update:open', nextOpen)
}

function closeCombobox() {
  handleOpenChange(false)
}

providePopupClose(closeCombobox)

useTopMostEscapeGuard({
  isOpen: () =>
    isOpenControlled.value ? Boolean(props.open) : internalOpen.value,
  getElement: () => resolveOverlayElement(contentRef.value),
  isPersistent: () => props.persistent,
  onDismiss: closeCombobox,
})

function handleSearchInput(val: string) {
  hasInteracted.value = true
  lastEmittedValue.value = null
  searchQuery.value = val
  emit('update:searchTerm', val)
  if (!(isOpenControlled.value ? props.open : internalOpen.value)) {
    handleOpenChange(true)
  }
}

function commitValue(nextVal: string) {
  hasInteracted.value = true
  lastEmittedValue.value = nextVal
  if (!isValueControlled.value) {
    internalValue.value = nextVal
  }
  searchQuery.value = labelForValue(nextVal)
  emit('update:modelValue', nextVal)
  closeCombobox()
  void validate(nextVal)
}

function commitCustomValue(customVal: string) {
  const trimmed = customVal.trim()
  if (!trimmed || trimmed === lastEmittedValue.value) return
  emit('createValue', trimmed)
  commitValue(trimmed)
}

function handleSelectValue(val: unknown) {
  if (val === null || val === undefined) return
  const nextVal = String(val)
  if (nextVal === currentValue.value || nextVal === lastEmittedValue.value) {
    closeCombobox()
    return
  }
  const exists = normalizedOptions.value.some(opt => opt.value === nextVal)
  if (!exists && props.allowCustom) {
    commitCustomValue(nextVal)
    return
  }
  commitValue(nextVal)
}

function onInputEnter(event: KeyboardEvent) {
  if (!props.allowCustom || !trimmedQuery.value) return
  if (filteredOptions.value.length === 0 && !hasExactMatch.value) {
    event.preventDefault()
    event.stopPropagation()
    commitCustomValue(trimmedQuery.value)
  }
}

function onInputBlur() {
  hasInteracted.value = true
  void validate()
}

function onEscapeKeyDown(event: KeyboardEvent) {
  coordinateOverlayEscape(event, resolveOverlayElement(contentRef.value), {
    persistent: props.persistent,
  })
}

function onOutsideInteract(event: Event) {
  if (props.persistent) {
    event.preventDefault()
  }
}

async function validate(valueOverride?: string): Promise<boolean> {
  const rules = props.rules
  if (!rules || rules.length === 0) {
    errorMessage.value = null
    return true
  }
  const val = valueOverride !== undefined ? valueOverride : currentValue.value
  for (const rule of rules) {
    const result = await rule(val)
    if (result !== true) {
      errorMessage.value = typeof result === 'string' ? result : 'Invalid value'
      return false
    }
  }
  errorMessage.value = null
  return true
}

function resetValidation() {
  errorMessage.value = null
}

function focus() {
  if (typeof document === 'undefined') return
  const inputEl = document.getElementById(inputId.value)
  if (inputEl && typeof inputEl.focus === 'function') {
    inputEl.focus()
  }
}

const formContext = inject<UiFormContext | null>(UI_FORM_SYMBOL, null)
const fieldRegistration: UiFormFieldRegistration = {
  validate,
  resetValidation,
  focus,
}
let unregisterFromForm: (() => void) | void

onMounted(() => {
  if (formContext?.registerField) {
    unregisterFromForm = formContext.registerField(fieldRegistration)
  } else if (formContext?.register) {
    unregisterFromForm = formContext.register(fieldRegistration)
  }
})

onBeforeUnmount(() => {
  if (typeof unregisterFromForm === 'function') {
    unregisterFromForm()
  } else if (formContext?.unregisterField) {
    formContext.unregisterField(fieldRegistration)
  } else if (formContext?.unregister) {
    formContext.unregister(fieldRegistration)
  }
})

defineExpose({
  validate,
  resetValidation,
  focus,
  close: closeCombobox,
})
</script>
