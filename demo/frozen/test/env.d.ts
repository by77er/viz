declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('../src/worker')
  }
  interface Env {
    FROZEN_AT: string
    EXPIRES_AT: string
  }
}
