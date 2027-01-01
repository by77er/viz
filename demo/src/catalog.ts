/**
 * What the seed script creates in the stage: the dashboards (`viz.dashboard/v1`, validated by the
 * dashboard model in the tests), the monitors (the ruler's monitor shape, ruler/src/monitors.ts
 * `planMonitor`) and whom they tell, all over the shop's metrics.
 *
 * This is what a visitor of the public demo reads first, so each panel says what it shows and what
 * bad looks like, and the monitors, the dashboards and the runbook lead to each other.
 */
import type { Dashboard } from '../../dashboard/src/index.ts'

/** The public demo's address: the runbook link of a monitor leads there (D94), as the ruler takes whole addresses only. */
export const DEMO_ORIGIN = 'https://demo.viz.bitcru.sh'

/**
 * Every rate, share and percentile is over 5 minutes, as the monitors' are, whatever the range. `$__rate` grows with the range (20
 * minutes over a day), so one figure would have two values on two pages, or on one page at two ranges, and an incident of a quarter
 * of an hour would be half as deep on a page that shows a day. No range of the recording has a step longer than 5 minutes, so no
 * sample is passed over. A figure over another window says so in its title ("last hour").
 */
const FIVE = '[5m]'
const rate = (sel: string) => `rate(http_requests_total${sel}${FIVE})`
const quantile = (q: number, by: string, sel: string) => `histogram_quantile(${q}, sum by (le${by ? `, ${by}` : ''}) (rate(http_request_duration_seconds_bucket${sel}${FIVE})))`
const CHECKOUT = 'service="frontend",route="/checkout"'
/** In whole orders: a page whose last step is a minute earlier (24 h, in steps of 5 min) then reads the same number. */
const ORDERS_A_MINUTE = `round(60 * sum(${rate('{service="checkout",route="/api/orders",status="201"}')}))`
const PROVIDER_BY_OUTCOME = `sum by (outcome) (rate(payment_provider_requests_total${FIVE}))`
const CHECKOUTS_FAILING = `sum(${rate(`{${CHECKOUT},status=~"5.."}`)}) / sum(${rate(`{${CHECKOUT}}`)})`
/** A count that moves has another value on a page read a minute earlier: how fast it moves is said beside it. */
const RISING = 'In this outage about 25 more each minute: a page read a minute earlier shows fewer.'

/** A page of the app, as a link in a note: by its path, so that it leads to the same copy of the demo. */
const page = (title: string, path: string) => `[${title}](${path})`
const board = (title: string, id: string) => page(title, `/dashboards?id=${id}`)

/**
 * What a visitor needs to know, beside the chart that shows it. It speaks of the instant that is recorded: thirteen minutes into a
 * payments incident, an hour after one of the database (src/schedule.ts). Recording another instant means reading this again.
 */
export const ABOUT = [
  'The shop is made up: a program generates its customers, its telemetry and its faults. The pages, the queries and the monitors are viz.',
  '',
  'You arrive in the middle of an incident. A quarter of an hour ago the shop\'s card provider began to time out, and now about one checkout in three fails.',
  '',
  `- ${page('Monitors', '/monitors')}: who was told, and when.`,
  `- ${board('Runbook', 'runbook_checkouts')}: what the people on call do about it.`,
  `- ${board('Service drilldown', 'service_drilldown')}: payments, the service that waits for the provider.`,
  `- ${board('Infrastructure', 'shop_infrastructure')}: the database, which had its own trouble an hour ago.`,
  `- ${page('Explore', '/explore')}: any PromQL query, and a few to begin with.`,
].join('\n')

