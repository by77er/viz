import type { EncodedFile, EncodedSignalFile, Engine, SignalMergeEngine } from '../../contracts/engine'
import { TENANT_ID, dataKeyPrefix, type FileEntry, type LedgerTable, type LiveFile, type Plan, type SignalTable, type Table } from '../../contracts/ledger'
import { type Fault, fault } from '../../contracts/say'
import { putFile } from '../../flush/src/flush'
import { hex } from '../../flush/src/keys'
import type { Ledger } from '../../ledger/src/ledger'
import { type FailReason, type FailedMerge, FailedMerges, type Found, type MergeKind, MissingFile, RETRY_AFTER_MS, contentHash, earliest, nextInputs } from './failed'
import { type FooterReads, type Prices, modelledCpuMs, readPrices } from './price'

/**
 * Compaction: the small per-segment files of one tenant become fewer, larger, sorted files
 * (design/DESIGN.md §5.2). One call of `compactStep` does ONE merge:
 *
 *   1. ledger.plan (both tables, one version)   the live files
 *   2. chooseJob                                the policy below picks the inputs
 *   3. GET the inputs                           in parallel, at most six at a time
 *   4. engine.mergeFiles, twice                 samples inputs → one samples file, series → one series file
 *   5. PUT both outputs, in parallel            content-hashed keys, If-None-Match: *, each
 *                                               carrying the list of its inputs (R2 metadata)
 *   6. ledger.replace                           ONE call: remove every input of both tables, add both outputs
 *
 * Nothing that a result depends on is remembered between steps: every step plans from the ledger,
 * so steps can run in any order, twice at once, or stop anywhere. (A caller may remember which
 * merges failed, `src/failed.ts`, so that they are not chosen again at once.) What makes that safe:
 *
 *   - `replace` succeeds only if EVERY input is still live, and swaps both tables in one
 *     transaction. A samples file is therefore never listed without the series file it was
 *     merged with, and a file that retention or another merge removed cannot come back.
 *   - Output keys hold a hash of the input keys and of the bytes: the same inputs give the
 *     same keys and the same bytes, so a repeat finds its objects (`exists`, it ADOPTS them)
 *     and its `replace` is answered as a replay.
 *   - No step ever deletes an output, not even on `conflict`: an adopted or shared object may
 *     be about to become live through another step (spec/README.md F14). Unreferenced outputs
 *     are the orphan sweep's (janitor/), which deletes one only when an input of it is gone
 *     for good (not live, and its object deleted, which happens only after a logged removal).
 *     `replace` needs every input live, so such an output can never be listed again. No clock
 *     is involved: an output adopted by a retry, however old, is safe (review R-2).
 *   - A step that has run longer than `maxStepMs` does not call `replace` (bounded work per
 *     step; the sweep keeps an age floor of twice that, which is no longer what makes it safe).
 *
 * Policy (`chooseJob`), files being (samples, series) pairs:
 *
 *   closed day    A UTC day is closed `closeAfterMs` after it ends (the accept window, plus
 *                 time for the last segments to be flushed). Its pairs below level 2, and
 *                 level-2 pairs under `smallL2Bytes`, are merged in time order into
 *                 level-2 pairs, as many per merge as fit the budget. A late flush file for
 *                 a closed day is folded in the same way.
 *   open hour     Pairs are bucketed by the UTC hour of their newest sample. A bucket is
 *                 merged into a level-1 pair when it has `minL0Files` level-0 pairs, or
 *                 when it has at least one and its newest sample is `maxL0AgeMs` old (the
 *                 hour has gone quiet). The bucket's existing level-1 pairs are merged in
 *                 too, so an hour converges to one pair while it fits the budget.
 *   budget        A merge reads at most `maxInputBytes` and `maxInputPairs` pairs; both are
 *                 set from measured WASM memory (README). A pair that alone exceeds the
 *                 budget is left as it is.
 *
 * The level-1 files are clustered by hour, not hour-pure: a pair's bucket is the hour of its
 * newest row, and late rows travel with it. Time pruning uses each file's own range.
 *
 * Spans and logs (contracts/TRACES.md and LOGS.md, "Compaction"): when the metric tables have
 * nothing to merge, the step looks at `spans`, `trace_index` and `logs` in turn, each table on
 * its own (a unit is one file; nothing pairs them), with the same policy, budget, keys, inputs
 * record and `replace`. `spans` files are hour-pure and stay so: a span merge takes files of one
 * hour, and a closed day's spans go to level 2 per hour (mostly one level-1 file lifted per
 * step: two rarely fit 8 s, so an hour keeps several level-2 files). `trace_index` and `logs`
 * merge per day as metrics do. The engine merges them (`mergeSignalFiles`, engine/wasm ABI 4);
 * an engine without it compacts metrics only.
 *
 * Precedence (contracts/ledger.ts `LiveFile`): when two files hold the same (series, ts),
 * the one with the higher precedence wins. Inputs are merged in ascending precedence, so the
 * output keeps every row's latest write, and the output covers its inputs' range. A group is
 * chosen only if no other live file of the day that overlaps it in time ranks inside that
 * range ("jumping over" it would let an older row in the output beat that file's newer
 * one); the ledger refuses such a swap anyway (`conflict` with `blocking`). Within an open
 * hour that can leave files unmerged until their day closes; a closed day's merges are
 * runs in precedence order, which never jump over anything that overlaps them.
 *
 * A merge that fails (design/DECISIONS.md D113) costs only itself. `compactTenant` ends the work on
 * its kind of table for the run and goes on with the others, and leaves the merge's files out of
 * every later merge until a time, as `src/failed.ts` says. Such files are still live files a merge
 * must not jump over. What is due without them always goes first, whichever table it is in. While
 * files of a kind are known to fail, the newest of its others go first; after many failures in a row
 * it pauses.
 */

export interface CompactEnv {
  LEDGER: DurableObjectNamespace<Ledger>
  BUCKET: R2Bucket
  CELL?: string
}

export interface CompactPolicy {
  /** K: merge an hour bucket once it holds this many level-0 pairs. */
  minL0Files: number
  /** M: or once its newest sample is this old. */
  maxL0AgeMs: number
  /** A day is closed this long after it ends. Must exceed the accept window. */
  closeAfterMs: number
  /**
   * Bytes (samples + series) one merge may read. It bounds memory: an isolate (128 MB) holds the inputs and the
   * output twice, in WASM and as fetched and written, beside what flush holds (README, "Memory").
   */
  maxInputBytes: number
  /** Pairs one merge may read: each open input holds a decoded page per column in memory. */
  maxInputPairs: number
  /** Level-2 pairs smaller than this are merged again with their neighbours. */
  smallL2Bytes: number
  /** A step that has run this long gives up before `replace`. */
  maxStepMs: number
  /**
   * D82: a merge's inputs are chosen so that its modelled CPU (`modelledCpuMs`) is at most this.
   * A unit that alone is over it is left as it is, as one over `maxInputBytes` is.
   */
  maxStepCpuMs: number
}

