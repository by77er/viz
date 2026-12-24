/**
 * What the recording answers from what the stage said at the instant: every request, as the app or a client sends it.
 * `frozen.mjs record` asks them all and writes the answers to recording/recording.json; the Worker (src/api.ts) looks an answer up
 * by its path and its parameters, in any order. Metric queries are not here: the engine answers any of them from the snapshot.
 *
 * To add a view's requests (../README.md, "Add a view's answers"): one entry each.
 *   when   'instant': asked at the instant, before anything moves on (the monitors, whose state changes with the next evaluation);
 *          'settled': asked when the instant's last minute of data has arrived (everything that reads data, or does not change)
 *   get    the path and its parameters, exactly as the view sends them. Its times come from the app's clock, which stands at the
 *          instant on a recording, so a range that ends "now" is always the same request
 *   then   more paths to ask, from the answer's JSON: a document for each row of a list, a trace for each row of a search
 *
 * `T` is the instant in Unix seconds.
 */
const q = encodeURIComponent
const traces = (r) => (r.traces ?? []).map((t) => `/api/traces/${t.traceID}`)
/** Loki's nanoseconds as text: past what a JavaScript number holds. */
const ns = (s) => `${s}000000000`

/** @returns {{ when: 'instant' | 'settled', get: string, then?: (json: any) => string[] }[]} */
export const requests = (T) => [
  // Monitors: the list by each of its filters, every monitor with its history, and the two Prometheus reads of the ruler.
  { when: 'instant', get: '/api/v1/monitors?filter=all', then: (r) => r.monitors.map((m) => `/api/v1/monitors/${m.id}`) },
  { when: 'instant', get: '/api/v1/monitors?filter=attention' },
  { when: 'instant', get: '/api/v1/monitors?filter=silenced' },
  { when: 'instant', get: '/api/v1/rules' },
  { when: 'instant', get: '/api/v1/alerts' },
  // Dashboards: the list (the Worker searches and filters it as control does) and every document.
  { when: 'settled', get: '/api/v1/control/dashboards', then: (r) => r.items.map((d) => `/api/v1/control/dashboards/${d.id}`) },
  { when: 'settled', get: '/api/v1/status/buildinfo' },
  // Traces: the failed ones, those of the service that fails, those of an order, and what can be searched by.
  { when: 'settled', get: `/api/search?q=${q('{ status = error }')}&start=${T - 3600}&end=${T}&limit=20`, then: traces },
  { when: 'settled', get: `/api/search?q=${q('{ resource.service.name = "payments" && status = error }')}&start=${T - 3600}&end=${T}&limit=20`, then: traces },
  { when: 'settled', get: `/api/search?q=${q('{ duration > 2s }')}&start=${T - 3600}&end=${T}&limit=20`, then: traces },
  { when: 'settled', get: `/api/search?start=${T - 3600}&end=${T}&limit=20`, then: traces },
  { when: 'settled', get: `/api/search/tags?start=${T - 3600}&end=${T}` },
  { when: 'settled', get: `/api/v2/search/tags?start=${T - 3600}&end=${T}` },
  { when: 'settled', get: `/api/v2/search/tag/resource.service.name/values?start=${T - 3600}&end=${T}` },
  // Logs: the services, the incident's lines, everything one service said, and its lines counted by level.
  { when: 'settled', get: `/loki/api/v1/labels?start=${ns(T - 3600)}&end=${ns(T)}` },
  { when: 'settled', get: `/loki/api/v1/label/service_name/values?start=${ns(T - 3600)}&end=${ns(T)}` },
  { when: 'settled', get: `/loki/api/v1/query_range?query=${q('{service_name="payments"} |= "card provider"')}&start=${ns(T - 3600)}&end=${ns(T)}&limit=50` },
  { when: 'settled', get: `/loki/api/v1/query_range?query=${q('{service_name="payments"}')}&start=${ns(T - 900)}&end=${ns(T)}&limit=100` },
  { when: 'settled', get: `/loki/api/v1/query_range?query=${q('sum by (level) (count_over_time({service_name="payments"}[1m]))')}&start=${ns(T - 3600)}&end=${ns(T)}&step=60` },
]

/**
 * Metric reads the Worker answers itself, recorded from the stage to hold the snapshot to it: recording/live-queries.json, which
 * the tests and `verify` compare with the Worker's own answers, byte for byte. They end a minute before the instant: the stage goes
 * on, and a query at the instant would see samples the snapshot does not hold.
 */
export const liveQueries = (T) => {
  const end = T - 60
  const range = (query, hours, step) => `/api/v1/query_range?query=${q(query)}&start=${end - hours * 3600}&end=${end}&step=${step}`
  const instant = (query) => `/api/v1/query?query=${q(query)}&time=${end}`
  return [
    range('sum by (service) (rate(http_requests_total[5m]))', 2, 60),
    range('sum by (service) (rate(http_requests_total{status=~"5.."}[5m]))', 2, 60),
    range('sum by (service, status) (increase(http_requests_total[5m]))', 1, 30),
    range('histogram_quantile(0.99, sum by (service, le) (rate(http_request_duration_seconds_bucket[5m])))', 2, 60),
    range('histogram_quantile(0.99, sum by (le, operation) (rate(pg_query_duration_seconds_bucket[5m])))', 2, 60),
    range('max(checkout_orders_queue_depth)', 1, 15),
    range('max(pg_connections_active / pg_connections_max)', 2, 60),
    range('pod_cpu_usage_cores{service="payments"}', 1, 30),
    instant('sum(up)'),
    instant('topk(3, sum by (route) (rate(http_requests_total{status=~"5.."}[5m])))'),
    `/api/v1/labels?start=${end - 3600}&end=${end}`,
    `/api/v1/label/__name__/values?start=${end - 3600}&end=${end}`,
    `/api/v1/label/service/values?start=${end - 3600}&end=${end}`,
  ]
}
