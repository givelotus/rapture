// Wave 1 primitives
export { default as UiDialog } from './UiDialog.vue'
export type { UiDialogSize } from './UiDialog.vue'
export { default as UiTooltip } from './UiTooltip.vue'
export { default as UiSwitch } from './UiSwitch.vue'
export { default as UiSelect } from './UiSelect.vue'
export type { UiSelectOption } from './UiSelect.vue'

// Wave 2A interactive overlay primitives & helpers
export { default as UiMenu } from './UiMenu.vue'
export type { UiMenuItem } from './UiMenu.vue'
export { default as UiContextMenu } from './UiContextMenu.vue'
export type { UiContextMenuItem } from './UiContextMenu.vue'
export { default as UiCombobox } from './UiCombobox.vue'
export type { UiComboboxOption, UiComboboxRule } from './UiCombobox.vue'
export { default as UiTabs } from './UiTabs.vue'
export type { UiTabItem } from './UiTabs.vue'
export { default as UiAccordion } from './UiAccordion.vue'
export type { UiAccordionItem } from './UiAccordion.vue'
export { default as UiSlider } from './UiSlider.vue'
export { default as UiCheckbox } from './UiCheckbox.vue'
export { default as UiToast } from './UiToast.vue'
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
  providePopupClose,
  usePopupClose,
  useClosePopup,
  resolveOverlayElement,
  isTopMostOverlay,
  coordinateOverlayEscape,
  useTopMostEscapeGuard,
} from './popup-close'

// Wave 2A static primitives, form/input/scroll, icons, and layout shell wrappers
export { default as UiButton } from './UiButton.vue'
export { default as UiIcon } from './UiIcon.vue'
export {
  UI_ICON_REGISTRY,
  isRawSvgPathSpec,
  resolveSvgIcon,
  parseSvgIconSpec,
} from './icon-registry'
export type { ParsedSvgPath, ParsedSvgIcon, UiIconName } from './icon-registry'
export { default as UiCard } from './UiCard.vue'
export { default as UiCardSection } from './UiCardSection.vue'
export { default as UiCardActions } from './UiCardActions.vue'
export { default as UiList } from './UiList.vue'
export { default as UiListItem } from './UiListItem.vue'
export { default as UiForm } from './UiForm.vue'
export { default as UiInput } from './UiInput.vue'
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
export { default as UiBadge } from './UiBadge.vue'
export { default as UiChip } from './UiChip.vue'
export { default as UiBanner } from './UiBanner.vue'
export { default as UiAvatar } from './UiAvatar.vue'
export { default as UiSeparator } from './UiSeparator.vue'
export { default as UiSkeleton } from './UiSkeleton.vue'
export { default as UiSpinner } from './UiSpinner.vue'
export { default as UiProgress } from './UiProgress.vue'
export { default as UiInnerLoading } from './UiInnerLoading.vue'
export { default as UiScrollArea } from './UiScrollArea.vue'
export type { UiScrollInfo } from './UiScrollArea.vue'
export { default as UiLayout } from './UiLayout.vue'
export { default as UiDrawer } from './UiDrawer.vue'
export { default as UiHeader } from './UiHeader.vue'
export { default as UiToolbar } from './UiToolbar.vue'
export { default as UiPageContainer } from './UiPageContainer.vue'
export { default as UiPage } from './UiPage.vue'
export { default as UiFooter } from './UiFooter.vue'
export { default as UiPageSticky } from './UiPageSticky.vue'
export {
  UI_LAYOUT_SHELL_KEY,
  createUiLayoutShellContext,
  provideUiLayoutShell,
  useUiLayoutShell,
} from './UiLayoutShell'
export type { UiPageStyleFn, UiLayoutShellContext } from './UiLayoutShell'
