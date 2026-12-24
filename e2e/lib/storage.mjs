// Helpers of the storage suites: data whose every value can be computed again, senders that do what
// the documentation tells a sender to do, and a way to get rows out of the buffer and into files
// within seconds instead of after the buffer's ten minutes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { eventually, http, lokiPush, ns, ok, otlp, redact, remoteWrite, sleep } from './viz.mjs'

const digest = (s) => createHash('sha256').update(s).digest()

/** A double in (-1e6, 1e6) with 53 random bits: a function of `key` alone, so what was sent can be recomputed. */
export function valueOf(key) {
  const h = digest(key)
  return (((h.readUInt32BE(0) >>> 5) * 67108864 + (h.readUInt32BE(4) >>> 6)) / 9007199254740992) * 2e6 - 1e6
}
/** Hex digits that are a function of `key`: trace and span ids, words in a line. */
export const hexOf = (key, digits) => digest(key).toString('hex').slice(0, digits)

/** A sample value as the Prometheus API writes it. */
export const parseValue = (s) => (s === 'NaN' ? NaN : s === '+Inf' ? Infinity : s === '-Inf' ? -Infinity : Number(s))

/**
 * Sends until the request is accepted. 429 and 503 store nothing and are sent again whole after
 * Retry-After (docs/ingest, "Answers and retries"); anything else must be one of `statuses`.
 */
export async function deliver(send, ...statuses) {
  for (let attempt = 1; ; attempt++) {
    const res = await send()
    if (![429, 503].includes(res.status) || attempt >= 20) return ok(res, ...statuses)
    await sleep(1_000 * Math.min(30, Math.max(1, Number(res.headers.get('retry-after') ?? 1))))
  }
}

/**
 * A read, sent again on 429 and 503 (docs/query, "Errors"), and what it was computed from: files, or
 * batches still in the buffer. The headers are documented as "for understanding a query, not a
 * contract"; if they are renamed, the tests that wait for a flush say so instead of passing.
 */
export async function read(path, key, query) {
  for (let attempt = 1; ; attempt++) {
    const res = await http('GET', path, { key, query, headers: { Accept: 'application/json' } })
    if ([429, 503].includes(res.status) && attempt < 10) {
      await sleep(1_000 * Math.max(1, Number(res.headers.get('retry-after') ?? 1)))
      continue
    }
    ok(res, 200)
    const count = (name) => {
      const v = res.headers.get(name)
      if (v === null || !/^\d+$/.test(v)) throw new Error(redact(`${res.what}: no count in ${name} (${v}): cannot tell files from buffer`))
      return Number(v)
    }
    return { json: res.json, files: count('x-viz-files-read'), buffered: count('x-viz-tail-batches') }
  }
}

/** Every stored sample of a selector in the `hours` before `at` (ms): `Map(label → Map(ms → value))`, and where they were read. */
export async function samplesOf(key, selector, label, { at, hours = 2 }) {
  const { json, files, buffered } = await read('/api/v1/query', key, { query: `${selector}[${hours}h]`, time: at / 1000 })
  const series = new Map()
  let rows = 0
  for (const s of json.data.result) {
    const m = new Map()
    for (const [t, v] of s.values) {
      m.set(Math.round(t * 1000), parseValue(v))
      rows++
    }
    series.set(s.metric[label], m)
  }
  return { series, rows, files, buffered }
}

/** Every log entry of a selector in [start, end) (ns, as text), page by page: `[{ labels, ts, line }]`. */
export async function entriesOf(key, selector, start, end) {
  const seen = new Map()
  let from = BigInt(start)
  let files = 0
  let buffered = 0
  for (;;) {
    const r = await read('/loki/api/v1/query_range', key, { query: selector, start: String(from), end: String(end), limit: 5000, direction: 'forward' })
    files = r.files
    buffered = r.buffered
    let n = 0
    let last = from
    for (const s of r.json.data.result) {
      for (const [ts, line] of s.values) {
        n++
        seen.set(`${JSON.stringify(Object.entries(s.stream).sort())} ${ts} ${line}`, { labels: s.stream, ts, line })
        if (BigInt(ts) > last) last = BigInt(ts)
      }
    }
    if (n < 5000) return { entries: [...seen.values()], files, buffered }
    if (last === from) throw new Error(`more than 5,000 entries at one timestamp of ${selector}`)
    from = last
  }
}

/** The spans of a trace as `Map(span id → { service, name, start, end, attrs, events, links, status })`. */
export async function traceOf(key, id) {
  const { json, files, buffered } = await read(`/api/traces/${id}`, key)
  const spans = new Map()
  let rows = 0
  for (const b of json.batches ?? json.resourceSpans ?? []) {
    const service = b.resource?.attributes?.find((a) => a.key === 'service.name')?.value?.stringValue
    for (const ss of b.scopeSpans ?? []) {
      for (const s of ss.spans) {
        rows++
        spans.set(Buffer.from(s.spanId, 'base64').toString('hex'), {
          service,
          name: s.name,
          start: String(s.startTimeUnixNano),
          end: String(s.endTimeUnixNano),
          attrs: Object.fromEntries((s.attributes ?? []).map((a) => [a.key, String(Object.values(a.value)[0])])),
          events: s.events?.length ?? 0,
          links: s.links?.length ?? 0,
          error: s.status?.code === 'STATUS_CODE_ERROR' || s.status?.code === 2,
        })
      }
    }
  }
  return { spans, rows, files, buffered }
}

