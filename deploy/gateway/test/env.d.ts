declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./worker')
    durableNamespaces: 'Tenant' | 'PublicBudget'
  }
  interface Env {
    INGEST: Fetcher
    QUERY: Fetcher
    CONTROL: Fetcher
    RULER: Fetcher
    MCP: Fetcher
    TENANT: DurableObjectNamespace<import('../../../control/src/tenant').Tenant>
    CONFIG: KVNamespace
    DEFAULT_POOL?: string
    VIZ_RELEASE?: string
    VIZ_BOOTSTRAP?: string
    PUBLIC_URL?: string
    VIZ_HOST_ALIASES?: string
    VIZ_APP?: string
    PUBLIC_BUDGET: DurableObjectNamespace<import('../src/public').PublicBudget>
    PUBLIC_RATE: { limit(o: { key: string }): Promise<{ success: boolean }> }
    VIZ_PUBLIC_READ?: string
    VIZ_PUBLIC_READ_KEY?: string
  }
}

/** A file's text, as Vite's `?raw` import gives it (the fixture document in app.test.ts). */
declare module '*?raw' {
  const text: string
  export default text
}
