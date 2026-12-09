import './css/dialogs.scss'
import './css/dark-mode.scss'
import './css/light-mode.scss'
import './css/app.scss'

import { bootstrapApp } from './bootstrap'

void bootstrapApp().then(() => {
  if (typeof __APP_MODE__ !== 'undefined' && __APP_MODE__ === 'pwa') {
    void import('../src-pwa/register-service-worker.js')
  }
})
