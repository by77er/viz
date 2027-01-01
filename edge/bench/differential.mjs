// Same requests, two versions of src/: the batches (every byte), the counts and the refusal
// reasons must be identical, or the differences are printed and the exit code is 1. Since D108 the points
// of one series are put together in a metrics batch: where a request sends a series again, the rows of each
// series must be the same in the same order, and such requests are counted. A point or record refused by
// both versions for different reasons is counted and printed on its own.
//
//   node bench/differential.mjs [REV] [--seeds 1,2,3] [--gauges-and-sums] [--seen]
//
// --seen: each OTLP point is looked for among those before it from the first one on, not after 4 MiB of labels
// (`Collector.seenFrom`), so that the small requests here do it too.
//
// --gauges-and-sums leaves histograms, and sums that are not cumulative, out of the metrics requests:
// a REV before D108 refuses the first and words the refusal of the others differently. Requests of which
// only the reasons differ are counted apart: D108 looks at a point's time and value before its labels.
//
// REV is the git revision whose edge/src is "before" (default origin/main). The corpora:
//   - test/fixtures.json (Remote Write and OTLP metrics, encoded by protobufjs and snappyjs);
//   - bench/bodies.mjs's realistic requests (traces, logs, Loki push, metrics; protobuf and JSON);
//   - seeded random OTLP metrics requests, protobuf and JSON, with every AnyValue kind (nested
//     arrays and key-value lists, bytes, NaN, unicode), repeated and colliding keys, empty
//     values, gauges, sums of every temporality, histograms and staleness flags;
//   - seeded random requests of every signal with names and values around their limits, and Remote
//     Write with one to five damaged bytes;
//   - scripts/otel-corpus.mjs's requests for each seed (spans, OTLP logs, Loki push), and eight
//     copies of each protobuf one with one to three random bytes changed (refusals, reasons, and
//     which error a malformed body is refused with).
// Signals REV does not decode (no spans.ts or logs.ts there, as on main) are skipped and named.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { realistic } from './bodies.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const EDGE = join(HERE, '..')
const args = process.argv.slice(2)
const seedsAt = args.indexOf('--seeds')
const seeds = seedsAt >= 0 ? args.splice(seedsAt, 2)[1].split(',').map(Number) : [1, 2]
const singleAt = args.indexOf('--gauges-and-sums')
const single = singleAt >= 0 && args.splice(singleAt, 1).length === 1
const seenAt = args.indexOf('--seen')
const seen = seenAt >= 0 && args.splice(seenAt, 1).length === 1
const REV = args[0] ?? 'origin/main'
const work = mkdtempSync(join(tmpdir(), 'viz-edge-diff-'))

// ───────────────────────────── the two versions ─────────────────────────────

async function bundle(srcDir, out) {
  const { build } = await import('esbuild')
  const has = (f) => {
    try {
      readFileSync(join(srcDir, f))
      return true
    } catch {
      return false
    }
  }
  const lines = [
    `export { Collector, buildBatches } from './batch'`,
    `export { DEFAULT_LIMITS } from './limits'`,
    `export { decodeOtlpProto, decodeOtlpJson } from './otlp'`,
    `export { decodeRemoteWrite } from './prw'`,
    `export { snappyDecompress } from './snappy'`,
  ]
  if (has('spans.ts')) lines.push(`export { SpanCollector, decodeTracesProto, decodeTracesJson } from './spans'`)
  if (has('logs.ts')) lines.push(`export { LogCollector, decodeLogsProto, decodeLogsJson, decodeLokiProto, decodeLokiJson } from './logs'`)
  await build({
    stdin: { contents: lines.join('\n'), resolveDir: srcDir, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'error',
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /shard\/src\/(shard|pool)$/ }, (a) => ({ path: a.path, namespace: 'shard-stub' }))
      b.onLoad({ filter: /.*/, namespace: 'shard-stub' }, () => ({ contents: 'export const MAX_BATCH_BYTES = 1_048_576; export const enabledSignals = () => []', loader: 'js' }))
    } }],
  })
  return import(pathToFileURL(out).href)
}

