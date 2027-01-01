// Reads the same metrics back from viz and from Prometheus and compares them: every sample of every series,
// then the queries people ask of latency histograms. Exit code 1 if anything differs, 2 if there was nothing to
// compare (a wrong job or window finds no series in either store, which is no agreement).
//
//   node compare.mjs [--minutes 10] [--step 15] [--job REGEX] [--shortest NAME] viz=URL[,HEADERS_FILE] NAME=URL ...
//
// The first store is compared with each of the others. URL is the Prometheus API's base (…/api/v1).
// The others are to have `promote_scope_metadata: true`: viz has the scope's labels on histograms and
// summaries, and none on gauges and sums, so there they are left out of the comparison.
// --shortest NAME: a Prometheus whose OTLP receiver writes `le="1"` where viz writes `le="1.0"` (every
// release up to 3.17): its label values are rewritten before comparing, and `le` matchers for it are too.
// HEADERS_FILE holds `Name: value` lines (mode 0600).
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i < 0 ? fallback : args.splice(i, 2)[1]
}
const minutes = Number(flag('minutes', 10))
const step = Number(flag('step', 15))
const job = flag('job', '.+')
const shortest = new Set((flag('shortest', '') || '').split(',').filter(Boolean))
const end = Number(flag('end', Math.floor(Date.now() / 1000)))
const start = end - minutes * 60
const stores = args.map((a) => {
  const [name, rest] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]
  const [url, file] = rest.split(',')
  const headers = file ? Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()])) : {}
  return { name, url, headers, shortest: shortest.has(name) }
})
const [viz, ...others] = stores

async function get(store, path, params) {
  const url = `${store.url}${path}?${new URLSearchParams(params)}`
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { headers: store.headers })
    const body = await r.json().catch(() => ({}))
    if (r.ok && body.status === 'success') return body.data
    if (attempt >= 3 || r.status < 429) throw new Error(`${store.name} ${path} ${JSON.stringify(params)}: HTTP ${r.status} ${JSON.stringify(body).slice(0, 300)}`)
    await new Promise((f) => setTimeout(f, 1000 * 2 ** attempt))
  }
}

// ───────────────────────── numbers as labels ─────────────────────────

/** A number's OpenMetrics canonical text, from its shortest digits (written for this check, not viz's code). */
function canonical(text) {
  const v = text === '+Inf' ? Infinity : text === '-Inf' ? -Infinity : Number(text)
  if (!Number.isFinite(v)) return text
  if (v === 0) return '0.0'
  const [, sign, lead, rest = '', exp] = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(v.toExponential())
  const e = Number(exp)
  if (e < -4 || e >= 6) return `${sign}${lead}${rest ? `.${rest}` : ''}e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`
  const digits = lead + rest
  if (e < 0) return `${sign}0.${'0'.repeat(-e - 1)}${digits}`
  return `${sign}${digits.slice(0, e + 1).padEnd(e + 1, '0')}.${digits.slice(e + 1) || '0'}`
}
const rewrite = (store, labels) => {
  if (!store.shortest) return labels
  const out = { ...labels }
  for (const l of ['le', 'quantile']) if (out[l] !== undefined) out[l] = canonical(out[l])
  return out
}
const keyOf = (labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : 1)))
const scopeless = (labels) => Object.fromEntries(Object.entries(labels).filter(([k]) => !k.startsWith('otel_scope_')))

// ───────────────────────── every sample ─────────────────────────

async function names(store) {
  const v = await get(store, '/label/__name__/values', { start, end, 'match[]': `{job=~"${job}"}` })
  // Prometheus writes the resource's attributes as a metric of its own; viz puts them on every series.
  return v.filter((n) => n !== 'target_info').sort()
}
/** `withScope`: whether the scope's labels count. */
async function samples(store, name, withScope) {
  const data = await get(store, '/query', { query: `${name}{job=~"${job}"}[${minutes}m]`, time: end })
  const out = new Map(data.result.map((s) => [keyOf(rewrite(store, withScope ? s.metric : scopeless(s.metric))), s.values]))
  if (out.size < data.result.length) fail(`${store.name}: ${data.result.length - out.size} series of ${name} differ in their scope only`)
  return out
}
/** The metrics that are part of a histogram or a summary: a name with a `quantile`, a pair `x_sum` and `x_count`, and `x_bucket`. */
async function distributions(names) {
  const quantiles = await get(viz, '/label/__name__/values', { start, end, 'match[]': `{job=~"${job}",quantile!=""}` })
  const paired = (n) => names.includes(`${n}_sum`) && names.includes(`${n}_count`)
  return new Set(names.filter((n) => quantiles.includes(n) || n.endsWith('_bucket') || (/_(sum|count)$/.test(n) && paired(n.replace(/_(sum|count)$/, '')))))
}

const asNumber = (s) => (s === '+Inf' ? Infinity : s === '-Inf' ? -Infinity : Number(s))
let failures = 0
const nothing = []
const fail = (what) => {
  if (++failures <= 20) console.log(`DIFFERENT  ${what}`)
}

