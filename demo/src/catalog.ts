/**
 * What the seed script creates in the stage: three dashboards (`viz.dashboard/v1`, validated
 * by the dashboard model in the tests) and five monitors (the ruler's monitor shape,
 * ruler/src/monitors.ts `planMonitor`), all over the shop's metrics.
 */
import type { Dashboard } from '../../dashboard/src/index.ts'

const R = '[$__rate]'
const rate = (sel: string) => `rate(http_requests_total${sel}${R})`
const q = (quantile: number, by: string, sel: string) => `histogram_quantile(${quantile}, sum by (le${by ? `, ${by}` : ''}) (rate(http_request_duration_seconds_bucket${sel}${R})))`

export const SCHEDULE_TEXT =
  'The data is synthetic and deterministic (seeded). Two incidents repeat on a schedule, in UTC. **Payments**: every hour, minutes 20 to 31: the card provider times out, payments and checkout answer 500, the order queue backs up. **Database**: every third hour (01, 04, 07, 10, 13, 16, 19, 22), minutes 45 to 54: lock contention in Postgres, the connection pool near its maximum, inventory slows down.'

const overview: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'shop_overview',
    title: 'Shop overview',
    intent: 'On-call view of the shop. Answers: are customers able to browse and buy, and if not, which service is the cause?',
    tags: ['demo', 'on-call', 'shop'],
  },
  time: { from: 'now-3h', to: 'now' },
  queries: {
    req_total: { lang: 'promql', expr: `sum(${rate('{service="frontend"}')})` },
    err_ratio: { lang: 'promql', expr: `sum(${rate('{service="frontend",status=~"5.."}')}) / sum(${rate('{service="frontend"}')})` },
    p99_fe: { lang: 'promql', expr: q(0.99, '', '{service="frontend"}') },
    orders: { lang: 'promql', expr: `sum(${rate('{service="checkout",route="/api/orders",status="201"}')})` },
    req_by_service: { lang: 'promql', expr: `sum by (service) (${rate('')})`, legend: '{{service}}' },
    err_by_service: { lang: 'promql', expr: `sum by (service) (${rate('{status=~"5.."}')})`, legend: '{{service}}' },
    p99_by_service: { lang: 'promql', expr: q(0.99, 'service', ''), legend: '{{service}}' },
    queue: { lang: 'promql', expr: 'max(checkout_orders_queue_depth)', legend: 'orders queue' },
    route_rate: { lang: 'promql', expr: `sum by (service, route) (${rate('')})` },
    route_errors: { lang: 'promql', expr: `sum by (service, route) (${rate('{status=~"5.."}')})` },
  },
  panels: {
    about: { kind: 'text', title: 'About this demo', content: SCHEDULE_TEXT },
    requests: { kind: 'stat', title: 'Requests', description: 'Requests to the storefront, all routes. Follows the day: lowest around 05:00 UTC, highest around 17:00.', unit: 'req/s', queries: ['req_total'], options: { sparkline: true } },
    error_ratio: {
      kind: 'stat',
      title: 'Storefront error ratio',
      description: 'Share of storefront requests answered 5xx. Above 1% is worth a look; above 5% customers cannot check out.',
      unit: 'ratio',
      queries: ['err_ratio'],
      thresholds: [{ above: 0.01, level: 'warn' }, { above: 0.05, level: 'crit' }],
    },
    latency: { kind: 'stat', title: 'Storefront p99', description: '99th percentile of storefront request duration.', unit: 's', queries: ['p99_fe'], thresholds: [{ above: 1, level: 'warn' }] },
    orders: { kind: 'stat', title: 'Orders placed', description: 'Orders that checkout accepted (201). A drop at a peak hour is lost revenue.', unit: 'req/s', queries: ['orders'], options: { sparkline: true } },
    rate_by_service: { kind: 'timeseries', title: 'Requests by service', description: 'Throughput per service. inventory follows the storefront: every product page asks for stock.', unit: 'req/s', queries: ['req_by_service'] },
    errors_by_service: { kind: 'timeseries', title: '5xx by service', description: 'Server errors per service. payments, checkout and the storefront rise together when the card provider times out.', unit: 'req/s', queries: ['err_by_service'] },
    latency_by_service: { kind: 'timeseries', title: 'p99 latency by service', description: 'A service whose line leaves the others is the one to open.', unit: 's', queries: ['p99_by_service'] },
    queue: { kind: 'timeseries', title: 'Order queue depth', description: 'Orders waiting for a payment answer. It drains in a few minutes once payments recover.', unit: 'count', queries: ['queue'], thresholds: [{ above: 100, level: 'warn' }] },
    routes: {
      kind: 'table',
      title: 'Routes',
      description: 'Request and 5xx rate per route, busiest first.',
      unit: 'req/s',
      queries: ['route_rate', 'route_errors'],
      options: { columns: [{ query: 'route_rate', title: 'Requests' }, { query: 'route_errors', title: '5xx' }], sortBy: 'route_rate', sortDir: 'desc' },
    },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Health', items: [{ panel: 'requests', span: 3 }, { panel: 'error_ratio', span: 3 }, { panel: 'latency', span: 3 }, { panel: 'orders', span: 3 }] },
      { title: 'Services', items: ['rate_by_service', 'errors_by_service'] },
      { title: 'Latency and backlog', items: ['latency_by_service', 'queue'] },
      { title: 'Detail', items: ['routes', 'about'] },
    ],
  },
}