const oldSrc = join(work, 'old', 'src')
mkdirSync(oldSrc, { recursive: true })
// From the repository's root: in a subdirectory `git ls-tree` lists only paths under it.
const ROOT = join(EDGE, '..')
for (const f of execFileSync('git', ['ls-tree', '--name-only', `${REV}:edge/src`], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)) {
  writeFileSync(join(oldSrc, f), execFileSync('git', ['show', `${REV}:edge/src/${f}`], { cwd: ROOT }))
}
const OLD = await bundle(oldSrc, join(work, 'old.mjs'))
const NEW = await bundle(join(EDGE, 'src'), join(work, 'new.mjs'))

// ───────────────────────────── one request ─────────────────────────────

const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16)
/** A batch: made when it is its turn, or at once before D108. */
const made = (b) => (b.make ? b.make() : b)
/** What a slot's metrics batches hold, whatever the order of the series: each series' rows (time and value) in theirs. */
function contents(batches) {
  const series = new Map()
  for (const { bytes } of batches) {
    const v = new DataView(bytes.buffer, bytes.byteOffset)
    const hex = (from, to) => Buffer.from(bytes.buffer, bytes.byteOffset + from, to - from).toString('hex')
    const pad = (x) => (x + 7) & ~7
    const [rows, count] = [v.getUint32(8, true), v.getUint32(12, true)]
    let p = 16
    const names = Array.from({ length: count }, () => {
      const from = p
      const labels = v.getUint32(p + 8, true)
      p += 12
      for (let i = 0; i < 2 * labels; i++) p += 2 + v.getUint16(p, true)
      return hex(from, p)
    })
    const idx = pad(p)
    const ts = idx + pad(4 * rows)
    for (let r = 0; r < rows; r++) {
      const s = names[v.getUint32(idx + 4 * r, true)]
      const row = hex(ts + 8 * r, ts + 8 * r + 8) + hex(ts + 8 * (rows + r), ts + 8 * (rows + r) + 8)
      series.set(s, `${series.get(s) ?? ''} ${row}`)
    }
  }
  return sha([...series].map(([s, rows]) => s + rows).sort().join('\n'))
}
/** The slot of a routing key: a fixed hash, so both versions route alike whatever their series order. */
const slotOf = (route) => createHash('sha256').update(route).digest()[0] % 4

function decode(E, c) {
  const L = { ...E.DEFAULT_LIMITS, ...c.limits }
  try {
    let body = c.body
    if (c.snappy) body = E.snappyDecompress(body, 1 << 30)
    if (c.path === 'metrics' || c.path === 'prw') {
      const col = new E.Collector(L, c.now, body.byteLength)
      if (seen) col.seenFrom = 0
      if (c.path === 'prw') E.decodeRemoteWrite(body, col)
      else (c.json ? E.decodeOtlpJson : E.decodeOtlpProto)(body, col)
      const slots = Int32Array.from({ length: col.nSeries }, (_, i) => slotOf(col.routes[col.routeOf[i]]))
      const batches = [...E.buildBatches(col, slots, L.maxBatchBytes)].sort((a, b) => a[0] - b[0]).map(([s, bs]) => [s, bs.map(made)])
      return { rows: col.nRows, rejected: col.rejectedTotal, reasons: col.rejectionSummary(), batches: batches.map(([s, bs]) => [s, contents(bs)]), exact: JSON.stringify(batches.map(([s, bs]) => [s, bs.map((b) => sha(b.bytes) + `/${[...b.seriesIds].join(',')}`)])) }
    }
    if ((c.path === 'traces' && !E.SpanCollector) || (c.path !== 'traces' && !E.LogCollector)) return { skipped: true }
    const col = c.path === 'traces' ? new E.SpanCollector(L, c.now) : new E.LogCollector(L, c.now)
    if (c.path === 'traces') (c.json ? E.decodeTracesJson : E.decodeTracesProto)(body, col)
    else if (c.path === 'logs') (c.json ? E.decodeLogsJson : E.decodeLogsProto)(body, col)
    else (c.json ? E.decodeLokiJson : E.decodeLokiProto)(body, col)
    const slots = Int32Array.from({ length: col.nSeries }, (_, i) => slotOf(col.routes[col.routeOf[i]]))
    const batches = [...col.build(slots, L.maxBatchBytes)].sort((a, b) => a[0] - b[0]).map(([s, bs]) => [s, bs.map(made).map((b) => `${sha(b.bytes)}/${b.rows}`)])
    return { rows: col.nRows, rejected: col.rejectedTotal, reasons: col.rejectionSummary(), batches }
  } catch (e) {
    return { status: e.status ?? `threw ${e.message}`, message: e.message }
  }
}