const overview: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'shop_overview',
    title: 'Shop overview',
    intent: 'Start here when something is wrong. Answers: can customers browse and buy right now, and if not, which part of the shop is the cause?',
    tags: ['on-call', 'shop'],
  },
  time: { from: 'now-3h', to: 'now' },
  queries: {
    req_total: { lang: 'promql', expr: `sum(${rate('{service="frontend"}')})` },
    orders: { lang: 'promql', expr: ORDERS_A_MINUTE },
    failing: { lang: 'promql', expr: CHECKOUTS_FAILING },
    checkout_p99: { lang: 'promql', expr: quantile(0.99, '', `{${CHECKOUT}}`) },
    req_by_service: { lang: 'promql', expr: `sum by (service) (${rate('')})`, legend: '{{service}}' },
    err_by_service: { lang: 'promql', expr: `sum by (service) (${rate('{status=~"5.."}')})`, legend: '{{service}}' },
    p99_by_service: { lang: 'promql', expr: quantile(0.99, 'service', ''), legend: '{{service}}' },
    queue: { lang: 'promql', expr: 'max(checkout_orders_queue_depth)', legend: 'orders waiting' },
    provider: { lang: 'promql', expr: PROVIDER_BY_OUTCOME, legend: '{{outcome}}' },
    conns: { lang: 'promql', expr: 'max(pg_connections_active)', legend: 'in use' },
    conns_max: { lang: 'promql', expr: 'max(pg_connections_max)', legend: 'maximum' },
    route_rate: { lang: 'promql', expr: `sum by (service, route) (${rate('')})` },
    route_errors: { lang: 'promql', expr: `sum by (service, route) (${rate('{status=~"5.."}')})` },
    route_p99: { lang: 'promql', expr: quantile(0.99, 'service, route', '') },
  },
  panels: {
    requests: { kind: 'stat', title: 'Requests', description: 'Requests to the storefront. Follows the day: quiet around 04:00 UTC, busiest around 20:00.', unit: 'req/s', queries: ['req_total'], options: { sparkline: true } },
    orders: { kind: 'stat', title: 'Orders a minute', description: 'Orders placed and paid. A drop while requests hold steady is lost revenue.', unit: 'count', queries: ['orders'], options: { sparkline: true, decimals: 0 } },
    failing: {
      kind: 'stat',
      title: 'Checkouts failing',
      description: 'Share of checkouts answered 5xx. The monitor of the same name calls at 5%.',
      unit: 'ratio',
      queries: ['failing'],
      thresholds: [{ above: 0.01, level: 'warn' }, { above: 0.05, level: 'crit' }],
    },
    checkout_p99: {
      kind: 'stat',
      title: 'Checkout p99',
      description: 'The slowest 1 in 100 checkouts take longer than this. Near 4.5 s they are timing out.',
      unit: 's',
      queries: ['checkout_p99'],
      thresholds: [{ above: 1.5, level: 'warn' }, { above: 4, level: 'crit' }],
    },
    rate_by_service: { kind: 'timeseries', title: 'Requests by service', description: 'Throughput. Inventory follows the storefront: every product page asks for its stock.', unit: 'req/s', queries: ['req_by_service'] },
    errors_by_service: { kind: 'timeseries', title: 'Server errors by service', description: '5xx answers. Payments, checkout and the storefront rise together when the card provider times out.', unit: 'req/s', queries: ['err_by_service'] },
    latency_by_service: { kind: 'timeseries', title: 'p99 latency by service', description: 'The service whose line leaves the others is the one to open.', unit: 's', queries: ['p99_by_service'] },
    queue: { kind: 'timeseries', title: 'Orders waiting to be charged', description: 'Orders the card provider did not answer for. They are charged again once it does. ' + RISING, unit: 'count', queries: ['queue'], thresholds: [{ above: 120, level: 'warn' }] },
    provider: { kind: 'timeseries', title: 'Card provider answers', description: 'What payments hears back for each charge. A timeout line that rises is their fault, not ours.', unit: 'req/s', queries: ['provider'] },
    connections: { kind: 'timeseries', title: 'Postgres connections', description: 'In use against the maximum. Where they meet, queries wait and inventory slows down.', unit: 'count', queries: ['conns', 'conns_max'] },
    routes: {
      kind: 'table',
      title: 'Routes',
      description: 'Every route of the shop, busiest first.',
      queries: ['route_rate', 'route_errors', 'route_p99'],
      options: {
        columns: [
          { query: 'route_rate', title: 'Requests', unit: 'req/s' },
          { query: 'route_errors', title: '5xx', unit: 'req/s' },
          { query: 'route_p99', title: 'p99', unit: 's' },
        ],
        sortBy: 'route_rate',
        sortDir: 'desc',
      },
    },
    about: { kind: 'text', title: 'About this demo', content: ABOUT },
  },
  layout: {
    kind: 'rows',
    rows: [
      // The note and its chart first: together they fit a laptop's first screen.
      { title: 'What is happening', items: ['about', 'provider'] },
      { title: 'Right now', items: [{ panel: 'requests', span: 3 }, { panel: 'orders', span: 3 }, { panel: 'failing', span: 3 }, { panel: 'checkout_p99', span: 3 }] },
      { title: 'Services', items: ['rate_by_service', 'errors_by_service'] },
      { title: 'Latency and backlog', items: ['latency_by_service', 'queue'] },
      { title: 'Routes and database', items: ['routes', 'connections'] },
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
    tags: ['on-call', 'red', 'shop'],
  },
  time: { from: 'now-1h', to: 'now' },
  variables: {
    service: { kind: 'query', label: 'Service', query: { lang: 'promql', expr: 'label_values(http_requests_total, service)' }, default: 'payments' },
  },
  queries: {
    err_ratio: { lang: 'promql', expr: `sum(${rate(sel(',status=~"5.."'))}) / sum(${rate(sel())})` },
    req: { lang: 'promql', expr: `sum(${rate(sel())})` },
    p99: { lang: 'promql', expr: quantile(0.99, '', sel()) },
    rate_by_route: { lang: 'promql', expr: `sum by (route) (${rate(sel())})`, legend: '{{route}}' },
    by_status: { lang: 'promql', expr: `sum by (status) (${rate(sel())})`, legend: '{{status}}' },
    p50: { lang: 'promql', expr: quantile(0.5, '', sel()), legend: 'p50' },
    p95: { lang: 'promql', expr: quantile(0.95, '', sel()), legend: 'p95' },
    p99s: { lang: 'promql', expr: quantile(0.99, '', sel()), legend: 'p99' },
    err_by_pod: { lang: 'promql', expr: `sum by (pod) (${rate(sel(',status=~"5.."'))})`, legend: '{{pod}}' },
    cpu: { lang: 'promql', expr: `sum by (pod) (pod_cpu_usage_cores${sel()})`, legend: '{{pod}}' },
    mem: { lang: 'promql', expr: `sum by (pod) (pod_memory_working_set_bytes${sel()})`, legend: '{{pod}}' },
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
    p99: { kind: 'stat', title: 'p99 latency', description: 'The slowest 1 in 100 requests take longer than this.', unit: 's', queries: ['p99'], thresholds: [{ above: 1.5, level: 'warn' }, { above: 4, level: 'crit' }] },
    rate: { kind: 'timeseries', title: 'Requests by route', description: 'Throughput per route. One route falling alone is a caller that stopped asking.', unit: 'req/s', queries: ['rate_by_route'] },
    statuses: { kind: 'timeseries', title: 'Requests by status', description: '4xx are the customer\'s (a declined card, a missing product); 5xx are ours.', unit: 'req/s', queries: ['by_status'] },
    duration: { kind: 'timeseries', title: 'Request duration', description: 'Median, 95th and 99th percentile. A p99 that leaves the median behind is a slow tail, such as timeouts.', unit: 's', queries: ['p50', 'p95', 'p99s'] },
    pod_errors: { kind: 'timeseries', title: 'Server errors by pod', description: 'Both pods failing alike points outside the service; one alone points at that pod.', unit: 'req/s', queries: ['err_by_pod'] },
    cpu: { kind: 'timeseries', title: 'CPU by pod', description: 'Flat while latency rises means the pods are waiting for something else, not working.', unit: 'cores', queries: ['cpu'] },
    memory: { kind: 'timeseries', title: 'Memory by pod', description: 'Working set. Checkout leaks a little through the day; the midnight deploy resets it.', unit: 'bytes', queries: ['mem'] },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Right now', items: [{ panel: 'requests', span: 4 }, { panel: 'error_ratio', span: 4 }, { panel: 'p99', span: 4 }] },
      { title: 'Traffic', items: ['rate', 'statuses'] },
      { title: 'Latency and errors', items: ['duration', 'pod_errors'] },
      { title: 'Pods', items: ['cpu', 'memory'] },
    ],
  },
}

