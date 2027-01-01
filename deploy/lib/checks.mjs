// What the smoke test (deploy/smoke.mjs) asks of a viz with a key: whether what is written is kept and comes back, and
// whether the parts answer that a person, an agent or a rule needs. All of it over the public address, as they would.
//
// Every check answers `{ name, ok, said, ms }`: `ok` is true, false, or null when it was not made, and `said` is one line for
// a person, with what was seen. They run side by side, each within its own time, and a failure of one hides nothing about the
// others. Everything written carries the run's own id, so that two smoke tests at once, or yesterday's, cannot answer for this
// one.
//
//   metrics   9 samples by Remote Write; PromQL gives back exactly those
//   logs      3 log records by OTLP; LogQL gives back exactly those lines
//   traces    a trace of 3 spans by OTLP; it comes back whole by its id, and TraceQL finds it, and only it
//   storage   4.5 MB of log lines, more than an ingest shard keeps to itself: they must be flushed to R2, listed by the
//             ledger and read back from the file. A viz that acknowledges and never stores passes every check but this one
//   control   whoami knows the key and its scopes
//   agents    the tool `query` of /mcp computes something
//   rules     with a key that may write rules (monitors:write): a recording rule made for this run is evaluated, and its
//             result comes back as a sample. With one that may only read them: the tenant's own watchdog is evaluated again
import { randomBytes } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { instantQuery, remoteWrite } from './prw.mjs'

const UA = 'viz-deploy-smoke/1'
const SECOND = 1_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** How long each check may take. A viz that works needs a few seconds for each; the rest is for a deploy that has just ended. */
export const WITHIN_MS = { control: 60 * SECOND, metrics: 60 * SECOND, logs: 60 * SECOND, traces: 60 * SECOND, storage: 90 * SECOND, agents: 60 * SECOND, rules: 90 * SECOND }

/** Rule groups of a smoke test that did not live to delete its own are deleted by the next one after this long. */
const GROUP_LEFT_MS = 15 * 60 * SECOND
const GROUP = /^viz-deploy-(\d{10})-[a-z0-9]+$/

/** A key never belongs in a log, whoever put it into an answer. */
const redact = (s) => String(s).replace(/viz_[A-Za-z0-9]{1,64}_[A-Za-z0-9_-]{8,}/g, 'viz_…')

/** What an answer was, for a person: `503 {"error":"…"}`, or why there was none. */
const answered = (r) => `${r.status === 0 ? 'no answer' : r.status} ${redact(r.text).replace(/\s+/g, ' ').trim().slice(0, 200)}`.trim()

/** One request with the key. Never throws: `status` 0 is no answer. */
function asker(base, key, timeoutMs = 20 * SECOND) {
  return async (method, path, { query = {}, headers = {}, json, body } = {}) => {
    const url = new URL(`${base}${path}`)
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v))
    try {
      const res = await fetch(url, {
        method,
        redirect: 'manual',
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': UA, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: json === undefined ? body : JSON.stringify(json),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await res.text()
      let parsed = null
      try {
        parsed = JSON.parse(text)
      } catch {}
      return { status: res.status, headers: res.headers, text, json: parsed }
    } catch (e) {
      return { status: 0, headers: new Headers(), text: e.name === 'TimeoutError' ? `within ${timeoutMs / SECOND} s` : (e.cause?.code ?? e.message), json: null }
    }
  }
}

/**
 * Calls `attempt` until it gives something other than text (text says what is still wrong) or `deadline` has passed. A location
 * may still run the version before for some seconds, so every wrong answer is asked for again.
 */
async function until(deadline, everyMs, attempt) {
  const start = Date.now()
  for (;;) {
    const got = await attempt()
    if (typeof got !== 'string') return { ok: true, got, ms: Date.now() - start }
    if (Date.now() + everyMs > deadline) return { ok: false, last: got, ms: Date.now() - start }
    await sleep(everyMs)
  }
}

const seconds = (ms) => `${(ms / SECOND).toFixed(1)} s`
const nanos = (ms) => `${BigInt(Math.round(ms)) * 1_000_000n}`
const attrs = (o) => Object.entries(o).map(([key, stringValue]) => ({ key, value: { stringValue } }))
/** Trace ids come back with or without their leading zeros. */
const traceId = (id) => String(id).toLowerCase().replace(/^0+/, '')

