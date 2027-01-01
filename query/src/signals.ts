/**
 * Traces and logs: Tempo's and Loki's HTTP APIs over a tenant's `spans`, `trace_index` and
 * `logs` files and the tails of its `{pool}/traces` and `{pool}/logs` shards
 * (contracts/TRACES.md, contracts/LOGS.md, D57). The same seam as for metrics (design §2): the
 * ledger is read first, at one version for every table a query needs; files are pruned by
 * their index fragments and read through the leaf pool, at most six reads per leaf call;
 * shards are asked for their tail strictly after the plan and above its watermarks, and a
 * refusal sends the query back to the ledger (`readTails`). The engine (`SignalEngine` of
 * `contracts/engine.ts`) evaluates in one place, under the tenant's byte, file and row caps
 * and the bytes the engine may hold decoded (`maxDecodedBytes`); a query that does not fit one
 * place is refused (422), never cut short (README, "Traces and logs": split execution is not
 * built for them).
 *
 *   logs     plan(logs, hull of the selectors) → file plans by stream list and time → files ‖ tail → engine
 *   search   plan(trace_index, window ± traceMarginMs) → fragments ‖ tail → the traces
 *            overlapping the window, their hull and hours, cut to the margin → plan(spans, hull)
 *            at the same version → files → engine (spans outside the margin dropped)
 *   by ID    plan(trace_index, hint ± margin, or all time) → the row groups whose trace id range
 *            holds the id ‖ tail → the trace's hull and hours → plan(spans, hull), files of
 *            those hours only → engine
 *   metrics  span-local plans read the spans that start in the window; others as search
 *   tags     plan(spans, window) → files ‖ tail → engine
 *   plan     the same plans and checks as the query, stopped before its first read (`signalPlan`)
 *
 * The tenant is `c.tenant` (from the API key) and nothing else: every ledger, shard and file
 * read below is addressed by it.
 */
import type { FileEntry, LiveFile, Plan, Watermark } from '../../contracts/ledger'
import type { SignalFilePlan, SignalPlan, TraceReadPlan } from '../../contracts/engine'
import { ApiError, type Context, MAX_REFUSALS, MAX_VERSION_RETRIES, MissingFile, type Planned, checkDeadline, fetchFiles, growingReservation, hooks, inPrecedenceOrder, isolateBudget, liveSessions, openSession, plannedBytes, readTails, reserveBytes } from './coordinator'
import { signalByte, signalShards } from './shards'
import type { SignalBudget } from '../../engine/wasm-query/js/index'
import { MAX_NS, NS_PER_MS, msRange } from './sigparams'
import type { TenantLimits } from './config'

/** The span and log tables (contracts/TRACES.md, LOGS.md), by the names the ledger stores files under. */
export type SignalTable = 'spans' | 'trace_index' | 'logs'

/**
 * The ledger's `plan` for a span or log table (contracts/ledger.ts `Table` names them since
 * 2026-11-19). A ledger that does not list them yet throws `ledger: unknown table`: the query
 * is then answered 503 with that reason (README, "Needed changes elsewhere").
 */
async function planTable(c: Context, table: SignalTable, minTs: number, maxTs: number): Promise<Plan> {
  const ledger = c.env.LEDGER.get(c.env.LEDGER.idFromName(c.tenant))
  c.cost.planAttempts++
  try {
    return await ledger.plan({ table, minTs, maxTs })
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e)
    if (m.includes('unknown table')) throw new ApiError('unavailable', `the ledger does not list ${table} files yet (it knows the metric tables only); traces and logs need stage 2 of the write side`)
    throw e
  }
}

interface Round {
  /** The files of the round, in precedence order, with how each is read. */
  files: { f: LiveFile; plan: SignalFilePlan }[]
  bytes: number
  rows: number
  /**
   * Of `rows`, those the engine is sure to hold (D81): the rows of the row groups wholly inside
   * the call's range (logs: and holding only streams a selector admits). The row caps are checked
   * before any fetch on these, so a pre-check refuses only what the engine would refuse; the
   * engine counts the rest as it holds them. An engine before ABI 9 gives none: then all `rows`.
   */
  certain: number
  listed: number
}

/** Files of a plan to read: those the fragments do not skip (all of them, whole, with pruning off). */
function round(files: LiveFile[], plans: SignalFilePlan[] | null): Round {
  const ordered = inPrecedenceOrder(files)
  const out: Round = { files: [], bytes: 0, rows: 0, certain: 0, listed: files.length }
  for (const f of ordered) {
    const plan = plans ? plans[files.indexOf(f)]! : ({ rows: null, read: 'whole' } as SignalFilePlan)
    if (plan.read === 'skip') continue
    out.files.push({ f, plan })
    out.bytes += plannedBytes(planned(f, plan))
    out.rows += plan.rows ?? f.rows
    out.certain += plan.certain ?? plan.rows ?? f.rows
  }
  return out
}

const planned = (f: FileEntry, p: SignalFilePlan): Planned => ({ f, read: p.read === 'skip' || p.read === 'whole' ? 'whole' : p.read })

/** Whether the index fragments prune (a test turns it off to show that the answers do not change). */
const pruning = (): boolean => hooks.signalPruning !== false

/** Whether trace by ID reads bloom filters (D81; a test turns them off to show that the answers do not change). */
const blooms = (): boolean => hooks.signalBlooms !== false

/**
 * At most this many bloom filter range reads a table of a trace-by-ID lookup (twenty round trips
 * of six; review of D81 m-3). Past it the closest filters are read together (`coalesceReads`);
 * 60 left a compacted `spans` file of S17's volume unprobed, and trace by ID refused (S17, 04:31).
 */
export const MAX_BLOOM_READS = 120

/**
 * The reads joined across their smallest gaps (within a file) until there are at most `cap`
 * range reads: the fewest extra bytes for that many reads. A whole-file read counts as one.
 */
export function coalesceReads(reads: Planned[], cap: number): Planned[] {
  const count = (rs: Planned[]) => rs.reduce((a, r) => a + (Array.isArray(r.read) ? r.read.length : 1), 0)
  const over = count(reads) - cap
  if (over <= 0) return reads
  const sorted = reads.map((r) => (Array.isArray(r.read) ? { ...r, read: [...r.read].sort((a, b) => a[0] - b[0]) } : r))
  const gaps: { g: number; i: number; k: number }[] = []
  sorted.forEach((r, i) => {
    if (!Array.isArray(r.read)) return
    for (let k = 0; k + 1 < r.read.length; k++) gaps.push({ g: r.read[k + 1]![0] - (r.read[k]![0] + r.read[k]![1]), i, k })
  })
  gaps.sort((a, b) => a.g - b.g || a.i - b.i || a.k - b.k)
  const join = new Set(gaps.slice(0, over).map(({ i, k }) => `${i}:${k}`))
  return sorted.map((r, i) => {
    if (!Array.isArray(r.read)) return r
    const out: [number, number][] = []
    r.read.forEach(([off, len], k) => {
      const last = out.at(-1)
      if (k > 0 && join.has(`${i}:${k - 1}`) && last) last[1] = Math.max(last[0] + last[1], off + len) - last[0]
      else out.push([off, len])
    })
    return { ...r, read: out }
  })
}

/** Bytes already fetched for a query (its bloom filters), as a round of no files, for the caps. */
const spent = (bytes: number): Round => ({ files: [], bytes, rows: 0, certain: 0, listed: 0 })

/**
 * The refusals before anything is fetched: files and bytes of every round so far from the
 * ledger, and rows from the fragments. `rowRounds` are the rounds whose rows count against
 * `rowsLimit` together (a trace query's `trace_index` round and its `spans` round are checked
 * each on its own: a fragment is not a span; trace by ID checks no rows here: the engine counts
 * the trace's own spans, review r2 R2-M4a). `help` says what would make the query fit; it is
 * never advice that cannot help (review r2, R2-m5).
 */
