/**
 * S28, part 2: the maintenance consumer of viz-ingest under a CPU limit that one of its merges cannot
 * keep. Shard, ledger, flush, compaction and deletion are viz's own; only the publisher is a stand-in,
 * which counts who nudged it and releases every removed file at once. Keyed, and idle after DEADLINE.
 *
 *   POST /seed?tenant=…&shape=…&i=…&batches=…   the i-th flush file of a shape (or its first batches), through a shard and a flush
 *   POST /merge?tenant=…                         the tenant's merges now, by themselves: leaves files to delete
 *   POST /send?tenants=a,b,c                     one maintenance message for each, together
 *   POST /state?tenant=…                         live files, what waits for deletion, noted merges, nudges
 *   POST /throw?where=request|object             an exception that nothing catches, in this Worker's handler or in an object's:
 *                                                is it in the logs when invocations have no log of their own?
 */
import { DurableObject } from 'cloudflare:workers'
import { compactTenant } from '../../../compact/src/compact'
import { TABLES } from '../../../contracts/ledger'
import { engine, flushTenant } from '../../../flush/src/index'
import { Ledger } from '../../../ledger/src/ledger'
import { Shard } from '../../../shard/src/shard'
import { failedMergesKey } from '../../../stack/src/failed'
import { type MaintMessage, consumeMaintBatch, maintMarkerKey } from '../../../stack/src/maintain'
import { SHAPES } from '../probe/shapes'

export { Ledger, Shard }

interface Env {
  SHARD: DurableObjectNamespace<Shard>
  LEDGER: DurableObjectNamespace<Ledger>
  PUBLISHER: DurableObjectNamespace<StandIn>
  BUCKET: R2Bucket
  CONFIG: KVNamespace
  MAINT_QUEUE: Queue<MaintMessage>
  CELL: string
  KEY: string
  DEADLINE: string
}

/** The publisher as maintenance sees it. */
export class StandIn extends DurableObject<Env> {
  async notify(tenants: string[]): Promise<void> {
    for (const t of tenants) await this.ctx.storage.put(`nudge:${t}:${Date.now()}`, 1)
  }
  async safeToDelete(tenant: string): Promise<string[]> {
    return (await this.env.LEDGER.get(this.env.LEDGER.idFromName(tenant)).deletable({ minAgeMs: 0, limit: 1000 })).tombstones.map((t) => t.key)
  }
  async acknowledgeDeleted(): Promise<void> {}
  async fail(): Promise<void> {
    throw new Error('s28: thrown in an object')
  }
  async nudges(tenant: string): Promise<string[]> {
    return [...(await this.ctx.storage.list({ prefix: `nudge:${tenant}:` })).keys()].map((k) => new Date(Number(k.split(':')[2])).toISOString())
  }
}

const live = (env: Env) => Date.now() < Date.parse(env.DEADLINE)
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>))].map((x) => x.toString(16).padStart(2, '0')).join('')

async function seed(env: Env, tenant: string, shape: string, i: number, batches: number) {
  const s = SHAPES[shape]!
  const name = { metric: 's28/0', spans: 's28/traces/0', logs: 's28/logs/0' }[s.kind]
  const shard = env.SHARD.get(env.SHARD.idFromName(name))
  for (const payload of s.batches(i).slice(0, batches)) {
    const r = await shard.append({ tenant, epoch: 1, fingerprint: await hex(payload), payload, rows: new DataView(payload.buffer, payload.byteOffset).getUint32(8, true) })
    if (r.status !== 'ok') return { status: r.status }
  }
  await shard.seal(tenant)
  const f = await flushTenant(env, engine, tenant, name)
  return { status: f.status, files: f.segments.flatMap((x) => x.files.map((y) => ({ table: y.table, rows: y.rows, bytes: y.bytes }))) }
}

async function state(env: Env, tenant: string) {
  const ledger = env.LEDGER.get(env.LEDGER.idFromName(tenant))
  const files: Record<string, [level: number, rows: number, bytes: number][]> = {}
  for (const table of TABLES) {
    const plan = await ledger.plan({ table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
    if (plan.files.length > 0) files[table] = plan.files.map((f) => [f.level, f.rows, f.bytes])
  }
  return {
    tenant, files,
    toDelete: (await ledger.deletable({ minAgeMs: 0, limit: 1000 })).tombstones.length,
    noted: await env.CONFIG.get(failedMergesKey(tenant), 'json'),
    marker: (await env.CONFIG.getWithMetadata(maintMarkerKey(tenant))).metadata,
    nudges: await env.PUBLISHER.get(env.PUBLISHER.idFromName(env.CELL)).nudges(tenant),
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (!live(env)) return new Response('past the deadline', { status: 410 })
    if (!env.KEY || req.headers.get('x-key') !== env.KEY || req.method !== 'POST') return new Response('no', { status: 403 })
    const u = new URL(req.url)
    const q = (k: string) => u.searchParams.get(k) ?? ''
    if (u.pathname === '/throw' && q('where') === 'request') throw new Error('s28: thrown in a request')
    try {
      if (u.pathname === '/throw') await env.PUBLISHER.get(env.PUBLISHER.idFromName(env.CELL)).fail()
      if (u.pathname === '/seed') return Response.json(await seed(env, q('tenant'), q('shape'), Number(q('i')), Number(q('batches') || 99)))
      if (u.pathname === '/merge') return Response.json((await compactTenant(env, engine, q('tenant'), { maxSteps: 8 })).steps.map((s) => s.status))
      if (u.pathname === '/state') return Response.json(await state(env, q('tenant')))
      if (u.pathname === '/send') {
        await env.MAINT_QUEUE.sendBatch(q('tenants').split(',').map((tenant) => ({ body: { v: 1, tenant } })))
        return Response.json({ sent: q('tenants') })
      }
      return new Response('seed, merge, send or state', { status: 404 })
    } catch (e) {
      return Response.json({ error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : String(e) }, { status: 500 })
    }
  },
  /** viz-ingest's consumer, with its defaults but for the hour that a removed file waits. What it acknowledges is printed as it happens. */
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    if (!live(env)) return batch.ackAll()
    console.log(JSON.stringify({ s28: 'batch', messages: batch.messages.map((m) => ({ tenant: (m.body as MaintMessage).tenant, attempts: m.attempts, wrote: (m.body as MaintMessage).wrote })) }))
    for (const m of batch.messages) {
      const ack = m.ack.bind(m)
      m.ack = () => (console.log(JSON.stringify({ s28: 'ack', tenant: (m.body as MaintMessage).tenant, attempts: m.attempts })), ack())
    }
    await consumeMaintBatch(batch, env, engine, { deleteGraceMs: 0 })
  },
} satisfies ExportedHandler<Env>
