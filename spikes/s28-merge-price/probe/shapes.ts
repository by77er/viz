/**
 * The data the merges of this spike are measured on: for each shape, the `i`-th flush file's worth of
 * requests (about 4 MiB of batches, the size at which a shard seals a segment), through edge's real
 * decoders for spans and logs. The shapes are the extremes the ingest limits allow (the most rows, the
 * most values, the most bytes, compressible and not) next to ordinary data.
 */
import { limitsFrom } from '../../../edge/src/limits'
import { LogCollector, decodeLogsJson, decodeLokiJson } from '../../../edge/src/logs'
import { SpanCollector, decodeTracesJson } from '../../../edge/src/spans'
import { encodeBatch } from '../../../engine/wasm/test/vzb1'

export type Kind = 'metric' | 'spans' | 'logs'
export interface Shape {
  kind: Kind
  what: string
  /** Flush files to make, and which of them (or of the merges before) each measured merge takes. */
  files: number
  batches(i: number): Uint8Array[]
}

export const DAY = '2026-12-20'
const T = Date.parse(`${DAY}T00:00:00Z`)
const SEGMENT = 4 << 20
const BATCH = 1 << 20

/** Numbers that repeat from run to run. */
function random(seed: number) {
  let s = seed | 0
  return () => {
    s = (s + 0x9e3779b9) | 0
    let x = Math.imul(s ^ (s >>> 16), 0x21f0aaad)
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
    return (x ^ (x >>> 15)) >>> 0
  }
}
const hexOf = (r: () => number, words: number) => Array.from({ length: words }, () => r().toString(16).padStart(8, '0')).join('')
const f64 = new Float64Array(1)
const u64 = new BigUint64Array(f64.buffer)
const bits = (x: number) => ((f64[0] = x), u64[0]!)
const TEXT = new TextEncoder()
const PRINTABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const noise = (r: () => number, n: number) => {
  let s = ''
  while (s.length < n) for (let x = r(), k = 0; k < 5; k++, x >>>= 6) s += PRINTABLE[x & 63]
  return s.slice(0, n)
}

/** Metrics: `steps` scrapes of `series` a file, as many batches as they need. */
function metrics(what: string, files: number, o: { series(i: number): Record<string, string>[]; steps: number; stepMs: number; at?(r: () => number): number; value(id: number, step: number, r: () => number): number }): Shape {
  return {
    kind: 'metric', what, files,
    batches(i) {
      const r = random(i + 1)
      const series = o.series(i)
      const out: Uint8Array[] = []
      // A batch holds its series table once; 1 MiB of it and of rows at 20 bytes each.
      const table = series.reduce((a, s) => a + 12 + Object.entries(s).reduce((b, [k, v]) => b + 4 + k.length + v.length, 0), 0)
      if (table > BATCH / 2) {
        // Many series: each batch has its own.
        const per = Math.max(1, Math.floor((series.length * (BATCH * 0.9)) / (table + series.length * o.steps * 20)))
        for (let a = 0; a < series.length; a += per) {
          const some = series.slice(a, a + per)
          const rows = []
          for (let j = 0; j < o.steps; j++) for (let id = 0; id < some.length; id++) rows.push({ series: id, ts: T + (i * o.steps + j) * o.stepMs, bits: bits(o.value(a + id, i * o.steps + j, r)) })
          out.push(encodeBatch(some, rows))
        }
        return out
      }
      const steps = Math.max(1, Math.floor((BATCH * 0.95 - table) / 20 / series.length))
      for (let j = 0; j < o.steps; j += steps) {
        const rows = []
        for (let k = j; k < Math.min(o.steps, j + steps); k++) for (let id = 0; id < series.length; id++) rows.push({ series: id, ts: T + (i * o.steps + k) * o.stepMs + (o.at?.(r) ?? 0), bits: bits(o.value(id, i * o.steps + k, r)) })
        out.push(encodeBatch(series, rows))
      }
      return out
    },
  }
}