function capsBeforeFetch(c: Context, rounds: Round[], rowsLimit: number, rowsName: 'max_spans' | 'max_log_rows', rowRounds: Round[], help: string): void {
  const files = rounds.reduce((a, r) => a + r.files.length, 0)
  const bytes = rounds.reduce((a, r) => a + r.bytes, 0)
  const rows = rowRounds.reduce((a, r) => a + r.certain, 0)
  c.cost.filesListed = rounds.reduce((a, r) => a + r.listed, 0)
  c.cost.filesSkipped = c.cost.filesListed - files
  c.cost.scanRows = rounds.reduce((a, r) => a + r.rows, 0)
  if (files > c.limits.maxFiles) throw new ApiError('execution', `query exceeded limit max_files: ${files} data files to read, the limit is ${c.limits.maxFiles}. ${help}`)
  if (bytes > c.limits.maxFetchBytes) throw tooMuchSignal(c, 'the data files to read', bytes, help)
  if (rows > rowsLimit) {
    throw new ApiError('execution', `query exceeded limit ${rowsName}: the data files to read hold at least ${rows} rows the query would hold, the limit is ${rowsLimit}. ${help}`)
  }
}

/** `max_fetch_bytes` for a span or log read, with what would help (not the metrics' "select fewer metrics by name"). */
const tooMuchSignal = (c: Context, what: string, bytes: number, help: string, atLeast = false): ApiError =>
  new ApiError('execution', `query exceeded limit max_fetch_bytes: ${what} ${atLeast ? 'are at least' : 'are'} ${bytes} bytes, the limit is ${c.limits.maxFetchBytes}. ${help}`)

/** What helps a query refused before it reads (review r2, R2-m5). */
const HELP = {
  logs: 'Narrow the time range, or select fewer streams.',
  labels: 'Narrow the time range, or pass a stream selector that matches fewer streams.',
  spans: 'Narrow the time range.',
  /** The `trace_index` read of a search or a hinted trace by ID: the window plus the margin on each side. */
  bound: (c: Context) => `Narrow the time range: a trace query reads trace_index over its window widened by traceMarginMs (${c.limits.traceMarginMs} ms) on each side.`,
  /** A trace by ID without a hint: every `trace_index` file the tenant holds. */
  allTime: 'Send start and end (seconds) with the trace id: without them every trace_index file the tenant holds is read; with them, those of the range and traceMarginMs around it.',
}

/** What an engine call may hold (`maxDecodedBytes`, README "Memory"), and for traces the spans that are its data. */
const budget = (c: Context, bound?: { lo: bigint; hi: bigint }, ranges?: { lo: bigint; hi: bigint }[]): SignalBudget =>
  bound ? { maxBytes: c.limits.maxDecodedBytes, bound, ...(ranges ? { ranges } : {}) } : { maxBytes: c.limits.maxDecodedBytes }

/** A query's re-plan bookkeeping, as for metrics: each shard or missing file may send it back to the ledger `MAX_REFUSALS` times. */
function refusals(): { refused: (who: string, why: string) => void; known: Map<string, number> } {
  const counts = new Map<string, number>()
  return {
    known: new Map(),
    refused: (who, why) => {
      const n = (counts.get(who) ?? 0) + 1
      counts.set(who, n)
      if (n > MAX_REFUSALS) throw new ApiError('unavailable', `${why}, and the ledger does not catch up; retry later`)
    },
  }
}

/** Fetch these files; a missing one is a refusal (the plan is older than a deletion). */
async function fetchRound(c: Context, r: Round, have: Map<string, Uint8Array>, refused: (who: string, why: string) => void): Promise<Uint8Array[] | null> {
  try {
    const got = await fetchFiles(
      c,
      r.files.map(({ f, plan }) => planned(f, plan)),
      have,
    )
    c.cost.filesRead += r.files.length
    c.cost.bytesRead += r.bytes
    return got
  } catch (e) {
    if (!(e instanceof MissingFile)) throw e
    refused(`file ${e.key}`, e.message)
    return null
  }
}

/**
 * The tails of a signal's shards above the plan's watermarks, under what the files leave of
 * `maxFetchBytes`; null: refused, read the ledger again. `bound` is the nanosecond range the
 * caller selects rows in (inclusive): the shard skips span and log batches whose time bounds,
 * recorded at append, lie outside it (D72; contracts/BATCH.md "Tail reads of spans and log
 * records by time"), and returns every other batch whole. A shard of an earlier release
 * ignores the range for these batches and returns them all, as before.
 */
async function readSignalTail(
  c: Context,
  signal: 'traces' | 'logs',
  watermarks: Watermark[],
  lakeBytes: number,
  rf: ReturnType<typeof refusals>,
  bound: { lo: bigint; hi: bigint },
): Promise<Uint8Array[] | null> {
  // An empty range selects no row: no tail is read. (A Loki `query_range` with `start == end`
  // has the selector range `[S, S)`, `hi = S - 1`; sent as is, `minTs > maxTs` is `invalid` at the
  // shard and the query would be 503 on every retry: review of D72, m-3.) Otherwise `lo <= hi`
  // gives `minTs <= maxTs`: flooring keeps the order.
  if (bound.lo > bound.hi) {
    c.cost.shardsAsked = 0
    return []
  }
  const shards = await signalShards(c.env, c.tenant, signal, watermarks)
  c.cost.shardsAsked = shards.length
  // The signal (`readTails` adds it) and the bound's milliseconds, each end floored: every batch
  // holding a row inside the bound is returned (D72). Series fields stay unsent: they select
  // metric rows only (shard/src/tail.ts). Paged under ONE budget over the signal's shards, each
  // page checked against the query's deadline (`readShared`, review of D54 M-2 and m-7).
  const t = await readTails(c, shards, watermarks, rf.known, rf.refused, msRange(bound.lo, bound.hi), c.limits.maxFetchBytes - lakeBytes, signalByte(signal))
  if (t.again) return null
  if (t.over) throw tooMuchSignal(c, `the data files to read plus the unflushed ${signal === 'traces' ? 'span' : 'log'} batches that overlap the query's range`, lakeBytes + t.atLeast, signal === 'traces' ? 'Narrow the time range (a search reads the unflushed spans of its window and traceMarginMs around it), or retry once the tail is flushed.' : 'Narrow the time range, or retry once the tail is flushed.', !t.exact)
  return t.reads.flatMap((r) => r.batches.map((b) => b.payload))
}

/** Time the engine call and record what it held. */
function timed<T>(c: Context, f: () => T): T {
  const t0 = performance.now()
  try {
    return f()
  } finally {
    c.cost.engineMs += Math.round(performance.now() - t0)
    c.cost.wasmMemoryBytes = c.engine.memoryBytes()
  }
}

/** An engine call: timed, its memory recorded. Its errors are typed (`QueryError`: a limit is a 422 naming it). */
const engineCall = timed

// ───────────────────────────────── logs ─────────────────────────────────

/** The length of a query's text, before it is planned: the limit that PromQL has. */
function checkLength(c: Context, query: string): void {
  const max = c.limits.maxQueryBytes
  const bytes = new TextEncoder().encode(query).length
  if (bytes > max) throw new ApiError('execution', `query exceeded limit max_query_bytes: ${bytes} bytes of query text, the limit is ${max}`)
}

export interface LogQuery {
  query: string
  kind: 'range' | 'instant'
  startNs: bigint
  endNs: bigint
  stepNs: bigint
  limit: number
  direction: 'forward' | 'backward'
}

