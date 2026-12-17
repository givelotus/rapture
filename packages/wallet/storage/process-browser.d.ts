declare module 'process/browser' {
  const processBrowser: typeof import('process')
  export default processBrowser
}