export const DEFAULT_POLICY: CompactPolicy = {
  minL0Files: 4,
  maxL0AgeMs: 10 * 60_000,
  closeAfterMs: 2 * 3_600_000,
  maxInputBytes: 10 << 20,
  maxInputPairs: 8,
  smallL2Bytes: 4 << 20,
  maxStepMs: 5 * 60_000,
  maxStepCpuMs: 8_000,
}

/** The rows a unit brings to a merge: a metric pair's samples, a signal file's rows. */
const unitRows = (u: Unit): number => u.files[0]?.rows ?? 0

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

/**
 * What a merge takes or leaves whole: files that enter and leave the ledger together. A metric
 * pair (two files), or one span, trace_index or log file.
 */
export interface Unit {
  files: LiveFile[]
  /** The key that orders units of equal precedence (a pair's samples key). */
  key: string
  day: string
  level: number
  bytes: number
  minTs: number
  maxTs: number
  /** The precedence range (a pair's files share one: contracts/ledger.ts `LiveFile`). */
  precedenceLow: number
  precedence: number
  /** `spans` only: the hour partition (0 to 23) the file lies in. A merge never crosses it. */
  hour?: number
}

/** A samples file and the series file written with it. They enter and leave the ledger together. */
export interface Pair extends Unit {
  samples: LiveFile
  series: LiveFile
}

/** A live file a merge must not jump over in precedence, if it overlaps the merge in time. */
export interface Span {
  key: string
  day: string
  minTs: number
  maxTs: number
  precedenceLow: number
  precedence: number
}

const spanOf = (f: LiveFile): Span => ({ key: f.key, day: f.day, minTs: f.minTs, maxTs: f.maxTs, precedenceLow: f.precedenceLow, precedence: f.precedence })
export const byPrecedence = (a: Unit, b: Unit): number => a.precedence - b.precedence || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * Would merging `group` put its precedence range across a file outside it that could hold
 * the same rows (same day, overlapping time range)? Then an older row of the group would
 * beat that file's newer one. `universe` is every live file of the day.
 */
export function jumpsOver(group: Unit[], universe: Span[]): string[] {
  const lo = Math.min(...group.map((p) => p.minTs))
  const hi = Math.max(...group.map((p) => p.maxTs))
  const plo = Math.min(...group.map((p) => p.precedenceLow))
  const phi = Math.max(...group.map((p) => p.precedence))
  const inside = new Set(group.flatMap((p) => p.files.map((f) => f.key)))
  return universe.filter((o) => !inside.has(o.key) && o.maxTs >= lo && o.minTs <= hi && o.precedence >= plo && o.precedenceLow <= phi).map((o) => o.key)
}

export interface Job<T extends Unit = Pair> {
  day: string
  /** Level of the output. */
  level: 1 | 2
  /** For level 1: the UTC hour (0–23) of the bucket. For `spans`, at both levels: the hour partition. */
  hour?: number
  inputs: T[]
  why: 'closed_day' | 'l0_count' | 'l0_age'
}

/**
 * What a samples key and its series key have in common: the key without the table and
 * without the content hash. Flush names both files of a unit after the segment, and
 * compaction names both outputs of a merge after its inputs.
 */
