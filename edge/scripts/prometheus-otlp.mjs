// The same OTLP requests to a Prometheus server and to edge's decoder: every sample Prometheus
// stores of them and every row edge would send to a shard must be the same.
//
//   node scripts/prometheus-otlp.mjs URL [--seeds N] [--shortest-le]
//
// URL is a Prometheus with `--web.enable-otlp-receiver`, configured so that it labels as viz does:
//
//   otlp: { promote_all_resource_attributes: true, ignore_resource_attributes: [service.name, service.namespace, service.instance.id], promote_scope_metadata: true }
//   storage: { tsdb: { out_of_order_time_window: 2h } }
//
// The requests are test/histogram-model.ts's, without what Prometheus answers differently on
// purpose (design/DECISIONS.md D108). Gauges, whose attribute `n` starts with `g` there, are compared
// without their scope: Prometheus labels them with it and edge does not. `--shortest-le`: this server
// writes a bound of 1 as "1" where OpenMetrics and edge write "1.0", as Prometheus' OTLP receiver does
// up to 3.17 without the feature flag `otlp-openmetrics-float-labels`; the numbers are compared instead
// of the texts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const args = process.argv.slice(2)
const url = args.find((a) => a.startsWith('http'))
if (!url) {
  console.error('usage: node scripts/prometheus-otlp.mjs URL [--seeds N] [--shortest-le]')
  process.exit(2)
}
const seeds = args.includes('--seeds') ? Number(args[args.indexOf('--seeds') + 1]) : 200
const shortest = args.includes('--shortest-le')

const dir = mkdtempSync(join(tmpdir(), 'viz-prom-otlp-'))
await build({
  stdin: {
    contents: `export { Collector, buildBatches } from './src/batch'; export { decodeOtlpJson } from './src/otlp'; export { DEFAULT_LIMITS } from './src/limits'; export { Rnd, randomRequest } from './test/histogram-model'`,
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'neutral', outfile: join(dir, 'edge.mjs'), logLevel: 'error',
  plugins: [{ name: 'shard-stub', setup(b) {
    b.onResolve({ filter: /shard\/src\/shard$/ }, () => ({ path: 'shard', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const MAX_BATCH_BYTES = 1_048_576', loader: 'js' }))
  } }],
})
const { Collector, buildBatches, decodeOtlpJson, DEFAULT_LIMITS, Rnd, randomRequest } = await import(pathToFileURL(join(dir, 'edge.mjs')).href)
rmSync(dir, { recursive: true })

/** `name{label="value"} time value`, one for each row of the batches edge would send. */
function rowsOf(c) {
  const out = []
  const text = new TextDecoder()
  for (const { bytes: b } of [...buildBatches(c, new Int32Array(c.nSeries), 1 << 20).values()].flat().map((p) => p.make())) {
    const v = new DataView(b.buffer)
    const [rows, count] = [v.getUint32(8, true), v.getUint32(12, true)]
    let p = 16
    const string = () => {
      const n = v.getUint16(p, true)
      p += 2 + n
      return text.decode(b.subarray(p - n, p))
    }
    const series = Array.from({ length: count }, () => {
      const labels = v.getUint32(p + 8, true)
      p += 12
      return Object.fromEntries(Array.from({ length: labels }, () => [string(), string()]))
    })
    const index = Math.ceil(p / 8) * 8
    const ts = index + Math.ceil((4 * rows) / 8) * 8
    for (let i = 0; i < rows; i++) out.push(line(series[v.getUint32(index + 4 * i, true)], Number(v.getBigInt64(ts + 8 * i, true)), v.getFloat64(ts + 8 * rows + 8 * i, true)))
  }
  return out.sort()
}

function line(labels, ts, value) {
  const gauge = labels.n.startsWith('g')
  const texts = Object.entries(labels).filter(([k]) => !(gauge && k.startsWith('otel_scope_'))).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => {
    const number = shortest && ((k === 'le' && labels.__name__.endsWith('_bucket')) || k === 'quantile') && v !== '' && !Number.isNaN(Number(v.replace('Inf', 'Infinity')))
    return `${k}=${JSON.stringify(number ? String(Number(v.replace('Inf', 'Infinity'))) : v)}`
  })
  return `{${texts.join(',')}} @${ts} ${value}`
}

/** Every sample the server has of a job. A range selector returns them as stored, with their own times. */
async function stored(job, at) {
  const q = new URLSearchParams({ query: `{job="${job}",__name__!="target_info"}[2h]`, time: String(at / 1000 + 60) })
  const body = await (await fetch(`${url}/api/v1/query?${q}`)).json()
  if (body.status !== 'success') throw new Error(JSON.stringify(body))
  const number = (v) => Number(v.replace('Inf', 'Infinity'))
  return body.data.result.flatMap((s) => {
    if (s.histograms) throw new Error(`a native histogram for ${JSON.stringify(s.metric)}`)
    return s.values.map(([t, v]) => line(s.metric, Math.round(t * 1000), number(v)))
  }).sort()
}

const run = Date.now().toString(36)
const version = (await (await fetch(`${url}/api/v1/status/buildinfo`)).json()).data.version
let points = 0
let samples = 0
let scoped = 0
let different = 0
for (let seed = 1; seed <= seeds; seed++) {
  const now = Date.now()
  const job = `otlp-${run}-${seed}`
  const body = new TextEncoder().encode(JSON.stringify(randomRequest(new Rnd(seed), now, { faults: false, service: job })))
  const c = new Collector(DEFAULT_LIMITS, now, body.length)
  c.seenFrom = 0 // look for every point among those before it, as `edge` does in a large request
  decodeOtlpJson(body, c)
  if (c.rejectedTotal > 0) throw new Error(`seed ${seed}: edge refused ${c.rejectionSummary()}`)
  const res = await fetch(`${url}/api/v1/otlp/v1/metrics`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  if (res.status !== 200) throw new Error(`seed ${seed}: HTTP ${res.status} ${await res.text()}`)
  const edge = rowsOf(c)
  const prometheus = await stored(job, now)
  points += c.received
  samples += edge.length
  scoped += edge.filter((x) => x.includes('otel_scope_')).length
  const only = (a, b) => a.filter((x) => !b.includes(x))
  const [missing, extra] = [only(prometheus, edge), only(edge, prometheus)]
  if (missing.length + extra.length > 0 || edge.length !== prometheus.length) {
    different++
    if (different <= 5) console.log([`seed ${seed}:`, ...missing.slice(0, 4).map((x) => `  only Prometheus: ${x}`), ...extra.slice(0, 4).map((x) => `  only edge:       ${x}`)].join('\n'))
  }
}
console.log(`Prometheus ${version}: ${seeds} requests, ${points} data points, ${samples} samples (${scoped} with labels of a scope); ${different} requests differ`)
process.exit(different > 0 ? 1 : 0)
