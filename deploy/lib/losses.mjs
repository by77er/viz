// What a release takes away from the Workers it replaces: bindings, settings (vars), crons and queue consumers that serve now
// and that its configuration no longer names.
//
// Nobody else says so. A binding that is gone is no error to wrangler or to Cloudflare: the version without it is uploaded and
// promoted, and the code finds out at the first request that needs it. A cron or a queue consumer that a configuration no longer
// mentions is worse hidden: wrangler leaves both on the Worker (wrangler 4.164.0, `triggersDeploy` and `updateQueueConsumers`,
// read here), so everything goes on working, until the day viz is deployed somewhere from nothing.
//
// So every one of them is listed before anything is uploaded, and the release is refused until somebody has said that it is
// meant: `viz-ingest/OLD_QUEUE`, in the same places as a Durable Object migration's acknowledgement (release.mjs `parseAcks`).
// Compared with what serves now, whatever that is; a Worker that does not exist yet has nothing to lose. Custom domains have a
// check of their own (lib/domains.mjs), and secrets another (lib/secrets.mjs): a secret is not in any configuration.
import { cf, cfList } from './cf.mjs'

/** What a binding of each kind points at, by what Cloudflare calls it. Of any other kind only the name is compared. */
const TARGET = { kv_namespace: 'namespace_id', r2_bucket: 'bucket_name', queue: 'queue_name', service: 'service', durable_object_namespace: 'class_name' }
const VAR = new Set(['plain_text', 'json'])
/** The deploy stamps every version with these itself (configure.mjs, release.mjs): their coming and going is not the component's. */
const STAMP = /^VIZ_/

/** What one version is bound to, from the answer of Cloudflare's version API: `{ <name>: { type, to } }`; null when it was not read. */
export function bindingsOfVersion(info) {
  const list = info?.resources?.bindings ?? info?.bindings
  if (!Array.isArray(list)) return null
  const out = {}
  for (const b of list) {
    if (typeof b?.name !== 'string' || /^secret/.test(b.type) || (VAR.has(b.type) && STAMP.test(b.name))) continue
    out[b.name] = VAR.has(b.type) ? { type: 'var', to: null } : { type: b.type, to: b[TARGET[b.type]] ?? null }
  }
  return out
}

/** What a generated configuration binds: `{ <name>: { type, to } }`, `type` null for a kind that has no rule here. */
export function bindingsOfConfig(config) {
  const out = {}
  const add = (list, name, type, to) => {
    for (const b of list ?? []) out[b[name]] = { type, to: b[to] ?? null }
  }
  // Whatever kind of binding wrangler knows and this file does not: its name is under `binding`, wherever it stands.
  const others = (x) => {
    if (Array.isArray(x)) x.forEach(others)
    else if (x && typeof x === 'object') {
      if (typeof x.binding === 'string') out[x.binding] ??= { type: null, to: null }
      Object.values(x).forEach(others)
    }
  }
  for (const name of Object.keys(config.vars ?? {})) out[name] = { type: 'var', to: null }
  add(config.kv_namespaces, 'binding', 'kv_namespace', 'id')
  add(config.r2_buckets, 'binding', 'r2_bucket', 'bucket_name')
  add(config.queues?.producers, 'binding', 'queue', 'queue')
  add(config.services, 'binding', 'service', 'service')
  add(config.durable_objects?.bindings, 'name', 'durable_object_namespace', 'class_name')
  for (const b of [...(config.ratelimits ?? []), ...(config.send_email ?? []), ...(config.unsafe?.bindings ?? [])]) out[b.name] ??= { type: null, to: null }
  others(config)
  return out
}

const API = {
  crons: async (worker) => ((await cf('GET', `/workers/scripts/${encodeURIComponent(worker)}/schedules`)).result?.schedules ?? []).map((s) => s.cron),
  queues: () => cfList('/queues'),
  // A queue that was deleted since it was listed (another stage's teardown) has no consumer.
  consumers: async (queueId) => {
    const r = await cf('GET', `/queues/${queueId}/consumers`, undefined, { okStatuses: [404] })
    return r.status === 404 ? [] : (r.result ?? [])
  },
}