const sel = (extra = '') => `{service="$service"${extra}}`
const drilldown: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'service_drilldown',
    title: 'Service drilldown',
    intent: 'One service at a time. Answers: is this service healthy, and which route, status or pod is the cause when it is not?',
    tags: ['demo', 'red', 'shop'],
  },
  time: { from: 'now-1h', to: 'now' },
  variables: {
    service: { kind: 'query', label: 'Service', query: { lang: 'promql', expr: 'label_values(http_requests_total, service)' }, default: 'payments' },
  },
  queries: {
    err_ratio: { lang: 'promql', expr: `sum(${rate(sel(',status=~"5.."'))}) / sum(${rate(sel())})` },
    req: { lang: 'promql', expr: `sum(${rate(sel())})` },
    p99: { lang: 'promql', expr: q(0.99, '', sel()) },
    rate_by_route: { lang: 'promql', expr: `sum by (route) (${rate(sel())})`, legend: '{{route}}' },
    by_status: { lang: 'promql', expr: `sum by (status) (${rate(sel())})`, legend: '{{status}}' },
    p50: { lang: 'promql', expr: q(0.5, '', sel()), legend: 'p50' },
    p95: { lang: 'promql', expr: q(0.95, '', sel()), legend: 'p95' },
    p99s: { lang: 'promql', expr: q(0.99, '', sel()), legend: 'p99' },
    cpu: { lang: 'promql', expr: `pod_cpu_usage_cores${sel()}`, legend: '{{pod}}' },
    mem: { lang: 'promql', expr: `pod_memory_working_set_bytes${sel()}`, legend: '{{pod}}' },
  },
  panels: {
    requests: { kind: 'stat', title: 'Requests', description: 'All requests to this service.', unit: 'req/s', queries: ['req'], options: { sparkline: true } },
    error_ratio: {
      kind: 'stat',
      title: 'Error ratio',
      description: 'Share of this service\'s requests answered 5xx.',
      unit: 'ratio',
      queries: ['err_ratio'],
      thresholds: [{ above: 0.01, level: 'warn' }, { above: 0.05, level: 'crit' }],
    },
    p99: { kind: 'stat', title: 'p99 latency', description: '99th percentile of this service\'s request duration.', unit: 's', queries: ['p99'], thresholds: [{ above: 1, level: 'warn' }] },
    rate: { kind: 'timeseries', title: 'Requests by route', description: 'Throughput per route.', unit: 'req/s', queries: ['rate_by_route'] },
    statuses: { kind: 'timeseries', title: 'Requests by status', description: 'What the service answered. 4xx are the customer\'s (a declined card, a missing product); 5xx are ours.', unit: 'req/s', queries: ['by_status'] },
    duration: { kind: 'timeseries', title: 'Request duration', description: 'Median, 95th and 99th percentile. The 99th leaving the others means a slow tail: timeouts.', unit: 's', queries: ['p50', 'p95', 'p99s'] },
    cpu: { kind: 'timeseries', title: 'CPU by pod', description: 'The service\'s two pods.', unit: 'cores', queries: ['cpu'] },
    memory: { kind: 'timeseries', title: 'Memory by pod', description: 'Working set per pod. checkout grows through the day and is reset by the midnight deploy.', unit: 'bytes', queries: ['mem'] },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Health', items: [{ panel: 'requests', span: 4 }, { panel: 'error_ratio', span: 4 }, { panel: 'p99', span: 4 }] },
      { title: 'Traffic', items: ['rate', 'statuses'] },
      { title: 'Latency', items: ['duration'] },
      { title: 'Pods', items: ['cpu', 'memory'] },
    ],
  },
}

