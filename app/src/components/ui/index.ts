import type { Component } from 'vue'
import {
  DEFAULT_UI_LABELS,
  provideUiLinkComponent,
  provideUiTranslate,
} from '@givelotus/ui'

export interface UiContextOptions {
  linkComponent?: Component | string
  translate?: (key: string, params?: Record<string, unknown>) => string
}

/**
 * Provides host router-link and translation hooks to `@givelotus/ui` primitives.
 */
export function provideUiContext(options: UiContextOptions): void {
  if (options.linkComponent) {
    provideUiLinkComponent(options.linkComponent)
  }
  if (typeof options.translate === 'function') {
    const hostTranslate = options.translate
    provideUiTranslate((key: string) => {
      const translated = hostTranslate(key)
      if (!translated || translated === key) {
        return DEFAULT_UI_LABELS[key] ?? ''
      }
      return translated
    })
  }
}

// Wave 1 & interactive overlay primitives
export { default as UiDialog } from './UiDialog.vue'
export {
  UiTooltip,
  UiSwitch,
  UiSelect,
  UiMenu,
  UiContextMenu,
  UiCombobox,
  UiTabs,
  UiAccordion,
  UiSlider,
  UiCheckbox,
  UiToast,
} from '@givelotus/ui'
export type {
  UiDialogSize,
  UiSelectOption,
  UiMenuItem,
  UiContextMenuItem,
  UiComboboxOption,
  UiComboboxRule,
  UiTabItem,
  UiAccordionItem,
} from '@givelotus/ui'

// Static primitives, form/input/scroll, icons, and layout shell wrappers
export {
  UiButton,
  UiIcon,
  UiCard,
  UiCardSection,
  UiCardActions,
  UiList,
  UiListItem,
  UiForm,
  UiInput,
  UiBadge,
  UiChip,
  UiBanner,
  UiAvatar,
  UiSeparator,
  UiSkeleton,
  UiSpinner,
  UiProgress,
  UiInnerLoading,
  UiScrollArea,
  UiLayout,
  UiHeader,
  UiToolbar,
  UiPageContainer,
  UiPage,
  UiFooter,
  UiPageSticky,
} from '@givelotus/ui'
export type { UiScrollInfo } from '@givelotus/ui'
export { default as UiDrawer } from './UiDrawer.vue'

// Toast, popup-close, icon registry, form context, layout shell, & UI context helpers
export {
  showToast,
  dismissToast,
  clearToasts,
  toastController,
  useToast,
} from './useToast'
export type {
  UiToastTone,
  UiToastAction,
  UiToastOptions,
  UiToastItem,
  UiToastHandle,
  UiToastController,
} from './useToast'

export {
  POPUP_CLOSE_KEY,
  ACTIVE_UI_OVERLAY_SELECTOR,
  providePopupClose,
  usePopupClose,
  useClosePopup,
  resolveOverlayElement,
  isTopMostOverlay,
  coordinateOverlayEscape,
  useTopMostEscapeGuard,
} from './popup-close'

export {
  PUSH_PIN_ICON,
  UI_ICON_REGISTRY,
  isRawSvgPathSpec,
  resolveSvgIcon,
  parseSvgIconSpec,
} from './icon-registry'
export type { ParsedSvgPath, ParsedSvgIcon, UiIconName } from './icon-registry'

export {
  UI_FORM_KEY,
  useUiFormField,
  runValidationRules,
} from './ui-form-context'
export type {
  UiValidationRule,
  UiFormFieldRegistration,
  UiFormContext,
} from './ui-form-context'

export {
  UI_LAYOUT_SHELL_KEY,
  createUiLayoutShellContext,
  provideUiLayoutShell,
  useUiLayoutShell,
} from './UiLayoutShell'
export type { UiPageStyleFn, UiLayoutShellContext } from './UiLayoutShell'

export {
  UI_LINK_COMPONENT_KEY,
  provideUiLinkComponent,
  useUiLinkComponent,
  DEFAULT_UI_LABELS,
  UI_TRANSLATE_KEY,
  provideUiTranslate,
  useUiTranslate,
} from '@givelotus/ui'
export type { UiRouteLocation, UiTranslator } from '@givelotus/ui'
