// viz-<stage>-probe: an operator's handle on a stage's publisher and ledgers, for spike S20.
// No route, no cron, no alarm, no storage. Every request needs the PROBE_KEY secret (x-key) and is
// refused after DEADLINE. It calls only RPCs the deployed classes already serve:
//
//   Publisher (viz-<stage>-publisher):  configure, status, safeToDelete, verify
//   Ledger (viz-<stage>-ingest):        plan, loggedWatermarks, logStatus, removedSince (read only)
//   the maintenance queue:              send { v: 1, tenant }, as the cron would
//
// POST / with a JSON body { op, ... }; answers JSON.
const TABLES = ['metric_samples', 'metric_series', 'spans', 'trace_index', 'logs']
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
    const pub = () => env.PUBLISHER.get(env.PUBLISHER.idFromName(env.CELL))
    const led = () => {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(b.tenant ?? '')) throw new Error('tenant')
      return env.LEDGER.get(env.LEDGER.idFromName(b.tenant))
    }
    try {
      switch (b.op) {
        case 'configure':
          return json(200, await pub().configure(b.patch))
        case 'status': {
          const out = {}
          for (const t of TABLES) out[t] = await pub().status(t)
          return json(200, out)
        }
        case 'safeToDelete':
          return json(200, await pub().safeToDelete(b.tenant))
        case 'verify': {
          const out = {}
          for (const t of b.tables ?? TABLES) out[t] = await pub().verify(t, { checkObjects: true })
          return json(200, out)
        }
        case 'plan': {
          const out = {}
          for (const t of TABLES) {
            const p = await led().plan({ table: t, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
            out[t] = { version: p.version, files: p.files.map((f) => ({ key: f.key, day: f.day, rows: f.rows, bytes: f.bytes })) }
          }
          return json(200, out)
        }
        case 'watermarks':
          return json(200, { logged: await led().loggedWatermarks(), log: await led().logStatus() })
        case 'tombstones':
          return json(200, await led().removedSince(0, 10_000))
        case 'maint':
          await env.MAINT.send({ v: 1, tenant: b.tenant })
          return json(200, { sent: b.tenant })
        default:
          return json(400, { error: `unknown op ${b.op}` })
      }
    } catch (e) {
      return json(500, { error: String(e?.message ?? e).slice(0, 500) })
    }
  },
}