const infra: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'shop_infrastructure',
    title: 'Infrastructure',
    intent: 'Pods and the database. Answers: is anything short of CPU, memory or connections, and is the database the bottleneck?',
    tags: ['demo', 'infrastructure', 'shop'],
  },
  time: { from: 'now-3h', to: 'now' },
  queries: {
    pods_up: { lang: 'promql', expr: 'sum(up)' },
    pool: { lang: 'promql', expr: 'max(pg_connections_active / pg_connections_max)' },
    locks: { lang: 'promql', expr: 'max(pg_locks_waiting)' },
    cpu_by_pod: { lang: 'promql', expr: 'pod_cpu_usage_cores', legend: '{{pod}}' },
    mem_by_service: { lang: 'promql', expr: 'sum by (service) (pod_memory_working_set_bytes)', legend: '{{service}}' },
    conns: { lang: 'promql', expr: 'pg_connections_active', legend: 'in use' },
    conns_max: { lang: 'promql', expr: 'pg_connections_max', legend: 'maximum' },
    pg_p99: { lang: 'promql', expr: `histogram_quantile(0.99, sum by (le, operation) (rate(pg_query_duration_seconds_bucket${R})))`, legend: '{{operation}}' },
    locks_series: { lang: 'promql', expr: 'pg_locks_waiting', legend: 'locks waiting' },
    stock: { lang: 'promql', expr: 'inventory_stock_units', legend: '{{warehouse}}' },
  },
  panels: {
    pods: { kind: 'stat', title: 'Targets up', description: 'Pods and the database that answered their last scrape, of 9.', unit: 'count', queries: ['pods_up'], thresholds: [{ below: 9, level: 'warn' }] },
    pool: { kind: 'stat', title: 'Postgres pool in use', description: 'Connections in use as a share of the maximum. Above 85% new queries wait.', unit: 'ratio', queries: ['pool'], thresholds: [{ above: 0.7, level: 'warn' }, { above: 0.85, level: 'crit' }] },
    locks: { kind: 'stat', title: 'Locks waiting', description: 'Queries waiting for a row lock right now.', unit: 'count', queries: ['locks'], thresholds: [{ above: 10, level: 'warn' }] },
    cpu: { kind: 'timeseries', title: 'CPU by pod', description: 'Nine targets; the eight largest drawn separately. postgres-0 rises with the lock contention.', unit: 'cores', queries: ['cpu_by_pod'] },
    memory: { kind: 'timeseries', title: 'Memory by service', description: 'Working set summed over each service\'s pods.', unit: 'bytes', queries: ['mem_by_service'] },
    connections: { kind: 'timeseries', title: 'Postgres connections', description: 'In use against the pool\'s maximum.', unit: 'count', queries: ['conns', 'conns_max'] },
    query_latency: { kind: 'timeseries', title: 'Postgres query p99', description: '99th percentile of query duration by operation.', unit: 's', queries: ['pg_p99'] },
    lock_waits: { kind: 'timeseries', title: 'Locks waiting', description: 'Lock waits over time; they come with the database incident.', unit: 'count', queries: ['locks_series'] },
    stock: { kind: 'timeseries', title: 'Stock on hand', description: 'Units in each warehouse; restocked at 02:00 UTC.', unit: 'count', queries: ['stock'] },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Now', items: [{ panel: 'pods', span: 4 }, { panel: 'pool', span: 4 }, { panel: 'locks', span: 4 }] },
      { title: 'Pods', items: ['cpu', 'memory'] },
      { title: 'Database', items: ['connections', 'query_latency'] },
      { title: 'Locks and stock', items: ['lock_waits', 'stock'] },
    ],
  },
}

export const DASHBOARDS: readonly Dashboard[] = [overview, drilldown, infra]

/** Monitors, as POST /api/v1/monitors takes them. Names are the seed's idempotency key. */
export const MONITORS: readonly Record<string, unknown>[] = [
  {
    name: 'Checkout error ratio above 5%',
    query: `sum(rate(http_requests_total{service="checkout",status=~"5.."}[5m])) / sum(rate(http_requests_total{service="checkout"}[5m]))`,
    condition: { op: '>', threshold: 0.05, unit: 'ratio' },
    for: '2m',
    interval: '1m',
    description: 'Customers cannot place orders. Usually payments: open the Service drilldown for payments.',
    message: 'checkout answers {{ $value | humanizePercentage }} of its requests with 5xx',
    labels: { severity: 'page', team: 'shop' },
  },
  {
    name: 'Payments p99 latency above 1 s',
    query: `histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="payments"}[5m])))`,
    condition: { op: '>', threshold: 1, unit: 's' },
    for: '2m',
    interval: '1m',
    description: 'The card provider is slow or timing out; orders wait for it.',
    message: 'payments p99 is {{ $value | humanizeDuration }}',
    labels: { severity: 'ticket', team: 'payments' },
  },
  {
    name: 'Postgres connection pool above 85%',
    query: 'max(pg_connections_active / pg_connections_max)',
    condition: { op: '>', threshold: 0.85, unit: 'ratio' },
    for: '2m',
    interval: '1m',
    description: 'Saturation: new queries wait for a connection. Look for locks waiting on the Infrastructure dashboard.',
    message: 'postgres-0 has {{ $value | humanizePercentage }} of its connections in use',
    labels: { severity: 'page', team: 'platform' },
  },
  {
    name: 'Order queue backing up',
    query: 'max(checkout_orders_queue_depth)',
    condition: { op: '>', threshold: 100 },
    for: '1m',
    interval: '1m',
    description: 'Saturation: orders are waiting for payments faster than they are answered.',
    message: '{{ $value }} orders waiting',
    labels: { severity: 'ticket', team: 'shop' },
  },
  {
    name: 'Storefront 5xx anomaly',
    query: 'sum(rate(http_requests_total{service="frontend",status=~"5.."}[5m]))',
    anomaly: { detector: 'robust_z' },
    interval: '1m',
    description: 'The storefront\'s server errors leave their usual range (robust z-score over the recent past).',
    labels: { team: 'shop' },
  },
]
