/**
 * Registration before writes (D61; spec/README.md "Proposed fixes", R2, with the changes of
 * design/reviews/registration-before-writes.md), the shard's half, against the real ledger:
 *
 *   spec test 1 (R1_safety, shard half)   a new stream's appends are refused `registering`, with
 *                                          nothing stored, until the ledger's answer is LOGGED (a
 *                                          committed registration is not enough); evictions of both
 *                                          objects between every step
 *   review M-1                             refused at once, holding nothing; one tenant's slow
 *                                          ledger blocks no other tenant of the pooled shard; at
 *                                          most one call per stream at a time whatever senders do
 *   review M-2 (the shard's side)          the refusal is a retryable scope of its own, never that
 *                                          of a full buffer
 *   spec test 3 (LIVE_R2, shard half)      a tail read naming a lost stream starts and registers a
 *                                          fresh one and names it
 *   review m-1, m-5, m-7                   the alert, the cap on calls in flight, S5 healing
 *   skew and rollback                      a ledger of the release before D61 (no `logged`); the
 *                                          shard release before D61 on the same storage, and back
 *   registered ahead of its senders (D111) a stream that holds nothing costs the shard's others nothing
 *   ledgers that are slow or silent (D111) few alarms, nobody else held up (whose turn it is), nothing
 *                                          lost with the instance, and a stream open soon after its ledger
 *                                          has logged it
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { listen } from '../../contracts/test/listen'
import type { Ledger } from '../../ledger/src/ledger'
import { type AppendResult, DEFAULT_CONFIG, SHARD_SCHEMA, Shard, type ShardConfig } from '../src/shard'
import { Shard as ShardPrereg } from '../bench/prereg/shard'

type Stub = DurableObjectStub<Shard>
type LedgerStub = DurableObjectStub<Ledger>
let n = 0
const id = () => `${Date.now().toString(36)}-${n++}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Registration mode `logged`, with a short backoff so a test need not wait long for one, and a first call that waits as long as any, unless it says otherwise. */
const LOGGED: Partial<ShardConfig> = { registration: 'logged', registerBackoffMs: 20, registerBackoffMaxMs: 200, registerFirstTimeoutMs: 600_000 }

async function setup(cfg: Partial<ShardConfig> = {}): Promise<{ s: Stub; name: string; tenant: string; l: LedgerStub }> {
  const name = `reg-${id()}/0`
  const tenant = `t-${id()}`
  const s = env.SHARD.get(env.SHARD.idFromName(name))
  await s.configure({ ...LOGGED, ...cfg })
  return { s, name, tenant, l: env.LEDGER.get(env.LEDGER.idFromName(tenant)) }
}
const put = (s: Stub, tenant: string, fp: string, bytes = 64): Promise<AppendResult> =>
  s.append({ tenant, epoch: 1, fingerprint: fp, payload: new Uint8Array(bytes).fill(fp.length), rows: 1 })
const stored = (s: Stub, tenant: string) => runInDurableObject(s, (_i: Shard, st) => st.storage.sql.exec(`SELECT seq, fingerprint FROM batch WHERE tenant = ? ORDER BY seq`, tenant).toArray())
const ledgerIncarnation = async (l: LedgerStub, shard: string) => (await l.plan({ table: 'metric_samples', minTs: 1, maxTs: 0 })).watermarks.find((w) => w.shard === shard)?.incarnation

/** Until the shard holds a confirmed registration for `tenant` (its alarm retries on its own), or fail. */
async function registered(s: Stub, tenant: string, within = 10_000): Promise<number> {
  const until = Date.now() + within
  for (;;) {
    const d = await s.describe(tenant)
    if (d?.registered) return d.incarnation
    if (Date.now() > until) throw new Error(`not registered within ${within} ms: ${JSON.stringify(d)} ${JSON.stringify(await s.stats())}`)
    await sleep(20)
  }
}

/** A ledger namespace that the shard instance uses instead of `env.LEDGER` (lost on eviction). */
function wrappedLedgers(wrap: (tenant: string, real: LedgerStub) => Partial<Pick<Ledger, 'registerStream' | 'loggedWatermarks'>>) {
  return {
    idFromName: (name: string) => env.LEDGER.idFromName(name),
    get: (lid: DurableObjectId) => {
      const real = env.LEDGER.get(lid)
      const w = wrap(lid.name!, real)
      return { registerStream: w.registerStream ?? ((ref) => real.registerStream(ref)), loggedWatermarks: w.loggedWatermarks ?? (() => real.loggedWatermarks()) }
    },
  }
}
const useLedgers = (s: Stub, ns: unknown) => runInDurableObject(s, (inst: Shard) => { (inst as unknown as { ledgerNs: unknown }).ledgerNs = ns })

/**
 * The instance ends at once, in the middle of whatever it is doing (`evictDurableObject` waits for its
 * calls to end first). What it stored stays. Answers a stub for the next instance: the old one is broken.
 */
async function crash(s: Stub, name: string): Promise<Stub> {
  await runInDurableObject(s, (_i, st) => st.abort('a test ends this instance')).catch(() => undefined)
  return env.SHARD.get(env.SHARD.idFromName(name))
}
/** Until the shard knows that `tenant`'s stream is logged, draining the ledger's log all the while, as its own alarm does. */
async function loggedAndKnown(s: Stub, l: LedgerStub, tenant: string, within = 10_000): Promise<number> {
  for (const until = Date.now() + within; ; await sleep(20)) {
    await l.drain()
    const d = await s.describe(tenant)
    if (d?.registered) return d.incarnation
    if (Date.now() > until) throw new Error(`not registered within ${within} ms: ${JSON.stringify(d)} ${JSON.stringify(await s.stats())}`)
  }
}

afterEach(() => vi.restoreAllMocks())

