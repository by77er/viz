declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('../src/feeder')
  }
  interface Env {
    VIZ_URL: string
    EXPIRES_AT: string
    INGEST_KEY?: string
  }
}