/** The hull of a log query's half-open selector ranges, both ends inclusive; null when it reads nothing. */
function hullOf(selectors: { start: string; end: string }[]): { lo: bigint; hi: bigint } | null {
  if (selectors.length === 0) return null
  const lo = selectors.reduce((a, s) => (BigInt(s.start) < a ? BigInt(s.start) : a), BigInt(selectors[0]!.start))
  const hi = selectors.reduce((a, s) => (BigInt(s.end) > a ? BigInt(s.end) : a), BigInt(selectors[0]!.end)) - 1n
  return { lo, hi }
}

/** Loki's `query_range` / `query`: the `data` object as the engine wrote it. */
export async function logQuery(c: Context, q: LogQuery): Promise<string> {
  checkLength(c, q.query)
  const plan = c.engine.lqPlan(q.kind, q.query, q.startNs, q.endNs, q.stepNs)
  const hull = hullOf(plan.selectors)
  if (!hull) return engineCall(c, () => c.engine.lqQuery([], [], q.query, { ...q, maxRows: c.limits.maxLogRows, maxSeries: c.limits.maxSeries, maxSteps: c.limits.maxSteps }, budget(c)).json)
  const { lo, hi } = hull
  const { minTs, maxTs } = msRange(lo, hi)
  const rf = refusals()
  const have = new Map<string, Uint8Array>()
  for (let attempt = 1; ; attempt++) {
    checkDeadline(c)
    const p = await planTable(c, 'logs', minTs, maxTs)
    c.cost.ledgerVersion = p.version
    if (hooks.afterPlan) await hooks.afterPlan(c.tenant, attempt)
    const r = round(p.files, pruning() ? c.engine.lqFilePlan(p.files.map((f) => f.index), plan.selectors) : null)
    c.cost.pruning = pruning() ? 'fragments' : 'off'
    capsBeforeFetch(c, [r], c.limits.maxLogRows, 'max_log_rows', [r], HELP.logs)
    const release = reserveBytes(c, r.bytes)
    try {
      const [files, tails] = await Promise.all([fetchRound(c, r, have, rf.refused), readSignalTail(c, 'logs', p.watermarks, r.bytes, rf, { lo, hi })])
      if (!files || !tails) continue
      checkDeadline(c)
      const out = engineCall(c, () =>
        c.engine.lqQuery(files, tails, q.query, { ...q, maxRows: c.limits.maxLogRows, maxSeries: c.limits.maxSeries, maxSteps: c.limits.maxSteps }, budget(c)),
      )
      c.cost.rowsDecoded = out.rows
      return out.json
    } finally {
      release()
    }
  }
}

/** Loki's `/labels`, `/label/<name>/values` and `/series`: the `data` array as JSON text. */
export async function logLabels(c: Context, kind: 'names' | 'values' | 'series', name: string, selectors: string[], startNs: bigint, endNs: bigint): Promise<string> {
  const { minTs, maxTs } = msRange(startNs, endNs)
  const rf = refusals()
  const have = new Map<string, Uint8Array>()
  for (let attempt = 1; ; attempt++) {
    checkDeadline(c)
    const p = await planTable(c, 'logs', minTs, maxTs)
    c.cost.ledgerVersion = p.version
    // A file whose fragment lists its streams is answered from the fragment (no read); the
    // others are read by time, `labels` and `ts` only.
    const listing = (f: LiveFile) => pruning() && f.index.includes('"streams":')
    const fromFragments = p.files.filter(listing)
    const toRead = p.files.filter((f) => !listing(f))
    const plans = pruning() ? c.engine.lqFilePlan(toRead.map((f) => f.index), [{ matchers: [], start: String(startNs), end: String(endNs + 1n) }]) : null
    const r = round(toRead, plans)
    r.listed = p.files.length
    c.cost.pruning = pruning() ? 'fragments' : 'off'
    capsBeforeFetch(c, [r], c.limits.maxLogRows, 'max_log_rows', [r], HELP.labels)
    const [files, tails] = await Promise.all([fetchRound(c, r, have, rf.refused), readSignalTail(c, 'logs', p.watermarks, r.bytes, rf, { lo: startNs, hi: endNs })])
    if (!files || !tails) continue
    // What the engine reads, keeps and answers is bounded by the tenant's budget (review r2,
    // R2-M1: before, nothing was counted): past it 422 `max_decoded_bytes`, never a shortened list.
    return engineCall(c, () => c.engine.lqLabels(kind, name, selectors, startNs, endNs, inPrecedenceOrder(fromFragments).map((f) => f.index), files, tails, budget(c)))
  }
}

// ───────────────────────────────── traces ─────────────────────────────────

/**
 * The span starts a trace query's data is cut to (D62): its window widened by the tenant's
 * `traceMarginMs` on both sides, within what storage holds. A span of a found trace that starts
 * inside it is read; one that starts outside it is not part of the answer, with pruning on or
 * off alike (the engine drops it before de-duplication).
 */
export function traceBound(c: Context, window: { lo: bigint; hi: bigint }): { lo: bigint; hi: bigint } {
  const margin = BigInt(c.limits.traceMarginMs) * NS_PER_MS
  const lo = window.lo - margin
  const hi = window.hi + margin
  return { lo: lo < 0n ? 0n : lo, hi: hi > MAX_NS ? MAX_NS : hi }
}

/**
 * Trace by ID by membership (D81): the plans of `files` for `id`, without the row groups whose
 * `trace_id` bloom filter rules the id out. The filters the plans list (`bloom`, from the
 * fragments' `bf`) are fetched, one range per filter, and handed to the engine (`tqProbe`), which
 * keeps every group whose fragment names no filter, whose filter was not read or does not parse:
 * a filter only saves reads. Their bytes count against `maxFetchBytes` with everything else the
 * query reads (`spent`), and are refused before they are fetched past it; their files count
 * against `maxFiles`. Null: a file was missing (the plan is stale, read the ledger again).
 */
async function probed(
  c: Context,
  table: 'spans' | 'trace_index',
  files: LiveFile[],
  plans: SignalFilePlan[],
  q: { lo: bigint; hi: bigint; id: Uint8Array; ranges?: { lo: bigint; hi: bigint }[] },
  spent: number,
  help: string,
  have: Map<string, Uint8Array>,
  refused: (who: string, why: string) => void,
): Promise<{ plans: SignalFilePlan[]; bytes: number; files: number } | null> {
  const want = files.map((f, i) => ({ f, i, p: plans[i]! })).filter(({ p }) => p.read !== 'skip' && (p.bloom?.length ?? 0) > 0)
  if (want.length === 0) return { plans, bytes: 0, files: 0 }
  // Few, coalesced reads (review of D81 m-3): the engine joins a file's filters less than the gap
  // apart (ABI 11); past `MAX_BLOOM_READS` range reads the closest are joined until there are that
  // many. When they cannot be (more files than reads), or the joined reads do not fit the fetch
  // cap, the table is not probed and its row groups are read as planned (the filters only ever
  // save reads; the byte cap still holds for what is read instead).
  const cap = hooks.maxBloomReads ?? MAX_BLOOM_READS
  const reads = coalesceReads(want.map(({ f, p }) => ({ f, read: p.bloom! })), cap)
  const ranges = reads.reduce((a, r) => a + (Array.isArray(r.read) ? r.read.length : 1), 0)
  const bytes = reads.reduce((a, r) => a + plannedBytes(r), 0)
  const joined = bytes - want.reduce((a, { f, p }) => a + plannedBytes({ f, read: p.bloom! }), 0)
  if (ranges > cap || (joined > 0 && spent + bytes > c.limits.maxFetchBytes)) {
    c.cost.bloomUnprobed += want.length
    return { plans, bytes: 0, files: 0 }
  }
  if (want.length > c.limits.maxFiles) throw new ApiError('execution', `query exceeded limit max_files: ${want.length} bloom filters to read, the limit is ${c.limits.maxFiles}. ${help}`)
  if (spent + bytes > c.limits.maxFetchBytes) throw tooMuchSignal(c, `the ${table} bloom filters to read plus what the query read before them`, spent + bytes, help)
  let got: Uint8Array[]
  try {
    got = await fetchFiles(c, reads, have)
  } catch (e) {
    if (!(e instanceof MissingFile)) throw e
    refused(`file ${e.key}`, e.message)
    return null
  }
  const containers: Uint8Array[] = files.map(() => new Uint8Array(0))
  want.forEach(({ i }, k) => (containers[i] = got[k]!))
  const out = engineCall(c, () => c.engine.tqProbe(table, files.map((f) => f.index), q.lo, q.hi, q.id, q.ranges, containers))
  c.cost.bloomFiles += want.length
  c.cost.bloomBytes += bytes
  c.cost.bytesRead += bytes
  c.cost.bloomSkipped += out.reduce((a, p) => a + (p.skipped ?? 0), 0)
  return { plans: out, bytes, files: want.length }
}