describe('spec test 1 (R1_safety, the shard half): nothing is acknowledged before the registration is LOGGED', () => {
  it('refused `registering` with nothing stored while the ledger has only committed it; accepted once logged; both objects evicted between every step', async () => {
    const { s, name, tenant, l } = await setup()
    // An object not running (nothing woke it since the last eviction) has nothing to evict.
    const evict = (x: Stub | LedgerStub) => evictDurableObject(x).catch((e: Error) => { if (!/not currently running/.test(e.message)) throw e })
    const evictBoth = async () => {
      await evict(s)
      await evict(l)
    }
    // Step 1: the first append of a new stream. Refused at once; the registration starts.
    const first = await put(s, tenant, 'b0')
    expect(first).toMatchObject({ status: 'backpressure', scope: 'registering' })
    expect(await stored(s, tenant)).toEqual([])
    await evictBoth()
    // The ledger has (or will have) the registration committed, not logged.
    const inc = (await s.describe(tenant))!.incarnation
    expect(await s.ensureStream(tenant)).toEqual({ incarnation: inc, registered: false })
    expect(await ledgerIncarnation(l, name)).toBe(inc)
    expect(await l.registerStream({ shard: name, incarnation: inc })).toMatchObject({ logged: false })
    await evictBoth()
    // Step 2: R1 would acknowledge here (committed). R2 refuses, again with nothing stored.
    expect(await put(s, tenant, 'b0')).toMatchObject({ status: 'backpressure', scope: 'registering' })
    expect(await stored(s, tenant)).toEqual([])
    await evictBoth()
    // The ledger logs the registration; the shard learns it in the background (its alarm).
    await l.drain()
    await evictBoth()
    expect(await registered(s, tenant)).toBe(inc)
    await evictBoth()
    // Step 3: the retry is accepted, as seq 1 of the registered incarnation.
    expect(await put(s, tenant, 'b0')).toMatchObject({ status: 'ok', incarnation: inc, seq: 1, duplicate: false })
    await evictBoth()
    expect(await put(s, tenant, 'b0')).toMatchObject({ status: 'ok', seq: 1, duplicate: true })
    expect((await stored(s, tenant)).map((r) => r.fingerprint)).toEqual(['b0'])
    // And the ledger's plan names the stream: whatever the ledger loses now, it names it (the
    // registration is in R2), which is what a query needs (spec statement 1).
    await runInDurableObject(l, async (_i, st) => { await st.storage.deleteAll() })
    await evictDurableObject(l)
    expect(await ledgerIncarnation(l, name)).toBe(inc)
  })

  it('a ledger rebuild that rolls back a committed registration: the shard re-registers (still not logged), and accepts only once that is logged', async () => {
    const { s, name, tenant, l } = await setup()
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    const { incarnation: inc } = await s.ensureStream(tenant)
    expect(await ledgerIncarnation(l, name)).toBe(inc)
    // LEDGER STORAGE LOSS before its drain: the rebuild has no trace of the stream.
    await runInDurableObject(l, async (_i, st) => { await st.storage.deleteAll() })
    await evictDurableObject(l)
    expect(await ledgerIncarnation(l, name)).toBeUndefined()
    // The shard keeps asking; the next answer registers it again (committed only): still refused.
    expect(await s.ensureStream(tenant)).toEqual({ incarnation: inc, registered: false })
    expect(await ledgerIncarnation(l, name)).toBe(inc)
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    await l.drain()
    expect(await registered(s, tenant)).toBe(inc)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok', incarnation: inc })
  })
})

describe('review M-1: the registration is off the append path', () => {
  it('a tenant whose ledger hangs is refused at once and holds nothing; another tenant of the same shard is not slowed; one call per stream at a time', async () => {
    // The slow tenant's ledger answers only when the test opens its gate, after every append has
    // been answered, so an append that waited for it would never be answered. (Until 2026-12-09 the
    // ledger slept 3 s and the test timed the appends against 1.5 s and 2.5 s, which a loaded runner
    // can exceed.) The registration timeout is longer than any run: the gate alone decides.
    const { s } = await setup({ registerTimeoutMs: 600_000 })
    const slow = `slow-${id()}`
    const fast = `fast-${id()}`
    // `fast` is registered before the slow ledger appears.
    expect(await put(s, fast, 'warm')).toMatchObject({ scope: 'registering' })
    await s.ensureStream(fast)
    await env.LEDGER.get(env.LEDGER.idFromName(fast)).drain()
    await registered(s, fast)
    let calls = 0
    let hanging = 0
    let open = () => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    await useLedgers(s, wrappedLedgers((tenant, real) => (tenant === slow
      ? { registerStream: async (ref) => { calls++; hanging++; await gate; hanging--; return real.registerStream(ref) } }
      : {})))
    /** `p`, or a failure after `ms`: only a detector of an append that waits for the gate, which never opens before the end. */
    const answered = <T>(p: Promise<T>, ms = 20_000) =>
      Promise.race([p, sleep(ms).then(() => { throw new Error(`not answered within ${ms} ms: an append waited for the hanging ledger`) })])
    try {
      // Every append of the slow tenant: refused, without waiting for its ledger.
      const slowOnes = await answered(Promise.all(Array.from({ length: 40 }, (_, i) => put(s, slow, `s${i}`, 50_000))))
      for (const r of slowOnes) expect(r).toMatchObject({ status: 'backpressure', scope: 'registering' })
      // Its one registration call is made in the background and hangs.
      for (let i = 0; hanging === 0; i++) {
        expect(i, 'the slow registration call never started').toBeLessThan(2_000)
        await sleep(10)
      }
      // Every append of the other tenant (and more of the slow one's): answered while that call hangs.
      const [fastOnes, more] = await answered(Promise.all([
        Promise.all(Array.from({ length: 40 }, (_, i) => put(s, fast, `f${i}`, 50_000))),
        Promise.all(Array.from({ length: 10 }, (_, i) => put(s, slow, `t${i}`, 50_000))),
      ]))
      for (const r of fastOnes) expect(r).toMatchObject({ status: 'ok' })
      for (const r of more) expect(r).toMatchObject({ status: 'backpressure', scope: 'registering' })
      expect(hanging).toBe(1)
      expect(calls).toBe(1) // single-flight: 50 appends, one call
      // Nothing of the refused appends is held: not in flight, not pending, not stored.
      const st = await s.stats()
      expect([st.inFlight, st.pendingBytes]).toEqual([0, 0])
      expect(st.refusedRegistering).toBeGreaterThanOrEqual(50)
      expect(await stored(s, slow)).toEqual([])
    } finally {
      open()
    }
  })

  it('concurrent reads after a loss and concurrent ensureStream calls of one stream share one ledger call', async () => {
    const { s, tenant } = await setup({ registerTimeoutMs: 4_000 })
    let calls = 0
    await useLedgers(s, wrappedLedgers((_t, real) => ({ registerStream: async (ref) => { calls++; await sleep(300); return real.registerStream(ref) } })))
    const reads = await Promise.all(Array.from({ length: 5 }, () => s.tailRead(tenant, 42, 0)))
    expect(new Set(reads.map((r) => JSON.stringify(r))).size).toBe(1)
    expect(calls).toBe(1)
    const ensured = await Promise.all(Array.from({ length: 5 }, () => s.ensureStream(tenant)))
    expect(new Set(ensured.map((r) => r.incarnation)).size).toBe(1)
    expect(calls).toBe(2)
  })

  it('with the default pauses, a sender that hammers a new stream makes one ledger call per pause, not one per append', async () => {
    const { s, tenant } = await setup({ registerBackoffMs: 250, registerBackoffMaxMs: 30_000 })
    let calls = 0
    await useLedgers(s, wrappedLedgers((_t, real) => ({ registerStream: (ref) => { calls++; return real.registerStream(ref) } })))
    const t0 = Date.now()
    for (let i = 0; i < 100; i++) expect(await put(s, tenant, `h${i}`)).toMatchObject({ scope: 'registering' })
    const made = calls
    const elapsed = Date.now() - t0
    // A call starts at least 250 ms after the one before it ended, however slow the runner; one per
    // append would be 100.
    expect(made).toBeGreaterThanOrEqual(1)
    expect(made).toBeLessThanOrEqual(1 + Math.floor(elapsed / 250))
  })
})

