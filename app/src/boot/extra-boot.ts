import type { BootFunction } from './types'

/**
 * Extension point for test harnesses (e.g. `test/browser/messaging-baseline.mjs`)
 * that need to append a synthetic boot hook after standard app boot.
 */
export const extraBoot: readonly BootFunction[] = []
