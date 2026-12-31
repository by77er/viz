import type { Actor } from './identity'
import type { Tenant } from './tenant'

/**
 * From the Tenant object's storage to KV.
 *
 * A change commits together with the KV records that follow from it, as rows of `outbox`. KV is
 * written afterwards, from those rows and from nothing else. What holds (D114 d):
 *
 * - One waiting record a name. A newer record takes the place of the one that still waits, in the
 *   transaction of its own change, so a key that is changed a hundred times does not cost a hundred writes.
 * - One write at a time a name, and a row goes only once KV has taken it or a newer one. So an older
 *   record does not land after a newer one: not when changes overlap, and not when the object is lost
 *   between a write and the note that it was done (the row is still there and is written again).
 * - Names do not wait for each other. KV takes about one write a second for one name and refuses
 *   more; a name it refuses is tried again after a second, then after 2, 4 and so on up to 60,
 *   while the others go on.
 * - A request writes what it queued itself, at once, and answers when KV has it, or after
 *   `REQUEST_WAITS_MS`. The alarm writes what is left: what KV refused, and what a lost object left.
 * - At most `LANES` writes are under way. Keys go before settings, and among keys a free lane goes by
 *   turns to the newest and the oldest, so a change waits neither for a long burst before it nor for
 *   one after it.
 *
 * Nothing in memory here is state: after an eviction the rows say what is still to be written.
 */

/** What became of the records a request queued: KV has them, or newer ones; KV can never take one of them; or KV has not taken one yet. */
export type KvState = 'published' | 'refused' | 'pending'

/** The object may have six connections; one is left for the maintenance queue. */
const LANES = 5
/** From a refusal by KV to the next try of that name: this long, then twice as long each time. */
const FIRST_PAUSE_MS = 1_000
const LONGEST_PAUSE_MS = 60_000
/** How long a request waits for its own records before it answers `pending`. */
const REQUEST_WAITS_MS = 3_000
/** After this the alarm sees to a record itself: the object of its request was lost, or KV is slow. */
const HANDOVER_MS = 5_000
/** How long an alarm waits for the writes it started: the object's other deadlines need the next one. */
const ALARM_WAITS_MS = 10_000
/** The most names one alarm takes on. The next one follows at once and takes the rest. */
const ALARM_NAMES = 500
/**
 * An object that starts with records waiting writes nothing for this long: a write that its lost
 * predecessor sent may still be on its way to KV, and must not land after a newer one.
 */
const QUIET_MS = 1_000

const SYSTEM: Actor = { subject: 'system', kind: 'system', name: null }

/**
 * KV's limits on a write. Documented by Cloudflare: a key of at most 512 bytes, a value of at most 25 MiB. The
 * expiration that fits 32 bits (at most 2^31 - 1 s) is measured in local workerd, not documented by Cloudflare,
 * which gives no maximum expiration (review d83-keys-r5, N5-3).
 */
export const KV_LIMITS = { keyBytes: 512, valueBytes: 25 * 1024 * 1024, expirationS: 2_147_483_647 } as const

const bytes = (x: string): number => new TextEncoder().encode(x).length

/**
 * Why KV can never take this write, checked before it is sent; null when it can (D88, after review
 * d83-keys-r4, N4-1). Only a write that breaks a known limit is set aside: what KV throws is never
 * read as permanent, since a transient failure may arrive as any error class, so every throw is retried.
 * An expiration too near for KV is not a refusal: the record is written with the nearest one KV takes (`kvExpiration`).
 */
export function kvLimitBroken(row: { kv_key: string; value: string | null; expiration: number | null }): string | null {
  if (bytes(row.kv_key) > KV_LIMITS.keyBytes) return `key of ${bytes(row.kv_key)} bytes, over KV's ${KV_LIMITS.keyBytes}`
  if (row.value !== null && bytes(row.value) > KV_LIMITS.valueBytes) return `value of ${bytes(row.value)} bytes, over KV's ${KV_LIMITS.valueBytes}`
  if (row.value !== null && row.expiration !== null && row.expiration > KV_LIMITS.expirationS) return `expiration ${row.expiration}, past KV's ${KV_LIMITS.expirationS}`
  return null
}

/** The nearest expiration a record is given. KV refuses one less than 60 s away; the rest is time for the write to get there. */
const KV_NEAREST_EXPIRATION_S = 90

/**
 * The expiration to write a record with, or null when the record is over and is to be removed.
 *
 * Its expiration only clears a record away: when a secret ends is in the record (`expiresAt`), and
 * readers go by that. So a record that ends sooner than KV can expire it stays a little longer, and
 * the shortest overlap a rotation may ask for is an overlap. A record without the field (queued by a
 * release before D114) has nothing else to end it, so it goes early rather than late.
 */
