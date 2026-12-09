import type { BootContext } from './types'

export default function bootElectron({ app }: BootContext): void {
  app.config.globalProperties.updateBadge = (unread: number) => {
    window.badge.setBadgeCount(unread)
  }

  app.config.globalProperties.openURL = (url: string) => {
    window.url.open(url)
  }
}