// ───────────────────────── out of the buffer ─────────────────────────
//
// A tenant's rows wait in one of its (two) buffers per signal until 4 MB have gathered there or the
// oldest is ten minutes old; then they are written to files. These send 5 MB beside a test's rows, so
// that what was sent before is written now. Which buffer a row waits in follows from its sender
// (contracts/BATCH.md, "Routing": `job` and `instance`, for OTLP the service's name), so the filling
// comes from the same senders as the rows it is to push out.

/**
 * A time `hours[0]` to `hours[1]` hours back around which nothing waits in the buffer, as `look(t)`
 * (a read around `t`) sees it. For logs and spans a buffered request counts for every query whose
 * time range it touches, so only there does "nothing buffered" speak of a test's own rows. A request
 * that spans the day hides them all until it is written to files, ten minutes at most.
 */
export async function quietTime(what, look, hours = [8, 12]) {
  const { value } = await eventually(`an hour in which no ${what} wait in the buffer`, async () => {
    for (let h = hours[0]; h <= hours[1]; h++) {
      const t = Date.now() - h * 3_600_000
      if ((await look(t)).buffered === 0) return t
    }
  }, { within: 11 * 60_000, every: 15_000 })
  return value
}

/** 64 series of 11,000 samples over the last 55 minutes, from a sender without `job` and `instance`. */
export async function fillMetrics(key, run, round) {
  const t0 = Date.now() - 55 * 60_000
  for (let part = 0; part < 2; part++) {
    const series = Array.from({ length: 32 }, (_, i) => ({
      labels: { __name__: 'e2e_sto_fill', run, round: String(round), n: String(part * 32 + i) },
      samples: Array.from({ length: 11_000 }, (_, j) => [t0 + j * 300, j]),
    }))
    await deliver(() => remoteWrite(key, series), 204)
  }
}

/** 32 streams of 300 lines of 1,000 bytes, all in the last minute, from a sender without `job` and `instance`. */
export async function fillLogs(key, run, round) {
  const t0 = BigInt(ns(Date.now() - 60_000))
  for (let part = 0; part < 2; part++) {
    const streams = Array.from({ length: 16 }, (_, i) => ({
      stream: { service_name: 'e2e-sto-fill', run, round: String(round), n: String(part * 16 + i) },
      values: Array.from({ length: 300 }, (_, j) => [String(t0 + BigInt(j) * 1_000_000n), `${j} ${hexOf(`${run}${round}${i}${j}`, 64).repeat(16)}`.slice(0, 1_000)]),
    }))
    await deliver(() => lokiPush(key, streams), 204)
  }
}

/** From each of `services`, 5,000 spans with 1,000 bytes of attributes, all in the last minute. */
export async function fillTraces(key, run, round, services) {
  const t0 = BigInt(ns(Date.now() - 60_000))
  for (const service of services) {
    const spans = Array.from({ length: 5_000 }, (_, i) => {
      const id = `${run}/${round}/${service}/${i}`
      const start = t0 + BigInt(i) * 1_000_000n
      return { traceId: hexOf(id, 32), spanId: hexOf(`${id}s`, 16), name: 'fill', kind: 1, startTimeUnixNano: String(start), endTimeUnixNano: String(start + 1_000n), attributes: [{ key: 'pad', value: { stringValue: hexOf(`${id}p`, 64).repeat(16).slice(0, 1_000) } }] }
    })
    await deliver(() => otlp(key, 'traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] }, scopeSpans: [{ spans }] }] }, { gzip: true }), 200)
  }
}

/** `look`, failing on the first answer that does not hold exactly `want`: rows on their way from the buffer to a file are never missed and never counted twice. */
export const always = (look, count, want) => async () => {
  const got = await look()
  assert.equal(count(got), want, `an answer while rows moved to files (${got.buffered} batches buffered, ${got.files} files read)`)
  return got
}

/**
 * Fills the buffers until `look` answers from files alone (`buffered` 0, `files` at least 1), and
 * resolves to that answer: at most four rounds, each with 25 s for the write to files that follows.
 */
export async function intoFiles(what, fill, look) {
  let last
  for (let round = 1; round <= 4; round++) {
    await fill(round)
    const until = Date.now() + 25_000
    while (Date.now() < until) {
      last = await look()
      if (last.buffered === 0 && last.files > 0) return last
      await sleep(400)
    }
  }
  throw new Error(`${what}: still in the buffer after four rounds of filling it (${last.buffered} batches buffered, ${last.files} files read)`)
}