export const pairStem = (key: string): string => key.replace(/\/metric_(samples|series)\//, '/T/').replace(/-[0-9a-f]{8}\.parquet$/, '')

export function pairFiles(samples: LiveFile[], series: LiveFile[]): { pairs: Pair[]; unpaired: string[] } {
  const byStem = new Map<string, LiveFile>()
  for (const f of series) byStem.set(pairStem(f.key), f)
  const pairs: Pair[] = []
  const unpaired: string[] = []
  for (const s of samples) {
    const stem = pairStem(s.key)
    const r = byStem.get(stem)
    if (!r || r.day !== s.day || r.level !== s.level) {
      unpaired.push(s.key)
      continue
    }
    byStem.delete(stem)
    pairs.push({ samples: s, series: r, files: [s, r], key: s.key, day: s.day, level: s.level, bytes: s.bytes + r.bytes, minTs: s.minTs, maxTs: s.maxTs, precedenceLow: s.precedenceLow, precedence: s.precedence })
  }
  for (const r of byStem.values()) unpaired.push(r.key)
  return { pairs, unpaired: unpaired.sort() }
}

const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`)

/** The hour partition of a `spans` key (`…/day=D/hour=HH/…`), or undefined for another table's. */
export const spanHourOf = (key: string): number | undefined => {
  const m = /\/data\/spans\/tenant=[^/]+\/day=\d{4}-\d{2}-\d{2}\/hour=(\d\d)\//.exec(key)
  return m ? Number(m[1]) : undefined
}

/** One file of a span or log table as a unit of the policy. */
export const signalUnit = (f: LiveFile): Unit => ({ files: [f], key: f.key, day: f.day, level: f.level, bytes: f.bytes, minTs: f.minTs, maxTs: f.maxTs, precedenceLow: f.precedenceLow, precedence: f.precedence, ...(f.table === 'spans' ? { hour: spanHourOf(f.key) ?? Math.floor((f.minTs - dayStart(f.day)) / HOUR_MS) } : {}) })

/** What a group of units adds up to, as the budget of a merge counts it. */
interface Load {
  bytes: number
  /** Modelled CPU of the files whose footers were read. */
  knownMs: number
  /** Bytes and rows of the others. */
  otherBytes: number
  otherRows: number
}
const NOTHING: Load = { bytes: 0, knownMs: 0, otherBytes: 0, otherRows: 0 }
function plus(a: Load, u: Unit, prices: Prices): Load {
  const ms = u.files.map((f) => prices.get(f.key))
  const known = ms.every((x) => x !== undefined)
  return { bytes: a.bytes + u.bytes, knownMs: a.knownMs + (known ? ms.reduce<number>((x, y) => x + y!, 0) : 0), otherBytes: a.otherBytes + (known ? 0 : u.bytes), otherRows: a.otherRows + (known ? 0 : unitRows(u)) }
}
/** Modelled CPU of a merge of units: by what their files hold where that is known, by their rows and size where not. */
const loadMs = (kind: MergeKind, l: Load): number => Math.ceil(modelledCpuMs(kind, l.otherBytes, l.otherRows) + l.knownMs)
export const jobMs = (kind: MergeKind, units: readonly Unit[], prices: Prices = new Map()): number => loadMs(kind, units.reduce((a, u) => plus(a, u, prices), NOTHING))

/**
 * The group a merge starting at `candidates[start]` takes: candidates in ascending
 * precedence, each added only if the group still fits the budget and still jumps over no
 * live file that overlaps it in time (`jumpsOver`). Empty if the first pair alone is over
 * the budget.
 */
function grow<T extends Unit>(candidates: T[], start: number, universe: Span[], policy: CompactPolicy, kind: MergeKind, prices: Prices): T[] {
  const fits = (l: Load) => l.bytes <= policy.maxInputBytes && loadMs(kind, l) <= policy.maxStepCpuMs
  const group = [candidates[start]!]
  let load = plus(NOTHING, group[0]!, prices)
  if (!fits(load)) return []
  for (let j = start + 1; j < candidates.length && group.length < policy.maxInputPairs; j++) {
    const p = candidates[j]!
    const more = plus(load, p, prices)
    if (!fits(more) || jumpsOver([...group, p], universe).length > 0) continue
    group.push(p)
    load = more
  }
  return group
}

/**
 * The next merge to run, or null, and when to look again if nothing changes (`nextDueAt`:
 * the earliest moment a bucket goes quiet or a day closes; null if time alone will never
 * make a job). `strays` are live files that are not in a pair: a merge must not jump over
 * them either. `prices` is what is known of the files' CPU (`readPrices`, by key). `newest`: the
 * newest day goes first, and in it the newest files, where otherwise the oldest do.
 */
export function chooseJob<T extends Unit = Pair>(pairs: T[], now: number, policy: CompactPolicy = DEFAULT_POLICY, strays: Span[] = [], kind: MergeKind = 'metric', prices: Prices = new Map(), newest = false): { job: Job<T> | null; nextDueAt: number | null } {
  const ordered = <X>(oldestFirst: X[]): X[] => (newest ? oldestFirst.reverse() : oldestFirst)
  /** Where a group may start, in the order they are tried. Newest first: where it reaches the last file, then before that. */
  const starts = (n: number): number[] => {
    const all = Array.from({ length: n }, (_, i) => i)
    const last = newest ? Math.max(0, n - policy.maxInputPairs) : 0
    return [...all.slice(last), ...all.slice(0, last).reverse()]
  }
  const days = new Map<string, T[]>()
  for (const p of pairs) days.set(p.day, [...(days.get(p.day) ?? []), p])
  let nextDueAt: number | null = null
  const due = (t: number) => {
    if (t > now) nextDueAt = nextDueAt === null ? t : Math.min(nextDueAt, t)
  }

  for (const day of ordered([...days.keys()].sort())) {
    const list = days.get(day)!.sort(byPrecedence)
    const universe = [...list.flatMap((p) => p.files.map(spanOf)), ...strays.filter((x) => x.day === day)]
    const closesAt = dayStart(day) + DAY_MS + policy.closeAfterMs
    if (now >= closesAt) {
      // Closed day: everything below level 2, and small level-2 pairs, in precedence order; for
      // `spans`, each hour partition on its own (a merge never crosses an hour).
      const partitions = new Map<number | undefined, T[]>()
      for (const p of list.filter((p) => p.level < 2 || p.bytes < policy.smallL2Bytes)) partitions.set(p.hour, [...(partitions.get(p.hour) ?? []), p])
      for (const hour of ordered([...partitions.keys()].sort((a, b) => (a ?? -1) - (b ?? -1)))) {
        const candidates = partitions.get(hour)!
        for (const i of starts(candidates.length)) {
          const group = grow(candidates, i, universe, policy, kind, prices)
          // Worth doing if it merges something, or lifts a lower-level pair to level 2.
          if (group.length >= 2 || (group.length === 1 && group[0]!.level < 2)) return { job: { day, level: 2, ...(hour !== undefined ? { hour } : {}), inputs: group, why: 'closed_day' }, nextDueAt: null }
        }
      }
      continue
    }
    if (list.some((p) => p.level < 2)) due(closesAt)

    // Open day: hour buckets of level 0 and 1 (a `spans` file's bucket is its hour partition;
    // a trace_index file's newest end can lie in a later day: its bucket is then hour 23).
    const buckets = new Map<number, T[]>()
    for (const p of list) {
      if (p.level > 1) continue
      const hour = p.hour ?? Math.min(23, Math.floor((p.maxTs - dayStart(day)) / HOUR_MS))
      buckets.set(hour, [...(buckets.get(hour) ?? []), p])
    }
    for (const hour of ordered([...buckets.keys()].sort((a, b) => a - b))) {
      const bucket = buckets.get(hour)!
      const l0 = bucket.filter((p) => p.level === 0)
      if (l0.length === 0 || bucket.length < 2) continue
      const quietAt = Math.max(...l0.map((p) => p.maxTs)) + policy.maxL0AgeMs
      const why = l0.length >= policy.minL0Files ? 'l0_count' : now >= quietAt ? 'l0_age' : null
      if (why === null) {
        due(quietAt)
        continue
      }
      // The hour's pairs in precedence order; a group must merge at least one level-0 pair.
      for (const i of starts(bucket.length)) {
        const inputs = grow(bucket, i, universe, policy, kind, prices)
        if (inputs.length >= 2 && inputs.some((p) => p.level === 0)) return { job: { day, level: 1, hour, inputs, why }, nextDueAt: null }
      }
    }
  }
  return { job: null, nextDueAt }
}

export type StepResult =
  /** Nothing to merge now. */
  | { status: 'idle'; nextDueAt: number | null; unpaired: string[]; tooLarge?: number }
  | { status: 'merged'; job: JobSummary; version: number; outputs: FileEntry[]; put: ('created' | 'exists')[] }
  /**
   * The live set changed since the plan: an input was no longer live (`missing`), or another
   * merge made a file the outputs would jump over in precedence (`blocking`). The outputs
   * are left for the orphan sweep (never deleted by the step: spec/README.md F14). Plan again.
   */
  | { status: 'conflict'; job: JobSummary; missing: string[]; blocking: string[] }
  /**
   * The ledger refused the swap as malformed, the merge lost rows, the step ran too long, or
   * the input names do not fit in the outputs' metadata (`too_many_inputs`). Nothing changed.
   * `detail`, of these and of `missing` and `conflict` below, is made of names and counts of viz.
   */
  | { status: 'error'; job: JobSummary; reason: Exclude<FailReason, 'exception' | 'conflict' | 'missing'>; detail: string }
  /** `compactTenant` only: the merge threw (`compactStep` rejects with the `MergeError`). `detail` may quote the tenant's data, `fault` does not. */
  | { status: 'error'; job: JobSummary; reason: 'exception'; at: MergePhase; fault: Fault; detail: string }
  /** The same, because an input is not in R2: `key`. */
  | { status: 'error'; job: JobSummary; reason: 'missing'; key: string; detail: string }
  /** `compactTenant` only: the ledger refused the same swap twice in one run. */
  | { status: 'error'; job: JobSummary; reason: 'conflict'; detail: string }
  /**
   * D82: a merge is due, but its modelled CPU (`job.modelledCpuMs`) is more than the run has left
   * (`StepOptions.cpuBudgetMs`). Nothing but the footers of its inputs was read; a later run, with
   * its own budget, does it.
   */
  | { status: 'budget'; job: JobSummary; cpuBudgetMs: number }

export interface JobSummary {
  /** For a merge of a span or log table: which (a metric merge names both metric tables in `inputs`). */
  table?: SignalTable
  day: string
  level: number
  hour?: number
  why: Job['why']
  inputs: string[]
  inputBytes: number
  inputRows: number
  /** D82: what the merge is modelled to cost in CPU on Cloudflare, from what its inputs hold (src/price.ts). */
  modelledCpuMs: number
  /** Whether it is of the newest day of its table, and no retry: what its failure says of the table (`FailedMerges.add`). */
  newest: boolean
}

/** What a merge was doing when it threw: reading its inputs, merging them, writing the outputs, or swapping them in the ledger. */
export type MergePhase = 'read' | 'merge' | 'write' | 'swap'

/** A merge that threw after it was chosen: what happened belongs to that merge, not to the tenant's other work. */
export class MergeError extends Error {
  override name = 'MergeError'
  constructor(readonly job: JobSummary, readonly at: MergePhase, cause: unknown) {
    super(`compact: ${at}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  }
}