// ───────────────────────────── corpora ─────────────────────────────

/** Eight copies of a body with one to three random bytes changed. */
function* damaged(body, seed) {
  let s = seed * 7919 + body.length
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296)
  for (let k = 0; k < 8; k++) {
    const d = Uint8Array.from(body)
    for (let j = 0; j < 1 + Math.floor(rnd() * 3); j++) d[Math.floor(rnd() * d.length)] = Math.floor(rnd() * 256)
    yield d
  }
}

const cases = []
const add = (name, path, json, body, extra = {}) => cases.push({ name, path, json, body, snappy: false, now: Date.now(), limits: {}, ...extra })

// test/fixtures.json
const fx = JSON.parse(readFileSync(join(EDGE, 'test', 'fixtures.json'), 'utf8'))
const b64 = (s) => new Uint8Array(Buffer.from(s, 'base64'))
add('fixtures: Remote Write', 'prw', false, b64(fx.prw.snappy), { snappy: true, now: fx.t0 })
if (!single) {
  add('fixtures: OTLP metrics, protobuf', 'metrics', false, b64(fx.otlp.proto), { now: fx.t0 })
  add('fixtures: OTLP metrics, gzip', 'metrics', false, new Uint8Array(gunzipSync(b64(fx.otlp.gzip))), { now: fx.t0 })
}

// bench/bodies.mjs
for (const [name, path, json, snappy, make] of await realistic()) if (!single || !name.includes('histograms')) add(name, path, json, make(), { snappy })

// Random OTLP metrics, seeded.
const protobuf = (await import('protobufjs')).default
const M = protobuf.parse(`
syntax = "proto3"; package p;
message ExportMetricsServiceRequest { repeated ResourceMetrics resource_metrics = 1; }
message ResourceMetrics { Resource resource = 1; repeated ScopeMetrics scope_metrics = 2; }
message Resource { repeated KeyValue attributes = 1; }
message ScopeMetrics { Scope scope = 1; repeated Metric metrics = 2; }
message Scope { string name = 1; }
message Metric { string name = 1; string unit = 3; Gauge gauge = 5; Sum sum = 7; Histogram histogram = 9; }
message Gauge { repeated NumberDataPoint data_points = 1; }
message Sum { repeated NumberDataPoint data_points = 1; int32 aggregation_temporality = 2; bool is_monotonic = 3; }
message Histogram { repeated NumberDataPoint data_points = 1; int32 aggregation_temporality = 2; }
message NumberDataPoint { repeated KeyValue attributes = 7; fixed64 time_unix_nano = 3; double as_double = 4; sfixed64 as_int = 6; uint32 flags = 8; }
message KeyValue { string key = 1; AnyValue value = 2; }
message AnyValue { oneof value { string string_value = 1; bool bool_value = 2; int64 int_value = 3; double double_value = 4; ArrayValue array_value = 5; KeyValueList kvlist_value = 6; bytes bytes_value = 7; } }
message ArrayValue { repeated AnyValue values = 1; }
message KeyValueList { repeated KeyValue values = 1; }
`, { keepCase: true }).root.lookupType('p.ExportMetricsServiceRequest')

