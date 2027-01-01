declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('../src/worker')
  }
  interface Env {
    FROZEN_AT: string
    EXPIRES_AT: string
    DOCS_ORIGIN: string
  }
}
declare module '*?raw' {
  const text: string
  export default text
}