export function kvExpiration(row: { value: string; expiration: number }, now: number): number | null {
  const left = row.expiration - now / 1000
  if (left <= 0) return null
  if ((JSON.parse(row.value) as { expiresAt?: number }).expiresAt === undefined) return left < 61 ? null : row.expiration
  return Math.max(row.expiration, Math.ceil(now / 1000) + KV_NEAREST_EXPIRATION_S)
}

interface Waiting {
  seq: number
  kv_key: string
  value: string | null
  expiration: number | null
  /** How often in a row KV has refused this name. */
  tries: number
  /** When the next try is due (Unix ms). */
  retry_at: number
}

const isKey = (name: string): boolean => name.startsWith('key:')
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** What `p` gives, or undefined when that takes longer than `ms`; `p` itself goes on. */
async function within<T>(ms: number, p: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), Math.max(0, ms))
  })
  try {
    return await Promise.race([p, late])
  } finally {
    clearTimeout(timer)
  }
}

export class Outbox {
  /** The write under way for a name. Whoever needs that name written waits for this one. */
  private readonly writing = new Map<string, Promise<KvState>>()
  /** The names queued since `taken` was last called: by the transaction that runs, or that has just committed. */
  private readonly queued = new Set<string>()
  private free = LANES
  /** Who waits for a lane, the oldest first. */
  private readonly keys: (() => void)[] = []
  private readonly others: (() => void)[] = []
  private newestNext = true
  private quietUntil = 0

  /** `landed` is told what KV has just taken, inside the transaction that removes its row. */
  constructor(
    private readonly t: Tenant,
    private readonly landed: (name: string, value: string | null) => void,
  ) {}

  /** Call once the object has opened its storage. */
  opened(): void {
    if (this.due() !== null) this.quietUntil = Date.now() + QUIET_MS
  }

  /** Queue a write, inside the transaction of the change it follows from. `null` deletes; `expiration` is Unix seconds. */
  queue(name: string, value: unknown, now: number, expiration: number | null): void {
    const { t } = this
    t.run('DELETE FROM outbox WHERE tenant = ? AND kv_key = ?', t.tenant, name)
    t.run(
      'INSERT INTO outbox (tenant, kv_key, value, expiration, created_at, retry_at) VALUES (?, ?, ?, ?, ?, ?)',
      t.tenant, name, value === null ? null : JSON.stringify(value), expiration, now, now + HANDOVER_MS,
    )
    this.queued.add(name)
  }

  /** What is queued now, for `backTo` when a transaction that begins here is rolled back. */
  mark(): readonly string[] {
    return [...this.queued]
  }

  /** Forget what was queued since `mark`: its rows are gone. What was queued before it is somebody else's, and stays. */
  backTo(mark: readonly string[]): void {
    this.queued.clear()
    for (const name of mark) this.queued.add(name)
  }

  /** The names queued since the last call. In the turn of a commit they are that change's. */
  taken(): string[] {
    const names = [...this.queued]
    this.queued.clear()
    return names
  }

  /** When the alarm must see to the queue, or null when nothing waits. */
  due(): number | null {
    return this.t.one<{ at: number | null }>('SELECT MIN(retry_at) AS at FROM outbox WHERE tenant = ?', this.t.tenant)!.at
  }

  /** For a request: write the records it queued and wait for them, for a while. */
  async send(names: readonly string[]): Promise<KvState> {
    const until = Date.now() + REQUEST_WAITS_MS
    const states = await Promise.all(names.map((name) => this.see(name, until)))
    return states.includes('refused') ? 'refused' : states.includes('pending') ? 'pending' : 'published'
  }

  private async see(name: string, until: number): Promise<KvState> {
    for (;;) {
      const state = await within(until - Date.now(), this.write(name))
      if (state === undefined) return 'pending' // KV is still at it, and the write goes on
      if (state !== 'pending') return state
      // Until its next try is due. The alarm may make that one, and then there is another pause to wait for.
      for (;;) {
        const again = this.newest(name)?.retry_at
        if (again === undefined) return 'published'
        if (again >= until) return 'pending'
        if (again <= Date.now()) break
        await sleep(again - Date.now())
      }
    }
  }

  /** For the alarm: write what is due, and what its own transaction queued (`names`). */
  async sendDue(names: readonly string[]): Promise<void> {
    const due = this.t.all<{ kv_key: string }>('SELECT kv_key FROM outbox WHERE tenant = ? AND retry_at <= ? ORDER BY retry_at LIMIT ?', this.t.tenant, Date.now(), ALARM_NAMES)
    const all = new Set([...names, ...due.map((r) => r.kv_key)])
    await within(ALARM_WAITS_MS, Promise.all([...all].map((name) => this.write(name))))
  }