function randomMetrics(seed) {
  let s = seed >>> 0
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296)
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)]
  const keys = ['service.name', 'service.namespace', 'service.instance.id', 'job', 'instance', 'http.method', 'http_method', 'http-method', 'k8s.pod.name', 'zone', '0digit', '日本', '', 'a.b.c']
  const text = () => pick(['', 'x', 'GET', 'Zürich-🌡', 'a;b', 'with "quotes"', 'ctl\u0001', 'v'.repeat(Math.floor(rnd() * 40))])
  const value = (depth) => {
    const k = Math.floor(rnd() * (depth > 2 ? 5 : 8))
    if (k === 0) return { string_value: text() }
    if (k === 1) return { bool_value: rnd() < 0.5 }
    if (k === 2) return { int_value: protobuf.util.Long.fromNumber(Math.floor((rnd() - 0.5) * 1e12)) }
    if (k === 3) return { double_value: pick([0, -0, 1.5, NaN, Infinity, -1e300, rnd()]) }
    if (k === 4) return {}
    if (k === 5) return { array_value: { values: Array.from({ length: Math.floor(rnd() * 4) }, () => value(depth + 1)) } }
    if (k === 6) return { kvlist_value: { values: Array.from({ length: Math.floor(rnd() * 4) }, () => ({ key: pick(keys), value: value(depth + 1) })) } }
    return { bytes_value: Uint8Array.from({ length: Math.floor(rnd() * 6) }, () => Math.floor(rnd() * 256)) }
  }
  const attrs = (n) => Array.from({ length: n }, () => ({ key: pick(keys), value: value(0) }))
  const now = BigInt(Date.now()) * 1_000_000n
  const point = () => ({ attributes: attrs(Math.floor(rnd() * 5)), time_unix_nano: protobuf.util.Long.fromString(String(now - BigInt(Math.floor(rnd() * 3e12))), true), ...(rnd() < 0.5 ? { as_double: rnd() * 100 } : { as_int: protobuf.util.Long.fromNumber(Math.floor(rnd() * 100)) }), flags: rnd() < 0.1 ? 1 : 0 })
  const metric = (i) => {
    const pts = Array.from({ length: 1 + Math.floor(rnd() * 4) }, point)
    const k = Math.floor(rnd() * 4)
    if (k === 0) return { name: `g.${i}`, unit: pick(['', 'ms', 'By', '1', '{req}/s']), gauge: { data_points: pts } }
    if (k === 1) return { name: `s.${i}`, unit: pick(['', 's']), sum: { data_points: pts, aggregation_temporality: Math.floor(rnd() * 3), is_monotonic: rnd() < 0.5 } }
    if (k === 2) return { name: `h.${i}`, histogram: { data_points: pts, aggregation_temporality: 2 } }
    return { name: `c.${i}_total`, sum: { data_points: pts, aggregation_temporality: 2, is_monotonic: true } }
  }
  return { resource_metrics: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ resource: { attributes: attrs(Math.floor(rnd() * 6)) }, scope_metrics: [{ scope: { name: 'lib' }, metrics: Array.from({ length: 1 + Math.floor(rnd() * 6) }, (_, i) => metric(i)) }] })) }
}
const jsonAny = (v) => {
  if (v.string_value !== undefined) return { stringValue: v.string_value }
  if (v.bool_value !== undefined) return { boolValue: v.bool_value }
  if (v.int_value !== undefined) return { intValue: v.int_value.toString() }
  if (v.double_value !== undefined) return { doubleValue: Number.isFinite(v.double_value) ? v.double_value : String(v.double_value) }
  if (v.array_value) return { arrayValue: { values: v.array_value.values.map(jsonAny) } }
  if (v.kvlist_value) return { kvlistValue: { values: v.kvlist_value.values.map((x) => ({ key: x.key, value: jsonAny(x.value) })) } }
  if (v.bytes_value) return { bytesValue: Buffer.from(v.bytes_value).toString('base64') }
  return {}
}
const jsonMetrics = (o) => JSON.stringify({ resourceMetrics: o.resource_metrics.map((r) => ({ resource: { attributes: r.resource.attributes.map((a) => ({ key: a.key, value: jsonAny(a.value) })) }, scopeMetrics: r.scope_metrics.map((sm) => ({ scope: sm.scope, metrics: sm.metrics.map((m) => {
  const pts = (d) => d.data_points.map((p) => ({ attributes: p.attributes.map((a) => ({ key: a.key, value: jsonAny(a.value) })), timeUnixNano: p.time_unix_nano.toString(), ...(p.as_double !== undefined ? { asDouble: p.as_double } : { asInt: p.as_int.toString() }), flags: p.flags }))
  const out = { name: m.name, unit: m.unit }
  if (m.gauge) out.gauge = { dataPoints: pts(m.gauge) }
  if (m.sum) out.sum = { dataPoints: pts(m.sum), aggregationTemporality: m.sum.aggregation_temporality, isMonotonic: m.sum.is_monotonic }
  if (m.histogram) out.histogram = { dataPoints: pts(m.histogram), aggregationTemporality: 2 }
  return out
}) })) })) })
for (let seed = 1; seed <= 300; seed++) {
  const o = randomMetrics(seed)
  if (single) for (const r of o.resource_metrics) for (const sm of r.scope_metrics) sm.metrics = sm.metrics.filter((m) => !m.histogram && (!m.sum || m.sum.aggregation_temporality === 2))
  const body = Uint8Array.from(M.encode(M.fromObject(o)).finish())
  add(`random OTLP metrics ${seed}, protobuf`, 'metrics', false, body)
  for (const d of damaged(body, seed)) add(`random OTLP metrics ${seed}, protobuf damaged`, 'metrics', false, d)
  add(`random OTLP metrics ${seed}, JSON`, 'metrics', true, new TextEncoder().encode(jsonMetrics(o)))
}