const infra: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'shop_infrastructure',
    title: 'Infrastructure',
    intent: 'What the shop runs on. Answers: is anything short of CPU, memory or connections, and is the database the bottleneck?',
    tags: ['infrastructure', 'on-call', 'postgres'],
  },
  time: { from: 'now-6h', to: 'now' },
  queries: {
    up: { lang: 'promql', expr: 'sum(up)' },
    pool: { lang: 'promql', expr: 'max(pg_connections_active) / max(pg_connections_max)' },
    locks: { lang: 'promql', expr: 'max(pg_locks_waiting)' },
    cpu: { lang: 'promql', expr: 'sum by (service) (pod_cpu_usage_cores)', legend: '{{service}}' },
    mem: { lang: 'promql', expr: 'sum by (service) (pod_memory_working_set_bytes{service!="postgres"})', legend: '{{service}}' },
    conns: { lang: 'promql', expr: 'max(pg_connections_active)', legend: 'in use' },
    conns_max: { lang: 'promql', expr: 'max(pg_connections_max)', legend: 'maximum' },
    locks_series: { lang: 'promql', expr: 'max(pg_locks_waiting)', legend: 'queries waiting' },
    pg_p99: { lang: 'promql', expr: `histogram_quantile(0.99, sum by (le, operation) (rate(pg_query_duration_seconds_bucket${FIVE})))`, legend: '{{operation}}' },
    pg_rate: { lang: 'promql', expr: `sum by (operation) (rate(pg_query_duration_seconds_count${FIVE}))`, legend: '{{operation}}' },
  },
  panels: {
    up: { kind: 'stat', title: 'Targets up', description: 'Pods and the database that answered their last scrape. There are 9.', unit: 'count', queries: ['up'], thresholds: [{ below: 9, level: 'warn' }] },
    pool: { kind: 'stat', title: 'Connections', description: 'Share of what Postgres allows. Above 85% new queries wait.', unit: 'ratio', queries: ['pool'], thresholds: [{ above: 0.7, level: 'warn' }, { above: 0.85, level: 'crit' }] },
    locks: { kind: 'stat', title: 'Waiting for a lock', description: 'Queries. One or two come and go, more than ten is contention.', unit: 'count', queries: ['locks'], thresholds: [{ above: 10, level: 'warn' }] },
    connections: { kind: 'timeseries', title: 'Postgres connections', description: 'In use against the maximum.', unit: 'count', queries: ['conns', 'conns_max'] },
    lock_waits: { kind: 'timeseries', title: 'Queries waiting for a lock', description: 'They come first; the connections fill up behind them.', unit: 'count', queries: ['locks_series'], thresholds: [{ above: 10, level: 'warn' }] },
    query_latency: { kind: 'timeseries', title: 'Postgres p99 by operation', description: 'The slowest 1 in 100 queries take longer than this.', unit: 's', queries: ['pg_p99'] },
    query_rate: { kind: 'timeseries', title: 'Postgres queries', description: 'Selects are stock lookups, updates are reservations. Slow queries without more of them is contention, not load.', unit: 'ops/s', queries: ['pg_rate'] },
    cpu: { kind: 'timeseries', title: 'CPU by service', description: 'Summed over each service\'s pods. It should follow the requests.', unit: 'cores', queries: ['cpu'] },
    memory: { kind: 'timeseries', title: 'Memory by service', description: 'Working set, without Postgres and its cache. Payments grows while it waits for the card provider.', unit: 'bytes', queries: ['mem'] },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Right now', items: [{ panel: 'up', span: 4 }, { panel: 'pool', span: 4 }, { panel: 'locks', span: 4 }] },
      { title: 'Contention', items: ['connections', 'lock_waits'] },
      { title: 'Queries', items: ['query_latency', 'query_rate'] },
      { title: 'Pods', items: ['cpu', 'memory'] },
    ],
  },
}

