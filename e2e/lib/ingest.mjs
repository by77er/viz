// What the ingest suites need and the harness does not have: request bodies as real senders make them
// (protobuf OTLP, protobuf Loki push, snappy that really compresses), bodies no well-behaved sender
// makes (labels twice, bytes that are not UTF-8, a size to the byte), and readers that give back
// exactly what was stored. The messages are written from their published field numbers
// (prometheus/prompb, opentelemetry-proto, Loki's push API); nothing here is taken from viz, so a
// body viz reads wrongly is not also written wrongly.
import { gzipSync } from 'node:zlib'
import { http, loki, prom } from './viz.mjs'

const te = new TextEncoder()
const utf8 = (v) => (typeof v === 'string' ? te.encode(v) : v)

// ───────────────────────── protobuf ─────────────────────────

function varint(n) {
  let v = BigInt(n)
  if (v < 0n) v += 1n << 64n
  const out = []
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v > 0n) b |= 0x80
    out.push(b)
  } while (v > 0n)
  return Buffer.from(out)
}
const eight = (write) => {
  const b = Buffer.alloc(8)
  write(b)
  return b
}
/** One field each: `pb.bytes(1, 'text')`, `pb.varint(2, 7)`, `pb.double(1, NaN)`; join with `pb.join`. */
export const pb = {
  join: (...parts) => Buffer.concat(parts.flat(Infinity)),
  varint: (f, n) => Buffer.concat([varint(f * 8), varint(n)]),
  fixed64: (f, n) => Buffer.concat([varint(f * 8 + 1), eight((b) => b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(n))))]),
  /** A number, or 8 bytes as they go on the wire (to choose the bits of a NaN). */
  double: (f, v) => Buffer.concat([varint(f * 8 + 1), typeof v === 'number' ? eight((b) => b.writeDoubleLE(v)) : Buffer.from(v)]),
  fixed32: (f, n) => Buffer.concat([varint(f * 8 + 5), Buffer.from(Uint32Array.of(n).buffer)]),
  bytes: (f, v) => {
    const b = utf8(v)
    return Buffer.concat([varint(f * 8 + 2), varint(b.length), b])
  },
}

/** The fields of a protobuf message as `[field, wire type, value]`: enough to read the small answers. */
export function readPb(bytes) {
  const b = Buffer.from(bytes)
  const out = []
  let i = 0
  const vi = () => {
    let v = 0n
    for (let s = 0n; ; s += 7n) {
      if (i >= b.length) throw new Error('a varint that ends early')
      const x = b[i++]
      v |= BigInt(x & 0x7f) << s
      if (!(x & 0x80)) return v
    }
  }
  while (i < b.length) {
    const tag = Number(vi())
    const wire = tag & 7
    let value
    if (wire === 0) value = vi()
    else if (wire === 1) value = b.subarray(i, (i += 8))
    else if (wire === 5) value = b.subarray(i, (i += 4))
    else if (wire === 2) {
      const n = Number(vi())
      value = b.subarray(i, (i += n))
    } else throw new Error(`wire type ${wire}`)
    if (i > b.length) throw new Error('a field that ends early')
    out.push([tag >> 3, wire, value])
  }
  return out
}

// ───────────────────────── snappy (block format) ─────────────────────────

/** A block compressor with back-references, as the ones in senders: 4-byte matches, 64 KiB blocks. */
export function snappy(input) {
  const src = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  const out = [varint(src.length)]
  const literal = (from, to) => {
    for (let at = from; at < to; at += 65536) {
      const part = src.subarray(at, Math.min(to, at + 65536))
      const n = part.length - 1
      out.push(n < 60 ? Buffer.of(n << 2) : n < 256 ? Buffer.of(60 << 2, n) : Buffer.of(61 << 2, n & 255, n >> 8), part)
    }
  }
  for (let base = 0; base < src.length; base += 65536) {
    const end = Math.min(src.length, base + 65536)
    const table = new Int32Array(1 << 14).fill(-1)
    let lit = base
    let i = base
    while (i + 4 <= end) {
      const word = src.readUInt32LE(i)
      const h = Math.imul(word, 0x1e35a7bd) >>> 18
      const seen = table[h]
      table[h] = i
      if (seen < 0 || src.readUInt32LE(seen) !== word) {
        i++
        continue
      }
      let n = 4
      while (i + n < end && src[seen + n] === src[i + n]) n++
      literal(lit, i)
      for (let left = n, off = i - seen; left > 0; left -= 64) out.push(Buffer.of(((Math.min(left, 64) - 1) << 2) | 2, off & 255, off >> 8))
      i += n
      lit = i
    }
    literal(lit, end)
  }
  return Buffer.concat(out)
}

