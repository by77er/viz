// scenarios.mjs <base url> <recording.json> <out.json> <pairs|states|pages|special> [clock]: the scenario file of design-system/tools/shots.mjs for the demo's images.
// pairs: views main has too (before and after); states: what only a recording shows; pages: every dashboard, for whoever judges the content.
import { readFileSync, writeFileSync } from 'node:fs'
const [base, rec, out, which, clock] = process.argv.slice(2)
const a = JSON.parse(readFileSync(rec, 'utf8')).answers
const monitors = JSON.parse(a['GET /api/v1/monitors?filter=all'].body).monitors
const mon = (re) => `/monitors?id=${monitors.find((m) => re.test(m.name)).id}`
const q = encodeURIComponent
const RATE = q('sum by (service) (rate(http_requests_total[5m]))')
const settle = [{ wait: 2500 }, { eval: "(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 700) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 50)) } scrollTo(0, 0) })()" }, { wait: 1200 }]
const sets = {
  pairs: {
    overview: ['/dashboards?id=shop_overview'], dashboards: ['/dashboards'], monitors: ['/monitors'], 'monitor-firing': [mon(/^Payments p99/)], 'monitor-anomaly': [mon(/^Unusual/)],
    explore: [`/explore?q=${RATE}`], 'explore-24h': [`/explore?q=${RATE}&from=now-24h&to=now`], help: ['/help'], settings: ['/settings'],
    // The window a phone shows, not the whole page.
    'first-screen': ['/dashboards?id=shop_overview', [], { widths: [400], height: 800 }],
  },
  states: {
    'explore-empty': ['/explore'], 'explore-7d': [`/explore?q=${RATE}&from=now-7d&to=now`], 'explore-before': [`/explore?q=up&from=${Date.parse('2026-11-20')}&to=${Date.parse('2026-11-25')}`],
    'explore-2-jan': [`/explore?q=up&from=${Date.parse('2026-01-02')}&to=${Date.parse('2026-01-03')}`],
    'explore-wrong': [`/explore?q=${q('sum(')}`], 'monitor-refused': ['/monitors?id=mon_0000000000000000'], 'dashboard-refused': ['/dashboards?id=not_there'],
    'dashboard-text': ['/dashboards?id=shop_overview', [{ click: '[data-testid=form-text]' }, { wait: 600 }]], commands: ['/monitors', [{ key: 'Control+k' }, { wait: 500 }]], 'no-such-page': ['/login'],
  },
  // Copies of their own: one with a limit of 4 queries a minute, one whose EXPIRES_AT has passed. Their addresses are in LIMITED and ENDED.
  special: { limited: [process.env.LIMITED + '/dashboards?id=shop_overview'], ended: [process.env.ENDED + '/dashboards'],
    // The dashboard first: it uses up the minute's four queries. The local limit counts by the clock's minute, so not near its end.
    'monitor-limited': [process.env.LIMITED + '/dashboards?id=shop_overview', [
      { eval: '(async () => { while (Date.now() % 60000 > 45000) await new Promise((r) => setTimeout(r, 500)) })()' }, { eval: 'location.reload()' }, { wait: 2500 },
      { eval: `location.assign('${mon(/^Checkouts failing/)}')` }, { wait: 3000 }], { height: 1200 }] },
  pages: { drilldown: ['/dashboards?id=service_drilldown'], infrastructure: ['/dashboards?id=shop_infrastructure'], orders: ['/dashboards?id=orders_and_stock'], runbook: ['/dashboards?id=runbook_checkouts'] },
}
const states = []
for (const [name, [path, more = [], { widths = [1440, 400], ...rest } = {}]] of Object.entries(sets[which])) for (const width of widths) states.push({ name: `${name}-${width}`, url: path.startsWith('http') ? path : base + path, width, scale: 1, ...(width === 400 ? { coarse: true } : {}), ...rest, steps: [...settle, ...more] })
writeFileSync(out, JSON.stringify({ name: 'demo', url: base, ...(clock ? { clock } : {}), states }, null, 1))
console.log(`${states.length} states of ${which}`)