describe('review M-2 (the shard\'s side): the refusal is its own retryable scope', () => {
  it('`backpressure` with scope `registering`, never `tenant` or `shard` (a full buffer); it says to come back when the registration is usually done, then every registerRetryAfterMs, each with up to as much again of jitter', async () => {
    const { s, tenant } = await setup({ registerRetryAfterMs: 200, registerExpectedMs: 1_500 })
    const t0 = Date.now()
    let since = Infinity // when the registration began: within the first append
    const refusedFor = async (fp: string) => {
      const from = Date.now()
      const r = await put(s, tenant, fp)
      since = Math.min(since, Date.now())
      expect(r).toMatchObject({ status: 'backpressure', scope: 'registering' })
      return { from, to: Date.now(), ms: (r as Extract<AppendResult, { status: 'backpressure' }>).retryAfterMs }
    }
    for (let i = 0; i < 20; i++) {
      const { from, to, ms } = await refusedFor(`r${i}`)
      expect(ms).toBeGreaterThanOrEqual(Math.max(200, 1_500 - (to - t0)))
      expect(ms).toBeLessThan(Math.max(200, 1_500 - (from - since)) + 200)
    }
    // Later than usual: no longer told to wait for what should have been done by now.
    await sleep(since + 1_600 - Date.now())
    for (let i = 0; i < 20; i++) {
      const { ms } = await refusedFor(`s${i}`)
      expect(ms).toBeGreaterThanOrEqual(200)
      expect(ms).toBeLessThan(400)
    }
  })
})

describe('spec test 3 (LIVE_R2, the shard half): a read naming a lost stream starts and registers a fresh one', () => {
  it('after a storage loss the shard answers `incarnation_mismatch` naming a fresh, newer stream that the ledger has registered; read from 0 it is empty; once logged it takes writes', async () => {
    const { s, name, tenant, l } = await setup()
    await put(s, tenant, 'b0')
    const { incarnation: old } = await s.ensureStream(tenant)
    await l.drain()
    await registered(s, tenant)
    expect(await put(s, tenant, 'b0')).toMatchObject({ status: 'ok', incarnation: old })
    expect(await put(s, tenant, 'b1')).toMatchObject({ status: 'ok', incarnation: old })
    // SHARD STORAGE LOSS; the tenant sends nothing more here.
    await runInDurableObject(s, async (_i, st) => { await st.storage.deleteAll() })
    await evictDurableObject(s)
    await s.configure(LOGGED)
    const r = await s.tailRead(tenant, old, 0)
    expect(r.status).toBe('incarnation_mismatch')
    const fresh = (r as { incarnation: number }).incarnation
    expect(fresh).toBeGreaterThan(old)
    // The registration was made before the answer: the next plan names the fresh stream.
    expect(await ledgerIncarnation(l, name)).toBe(fresh)
    // Concurrent reads are answered with the same fresh stream.
    expect(await Promise.all([s.tailRead(tenant, old, 0), s.tailRead(tenant, old, 0)])).toEqual([r, r])
    expect(await s.tailRead(tenant, fresh, 0)).toMatchObject({ status: 'ok', incarnation: fresh, batches: [] })
    await evictDurableObject(s)
    await l.drain()
    expect(await registered(s, tenant)).toBe(fresh)
    expect(await put(s, tenant, 'b2')).toMatchObject({ status: 'ok', incarnation: fresh, seq: 1 })
  })

  it('a fresh stream whose registration call was lost with the instance is registered by the alarm, from storage', async () => {
    const { s, name, tenant, l } = await setup()
    let calling = false
    await useLedgers(s, wrappedLedgers(() => ({ registerStream: () => { calling = true; return new Promise(() => {}) } }))) // never answers
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    while (!calling) await sleep(5)
    const next = await crash(s, name) // the hanging call goes with the instance
    expect(await runInDurableObject(next, (_i, st) => st.storage.getAlarm())).not.toBeNull()
    expect(await ledgerIncarnation(l, name), 'the lost call never reached the ledger').toBeUndefined()
    expect(await runDurableObjectAlarm(next)).toBe(true)
    expect(await loggedAndKnown(next, l, tenant)).toBeGreaterThan(0)
  })
})

