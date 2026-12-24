/**
 * What registered streams that hold nothing cost the shard they are in, measured here in local
 * workerd. Control registers a new tenant's streams before its senders write (D111), for all three
 * signals, so a shard of the shared pool holds one for every tenant it serves, also for tenants that
 * never send that signal: every group commit, seal and alarm goes over the shard's streams.
 *
 *   BENCH=manystreams npm run bench
 *
 * One tenant appends small batches one after another to a shard that also holds `n` such streams
 * (written straight into its storage, then loaded by a restart, as after a deploy). The time is the
 * caller's, so it holds the call itself: compare the rows with `n: 0`. `wake` is the first call after
 * the object was evicted: it loads the streams.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { Ledger } from '../../ledger/src/ledger'
import type { Shard } from '../src/shard'

const E = env as unknown as { SHARD: DurableObjectNamespace<Shard>; LEDGER: DurableObjectNamespace<Ledger>; BENCH: string }
const APPENDS = 300
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return Math.round(s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))]! * 100) / 100
}

describe.runIf(E.BENCH === '' || E.BENCH === 'manystreams')('registered streams that hold nothing (measured here, workerd)', () => {
  it('appends to one stream of a shard that holds 0 to 10,000 others, three rounds, and the first call after a restart', async () => {
    const rows: Record<string, unknown>[] = []
    for (let rep = 0; rep < 3; rep++) {
      for (const n of [0, 500, 2_500, 10_000]) {
        const s = E.SHARD.get(E.SHARD.idFromName(`benchmany/${rep}/${n}/${Date.now()}`))
        await s.configure({ registration: 'logged', sealBytes: 1 << 30, tenantMaxBytes: 1 << 30, shardMaxBytes: 1 << 30 })
        for (let i = 0; !(await s.ensureStream('writer')).registered; i++) {
          expect(i).toBeLessThan(50)
          await E.LEDGER.get(E.LEDGER.idFromName('writer')).drain()
        }
        await runInDurableObject(s, (_i: Shard, st) => st.storage.transactionSync(() => {
          for (let i = 0; i < n; i++) st.storage.sql.exec(`INSERT INTO stream (tenant, incarnation, epoch, sealed_through, recorded_through, discarded_through, registered) VALUES (?, ?, 1, 0, 0, 0, ?)`, `idle-${i}`, 1_000 + i, 1_000 + i)
        }))
        await evictDurableObject(s)
        const w0 = performance.now()
        expect((await s.describe('writer'))!.registered).toBe(true)
        const wake = performance.now() - w0
        expect(await runInDurableObject(s, (i: Shard) => (i as unknown as { streams: Map<string, unknown> }).streams.size)).toBe(n + 1)
        const ms: number[] = []
        for (let i = 0; i < APPENDS; i++) {
          const t0 = performance.now()
          const r = await s.append({ tenant: 'writer', epoch: 1, fingerprint: `b${i}`, payload: new Uint8Array(2_000).fill(i & 0xff), rows: 1 })
          ms.push(performance.now() - t0)
          expect(r.status).toBe('ok')
        }
        rows.push({ rep, n, appendMs: { p50: pct(ms, 50), p90: pct(ms, 90) }, wakeMs: Math.round(wake) })
      }
    }
    console.log(`BENCH ${JSON.stringify(rows)}`)
  })
})