/**
 * One ledger version of `trace_index` and `spans` for a search, a metrics query that needs
 * whole traces, or a trace by ID (D62):
 *
 *   1. `plan(trace_index, bound)`, where `bound` is the window widened by `traceMarginMs`; the
 *      row groups whose fragments overlap the bound (and, by ID, whose trace-id range holds
 *      the id); with the tail, the engine finds the traces whose extent, merged over every
 *      fragment and tail span inside the bound, overlaps the window, the hull of those extents
 *      cut to the bound, and the ranges their pieces cover (`tqExtent`; it holds the window's
 *      traces and the ids of those after it, not every trace of the bound: review r2 R2-M3a);
 *   2. `plan(spans, hull)` at the same version (else start again); the span row groups whose
 *      starts overlap one of the ranges (ABI 8; before, the whole hull: one long trace stretched
 *      the read to the margin, review r2 R2-M3b), by ID only in the hours the fragments name;
 *   3. the engine call, with the bound: every span of a found trace that starts inside the bound
 *      has been read (it lies within its own unit's fragment, one of the ranges), and the engine
 *      drops every span that starts outside it.
 *
 * With pruning off, both tables are read whole over the bound: the same answer.
 */
async function traceRounds<T>(
  c: Context,
  window: { lo: bigint; hi: bigint },
  bound: { lo: bigint; hi: bigint },
  id: Uint8Array | undefined,
  finish: (spanFiles: Uint8Array[], tails: Uint8Array[], bound: { lo: bigint; hi: bigint }, ranges?: { lo: bigint; hi: bigint }[]) => T,
  empty: () => T,
  spans?: { op: SpanCall; answer: (out: { json: string; spans: number }) => T },
): Promise<T> {
  const rf = refusals()
  const have = new Map<string, Uint8Array>()
  const hintless = id !== undefined && bound.lo === 0n && bound.hi === MAX_NS
  for (let attempt = 1; attempt <= MAX_VERSION_RETRIES * (MAX_REFUSALS + 1); attempt++) {
    checkDeadline(c)
    const b = msRange(bound.lo, bound.hi)
    const first = await planTable(c, 'trace_index', b.minTs, b.maxTs)
    c.cost.ledgerVersion = first.version
    if (hooks.afterPlan) await hooks.afterPlan(c.tenant, attempt)
    const help = hintless ? HELP.allTime : HELP.bound(c)
    let plans1 = pruning() ? c.engine.tqFilePlan('trace_index', first.files.map((f) => f.index), bound.lo, bound.hi, id) : null
    // By ID (D81): only the `trace_index` row groups whose bloom filter may hold the id.
    let probeBytes = 0
    if (id && plans1 && blooms()) {
      const p = await probed(c, 'trace_index', first.files, plans1, { lo: bound.lo, hi: bound.hi, id }, 0, help, have, rf.refused)
      if (!p) continue
      plans1 = p.plans
      probeBytes += p.bytes
    }
    const r1 = round(first.files, plans1)
    let ext: ReturnType<typeof c.engine.tqExtent>
    let tails: Uint8Array[]
    if (plans1 && readsInWaves(c.limits, r1, id !== undefined)) {
      // A search (or whole-trace metrics) whose bound's `trace_index` does not fit at once: in
      // waves, pass by pass (D81).
      const w = await extentInWaves(c, first, window, bound, rf, help)
      if (!w) continue
      ;({ ext, tails } = w)
    } else {
      // Files and bytes only: a fragment is not a span. The engine holds the traces it finds
      // under the byte budget (`tqExtent`). The `trace_index` files are let go once it has
      // (they are not kept for a retry), so the span files do not count them (D81).
      capsBeforeFetch(c, [r1, spent(probeBytes)], c.limits.maxSpans, 'max_spans', [], help)
      const [indexFiles, got] = await Promise.all([fetchRound(c, r1, new Map(), rf.refused), readSignalTail(c, 'traces', first.watermarks, r1.bytes + probeBytes, rf, bound)])
      if (!indexFiles || !got) continue
      tails = got
      ext = engineCall(c, () => c.engine.tqExtent(indexFiles, got, window.lo, window.hi, id, budget(c, bound)))
    }
    if (ext.traces === 0 || ext.lo === undefined || ext.hi === undefined) return empty()
    // Every span of every trace found that starts inside the bound starts inside its hull, and
    // inside one of the ranges (an engine before ABI 8 gives none: the hull is read).
    const hull = pruning() ? { lo: BigInt(ext.lo), hi: BigInt(ext.hi) } : bound
    const ranges = pruning() && ext.ranges ? ext.ranges.map(([a, z]) => ({ lo: BigInt(a), hi: BigInt(z) })) : undefined
    const h = msRange(hull.lo, hull.hi)
    const second = await planTable(c, 'spans', h.minTs, h.maxTs)
    if (second.version !== first.version || second.ledgerIncarnation !== first.ledgerIncarnation) continue
    // By ID: only the hours the trace's fragments (and its tail spans) name hold its spans.
    const hours = new Set(ext.hours)
    const candidates = id && pruning() ? second.files.filter((f) => { const x = hourOf(f); return x === null || hours.has(x) }) : second.files
    const tailBytes = tails.reduce((a, b) => a + b.byteLength, 0)
    let plans2 = pruning() ? c.engine.tqFilePlan('spans', candidates.map((f) => f.index), hull.lo, hull.hi, id, ranges) : null
    // By ID (D81): only the `spans` row groups whose bloom filter may hold the id, not the hours'.
    if (id && plans2 && blooms()) {
      const p = await probed(c, 'spans', candidates, plans2, { lo: hull.lo, hi: hull.hi, id, ranges }, probeBytes + tailBytes, help, have, rf.refused)
      if (!p) continue
      plans2 = p.plans
      probeBytes += p.bytes
    }
    const r2 = round(candidates, plans2)
    r2.listed = second.files.length
    // Trace by ID counts no rows here: a row group holds other traces' spans, which the engine
    // reads and passes over without holding them; it counts the trace's own (review r2, R2-M4a).
    // Its cost is bounded by the bytes fetched. A search's rows are checked with what would help.
    if (!id) spanRows(c, window, candidates, r2)
    // A search's or whole-trace metrics query's span files that do not fit at once go to the
    // engine in waves (ABI 11; review of D81: S17's 2 s and 10 s searches were refused here).
    if (spans && plans2 && readsInWaves(c.limits, { bytes: r2.bytes + tailBytes, files: r2.files }, id !== undefined, hooks.signalSpanWaveFiles)) {
      const out = await spansInWaves(c, r2, tails, bound, ranges, spans.op, help, rf)
      if (!out) continue
      return spans.answer(out)
    }
    capsBeforeFetch(c, [r2, spent(probeBytes)], c.limits.maxSpans, 'max_spans', [], help)
    const total = r2.bytes + tailBytes + probeBytes
    if (total > c.limits.maxFetchBytes) throw tooMuchSignal(c, `the span files to read plus the unflushed span batches${probeBytes > 0 ? ' and the bloom filters read' : ''}`, total, help)
    const release = reserveBytes(c, r2.bytes)
    try {
      const spanFiles = await fetchRound(c, r2, have, rf.refused)
      if (!spanFiles) continue
      checkDeadline(c)
      return finish(spanFiles, tails, bound, ranges)
    } finally {
      release()
    }
  }
  throw new ApiError('unavailable', 'the ledger kept changing while the query was being planned; retry')
}

