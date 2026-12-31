// A viz small enough to break on purpose: one HTTP server that keeps in memory what it is sent and answers the requests the
// smoke test makes (lib/checks.mjs), and nothing else. `faults` switches on one way of being broken after another; each is
// named after what a person would say of such a deployment. It stands for the contract between the checks and viz; that a real
// viz answers like this is what a deployment shows (deploy/README.md, "How it was verified").
import { createServer } from 'node:http'
import { gunzipSync } from 'node:zlib'

/** Remote Write as the check sends it: snappy with literals only, then the four protobuf messages. */
function readWrite(body) {
  let p = 0
  const varint = (b, at) => {
    let v = 0n
    for (let shift = 0n; ; shift += 7n) {
      const x = b[at.p++]
      v |= BigInt(x & 0x7f) << shift
      if (!(x & 0x80)) return v
    }
  }
  const at = { p }
  const size = Number(varint(body, at))
  const out = Buffer.alloc(size)
  let n = 0
  while (at.p < body.length) {
    const tag = body[at.p++]
    if ((tag & 3) !== 0) throw new Error('not a literal')
    let len = tag >> 2
    if (len === 60) len = body[at.p++]
    else if (len === 61) len = body[at.p++] | (body[at.p++] << 8)
    len += 1
    out.set(body.subarray(at.p, at.p + len), n)
    n += len
    at.p += len
  }
  const fields = (b) => {
    const found = []
    const c = { p: 0 }
    while (c.p < b.length) {
      const key = Number(varint(b, c))
      if ((key & 7) === 2) {
        const l = Number(varint(b, c))
        found.push([key >> 3, b.subarray(c.p, c.p + l)])
        c.p += l
      } else if ((key & 7) === 1) {
        found.push([key >> 3, b.readDoubleLE(c.p)])
        c.p += 8
      } else found.push([key >> 3, varint(b, c)])
    }
    return found
  }
  return fields(out).map(([, ts]) => {
    const parts = fields(ts)
    const text = (b) => Buffer.from(b).toString('utf8')
    return {
      labels: Object.fromEntries(parts.filter(([f]) => f === 1).map(([, l]) => fields(l).map(([, x]) => text(x)))),
      samples: parts.filter(([f]) => f === 2).map(([, s]) => [Number(fields(s)[1][1]), fields(s)[0][1]]),
    }
  })
}

const attr = (list, key) => list?.find((a) => a.key === key)?.value?.stringValue
const RELEASE = 'fake-1'

/**
 * Starts one: `{ url, faults, seen, close }`. `keys`: `{ <key>: { tenant, scopes } }`. `seen` counts requests by `METHOD path`.
 * Milliseconds that a real one spends in seconds: `arrivesMs` until a write can be read, `flushMs` until it is in a file,
 * `ruleMs` until a new rule is evaluated.
 */