/** The kind of a merge, and its input files as `FailedMerge.files` names them: all of them, or the one that `key` belongs to. */
export const kindOf = (job: JobSummary): MergeKind => job.table ?? 'metric'
export const filesOf = (job: JobSummary, key?: string): string[] =>
  job.inputs.filter((k) => (job.table !== undefined || k.includes('/data/metric_samples/')) && (key === undefined || pairStem(k) === pairStem(key))).map(contentHash)

export interface StepOptions {
  policy?: Partial<CompactPolicy>
  /** Injected clock for the policy (tests). The step deadline always uses the real clock. */
  now?: number
  /** D82: the modelled CPU this step may spend; a merge that costs more is not started (`budget`). Default: no limit. */
  cpuBudgetMs?: number
  /**
   * Called with a merge's price (`JobSummary.modelledCpuMs`) once it is within the budget and
   * before any of its work starts, so that a caller sharing one CPU limit among runs counts it
   * whatever comes of the merge: `merged`, `conflict`, `error`, or a throw after the work (review
   * of D82, m-1).
   */
  charge?(modelledCpuMs: number): void
  /**
   * Called after `charge` and awaited: the merge starts once it returns. For a caller that keeps a
   * note of a merge that may end the invocation (D113).
   */
  starting?(job: JobSummary): Promise<void>
  /** Called with what turns up about a merge of `failed`: it was cut off, or is over. */
  found?(f: Found): void
  /** The merges of this tenant that failed (D113): their files are left out, or tried again when they are due. */
  failed?: FailedMerges
  /** What is known of files' prices, kept from step to step (`compactTenant` does), or for longer (`KeptPrices`). */
  prices?: Prices
  /** How many footers may be read, counted over all the steps that are given it. Default: no limit. */
  reads?: FooterReads
  /** Kinds of table this step does not look at. */
  skip?: ReadonlySet<MergeKind>
  /** Fault-injection points. A hook that throws stands for a crash there. */
  hooks?: {
    afterPlan?(job: Job<Unit>): void | Promise<void>
    afterPut?(outputs: FileEntry[]): void | Promise<void>
  }
}

async function consistentPlans(ledger: DurableObjectStub<Ledger>): Promise<{ samples: Plan; series: Plan }> {
  for (let i = 0; i < 10; i++) {
    const samples = await ledger.plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
    const series = await ledger.plan({ table: 'metric_series', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
    if (samples.version === series.version && samples.ledgerIncarnation === series.ledgerIncarnation) return { samples, series }
  }
  throw new Error('compact: the ledger kept changing between the two plan calls')
}

/** Whole objects, at most six requests in flight (the connection budget of one invocation). */
async function fetchAll(bucket: R2Bucket, keys: string[]): Promise<Uint8Array[]> {
  const out: Uint8Array[] = new Array(keys.length)
  for (let i = 0; i < keys.length; i += 6) {
    await Promise.all(
      keys.slice(i, i + 6).map(async (key, j) => {
        const o = await bucket.get(key)
        if (!o) throw new MissingFile(key)
        out[i + j] = new Uint8Array(await o.arrayBuffer())
      }),
    )
  }
  return out
}

/**
 * Object key of a compaction output (contracts/TABLES.md, "Object keys"):
 *
 *   {cell}/data/{table}/tenant={tenant}/day={day}/L{level}-{span}-{inputs16}-{hash8}.parquet
 *
 * `span` is `h{HH}` for a level-1 hour bucket and `d` for a level-2 day file; `inputs16` is
 * the first 16 hex characters of the SHA-256 of the input keys of BOTH tables (sorted,
 * newline-separated), the same in the samples and the series key, which is what pairs them.
 */
export function compactedKey(p: { cell: string; table: LedgerTable; tenant: string; day: string; level: number; hour?: number; inputs16: string; sha256Hex: string }): string {
  if (!TENANT_ID.test(p.tenant)) throw new Error('compact: tenant id must match [A-Za-z0-9_-]{1,64}')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.day) || !/^[0-9a-f]{16}$/.test(p.inputs16) || !/^[0-9a-f]{64}$/.test(p.sha256Hex)) throw new Error('compact: bad key part')
  // `spans` (contracts/TRACES.md, "Compaction"): under its hour, named after it at both levels.
  if (p.table === 'spans' && (p.hour === undefined || !Number.isInteger(p.hour) || p.hour < 0 || p.hour > 23)) throw new Error('compact: a spans output needs its hour')
  const hh = String(p.hour ?? 0).padStart(2, '0')
  const span = p.table === 'spans' || p.level === 1 ? `h${hh}` : 'd'
  return `${dataKeyPrefix(p.cell, p.table, p.tenant, p.day, p.table === 'spans' ? p.hour : undefined)}L${p.level}-${span}-${p.inputs16}-${p.sha256Hex.slice(0, 8)}.parquet`
}

const sha256 = (bytes: Uint8Array): Promise<ArrayBuffer> => crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)

/** `inputs16` of a merge: the first 16 hex characters of the SHA-256 of its input keys, as listed in `JobSummary.inputs`. */
export const inputsHash16 = async (inputs: readonly string[]): Promise<string> => hex(await sha256(new TextEncoder().encode(inputs.join('\n')))).slice(0, 16)