const passed = (name, said, ms, more = {}) => ({ name, ok: true, said, ms, ...more })
const failed = (name, said, ms, more = {}) => ({ name, ok: false, said, ms, ...more })
const notMade = (name, said) => ({ name, ok: null, said, ms: 0 })

// ─────────────────────────────── metrics ───────────────────────────────

export async function checkMetrics({ base, key, run, within = WITHIN_MS, tick = SECOND }) {
  const start = Date.now()
  const deadline = start + within.metrics
  const series = [0, 1, 2].map((i) => ({
    labels: { __name__: 'viz_smoke_samples', run, series: String(i), job: 'viz-smoke', instance: `smoke-${i}` },
    samples: [start - 2000, start - 1000, start].map((t, k) => [t, i * 10 + k + 0.5]),
  }))
  const w = await until(deadline, tick, async () => {
    const r = await remoteWrite(base, key, series)
    return r.status === 204 || r.status === 200 ? r : answered({ status: r.status, text: r.text || r.error || '' })
  })
  if (!w.ok) return failed('metrics', `Remote Write was not accepted: ${w.last}`, w.ms)
  const writtenAt = Date.now()
  const want = new Set(series.flatMap((s) => s.samples.map(([t, v]) => `${s.labels.series}@${t}=${v}`)))
  const r = await until(deadline, tick, async () => {
    const q = await instantQuery(base, key, `viz_smoke_samples{run="${run}"}[5m]`, (Date.now() + 1000) / 1000)
    if (q.status !== 200 || q.body?.status !== 'success') return `PromQL answered ${answered({ status: q.status, text: q.body === null ? (q.error ?? '') : JSON.stringify(q.body) })}`
    const got = new Set()
    for (const x of q.body.data?.result ?? []) for (const [t, v] of x.values ?? []) got.add(`${x.metric.series}@${Math.round(t * 1000)}=${Number(v)}`)
    const right = [...want].filter((x) => got.has(x)).length
    return right === want.size && got.size === want.size ? true : `PromQL returned ${right} of the ${want.size} samples written${got.size > right ? `, and ${got.size - right} that were not` : ''}`
  })
  const more = { samples: want.size, writeStatus: w.got.status, writeMs: Math.round(w.got.ms), visibleAfterMs: Date.now() - writtenAt }
  if (!r.ok) return failed('metrics', `${want.size} samples were accepted (${w.got.status}), and ${seconds(more.visibleAfterMs)} later ${r.last}`, Date.now() - start, more)
  return passed('metrics', `${want.size} samples written, and returned by PromQL ${seconds(more.visibleAfterMs)} later`, Date.now() - start, more)
}

// ─────────────────────────────── logs ───────────────────────────────

/** Sends an OTLP body until it is taken. Resolves to `until`'s answer; a 404 ends it at once when `mayBeOff`. */
const push = (ask, deadline, tick, path, json, { gzip = false, mayBeOff = false } = {}) => {
  const body = gzip ? gzipSync(JSON.stringify(json)) : JSON.stringify(json)
  const headers = { 'Content-Type': 'application/json', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) }
  return until(deadline, tick, async () => {
    const r = await ask('POST', path, { headers, body })
    if (r.status === 404 && mayBeOff) return { off: true }
    if (r.status !== 200) return `${path} answered ${answered(r)}`
    const p = r.json?.partialSuccess ?? {}
    const lost = Number(p.rejectedLogRecords ?? p.rejectedSpans ?? 0)
    return lost > 0 ? `${path} refused ${lost} of what was sent: ${redact(p.errorMessage ?? '')}` : { off: false }
  })
}

const logsBody = (service, records) => ({ resourceLogs: [{ resource: { attributes: attrs({ 'service.name': service }) }, scopeLogs: [{ logRecords: records }] }] })

/** The Loki API's error answers are text; its answers are Prometheus' envelope. */
const lokiData = (r) => (r.status === 200 && r.json?.status === 'success' ? r.json.data : null)