describe('review m-1, m-5, m-7', () => {
  it('m-1: a registration the ledger cannot log is reported once it has waited registerAlertMs (stats and an error line), and when it is logged', async () => {
    const { s, name, tenant, l } = await setup({ registerAlertMs: 0 })
    const { lines, stop } = listen()
    onTestFinished(stop)
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    await s.ensureStream(tenant) // the ledger commits, never drains (its drain is test-driven here)
    await s.ensureStream(tenant)
    const st = await s.stats()
    expect(st.registering).toBe(1)
    expect(st.registeringForMs).toBeGreaterThanOrEqual(0)
    const said = () => lines.filter((x) => x.event === 'shard.registration')
    expect(said()).toMatchObject([{ level: 'error', state: 'starts', shard: name, tenant, refusing: true, calls: 1 }])
    // Logged after all: that is said too.
    await l.drain()
    expect(await s.ensureStream(tenant)).toMatchObject({ registered: true })
    expect(said().slice(1)).toMatchObject([{ level: 'log', state: 'over', since: said()[0]!.since, shard: name, tenant }])
  })

  it('m-5: at most maxRegistrations calls in flight per shard, over all tenants', async () => {
    const { s } = await setup({ maxRegistrations: 2, registerTimeoutMs: 5_000 })
    let now = 0
    let most = 0
    await useLedgers(s, wrappedLedgers((_t, real) => ({ registerStream: async (ref) => { most = Math.max(most, ++now); await sleep(300); now--; return real.registerStream(ref) } })))
    const tenants = Array.from({ length: 6 }, (_, i) => `cap${i}-${id()}`)
    await Promise.all(tenants.map((t) => s.ensureStream(t)))
    expect(most).toBe(2)
  })

  it('m-7 (spec S5): a new stream below the ledger\'s incarnation (a clock stepped back) holds nothing, so it starts again above it and is registered', async () => {
    const { s, name, tenant, l } = await setup()
    const { lines, stop } = listen()
    onTestFinished(stop)
    // The ledger already has a newer incarnation of this stream than any the shard's clock can make now.
    const theirs = (Date.now() + 86_400_000) * 1024
    await l.registerStream({ shard: name, incarnation: theirs })
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    const first = await s.ensureStream(tenant) // the registration was refused: renumbered
    const healed = (await s.describe(tenant))!.incarnation
    expect(healed).toBe(theirs + 1)
    expect(first.registered).toBe(false)
    await s.ensureStream(tenant)
    expect(await ledgerIncarnation(l, name)).toBe(theirs + 1)
    await l.drain()
    expect(await registered(s, tenant)).toBe(theirs + 1)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok', incarnation: theirs + 1 })
    expect(lines.filter((x) => x.event === 'shard.stream_restarted')).toMatchObject([{ shard: name, tenant, ledger: theirs, next: theirs + 1 }])
  })

  it('m-7: a stream that holds acknowledged rows (from before D61) is never renumbered: the ledger keeps refusing it, as before', async () => {
    const { s, name, tenant, l } = await setup({ registration: 'lazy' })
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' }) // lazy: rows, never registered
    const mine = (await s.describe(tenant))!.incarnation
    await l.registerStream({ shard: name, incarnation: mine + 1_000_000 })
    await s.configure({ registration: 'logged' })
    expect(await s.ensureStream(tenant)).toEqual({ incarnation: mine, registered: false })
    expect((await s.describe(tenant))!.incarnation).toBe(mine)
  })
})

describe('skew and rollback (contracts/COMPATIBILITY.md; shard/README.md "Rollout")', () => {
  it('a ledger of the release before D61 answers without `logged`: never taken as logged; once the ledger runs this release, the stream is accepted', async () => {
    const { s, name, tenant } = await setup()
    // The tenant's ledger runs the release before D61 (on its own namespace here).
    await useLedgers(s, env.LEDGER_PREREG)
    const old = env.LEDGER_PREREG.get(env.LEDGER_PREREG.idFromName(tenant))
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    const inc = (await s.ensureStream(tenant)).incarnation
    await old.drain()
    expect(await old.registerStream({ shard: name, incarnation: inc })).toEqual({ version: expect.any(Number), previousIncarnation: null })
    expect(await s.ensureStream(tenant)).toEqual({ incarnation: inc, registered: false })
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    // The ledger object takes this release's code (here: the shard's own namespace again).
    await evictDurableObject(s)
    await s.ensureStream(tenant)
    await env.LEDGER.get(env.LEDGER.idFromName(tenant)).drain()
    expect(await registered(s, tenant)).toBe(inc)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' })
  })

  it('rollback to the shard release before D61 on the same storage, and roll-forward: every stream accepts afterwards; a confirmed registration stays confirmed', async () => {
    const { s, tenant, l } = await setup()
    const t2 = `${tenant}-b`
    const t3 = `${tenant}-c`
    // This release: `tenant` registered and written; `t3` new, refused (registration pending).
    await put(s, tenant, 'a0')
    await s.ensureStream(tenant)
    await l.drain()
    await registered(s, tenant)
    expect(await put(s, tenant, 'a0')).toMatchObject({ status: 'ok' })
    expect(await put(s, t3, 'c0')).toMatchObject({ scope: 'registering' })
    // ROLLBACK: the release before D61 opens the same storage (schema 2 or later, compat 1: it may) and
    // takes writes lazily: into `tenant`, into a stream it creates for `t2`, and into `t3`'s
    // unregistered stream.
    await runInDurableObject(s, async (_i: Shard, st) => {
      const old = new ShardPrereg(st, {} as never)
      for (const [t, fp] of [[tenant, 'a1'], [t2, 'b0'], [t3, 'c0']] as const) {
        expect(await old.append({ tenant: t, epoch: 1, fingerprint: fp, payload: new Uint8Array(64).fill(fp.length), rows: 1 }), `${t} under N`).toMatchObject({ status: 'ok' })
      }
      // This release's schema, not lowered by the older code (since D72: 3).
      expect(st.storage.sql.exec(`SELECT version, compat FROM viz_schema`).one()).toMatchObject({ version: SHARD_SCHEMA.migrations.length, compat: 1 })
    })
    // ROLL FORWARD.
    await evictDurableObject(s)
    expect((await s.describe(tenant))!.registered).toBe(true) // N kept the row and its flag
    expect((await s.describe(t2))!.registered).toBe(false) // N's stream: never confirmed
    // Every stream accepts: `tenant` is confirmed; `t2` and `t3` hold acknowledged rows from N, so
    // refusing them would remove no exposure (they are confirmed in the background).
    expect(await put(s, tenant, 'a2')).toMatchObject({ status: 'ok' })
    expect(await put(s, t2, 'b1')).toMatchObject({ status: 'ok' })
    expect(await put(s, t3, 'c1')).toMatchObject({ status: 'ok' })
    // ...and are confirmed once their ledgers log the registrations.
    for (const t of [t2, t3]) {
      await s.ensureStream(t)
      await env.LEDGER.get(env.LEDGER.idFromName(t)).drain()
      await registered(s, t)
    }
  })

  it('without a LEDGER binding: lazy whatever the mode, and a read naming a lost stream is answered 0, as before D61', async () => {
    const { s, tenant } = await setup()
    await useLedgers(s, undefined)
    expect(await s.tailRead(tenant, 5, 0)).toEqual({ status: 'incarnation_mismatch', incarnation: 0 })
    expect(await s.ensureStream(tenant)).toEqual({ incarnation: 0, registered: false })
  })
})