// Names and values around their limits, colliding names, nested values, units with annotations, label
// strings with escapes; and Remote Write with damaged bytes (a name or value that is not UTF-8).
function randomText(seed) {
  let s = (seed * 2654435761) >>> 0
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296)
  const int = (n) => Math.floor(rnd() * n)
  const pick = (xs) => xs[int(xs.length)]
  // Lengths around the limits of a name (1,024), of a value (8,192) and of a piece (1,024), and short ones.
  const long = () => pick([1000, 1015, 1023, 1024, 1025, 1040, 2047, 2048, 2049, 4096, 8180, 8191, 8192, 8193, 8200, 8210, 9000, 20000])
  const unit = () => pick(['a', 'A9', '-', '.', '_', '-.', 'x.', 'é', '🌡', 'a🌡', '"', '\\', '\n', '\u0001', ':', '1', '\u0000', '{', '}'])
  const str = (p) => {
    let out = ''
    for (let i = 1 + int(3); i > 0; i--) {
      const u = unit()
      out += u.repeat(rnd() < p ? Math.ceil(long() / u.length) + int(3) : int(6))
    }
    return out
  }
  const names = ['service.name', 'service.namespace', 'service.instance.id', 'job', 'instance', 'a.b', 'a-b', 'a_b', 'a..b', 'a', 'b', '9x', '', 'é', 'zone', '__proto__', '7']
  const key = () => (rnd() < 0.85 ? pick(names) : str(0.15))
  const any = (d) => {
    const k = int(d > 3 ? 6 : 9)
    if (k < 3) return { stringValue: str(0.12) }
    if (k === 3) return { boolValue: rnd() < 0.5 }
    if (k === 4) return pick([{ intValue: String(int(1e9)) }, { intValue: '9007199254740993' }, {}])
    if (k === 5) return { doubleValue: pick([0, -0, 1.5, 1e21, 'NaN', 'Infinity', '-Infinity', rnd()]) }
    if (k === 6) return { arrayValue: { values: Array.from({ length: int(5) }, () => any(d + 1)) } }
    if (k === 7) return { kvlistValue: { values: attrs(int(5), d + 1) } }
    return { bytesValue: Buffer.alloc(pick([0, 1, 2, 3, 100, 3072, 3073, 6143, 6144, 6145, 8191, 8193, 50000]), int(256)).toString('base64') }
  }
  const attrs = (n, d = 0) => Array.from({ length: n }, () => ({ key: key(), value: any(d) }))
  const count = () => (rnd() < 0.05 ? 120 + int(20) : int(6))
  const many = () => (rnd() < 0.05 ? [...attrs(3), ...Array.from({ length: 120 + int(20) }, (_, i) => ({ key: `n${i}`, value: { stringValue: rnd() < 0.05 ? '' : 'v' } })), ...attrs(2)] : attrs(count()))
  const t = () => `${Date.now() - int(3e6)}000000`
  const metric = () => {
    const d = { dataPoints: Array.from({ length: 1 + int(3) }, () => ({ attributes: many(), timeUnixNano: t(), asDouble: rnd() })) }
    const m = { name: rnd() < 0.7 ? pick(['a.b', 'x_total', 'x__total_', '9m', 'm']) : str(0.4) + pick(['', '_total', '_', 's']), unit: pick(['', 's', 'By/s', '{req}/s', '{a}{b}', '{a', 'a{b}c{', '{{}}', ' {x} ', `${'{'.repeat(int(50))}}`, str(0.1)]) }
    return rnd() < 0.5 ? { ...m, gauge: d } : { ...m, sum: { ...d, aggregationTemporality: 2, isMonotonic: rnd() < 0.7 } }
  }
  const metrics = { resourceMetrics: [{ resource: { attributes: many() }, scopeMetrics: [{ metrics: Array.from({ length: 1 + int(3) }, metric) }] }] }
  const logs = { resourceLogs: [{ resource: { attributes: many() }, scopeLogs: [{ scope: { name: str(0.05), attributes: many() }, logRecords: Array.from({ length: 1 + int(3) }, () => ({ timeUnixNano: t(), body: any(0), severityText: str(0.05), attributes: many() })) }] }] }
  const hex = (n) => Array.from({ length: n }, () => (1 + int(15)).toString(16)).join('')
  const span = () => ({ traceId: hex(32), spanId: hex(16), name: str(0.1), startTimeUnixNano: t(), endTimeUnixNano: t(), attributes: many(), events: Array.from({ length: int(3) }, () => ({ timeUnixNano: t(), name: str(0.05), attributes: attrs(int(4)) })), links: Array.from({ length: int(2) }, () => ({ traceId: hex(32), spanId: hex(16), traceState: str(0.05), attributes: attrs(int(4)) })) })
  const traces = { resourceSpans: [{ resource: { attributes: many() }, scopeSpans: [{ scope: { name: 'lib', attributes: attrs(int(4)) }, spans: Array.from({ length: 1 + int(3) }, span) }] }] }
  const esc = (v) => [...v].map((c) => (c === '"' || c === '\\' ? `\\${c}` : c === '\n' ? '\\n' : rnd() < 0.002 ? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}` : c)).join('')
  const label = () => `${pick(['a', 'b', 'app', 'job', 'x'.repeat(long())])}="${esc(str(0.2))}${pick(['', '', '', '', '\\x41', '\\101', '\\q', '"'])}"`
  const loki = { streams: [{ stream: Object.fromEntries(attrs(1 + int(3)).map((a) => [a.key, a.value.stringValue ?? 'v'])), values: [[t(), str(0.2), Object.fromEntries(attrs(int(4)).map((a) => [a.key, a.value.stringValue ?? 'v']))]] }] }
  return { metrics, logs, traces, loki, labels: `{${Array.from({ length: 1 + int(3) }, label).join(', ')}}` }
}
const LP = protobuf.parse(`
syntax = "proto3"; package l;
message Push { repeated Stream streams = 1; }
message Stream { string labels = 1; repeated Entry entries = 2; }
message Entry { Time timestamp = 1; string line = 2; }
message Time { int64 seconds = 1; int32 nanos = 2; }
`).root.lookupType('l.Push')
const te = new TextEncoder()
const wide = { spanAcceptBackMs: 1e13, logAcceptBackMs: 1e13 }
const snake = (o) => (Array.isArray(o) ? o.map(snake) : o !== null && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), snake(v)])) : o)
const { snappyDecompress } = NEW
const rw = snappyDecompress(b64(fx.prw.snappy), 1 << 30)
for (let seed = 1; seed <= 1000; seed++) {
  const o = randomText(seed)
  for (const path of ['metrics', 'logs', 'traces', 'loki']) add(`random text ${seed}, ${path}, JSON`, path, true, te.encode(JSON.stringify(o[path])), { limits: wide })
  add(`random text ${seed}, metrics, protobuf`, 'metrics', false, M.encode(M.fromObject(snake(o.metrics))).finish())
  add(`random text ${seed}, loki, protobuf`, 'loki', false, LP.encode(LP.fromObject({ streams: [{ labels: o.labels, entries: [{ timestamp: { seconds: Math.floor(Date.now() / 1000), nanos: 0 }, line: 'x' }] }] })).finish())
  const d = Uint8Array.from(rw)
  for (let j = 0; j < 1 + (seed % 5); j++) d[(seed * 7919 * (j + 1)) % d.length] = (seed * 31 + j * 97) & 255
  add(`random text ${seed}, Remote Write damaged`, 'prw', false, d, { now: fx.t0 })
}

