import { inject, provide } from 'vue'
import type { CSSProperties, InjectionKey, Ref } from 'vue'

/**
 * Style computation callback matching Quasar's `QPage :style-fn` signature
 * (e.g. `viewportPageStyle(offset, viewportHeight)` in `src/utils/layout.ts`).
 */
export type UiPageStyleFn = (
  offset: number,
  viewportHeight: number,
) => CSSProperties

export interface UiLayoutShellContext {
  /** Header + footer vertical offset in px (populated by Wave 4 CSS Grid shell). */
  headerHeight: Ref<number>
  footerHeight: Ref<number>
  /** True when the Wave 4 semantic CSS Grid layout root is active instead of Quasar QLayout. */
  isNativeShell: boolean
}

/**
 * Shared provide/inject contract between layout shells and structural wrappers
 * (`UiHeader`, `UiToolbar`, `UiPageContainer`, `UiPage`, `UiFooter`, `UiPageSticky`).
 *
 * Wave 2A wrappers delegate to Quasar shell tags when `isNativeShell` is false/absent
 * so Wave 2B pages migrate once before Wave 4's atomic layout-root cutover.
 */
export const UI_LAYOUT_SHELL_KEY = Symbol.for(
  'frank:ui-layout-shell',
) as InjectionKey<UiLayoutShellContext>

export function provideUiLayoutShell(context: UiLayoutShellContext): void {
  provide(UI_LAYOUT_SHELL_KEY, context)
}

export function useUiLayoutShell(): UiLayoutShellContext | null {
  return inject(UI_LAYOUT_SHELL_KEY, null)
}