  /** Write what waits for `name` until nothing does, or KV refuses it. */
  private write(name: string): Promise<KvState> {
    let run = this.writing.get(name)
    if (!run) {
      run = this.writeAll(name)
      this.writing.set(name, run)
    }
    return run
  }

  private async writeAll(name: string): Promise<KvState> {
    let state: KvState = 'published'
    let aside = 0
    const quiet = this.quietUntil - Date.now()
    await (quiet > 0 ? sleep(quiet) : null) // always a wait, so `write` has made the entry that is taken away below
    try {
      while (this.newest(name)) {
        await this.lane(isKey(name))
        try {
          // Read again: a newer record may have taken its place while this one waited for a lane.
          const row = this.newest(name)
          if (!row) continue
          const broken = kvLimitBroken(row)
          if (broken !== null && row.seq !== aside) {
            this.setAside(row, broken)
            aside = row.seq // a row is set aside at most once, so none can keep this going for ever
            state = 'refused'
          } else if (broken === null && (await this.put(row))) {
            this.done(row)
            state = row.seq === aside ? 'refused' : 'published'
          } else {
            this.pause(row)
            return row.seq === aside ? 'refused' : 'pending'
          }
        } finally {
          this.leave()
        }
      }
      return state
    } finally {
      this.writing.delete(name) // in the turn that found nothing more to write: what is queued after it starts a run of its own
    }
  }

  private newest(name: string): Waiting | undefined {
    return this.t.one<Waiting>('SELECT seq, kv_key, value, expiration, tries, retry_at FROM outbox WHERE tenant = ? AND kv_key = ? ORDER BY seq DESC LIMIT 1', this.t.tenant, name)
  }

  /** The one place where the control plane's records are written to KV. False when KV did not take it, whatever it threw. */
  private async put(row: Waiting): Promise<boolean> {
    const { kv } = this.t
    const expiration = row.value === null || row.expiration === null ? undefined : kvExpiration({ value: row.value, expiration: row.expiration }, Date.now())
    try {
      if (row.value === null || expiration === null) await kv.delete(row.kv_key)
      else await kv.put(row.kv_key, row.value, expiration === undefined ? undefined : { expiration })
      return true
    } catch {
      return false
    }
  }

  /** KV has this row: it goes, with any older one of its name; one queued since stays. */
  private done(row: Waiting): void {
    const { t } = this
    t.transaction(() => {
      this.landed(row.kv_key, row.value)
      t.run('DELETE FROM outbox WHERE tenant = ? AND kv_key = ? AND seq <= ?', t.tenant, row.kv_key, row.seq)
    })
  }

  /** KV did not take this row: its name waits, whatever has been queued for it since. */
  private pause(row: Waiting): void {
    const tries = row.tries + 1
    const pause = Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.min(row.tries, 10))
    this.t.run('UPDATE outbox SET tries = ?, retry_at = ? WHERE tenant = ? AND kv_key = ?', tries, Date.now() + pause, this.t.tenant, row.kv_key)
  }

  /**
   * Take a write that breaks KV's limits out of the queue, and say so in the audit log (`kv.refused`,
   * target `outbox` <seq>, with the limit broken) (D88). A key's record is not dropped: the row
   * becomes a delete of that record, which is then made like any other, so the key stops working on
   * the data path instead of keeping whatever record KV held before (fail closed); a key name KV
   * cannot hold has no record to delete, and the row goes. So does any other write.
   */
  private setAside(row: Waiting, broken: string): void {
    const { t } = this
    const toDelete = isKey(row.kv_key) && row.value !== null && bytes(row.kv_key) <= KV_LIMITS.keyBytes
    t.transaction(() => {
      t.audit(SYSTEM, Date.now(), 'kv.refused', 'outbox', String(row.seq), null, {
        kvKey: row.kv_key.slice(0, 600),
        expiration: row.expiration,
        error: broken,
        outcome: toDelete ? 'record removed instead' : 'set aside',
      })
      if (toDelete) t.run('UPDATE outbox SET value = NULL, expiration = NULL WHERE tenant = ? AND seq = ?', t.tenant, row.seq)
      else t.run('DELETE FROM outbox WHERE tenant = ? AND kv_key = ? AND seq <= ?', t.tenant, row.kv_key, row.seq)
    })
  }

  /** Wait for a lane. One that is given back goes straight to whoever is next. */
  private lane(key: boolean): Promise<void> {
    if (this.free > 0) {
      this.free--
      return Promise.resolve()
    }
    return new Promise((go) => void (key ? this.keys : this.others).push(go))
  }

  private leave(): void {
    let next: (() => void) | undefined
    if (this.keys.length > 0) {
      next = this.newestNext ? this.keys.pop() : this.keys.shift()
      this.newestNext = !this.newestNext
    } else next = this.others.shift()
    if (next) next()
    else this.free++
  }
}