const vizNames = await names(viz)
const histograms = vizNames.filter((n) => n.endsWith('_bucket')).map((n) => n.slice(0, -7))
const scoped = await distributions(vizNames)
console.log(`window ${new Date(start * 1000).toISOString()} to ${new Date(end * 1000).toISOString()}; ${vizNames.length} metric names in ${viz.name}, ${histograms.length} histograms: ${histograms.join(', ')}\n`)
console.log('| Compared with | Metric names | Series | Samples | Different |')
console.log('|---|---|---|---|---|')
for (const other of others) {
  const before = failures
  const theirs = await names(other)
  if (theirs.join() !== vizNames.join()) fail(`names: only in ${viz.name}: ${vizNames.filter((n) => !theirs.includes(n))}; only in ${other.name}: ${theirs.filter((n) => !vizNames.includes(n))}`)
  let series = 0
  let n = 0
  for (const name of vizNames) {
    const [a, b] = await Promise.all([samples(viz, name, true), samples(other, name, scoped.has(name))])
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const [x, y] = [a.get(k), b.get(k)]
      if (!x || !y) {
        fail(`${other.name}: series only in ${x ? viz.name : other.name}: ${k}`)
        continue
      }
      series++
      n += x.length
      const same = x.length === y.length && x.every(([t, v], i) => t === y[i][0] && Object.is(asNumber(v), asNumber(y[i][1])))
      if (!same) fail(`${other.name}: samples of ${k}: ${JSON.stringify(x).slice(0, 200)} and ${JSON.stringify(y).slice(0, 200)}`)
    }
  }
  console.log(`| ${other.name}${other.shortest ? ' (`le` rewritten)' : ''} | ${theirs.length} | ${series} | ${n} | ${failures - before} |`)
  if (n === 0) nothing.push(`no sample was compared with ${other.name}`)
}

// ───────────────────────── the queries ─────────────────────────

const m = `{job=~"${job}"}`
const queries = (h) => [
  ...[0.5, 0.9, 0.95, 0.99].map((q) => `histogram_quantile(${q}, sum by (le) (rate(${h}_bucket${m}[1m])))`),
  `histogram_quantile(0.95, sum by (le, http_route, http_request_method) (rate(${h}_bucket${m}[2m])))`,
  `histogram_quantile(0.95, rate(${h}_bucket${m}[1m]))`,
  `histogram_quantile(0.5, ${h}_bucket${m})`,
  `sum(rate(${h}_sum${m}[1m])) / sum(rate(${h}_count${m}[1m]))`,
  `rate(${h}_sum${m}[2m]) / rate(${h}_count${m}[2m])`,
  `sum by (http_response_status_code) (rate(${h}_count${m}[1m]))`,
  `increase(${h}_count${m}[2m])`,
  `sum(rate(${h}_bucket{job=~"${job}",le="0.1"}[1m])) / sum(rate(${h}_count${m}[1m]))`,
  `sum by (le) (increase(${h}_bucket{job=~"${job}",le=~"1.0|10.0|\\\\+Inf"}[2m]))`,
  `${h}_bucket{job=~"${job}",le="+Inf"} - ignoring(le) ${h}_count${m}`,
  `count by (le) (${h}_bucket${m})`,
]
/** The same query for a store that writes `le="1"`: only the matchers have numbers to rewrite. */
const forStore = (store, q) => (store.shortest ? q.replace(/le=~?"[^"]*"/g, (x) => x.replace(/(\d)\.0(?!\d)/g, '$1')) : q)

console.log('\n| Compared with | Queries | Without a result in both | Series | Points | Largest relative difference | Different |')
console.log('|---|---|---|---|---|---|---|')
for (const other of others) {
  const before = failures
  let count = 0
  let empty = 0
  let series = 0
  let points = 0
  let worst = 0
  for (const h of histograms) {
    for (const q of queries(h)) {
      count++
      const range = { start: end - Math.floor((end - start) / step) * step, end, step }
      const [a, b] = await Promise.all([viz, other].map(async (s) => new Map((await get(s, '/query_range', { query: forStore(s, q), ...range })).result.map((r) => [keyOf(rewrite(s, r.metric)), r.values]))))
      if (a.size === 0 && b.size === 0) empty++
      for (const k of new Set([...a.keys(), ...b.keys()])) {
        const [x, y] = [a.get(k), b.get(k)]
        if (!x || !y || x.length !== y.length) {
          fail(`${other.name}: ${q}: ${k}: ${x?.length ?? 'no'} points in ${viz.name}, ${y?.length ?? 'no'} in ${other.name}`)
          continue
        }
        series++
        x.forEach(([t, v], i) => {
          const [t2, v2] = y[i]
          const [p, r] = [asNumber(v), asNumber(v2)]
          points++
          if (t === t2 && Object.is(p, r)) return
          const d = Math.abs(p - r) / Math.max(Math.abs(p), Math.abs(r))
          // Sums of doubles added in another order differ in their last digits.
          if (t !== t2 || !(d <= 1e-12)) fail(`${other.name}: ${q}: ${k} at ${t}: ${v} and ${v2}`)
          else worst = Math.max(worst, d)
        })
      }
    }
  }
  console.log(`| ${other.name} | ${count} | ${empty} | ${series} | ${points} | ${worst.toExponential(1)} | ${failures - before} |`)
  if (points === 0) nothing.push(`no point of a query was compared with ${other.name}`)
}
if (failures === 0 && nothing.length > 0) {
  console.log(`\nnothing to compare: ${nothing.join('; ')}`)
  process.exit(2)
}
console.log(failures === 0 ? '\nno difference' : `\n${failures} differences`)
process.exit(failures === 0 ? 0 : 1)
