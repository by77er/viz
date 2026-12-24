/**
 * What it costs to have a new tenant's streams registered ahead of its senders (D111), counted in
 * workerd on the real control, edge, shard and ledger code: SQLite rows written (each statement's
 * `rowsWritten`, index entries included, and one for each alarm set, which is how Cloudflare bills
 * them), calls into Durable Objects, and R2's PUTs and LISTs (both class A operations). The same
 * creation without the call is the comparison. The longer the ledger takes to log the registrations,
 * the more often it is asked, and a shard sets its alarm for each question; so the creation is counted
 * twice, with an R2 that answers at once and with one whose PUT takes 0.4 s, the longest seen on
 * Cloudflare (AGENTS.md). What Cloudflare counted: spikes/s27-registration/. The bounds at the end are
 * there so that the cost cannot grow unnoticed.
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { Tenant } from '../../../control/src/tenant'
import { shardStub } from '../../../flush/test/helpers'
import { Ledger } from '../../../ledger/src/ledger'
import { type PoolMap, shardName, signalPool, tenantSlots } from '../../../shard/src/pool'
import { Shard } from '../../../shard/src/shard'
import type { E2EEnv } from './worker'

const E = env as unknown as E2EEnv
const SHARED = JSON.parse(E.DEFAULT_POOL!) as PoolMap
const POOLS = [SHARED, signalPool(SHARED, 'traces')!, signalPool(SHARED, 'logs')!]
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const tenantStub = (name: string) => (E.TENANT as unknown as DurableObjectNamespace<Tenant>).get(E.TENANT.idFromName(name) as DurableObjectId)

type Part = 'control' | 'shard' | 'ledger'
type What = 'rows' | 'calls' | 'R2 PUT' | 'R2 LIST'
let counts: Record<string, number> = {}
let lastAt = 0
/** How much longer each R2 PUT takes than the local one, ms. */
let putTakes = 0
function count(part: Part | '?', what: What, by = 1): void {
  if (by === 0) return
  counts[`${part} ${what}`] = (counts[`${part} ${what}`] ?? 0) + by
  lastAt = Date.now()
}
/** Whose code is running: the source directory nearest to the statement in the call stack. */
function part(): Part | '?' {
  return (/\/(control|shard|ledger)\/src\//.exec(new Error().stack ?? '')?.[1] as Part | undefined) ?? '?'
}
type Method = (this: unknown, ...args: unknown[]) => unknown
/** Call `note` whenever `proto[name]` is called, with what it returned. */
function spy(proto: object, name: string, note: (returned: unknown) => void): void {
  const at = proto as Record<string, Method>
  const real = at[name]!
  at[name] = function (this: unknown, ...args: unknown[]) {
    const out = real.apply(this, args)
    note(out)
    return out
  }
}

beforeAll(async () => {
  ;(Error as unknown as { stackTraceLimit: number }).stackTraceLimit = 50
  const [sql, storage] = await runInDurableObject(shardStub(shardName(SHARED, 0)), (_i, s) => [Object.getPrototypeOf(s.storage.sql) as object, Object.getPrototypeOf(s.storage) as object])
  spy(sql, 'exec', (cursor) => {
    const p = part()
    // A statement that returns rows has written them all once it is read, which is in the same turn.
    queueMicrotask(() => count(p, 'rows', (cursor as { rowsWritten: number }).rowsWritten))
  })
  spy(storage, 'setAlarm', () => count(part(), 'rows'))
  const bucket = Object.getPrototypeOf(E.BUCKET) as Record<string, Method>
  spy(bucket, 'list', () => count(part(), 'R2 LIST'))
  const put = bucket.put!
  bucket.put = function (this: unknown, ...args: unknown[]) {
    count(part(), 'R2 PUT')
    return putTakes ? sleep(putTakes).then(() => put.apply(this, args)) : put.apply(this, args)
  }
  for (const [cls, p, names] of [[Tenant, 'control', ['provision', 'alarm']], [Shard, 'shard', ['ensureStream', 'alarm']], [Ledger, 'ledger', ['registerStream', 'loggedWatermarks', 'alarm']]] as const) {
    for (const name of names) spy(cls.prototype, name, () => count(p, 'calls'))
  }
  // The shared pool's shards serve tenants already: opening their storage is not this tenant's cost.
  for (const pool of POOLS) for (let slot = 0; slot < pool.slots; slot++) await shardStub(shardName(pool, slot)).describe('nobody')
})

/** Create a tenant and wait until nothing more happens on its account. */
async function creation(name: string, ahead: boolean): Promise<Record<string, number>> {
  if (!ahead) await runInDurableObject(tenantStub(name), (i: Tenant) => { i.streams = undefined })
  await sleep(1500)
  counts = {}
  lastAt = Date.now()
  await tenantStub(name).provision(name)
  while (Date.now() - lastAt < 3000) await sleep(100)
  return counts
}

it('a new tenant: what registering its streams ahead adds, in rows, calls and R2 operations', async () => {
  const run = Date.now().toString(36)
  const without = await creation(`cost-a-${run}`, false)
  const ahead = await creation(`cost-b-${run}`, true)
  putTakes = 400
  const slowly = await creation(`cost-c-${run}`, true)
  putTakes = 0
  const streams = POOLS.reduce((k, pool) => k + tenantSlots(pool, `cost-b-${run}`).length, 0)
  console.log(`a new tenant, ${streams} streams: ${JSON.stringify({ without, ahead, 'ahead, a PUT takes 0.4 s': slowly })}`)
  for (const c of [without, ahead, slowly]) expect(Object.keys(c).filter((k) => k.startsWith('?')), 'everything was counted for one of the three').toEqual([])
  // Without the call nothing outside control happens; with it, control itself does the same.
  expect(Object.keys(without).filter((k) => !k.startsWith('control'))).toEqual([])
  for (const [name, c] of [[`cost-b-${run}`, ahead], [`cost-c-${run}`, slowly]] as const) {
    expect(c['control rows']).toBe(without['control rows'])
    for (const pool of POOLS) for (const slot of tenantSlots(pool, name)) expect((await shardStub(shardName(pool, slot)).describe(name))!.registered).toBe(true)
    // At least one call to each shard, and one from each to the ledger.
    expect(c['shard calls']).toBeGreaterThanOrEqual(streams)
    expect(c['ledger calls']).toBeGreaterThanOrEqual(streams)
    expect((c['shard rows'] ?? 0) + (c['ledger rows'] ?? 0), 'rows written for the streams').toBeLessThanOrEqual(35 * streams)
    expect((c['ledger R2 PUT'] ?? 0) + (c['ledger R2 LIST'] ?? 0), 'class A operations').toBeLessThanOrEqual(10)
  }
}, 60_000)
