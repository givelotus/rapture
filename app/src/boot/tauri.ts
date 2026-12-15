import type { BootContext } from './types'
import {
  openTauriExternalUrl,
  updateTauriBadgeCount,
} from '../utils/tauri-bridge'

export default function bootTauri({ app }: BootContext): void {
  app.config.globalProperties.updateBadge = (unread: number) => {
    void updateTauriBadgeCount(unread)
  }

  app.config.globalProperties.openURL = (url: string) => {
    void openTauriExternalUrl(url)
  }
}
