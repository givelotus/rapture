import axios from 'axios'
import type { BootContext } from './types'

axios.defaults.headers.common['ngrok-skip-browser-warning'] = '1'

export default function installAxios({ app }: BootContext): void {
  app.config.globalProperties.$axios = axios
}