/** Control registers a new tenant's streams before its senders write, so a shard of the shared pool holds one for every tenant it serves. */
describe('streams registered ahead of their senders (D111)', () => {
  /** SQL statements that `f` runs in the shard. */
  const statements = (s: Stub, f: (i: Shard) => Promise<unknown>) => runInDurableObject(s, async (i: Shard, st) => {
    const sql = st.storage.sql
    const real = sql.exec
    let k = 0
    sql.exec = function (this: unknown, q: string, ...args: unknown[]) {
      k++
      return real.call(sql, q, ...args)
    } as typeof sql.exec
    try {
      await f(i)
      return k
    } finally {
      sql.exec = real
    }
  })
  const appended = (s: Stub, tenant: string, fp: string) => statements(s, (i) => i.append({ tenant, epoch: 1, fingerprint: fp, payload: new Uint8Array(64).fill(1), rows: 1 }))
  /** Forty tenants' streams, registered and never written to; the shard loads them when it next starts. */
  async function idleBeside(s: Stub, tenant: string): Promise<string[]> {
    const idle = Array.from({ length: 40 }, (_, i) => `idle-${i}-${tenant}`)
    await runInDurableObject(s, (_i: Shard, st) => {
      for (const [i, t] of idle.entries()) st.storage.sql.exec(`INSERT INTO stream (tenant, incarnation, epoch, sealed_through, recorded_through, discarded_through, registered) VALUES (?, ?, 1, 0, 0, 0, ?)`, t, 1_000 + i, 1_000 + i)
    })
    return idle
  }

  it('those that hold nothing add no statement to another tenant\'s append, the alarm or the cron\'s question; one that is written to is looked after as any other', async () => {
    const { s, tenant, l } = await setup({ sealAgeMs: 0 })
    while (!(await s.ensureStream(tenant)).registered) await l.drain()
    const each = async (fp: string) => ({ append: await appended(s, tenant, fp), question: await statements(s, (i) => i.pendingTenants()), alarm: await statements(s, (i) => i.alarm()) })
    // The first append of an instance and the first seal of a shard do more: compare what comes after them.
    const restarted = async (fp: string) => {
      await evictDurableObject(s)
      await each(`${fp}-first`)
      return each(fp)
    }
    const alone = await restarted('a')
    expect(alone.append).toBeGreaterThan(0)
    const idle = await idleBeside(s, tenant)
    expect(await restarted('b')).toEqual(alone)
    expect((await s.describe(idle[39]!))!.registered).toBe(true)

    // The first batch of one of them: sealed by the alarm, and named to the cron.
    expect(await put(s, idle[7]!, 'x')).toMatchObject({ status: 'ok', seq: 1 })
    await runInDurableObject(s, (i: Shard) => i.alarm())
    expect((await s.describe(idle[7]!))!.sealedThrough).toBe(1)
    expect((await s.pendingTenants()).map((p) => p.tenant)).toEqual(expect.arrayContaining([tenant, idle[7]!]))
  })

  it('nor to an append while no segment waits to be recorded, when the shard looks for one in every stream', async () => {
    const { s, tenant, l } = await setup()
    while (!(await s.ensureStream(tenant)).registered) await l.drain()
    const restarted = async (fp: string) => {
      await evictDurableObject(s)
      await appended(s, tenant, `${fp}-first`)
      return appended(s, tenant, fp)
    }
    const alone = await restarted('a')
    await idleBeside(s, tenant)
    expect(await restarted('b')).toBe(alone)
    expect((await s.describe(tenant))!.sealedThrough).toBe(0)
  })
})

/**
 * A registration waits for the tenant's ledger, which may be slow (it writes to R2), silent, or failing,
 * for one tenant or for many at once. With registration before writes on, that is every new stream's
 * business (D111), and the shard is shared.
 */
