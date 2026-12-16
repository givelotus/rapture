import {
  computed,
  onMounted,
  onUnmounted,
  ref,
  type ComputedRef,
  type Ref,
} from 'vue'

export type BreakpointName = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

export const BREAKPOINT_WIDTHS = {
  sm: 600,
  md: 1024,
  lg: 1440,
  xl: 1920,
} as const

function readUserAgent(): string {
  if (typeof navigator === 'undefined') return ''
  return navigator.userAgent || ''
}

export function isCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false
  const win = window as Window & { Capacitor?: unknown }
  return Boolean(win.Capacitor)
}

export function isCordovaRuntime(): boolean {
  if (typeof window === 'undefined') return false
  const win = window as Window & { cordova?: unknown; _cordovaNative?: unknown }
  return Boolean(win.cordova || win._cordovaNative)
}

export function isElectronRuntime(): boolean {
  if (typeof window !== 'undefined') {
    const win = window as Window & {
      process?: { versions?: { electron?: string } }
      url?: { open?: (target: string) => void }
    }
    if (win.process?.versions?.electron) return true
  }
  return /\bElectron\//i.test(readUserAgent())
}

export function isIosUserAgent(ua = readUserAgent()): boolean {
  if (/iPad|iPhone|iPod/i.test(ua)) return true
  if (
    typeof navigator !== 'undefined' &&
    navigator.platform === 'MacIntel' &&
    typeof navigator.maxTouchPoints === 'number' &&
    navigator.maxTouchPoints > 1
  ) {
    return true
  }
  return false
}

export function isAndroidUserAgent(ua = readUserAgent()): boolean {
  return /Android/i.test(ua)
}

export function isMobileUserAgent(ua = readUserAgent()): boolean {
  return (
    isIosUserAgent(ua) ||
    isAndroidUserAgent(ua) ||
    /Mobi|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)
  )
}

export function isSafariUserAgent(ua = readUserAgent()): boolean {
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR/i.test(ua)
}

export interface PlatformFlags {
  capacitor: boolean
  cordova: boolean
  electron: boolean
  ios: boolean
  android: boolean
  mobile: boolean
  desktop: boolean
  safari: boolean
}

export function getPlatformInfo(): PlatformFlags {
  const ua = readUserAgent()
  const ios = isIosUserAgent(ua)
  const android = isAndroidUserAgent(ua)
  const mobile = isMobileUserAgent(ua)
  return {
    capacitor: isCapacitorRuntime(),
    cordova: isCordovaRuntime(),
    electron: isElectronRuntime(),
    ios,
    android,
    mobile,
    desktop: !mobile,
    safari: isSafariUserAgent(ua),
  }
}

export interface BreakpointsState {
  width: Ref<number>
  name: ComputedRef<BreakpointName>
  xs: ComputedRef<boolean>
  sm: ComputedRef<boolean>
  md: ComputedRef<boolean>
  lg: ComputedRef<boolean>
  xl: ComputedRef<boolean>
  lt: {
    sm: ComputedRef<boolean>
    md: ComputedRef<boolean>
    lg: ComputedRef<boolean>
    xl: ComputedRef<boolean>
  }
  gt: {
    xs: ComputedRef<boolean>
    sm: ComputedRef<boolean>
    md: ComputedRef<boolean>
    lg: ComputedRef<boolean>
  }
}

function readViewportWidth(): number {
  if (typeof window === 'undefined') return BREAKPOINT_WIDTHS.md
  return window.innerWidth
}

export function breakpointForWidth(width: number): BreakpointName {
  if (width < BREAKPOINT_WIDTHS.sm) return 'xs'
  if (width < BREAKPOINT_WIDTHS.md) return 'sm'
  if (width < BREAKPOINT_WIDTHS.lg) return 'md'
  if (width < BREAKPOINT_WIDTHS.xl) return 'lg'
  return 'xl'
}

/**
 * Reactive viewport breakpoint composable matching legacy UI's breakpoint thresholds
 * (`sm: 600`, `md: 1024`, `lg: 1440`, `xl: 1920`).
 */
export function useBreakpoints(): BreakpointsState {
  const width = ref<number>(readViewportWidth())

  const update = () => {
    width.value = readViewportWidth()
  }

  onMounted(() => {
    update()
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', update, { passive: true })
    }
  })

  onUnmounted(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', update)
    }
  })

  const name = computed<BreakpointName>(() => breakpointForWidth(width.value))

  return {
    width,
    name,
    xs: computed(() => name.value === 'xs'),
    sm: computed(() => name.value === 'sm'),
    md: computed(() => name.value === 'md'),
    lg: computed(() => name.value === 'lg'),
    xl: computed(() => name.value === 'xl'),
    lt: {
      sm: computed(() => width.value < BREAKPOINT_WIDTHS.sm),
      md: computed(() => width.value < BREAKPOINT_WIDTHS.md),
      lg: computed(() => width.value < BREAKPOINT_WIDTHS.lg),
      xl: computed(() => width.value < BREAKPOINT_WIDTHS.xl),
    },
    gt: {
      xs: computed(() => width.value >= BREAKPOINT_WIDTHS.sm),
      sm: computed(() => width.value >= BREAKPOINT_WIDTHS.md),
      md: computed(() => width.value >= BREAKPOINT_WIDTHS.lg),
      lg: computed(() => width.value >= BREAKPOINT_WIDTHS.xl),
    },
  }
}