export async function checkLogs({ ask, run, mayBeOff = false, within = WITHIN_MS, tick = SECOND }) {
  const start = Date.now()
  const deadline = start + within.logs
  const lines = ['INFO', 'WARN', 'ERROR'].map((severityText, i) => ({ timeUnixNano: nanos(start - 3000 + i * 1000), severityText, body: { stringValue: `viz smoke test ${run} line ${i + 1} of 3` } }))
  const want = lines.map((l) => l.body.stringValue)
  const w = await push(ask, deadline, tick, '/v1/logs', logsBody('viz-smoke', lines), { mayBeOff })
  if (!w.ok) return failed('logs', w.last, w.ms)
  if (w.got.off) return notMade('logs', 'this release takes no logs (404)')
  const writtenAt = Date.now()
  const r = await until(deadline, tick, async () => {
    const q = await ask('GET', '/loki/api/v1/query_range', { query: { query: `{service_name="viz-smoke"} |= "${run}"`, start: nanos(start - 60_000), end: nanos(Date.now() + 1000), limit: 20, direction: 'forward' } })
    const data = lokiData(q)
    if (!data) return `LogQL answered ${answered(q)}`
    const got = (data.result ?? []).flatMap((s) => (s.values ?? []).map(([, line]) => line)).sort()
    return JSON.stringify(got) === JSON.stringify([...want].sort()) ? true : `LogQL returned ${got.length} lines, ${want.filter((l) => got.includes(l)).length} of them of the ${want.length} written`
  })
  if (!r.ok) return failed('logs', `${want.length} records were accepted, and ${seconds(Date.now() - writtenAt)} later ${r.last}`, Date.now() - start)
  return passed('logs', `${want.length} records written, and returned by LogQL ${seconds(Date.now() - writtenAt)} later`, Date.now() - start)
}

// ─────────────────────────────── traces ───────────────────────────────

export async function checkTraces({ ask, run, mayBeOff = false, within = WITHIN_MS, tick = SECOND }) {
  const start = Date.now()
  const deadline = start + within.traces
  const id = randomBytes(16).toString('hex')
  const ids = [0, 1, 2].map(() => randomBytes(8).toString('hex'))
  const at = start - 3000
  const span = (i, name, from, ms) => ({ traceId: id, spanId: ids[i], ...(i ? { parentSpanId: ids[0] } : {}), name, kind: i ? 1 : 2, startTimeUnixNano: nanos(at + from), endTimeUnixNano: nanos(at + from + ms), attributes: attrs({ 'viz.smoke.run': run }) })
  const spans = [span(0, 'GET /smoke', 0, 300), span(1, 'smoke read', 20, 80), span(2, 'smoke write', 120, 150)]
  const w = await push(ask, deadline, tick, '/v1/traces', { resourceSpans: [{ resource: { attributes: attrs({ 'service.name': 'viz-smoke' }) }, scopeSpans: [{ spans }] }] }, { mayBeOff })
  if (!w.ok) return failed('traces', w.last, w.ms)
  if (w.got.off) return notMade('traces', 'this release takes no traces (404)')
  const writtenAt = Date.now()
  const r = await until(deadline, tick, async () => {
    const t = await ask('GET', `/api/traces/${id}`, { headers: { Accept: 'application/json' } })
    if (t.status !== 200 || !t.json) return `the trace, asked for by its id, answered ${answered(t)}`
    const parts = t.json.batches ?? t.json.trace?.resourceSpans ?? t.json.resourceSpans ?? []
    const names = parts.flatMap((b) => (b.scopeSpans ?? []).flatMap((s) => (s.spans ?? []).map((x) => x.name))).sort()
    if (JSON.stringify(names) !== JSON.stringify(spans.map((s) => s.name).sort())) return `the trace came back with the spans ${JSON.stringify(names)}`
    const q = await ask('GET', '/api/search', { query: { q: `{ resource.service.name = "viz-smoke" && span.viz.smoke.run = "${run}" && name = "smoke write" }`, start: Math.floor(at / 1000) - 60, end: Math.ceil(Date.now() / 1000) + 1, limit: 5 } })
    if (q.status !== 200 || !Array.isArray(q.json?.traces)) return `TraceQL answered ${answered(q)}`
    const found = q.json.traces.map((x) => traceId(x.traceID))
    return found.length === 1 && found[0] === traceId(id) ? true : `TraceQL found ${found.length} traces${found.includes(traceId(id)) ? ', the one written among them' : ', and not the one written'}`
  })
  if (!r.ok) return failed('traces', `a trace of ${spans.length} spans was accepted, and ${seconds(Date.now() - writtenAt)} later ${r.last}`, Date.now() - start)
  return passed('traces', `a trace of ${spans.length} spans written, read back by its id and found by TraceQL ${seconds(Date.now() - writtenAt)} later`, Date.now() - start)
}