type Attr = { key: string; value: object }
const attr = (key: string, stringValue: string): Attr => ({ key, value: { stringValue } })

/** Spans: OTLP JSON requests until a segment is full. `size` is about what one span adds to a batch. */
function spans(what: string, files: number, one: (n: number, r: () => number) => { span?: object; size: number; attrs?: Attr[]; trace?: string; resource?: Attr[] }): Shape {
  return {
    kind: 'spans', what, files,
    batches(i) {
      const r = random(1000 + i)
      const out: Uint8Array[] = []
      let raw = 0
      let n = i * 1_000_000
      while (raw < SEGMENT) {
        const byResource = new Map<string, { resource: { attributes: Attr[] }; scopeSpans: { spans: object[] }[] }>()
        for (let size = 0; size < 900_000; n++) {
          const x = one(n, r)
          const at = BigInt(T + 5 * 3_600_000) * 1_000_000n + BigInt(n) * 1000n
          const resource = x.resource ?? [attr('service.name', 'api')]
          const key = JSON.stringify(resource)
          if (!byResource.has(key)) byResource.set(key, { resource: { attributes: resource }, scopeSpans: [{ spans: [] }] })
          byResource.get(key)!.scopeSpans[0]!.spans.push({ traceId: x.trace ?? hexOf(r, 4), spanId: hexOf(r, 2), name: 'GET /items', kind: 2, startTimeUnixNano: String(at), endTimeUnixNano: String(at + 5_000_000n), attributes: x.attrs ?? [], ...x.span })
          size += x.size
        }
        const c = new SpanCollector(limitsFrom(JSON.stringify({ maxDecompressedBytes: 1 << 26, maxDecodedBytes: 1 << 26, maxJsonTokens: 1 << 26, spanAcceptBackMs: 1e12, spanAcceptAheadMs: 1e12 })), Date.now())
        decodeTracesJson(TEXT.encode(JSON.stringify({ resourceSpans: [...byResource.values()] })), c)
        if (c.rejectedTotal > 0) throw new Error(`${what}: ${c.rejectionSummary()}`)
        for (const list of c.build(new Array(4096).fill(0), BATCH).values()) for (const { bytes } of list.map((b) => b.make())) (out.push(bytes), (raw += bytes.byteLength))
      }
      return out
    },
  }
}

/** Logs: OTLP JSON requests until a segment is full. */
function logs(what: string, files: number, one: (n: number, r: () => number) => { line: string; attrs?: Attr[]; service?: string }, perLine = 120, perAttr = 0): Shape {
  return {
    kind: 'logs', what, files,
    batches(i) {
      const r = random(2000 + i)
      const out: Uint8Array[] = []
      let raw = 0
      let n = i * 1_000_000
      while (raw < SEGMENT) {
        const byService = new Map<string, object[]>()
        for (let size = 0; size < 900_000; n++) {
          const x = one(n, r)
          const service = x.service ?? 'api'
          if (!byService.has(service)) byService.set(service, [])
          byService.get(service)!.push({ timeUnixNano: String(BigInt(T + 5 * 3_600_000) * 1_000_000n + BigInt(n) * 1000n), body: { stringValue: x.line }, ...(x.attrs ? { attributes: x.attrs } : {}) })
          size += perLine + x.line.length + (x.attrs ?? []).reduce((a, y) => a + y.key.length + perAttr + 4, 0)
        }
        const c = new LogCollector(limitsFrom(JSON.stringify({ maxDecompressedBytes: 1 << 26, maxDecodedBytes: 1 << 26, maxJsonTokens: 1 << 26, logAcceptBackMs: 1e12, logAcceptAheadMs: 1e12 })), Date.now())
        decodeLogsJson(TEXT.encode(JSON.stringify({ resourceLogs: [...byService].map(([s, logRecords]) => ({ resource: { attributes: [attr('service.name', s)] }, scopeLogs: [{ logRecords }] })) })), c)
        if (c.rejectedTotal > 0) throw new Error(`${what}: ${c.rejectionSummary()}`)
        for (const list of c.build(new Array(4096).fill(0), BATCH).values()) for (const { bytes } of list.map((b) => b.make())) (out.push(bytes), (raw += bytes.byteLength))
      }
      return out
    },
  }
}