/**
 * Whether a trace query's `trace_index` round is read in waves (D81): a search's or whole-trace
 * metrics query's whose round does not fit `maxFetchBytes` or `maxFiles` at once (or when a test
 * asks). Trace by ID never is: its round is cut by the bloom filters, and a hintless lookup over
 * long retention is refused as before (newest-first waves are not built).
 */
export const readsInWaves = (limits: Pick<TenantLimits, 'maxFetchBytes' | 'maxFiles'>, r: { bytes: number; files: unknown[] }, byId: boolean, asked = hooks.signalWaveFiles): boolean =>
  !byId && (r.bytes > limits.maxFetchBytes || r.files.length > limits.maxFiles || asked !== undefined)

/** The span call a search or whole-trace metrics query makes, for a span session (ABI 11). */
type SpanCall = Parameters<Context['engine']['tqSpansNew']>[0]

/**
 * A search's or whole-trace metrics query's span round in waves (ABI 11; review of D81, the span
 * round at volume): the engine's span session (`tqSpansNew`/`Add`/`End`) over the round's files
 * in precedence order, a few at a time, each wave fetched, handed over and let go; the tail last.
 * The answer is that of `tqSearch` or `tqMetrics` over every file at once (the engine keeps the
 * spans that are part of the data as they come, a later copy winning; its tests compare them).
 * A file larger than a wave goes over a few row groups at a time with its footer (compacted
 * `spans` files are cut by service, so a short window's pieces touch most of their groups).
 *
 * Bounded before anything is fetched: the round's hand-overs (each footer as often as it is
 * read) against `maxQueryFetchBytes` and `maxQueryFiles`; one group with its footer and the tail
 * against `maxFetchBytes`. What the session holds (the spans kept, under `maxDecodedBytes` and
 * `maxSpans`) is reserved as it grows, each wave's bytes while they are held.
 */
async function spansInWaves(
  c: Context,
  r: Round,
  tails: Uint8Array[],
  bound: { lo: bigint; hi: bigint },
  ranges: { lo: bigint; hi: bigint }[] | undefined,
  op: SpanCall,
  help: string,
  rf: ReturnType<typeof refusals>,
): Promise<{ json: string; spans: number } | null> {
  const cap = c.limits.maxFetchBytes
  const tailBytes = tails.reduce((a, b) => a + b.byteLength, 0)
  const filesPerWave = Math.max(1, Math.min(hooks.signalSpanWaveFiles ?? c.limits.maxFiles, c.limits.maxFiles))
  const largest = r.files.reduce((m, x) => Math.max(m, leastHandOver(x)), 0)
  if (largest + tailBytes > cap) throw tooMuchSignal(c, 'one row group of a spans file with its footer, plus the unflushed span batches', largest + tailBytes, help)
  const parts = r.files.flatMap((x) => split(x, cap - tailBytes))
  const bytes = parts.reduce((a, x) => a + plannedBytes(planned(x.f, x.plan)), 0)
  const overFiles = (n: number) => new ApiError('execution', `query exceeded limit max_query_files: reading the span files in waves takes ${n} file reads, the limit is ${c.limits.maxQueryFiles}. ${help}`)
  const overBytes = (n: number) => new ApiError('execution', `query exceeded limit max_query_fetch_bytes: reading the span files in waves takes ${n} bytes, the limit is ${c.limits.maxQueryFetchBytes}. ${help}`)
  if (parts.length > c.limits.maxQueryFiles) throw overFiles(parts.length)
  if (bytes > c.limits.maxQueryFetchBytes) throw overBytes(bytes)
  const held = growingReservation(c)
  let session: { handle: number; release(): void } | null = null
  try {
    session = openSession(c, () => engineCall(c, () => c.engine.tqSpansNew(op, budget(c, bound, ranges))), (h) => c.engine.tqSpansFree(h))
    const h = session.handle
    const what = 'one row group of a spans file with its footer'
    let read = { bytes: 0, files: 0 }
    for (const wave of waves(parts, () => Math.min(cap - tailBytes, isolateBudget() - held.held()), filesPerWave, held.held, what)) {
      if (wave.files.length === 0) continue
      checkDeadline(c)
      // A part split again at a smaller room reads its footer again: counted as it goes (r2, N-3).
      read = { bytes: read.bytes + wave.bytes, files: read.files + wave.files.length }
      if (read.files > c.limits.maxQueryFiles) throw overFiles(read.files)
      if (read.bytes > c.limits.maxQueryFetchBytes) throw overBytes(read.bytes)
      const release = once(reserveBytes(c, wave.bytes))
      try {
        const got = await fetchRound(c, wave, new Map(), rf.refused)
        if (!got) return null
        checkDeadline(c)
        const o = engineCall(c, () => c.engine.tqSpansAdd(h, got))
        c.cost.spanWaves++
        release()
        held.to(o.peakBytes)
      } finally {
        release()
      }
    }
    checkDeadline(c)
    return engineCall(c, () => c.engine.tqSpansEnd(h, tails))
  } finally {
    // After End the binding holds nothing for the handle, and the free does nothing.
    session?.release()
    held.release()
  }
}

/**
 * The passes of `extentInWaves` over a plan's `trace_index` files, each with what it reads, and the
 * largest hand-over; refused here, before anything is fetched, when they do not fit the caps.
 */
function extentPasses(
  c: Context,
  first: Plan,
  window: { lo: bigint; hi: bigint },
  bound: { lo: bigint; hi: bigint },
  help: string,
): { passes: { pass: 1 | 2 | 3; r: Round }[]; largest: number; overFiles: (n: number) => ApiError; overBytes: (n: number) => ApiError } {
  const cap = c.limits.maxFetchBytes
  const indexes = first.files.map((f) => f.index)
  const plan = (lo: bigint, hi: bigint): Round => (lo <= hi ? round(first.files, c.engine.tqFilePlan('trace_index', indexes, lo, hi)) : round([], []))
  const passes: { pass: 1 | 2 | 3; r: Round }[] = [
    { pass: 1, r: plan(window.lo, bound.hi) },
    { pass: 2, r: plan(bound.lo, window.lo - 1n) },
    { pass: 3, r: plan(bound.lo, bound.hi) },
  ]
  const largest = passes.reduce((a, p) => p.r.files.reduce((m, x) => Math.max(m, leastHandOver(x)), a), 0)
  // Every pass's bytes and files as handed over: a file larger than a wave is read a few row
  // groups at a time, each with the footer again (review of D81 m-4), counted here at the largest
  // waves the cap allows (smaller waves, when the session holds more, are counted as they go).
  const parts = passes.map((p) => p.r.files.flatMap((x) => split(x, cap)))
  const bytes = parts.reduce((a, p) => a + p.reduce((b, x) => b + plannedBytes(planned(x.f, x.plan)), 0), 0)
  const files = parts.reduce((a, p) => a + p.length, 0)
  c.cost.filesListed = first.files.length
  c.cost.filesSkipped = first.files.length - passes[2]!.r.files.length
  const overFiles = (n: number) => new ApiError('execution', `query exceeded limit max_query_files: reading trace_index in waves takes ${n} file reads over its passes, the limit is ${c.limits.maxQueryFiles}. ${help}`)
  const overBytes = (n: number) => new ApiError('execution', `query exceeded limit max_query_fetch_bytes: reading trace_index in waves takes ${n} bytes over its passes, the limit is ${c.limits.maxQueryFetchBytes}. ${help}`)
  if (files > c.limits.maxQueryFiles) throw overFiles(files)
  if (bytes > c.limits.maxQueryFetchBytes) throw overBytes(bytes)
  if (largest > cap) throw tooMuchSignal(c, 'one row group of a trace_index file with its footer', largest, help)
  return { passes, largest, overFiles, overBytes }
}

