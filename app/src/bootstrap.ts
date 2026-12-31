import { createApp } from 'vue'
import type { App as VueApp } from 'vue'
import type { Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import App from './App.vue'
import createAppRouter from './router'
import bootPinia from './boot/pinia'
import { initMultiTabBoot, isExtensionSurface } from './boot/multi-tab'
import bootI18n from './boot/i18n'
import bootAxios from './boot/axios'
import bootStampPricing from './boot/stamp-pricing'
import bootSetupApis from './boot/setup-apis'
import bootDirectMessages from './boot/direct-messages'
import { extraBoot } from './boot/extra-boot'
import { useTabCoordinatorStore } from './stores/tab-coordinator'
import { isTauriRuntime } from './utils/tauri-bridge'
import type { BootContext, BootFunction } from './boot/types'

export interface BootstrappedApp {
  app: VueApp<Element>
  router: Router
}

/**
 * Explicit application bootstrap sequence (C13), matching the exact boot order
 * previously orchestrated by legacy UI's implicit boot runner:
 *   createRouter -> pinia/election -> i18n -> axios -> stamp-pricing -> setup-apis
 *   -> direct-messages -> (electron if __APP_MODE__ === 'electron') -> extraBoot
 *   -> app.use(router) -> app.mount('#q-app').
 */
export async function bootstrapApp(
  mountSelector = '#q-app',
): Promise<BootstrappedApp> {
  const app = createApp(App)
  const router = createAppRouter()
  const pinia = createPinia()
  app.use(pinia)
  setActivePinia(pinia)

  const bootContext: BootContext = {
    app,
    router,
  }

  let followerMode = false
  if (!isExtensionSurface()) {
    try {
      const tabCoordinator = useTabCoordinatorStore(pinia)
      await initMultiTabBoot(tabCoordinator)
      followerMode = tabCoordinator.isFollower
    } catch {
      // Multi-tab election optional in headless/restricted environments
    }
  }

  bootPinia({
    ...bootContext,
    pinia,
    followerMode,
  })

  const bootFiles: BootFunction[] = [
    bootI18n,
    bootAxios,
    bootStampPricing,
    bootSetupApis,
    bootDirectMessages,
  ]

  if (isTauriRuntime()) {
    const { default: bootTauri } = await import('./boot/tauri')
    bootFiles.push(bootTauri)
  } else if (
    typeof __APP_MODE__ !== 'undefined' &&
    __APP_MODE__ === 'electron'
  ) {
    const { default: bootElectron } = await import('./boot/electron')
    bootFiles.push(bootElectron)
  }

  bootFiles.push(...extraBoot)

  for (const bootFn of bootFiles) {
    await bootFn(bootContext)
  }

  app.use(router)
  app.mount(mountSelector)

  return { app, router }
}