/**
 * What a compaction output was made from, kept with the object as R2 custom metadata under
 * `COMPACTION_INPUTS_META` (format `r2.compaction-inputs` v1, `FORMATS` in src/formats.ts):
 *
 *   {"v":1,"inputs":["<cell>/data/metric_samples/tenant=…/day=…/L0-….parquet", …]}
 *
 * The keys in the order their hash is the key's `inputs16` (samples keys sorted, then series
 * keys sorted). The orphan sweep (janitor/) reads it to delete an unreferenced output only
 * once one of its inputs is gone for good: `replace` needs every input live, so such an
 * output can never be listed, whoever wrote it and however old it is (review R-2).
 */
export const COMPACTION_INPUTS_META = 'viz-inputs'
export const COMPACTION_INPUTS_VERSION = 1
/** R2 allows 8,192 bytes of object metadata (developers.cloudflare.com/r2/platform/limits/); this leaves room. */
export const COMPACTION_INPUTS_MAX_BYTES = 6144

export const encodeCompactionInputs = (inputs: readonly string[]): string => JSON.stringify({ v: COMPACTION_INPUTS_VERSION, inputs })

/**
 * The inputs of the compaction output `key`, or why they cannot be known. Refuses (returns a
 * reason) for an unknown version, for keys outside the output's own tenant and day, and for a
 * list whose hash is not the key's `inputs16`: a reader that cannot tell must keep the object.
 */
export async function decodeCompactionInputs(key: string, meta: string | undefined): Promise<{ inputs: string[] } | { unreadable: string }> {
  const m = /^(.+)\/data\/(metric_samples|metric_series|spans|trace_index|logs)\/tenant=([A-Za-z0-9_-]{1,64})\/day=(\d{4}-\d{2}-\d{2})\/(?:hour=(\d\d)\/)?L[1-9]\d*-(?:h\d\d|d)-([0-9a-f]{16})-[0-9a-f]{8}\.parquet$/.exec(key)
  if (!m || (m[2] === 'spans') !== (m[5] !== undefined)) return { unreadable: 'not a compaction output key' }
  const [, cell, table, tenant, day, hour, inputs16] = m
  if (meta === undefined) return { unreadable: 'no inputs recorded' }
  let rec: { v?: unknown; inputs?: unknown }
  try {
    rec = JSON.parse(meta) as typeof rec
  } catch {
    return { unreadable: 'inputs record is not JSON' }
  }
  if (typeof rec !== 'object' || rec === null) return { unreadable: 'inputs record is not an object' }
  if (rec.v !== COMPACTION_INPUTS_VERSION) return { unreadable: `inputs record version ${JSON.stringify(rec.v)}; this code reads ${COMPACTION_INPUTS_VERSION}` }
  const inputs = rec.inputs
  // A metric output's inputs are of both metric tables; a span or log output's of its own table
  // (and, for `spans`, its own hour): always this tenant and day.
  const prefixes = table!.startsWith('metric_')
    ? (['metric_samples', 'metric_series'] as const).map((t) => dataKeyPrefix(cell!, t, tenant!, day!))
    : [dataKeyPrefix(cell!, table as SignalTable, tenant!, day!, hour === undefined ? undefined : Number(hour))]
  if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every((k) => typeof k === 'string' && prefixes.some((p) => k.startsWith(p) && !k.slice(p.length).includes('/')))) {
    return { unreadable: 'inputs are not keys of this tenant and day' }
  }
  if ((await inputsHash16(inputs as string[])) !== inputs16) return { unreadable: 'inputs do not hash to the key' }
  return { inputs: inputs as string[] }
}

/** One look for something to merge. */
interface Look {
  now: number
  /** False: whatever is due without the files of failed merges. True: only those files, where they are due again. */
  retry: boolean
  failed: FailedMerges
  found?: StepOptions['found']
  prices: Prices
  reads?: FooterReads
  /** Set as the step goes: the merge it has started, and what that is doing. */
  job?: JobSummary
  at: MergePhase
}

/** `chooseJob`, leaving out the files of failed merges or, in a look for retries, over the files of one of them at a time; and the files this run does without. */
function pick<T extends Unit>(units: T[], strays: Span[], policy: CompactPolicy, kind: MergeKind, look: Look): { job: Job<T> | null; nextDueAt: number | null } {
  for (const f of look.failed.refresh(kind, new Set(units.map((u) => contentHash(u.key))), look.now)) look.found?.(f)
  const may = look.failed.may(kind, look.now)
  if (may === 'none' || (look.retry && may !== 'all')) return { job: null, nextDueAt: null }
  const noted = look.failed.filesOf(kind)
  const only = may === 'newest' ? newestDay(units, noted) : undefined
  const choose = (files: ReadonlySet<string>, inside: boolean, p: CompactPolicy) => {
    const takes = (u: T) => files.has(contentHash(u.key)) === inside && !look.reads?.passes(kind, u.key) && (only === undefined || u.day === only)
    // What is left out is still live: a merge must not jump over it.
    return chooseJob(units.filter(takes), look.now, p, [...strays, ...units.filter((u) => !takes(u)).flatMap((u) => u.files.map(spanOf))], kind, look.prices, !look.retry && noted.size > 0)
  }
  if (!look.retry) return choose(noted, false, policy)
  let nextDueAt: number | null = null
  for (const f of look.failed.retries(kind, look.now)) {
    const retry = (most: number) => choose(new Set(f.files), true, { ...policy, maxInputPairs: Math.min(policy.maxInputPairs, most) })
    let r = retry(nextInputs(f))
    // One file alone is a merge only where it lifts it (a closed day): elsewhere two are the fewest.
    if (!r.job && nextInputs(f) === 1) r = retry(2)
    if (r.job) return r
    nextDueAt = earliest(nextDueAt, r.nextDueAt)
  }
  // Of the files that are set aside, the first in turn that is a merge alone; or two, of those that are none.
  const aside = look.failed.asideDue(kind, look.now)
  for (let n = 1; aside.length > 0; n *= 8) {
    for (const maxInputPairs of n === 1 ? [1] : [1, 2]) {
      const r = choose(new Set(aside.slice(0, n)), true, { ...policy, maxInputPairs })
      if (r.job) return r
      nextDueAt = earliest(nextDueAt, r.nextDueAt)
    }
    if (n >= aside.length) break
  }
  return { job: null, nextDueAt }
}

/** The newest day of the units that are not known to fail. */
const newestDay = (units: readonly Unit[], noted: ReadonlySet<string>): string | undefined =>
  units.reduce<string | undefined>((a, u) => ((a === undefined || u.day > a) && !noted.has(contentHash(u.key)) ? u.day : a), undefined)

/**
 * `pick`, by what the files hold. The ledger knows a file's rows and size, from which its price is
 * guessed at first; the footers of the files chosen then say what a merge of them costs, and while that
 * is news it chooses again: fewer files, or others. Past what the run may read (`FooterReads`) it does
 * without the files whose footers it has not read.
 */
