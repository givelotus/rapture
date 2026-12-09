import { inject, provide, ref } from 'vue'
import type { CSSProperties, InjectionKey, Ref } from 'vue'

/**
 * Style computation callback matching `viewportPageStyle(offset, viewportHeight)`
 * in `src/utils/layout.ts`.
 */
export type UiPageStyleFn = (
  offset: number,
  viewportHeight: number,
) => CSSProperties

export interface UiLayoutShellContext {
  /** Measured header height in px. */
  headerHeight: Ref<number>
  /** Measured footer height in px. */
  footerHeight: Ref<number>
  /** Docked left drawer width in px (0 when closed or overlay). */
  leftDrawerWidth: Ref<number>
  /** Docked right drawer width in px (0 when closed or overlay). */
  rightDrawerWidth: Ref<number>
  /** Always true in the native semantic layout shell. */
  isNativeShell: boolean
  setHeaderHeight: (height: number) => void
  setFooterHeight: (height: number) => void
  setLeftDrawerWidth: (width: number) => void
  setRightDrawerWidth: (width: number) => void
}

export const UI_LAYOUT_SHELL_KEY = Symbol.for(
  'frank:ui-layout-shell',
) as InjectionKey<UiLayoutShellContext>

export function createUiLayoutShellContext(): UiLayoutShellContext {
  const headerHeight = ref(0)
  const footerHeight = ref(0)
  const leftDrawerWidth = ref(0)
  const rightDrawerWidth = ref(0)
  return {
    headerHeight,
    footerHeight,
    leftDrawerWidth,
    rightDrawerWidth,
    isNativeShell: true,
    setHeaderHeight(height: number) {
      headerHeight.value = Math.max(0, Math.round(height))
    },
    setFooterHeight(height: number) {
      footerHeight.value = Math.max(0, Math.round(height))
    },
    setLeftDrawerWidth(width: number) {
      leftDrawerWidth.value = Math.max(0, Math.round(width))
    },
    setRightDrawerWidth(width: number) {
      rightDrawerWidth.value = Math.max(0, Math.round(width))
    },
  }
}

export function provideUiLayoutShell(context: UiLayoutShellContext): void {
  provide(UI_LAYOUT_SHELL_KEY, context)
}

export function useUiLayoutShell(): UiLayoutShellContext | null {
  return inject(UI_LAYOUT_SHELL_KEY, null)
}