// ─────────────────────────────── storage ───────────────────────────────

/** An ingest shard writes what it holds of a tenant to R2 when that reaches 4 MiB (shard/src/shard.ts `sealBytes`), or after ten minutes. */
export const STORAGE_LINES = 4_500
const LINE_BYTES = 1_000
const WORDS = 'checkout payment inventory shipping catalogue session customer latency retry timeout accepted refused queued stored flushed listed'.split(' ')

/** `n` lines of about a kilobyte that differ and still compress: they cross the network in a tenth of their size. */
function storageLines(run, n) {
  const out = []
  for (let i = 0; i < n; i++) {
    let line = `viz smoke test ${run} stored line ${i}:`
    for (let k = i; line.length < LINE_BYTES; k = (k * 7 + 3) % 9973) line += ` ${WORDS[k % WORDS.length]}=${k}`
    out.push(line)
  }
  return out
}

export async function checkStorage({ ask, run, mayBeOff = false, within = WITHIN_MS, tick = SECOND, lines = STORAGE_LINES }) {
  const start = Date.now()
  const deadline = start + within.storage
  // A stream of this run's own, so that all of it goes to one shard, and no other run's file is read for it.
  const service = `viz-smoke-storage-${run}`
  const records = storageLines(run, lines).map((stringValue, i) => ({ timeUnixNano: nanos(start - 10_000 + i), severityText: 'INFO', body: { stringValue } }))
  const w = await push(ask, deadline, tick, '/v1/logs', logsBody(service, records), { gzip: true, mayBeOff })
  if (!w.ok) return failed('storage', w.last, w.ms)
  if (w.got.off) return notMade('storage', 'this release takes no logs (404)')
  const writtenAt = Date.now()
  const r = await until(deadline, 2 * tick, async () => {
    const q = await ask('GET', '/loki/api/v1/query', { query: { query: `sum(count_over_time({service_name="${service}"} |= "${run}" [10m]))`, time: nanos(Date.now() + 1000) } })
    const data = lokiData(q)
    if (!data) return `LogQL answered ${answered(q)}`
    const count = Number(data.result?.[0]?.value?.[1] ?? 0)
    if (count !== lines) return `LogQL counts ${count} of them`
    const files = Number(q.headers.get('X-Viz-Files-Read') ?? 0)
    return files > 0 ? { files } : 'they are still read from the ingest buffer, not from a file: nothing has written them to R2'
  })
  const size = `${((lines * LINE_BYTES) / 1e6).toFixed(1)} MB of log lines`
  if (!r.ok) return failed('storage', `${size} were accepted, and ${seconds(Date.now() - writtenAt)} later ${r.last}`, Date.now() - start)
  return passed('storage', `${size} written, flushed to R2 and read back from ${r.got.files === 1 ? 'one file' : `${r.got.files} files`} ${seconds(Date.now() - writtenAt)} later`, Date.now() - start)
}

// ─────────────────────────────── control, agents ───────────────────────────────

/** What the checks cannot do without. A key that may not read monitors is asked for less (`checkRules`). */
const NEEDED_SCOPES = ['write', 'read']

/**
 * Whether the key can be used at all, asked before anything is deployed, so that a key that expired is not taken for a fault of
 * the release. `{ state, why }`: `works`; `refused` (this viz does not accept the key, or it lacks a scope the checks need);
 * `absent` (no viz answers there yet); `unknown` (it answers, and not that: it is in trouble).
 */
export async function askKey({ base, key, tick = SECOND, tries = 3, when = 'before the deploy' }) {
  const ask = asker(base, key)
  for (let n = 1; ; n++) {
    const w = await ask('GET', '/api/v1/control/whoami')
    if (w.status === 401 || w.status === 403) return { state: 'refused', why: `the key in SMOKE_KEY does not work here (whoami answered it ${w.status} ${when})` }
    if (w.status === 200 && Array.isArray(w.json?.scopes)) {
      const lacks = NEEDED_SCOPES.filter((s) => !w.json.scopes.includes(s))
      return lacks.length ? { state: 'refused', why: `the key in SMOKE_KEY lacks the scope${lacks.length > 1 ? 's' : ''} ${lacks.join(' and ')}` } : { state: 'works', why: null }
    }
    if (w.status === 404 || (w.status === 0 && /^(ENOTFOUND|ECONNREFUSED)$/.test(w.text))) return { state: 'absent', why: 'no viz answers there yet' }
    if (n >= tries) return { state: 'unknown', why: w.status === 200 ? 'whoami answered 200 without a list of scopes' : `whoami answered ${answered(w)}` }
    await sleep(tick)
  }
}