/** Logs pushed with their streams' labels: `streams` new ones in every file, 32 labels each, a line or more. */
function streams(what: string, files: number, count: number, perStream: number): Shape {
  return {
    kind: 'logs', what, files,
    batches(i) {
      const c = new LogCollector(limitsFrom(JSON.stringify({ maxDecompressedBytes: 1 << 27, maxDecodedBytes: 1 << 27, maxJsonTokens: 1 << 27, logAcceptBackMs: 1e12, logAcceptAheadMs: 1e12 })), Date.now())
      const at = BigInt(T + 5 * 3_600_000) * 1_000_000n
      const push = Array.from({ length: count }, (_, k) => ({
        stream: { service_name: 'api', id: `${i}-${k}`, ...Object.fromEntries(Array.from({ length: 30 }, (_, j) => [`l${j}`, 'v'])) },
        values: Array.from({ length: perStream }, (_, j) => [String(at + BigInt((i * 1_000_000 + k * perStream + j) * 1000)), 'x']),
      }))
      decodeLokiJson(TEXT.encode(JSON.stringify({ streams: push })), c)
      if (c.rejectedTotal > 0) throw new Error(`${what}: ${c.rejectionSummary()}`)
      return [...c.build(new Array(4096).fill(0), BATCH).values()].flat().map((b) => b.make().bytes)
    },
  }
}

const hosts = (n: number, extra: Record<string, string> = {}) => Array.from({ length: n }, (_, k) => ({ __name__: `http_requests_total_${k % 20}`, job: 'api', instance: `10.0.${(k >> 8) & 255}.${k & 255}:9100`, path: `/v1/items/${k}`, ...extra }))
const wide = (count: number, size: number) => Array.from({ length: count }, (_, k) => attr(`k${String(k).padStart(3, '0')}`, 'v'.repeat(size)))

