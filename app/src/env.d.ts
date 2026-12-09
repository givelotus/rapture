/// <reference types="vite/client" />

declare const __APP_MODE__: 'pwa' | 'spa' | 'electron'

declare namespace NodeJS {
  interface ProcessEnv {
    NODE_ENV: string
    VUE_ROUTER_MODE: 'hash' | 'history' | 'abstract' | undefined
    VUE_ROUTER_BASE: string | undefined
  }
}