/** Which tenant the key belongs to is not said: the log may be public. */
export async function checkControl({ ask, within = WITHIN_MS, tick = SECOND }) {
  const start = Date.now()
  const r = await until(start + within.control, 2 * tick, async () => {
    const w = await ask('GET', '/api/v1/control/whoami')
    if (w.status !== 200 || !w.json) return `whoami answered ${answered(w)}`
    // Not the answer itself: it may name the tenant.
    if (typeof w.json.tenant !== 'string' || !Array.isArray(w.json.scopes)) return `whoami answered 200 without ${typeof w.json.tenant !== 'string' ? 'a tenant' : 'a list of scopes'}`
    return { scopes: w.json.scopes }
  })
  if (!r.ok) return failed('control', r.last, r.ms)
  return passed('control', `whoami knows the key, with the scopes ${r.got.scopes.join(', ')}`, r.ms, { scopes: r.got.scopes })
}

export async function checkAgents({ ask, within = WITHIN_MS, tick = SECOND }) {
  const start = Date.now()
  const r = await until(start + within.agents, 2 * tick, async () => {
    const a = await ask('POST', '/mcp', {
      headers: { Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
      json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query', arguments: { expr: 'vector(42)', instant: true } } },
    })
    if (a.status !== 200) return `/mcp answered ${answered(a)}`
    let said = a.json
    try {
      said ??= JSON.parse(a.text.split('\n').find((l) => l.startsWith('data:')).slice(5))
    } catch {}
    if (!said?.result) return `/mcp answered no result: ${answered(a)}`
    const text = JSON.stringify(said.result)
    if (said.result.isError === true) return `the tool query failed: ${redact(text).slice(0, 200)}`
    return /\b42\b/.test(text) ? true : `the tool query was asked for 42 and answered ${redact(text).slice(0, 200)}`
  })
  if (!r.ok) return failed('agents', r.last, r.ms)
  return passed('agents', 'the tool query of /mcp computed what it was asked', r.ms)
}

// ─────────────────────────────── rules ───────────────────────────────

const MONITORS = '/api/v1/monitors'
const age = (nowMs, at) => `${Math.max(0, Math.round((nowMs - at) / SECOND))} s ago`

/** `mayWrite`: the key may keep a rule of the check's own while it runs (scope monitors:write); without that it is asked for less. */
export async function checkRules({ ask, base, key, run, mayWrite, within = WITHIN_MS, tick = SECOND }) {
  const start = Date.now()
  const deadline = start + within.rules
  if (!mayWrite) {
    let none = null
    const r = await until(deadline, 5 * tick, async () => {
      const m = await ask('GET', MONITORS)
      if (m.status === 403) return (none = notMade('rules', 'the key lacks the scope monitors:read')) && {}
      if (m.status !== 200 || !m.json) return `the list of monitors answered ${answered(m)}`
      const w = m.json.watchdog
      if (!w) return (none = notMade('rules', 'no rule was ever saved in this tenant, so nothing is evaluated for it')) && {}
      // What the last tick wrote down may be some minutes old after a deploy; the next tick, within a minute, brings it up to date.
      return w.lastEvaluationMs !== null && w.lastEvaluationMs >= start ? { at: w.lastEvaluationMs, now: m.json.nowMs } : `the watchdog was evaluated last ${w.lastEvaluationMs === null ? 'never' : age(m.json.nowMs, w.lastEvaluationMs)}`
    })
    // A ruler that did nothing set no timers: whole again, it goes on when its cron looks for objects without one, at :00, :15, :30 and :45.
    if (!r.ok) return failed('rules', `no rule is evaluated: ${seconds(r.ms)} after the first question ${r.last}. Where a ruler was put back just now, rules go on at the next quarter hour (deploy/RUNNING.md)`, r.ms)
    return none ?? passed('rules', `the tenant's watchdog was evaluated ${age(r.got.now, r.got.at)}, after this check began`, r.ms, { lastEvaluationMs: r.got.at })
  }
  // Groups of smoke tests that were killed: they would be evaluated for good.
  const held = await ask('GET', `${MONITORS}/groups`)
  for (const g of held.json?.groups ?? []) {
    const made = GROUP.exec(g.name ?? '')
    if (made && start - Number(made[1]) * SECOND > GROUP_LEFT_MS) await ask('DELETE', `${MONITORS}/groups/${encodeURIComponent(g.name)}`)
  }
  const name = `viz-deploy-${Math.floor(start / SECOND)}-${run}`
  try {
    const put = await until(deadline, 2 * tick, async () => {
      const p = await ask('PUT', `${MONITORS}/groups/${name}`, { json: { interval: '10s', rules: [{ record: 'viz_smoke_rule', expr: 'vector(1)', labels: { run } }] } })
      return p.status === 200 ? true : `saving a recording rule answered ${answered(p)}`
    })
    if (!put.ok) return failed('rules', put.last, put.ms)
    const savedAt = Date.now()
    const r = await until(deadline, 2 * tick, async () => {
      const q = await instantQuery(base, key, `viz_smoke_rule{run="${run}"}`)
      if (q.status !== 200 || q.body?.status !== 'success') return `PromQL answered ${answered({ status: q.status, text: q.body === null ? (q.error ?? '') : JSON.stringify(q.body) })}`
      return q.body.data?.result?.[0]?.value?.[1] === '1' ? true : 'it has recorded nothing'
    })
    const m = await ask('GET', MONITORS)
    const last = m.json?.lastEvaluationMs ?? null
    const lastSaid = last === null ? 'nothing was ever evaluated for this tenant' : `the last evaluation was ${age(m.json.nowMs, last)}`
    if (!r.ok) return failed('rules', `a recording rule was saved, and ${seconds(Date.now() - savedAt)} later ${r.last}; ${m.status === 200 ? lastSaid : `the list of monitors answered ${answered(m)}`}`, Date.now() - start, { lastEvaluationMs: last })
    return passed('rules', `a recording rule was evaluated, and its result stored, ${seconds(Date.now() - savedAt)} after it was saved; ${lastSaid}`, Date.now() - start, { lastEvaluationMs: last })
  } finally {
    await until(Date.now() + 10 * SECOND, 2 * tick, async () => {
      const d = await ask('DELETE', `${MONITORS}/groups/${name}`)
      return [200, 404].includes(d.status) ? true : answered(d)
    })
  }
}

// ─────────────────────────────── all of them ───────────────────────────────

/**
 * Every check, side by side. `mayBeOff`: a release that does not take logs or traces is not a fault (after a rollback, or with
 * the signal switched off). `tick`: the shortest pause between two questions.
 */
export async function checkData({ base, key, mayBeOff = {}, within = WITHIN_MS, tick = SECOND, lines }) {
  const run = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
  const ask = asker(base, key)
  const on = { ask, base, key, run, within, tick }
  const all = {
    metrics: () => checkMetrics(on),
    logs: () => checkLogs({ ...on, mayBeOff: mayBeOff.logs }),
    traces: () => checkTraces({ ...on, mayBeOff: mayBeOff.traces }),
    storage: () => checkStorage({ ...on, mayBeOff: mayBeOff.logs, lines }),
    control: () => control,
    agents: () => checkAgents(on),
    // What the key may do is what control says of it. Where control does not answer, the check that writes nothing is made.
    rules: async () => checkRules({ ...on, mayWrite: (await control).scopes?.includes('monitors:write') === true }),
  }
  const make = async (name, check) => {
    const start = Date.now()
    try {
      return await check()
    } catch (e) {
      // A check that breaks on an answer nobody foresaw has not passed.
      return failed(name, redact(`the check itself broke: ${e.message}`), Date.now() - start)
    }
  }
  const control = make('control', () => checkControl(on))
  const checks = await Promise.all(Object.entries(all).map(([name, check]) => make(name, check)))
  return { ok: checks.every((c) => c.ok !== false), checks, samples: checks.find((c) => c.name === 'metrics')?.samples ?? null }
}