const orders: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'orders_and_stock',
    title: 'Orders and stock',
    intent: 'A day of the shop as a business. Answers: how many orders are we taking, what do incidents cost, and will the shelves last until the next delivery?',
    tags: ['business', 'shop'],
  },
  time: { from: 'now-24h', to: 'now' },
  queries: {
    last_hour: { lang: 'promql', expr: 'sum(increase(http_requests_total{service="checkout",route="/api/orders",status="201"}[1h]))' },
    declined: { lang: 'promql', expr: 'sum(increase(payment_provider_requests_total{outcome="declined"}[1h])) / sum(increase(payment_provider_requests_total[1h]))' },
    unpaid: { lang: 'promql', expr: 'max(checkout_orders_queue_depth)' },
    units: { lang: 'promql', expr: 'sum(inventory_stock_units)' },
    orders: { lang: 'promql', expr: ORDERS_A_MINUTE, legend: 'orders' },
    baskets: { lang: 'promql', expr: `sum(${rate('{service="checkout",route="/api/orders",status="201"}')}) / sum(${rate('{service="frontend",route="/cart",status="200"}')})`, legend: 'baskets that become orders' },
    stock: { lang: 'promql', expr: 'sum by (warehouse) (inventory_stock_units)', legend: '{{warehouse}}' },
    browsing: { lang: 'promql', expr: `sum by (route) (${rate('{service="frontend",method="GET"}')})`, legend: '{{route}}' },
  },
  panels: {
    last_hour: { kind: 'stat', title: 'Orders in the last hour', description: 'Placed and paid. A quiet hour of the night has about 1,000, a busy one of the evening about 5,500.', unit: 'count', queries: ['last_hour'], options: { decimals: 0 } },
    declined: { kind: 'stat', title: 'Cards declined, last hour', description: 'Share of charges the customer\'s bank refused. About 3% is usual; above 6% may be card testing.', unit: 'ratio', queries: ['declined'], thresholds: [{ above: 0.06, level: 'warn' }] },
    unpaid: { kind: 'stat', title: 'Orders waiting to be charged', description: 'Orders the card provider has not answered for yet. They are charged once it does. ' + RISING, unit: 'count', queries: ['unpaid'], thresholds: [{ above: 120, level: 'warn' }] },
    units: { kind: 'stat', title: 'Units in stock', description: 'Both warehouses. The next delivery comes at 02:00 UTC.', unit: 'count', queries: ['units'], thresholds: [{ below: 25_000, level: 'warn' }] },
    orders: { kind: 'timeseries', title: 'Orders a minute', description: 'The day has two humps: lunch and the evening. The notches are payments incidents. Each point is the 5 minutes before it.', unit: 'count', queries: ['orders'] },
    baskets: { kind: 'timeseries', title: 'Baskets that become orders', description: 'Steady at about 4 in 100 whatever the hour, so a dip is a fault and not a quiet spell.', unit: 'ratio', queries: ['baskets'] },
    stock: { kind: 'timeseries', title: 'Stock by warehouse', description: 'Units on the shelves. Sold through the day, delivered from 02:00 UTC.', unit: 'count', queries: ['stock'] },
    browsing: { kind: 'timeseries', title: 'What customers look at', description: 'Pages of the storefront: the home page, products and the basket.', unit: 'req/s', queries: ['browsing'] },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Right now', items: [{ panel: 'last_hour', span: 3 }, { panel: 'declined', span: 3 }, { panel: 'unpaid', span: 3 }, { panel: 'units', span: 3 }] },
      { title: 'Orders', items: ['orders', 'baskets'] },
      { title: 'Shelves and visitors', items: ['stock', 'browsing'] },
    ],
  },
}

