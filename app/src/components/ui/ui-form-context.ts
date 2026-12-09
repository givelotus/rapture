import { inject, onBeforeUnmount } from 'vue'
import type { InjectionKey } from 'vue'

export type UiValidationRule<T = unknown> = (
  val: T,
) => boolean | string | Promise<boolean | string>

export interface UiFormFieldRegistration {
  validate: () => boolean | Promise<boolean>
  resetValidation: () => void
  focus?: () => void
}

export interface UiFormContext {
  registerField: (field: UiFormFieldRegistration) => () => void
}

/**
 * Shared Symbol.for key so sibling primitives (e.g. UiInput, UiCombobox) can
 * participate in UiForm validation without tight cross-module coupling.
 */
export const UI_FORM_KEY = Symbol.for(
  'frank:ui-form',
) as InjectionKey<UiFormContext>

export function useUiFormField(field: UiFormFieldRegistration): void {
  const form = inject(UI_FORM_KEY, null)
  if (!form) return
  const unregister = form.registerField(field)
  onBeforeUnmount(() => {
    unregister()
  })
}

export async function runValidationRules<T>(
  value: T,
  rules: readonly UiValidationRule<T>[] | undefined,
): Promise<{ valid: boolean; message: string }> {
  if (!rules || rules.length === 0) {
    return { valid: true, message: '' }
  }
  for (const rule of rules) {
    const result = await rule(value)
    if (result === true) continue
    if (typeof result === 'string') {
      return { valid: false, message: result }
    }
    return { valid: false, message: '' }
  }
  return { valid: true, message: '' }
}
