import { inject, onBeforeUnmount, provide, watch, type InjectionKey } from 'vue'

/**
 * Injection key provided by overlay primitives (`UiDialog`, `UiMenu`,
 * `UiContextMenu`, `UiCombobox`) so deeply nested children can close their
 * enclosing popup without Quasar's cross-component `v-close-popup` directive.
 */
export const POPUP_CLOSE_KEY: InjectionKey<() => void> =
  Symbol('ui-popup-close')

/** Registers a close callback for descendants of an overlay component. */
export function providePopupClose(close: () => void): void {
  provide(POPUP_CLOSE_KEY, close)
}

/**
 * Returns the nearest enclosing overlay's close callback, or `null` when
 * called outside a popup provider.
 */
export function usePopupClose(): (() => void) | null {
  return inject(POPUP_CLOSE_KEY, null)
}

/**
 * Returns a safe close trigger that closes the nearest enclosing overlay when
 * one is present, or acts as a no-op otherwise.
 */
export function useClosePopup(): () => void {
  const close = usePopupClose()
  return () => {
    close?.()
  }
}

const ACTIVE_OVERLAY_SELECTOR =
  '.q-dialog--modal, .q-menu, [data-ui-overlay][data-state="open"]'

/**
 * Resolves the DOM element from a Vue template ref that may point to either a
 * native Element or a component instance exposing `$el`.
 */
export function resolveOverlayElement(target: unknown): Element | null {
  if (target instanceof Element) return target
  if (
    target &&
    typeof target === 'object' &&
    '$el' in target &&
    (target as { $el?: unknown }).$el instanceof Element
  ) {
    return (target as { $el: Element }).$el
  }
  return null
}

/**
 * Returns true when `element` is the top-most open modal/menu overlay across
 * both Quasar and Reka UI portals.
 */
export function isTopMostOverlay(element: Element | null): boolean {
  if (typeof document === 'undefined' || !element) return true
  const overlays = Array.from(
    document.querySelectorAll(ACTIVE_OVERLAY_SELECTOR),
  ).filter(node => !/leave-(active|to)/.test(node.getAttribute('class') ?? ''))
  if (overlays.length === 0) return true
  const top = overlays[overlays.length - 1]
  return top === element || top.contains(element) || element.contains(top)
}

/**
 * Coordinates `Escape` handling for a Reka UI overlay during Quasar/Reka
 * coexistence:
 * - If another overlay sits above this one, prevent default so only the
 *   top-most overlay handles `Escape`.
 * - If this overlay is top-most, stop immediate propagation so `Escape` never
 *   bubbles to an underlying Quasar overlay on `window`.
 * - If this overlay is `persistent`, prevent default dismissal while still
 *   consuming the top-most `Escape`.
 */
export function coordinateOverlayEscape(
  event: KeyboardEvent,
  element: Element | null,
  options: { persistent?: boolean } = {},
): boolean {
  if (!isTopMostOverlay(element)) {
    event.preventDefault()
    return false
  }
  event.stopPropagation()
  if (typeof event.stopImmediatePropagation === 'function') {
    event.stopImmediatePropagation()
  }
  if (options.persistent) {
    event.preventDefault()
    return false
  }
  return true
}

/**
 * Installs a capture-phase `Escape` listener on `window` while a Reka overlay
 * is open so that when this overlay is top-most it consumes `Escape` before
 * any bubble-phase `window` listener (such as an underlying Quasar dialog's
 * Escape handler) can dismiss a lower overlay simultaneously.
 */
export function useTopMostEscapeGuard(options: {
  isOpen: () => boolean
  getElement: () => Element | null
  isPersistent: () => boolean
  onDismiss: () => void
}): void {
  if (typeof window === 'undefined') return

  const onCaptureKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !options.isOpen()) return
    const element = options.getElement()
    if (!element || !isTopMostOverlay(element)) return
    event.preventDefault()
    event.stopPropagation()
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation()
    }
    if (!options.isPersistent()) {
      options.onDismiss()
    }
  }

  let attached = false
  const attach = () => {
    if (attached) return
    window.addEventListener('keydown', onCaptureKeydown, { capture: true })
    attached = true
  }
  const detach = () => {
    if (!attached) return
    window.removeEventListener('keydown', onCaptureKeydown, { capture: true })
    attached = false
  }

  const stop = watch(
    options.isOpen,
    open => {
      if (open) attach()
      else detach()
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    stop()
    detach()
  })
}