const runbook: Dashboard = {
  apiVersion: 'viz.dashboard/v1',
  metadata: {
    id: 'runbook_checkouts',
    title: 'Runbook: checkouts failing',
    intent: 'What to do when the monitor Checkouts failing calls. Answers: is it the card provider or our own database, how many orders does it cost, and is it over?',
    tags: ['on-call', 'runbook'],
  },
  time: { from: 'now-1h', to: 'now' },
  queries: {
    provider: { lang: 'promql', expr: PROVIDER_BY_OUTCOME, legend: '{{outcome}}' },
    conns: { lang: 'promql', expr: 'max(pg_connections_active)', legend: 'in use' },
    conns_max: { lang: 'promql', expr: 'max(pg_connections_max)', legend: 'maximum' },
    orders: { lang: 'promql', expr: ORDERS_A_MINUTE, legend: 'orders' },
    queue: { lang: 'promql', expr: 'max(checkout_orders_queue_depth)', legend: 'orders waiting' },
  },
  panels: {
    step1: {
      kind: 'text',
      title: '1. Is it the card provider?',
      content: [
        'It nearly always is. **timeout** leaves zero and **ok** falls by as much.',
        '',
        '- Payments gives up after 4.5 s, so checkouts fail slowly.',
        `- Check in ${board('Service drilldown', 'service_drilldown')} that its CPU is flat: it waits, it does not work.`,
        '- Open a ticket with the provider. There is nothing to roll back here.',
      ].join('\n'),
    },
    provider: { kind: 'timeseries', title: 'Card provider answers', description: 'What payments hears back for each charge.', unit: 'req/s', queries: ['provider'] },
    step2: {
      kind: 'text',
      title: '2. If not, is it Postgres?',
      content: [
        'Connections at the maximum slow every reservation down. That delays checkouts by a tenth of a second and rarely fails them, so look further if step 1 was clear.',
        '',
        `- ${board('Infrastructure', 'shop_infrastructure')} shows whether queries wait for a lock.`,
        '- Platform is on call for it, and has its own monitor.',
      ].join('\n'),
    },
    connections: { kind: 'timeseries', title: 'Postgres connections', description: 'In use against the maximum.', unit: 'count', queries: ['conns', 'conns_max'] },
    step3: {
      kind: 'text',
      title: '3. What does it cost?',
      content: [
        'Compare orders a minute with the quarter of an hour before. Four in five failed orders are kept and charged again later; the other customers have left.',
        '',
        '- Above 20 lost orders a minute, tell the customer team.',
      ].join('\n'),
    },
    orders: { kind: 'timeseries', title: 'Orders a minute', description: 'Placed and paid. The step down from the quarter of an hour before is the loss.', unit: 'count', queries: ['orders'] },
    step4: {
      kind: 'text',
      title: '4. Is it over?',
      content: [
        'When the provider answers again, checkout works through the waiting orders, about 45 a minute.',
        '',
        `- The ${page('monitor', '/monitors')} resolves by itself about five minutes after the last failure.`,
        '- Do not restart checkout before the line is back at zero: the queue is in its memory.',
      ].join('\n'),
    },
    queue: { kind: 'timeseries', title: 'Orders waiting to be charged', description: 'Rises while the provider is down, falls once it is back. ' + RISING, unit: 'count', queries: ['queue'], thresholds: [{ above: 120, level: 'warn' }] },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'The cause', items: [{ panel: 'step1', span: 6 }, { panel: 'provider', span: 6 }, { panel: 'step2', span: 6 }, { panel: 'connections', span: 6 }] },
      { title: 'The damage, and the end of it', items: [{ panel: 'step3', span: 6 }, { panel: 'orders', span: 6 }, { panel: 'step4', span: 6 }, { panel: 'queue', span: 6 }] },
    ],
  },
}