async function choose<T extends Unit>(env: CompactEnv, units: T[], strays: Span[], policy: CompactPolicy, kind: MergeKind, look: Look): Promise<{ job: Job<T>; summary: JobSummary } | { job: null; nextDueAt: number | null }> {
  for (;;) {
    const { job, nextDueAt } = pick(units, strays, policy, kind, look)
    if (!job) return { job, nextDueAt }
    const summary = summarise(kind, job, look.prices, !look.retry && job.day === newestDay(units, look.failed.filesOf(kind)))
    const unread = (us: readonly T[]) => us.filter((u) => u.files.some((f) => !look.prices.has(f.key)))
    const wanted = unread(job.inputs)
    if (wanted.length === 0) return { job, summary }
    const files: LiveFile[] = []
    const room = look.reads?.room(kind) ?? Infinity
    for (const u of wanted) if (files.length + u.files.length <= room) files.push(...u.files)
    if (files.length > 0) {
      look.job = summary // a file that cannot be read is this merge's failure
      const reads = await readPrices(env.BUCKET, files, look.prices)
      look.job = undefined
      look.reads?.count(kind, files.length, reads)
    }
    if (look.reads && unread(wanted).length > 0) {
      const candidates = unread(units).filter((u) => u.level < 2 || u.bytes < policy.smallL2Bytes)
      look.reads.stop(kind, candidates.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : (a.hour ?? 0) - (b.hour ?? 0) || byPrecedence(a, b))).map((u) => u.key))
    }
  }
}

function summarise(kind: MergeKind, job: Job<Unit>, prices: Prices, newest: boolean): JobSummary {
  // The key lists (for `remove` and the output name) are sorted by key, per contracts/TABLES.md;
  // for a metric merge first the samples files, then the series files.
  const keys = (i: number) => job.inputs.flatMap((u) => u.files[i]?.key ?? []).sort()
  return {
    ...(kind === 'metric' ? {} : { table: kind }),
    day: job.day,
    level: job.level,
    ...(job.hour !== undefined ? { hour: job.hour } : {}),
    why: job.why,
    inputs: [...keys(0), ...keys(1)],
    inputBytes: job.inputs.reduce((a, u) => a + u.bytes, 0),
    inputRows: job.inputs.reduce((a, u) => a + unitRows(u), 0),
    modelledCpuMs: jobMs(kind, job.inputs, prices),
    newest,
  }
}

/**
 * One merge, or `idle`. Whatever is due without the files of failed merges (`StepOptions.failed`)
 * goes first, whichever table it is in; then the files of a failed merge that are due again.
 * Rejects with a `MergeError` when a merge it started throws, and with anything else when it could
 * not look (the ledger does not answer).
 */
export async function compactStep(env: CompactEnv, engine: Engine, tenant: string, opts: StepOptions = {}): Promise<StepResult> {
  if (!TENANT_ID.test(tenant)) throw new Error('compact: tenant id must match [A-Za-z0-9_-]{1,64}')
  const started = Date.now()
  const now = opts.now ?? started
  const failed = opts.failed ?? new FailedMerges()
  const prices: Prices = opts.prices ?? new Map()
  let nextDueAt: number | null = null
  let unpaired: string[] = []
  let tooLarge: number | undefined
  for (const retry of failed.hasRetries(now, opts.skip) ? [false, true] : [false]) {
    const look: Look = { now, retry, failed, found: opts.found, prices, reads: opts.reads, at: 'read' }
    let r: StepResult
    try {
      r = await lookAndMerge(env, engine, tenant, started, look, opts)
    } catch (e) {
      throw look.job ? new MergeError(look.job, look.at, e) : e
    }
    if (r.status !== 'idle') return r
    nextDueAt = earliest(nextDueAt, r.nextDueAt)
    unpaired = r.unpaired
    tooLarge ??= r.tooLarge
  }
  return { status: 'idle', nextDueAt: earliest(nextDueAt, failed.nextAt(now)), unpaired, ...(tooLarge !== undefined ? { tooLarge } : {}) }
}

/** See `CompactRun.tooLarge`. */
const overBytes = (units: readonly Unit[], policy: CompactPolicy): number => units.filter((u) => u.level < 2 && u.bytes > policy.maxInputBytes).length