export const SHAPES: Record<string, Shape> = {
  // ── metrics ──
  constant: metrics('300 constant series, a sample a second', 48, { series: () => hosts(300), steps: 660, stepMs: 1000, value: () => 1 }),
  steady: metrics('2,500 series, half constant, half counters, every 15 s', 16, { series: () => hosts(2500), steps: 80, stepMs: 15_000, value: (id, j) => (id % 2 ? 1 : 1000 + id + j * (id % 7)) }),
  noisy: metrics('2,500 series of random values at uneven times', 8, { series: () => hosts(2500), steps: 80, stepMs: 15_000, at: (r) => r() % 900, value: (_i, _j, r) => r() / 7 + r() * 4294967296 }),
  churn: metrics('new series in every file, one sample each', 8, { series: (i) => Array.from({ length: 26_000 }, (_, k) => ({ __name__: 'jobs_total', id: `${i}-${k}`, pod: `worker-${i}-${k}-x7f9c`, ns: 'batch' })), steps: 1, stepMs: 15_000, value: (id) => id }),
  labels: metrics('new series in every file, 128 short labels each', 8, { series: (i) => Array.from({ length: 3_200 }, (_, k) => ({ __name__: 'wide_total', id: `${i}-${k}`, ...Object.fromEntries(Array.from({ length: 126 }, (_, j) => [`l${j}`, 'v'])) })), steps: 1, stepMs: 15_000, value: (id) => id }),
  // ── spans (each also gives trace_index files) ──
  attributes12: spans('12 short attributes', 16, (n) => ({ attrs: Array.from({ length: 12 }, (_, i) => attr(`http.attribute_${i}`, `value-${(n * 7 + i) % 5000}`)), size: 620 })),
  attributes128: spans('128 attributes of one letter', 16, () => ({ attrs: wide(128, 1), size: 1600 })),
  bare: spans('no attributes, every span its own trace', 16, () => ({ size: 190 })),
  long: spans('one attribute of 60 KB, repetitive', 16, () => ({ attrs: [attr('db.statement', 'select id, name from users where id in (1, 2, 3) and '.repeat(1130))], size: 60_500 })),
  incompressible: spans('one attribute of 60 KB of noise', 12, (_n, r) => ({ attrs: [attr('payload', noise(r, 60_000))], size: 60_500 })),
  events: spans('128 events', 8, (n) => ({ span: { events: Array.from({ length: 128 }, (_, k) => ({ timeUnixNano: String(BigInt(T + 5 * 3_600_000) * 1_000_000n + BigInt(n * 1000 + k)), name: 'e' })) }, size: 2500 })),
  links: spans('128 links', 8, (_n, r) => ({ span: { links: Array.from({ length: 128 }, () => ({ traceId: hexOf(r, 4), spanId: hexOf(r, 2) })) }, size: 4600 })),
  resources: spans('128 attributes on the resource and 128 on the span', 8, (n) => ({ resource: [attr('service.name', 'api'), attr('service.instance.id', `i-${n % 50}`), ...wide(126, 1)], attrs: wide(128, 1), size: 1600 })),
  typed: spans('128 attributes: integers, doubles and booleans', 8, (_n, r) => ({ attrs: Array.from({ length: 128 }, (_, k) => ({ key: `k${String(k).padStart(3, '0')}`, value: k % 3 === 0 ? { intValue: String(r()) } : k % 3 === 1 ? { doubleValue: r() / 7 } : { boolValue: r() % 2 === 0 } })), size: 1800 })),
  distinct: spans('128 attributes whose values never repeat', 16, (_n, r) => ({ attrs: Array.from({ length: 128 }, (_, k) => attr(`k${String(k).padStart(3, '0')}`, noise(r, 8))), size: 2500 })),
  eventattrs: spans('32 events of 4 attributes', 8, (n, r) => ({ span: { events: Array.from({ length: 32 }, (_, k) => ({ timeUnixNano: String(BigInt(T + 5 * 3_600_000) * 1_000_000n + BigInt(n * 1000 + k)), name: 'log', attributes: Array.from({ length: 4 }, (_, j) => attr(`a${j}`, noise(r, 8))) })) }, size: 7500 })),
  services: spans('traces of 64 services each', 8, (n) => ({ trace: Math.floor((n % 1_000_000) / 64 + 1).toString(16).padStart(32, '0'), resource: [attr('service.name', `service-${n % 64}`)], size: 190 })),
  // ── logs ──
  lines: logs('JSON lines of about 250 bytes', 16, (_n, r) => ({ line: `{"level":"info","msg":"request served","method":"GET","path":"/v1/items/${r() % 5000}","status":200,"duration_ms":${r() % 900},"trace_id":"${hexOf(r, 4)}","user":"u-${r() % 100000}","bytes":${r() % 65536},"region":"eu-west-1","host":"api-${r() % 20}"}` })),
  short: logs('lines of one letter', 16, (n) => ({ line: 'abcdefgh'[n % 8]! }), 70),
  stacks: logs('lines of 200 KB, repetitive', 16, (_n, r) => ({ line: `{"level":"error","trace_id":"${hexOf(r, 2)}","stack":"${'at com.example.service.Handler.process(Handler.java:120) '.repeat(3500)}"}` })),
  noise: logs('lines of 60 KB of noise', 12, (_n, r) => ({ line: noise(r, 60_000) })),
  words: logs('lines of random words', 8, (_n, r) => ({ line: Array.from({ length: 30 }, () => r().toString(36)).join(' ') })),
  metadata: logs('128 metadata entries of one letter', 8, () => ({ line: 'x', attrs: wide(127, 1) }), 70, 1),
  pairs: logs('128 metadata entries whose values never repeat', 16, (_n, r) => ({ line: 'x', attrs: Array.from({ length: 127 }, (_, k) => attr(`k${String(k).padStart(3, '0')}`, noise(r, 8))) }), 70, 8),
  streams: streams('new streams in every file, 32 labels each, one line each', 16, 7000, 1),
}
