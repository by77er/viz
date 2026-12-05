/**
 * A trace as protobuf, for trace by ID asked with `Accept: application/protobuf` (D81; S17: Grafana
 * 12.3's Tempo data source asks `/api/v2/traces/<id>` this way, then `/api/traces/<id>`, and cannot
 * read JSON there). Encoded from the OTLP JSON the engine wrote (`trace_json`: Tempo's mapping,
 * resource spans as `batches`, ids in base64, enums by name, 64-bit integers as strings).
 *
 * Wire format, clean-room (CLEANROOM.md): OTLP's `opentelemetry/proto/trace/v1/trace.proto` and
 * `common/v1/common.proto` (Apache-2.0) for `ResourceSpans` and below; Tempo's API documentation
 * for "protobuf when `Accept: application/protobuf`"; v1 is a message whose field 1 repeats
 * `ResourceSpans` (the same bytes as OTLP's `TracesData`), v2 a message whose field 1 is that v1
 * message (checked black-box: Grafana 12.3 renders both, S17).
 */

type Json = Record<string, unknown>

class W {
  private parts: Uint8Array[] = []
  private n = 0
  private push(b: Uint8Array): void {
    this.parts.push(b)
    this.n += b.length
  }
  private varint(v: bigint): void {
    // Negative int64: two's complement over 64 bits, ten bytes.
    let x = v < 0n ? v + (1n << 64n) : v
    const out: number[] = []
    while (x >= 0x80n) {
      out.push(Number(x & 0x7fn) | 0x80)
      x >>= 7n
    }
    out.push(Number(x))
    this.push(Uint8Array.from(out))
  }
  private key(field: number, wire: number): void {
    this.varint(BigInt((field << 3) | wire))
  }
  uint(field: number, v: number | bigint | undefined): void {
    if (v === undefined) return
    const b = BigInt(v)
    if (b === 0n) return
    this.key(field, 0)
    this.varint(b)
  }
  int(field: number, v: bigint): void {
    this.key(field, 0)
    this.varint(v)
  }
  bool(field: number, v: boolean): void {
    this.key(field, 0)
    this.varint(v ? 1n : 0n)
  }
  fixed64(field: number, v: bigint): void {
    if (v === 0n) return
    const b = new Uint8Array(8)
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, v), true)
    this.key(field, 1)
    this.push(b)
  }
  fixed32(field: number, v: number): void {
    if (!v) return
    const b = new Uint8Array(4)
    new DataView(b.buffer).setUint32(0, v >>> 0, true)
    this.key(field, 5)
    this.push(b)
  }
  double(field: number, v: number): void {
    const b = new Uint8Array(8)
    new DataView(b.buffer).setFloat64(0, v, true)
    this.key(field, 1)
    this.push(b)
  }
  bytes(field: number, b: Uint8Array, always = false): void {
    if (b.length === 0 && !always) return
    this.key(field, 2)
    this.varint(BigInt(b.length))
    this.push(b)
  }
  str(field: number, s: unknown, always = false): void {
    if (typeof s !== 'string') return
    this.bytes(field, new TextEncoder().encode(s), always)
  }
  msg(field: number, build: (w: W) => void): void {
    const w = new W()
    build(w)
    this.bytes(field, w.done(), true)
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.n)
    let at = 0
    for (const p of this.parts) {
      out.set(p, at)
      at += p.length
    }
    return out
  }
}

const b64 = (s: unknown): Uint8Array => (typeof s === 'string' && s !== '' ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) : new Uint8Array(0))
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : [])
const big = (v: unknown): bigint => (typeof v === 'string' || typeof v === 'number' ? BigInt(v) : 0n)
const SPAN_KINDS = ['SPAN_KIND_UNSPECIFIED', 'SPAN_KIND_INTERNAL', 'SPAN_KIND_SERVER', 'SPAN_KIND_CLIENT', 'SPAN_KIND_PRODUCER', 'SPAN_KIND_CONSUMER']
const STATUS_CODES = ['STATUS_CODE_UNSET', 'STATUS_CODE_OK', 'STATUS_CODE_ERROR']
const enumOf = (names: string[], v: unknown): number => (typeof v === 'number' ? v : Math.max(0, names.indexOf(String(v ?? ''))))