/**
 * The extent of a search (or a whole-trace metrics query) whose bound's `trace_index` does not
 * fit `maxFetchBytes` at once (D81; D62 follow-up 2): the engine's extent session
 * (`tqExtentNew`/`Add`/`End`, ABI 10) over the files in waves, each wave fetched, handed over and
 * let go before the next. The passes read what each needs, planned from the fragments:
 *   1. the row groups whose pieces end at or after the window's start (the window and after it);
 *   2. only if a trace has a piece after the window and none in it: those before the window;
 *   3. only if a trace was found: every row group of the bound.
 * So a window that ends now (nothing after it) reads its own `trace_index` once and the bound's
 * once; a window in the past reads the margin before it twice. The answer is that of `tqExtent`
 * over every file at once (the passes are set operations; the engine's tests compare them).
 *
 * Bounded before anything is fetched: every pass's bytes and files together against
 * `maxQueryFetchBytes` and `maxQueryFiles` (as a split query is); each wave, with the tail, against
 * `maxFetchBytes` and `maxFiles`. A file larger than a wave is handed over a few row groups at a
 * time, each with its footer (ABI 10: a compacted `trace_index` file is sorted by trace id, so all
 * its groups overlap any window); one group with the footer must fit a wave. The
 * tail is read first, under what the largest file leaves. What the session holds between waves
 * (ids, ranges) is the engine's, under `maxDecodedBytes`; it is reserved from the isolate's budget
 * as it grows (the engine says its peak after every wave), and each wave's bytes while they are
 * held, so the two never pass the budget together (review of D81 M-2: reserving `maxDecodedBytes`
 * up front refused a search in waves beside any other query). The pre-check counts each footer
 * as often as it is read (m-4), and what is read is counted again as it goes.
 */
async function extentInWaves(
  c: Context,
  first: Plan,
  window: { lo: bigint; hi: bigint },
  bound: { lo: bigint; hi: bigint },
  rf: ReturnType<typeof refusals>,
  help: string,
): Promise<{ ext: ReturnType<typeof c.engine.tqExtent>; tails: Uint8Array[] } | null> {
  const cap = c.limits.maxFetchBytes
  const filesPerWave = Math.max(1, Math.min(hooks.signalWaveFiles ?? c.limits.maxFiles, c.limits.maxFiles))
  const { passes, largest, overFiles, overBytes } = extentPasses(c, first, window, bound, help)
  // The tail first: every wave holds it, so it gets what the largest file leaves.
  const tails = await readSignalTail(c, 'traces', first.watermarks, largest, rf, bound)
  if (!tails) return null
  const tailBytes = tails.reduce((a, b) => a + b.byteLength, 0)
  // What the session holds, reserved as it grows (review of D81 M-2), and each wave's bytes while
  // they are held: together never more than the isolate's budget, so a query alone always fits.
  const held = growingReservation(c)
  let session: { handle: number; release(): void } | null = null
  let read = { bytes: 0, files: 0 }
  try {
    session = openSession(c, () => engineCall(c, () => c.engine.tqExtentNew(tails, window.lo, window.hi, undefined, budget(c, bound))), (h) => c.engine.tqExtentFree(h))
    const h = session.handle
    let found = 0
    let after = 0
    for (const { pass, r } of passes) {
      // Pass 2 only finds traces with a piece after the window and none in it; pass 3 only
      // reads around the traces found.
      if ((pass === 2 && after === 0) || (pass === 3 && found === 0)) continue
      const what = 'one row group of a trace_index file with its footer'
      for (const wave of waves(r.files.flatMap((x) => split(x, cap - tailBytes)), () => Math.min(cap - tailBytes, isolateBudget() - held.held()), filesPerWave, held.held, what)) {
        checkDeadline(c)
        read = { bytes: read.bytes + wave.bytes, files: read.files + wave.files.length }
        if (read.files > c.limits.maxQueryFiles) throw overFiles(read.files)
        if (read.bytes > c.limits.maxQueryFetchBytes) throw overBytes(read.bytes)
        const release = once(reserveBytes(c, wave.bytes))
        try {
          const got = wave.files.length === 0 ? [] : await fetchRound(c, wave, new Map(), rf.refused)
          if (!got) return null
          checkDeadline(c)
          const o = engineCall(c, () => c.engine.tqExtentAdd(h, pass, got))
          found = o.found
          after = o.after
          c.cost.indexWaves++
          release()
          held.to(o.peakBytes)
        } finally {
          release()
        }
      }
    }
    checkDeadline(c)
    return { ext: engineCall(c, () => c.engine.tqExtentEnd(h)), tails }
  } finally {
    session?.release()
    held.release()
  }
}

/**
 * The least one hand-over of a file can be: its chosen row groups as planned, or, for a plan that
 * names its groups (ABI 10 `trace_index`, ABI 11 `spans`), one group with the footer.
 */
const leastHandOver = (x: { f: LiveFile; plan: SignalFilePlan }): number =>
  x.plan.groups && x.plan.foot ? Math.max(...x.plan.groups.map((g) => g[1])) + x.plan.foot[1] : plannedBytes(planned(x.f, x.plan))

/** A release that may be called more than once and lets go once. */
const once = (release: () => void): (() => void) => {
  let done = false
  return () => {
    if (!done) release()
    done = true
  }
}

/** Engine sessions this isolate's live requests hold open between waves (for tests; `liveSessions` in the coordinator). */
export const openWaveSessions = (): number => liveSessions()

/** A wave that cannot fit beside what its own session holds in the isolate's budget: 422, retrying cannot help. */
const sessionTooBig = (held: number, least: number, what: string): ApiError =>
  new ApiError('execution', `query exceeded the isolate's memory: the engine holds ${held} bytes for it between waves, and ${what} is ${least} bytes; together they pass the ${isolateBudget()} bytes a query isolate keeps for data in flight (maxDecodedBytes bounds what is held). Narrow the time range.`)

/**
 * A file's plan in hand-overs of at most `bytes`: the plan itself when it fits, else (ABI 10) its
 * row groups a few at a time, each with the footer, as a sparse read (`SignalFilePlan.groups`).
 */
export function split(x: { f: LiveFile; plan: SignalFilePlan }, bytes: number): { f: LiveFile; plan: SignalFilePlan }[] {
  const { groups, foot } = x.plan
  if (plannedBytes(planned(x.f, x.plan)) <= bytes || !groups || !foot) return [x]
  const out: { f: LiveFile; plan: SignalFilePlan }[] = []
  let part: [number, number][] = []
  let held = foot[1]
  const flush = () => {
    // Each part keeps its groups and the footer, so `waves` can split it again at a smaller room.
    if (part.length > 0) out.push({ f: x.f, plan: { rows: null, read: [...part, foot].sort((a, b) => a[0] - b[0]), groups: part, foot } })
    part = []
    held = foot[1]
  }
  for (const g of groups) {
    if (part.length > 0 && held + g[1] > bytes) flush()
    part.push(g)
    held += g[1]
  }
  flush()
  return out
}