export async function fakeViz({ keys, faults = {}, arrivesMs = 5, flushMs = 20, ruleMs = 10, sealBytes = 50_000, health = {} }) {
  const store = { samples: [], logs: [], spans: [], groups: new Map(), watchdogAt: Date.now() - 200_000 }
  const seen = {}
  const readable = (x) => Date.now() - x.at >= arrivesMs
  const lokiOk = (res, result, headers = {}) => send(res, 200, { status: 'success', data: { resultType: 'x', result } }, headers)
  const send = (res, status, body, headers = {}) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers }).end(text)
  }
  /** Runs the rules that are due: a recording rule of the checks writes the sample 1. */
  const evaluate = () => {
    if (faults.rulesAsleep) return
    for (const g of store.groups.values()) {
      if (Date.now() - g.savedAt < ruleMs) continue
      store.watchdogAt = Date.now()
      if (g.recorded || faults.ruleResultLost) continue
      g.recorded = true
      for (const r of g.rules) store.samples.push({ labels: { __name__: r.record, ...r.labels }, t: Date.now(), v: 1, at: 0 })
    }
    // `store.watched`: somebody else's rules are in this tenant, and its watchdog is evaluated with them.
    if (store.watched) store.watchdogAt = Date.now()
  }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    let body = Buffer.concat(chunks)
    if (req.headers['content-encoding'] === 'gzip') body = gunzipSync(body)
    const url = new URL(req.url, 'http://x')
    const path = decodeURIComponent(url.pathname)
    const what = `${req.method} ${path.replace(/^(\/api\/traces\/|\/api\/v1\/monitors\/groups\/).+/, '$1*')}`
    seen[what] = (seen[what] ?? 0) + 1
    if (path === '/healthz') return send(res, 200, { v: 1, status: 'healthy', release: RELEASE, notes: [], checkedMsAgo: 0, backends: Object.fromEntries(['ingest', 'query', 'control', 'ruler', 'mcp', 'publisher'].map((n) => [n, { ok: true, status: 200, ms: 1, release: RELEASE, missing: [], absent: [] }])), ...health })
    if (faults.flaky && (seen[what] ?? 0) <= faults.flaky) return send(res, 503, 'try again')
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
    const who = keys[token]
    if (!who) return send(res, 401, { error: 'unauthorized' })
    const may = (scope) => who.scopes.includes(scope)
    const q = url.searchParams

    if (what === 'POST /api/v1/write') {
      if (faults.metricsRefused) return send(res, 400, `bad request of ${token}`)
      for (const s of faults.keepsNothing ? [] : readWrite(body)) for (const [t, v] of s.samples) store.samples.push({ labels: s.labels, t, v: faults.wrongValues ? v + 1 : v, at: Date.now() })
      if (faults.metricsLoseOne) store.samples.pop()
      return res.writeHead(204).end()
    }
    if (what === 'GET /api/v1/query') {
      if (faults.query500) return send(res, 500, { status: 'error', error: 'no ledger' })
      if (faults.oddAnswer && q.get('query').endsWith('[5m]')) return send(res, 200, { status: 'success', data: { resultType: 'x', result: 5 } })
      evaluate()
      const [, name, run, range] = /^(\w+)\{run="(\w+)"\}(\[5m\])?$/.exec(q.get('query'))
      const by = new Map()
      for (const s of store.samples.filter((x) => readable(x) && x.labels.__name__ === name && x.labels.run === run)) {
        const k = JSON.stringify(s.labels)
        by.set(k, [...(by.get(k) ?? []), [s.t / 1000, String(s.v)]])
      }
      const result = [...by].map(([k, values]) => (range ? { metric: JSON.parse(k), values } : { metric: JSON.parse(k), value: values.at(-1) }))
      if (faults.extraSamples && range) result.push({ metric: { series: '9' }, values: [[1, '1']] })
      return send(res, 200, { status: 'success', data: { resultType: 'x', result } })
    }
    if (what === 'POST /v1/logs') {
      if (faults.logs500) return send(res, 500, { message: 'logs broken' })
      if (faults.signalsOff) return send(res, 404, { error: 'not found' })
      if (faults.logsPartly) return send(res, 200, { partialSuccess: { rejectedLogRecords: '2', errorMessage: 'too old' } })
      for (const r of JSON.parse(body).resourceLogs) {
        const records = r.scopeLogs.flatMap((s) => s.logRecords).map((l) => ({ service: attr(r.resource.attributes, 'service.name'), ts: l.timeUnixNano, line: l.body.stringValue, at: Date.now() }))
        // What an ingest shard holds goes to a file when it is large enough, and stays with the shard until then.
        const flushed = body.length >= sealBytes && !faults.neverFlushes ? Date.now() + flushMs : Infinity
        if (!faults.keepsNothing) store.logs.push(...records.slice(0, faults.logsLoseOne ? -1 : undefined).map((x) => ({ ...x, flushed })))
      }
      return send(res, 200, {})
    }
    if (what === 'GET /loki/api/v1/query_range' || what === 'GET /loki/api/v1/query') {
      if (faults.logsQuery500) return send(res, 500, 'log query broken')
      const [, service, run] = /\{service_name="([\w-]+)"\} \|= "(\w+)"/.exec(q.get('query'))
      const found = store.logs.filter((l) => readable(l) && l.service === service && l.line.includes(run))
      if (path.endsWith('/query_range')) return lokiOk(res, found.length ? [{ stream: { service_name: service }, values: found.map((l) => [l.ts, l.line]) }] : [])
      const files = found.length > 0 && found.every((l) => l.flushed <= Date.now()) ? 1 : 0
      return lokiOk(res, found.length ? [{ metric: {}, value: [Date.now() / 1000, String(found.length - (faults.lakeLosesOne && files ? 1 : 0) + (faults.lakeRepeatsOne && files ? 1 : 0))] }] : [], { 'X-Viz-Files-Read': String(files) })
    }
    if (what === 'POST /v1/traces') {
      if (faults.traces500) return send(res, 500, { message: 'traces broken' })
      if (faults.signalsOff) return send(res, 404, { error: 'not found' })
      for (const r of JSON.parse(body).resourceSpans) if (!faults.keepsNothing) store.spans.push(...r.scopeSpans.flatMap((s) => s.spans).slice(0, faults.tracesLoseOne ? -1 : undefined).map((x) => ({ ...x, at: Date.now() })))
      return send(res, 200, {})
    }
    if (what === 'GET /api/traces/*') {
      const found = store.spans.filter((x) => readable(x) && x.traceId === path.split('/').pop())
      return found.length ? send(res, 200, { batches: [{ scopeSpans: [{ spans: found }] }] }) : send(res, 404, 'trace not found')
    }
    if (what === 'GET /api/search') {
      if (faults.search500) return send(res, 500, 'search broken')
      const [, run, name] = /span\.viz\.smoke\.run = "(\w+)" && name = "([^"]+)"/.exec(q.get('q'))
      const found = store.spans.filter((x) => readable(x) && x.name === name && attr(x.attributes, 'viz.smoke.run') === run)
      const traces = (faults.searchFindsAll ? [...found, { traceId: 'ffff' }] : faults.searchFindsNone ? [] : found).map((x) => ({ traceID: x.traceId.replace(/^0+/, '') }))
      return send(res, 200, { traces })
    }
    if (what === 'GET /api/v1/control/whoami') {
      if (faults.control500) return send(res, 500, { type: 'x', title: 'control broken' })
      if (faults.whoamiShort) return send(res, 200, { tenant: who.tenant })
      return send(res, 200, { tenant: who.tenant, kind: 'key', scopes: who.scopes })
    }
    if (what === 'POST /mcp') {
      if (faults.mcp404) return send(res, 404, { error: 'not found' })
      const call = JSON.parse(body)
      const result = faults.toolsFail ? { isError: true, content: [{ type: 'text', text: 'the query service did not answer' }] } : { content: [{ type: 'text', text: `value: ${faults.toolsWrong ? 41 : call.params.arguments.expr.match(/\d+/)[0]}` }] }
      const text = JSON.stringify({ jsonrpc: '2.0', id: call.id, result })
      return faults.mcpJson ? send(res, 200, JSON.parse(text)) : res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`event: message\ndata: ${text}\n\n`)
    }
    if (path.startsWith('/api/v1/monitors')) {
      if (faults.ruler404) return send(res, 404, { error: 'not found' })
      if (!may(req.method === 'GET' ? 'monitors:read' : 'monitors:write')) return send(res, 403, { error: { code: 'forbidden' } })
      evaluate()
      const name = path.split('/')[5]
      if (what === 'GET /api/v1/monitors') return send(res, 200, { monitors: [], lastEvaluationMs: store.groups.size || store.watched ? store.watchdogAt : null, watchdog: store.groups.size || store.watched ? { lastEvaluationMs: store.watchdogAt, firing: true } : null, nowMs: Date.now() })
      if (what === 'GET /api/v1/monitors/groups') return send(res, 200, { groups: [...store.groups].map(([n, g]) => ({ name: n, interval: g.interval, rules: g.rules })) })
      if (req.method === 'PUT') {
        if (faults.rulesRefused) return send(res, 503, { error: { code: 'unavailable' } })
        store.groups.set(name, { ...JSON.parse(body), savedAt: Date.now() })
        return send(res, 200, { groups: [{ name }] })
      }
      if (req.method === 'DELETE') return store.groups.delete(name) ? send(res, 200, { deleted: name }) : send(res, 404, { error: 'no such group' })
    }
    send(res, 404, { error: 'not found' })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${server.address().port}`, faults, seen, store,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))),
  }
}
