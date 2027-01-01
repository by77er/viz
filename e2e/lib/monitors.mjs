// What the monitors suites need besides lib/viz.mjs: the monitors API, series that keep arriving, rule
// groups whose evaluation times are known beforehand, the tenant's notifier config, and the webhook
// receiver of `deploy/trial/trial2.mjs sink-up`.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { write } from './ingest.mjs'
import { http, ok, onCleanup, runId, sleep, target } from './viz.mjs'

// ───────────────────────── the monitors API ─────────────────────────

/** The monitors API with one key. Calls resolve to the HTTP answer, whatever its status; `list`, `groups`, `rules` and `alerts` insist on 200 and resolve to what is in it. */
export const monitorsApi = (key) => {
  const at = (path) => `/api/v1/monitors${path}`
  const group = (name) => at(`/groups/${encodeURIComponent(name)}`)
  return {
    raw: (method, path, more = {}) => http(method, at(path), { key, ...more }),
    create: (json, query) => http('POST', at(''), { key, json, query }),
    get: (id) => http('GET', at(`/${id}`), { key }),
    put: (id, json, query) => http('PUT', at(`/${id}`), { key, json, query }),
    remove: (id, query) => http('DELETE', at(`/${id}`), { key, query }),
    putGroup: (name, json, query) => http('PUT', group(name), { key, json, query }),
    removeGroup: (name, query) => http('DELETE', group(name), { key, query }),
    /** `action`: acknowledge, unacknowledge, silence or backtest. */
    act: (id, action, json = {}) => http('POST', at(`/${id}/${action}`), { key, json, timeoutMs: 120_000 }),
    backtest: (json) => http('POST', at('/backtest'), { key, json, timeoutMs: 120_000 }),
    list: async (query) => ok(await http('GET', at(''), { key, query }), 200).json,
    groups: async () => ok(await http('GET', at('/groups'), { key }), 200).json.groups,
    rules: async (query) => ok(await http('GET', '/api/v1/rules', { key, query }), 200).json.data.groups,
    alerts: async () => ok(await http('GET', '/api/v1/alerts', { key }), 200).json.data.alerts,
  }
}

// ───────────────────────── series that keep arriving ─────────────────────────

/** Prometheus' stale marker, as the 8 bytes of a sample's value: the series has ended. */
export const STALE = Buffer.from('020000000000f07f', 'hex')

/**
 * Writes what `at(now)` returns, `[{ labels, value }, …]` stamped with `now`, every `every` ms from
 * `start` on until `stop()`. A write the server did not take is sent again, up to three times.
 * `stop()` rejects if one was never taken: a test must not judge monitors on data that is not there.
 */
export function feed(key, at, { every = 5_000, start = Date.now() } = {}) {
  let on = true
  const run = async () => {
    for (let now = start; on; now += every) {
      while (on && Date.now() < now) await sleep(Math.min(200, now - Date.now()))
      const values = on ? at(now) : []
      if (values.length === 0) continue
      const series = values.map(({ labels, value }) => ({ labels, samples: [[now, value]] }))
      for (let tries = 1; ; tries++) {
        const res = await write(key, series).catch((e) => ({ status: 0, what: 'POST /api/v1/write', text: e.message }))
        if (res.status === 204 || res.status === 200) break
        if (tries === 3 || (res.status >= 400 && res.status < 500 && res.status !== 429)) throw new Error(`${res.what}: ${res.status} ${res.text}`)
        await sleep(500 * tries)
      }
    }
  }
  const done = run()
  done.catch(() => {}) // reported by stop()
  return { stop: async () => { on = false; await done } }
}

// ───────────────────────── rule groups on a known clock ─────────────────────────

const SEC = 1_000
/** A name no other run uses. */
export const named = (what) => `${what} ${runId}`

/**
 * `group(name, rules)` saves a rule group, evaluated every ten seconds unless told otherwise, takes
 * it away at the end, and gives its clock: `tick(n)` is the time of its nth evaluation from now,
 * `reached(n)` resolves when the results of that one can be read, `feed` writes its data, and
 * `monitor(alert)` is one of its alerting rules as a monitor, with its history.
 */