// ───────────────────────── Remote Write ─────────────────────────

/**
 * One `TimeSeries`. `labels`: an object, or `[name, value]` pairs in the order they go on the wire
 * (names may repeat, strings may be bytes). `samples`: `[[ms, value or 8 bytes], …]`.
 */
export const timeSeries = ({ labels, samples = [], exemplars = [], histograms = [] }) =>
  pb.bytes(
    1,
    pb.join(
      (Array.isArray(labels) ? labels : Object.entries(labels).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))).map(([k, v]) => pb.bytes(1, pb.join(pb.bytes(1, k), pb.bytes(2, v)))),
      samples.map(([t, v]) => pb.bytes(2, pb.join(pb.double(1, v), pb.varint(2, t)))),
      exemplars.map(({ labels: l, value, ms }) => pb.bytes(3, pb.join(Object.entries(l).map(([k, v]) => pb.bytes(1, pb.join(pb.bytes(1, k), pb.bytes(2, v)))), pb.double(2, value), pb.varint(3, ms)))),
      histograms.map((h) => pb.bytes(4, h)),
    ),
  )
/** `WriteRequest.metadata`: ignored by viz, so also the way to bring a body to a size. */
export const metadata = ({ name, type = 1, help = '', unit = '' }) => pb.bytes(3, pb.join(pb.varint(1, type), pb.bytes(2, name), pb.bytes(4, help), pb.bytes(5, unit)))
/** A `WriteRequest` of exactly `size` bytes: the series, then one metadata entry of padding. */
export function writeRequestOf(series, size) {
  const body = pb.join(series.map(timeSeries))
  let help = size - body.length - 40
  for (let i = 0; i < 40; i++, help++) {
    const whole = pb.join(body, metadata({ name: 'padding', help: 'x'.repeat(help) }))
    if (whole.length === size) return whole
  }
  throw new Error(`cannot pad to ${size}`)
}
/** Any bytes to Remote Write; compressed here unless `raw`. */
export const writeBytes = (key, bytes, { raw = false, headers = {} } = {}) =>
  http('POST', '/api/v1/write', { key, body: raw ? bytes : snappy(bytes), headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0', ...headers } })
/** Remote Write of `timeSeries` inputs. */
export const write = (key, series, options) => writeBytes(key, pb.join(series.map(timeSeries)), options)
export const written = (res) => Number(res.headers.get('x-prometheus-remote-write-samples-written') ?? NaN)

// ───────────────────────── OTLP as protobuf ─────────────────────────

// Field numbers of opentelemetry-proto v1; the shape is that of OTLP/JSON, so one payload can be sent both ways.
const M = {
  KeyValue: { key: [1, 'string'], value: [2, 'AnyValue'] },
  AnyValue: { stringValue: [1, 'string'], boolValue: [2, 'bool'], intValue: [3, 'varint'], doubleValue: [4, 'double'], arrayValue: [5, 'ArrayValue'], kvlistValue: [6, 'KeyValueList'], bytesValue: [7, 'base64'] },
  ArrayValue: { values: [1, 'AnyValue'] },
  KeyValueList: { values: [1, 'KeyValue'] },
  Resource: { attributes: [1, 'KeyValue'], droppedAttributesCount: [2, 'varint'] },
  Scope: { name: [1, 'string'], version: [2, 'string'], attributes: [3, 'KeyValue'], droppedAttributesCount: [4, 'varint'] },
  metrics: { resourceMetrics: [1, 'ResourceMetrics'] },
  ResourceMetrics: { resource: [1, 'Resource'], scopeMetrics: [2, 'ScopeMetrics'], schemaUrl: [3, 'string'] },
  ScopeMetrics: { scope: [1, 'Scope'], metrics: [2, 'Metric'], schemaUrl: [3, 'string'] },
  Metric: { name: [1, 'string'], description: [2, 'string'], unit: [3, 'string'], gauge: [5, 'Points'], sum: [7, 'Points'], histogram: [9, 'Histogram'], exponentialHistogram: [10, 'ExpHistogram'], summary: [11, 'Summary'] },
  Points: { dataPoints: [1, 'NumberDataPoint'], aggregationTemporality: [2, 'varint'], isMonotonic: [3, 'bool'] },
  NumberDataPoint: { attributes: [7, 'KeyValue'], startTimeUnixNano: [2, 'fixed64'], timeUnixNano: [3, 'fixed64'], asDouble: [4, 'double'], asInt: [6, 'fixed64'], flags: [8, 'varint'] },
  Histogram: { dataPoints: [1, 'HistogramDataPoint'], aggregationTemporality: [2, 'varint'] },
  HistogramDataPoint: { attributes: [9, 'KeyValue'], startTimeUnixNano: [2, 'fixed64'], timeUnixNano: [3, 'fixed64'], count: [4, 'fixed64'], sum: [5, 'double'], bucketCounts: [6, 'packed64'], explicitBounds: [7, 'packedDouble'] },
  ExpHistogram: { dataPoints: [1, 'ExpHistogramDataPoint'], aggregationTemporality: [2, 'varint'] },
  ExpHistogramDataPoint: { attributes: [1, 'KeyValue'], startTimeUnixNano: [2, 'fixed64'], timeUnixNano: [3, 'fixed64'], count: [4, 'fixed64'], sum: [5, 'double'], zeroCount: [7, 'fixed64'] },
  Summary: { dataPoints: [1, 'SummaryDataPoint'] },
  SummaryDataPoint: { attributes: [7, 'KeyValue'], startTimeUnixNano: [2, 'fixed64'], timeUnixNano: [3, 'fixed64'], count: [4, 'fixed64'], sum: [5, 'double'] },
  traces: { resourceSpans: [1, 'ResourceSpans'] },
  ResourceSpans: { resource: [1, 'Resource'], scopeSpans: [2, 'ScopeSpans'], schemaUrl: [3, 'string'] },
  ScopeSpans: { scope: [1, 'Scope'], spans: [2, 'Span'], schemaUrl: [3, 'string'] },
  Span: {
    traceId: [1, 'hex'], spanId: [2, 'hex'], traceState: [3, 'string'], parentSpanId: [4, 'hex'], flags: [16, 'fixed32'], name: [5, 'string'], kind: [6, 'varint'], startTimeUnixNano: [7, 'fixed64'], endTimeUnixNano: [8, 'fixed64'],
    attributes: [9, 'KeyValue'], droppedAttributesCount: [10, 'varint'], events: [11, 'Event'], droppedEventsCount: [12, 'varint'], links: [13, 'Link'], droppedLinksCount: [14, 'varint'], status: [15, 'Status'],
  },
  Event: { timeUnixNano: [1, 'fixed64'], name: [2, 'string'], attributes: [3, 'KeyValue'], droppedAttributesCount: [4, 'varint'] },
  Link: { traceId: [1, 'hex'], spanId: [2, 'hex'], traceState: [3, 'string'], attributes: [4, 'KeyValue'], droppedAttributesCount: [5, 'varint'], flags: [6, 'fixed32'] },
  Status: { message: [2, 'string'], code: [3, 'varint'] },
  logs: { resourceLogs: [1, 'ResourceLogs'] },
  ResourceLogs: { resource: [1, 'Resource'], scopeLogs: [2, 'ScopeLogs'], schemaUrl: [3, 'string'] },
  ScopeLogs: { scope: [1, 'Scope'], logRecords: [2, 'LogRecord'], schemaUrl: [3, 'string'] },
  LogRecord: {
    timeUnixNano: [1, 'fixed64'], severityNumber: [2, 'varint'], severityText: [3, 'string'], body: [5, 'AnyValue'], attributes: [6, 'KeyValue'], droppedAttributesCount: [7, 'varint'], flags: [8, 'fixed32'], traceId: [9, 'hex'], spanId: [10, 'hex'],
    observedTimeUnixNano: [11, 'fixed64'], eventName: [12, 'string'],
  },
}
const SCALAR = {
  string: pb.bytes,
  bool: (f, v) => pb.varint(f, v ? 1 : 0),
  varint: pb.varint,
  fixed64: pb.fixed64,
  fixed32: pb.fixed32,
  double: pb.double,
  hex: (f, v) => pb.bytes(f, Buffer.from(v, 'hex')),
  base64: (f, v) => pb.bytes(f, Buffer.from(v, 'base64')),
  packed64: (f, v) => pb.bytes(f, Buffer.concat(v.map((x) => pb.fixed64(1, x).subarray(1)))),
  packedDouble: (f, v) => pb.bytes(f, Buffer.concat(v.map((x) => pb.double(1, x).subarray(1)))),
}
function encode(type, value) {
  const parts = []
  for (const [name, v] of Object.entries(value)) {
    const field = M[type][name]
    if (!field) throw new Error(`${type} has no field ${name}`)
    if (v === undefined || v === null) continue
    const [f, t] = field
    const many = Array.isArray(v) && !t.startsWith('packed') ? v : [v]
    for (const x of many) parts.push(SCALAR[t] ? SCALAR[t](f, x) : pb.bytes(f, encode(t, x)))
  }
  return Buffer.concat(parts)
}
/** The protobuf bytes of an export request given in its JSON shape. */
export const otlpBytes = (signal, payload) => encode(signal, payload)
/** OTLP/HTTP as the SDKs send it by default: protobuf, here also gzipped unless told not to. */
export const otlpProto = (key, signal, payload, { gzip = true, headers = {} } = {}) => {
  const body = Buffer.isBuffer(payload) ? payload : otlpBytes(signal, payload)
  return http('POST', `/v1/${signal}`, { key, body: gzip ? gzipSync(body) : body, headers: { 'Content-Type': 'application/x-protobuf', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}), ...headers } })
}
/** `{ rejected, message }` of an export answer, whichever encoding it is in; zeroes when it has no partial success. */
export function partial(res) {
  if (/json/.test(res.headers.get('content-type') ?? '')) {
    const p = res.json?.partialSuccess ?? {}
    return { rejected: Number(p.rejectedDataPoints ?? p.rejectedSpans ?? p.rejectedLogRecords ?? 0), message: p.errorMessage ?? '' }
  }
  const p = readPb(res.bytes).find(([f]) => f === 1)
  if (!p) return { rejected: 0, message: '' }
  const inner = Object.fromEntries(readPb(p[2]).map(([f, , v]) => [f, v]))
  return { rejected: Number(inner[1] ?? 0n), message: inner[2]?.toString() ?? '' }
}
/** `{ code, message }` of the `google.rpc.Status` an OTLP error carries. */
export function rpcStatus(res) {
  if (/json/.test(res.headers.get('content-type') ?? '')) return { code: res.json?.code, message: res.json?.message ?? '' }
  const f = Object.fromEntries(readPb(res.bytes).map(([n, , v]) => [n, v]))
  return { code: f[1] === undefined ? undefined : Number(f[1]), message: f[2]?.toString() ?? '' }
}