/** `AnyValue`: string 1, bool 2, int 3, double 4, array 5, kvlist 6, bytes 7. */
function anyValue(w: W, v: Json): void {
  if ('stringValue' in v) w.str(1, v.stringValue, true)
  else if ('boolValue' in v) w.bool(2, v.boolValue === true)
  // A member of a oneof is written even at its default value.
  else if ('intValue' in v) w.int(3, big(v.intValue))
  else if ('doubleValue' in v) {
    const d = v.doubleValue
    w.double(4, d === 'NaN' ? NaN : d === 'Infinity' ? Infinity : d === '-Infinity' ? -Infinity : Number(d))
  } else if ('arrayValue' in v) w.msg(5, (a) => list((v.arrayValue as Json)?.values).forEach((x) => a.msg(1, (y) => anyValue(y, x))))
  else if ('kvlistValue' in v) w.msg(6, (a) => keyValues(a, 1, (v.kvlistValue as Json)?.values))
  else if ('bytesValue' in v) w.bytes(7, b64(v.bytesValue), true)
}

/** Repeated `KeyValue` (key 1, value 2) in field `field`. */
function keyValues(w: W, field: number, attrs: unknown): void {
  for (const kv of list(attrs)) {
    w.msg(field, (m) => {
      m.str(1, kv.key, true)
      if (kv.value && typeof kv.value === 'object') m.msg(2, (a) => anyValue(a, kv.value as Json))
    })
  }
}

function span(w: W, s: Json): void {
  w.bytes(1, b64(s.traceId))
  w.bytes(2, b64(s.spanId))
  w.str(3, s.traceState)
  w.bytes(4, b64(s.parentSpanId))
  w.str(5, s.name)
  w.uint(6, enumOf(SPAN_KINDS, s.kind))
  w.fixed64(7, big(s.startTimeUnixNano))
  w.fixed64(8, big(s.endTimeUnixNano))
  keyValues(w, 9, s.attributes)
  w.uint(10, Number(s.droppedAttributesCount ?? 0))
  for (const e of list(s.events)) {
    w.msg(11, (m) => {
      m.fixed64(1, big(e.timeUnixNano))
      m.str(2, e.name)
      keyValues(m, 3, e.attributes)
      m.uint(4, Number(e.droppedAttributesCount ?? 0))
    })
  }
  w.uint(12, Number(s.droppedEventsCount ?? 0))
  for (const l of list(s.links)) {
    w.msg(13, (m) => {
      m.bytes(1, b64(l.traceId))
      m.bytes(2, b64(l.spanId))
      m.str(3, l.traceState)
      keyValues(m, 4, l.attributes)
      m.uint(5, Number(l.droppedAttributesCount ?? 0))
      m.fixed32(6, Number(l.flags ?? 0))
    })
  }
  w.uint(14, Number(s.droppedLinksCount ?? 0))
  const st = (s.status ?? {}) as Json
  w.msg(15, (m) => {
    m.str(2, st.message)
    m.uint(3, enumOf(STATUS_CODES, st.code))
  })
  w.fixed32(16, Number(s.flags ?? 0))
}

/** v1's message: field 1 repeats `ResourceSpans` (resource 1, scope_spans 2). */
function v1(batches: unknown): Uint8Array {
  const w = new W()
  for (const rs of list(batches)) {
    w.msg(1, (r) => {
      const res = (rs.resource ?? {}) as Json
      r.msg(1, (m) => {
        keyValues(m, 1, res.attributes)
        m.uint(2, Number(res.droppedAttributesCount ?? 0))
      })
      for (const ss of list(rs.scopeSpans)) {
        r.msg(2, (m) => {
          const sc = (ss.scope ?? {}) as Json
          m.msg(1, (x) => {
            x.str(1, sc.name)
            x.str(2, sc.version)
            keyValues(x, 3, sc.attributes)
          })
          for (const s of list(ss.spans)) m.msg(2, (x) => span(x, s))
        })
      }
    })
  }
  return w.done()
}

/** The trace by ID body as protobuf: v1 `{"batches":…}`, v2 `{"trace":{"batches":…}}` (field 1 holding v1's message). */
export function traceProto(json: string, version: 1 | 2): Uint8Array {
  const o = JSON.parse(json) as Json
  if (version === 1) return v1(o.batches)
  const w = new W()
  w.bytes(1, v1(((o.trace ?? {}) as Json).batches), true)
  return w.done()
}

/** Whether a request asks for protobuf (Tempo: `Accept: application/protobuf`). */
export const wantsProtobuf = (accept: string | null): boolean =>
  (accept ?? '').split(',').some((t) => {
    const [type, ...params] = t.split(';').map((x) => x.trim())
    // `q=0` means "not acceptable" (RFC 9110 §12.4.2; review of D81 n-1).
    return type!.toLowerCase() === 'application/protobuf' && !params.some((p) => /^q\s*=\s*0(\.0{0,3})?$/i.test(p))
  })