export const groupsOf = (api, writeKey) => async (name, rules, interval = '10s') => {
  const saved = ok(await api.putGroup(named(name), { interval, rules }), 200).json.groups[0]
  onCleanup(`group ${name}`, async () => ok(await api.removeGroup(named(name)), 200, 404))
  const every = saved.intervalMs
  let first = saved.nextEvaluationMs
  while (first < Date.now() + 5 * SEC) first += every // time to write the first sample
  const tick = (n) => first + n * every
  const ids = new Map((await api.list()).monitors.filter((m) => m.group === named(name)).map((m) => [m.name, m.id]))
  return {
    name: named(name), offset: saved.offsetMs, shard: saved.shard, tick,
    id: (alert) => ids.get(alert),
    reached: async (n) => sleep(Math.max(0, tick(n) + 4 * SEC - Date.now())),
    monitor: async (alert) => ok(await api.get(ids.get(alert)), 200).json,
    /** Writes `at(n)` for n = -0.25, 0.25, 0.75, …: the nth evaluation sees the sample a quarter of an interval before it. */
    feed: (at) => feed(writeKey, (now) => at((now - first) / every), { every: every / 2, start: first - every / 4 }),
  }
}

/** A monitor's transitions as `pending@1 firing@3 resolved@6`: what, and at which evaluation of its group. */
export const life = ({ history }, { tick }, match = () => true) =>
  history.entries.filter((e) => e.source === 'ruler' && e.fingerprint && match(e.labels)).map((e) => `${e.kind}@${(e.at - tick(0)) / (tick(1) - tick(0))}`).join(' ')

// ───────────────────────── the tenant's one notifier config ─────────────────────────

let changing = Promise.resolve()
/**
 * Saves `change(config)` for the config there is now. A tenant has one notifier config and the API has
 * no way to say "unless somebody changed it", so the changes of a process take turns here, and only one
 * file changes a tenant's: monitors.e2e.mjs the first tenant's, monitors-soak.e2e.mjs the second's.
 * A config that is read hides its secrets; saving it again keeps them.
 */
export function changeNotifier(api, change) {
  const run = changing.then(async () => {
    const { config } = ok(await api.raw('GET', '/notifier'), 200).json
    ok(await api.raw('PUT', '/notifier', { json: change(config ?? { route: { receiver: 'viz:default' }, receivers: [] }) }), 200)
  })
  changing = run.catch(() => {})
  return run
}

/** Adds routes (tried first), receivers and inhibition rules to what is there; `cleanup` takes away exactly those. */
export async function addToNotifier(api, { routes = [], receivers = [], inhibitRules = [] }) {
  const own = new Set([...routes, ...inhibitRules].map((r) => JSON.stringify(r)))
  const names = new Set(receivers.map((r) => r.name))
  const others = (list = []) => list.filter((r) => !own.has(JSON.stringify(r)))
  await changeNotifier(api, (c) => ({ ...c, route: { ...c.route, routes: [...routes, ...(c.route.routes ?? [])] }, receivers: [...(c.receivers ?? []), ...receivers], inhibit_rules: [...(c.inhibit_rules ?? []), ...inhibitRules] }))
  onCleanup('the routes and receivers', () =>
    changeNotifier(api, (c) => ({ ...c, route: { ...c.route, routes: others(c.route.routes) }, receivers: c.receivers.filter((r) => !names.has(r.name)), inhibit_rules: others(c.inhibit_rules) })))
}

// ───────────────────────── the webhook receiver ─────────────────────────

/** The receiver whose state directory run.mjs was given (`--sink`), or null. Its three files are secret. */
export function openSink(dir = target().sinkDir) {
  if (!dir) return null
  const read = (name) => {
    const path = join(dir, name)
    if (!existsSync(path)) throw new Error(`${dir} has no ${name}: make the receiver with deploy/trial/trial2.mjs sink-up`)
    if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} can be read by others: chmod 600 it`)
    return readFileSync(path, 'utf8').trim()
  }
  const [url, token, secret] = [read('sink.url'), read('sink.token'), read('webhook.secret')]
  return {
    secret,
    /** The webhook URL that records under `tag`; `wrong` is how it misbehaves: status, slow, from, until, times, to (deploy/trial/sink/index.ts). */
    hook: (tag, wrong = {}) => {
      const u = new URL(`${url}/hook/${token}/${tag}`)
      for (const [k, v] of Object.entries(wrong)) u.searchParams.set(k, String(v))
      return u.href
    },
    /** What arrived under `tag`, oldest first; `json` is the body, parsed. */
    received: async (tag) => ok(await http('GET', `${url}/received`, { key: token, query: { tag } }), 200).json.map((r) => ({ ...r, json: JSON.parse(r.body) })),
  }
}