/**
 * Hand-overs (`split` parts, in order) cut into waves of at most `room()` bytes and `files` files
 * each, `room` asked again before each wave (it shrinks as the session holds more); at least one
 * (empty) wave. A part larger than the room left beside what the session holds is split again at
 * that room, a few row groups at a time with the footer (review of D81 r2, N-3); only one row group
 * with its footer that does not fit is refused (422). `parts` is changed in place, so a caller sees
 * the hand-overs as made.
 */
export function* waves(parts: { f: LiveFile; plan: SignalFilePlan }[], room: () => number, files: number, held: () => number, what: string): Generator<Round> {
  let i = 0
  do {
    const w: Round = { files: [], bytes: 0, rows: 0, certain: 0, listed: 0 }
    const most = room()
    while (i < parts.length && w.files.length < files) {
      const n = plannedBytes(planned(parts[i]!.f, parts[i]!.plan))
      if (w.files.length > 0 && w.bytes + n > most) break
      if (n > most) {
        const again = split(parts[i]!, most)
        if (again.length > 1) {
          parts.splice(i, 1, ...again)
          continue
        }
        throw sessionTooBig(held(), n, what)
      }
      w.files.push(parts[i]!)
      w.bytes += n
      i++
    }
    yield w
  } while (i < parts.length)
}

/**
 * A search's (or whole-trace metrics query's) span rows against `maxSpans`, before anything is
 * fetched. When the window's own row groups fit and the found traces' pieces outside it do not,
 * the refusal says that the margin, not the window, is what does not fit (review r2, R2-M3 and
 * R2-m5: "Narrow the time range" cannot help a one-minute search whose traces reach 2 h out).
 */
function spanRows(c: Context, window: { lo: bigint; hi: bigint }, files: LiveFile[], r: Round): void {
  const limit = c.limits.maxSpans
  c.cost.scanRows = r.rows
  // The spans the engine is sure to hold (D81): the engine counts the rest as it holds them.
  if (r.certain <= limit) return
  const inWindow = round(files, c.engine.tqFilePlan('spans', files.map((f) => f.index), window.lo, window.hi)).certain
  windowSpans(c, inWindow)
  throw new ApiError(
    'execution',
    `query exceeded limit max_spans: the traces that overlap the window have spans up to traceMarginMs (${c.limits.traceMarginMs} ms) outside it, and the span files that hold those pieces hold at least ${r.certain} spans the query would hold (${inWindow} in the window); the limit is ${limit}. A shorter window helps only if it leaves out the traces that reach far outside it; a smaller traceMarginMs (the operator's limit) reads less around them and answers longer traces in part.`,
  )
}

/** Refuses a query that needs whole traces when the spans certain to be in its window pass `maxSpans`. */
function windowSpans(c: Context, inWindow: number): void {
  const limit = c.limits.maxSpans
  if (inWindow <= limit) return
  throw new ApiError('execution', `query exceeded limit max_spans: the span files of the window alone hold at least ${inWindow} spans the query would hold, the limit is ${limit}. Narrow the time range: every span of every trace that overlaps the window is held, whatever the query's conditions.`)
}

/**
 * The hour (since the epoch) of a `spans` file: a flush writes one file per hour of span start
 * (contracts/TRACES.md), so it is the hour of its first start (`minTs`), whatever its key looks
 * like. Null for a file that spans several hours (a compaction output: never pruned by hour).
 */
export function hourOf(f: Pick<FileEntry, 'minTs' | 'maxTs'>): number | null {
  const h = Math.floor(f.minTs / 3_600_000)
  return Math.floor(f.maxTs / 3_600_000) === h ? h : null
}

export interface TraceSearch {
  query: string
  startNs: bigint
  endNs: bigint
  limit: number
  spss: number
}

/** Tempo's `/api/search` body. */
export async function traceSearch(c: Context, q: TraceSearch): Promise<string> {
  checkLength(c, q.query)
  const plan = c.engine.tqPlan('search', q.query, q.startNs, q.endNs, 0n)
  const window = { lo: BigInt(plan.lo), hi: BigInt(plan.hi) }
  const bound = traceBound(c, window)
  const run = (files: Uint8Array[], tails: Uint8Array[], b: { lo: bigint; hi: bigint }, ranges?: { lo: bigint; hi: bigint }[]) => {
    const out = engineCall(c, () => c.engine.tqSearch(files, tails, q.query, { limit: q.limit, spss: q.spss, startNs: q.startNs, endNs: q.endNs, maxSpans: c.limits.maxSpans }, budget(c, b, ranges)))
    c.cost.rowsDecoded = out.spans
    return out.json
  }
  const op: SpanCall = { search: { query: q.query, limit: q.limit, spss: q.spss, startNs: q.startNs, endNs: q.endNs, maxSpans: c.limits.maxSpans } }
  return traceRounds(c, window, bound, undefined, run, () => run([], [], bound), { op, answer: (out) => ((c.cost.rowsDecoded = out.spans), out.json) })
}

export interface TraceMetrics {
  query: string
  instant: boolean
  startNs: bigint
  endNs: bigint
  stepNs: bigint
}

/** Tempo's `/api/metrics/query_range` (samples) and `/api/metrics/query` (one value a series) bodies. */
export async function traceMetrics(c: Context, q: TraceMetrics): Promise<string> {
  checkLength(c, q.query)
  const plan = c.engine.tqPlan(q.instant ? 'instant' : 'range', q.query, q.startNs, q.endNs, q.stepNs)
  const req = { instant: q.instant, startNs: BigInt(plan.start!), endNs: BigInt(plan.end!), stepNs: BigInt(plan.step!), maxSpans: c.limits.maxSpans, maxSeries: c.limits.maxTraceSeries, maxPoints: c.limits.maxTracePoints }
  const run = (files: Uint8Array[], tails: Uint8Array[], b?: { lo: bigint; hi: bigint }, ranges?: { lo: bigint; hi: bigint }[]) => {
    const out = engineCall(c, () => c.engine.tqMetrics(files, tails, q.query, req, budget(c, b, ranges)))
    c.cost.rowsDecoded = out.spans
    return out.json
  }
  const window = { lo: BigInt(plan.lo), hi: BigInt(plan.hi) }
  if (plan.complete) {
    const bound = traceBound(c, window)
    const op: SpanCall = { metrics: { query: q.query, ...req } }
    return traceRounds(c, window, bound, undefined, run, () => run([], [], bound), { op, answer: (out) => ((c.cost.rowsDecoded = out.spans), out.json) })
  }
  // Span-local: the spans that start in the window are the data; nothing else is cut.
  return spansIn(c, window, (files, tails) => run(files, tails))
}

/** The spans that start in `window` (one ledger plan of `spans`) and the tail, to `finish`. */
async function spansIn<T>(c: Context, window: { lo: bigint; hi: bigint }, finish: (files: Uint8Array[], tails: Uint8Array[]) => T): Promise<T> {
  const rf = refusals()
  const have = new Map<string, Uint8Array>()
  const w = msRange(window.lo, window.hi)
  for (let attempt = 1; ; attempt++) {
    checkDeadline(c)
    const p = await planTable(c, 'spans', w.minTs, w.maxTs)
    c.cost.ledgerVersion = p.version
    if (hooks.afterPlan) await hooks.afterPlan(c.tenant, attempt)
    const r = round(p.files, pruning() ? c.engine.tqFilePlan('spans', p.files.map((f) => f.index), window.lo, window.hi) : null)
    c.cost.pruning = pruning() ? 'fragments' : 'off'
    capsBeforeFetch(c, [r], c.limits.maxSpans, 'max_spans', [r], HELP.spans)
    const release = reserveBytes(c, r.bytes)
    try {
      const [files, tails] = await Promise.all([fetchRound(c, r, have, rf.refused), readSignalTail(c, 'traces', p.watermarks, r.bytes, rf, window)])
      if (!files || !tails) continue
      checkDeadline(c)
      return finish(files, tails)
    } finally {
      release()
    }
  }
}