// scripts/otel-corpus.mjs requests.
for (const seed of seeds) {
  const out = join(work, `corpus-${seed}`)
  execFileSync('node', [join(EDGE, 'scripts', 'otel-corpus.mjs'), out, String(seed), '1', '--requests'], { cwd: EDGE, stdio: 'ignore' })
  const index = JSON.parse(readFileSync(join(out, 'requests', 'index.json'), 'utf8'))
  const now = Number(readFileSync(join(out, 'requests', 'now_ms'), 'utf8'))
  // The corpus's own limits (scripts/otel-corpus.mjs): its timestamps span hours and days.
  const limits = { maxSpans: 1e7, maxLogRecords: 1e7, spanAcceptBackMs: 1e13, spanAcceptAheadMs: 1e13, logAcceptBackMs: 1e13, logAcceptAheadMs: 1e13 }
  for (const r of index) {
    const path = r.path === '/v1/traces' ? 'traces' : r.path === '/v1/logs' ? 'logs' : 'loki'
    let body = new Uint8Array(readFileSync(join(out, 'requests', r.file)))
    if (r.contentEncoding === 'gzip') body = new Uint8Array(gunzipSync(body))
    const json = (r.contentType ?? '').includes('json')
    add(`otel-corpus seed ${seed}: ${r.file} ${r.path}`, path, json, body, { snappy: r.contentEncoding === 'snappy', now, limits })
    // Damaged copies: every outcome (refusals, their reasons, 400 and its message) must match too.
    if (json || r.contentEncoding === 'snappy') continue
    for (const d of damaged(body, seed)) add(`otel-corpus seed ${seed}: ${r.file} ${r.path} damaged`, path, false, d, { now, limits })
  }
}