/**
 * What Cloudflare keeps with each Worker of `names` outside its versions: `{ <worker>: { crons: [cron], queues: [queue it
 * consumes] } }`. Of the account's queues only viz's are asked about, and on a stage only the stage's.
 */
export async function attachedNow(names, stage, api = API) {
  const out = Object.fromEntries(names.map((n) => [n, { crons: [], queues: [] }]))
  if (names.length === 0) return out
  await Promise.all(names.map(async (n) => (out[n].crons = await api.crons(n))))
  for (const q of (await api.queues()).filter((x) => x.queue_name.startsWith(stage ? `viz-${stage}-` : 'viz-')))
    for (const c of await api.consumers(q.queue_id)) out[c.script_name ?? c.script ?? c.service]?.queues.push(q.queue_name)
  return out
}

/**
 * Everything the release takes from a Worker that serves: `[{ worker, ack, acked, why }]`. `live`: release.mjs `liveState`;
 * `attached`: `attachedNow`; `configOf(w)`: a manifest Worker's generated configuration; `acks`: `parseAcks`.
 */
export function losses(manifest, live, attached, configOf, acks) {
  const out = []
  const canonical = (name) => (manifest.stage ? String(name).replace(`viz-${manifest.stage}-`, 'viz-') : String(name))
  for (const name of manifest.order) {
    const w = manifest.workers.find((x) => x.name === name)
    const now = live[name]
    if (!now?.exists) continue
    const lose = (what, why) => {
      const ack = `${w.canonical}/${what}`
      out.push({ worker: name, ack, acked: acks.has(ack), why: `${name}: ${why}` })
    }
    const config = configOf(w)
    const next = bindingsOfConfig(config)
    for (const [b, was] of Object.entries(now.bindings ?? {})) {
      // A stage that is asked to go without the web app has no files to serve; the plan says so by itself.
      if (was.type === 'assets' && manifest.withoutApp === true) continue
      const is = next[b]
      const points = was.to === null ? '' : ` (${was.type.replaceAll('_', ' ')} ${was.to})`
      if (!is) lose(b, was.type === 'var' ? `the version serving now has the setting ${b}, and this release does not set it` : `the version serving now is bound to ${b}${points || ` (${was.type.replaceAll('_', ' ')})`}, and this release is not`)
      else if (is.type !== null && was.type !== is.type) lose(b, `${b} is ${a(was.type)} now, and ${a(is.type)} in this release`)
      else if (is.to !== null && was.to !== null && is.to !== was.to) lose(b, `${b} points at ${was.to} now, and at ${is.to} in this release`)
    }
    const crons = config.triggers?.crons
    const gone = (attached[name]?.crons ?? []).filter((c) => !(crons ?? []).includes(c))
    if (gone.length) lose('cron', `the cron ${gone.map((c) => `"${c}"`).join(', ')} runs now, and this release's configuration does not name it. ${crons === undefined ? 'Cloudflare would keep it here (wrangler changes no cron where a configuration names none), and a viz deployed from nothing would not have it; "triggers": { "crons": [] } takes it away' : 'The deploy would take it away'}`)
    for (const q of attached[name]?.queues ?? []) if (!(config.queues?.consumers ?? []).some((c) => c.queue === q)) lose(`queue:${canonical(q)}`, `it consumes the queue ${q} now, and this release's configuration does not say so. Cloudflare would keep the consumer here (wrangler removes none), and a viz deployed from nothing would not have it; "wrangler queues consumer remove ${q} ${name}" takes it away`)
  }
  return out
}

/** A kind of binding in words, with its article. */
const a = (type) => (type === 'var' ? 'a setting' : `${/^[aeior]/.test(type) && type !== 'ratelimit' ? 'an' : 'a'} ${type.replaceAll('_', ' ')}`)