/** Tempo's `/api/traces/<id>` (v1) or `/api/v2/traces/<id>` body; null when the trace is not found. */
export async function traceById(c: Context, id: Uint8Array, version: 1 | 2, startNs: bigint | null, endNs: bigint | null): Promise<string | null> {
  // Without a hint, all time: the whole trace. With one, the hint widened by the margin, as for
  // a search (Tempo documents that a range "can result in … partial results").
  const window = { lo: startNs ?? 0n, hi: endNs ?? MAX_NS }
  const bound = startNs === null && endNs === null ? { lo: 0n, hi: MAX_NS } : traceBound(c, window)
  c.cost.pruning = pruning() ? 'hours' : 'off'
  const run = (files: Uint8Array[], tails: Uint8Array[], b: { lo: bigint; hi: bigint }) => {
    const out = engineCall(c, () => c.engine.tqTrace(files, tails, id, version, c.limits.maxSpans, budget(c, b)))
    c.cost.rowsDecoded = out.spans
    return out.json
  }
  return traceRounds(c, window, bound, id, run, () => null)
}

/** Tempo's tag names (`/api/search/tags`, `/api/v2/search/tags`) over the spans that start in the window. */
export async function traceTags(c: Context, version: 1 | 2, scope: string, startNs: bigint, endNs: bigint, limit: number): Promise<string> {
  return spansIn(c, { lo: startNs, hi: endNs }, (files, tails) => engineCall(c, () => c.engine.tqTags(files, tails, version, scope, startNs, endNs, limit, c.limits.maxSpans, budget(c))))
}

/** Tempo's tag values (`/api/search/tag/<tag>/values`, `/api/v2/search/tag/<tag>/values`). */
export async function traceTagValues(c: Context, version: 1 | 2, tag: string, q: string, startNs: bigint, endNs: bigint, limit: number): Promise<string> {
  checkLength(c, q)
  return spansIn(c, { lo: startNs, hi: endNs }, (files, tails) => engineCall(c, () => c.engine.tqTagValues(files, tails, version, tag, q, startNs, endNs, limit, c.limits.maxSpans, budget(c))))
}

// ───────────────────────────────── plan ─────────────────────────────────

export interface PlanRequest {
  lang: SignalPlan['lang']
  query: string
  /** LogQL only: a metric query at one time, `endNs`. */
  instant: boolean
  startNs: bigint
  endNs: bigint
  stepNs: bigint
}

/** What a check made before any fetch refuses a query with, or null. */
function refusalOf(check: () => void): SignalPlan['refusal'] {
  try {
    check()
    return null
  } catch (e) {
    if (e instanceof ApiError && e.errorType === 'execution') return { errorType: e.errorType, error: e.message }
    throw e
  }
}

/**
 * `/api/v1/plan` for a TraceQL or LogQL query (`SignalPlan`, D110): what it returns, what it would
 * read and whether its limits refuse it. The same file plans and the same checks as the query, and
 * nothing after them: the ledger is read (one call for each table), no shard, leaf or R2 object is.
 */
export async function signalPlan(c: Context, q: PlanRequest): Promise<SignalPlan> {
  c.cost.pruning = pruning() ? 'fragments' : 'off'
  const answer = (returns: SignalPlan['returns'], rounds: Round[], rows: Round | null, partial: boolean, refusal: SignalPlan['refusal']): SignalPlan => {
    const listed = rounds.reduce((a, r) => a + r.listed, 0)
    const files = rounds.reduce((a, r) => a + r.files.length, 0)
    return {
      lang: q.lang,
      returns,
      ledgerVersion: c.cost.ledgerVersion,
      filesListed: listed,
      filesSkipped: listed - files,
      filesToRead: files,
      bytesToRead: rounds.reduce((a, r) => a + r.bytes, 0),
      rowsAtLeast: rows?.certain ?? 0,
      rowsAtMost: partial ? null : (rows?.rows ?? 0),
      rowsLimit: q.lang === 'logql' ? c.limits.maxLogRows : c.limits.maxSpans,
      partial,
      refusal,
    }
  }

  if (q.lang === 'logql') {
    const plan = c.engine.lqPlan(q.instant ? 'instant' : 'range', q.query, q.startNs, q.endNs, q.stepNs)
    const returns = plan.metric ? 'numbers' : 'lines'
    const hull = hullOf(plan.selectors)
    if (!hull) return answer(returns, [], null, false, null)
    const { minTs, maxTs } = msRange(hull.lo, hull.hi)
    const p = await planTable(c, 'logs', minTs, maxTs)
    c.cost.ledgerVersion = p.version
    const r = round(p.files, pruning() ? c.engine.lqFilePlan(p.files.map((f) => f.index), plan.selectors) : null)
    return answer(returns, [r], r, false, refusalOf(() => capsBeforeFetch(c, [r], c.limits.maxLogRows, 'max_log_rows', [r], HELP.logs)))
  }

  const { plan, returns } = traceRead(c, q)
  const window = { lo: BigInt(plan.lo), hi: BigInt(plan.hi) }
  const w = msRange(window.lo, window.hi)
  const inWindow = (files: LiveFile[]): Round => round(files, pruning() ? c.engine.tqFilePlan('spans', files.map((f) => f.index), window.lo, window.hi) : null)
  if (!plan.complete) {
    const p = await planTable(c, 'spans', w.minTs, w.maxTs)
    c.cost.ledgerVersion = p.version
    const r = inWindow(p.files)
    return answer(returns, [r], r, false, refusalOf(() => capsBeforeFetch(c, [r], c.limits.maxSpans, 'max_spans', [r], HELP.spans)))
  }
  const bound = traceBound(c, window)
  const b = msRange(bound.lo, bound.hi)
  for (let attempt = 1; attempt <= MAX_VERSION_RETRIES; attempt++) {
    checkDeadline(c)
    const first = await planTable(c, 'trace_index', b.minTs, b.maxTs)
    const second = await planTable(c, 'spans', w.minTs, w.maxTs)
    if (second.version !== first.version || second.ledgerIncarnation !== first.ledgerIncarnation) continue
    c.cost.ledgerVersion = first.version
    const index = round(first.files, pruning() ? c.engine.tqFilePlan('trace_index', first.files.map((f) => f.index), bound.lo, bound.hi) : null)
    const spans = inWindow(second.files)
    const refusal = refusalOf(() => {
      if (pruning() && readsInWaves(c.limits, index, false)) extentPasses(c, first, window, bound, HELP.bound(c))
      else capsBeforeFetch(c, [index], c.limits.maxSpans, 'max_spans', [], HELP.bound(c))
      windowSpans(c, spans.certain)
    })
    return answer(returns, [index, spans], spans, true, refusal)
  }
  throw new ApiError('unavailable', 'the ledger kept changing while the query was being planned; retry')
}

/**
 * How a TraceQL query reads and what it returns. The engine plans a search and a metrics query
 * apart and refuses each as the other, so what is not a search is planned as metrics; a query that
 * does not parse fails both ways with the same words.
 */
function traceRead(c: Context, q: PlanRequest): { plan: TraceReadPlan; returns: 'traces' | 'numbers' } {
  try {
    return { plan: c.engine.tqPlan('search', q.query, q.startNs, q.endNs, 0n), returns: 'traces' }
  } catch {
    return { plan: c.engine.tqPlan('range', q.query, q.startNs, q.endNs, q.stepNs), returns: 'numbers' }
  }
}