async function lookAndMerge(env: CompactEnv, engine: Engine, tenant: string, started: number, look: Look, opts: StepOptions): Promise<StepResult> {
  const policy = { ...DEFAULT_POLICY, ...opts.policy }
  const cell = env.CELL || 'cell-0'
  const ledger = env.LEDGER.get(env.LEDGER.idFromName(tenant))

  const plans = await consistentPlans(ledger)
  const { pairs, unpaired } = pairFiles(plans.samples.files, plans.series.files)
  const stray = new Set(unpaired)
  const strays = [...plans.samples.files, ...plans.series.files].filter((f) => stray.has(f.key)).map(spanOf)
  const chosen = opts.skip?.has('metric') ? { job: null, nextDueAt: null } : await choose(env, pairs, strays, policy, 'metric', look)
  if (!chosen.job) {
    // Nothing for the metric tables: the span and log tables, each on its own.
    const signals = signalEngine(engine)
    let due = chosen.nextDueAt
    let tooLarge = opts.skip?.has('metric') ? 0 : overBytes(pairs, policy)
    if (signals) {
      for (const table of SIGNAL_TABLES) {
        if (opts.skip?.has(table)) continue
        const r = await signalStep(env, signals, ledger, tenant, table, cell, policy, started, look, opts)
        if (r.status !== 'idle') return r
        due = earliest(due, r.nextDueAt)
        tooLarge += r.tooLarge ?? 0
      }
    }
    return { status: 'idle', nextDueAt: due, unpaired, ...(tooLarge > 0 ? { tooLarge } : {}) }
  }
  const { job, summary } = chosen
  await opts.hooks?.afterPlan?.(job)

  // Inputs in ascending precedence, the order a query reads them in (the ledger's plan): the
  // engine lets the later file win, so every row of the output is its latest write.
  const ordered = [...job.inputs].sort(byPrecedence)
  const inSamples = ordered.map((p) => p.samples)
  const inSeries = ordered.map((p) => p.series)
  if (opts.cpuBudgetMs !== undefined && summary.modelledCpuMs > opts.cpuBudgetMs) return { status: 'budget', job: summary, cpuBudgetMs: opts.cpuBudgetMs }
  look.job = summary
  opts.charge?.(summary.modelledCpuMs)
  await opts.starting?.(summary)
  // The outputs must carry their inputs (R2 metadata); a merge too wide for that is refused
  // before any work, never written without them (the sweep could then never judge it).
  const record = encodeCompactionInputs(summary.inputs)
  if (new TextEncoder().encode(record).byteLength > COMPACTION_INPUTS_MAX_BYTES) {
    return { status: 'error', job: summary, reason: 'too_many_inputs', detail: `the names of ${summary.inputs.length} inputs do not fit in ${COMPACTION_INPUTS_MAX_BYTES} bytes of object metadata; lower maxInputPairs` }
  }

  // One table at a time, so only one table's inputs are in memory with the engine's copy.
  const merged: EncodedFile[] = []
  for (const [table, files] of [['metric_samples', inSamples], ['metric_series', inSeries]] as const) {
    look.at = 'read'
    const inputs = await fetchAll(env.BUCKET, files.map((f) => f.key))
    look.at = 'merge'
    const out = engine.mergeFiles(table, inputs)
    // A merge only removes duplicates: it cannot have more rows than its inputs together,
    // nor fewer than its largest input. Anything else is a bug; publish nothing.
    const total = files.reduce((a, f) => a + f.rows, 0)
    const largest = Math.max(...files.map((f) => f.rows))
    if (out.rows > total || out.rows < largest || out.day !== job.day || out.table !== table) {
      return { status: 'error', job: summary, reason: 'row_count', detail: `${table}: merged ${out.rows} rows of day ${out.day} from inputs of ${total} rows (largest ${largest}) of day ${job.day}` }
    }
    merged.push(out)
  }

  look.at = 'write'
  const inputs16 = await inputsHash16(summary.inputs)
  const outputs: FileEntry[] = []
  const digests: ArrayBuffer[] = []
  for (const f of merged) {
    const digest = await sha256(f.bytes)
    const key = compactedKey({ cell, table: f.table, tenant, day: f.day, level: job.level, hour: job.hour, inputs16, sha256Hex: hex(digest) })
    outputs.push({ table: f.table, day: f.day, key, bytes: f.bytes.byteLength, rows: f.rows, minTs: f.minTs, maxTs: f.maxTs, level: job.level, index: f.index })
    digests.push(digest)
  }
  // Both PUTs at once: a PUT costs about the same however large it is. Each object carries
  // the list of its inputs, which is what lets the orphan sweep judge it (see above).
  const put = await Promise.all(merged.map((f, i) => putFile(env.BUCKET, outputs[i]!.key, f.bytes, digests[i]!, { [COMPACTION_INPUTS_META]: record })))
  await opts.hooks?.afterPut?.(outputs)

  if (Date.now() - started > policy.maxStepMs) {
    return { status: 'error', job: summary, reason: 'too_slow', detail: `the step took longer than ${policy.maxStepMs} ms; its outputs are left for the orphan sweep` }
  }
  // ONE replace for both tables: the series file and the samples file stay paired.
  look.at = 'swap'
  const r = await ledger.replace({ remove: summary.inputs, add: outputs })
  if (r.status === 'ok') return { status: 'merged', job: summary, version: r.version, outputs, put }
  if (r.status === 'invalid') return { status: 'error', job: summary, reason: 'invalid', detail: r.reason }
  // Conflict: nothing was swapped. The outputs are LEFT where they are, for the orphan sweep.
  // "An input is gone, so no step can list them" is true only once that removal is logged:
  // a ledger rebuilt from its log can bring the input back, and an identical step (same
  // inputs, so the same keys) can then commit these very objects (spec/README.md F14). The
  // sweep deletes them once one of their inputs is gone for good (janitor/, review R-2).
  if (r.status === 'conflict') return { status: 'conflict', job: summary, missing: r.missing, blocking: r.blocking ?? [] }
  // An answer this code does not know (a newer ledger, `schema_too_new`): fail closed, so the
  // maintenance run is retried; never take it for a conflict or a success.
  throw new Error(`compact: the ledger answered replace with ${JSON.stringify((r as { status?: unknown }).status)}; nothing was swapped, retry`)
}

/** The span and log tables, in the order a step looks at them. */
export const SIGNAL_TABLES: readonly SignalTable[] = ['spans', 'trace_index', 'logs']

/** The engine's signal merge, if it has one (engine/wasm ABI 4); without it only metrics are compacted. */
const signalEngine = (engine: Engine): (Engine & SignalMergeEngine) | null =>
  typeof (engine as Partial<SignalMergeEngine>).mergeSignalFiles === 'function' ? (engine as Engine & SignalMergeEngine) : null

/**
 * One merge of a span or log table, by the rules of the metric step above (D30): plan, choose
 * (`chooseJob` over one-file units; `spans` never across an hour), GET the inputs, merge them in
 * ascending precedence, refuse a result that is not a merge of them, PUT the output with its
 * inputs record under its content-hashed key (`If-None-Match: *`, adopting an identical object),
 * then ONE `replace`. It never deletes an object. `idle` when the table has nothing to merge.
 */