/** A metrics export of one resource and scope. */
export const metricsOf = (resource, metrics, scope) => ({ resourceMetrics: [{ resource: { attributes: resource }, scopeMetrics: [{ ...(scope ? { scope } : {}), metrics }] }] })
export const tracesOf = (resource, spans, scope) => ({ resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ ...(scope ? { scope } : {}), spans }] }] })
export const logsOf = (resource, logRecords, scope) => ({ resourceLogs: [{ resource: { attributes: resource }, scopeLogs: [{ ...(scope ? { scope } : {}), logRecords }] }] })

// ───────────────────────── Loki push as protobuf ─────────────────────────

/** `streams`: `[{ labels: '{a="b"}', entries: [{ ns, line, metadata: { name: value } }] }]`, as Promtail and Alloy send it. */
export const lokiProto = (key, streams, { headers = {} } = {}) => {
  const body = pb.join(
    streams.map(({ labels, entries }) =>
      pb.bytes(
        1,
        pb.join(
          pb.bytes(1, labels),
          entries.map(({ ns, line, metadata: md = {} }) =>
            pb.bytes(2, pb.join(pb.bytes(1, pb.join(pb.varint(1, BigInt(ns) / 1_000_000_000n), pb.varint(2, BigInt(ns) % 1_000_000_000n))), pb.bytes(2, line), Object.entries(md).map(([k, v]) => pb.bytes(3, pb.join(pb.bytes(1, k), pb.bytes(2, v)))))),
          ),
        ),
      ),
    ),
  )
  return http('POST', '/loki/api/v1/push', { key, body: snappy(body), headers: { 'Content-Type': 'application/x-protobuf', ...headers } })
}
/** Loki push as gzipped JSON. */
export const lokiGzip = (key, streams, headers = {}) =>
  http('POST', '/loki/api/v1/push', { key, body: gzipSync(JSON.stringify({ streams })), headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', ...headers } })

// ───────────────────────── readers ─────────────────────────

/** The raw samples of a selector over the last `window`: `[{ labels, samples: [[ms, 'value'], …] }]`, in series order. */
export async function samplesOf(key, selector, window = '15m') {
  const { result } = await prom.query(key, `${selector}[${window}]`)
  return result
    .map(({ metric, values }) => ({ labels: metric, samples: values.map(([t, v]) => [Math.round(t * 1000), v]) }))
    .sort((a, b) => (JSON.stringify(a.labels) < JSON.stringify(b.labels) ? -1 : 1))
}
/** The log entries of a selector: `[{ labels, ns, line }]`, oldest first. Structured metadata is in `labels`, as Loki returns it. */
export async function linesOf(key, query, { start, end, limit = 1000 } = {}) {
  const { result } = await loki.range(key, query, { start: start ?? `${BigInt(Date.now() - 3_600_000) * 1_000_000n}`, end: end ?? `${BigInt(Date.now() + 600_000) * 1_000_000n}`, limit, direction: 'forward' })
  return result.flatMap(({ stream, values }) => values.map(([ns, line]) => ({ labels: stream, ns, line }))).sort((a, b) => (BigInt(a.ns) < BigInt(b.ns) ? -1 : BigInt(a.ns) > BigInt(b.ns) ? 1 : a.line < b.line ? -1 : 1))
}

const KIND = ['SPAN_KIND_UNSPECIFIED', 'SPAN_KIND_INTERNAL', 'SPAN_KIND_SERVER', 'SPAN_KIND_CLIENT', 'SPAN_KIND_PRODUCER', 'SPAN_KIND_CONSUMER']
const CODE = ['STATUS_CODE_UNSET', 'STATUS_CODE_OK', 'STATUS_CODE_ERROR']
const named = (names, v) => (typeof v === 'string' ? v : names[v ?? 0])
const id = (v) => (!v ? '' : /^([0-9a-f]{16}|[0-9a-f]{32})$/.test(v) ? v : Buffer.from(v, 'base64').toString('hex'))
const plain = (v) => {
  const [type, x] = Object.entries(v ?? {})[0] ?? ['none', null]
  return [type, type === 'arrayValue' ? (x.values ?? []).map(plain) : type === 'kvlistValue' ? plainAttrs(x.values) : type === 'intValue' ? String(x) : x]
}
const plainAttrs = (list) => Object.fromEntries((list ?? []).map(({ key, value }) => [key, plain(value)]).sort(([a], [b]) => (a < b ? -1 : 1)))
/**
 * The spans of an export request in its JSON shape, or of a trace as Tempo's API returns it (ids in
 * base64, names instead of numbers, absent instead of empty), in one form and one order: what was
 * sent and what came back can be compared whole.
 */
export function spansOf(trace) {
  const out = []
  for (const { resource, scopeSpans } of trace.batches ?? trace.resourceSpans ?? []) {
    for (const { scope, spans } of scopeSpans ?? []) {
      for (const s of spans ?? []) {
        out.push({
          traceId: id(s.traceId), spanId: id(s.spanId), parentSpanId: id(s.parentSpanId), name: s.name ?? '', kind: named(KIND, s.kind), start: String(s.startTimeUnixNano), end: String(s.endTimeUnixNano),
          traceState: s.traceState ?? '', flags: s.flags ?? 0, status: [named(CODE, s.status?.code), s.status?.message ?? ''], attributes: plainAttrs(s.attributes), dropped: [s.droppedAttributesCount ?? 0, s.droppedEventsCount ?? 0, s.droppedLinksCount ?? 0],
          events: (s.events ?? []).map((e) => [String(e.timeUnixNano), e.name ?? '', plainAttrs(e.attributes)]), links: (s.links ?? []).map((l) => [id(l.traceId), id(l.spanId), l.traceState ?? '', plainAttrs(l.attributes)]),
          resource: plainAttrs(resource?.attributes), scope: [scope?.name ?? '', scope?.version ?? '', plainAttrs(scope?.attributes)],
        })
      }
    }
  }
  return out.sort((a, b) => (a.start + a.spanId < b.start + b.spanId ? -1 : 1))
}