// ───────────────────────────── compare ─────────────────────────────

let same = 0
let together = 0
let skipped = 0
const differ = []
// Refused before and after, everything else the same, for another reason: a point or record that breaks two rules.
const otherReason = []
const tally = new Map()
for (const c of cases) {
  const a = decode(OLD, c)
  if (a.skipped) {
    skipped++
    continue
  }
  const b = decode(NEW, c)
  const group = c.name.replace(/^(random OTLP metrics|random text) \d+,/, '$1').replace(/^(otel-corpus) seed \d+: \S+ (\S+)( damaged)?$/, '$1 $2$3')
  const t = tally.get(group) ?? { n: 0, rows: 0, rejected: 0, errors: 0, differ: 0, other: 0 }
  t.n++
  if (a.status) t.errors++
  t.rows += a.rows ?? 0
  t.rejected += a.rejected ?? 0
  const [exactA, exactB] = [a.exact, b.exact]
  delete a.exact
  delete b.exact
  if (JSON.stringify(a) === JSON.stringify(b)) {
    same++
    if (exactA !== exactB) together++
  } else if (a.reasons && b.reasons && JSON.stringify({ ...a, reasons: '' }) === JSON.stringify({ ...b, reasons: '' })) {
    t.other++
    otherReason.push([c.name, a, b])
  } else {
    t.differ++
    differ.push([c.name, a, b])
  }
  tally.set(group, t)
}
console.log(`before: ${REV}; after: the working tree\n`)
console.log('| Corpus | Requests | Rows (before) | Refused (before) | Refused whole (before) | Different | Same but for a refusal\'s reason |')
console.log('|---|---|---|---|---|---|---|')
for (const [g, t] of tally) console.log(`| ${g} | ${t.n} | ${t.rows} | ${t.rejected} | ${t.errors} | ${t.differ} | ${t.other} |`)
console.log(`\n${same} identical (${together} of them with the points of a series put together), ${differ.length} different, ${otherReason.length} the same but for the reason of a refusal, ${skipped} skipped (the signal does not exist at ${REV})`)
for (const [name, a, b] of otherReason.slice(0, 5)) console.log(`\n${name}\n  before: ${a.reasons}\n  after:  ${b.reasons}`)
const kinds = new Map()
for (const [, a, b] of differ) {
  const kind = (x) => (x.status ? `${x.status} ${String(x.message).split(':')[0]}` : 'taken')
  const k = `${kind(a)} → ${kind(b)}`
  kinds.set(k, (kinds.get(k) ?? 0) + 1)
}
for (const [k, n] of kinds) console.log(`  ${n} × ${k}`)
for (const [name, a, b] of differ.slice(0, 10)) console.log(`\n${name}\n  before: ${JSON.stringify(a).slice(0, 400)}\n  after:  ${JSON.stringify(b).slice(0, 400)}`)
rmSync(work, { recursive: true, force: true })
process.exit(differ.length ? 1 : 0)