async function signalStep(
  env: CompactEnv,
  engine: Engine & SignalMergeEngine,
  ledger: DurableObjectStub<Ledger>,
  tenant: string,
  table: SignalTable,
  cell: string,
  policy: CompactPolicy,
  started: number,
  look: Look,
  opts: StepOptions,
): Promise<StepResult> {
  const plan = await ledger.plan({ table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
  const units = plan.files.map(signalUnit)
  const chosen = await choose(env, units, [], policy, table, look)
  if (!chosen.job) {
    const tooLarge = overBytes(units, policy)
    return { status: 'idle', nextDueAt: chosen.nextDueAt, unpaired: [], ...(tooLarge > 0 ? { tooLarge } : {}) }
  }
  const { job, summary } = chosen
  await opts.hooks?.afterPlan?.(job)
  const ordered = [...job.inputs].sort(byPrecedence).map((u) => u.files[0]!)
  if (opts.cpuBudgetMs !== undefined && summary.modelledCpuMs > opts.cpuBudgetMs) return { status: 'budget', job: summary, cpuBudgetMs: opts.cpuBudgetMs }
  look.job = summary
  opts.charge?.(summary.modelledCpuMs)
  await opts.starting?.(summary)
  const record = encodeCompactionInputs(summary.inputs)
  if (new TextEncoder().encode(record).byteLength > COMPACTION_INPUTS_MAX_BYTES) {
    return { status: 'error', job: summary, reason: 'too_many_inputs', detail: `the names of ${summary.inputs.length} inputs do not fit in ${COMPACTION_INPUTS_MAX_BYTES} bytes of object metadata; lower maxInputPairs` }
  }
  const inputs = await fetchAll(env.BUCKET, ordered.map((f) => f.key))
  look.at = 'merge'
  const out: EncodedSignalFile = engine.mergeSignalFiles(table, inputs)
  // A merge only removes duplicates (spans, logs) or joins one trace's rows (trace_index): never
  // more rows than its inputs together, nor fewer than its largest input; one partition.
  const largest = Math.max(...ordered.map((f) => f.rows))
  if (out.rows > summary.inputRows || out.rows < largest || out.day !== job.day || out.table !== table || (table === 'spans' && out.hour !== job.hour)) {
    return { status: 'error', job: summary, reason: 'row_count', detail: `${table}: merged ${out.rows} rows of day ${out.day} hour ${out.hour} from inputs of ${summary.inputRows} rows (largest ${largest}) of day ${job.day} hour ${job.hour}` }
  }
  look.at = 'write'
  const inputs16 = await inputsHash16(summary.inputs)
  const digest = await sha256(out.bytes)
  const key = compactedKey({ cell, table, tenant, day: out.day, level: job.level, hour: table === 'spans' ? out.hour! : job.hour, inputs16, sha256Hex: hex(digest) })
  const output: FileEntry = { table, day: out.day, key, bytes: out.bytes.byteLength, rows: out.rows, minTs: out.minTs, maxTs: out.maxTs, level: job.level, index: out.index }
  const put = await putFile(env.BUCKET, key, out.bytes, digest, { [COMPACTION_INPUTS_META]: record })
  await opts.hooks?.afterPut?.([output])
  if (Date.now() - started > policy.maxStepMs) {
    return { status: 'error', job: summary, reason: 'too_slow', detail: `the step took longer than ${policy.maxStepMs} ms; its outputs are left for the orphan sweep` }
  }
  look.at = 'swap'
  const r = await ledger.replace({ remove: summary.inputs, add: [output] })
  if (r.status === 'ok') return { status: 'merged', job: summary, version: r.version, outputs: [output], put: [put] }
  if (r.status === 'invalid') return { status: 'error', job: summary, reason: 'invalid', detail: r.reason }
  // Conflict: nothing swapped, the output LEFT for the orphan sweep (D30), as for metrics.
  if (r.status === 'conflict') return { status: 'conflict', job: summary, missing: r.missing, blocking: r.blocking ?? [] }
  throw new Error(`compact: the ledger answered replace with ${JSON.stringify((r as { status?: unknown }).status)}; nothing was swapped, retry`)
}

/** How soon a run that merged nothing is followed by another for the files it passed over (`FooterReads`). */
export const LOOK_AGAIN_MS = 6 * HOUR_MS

/** A step in which a merge was started. */
export type EndedStep = Extract<StepResult, { status: 'merged' | 'conflict' | 'error' }>

export interface CompactRun {
  /** Every step: a merge that threw is an `error` with `reason: 'exception'`. */
  steps: StepResult[]
  merged: number
  /**
   * True if the run stopped because of `maxSteps`, or of its CPU budget (D82), while there was still work,
   * or if it merged something and passed files over (`FooterReads`), which may be work.
   */
  more: boolean
  nextDueAt: number | null
  /** D82: modelled CPU of the merges this run started (`JobSummary.modelledCpuMs`), whatever their outcome. */
  modelledCpuMs: number
  /**
   * Units (`Unit`) below level 2 that alone are over `maxInputBytes`, of the tables the run looked at to the end:
   * no merge takes them. They stay live, readable and correct. Absent when there is none.
   */
  tooLarge?: number
}

/**
 * Run steps until there is nothing to merge, `maxSteps`, or (D82) a merge whose modelled CPU is
 * more than what is left of `cpuBudgetMs`: each step is priced before it starts and started only if
 * it fits, so a run never starts the merge that would take it past its budget.
 *
 * A merge that fails, or throws, ends the run's work on its kind of table only (D113): a table whose
 * merges fail spends one merge of the run's budget, and the other tables get the rest. It is noted
 * in `opts.failed`, which the caller keeps for the tenant's later runs. The run itself rejects only
 * when it cannot tell what to merge (the ledger does not answer). `ended` is called, and awaited, after
 * every merge, whatever came of it, with the note of one that failed: the next one may end the invocation.
 */
export async function compactTenant(env: CompactEnv, engine: Engine, tenant: string, opts: StepOptions & { maxSteps?: number; ended?(step: EndedStep, noted?: FailedMerge): Promise<void> } = {}): Promise<CompactRun> {
  const maxSteps = opts.maxSteps ?? 8
  const now = opts.now ?? Date.now()
  const failed = opts.failed ?? new FailedMerges()
  const prices: Prices = opts.prices ?? new Map()
  const skip = new Set(opts.skip)
  const refused = new Set<string>()
  let failures = 0
  const run: CompactRun = { steps: [], merged: 0, more: false, nextDueAt: null, modelledCpuMs: 0 }
  for (let i = 0; i < maxSteps; i++) {
    const left = opts.cpuBudgetMs === undefined ? undefined : Math.max(0, opts.cpuBudgetMs - run.modelledCpuMs)
    let r: StepResult
    try {
      r = await compactStep(env, engine, tenant, { ...opts, failed, prices, skip, ...(left !== undefined ? { cpuBudgetMs: left } : {}) })
    } catch (e) {
      if (!(e instanceof MergeError)) throw e
      const { job, at, cause, message: detail } = e
      r = cause instanceof MissingFile ? { status: 'error', job, reason: 'missing', key: cause.key, detail } : { status: 'error', job, reason: 'exception', at, fault: fault(cause), detail }
    }
    // A swap refused twice for the same files is not another run at work: planning again changes nothing.
    if (r.status === 'conflict') {
      const inputs = r.job.inputs.join('\n')
      if (refused.has(inputs)) r = { status: 'error', job: r.job, reason: 'conflict', detail: `the ledger refused the same swap twice (${r.missing.length} inputs missing, ${r.blocking.length} files in the way)` }
      refused.add(inputs)
    }
    run.steps.push(r)
    if (r.status === 'idle') {
      if (r.tooLarge !== undefined) run.tooLarge = r.tooLarge
      // What a kind that failed still has to do is left to the next run, soon.
      run.nextDueAt = failures > 0 ? earliest(r.nextDueAt, now + RETRY_AFTER_MS[0]!) : r.nextDueAt
      if (opts.reads?.left) {
        run.more = run.merged > 0
        run.nextDueAt = earliest(run.nextDueAt, now + LOOK_AGAIN_MS)
      }
      return run
    }
    if (r.status === 'budget') {
      run.more = true
      return run
    }
    // Spent whatever came of it: a conflict or an error after the merge has done the work too.
    run.modelledCpuMs += r.job.modelledCpuMs
    const kind = kindOf(r.job)
    const files = filesOf(r.job)
    let noted: FailedMerge | undefined
    let over: Found[] = []
    if (r.status === 'error') {
      failures++
      // A file that is not in R2 is what failed, not those it was to be merged with.
      const bad = r.reason === 'missing' ? filesOf(r.job, r.key) : files
      over = failed.end(kind, files.filter((f) => !bad.includes(f)))
      noted = failed.add(kind, bad, r.reason, now, r.job.newest)
      skip.add(kind)
    } else if (r.status === 'merged') {
      run.merged++
      over = failed.succeeded(kind, files, now)
    } else over = failed.end(kind, files)
    for (const f of over) opts.found?.(f)
    await opts.ended?.(r, noted)
  }
  run.more = true
  return run
}
