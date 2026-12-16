import type { App } from 'vue'
import type { Router } from 'vue-router'

/**
 * Typed boot context passed to each application boot module.
 * Compatible with both legacy UI's boot runner (Waves 1-4) and the explicit
 * Vite bootstrap sequence (Wave 5).
 */
export interface BootContext {
  app: App
  router: Router
}

export type BootFunction = (ctx: BootContext) => void | Promise<void>