describe('ledgers that are slow, silent or failing (D111)', () => {
  const never = () => new Promise<never>(() => {})
  const SILENT = { registerStream: never, loggedWatermarks: never }
  type Reg = { at: number; since: number; inFlight: Promise<boolean> | null; attempts: number }
  const reg = (i: Shard, tenant: string) => (i as unknown as { regs: Map<string, Reg> }).regs.get(tenant)

  /** Alarms this shard runs, and alarms it sets, from here on, as long as this instance lives. */
  async function alarmsOf(s: Stub, name: string): Promise<{ run: number; set: number }> {
    const count = { run: 0, set: 0 }
    const real = Shard.prototype.alarm
    vi.spyOn(Shard.prototype, 'alarm').mockImplementation(function (this: Shard) {
      if ((this as unknown as { ctx: DurableObjectState }).ctx.id.name === name) count.run++
      return real.call(this)
    })
    await runInDurableObject(s, (_i, st) => {
      const set = st.storage.setAlarm.bind(st.storage)
      Object.defineProperty(st.storage, 'setAlarm', { configurable: true, value: (at: number) => { count.set++; return set(at) } })
    })
    return count
  }

  it('one silent ledger: an alarm for each deadline of its calls, not one after the other without a pause', async () => {
    const { s, name, tenant } = await setup({ registerTimeoutMs: 400, registerBackoffMaxMs: 1_000 })
    await useLedgers(s, wrappedLedgers(() => SILENT))
    const alarms = await alarmsOf(s, name)
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    // Its call takes 0.8 s (the registration, then the question what the ledger has of this shard), longer than the
    // 0.42 s after which it would be taken for lost.
    await sleep(3_000)
    expect(alarms.run).toBeGreaterThanOrEqual(2)
    expect(alarms.run).toBeLessThanOrEqual(15)
    expect(alarms.set).toBeLessThanOrEqual(30)
    expect((await s.stats()).registering).toBe(1)
  })

  it('forty new tenants at once whose ledgers take a while each: a few alarms, though most calls wait past their deadline for a slot', async () => {
    const { s, name } = await setup({ registerTimeoutMs: 400, maxRegistrations: 4 })
    await useLedgers(s, wrappedLedgers((_t, real) => ({ registerStream: async (ref) => { await sleep(150); return { ...(await real.registerStream(ref)), logged: true } } })))
    const tenants = Array.from({ length: 40 }, () => `t-${id()}`)
    const alarms = await alarmsOf(s, name)
    for (const t of tenants) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    for (const t of tenants) await registered(s, t, 20_000)
    expect(alarms.run).toBeGreaterThanOrEqual(2) // four calls at a time, 0.15 s each: 1.5 s, the deadline at 0.42 s
    expect(alarms.run).toBeLessThanOrEqual(25)
    expect(alarms.set).toBeLessThanOrEqual(50)
  })

  it('forty new tenants whose ledgers have not logged them yet are asked about together, a few times a second', async () => {
    const { s, name } = await setup({ registerBackoffMs: 250, registerBackoffMaxMs: 30_000 })
    const tenants = Array.from({ length: 40 }, () => `t-${id()}`)
    const alarms = await alarmsOf(s, name)
    const t0 = Date.now()
    for (const t of tenants) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    await sleep(2_000)
    const { run } = alarms
    // Each alarm asks for all that are due within the next quarter second, so the pause between two is about that long.
    expect(run).toBeGreaterThanOrEqual(3)
    expect(run).toBeLessThanOrEqual(3 + Math.ceil((Date.now() - t0) / 200))
  })

  it('silent ledgers hold up nobody else: another tenant\'s batch is sealed when it is due', async () => {
    const cfg = { sealAgeMs: 300, registerTimeoutMs: 60_000 }
    const { s: first, name, tenant, l } = await setup(cfg)
    await first.ensureStream(tenant)
    await loggedAndKnown(first, l, tenant)
    const silent = Array.from({ length: 6 }, () => `silent-${id()}`)
    const ledgers = wrappedLedgers((t) => (silent.includes(t) ? SILENT : {}))
    await useLedgers(first, ledgers)
    for (const t of silent) expect(await put(first, t, 'x')).toMatchObject({ scope: 'registering' })
    // Those calls go with their instance, so that it is the alarm that makes them again.
    const s = await crash(first, name)
    await useLedgers(s, ledgers)
    const t0 = Date.now()
    expect(await put(s, tenant, 'b0')).toMatchObject({ status: 'ok' })
    const segments = () => runInDurableObject(s, (_i, st) => st.storage.sql.exec(`SELECT COUNT(*) AS n FROM segment WHERE tenant = ?`, tenant).one().n as number)
    while ((await segments()) === 0) {
      expect(Date.now() - t0, 'the batch was not sealed').toBeLessThan(10_000)
      await sleep(50)
    }
    const calls = await runInDurableObject(s, (i: Shard) => silent.filter((t) => reg(i, t)?.inFlight).length)
    expect(calls, 'the alarm has asked for all six, and none has answered').toBe(6)
  })

  it('a call that the alarm started is made again by the next one when the instance goes in the middle of it', async () => {
    const { s: first, name, tenant, l } = await setup({ registerTimeoutMs: 60_000 })
    let s = first
    await useLedgers(s, wrappedLedgers(() => SILENT))
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    for (let i = 0; i < 3; i++) {
      s = await crash(s, name)
      await useLedgers(s, wrappedLedgers(() => SILENT))
      expect(await runDurableObjectAlarm(s), 'an alarm was set').toBe(true)
      const now = await runInDurableObject(s, async (inst: Shard, st) => ({ calling: !!reg(inst, tenant)?.inFlight, alarm: await st.storage.getAlarm() }))
      expect(now.calling, 'the alarm has begun a call and has not waited for it').toBe(true)
      expect(now.alarm, 'the next alarm is set while the call is in flight').not.toBeNull()
    }
    s = await crash(s, name)
    expect(await runDurableObjectAlarm(s)).toBe(true) // the real ledger now
    await loggedAndKnown(s, l, tenant)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' })
  })

  it.each([
    ['fail', { registerStream: () => Promise.reject(new Error('no storage')), loggedWatermarks: () => Promise.reject(new Error('no storage')) }],
    ['do not answer', SILENT],
  ])('ledgers that %s keep no slot: after ten of them, with four slots, a tenant whose ledger is well is registered', async (_how, bad) => {
    const { s, tenant, l } = await setup({ registerTimeoutMs: 100, maxRegistrations: 4 })
    const theirs = Array.from({ length: 10 }, () => `bad-${id()}`)
    await useLedgers(s, wrappedLedgers((t) => (theirs.includes(t) ? bad : {})))
    for (const t of theirs) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    await sleep(500) // each of them has been asked, and has failed
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    await loggedAndKnown(s, l, tenant)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' })
  })

  it('beside twelve new tenants whose ledgers never answer, one that comes last is let in after their first, short calls; and none of them is asked a second thing', async () => {
    const { s, tenant, l } = await setup({ registerTimeoutMs: 5_000, registerFirstTimeoutMs: 200, maxRegistrations: 4 })
    const silent = Array.from({ length: 12 }, () => `silent-${id()}`)
    let second = 0
    await useLedgers(s, wrappedLedgers((t) => (silent.includes(t) ? { registerStream: SILENT.registerStream, loggedWatermarks: () => (second++, SILENT.loggedWatermarks()) } : {})))
    for (const t of silent) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    const t0 = Date.now()
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    await loggedAndKnown(s, l, tenant)
    expect(Date.now() - t0, 'three rounds of 0.2 s and its own two calls').toBeLessThan(4_000)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' })
    expect(second).toBe(0)
  })

  it('a shard that has lost its storage lets all its tenants back in together: 300 of them write at once, and each is registered within seconds', async () => {
    const { s } = await setup()
    const first = new Map<string, number>()
    // Ledgers as they are on Cloudflare, or a little faster: 0.1 s a question, logged 0.3 s after the first.
    await useLedgers(s, wrappedLedgers((t) => ({
      registerStream: async () => {
        if (!first.has(t)) first.set(t, Date.now())
        await sleep(100)
        return { logged: Date.now() - first.get(t)! >= 300 } as never
      },
    })))
    const tenants = Array.from({ length: 300 }, () => `back-${id()}`)
    const t0 = Date.now()
    for (const t of tenants) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    const waiting = () => runInDurableObject(s, (i: Shard) => tenants.filter((t) => reg(i, t)).length)
    while ((await waiting()) > 0) {
      expect(Date.now() - t0, 'they are let in one after another').toBeLessThan(10_000)
      await sleep(50)
    }
    expect(await put(s, tenants.at(-1)!, 'x')).toMatchObject({ status: 'ok' })
  })

  it('ledgers that failed the last time leave a quarter of the slots free: beside ten that do not answer, a new tenant is let in at once', async () => {
    const { s, tenant, l } = await setup({ registerTimeoutMs: 60_000, registerFirstTimeoutMs: 50, maxRegistrations: 8 })
    const silent = Array.from({ length: 10 }, () => `silent-${id()}`)
    await useLedgers(s, wrappedLedgers((t) => (silent.includes(t) ? SILENT : {})))
    for (const t of silent) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    // How many calls to them are out for the second time; each lasts a minute.
    const again = () => runInDurableObject(s, (i: Shard) => silent.filter((t) => reg(i, t)!.attempts === 2 && reg(i, t)!.inFlight).length)
    for (const until = Date.now() + 10_000; (await again()) < 6; await sleep(50)) expect(Date.now(), 'the silent ledgers are not asked again').toBeLessThan(until)
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    await loggedAndKnown(s, l, tenant)
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' })
    expect(await again()).toBe(6)
  })

  it('a slot that a failing ledger leaves is free for the next one that failed', async () => {
    const { s } = await setup({ registerTimeoutMs: 50, registerFirstTimeoutMs: 50, maxRegistrations: 2 })
    const silent = Array.from({ length: 3 }, () => `silent-${id()}`)
    await useLedgers(s, wrappedLedgers(() => SILENT))
    for (const t of silent) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    const fewest = () => runInDurableObject(s, (i: Shard) => Math.min(...silent.map((t) => reg(i, t)!.attempts)))
    for (const until = Date.now() + 10_000; (await fewest()) < 4; await sleep(50)) expect(Date.now(), 'some of them are not asked any more').toBeLessThan(until)
  })

  it('new streams and those whose ledger has answered take turns, and the pause does not count the wait for the first slot', async () => {
    const { s } = await setup({ maxRegistrations: 1, registerBackoffMs: 20, registerBackoffMaxMs: 30_000 })
    const tenants = Array.from({ length: 16 }, () => `t-${id()}`)
    const last = tenants.at(-1)!
    const asked: string[] = []
    // Read where it is set: it is over after some 25 ms, and a busy machine would look too late.
    let pause: number | undefined
    const shard = Shard.prototype as unknown as { askAgain(tenant: string, r: Reg, failed: boolean): void }
    const real = shard.askAgain
    vi.spyOn(shard, 'askAgain').mockImplementation(function (this: Shard, tenant, r, failed) {
      real.call(this as never, tenant, r, failed)
      if (tenant === last) pause ??= r.at - Date.now()
    })
    await useLedgers(s, wrappedLedgers((t) => ({ registerStream: async () => { asked.push(t); await sleep(100); return { logged: false } as never } })))
    for (const t of tenants) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    for (const until = Date.now() + 20_000; pause === undefined; await sleep(10)) expect(Date.now(), 'the last one is never asked about').toBeLessThan(until)
    // How many of those that had been asked before had another question while the new ones had their first.
    const again = asked.indexOf(last) + 1 - tenants.length
    expect(again, 'they wait until the last new one has been asked').toBeGreaterThanOrEqual(5)
    expect(again, 'they go before the new ones').toBeLessThanOrEqual(tenants.length)
    // It waited 1.5 s or longer for its slot, and its ledger took 0.1 s: a quarter of that, not of all.
    expect(pause).toBeLessThan(200)
  })

  it('beside forty tenants whose ledgers answer and cannot log, a new one is asked about at once', async () => {
    // A quarter of the time they have waited is less than one round of questions takes, for the first four seconds: they always have one waiting.
    const { s, tenant, l } = await setup({ maxRegistrations: 4, registerBackoffMs: 20, registerBackoffMaxMs: 30_000 })
    const stuck = Array.from({ length: 40 }, () => `stuck-${id()}`)
    let calls = 0
    let before = -1
    await useLedgers(s, wrappedLedgers((t, real) => (stuck.includes(t)
      ? { registerStream: async () => { calls++; await sleep(100); return { logged: false } as never } }
      : { registerStream: (ref) => { if (before < 0) before = calls; return real.registerStream(ref) } })))
    for (const t of stuck) expect(await put(s, t, 'x')).toMatchObject({ scope: 'registering' })
    for (const until = Date.now() + 10_000; calls < 60; await sleep(10)) expect(Date.now(), 'the others are not asked about').toBeLessThan(until)
    let asked = 0 // until its write came
    expect(await runInDurableObject(s, (i: Shard) => { asked = calls; return i.append({ tenant, epoch: 1, fingerprint: 'x', payload: new Uint8Array(8), rows: 1 }) })).toMatchObject({ scope: 'registering' })
    await loggedAndKnown(s, l, tenant)
    expect(before - asked, 'calls to the others before the first to its ledger').toBeLessThanOrEqual(40) // about ten; two hundred if they went first
    expect(await put(s, tenant, 'x')).toMatchObject({ status: 'ok' })
  })

  it('a ledger that failed waits for the new ones, and with one slot it still has its turn', async () => {
    const { s } = await setup({ maxRegistrations: 1, registerBackoffMs: 20 })
    const [failing, slow, late] = ['failing', 'slow', 'late'].map((x) => `${x}-${id()}`) as [string, string, string]
    const asked: string[] = []
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    await useLedgers(s, wrappedLedgers((t) => ({
      registerStream: async () => {
        asked.push(t)
        if (t === failing) throw new Error('not now')
        if (t === slow) await held
        return { logged: true } as never
      },
      loggedWatermarks: async () => [],
    })))
    const waiting = (t: string) => runInDurableObject(s, (i: Shard) => Boolean(reg(i, t)?.inFlight))
    expect(await put(s, failing, 'x')).toMatchObject({ scope: 'registering' })
    expect(await put(s, slow, 'x')).toMatchObject({ scope: 'registering' })
    for (const until = Date.now() + 10_000; !(asked.includes(slow) && (await waiting(failing))); await sleep(10)) expect(Date.now(), 'the one that failed does not ask again').toBeLessThan(until)
    expect(await put(s, late, 'x')).toMatchObject({ scope: 'registering' })
    const queued = asked.length
    release()
    for (const until = Date.now() + 10_000; asked.length < queued + 2; await sleep(10)) expect(Date.now(), 'the one that failed is never asked about again').toBeLessThan(until)
    expect(asked.slice(queued, queued + 2)).toEqual([late, failing])
  })

  it('a ledger that did not answer at first and then refuses is asked what it has, and the stream begins again above it (spec S5)', async () => {
    const { s, name, tenant } = await setup({ registerFirstTimeoutMs: 100 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const theirs = Number.MAX_SAFE_INTEGER - 10
    await useLedgers(s, wrappedLedgers(() => ({
      registerStream: (ref) => (++calls === 1 ? never() : ref.incarnation > theirs ? Promise.resolve({ logged: true } as never) : Promise.reject(new Error('lower'))),
      loggedWatermarks: async () => [{ shard: name, incarnation: theirs }] as never,
    })))
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    expect(await registered(s, tenant)).toBe(theirs + 1)
    expect(calls).toBe(3)
  })

  it('by default 64 registrations are asked at once, and a first question waits two seconds, a later one five', () => {
    expect(DEFAULT_CONFIG).toMatchObject({ maxRegistrations: 64, registerFirstTimeoutMs: 2_000, registerTimeoutMs: 5_000 })
  })

  it('a clock that has stepped back an hour holds up nobody: the next write asks the ledger at once, and its refusal does not speak of the hour', async () => {
    const { s, tenant } = await setup({ registerBackoffMs: 5_000, registerBackoffMaxMs: 10_000, registerRetryAfterMs: 100, registerExpectedMs: 0 })
    let calls = 0
    await useLedgers(s, wrappedLedgers(() => ({ registerStream: async () => { calls++; return { logged: false } as never } })))
    await s.ensureStream(tenant) // asked once, not logged: the next question is five seconds away
    const write = async () => {
      const r = await runInDurableObject(s, (i: Shard) => i.append({ tenant, epoch: 1, fingerprint: 'x', payload: new Uint8Array(8), rows: 1 }))
      expect(r).toMatchObject({ status: 'backpressure', scope: 'registering' })
      return (r as { retryAfterMs: number }).retryAfterMs
    }
    expect(await write()).toBeGreaterThan(4_000)
    expect(calls).toBe(1)
    const real = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => real() - 3_600_000)
    expect(await write()).toBeLessThanOrEqual(200)
    expect(calls).toBe(2)
  })

  const THEIRS = Number.MAX_SAFE_INTEGER - 10
  it.each([
    ['an answer that it is not logged yet', () => ({})],
    ['an error', () => ({ registerStream: () => Promise.reject(new Error('refused')), loggedWatermarks: async () => [] })],
    ['no answer in time', () => SILENT],
    ['a refusal because the ledger has a newer one, after which the stream begins again above it', (name) => ({ registerStream: () => Promise.reject(new Error('lower')), loggedWatermarks: async () => [{ shard: name, incarnation: THEIRS }] as never })],
  ] as [string, (name: string) => Partial<Pick<Ledger, 'registerStream' | 'loggedWatermarks'>>][])('after %s, the alarm is set for the next question', async (end, ledger) => {
    // Pauses so long that the state after the call stands still. The alarm set before the call is later than what is due after it.
    const { s, name, tenant } = await setup({ registerTimeoutMs: 500, registerBackoffMs: 5_000, registerBackoffMaxMs: 30_000 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await useLedgers(s, wrappedLedgers(() => ledger(name)))
    expect(await put(s, tenant, 'x')).toMatchObject({ scope: 'registering' })
    const state = () => runInDurableObject(s, async (i: Shard, st) => ({ calls: reg(i, tenant)!.attempts, calling: reg(i, tenant)!.inFlight !== null, at: reg(i, tenant)!.at, alarm: await st.storage.getAlarm() }))
    const ended = async () => (end.startsWith('a refusal') ? (await s.describe(tenant))!.incarnation === THEIRS + 1 : await state().then((x) => x.calls === 1 && !x.calling))
    for (const until = Date.now() + 10_000; !(await ended()); await sleep(20)) expect(Date.now(), 'the call never ended').toBeLessThan(until)
    await sleep(100)
    const now = await state()
    expect(now.alarm).not.toBeNull()
    expect(now.alarm!).toBeLessThanOrEqual(now.at + 250)
  })

  it('streams registered ahead, and nothing else: one alarm is set, in case a call is lost, and it is gone once they are registered; none has run', async () => {
    // No call is taken for lost here, however long four new ledgers take to answer.
    const { s, name } = await setup({ registerFirstTimeoutMs: 60_000, registerTimeoutMs: 60_000, registerBackoffMs: 100 })
    await useLedgers(s, wrappedLedgers((_t, real) => ({ registerStream: async (ref) => { await sleep(200); return { ...(await real.registerStream(ref)), logged: true } } })))
    const tenants = Array.from({ length: 4 }, () => `t-${id()}`)
    const alarms = await alarmsOf(s, name)
    expect((await Promise.all(tenants.map((t) => s.ensureStream(t)))).every((r) => r.registered)).toBe(true)
    await sleep(100)
    expect(await runInDurableObject(s, (_i, st) => st.storage.getAlarm())).toBeNull()
    expect(alarms).toEqual({ run: 0, set: 1 })
  })

  it('once streams are registered, nothing runs at the time at which a lost call would have been made again', async () => {
    const { s, name } = await setup({ registerTimeoutMs: 1_000, registerBackoffMs: 100 })
    await useLedgers(s, wrappedLedgers((_t, real) => ({ registerStream: async (ref) => { await sleep(200); return { ...(await real.registerStream(ref)), logged: true } } })))
    const tenants = Array.from({ length: 4 }, () => `t-${id()}`)
    const alarms = await alarmsOf(s, name)
    await Promise.all(tenants.map((t) => s.ensureStream(t)))
    // A slow machine can take longer than the second a call has, and then the alarm has run already.
    await Promise.all(tenants.map((t) => registered(s, t)))
    await sleep(100)
    expect(await runInDurableObject(s, (_i, st) => st.storage.getAlarm())).toBeNull()
    const then = { ...alarms }
    await sleep(1_500)
    expect(alarms).toEqual(then)
  })

  it.each([
    ['its ledger had not logged it', false],
    ['its ledger failed', true],
  ])('however often it was asked about while %s, a stream is open soon after it is logged, and the refusals said when', async (_why, failing) => {
    const { s, name, tenant, l } = await setup({ registerBackoffMs: 250, registerBackoffMaxMs: 30_000, registerExpectedMs: 0, registerRetryAfterMs: 100 })
    let broken = failing
    await useLedgers(s, wrappedLedgers((_t, real) => ({
      registerStream: (ref) => (broken ? Promise.reject(new Error('no storage')) : real.registerStream(ref)),
      loggedWatermarks: async () => [],
    })))
    const t0 = Date.now()
    let saidLater = 0
    // As control does ahead of the senders, who come meanwhile.
    for (let i = 0; i < 12; i++) {
      expect(await s.ensureStream(tenant)).toMatchObject({ registered: false })
      const { left, said } = await runInDurableObject(s, async (inst: Shard) => {
        const r = reg(inst, tenant)!
        const wait = r.inFlight ? 0 : r.at - Date.now()
        const a = await inst.append({ tenant, epoch: 1, fingerprint: `h${i}`, payload: new Uint8Array(8), rows: 1 })
        return { left: wait, said: (a as { retryAfterMs: number }).retryAfterMs }
      })
      expect(said, 'not before the ledger is asked again').toBeGreaterThanOrEqual(left - 20)
      if (left > 300) saidLater++
      await sleep(200)
    }
    expect(saidLater, 'some refusals had more to say than the least').toBeGreaterThan(0)
    broken = false
    if (!failing) await l.drain()
    const from = Date.now()
    if (failing) {
      // It answers again: the shard's next question registers the stream, the one after finds it logged.
      while ((await ledgerIncarnation(l, name)) === undefined) {
        expect(Date.now() - from, 'the ledger was not asked again').toBeLessThan(6_000)
        await sleep(50)
      }
      await l.drain()
    }
    await registered(s, tenant, 6_000)
    // Asked again after at most as long as it had taken; by the number of questions it would have been half a minute.
    expect(Date.now() - from).toBeLessThan((from - t0) * 1.5 + 2_000)
  })
})