/** The dashboards and the team that owns each. */
export const DASHBOARDS: readonly { owner: string; spec: Dashboard }[] = [
  { owner: 'Storefront', spec: overview },
  { owner: 'Platform', spec: drilldown },
  { owner: 'Platform', spec: infra },
  { owner: 'Storefront', spec: orders },
  { owner: 'Payments', spec: runbook },
]

const RUNBOOK = `${DEMO_ORIGIN}/dashboards?id=${runbook.metadata.id}`

/** Monitors, as POST /api/v1/monitors takes them. Names are the seed's idempotency key. */
export const MONITORS: readonly Record<string, unknown>[] = [
  {
    name: 'Checkouts failing',
    query: CHECKOUTS_FAILING,
    condition: { op: '>', threshold: 0.05, unit: 'ratio' },
    for: '2m',
    interval: '1m',
    description: 'Customers press "Place order" and get an error. Nearly always the card provider; the runbook tells how to be sure.',
    message: '{{ $value | humanizePercentage }} of checkouts answer 5xx',
    runbookUrl: RUNBOOK,
    owner: 'Storefront',
    notify: 'shop-oncall',
    labels: { severity: 'page', team: 'storefront' },
  },
  {
    name: 'Payments p99 above 2 s',
    query: 'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="payments"}[5m])))',
    condition: { op: '>', threshold: 2, unit: 's' },
    for: '2m',
    interval: '1m',
    description: 'Charges are slow or timing out. Payments gives up on the card provider after 4.5 s.',
    message: 'The slowest 1% of charges take longer than {{ $value | humanizeDuration }}',
    runbookUrl: RUNBOOK,
    owner: 'Payments',
    notify: 'payments-oncall',
    labels: { severity: 'ticket', team: 'payments' },
  },
  {
    name: 'Orders waiting to be charged',
    query: 'max(checkout_orders_queue_depth)',
    condition: { op: '>', threshold: 120 },
    for: '10m',
    interval: '1m',
    description: 'Orders pile up faster than they are paid. They are kept, but the customers have no confirmation yet.',
    message: '{{ $value }} orders wait to be charged',
    runbookUrl: RUNBOOK,
    owner: 'Storefront',
    notify: 'shop-oncall',
    labels: { severity: 'ticket', team: 'storefront' },
  },
  {
    name: 'Postgres connections above 85%',
    query: 'max(pg_connections_active) / max(pg_connections_max)',
    condition: { op: '>', threshold: 0.85, unit: 'ratio' },
    for: '2m',
    interval: '1m',
    description: 'New queries wait for a free connection. Look for queries waiting for a lock on the Infrastructure dashboard.',
    message: '{{ $value | humanizePercentage }} of the connections of postgres-0 are in use',
    owner: 'Platform',
    notify: 'platform-oncall',
    labels: { severity: 'page', team: 'platform' },
  },
  {
    name: 'Unusual storefront errors',
    query: 'sum(rate(http_requests_total{service="frontend",status=~"5.."}[5m]))',
    anomaly: { detector: 'robust_z' },
    // Its own past soon includes the incident, and then the incident is no longer unusual: hold the alert for a while.
    keepFiringFor: '10m',
    interval: '1m',
    description: 'No threshold: it compares the storefront\'s server errors with their own recent past, and says when they are far outside it.',
    message: '{{ printf "%.2f" $value }} storefront requests a second fail, far more than usual',
    runbookUrl: RUNBOOK,
    owner: 'Storefront',
    notify: 'shop-oncall',
    labels: { team: 'storefront' },
  },
]

/**
 * Whom the monitors tell: three on-call channels, as made up as the shop. `api` is the address of
 * the stage's stand-in for the chat service (src/receiver.ts), which answers and keeps nothing.
 */
export const notifier = (api: string) => ({
  route: { receiver: 'shop-oncall', group_by: ['alertname'], group_wait: '10s', group_interval: '1m', repeat_interval: '4h' },
  receivers: ['shop-oncall', 'payments-oncall', 'platform-oncall'].map((name) => ({
    name,
    slack_configs: [{ api_url: `${api}/${name}`, channel: `#${name}`, send_resolved: true }],
  })),
})
