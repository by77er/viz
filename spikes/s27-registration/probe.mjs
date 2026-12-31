// viz-<stage>-probe, for spike S27: creates tenants on a stage as the gateway's bootstrap does, without
// setting a one-time Worker secret for each, and reads what a shard and a ledger know of a stream.
// No route, no cron, no alarm, no storage. Every request needs the PROBE_KEY secret (x-key) and is
// refused after DEADLINE. It calls only RPCs the deployed classes already serve:
//
//   Tenant (viz-<stage>-control):   provision, exactly as deploy/gateway/src/index.ts calls it
//   Shard  (viz-<stage>-ingest):    describe (read only); for `burst`, on a shard of the probe's own: configure and
//                                   ensureStream, what a write does before it is taken
//   Ledger (viz-<stage>-ingest):    loggedWatermarks, logStatus (read only)
//
// POST / with a JSON body { op, tenant, … }; answers JSON. `provision` answers the tenant's first key:
// the caller keeps it in a 0600 file and never prints it.
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function same(a, b) {
  const x = new TextEncoder().encode(a ?? '')
  const y = new TextEncoder().encode(b ?? '')
  if (x.length !== y.length || x.length === 0) return false
  let d = 0
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]
  return d === 0
}

export default {
  async fetch(req, env) {
    if (!(Date.parse(env.DEADLINE) > Date.now())) return json(410, { error: 'past the deadline' })
    if (req.method !== 'POST' || !same(req.headers.get('x-key'), env.PROBE_KEY)) return json(404, { error: 'not found' })
    const b = await req.json()
    if (!/^reg-[A-Za-z0-9-]{1,48}$/.test(b.tenant ?? '')) return json(400, { error: 'tenant: a name of this spike (reg-…)' })
    const at = (ns, name) => ns.get(ns.idFromName(name))
    const t0 = Date.now()
    try {
      switch (b.op) {
        case 'provision': {
          const { key, id } = await at(env.TENANT, b.tenant).provision(b.tenant, 'first admin key')
          return json(201, { key, id, ms: Date.now() - t0 })
        }
        case 'describe': {
          const out = {}
          for (const s of (b.shards ?? []).slice(0, 48)) {
            const d = await at(env.SHARD, s).describe(b.tenant)
            out[s] = d && { incarnation: d.incarnation, registered: d.registered, nextSeq: d.nextSeq, sealedThrough: d.sealedThrough }
          }
          return json(200, out)
        }
        // A shard that knows none of its tenants, as one that has lost its storage: all of them at once, each asked
        // again a quarter of a second after it was not registered yet. The ledgers have never run either.
        case 'burst': {
          const n = Math.min(Number(b.n), 400)
          const shard = at(env.SHARD, `reg-burst-${b.label}/0`)
          await shard.configure({ registration: 'logged', ...(b.calls ? { maxRegistrations: Number(b.calls) } : {}) })
          const t1 = Date.now()
          const rows = await Promise.all(Array.from({ length: n }, async (_, i) => {
            for (let asked = 1; ; asked++) {
              if ((await shard.ensureStream(`${b.tenant}-${b.label}-${i}`)).registered) return { ms: Date.now() - t1, asked }
              if (Date.now() - t1 > 90_000) return { ms: null, asked }
              await new Promise((r) => setTimeout(r, 250))
            }
          }))
          return json(200, { rows })
        }
        case 'ledger':
          return json(200, { logged: await at(env.LEDGER, b.tenant).loggedWatermarks(), log: await at(env.LEDGER, b.tenant).logStatus() })
        default:
          return json(400, { error: `unknown op ${b.op}` })
      }
    } catch (e) {
      return json(500, { error: String(e?.message ?? e).slice(0, 500), ms: Date.now() - t0 })
    }
  },
}
