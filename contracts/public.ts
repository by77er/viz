/**
 * Public read mode (design/DECISIONS.md D93): a deployment that lets anyone read one tenant's
 * data without a key, read-only. Off by default; a stage only (deploy/configure.mjs refuses it
 * for production). The gateway, not a backend, decides it: for a request that carries NO
 * Authorization header, to a path and method on `PUBLIC_READ_ROUTES`, it adds the Authorization of
 * a read-only key of that tenant (a gateway secret) before handing the request on. Every backend
 * then authenticates as always; the tenant is that credential's. Everything else is unchanged:
 * a request with its own Authorization passes through untouched, and an anonymous request to
 * any other path or method gets what it got before (401 from the backend, or the 404).
 * D93 was not adopted for the public demo; the gateway code stays on its branch.
 *
 * The frozen demo (D97) answers the same descriptor with `frozenAt`: one Worker, no backend,
 * serving the app and a read-only API that answers as of one instant. Its metrics are a snapshot
 * the query engine reads; everything else it answers was recorded from a running stage at that
 * instant, and a request it holds no answer for is `NOT_RECORDED`.
 *
 * The web app asks `GET /api/v1/public` (no credential) whether the deployment is in either mode,
 * and if it is, shows the tenant's data without a sign-in, says so, and offers nothing that writes.
 */

/** Asked by the web app, with no credential. 404 (the gateway's ordinary JSON 404) when the mode is off. */
export const PUBLIC_PATH = '/api/v1/public'

/** The answer to `GET /api/v1/public` while the mode is on (200, `Cache-Control: no-store`). */
export interface PublicSession {
  /** Always true: nothing a public visitor sends can write. */
  readOnly: true
  /** The tenant whose data is shown: the read-only key's, as configured. */
  tenant: string
  /** When the mode ends by itself (ISO 8601, UTC). After it the path is the 404 and nothing is added to any request. */
  expiresAt: string
  /** One sentence for the page to show, e.g. "Public demo · read only · data is synthetic". */
  notice: string
  /**
   * Present only on a recording (D97): the instant every answer is as of (ISO 8601, UTC, whole
   * seconds). The app takes it as "now" everywhere: default ranges end at it, relative times are
   * measured from it, and nothing refreshes. There is no backend behind a recording, so the app
   * offers no sign-in.
   */
  frozenAt?: string
  /**
   * Present only on a recording (D97): the earliest instant its metrics hold (ISO 8601, UTC, whole
   * seconds); they run from here to `frozenAt`. A range that starts before it is empty there, and
   * the app says so rather than letting the gap read as missing data or a wrong query.
   */
  heldFrom?: string
  /**
   * The app path a visitor lands on at `/` (for example `/dashboards?id=shop_overview`), so the
   * first screen holds data. Absent: the app's own default (Explore).
   */
  landing?: string
}

/**
 * A recording's answer to a request it holds nothing for (D97): HTTP 404 with the Prometheus
 * error envelope, `{"status":"error","errorType":"not_recorded","error":"…"}`. Not a fault: the
 * request is valid, the recording simply did not capture it.
 */
export const NOT_RECORDED = 'not_recorded'

/** A recording's answer to anything that would write (D97): HTTP 405 with the envelope and this type. */
export const READ_ONLY = 'read_only'

/** A recording's answer after it expires (D97): HTTP 410 on every path. */
export const RECORDING_ENDED = 'recording_ended'

/**
 * The scopes the injected key may hold, and must hold to be useful: reads of metrics, traces and
 * logs (`read`), of dashboards and of monitors. A key with any other scope is not injected
 * (the gateway cannot check that itself; deploy and the operator's verification do).
 */
export const PUBLIC_READ_SCOPES = ['read', 'dashboards:read', 'monitors:read'] as const

/**
 * What an anonymous request may be, exactly (method and path; a `{}` segment is one non-empty
 * path segment). POST only where the read API takes a form body (`application/x-www-form-urlencoded`).
 * Not on it, on purpose: ingest, `/api/v1/plan`, control's keys, settings, audit, proposals and
 * OAuth, the ruler's notifier, rule file, groups, silences, detectors and backtests, every write,
 * `/mcp`, `/api/v1/agent`, `/oauth/*`, `/.well-known/*`, `/api/v1/bootstrap`.
 */
export const PUBLIC_READ_ROUTES: readonly { method: 'GET' | 'POST'; path: string }[] = [
  // Prometheus reads (viz-query).
  { method: 'GET', path: '/api/v1/query' },
  { method: 'POST', path: '/api/v1/query' },
  { method: 'GET', path: '/api/v1/query_range' },
  { method: 'POST', path: '/api/v1/query_range' },
  { method: 'GET', path: '/api/v1/labels' },
  { method: 'POST', path: '/api/v1/labels' },
  { method: 'GET', path: '/api/v1/series' },
  { method: 'POST', path: '/api/v1/series' },
  { method: 'GET', path: '/api/v1/label/{}/values' },
  { method: 'GET', path: '/api/v1/metadata' },
  { method: 'GET', path: '/api/v1/status/buildinfo' },
  // Tempo reads (viz-query).
  { method: 'GET', path: '/api/traces/{}' },
  { method: 'GET', path: '/api/v2/traces/{}' },
  { method: 'GET', path: '/api/search' },
  { method: 'GET', path: '/api/search/tags' },
  { method: 'GET', path: '/api/v2/search/tags' },
  { method: 'GET', path: '/api/search/tag/{}/values' },
  { method: 'GET', path: '/api/v2/search/tag/{}/values' },
  { method: 'GET', path: '/api/echo' },
  // Loki reads (viz-query).
  { method: 'GET', path: '/loki/api/v1/query' },
  { method: 'GET', path: '/loki/api/v1/query_range' },
  { method: 'GET', path: '/loki/api/v1/labels' },
  { method: 'GET', path: '/loki/api/v1/label/{}/values' },
  { method: 'GET', path: '/loki/api/v1/series' },
  // Control: who the key is, and the dashboards (viz-control).
  { method: 'GET', path: '/api/v1/control/whoami' },
  { method: 'GET', path: '/api/v1/control/dashboards' },
  { method: 'GET', path: '/api/v1/control/dashboards/{}' },
  { method: 'GET', path: '/api/v1/control/dashboards/{}/revisions' },
  { method: 'GET', path: '/api/v1/control/dashboards/{}/revisions/{}' },
  // The ruler's reads: Prometheus' rules and alerts, the monitors list and one monitor (viz-ruler).
  { method: 'GET', path: '/api/v1/rules' },
  { method: 'GET', path: '/api/v1/alerts' },
  { method: 'GET', path: '/api/v1/monitors' },
  { method: 'GET', path: '/api/v1/monitors/{}' },
]

/**
 * Path segments a `{}` under `/api/v1/monitors/` may never be: the ruler's own sub-resources,
 * which are not one monitor (ruler/src/http.ts `RESERVED`). `GET /api/v1/monitors/notifier` would
 * show the tenant's routing; it is not public.
 */
export const PUBLIC_MONITOR_RESERVED = ['groups', 'rulefile', 'backtest', 'notifier', 'silences', 'detectors'] as const
