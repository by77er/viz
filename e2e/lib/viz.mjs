// The end-to-end harness: one deployed viz, reached only through its public URL, as a sender, a
// Grafana, an agent or a person reaches it. No Cloudflare API and no internals: what a suite
// proves here is what a user gets. Conventions for suites: e2e/README.md.
//
// Environment (run.mjs sets it):
//   VIZ_E2E_URL             the deployment's origin, e.g. https://viz-<stage>-gateway.<subdomain>.workers.dev
//   VIZ_E2E_KEY_FILE        a file (mode 0600) with the owner key of a tenant the suites may write to
//   VIZ_E2E_OTHER_KEY_FILE  optional: the owner key of a second tenant, for the isolation tests
//   VIZ_E2E_SINK_DIR        optional: the state directory of `deploy/trial/trial2.mjs sink-up` (webhooks)
//   VIZ_E2E_PRODUCTION=1    required to run against a production hostname
//
// Keys live in memory and in the two files, never on a command line, and `redact` takes anything
// key-shaped out of what the harness prints or throws.
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { remoteWriteBody } from '../../deploy/lib/prw.mjs'

const PRODUCTION = /^(viz|vis)\.bitcru\.sh$/
const KEY = /viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}/g
export const redact = (s) => String(s).replace(KEY, 'viz_<redacted>')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The deployment under test, from the environment. Throws, in words, when it cannot be used. */
export function targetFrom(env = process.env) {
  if (!env.VIZ_E2E_URL) throw new Error('VIZ_E2E_URL is not set (run the suites with e2e/run.mjs)')
  const url = new URL(env.VIZ_E2E_URL)
  if (PRODUCTION.test(url.hostname) && env.VIZ_E2E_PRODUCTION !== '1') {
    throw new Error(`${url.hostname} is production: these suites write data, keys and monitors. VIZ_E2E_PRODUCTION=1 says that is meant`)
  }
  const readKey = (path) => {
    if (!path) return null
    if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} can be read by others: chmod 600 it`)
    const key = readFileSync(path, 'utf8').trim()
    if (!/^viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}$/.test(key)) throw new Error(`${path} does not hold one viz key`)
    return key
  }
  return {
    url: url.origin,
    hostname: url.hostname,
    owner: readKey(env.VIZ_E2E_KEY_FILE),
    other: readKey(env.VIZ_E2E_OTHER_KEY_FILE),
    sinkDir: env.VIZ_E2E_SINK_DIR || null,
  }
}

let cached
/** The target, read once. */
export const target = () => (cached ??= targetFrom())

/** A label no other run uses: letters and digits, so it is legal in any name, label or query. */
export const runId = `r${Date.now().toString(36)}${randomBytes(3).toString('hex')}`

/**
 * One HTTP request. `path` starts with `/` (this deployment) or is a whole URL. `key` is sent as a
 * bearer token. `json` is sent as JSON; `body` as it is. `query` is added to the path (an array
 * repeats the parameter). Redirects are never followed. A connection that fails is tried again
 * only for GET and HEAD, twice. Resolves to `{ status, headers, text, json, bytes, ms, what }`.
 */
export async function http(method, path, { key, headers = {}, query, json, body, timeoutMs = 60_000 } = {}) {
  const url = new URL(path.startsWith('/') ? target().url + path : path)
  for (const [k, v] of Object.entries(query ?? {})) for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined && x !== null) url.searchParams.append(k, String(x))
  const init = {
    method,
    redirect: 'manual',
    headers: {
      'User-Agent': 'viz-e2e/1',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: json !== undefined ? JSON.stringify(json) : body,
  }
  const what = `${method} ${url.pathname}`
  for (let attempt = 0; ; attempt++) {
    const start = performance.now()
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
      const bytes = new Uint8Array(await res.arrayBuffer())
      const text = new TextDecoder().decode(bytes)
      let parsed = null
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
      return { status: res.status, headers: res.headers, text, json: parsed, bytes, ms: performance.now() - start, what }
    } catch (e) {
      if (attempt >= 2 || (method !== 'GET' && method !== 'HEAD')) throw new Error(redact(`${what}: no answer (${e.cause?.code ?? e.name}: ${e.message})`))
      await sleep(500 * 2 ** attempt)
    }
  }
}

/** Throws, with the body, unless the answer has one of the statuses; returns the answer. */
export function ok(res, ...statuses) {
  const want = statuses.length ? statuses : [200, 201, 202, 204]
  if (!want.includes(res.status)) throw new Error(redact(`${res.what}: ${res.status}, not ${want.join(' or ')}: ${res.text.slice(0, 600)}`))
  return res
}

/**
 * Asks until `fn` gives something other than `undefined`, `null` or `false`; an error it throws
 * counts as "not yet" and is reported if the time runs out. Resolves to `{ value, ms, attempts }`:
 * `ms` is how long it took, which is what a freshness test asserts on.
 */
export async function eventually(what, fn, { within = 60_000, every = 1_000 } = {}) {
  const start = performance.now()
  let last = 'it answered nothing'
  for (let attempts = 1; ; attempts++) {
    try {
      const value = await fn()
      if (value !== undefined && value !== null && value !== false) return { value, ms: performance.now() - start, attempts }
    } catch (e) {
      last = e.message
    }
    if (performance.now() - start + every > within) throw new Error(redact(`not within ${within / 1000} s: ${what} (${attempts} attempts; last: ${last})`))
    await sleep(every)
  }
}

// ───────────────────────── what a run makes, and takes away again ─────────────────────────

const undo = []
/** Registers something to take away at the end of the file; the last registered goes first. */
export const onCleanup = (what, fn) => void undo.push({ what, fn })
/** For `after(cleanup)`: runs every registered clean-up, then reports the ones that failed. */
export async function cleanup() {
  const failed = []
  while (undo.length) {
    const { what, fn } = undo.pop()
    try {
      await fn()
    } catch (e) {
      failed.push(`${what}: ${redact(e.message)}`)
    }
  }
  if (failed.length) throw new Error(`not cleaned up: ${failed.join('; ')}`)
}

let nextKeyDeletion = 0
/**
 * Makes a key through the control plane with the owner key (or `by`), waits until the deployment
 * accepts it, and deletes it at the end. Resolves to `{ id, key, name, scopes }`.
 *
 * A key answered with `"kv": "pending"` is refused by ingest and query on and off for a minute
 * (CTL-F3), and a test that used it would fail for that alone. Such a key is deleted and made again;
 * for about 40 s once, on 2026-12-24, every new key was one.
 */
export async function mint(scopes, { name = `e2e ${runId} ${scopes.join('+')} ${undo.length}`, kind = 'key', by = target().owner, ...rest } = {}) {
  const remove = async (id) => ok(await http('DELETE', `/api/v1/control/keys/${id}`, { key: by, query: { confirmName: name } }), 200, 204, 404)
  const deadline = Date.now() + 150_000
  let made
  while (true) {
    made = ok(await http('POST', '/api/v1/control/keys', { key: by, json: { name, kind, scopes, ...rest } }), 201).json
    if (made.kv !== 'pending') break
    await remove(made.key.id)
    if (Date.now() > deadline) throw new Error('for 150 s every new key was answered "kv": "pending"')
    await sleep(3_000)
  }
  const key = made.secret
  const id = made.key.id
  onCleanup(`key ${name}`, async () => {
    // One a second or so: a clean-up shares the stage with the suites that still run.
    const at = Math.max(Date.now(), nextKeyDeletion)
    nextKeyDeletion = at + 1_200
    await sleep(at - Date.now())
    await remove(id)
  })
  await eventually(`the new key ${name} to be accepted`, async () => (await http('GET', '/api/v1/control/whoami', { key })).status === 200, { within: 90_000, every: 1_500 })
  return { id, key, name, scopes }
}

// ───────────────────────── senders ─────────────────────────

/** Remote Write 1.0. `series`: `[{ labels: { __name__, … }, samples: [[ms, value], …] }, …]`. */
export const remoteWrite = (key, series, headers = {}) =>
  http('POST', '/api/v1/write', { key, body: remoteWriteBody(series), headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0', ...headers } })

/** OTLP/HTTP as JSON. `signal`: metrics, traces or logs; `payload`: the export request. */
export const otlp = (key, signal, payload, { gzip = false, headers = {} } = {}) => {
  const text = JSON.stringify(payload)
  return http('POST', `/v1/${signal}`, { key, body: gzip ? gzipSync(text) : text, headers: { 'Content-Type': 'application/json', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}), ...headers } })
}

/** Loki push as JSON. `streams`: `[{ stream: { label: value }, values: [["<ns>", "line"], …] }, …]`. */
export const lokiPush = (key, streams, headers = {}) => http('POST', '/loki/api/v1/push', { key, json: { streams }, headers })

/** OTLP attributes from a plain object. */
export const attrs = (o) =>
  Object.entries(o).map(([key, v]) => ({
    key,
    value: typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v },
  }))
export const ns = (ms) => `${BigInt(Math.round(ms)) * 1_000_000n}`
export const hexId = (bytes) => randomBytes(bytes).toString('hex')

// ───────────────────────── readers ─────────────────────────

const data = (res) => {
  ok(res, 200)
  if (res.json?.status !== 'success') throw new Error(redact(`${res.what}: ${res.text.slice(0, 400)}`))
  return res.json.data
}
export const prom = {
  query: async (key, query, more = {}) => data(await http('GET', '/api/v1/query', { key, query: { query, ...more } })),
  range: async (key, query, { start, end, step }) => data(await http('GET', '/api/v1/query_range', { key, query: { query, start, end, step } })),
  get: async (key, path, query) => data(await http('GET', `/api/v1/${path}`, { key, query })),
}
export const loki = {
  range: async (key, query, more = {}) => data(await http('GET', '/loki/api/v1/query_range', { key, query: { query, ...more } })),
  get: async (key, path, query) => data(await http('GET', `/loki/api/v1/${path}`, { key, query })),
}
export const tempo = {
  trace: (key, id) => http('GET', `/api/traces/${id}`, { key, headers: { Accept: 'application/json' } }),
  search: async (key, query) => ok(await http('GET', '/api/search', { key, query }), 200).json,
}
