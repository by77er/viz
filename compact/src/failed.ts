import type { SignalTable } from '../../contracts/ledger'
import { PlainError } from '../../contracts/say'

/**
 * What is remembered of merges that failed (design/DECISIONS.md D113).
 *
 * The policy is a function of the live files, so a merge that fails would be chosen again by the
 * next step, and by every run after it: paid for each time, and in front of all other work of the
 * tenant. So the files of a failed merge are left out of every other merge until a time, then tried
 * again among themselves, half as many as before: a file that no merge can take is soon alone, and
 * what it was merged with goes on without it. Files are immutable and named after their content, so
 * the names say exactly what failed. A file that failed alone is set aside (`Aside`). While anything of a
 * kind is known to fail, its newest files are merged first, so that old ones do not hold them up, and
 * after many failures in a row the kind pauses (`FAILURES_BEFORE_PAUSE`).
 *
 * This is a hint. Losing it, or reading an old copy, costs one more attempt at a merge that fails,
 * never a wrong result, so it can live where a write may be lost (stack/src/failed.ts keeps it in KV).
 */

/** What one merge is of: the two metric tables together, or one span or log table. */
export type MergeKind = 'metric' | SignalTable

/** Why a merge failed. A closed list: it is safe to log, where an exception's text is not. */
export const FAIL_REASONS = [
  'invalid', 'row_count', 'too_slow', 'too_many_inputs', 'exception', 'conflict',
  /** A file the ledger lists is not in R2 (`MissingFile`): noted of that file alone. */
  'missing',
  /** Noted before the merge began, so that it counts as failed if the invocation ends under it. */
  'started',
  /** The invocation did end under it: it was started and never came to anything (`refresh`). */
  'cut_off',
] as const
export type FailReason = (typeof FAIL_REASONS)[number]

/** A file the ledger lists is not in R2. */
export class MissingFile extends PlainError {
  constructor(readonly key: string) {
    super(`the ledger lists ${key} but it is not in R2`)
  }
}

export interface FailedMerge {
  kind: MergeKind
  /** The files, each by the content hash in its key (`contentHash`); a metric pair by its samples file. */
  files: string[]
  /** How many files the merge had. Half as many are tried next; `files` can be fewer, when others have been tried again since. */
  tried: number
  /** How many merges of them have failed, and when the last did (milliseconds). */
  times: number
  at: number
  reason: FailReason
}

/**
 * What turns up about merges that failed: the invocation one was started in ended under it, or it is
 * over: none of its files is left that is known to fail (they were merged, or are no longer live).
 */
export type Found =
  | { what: 'cut_off'; merge: FailedMerge }
  | { what: 'over'; merge: Pick<FailedMerge, 'kind' | 'files' | 'times'> }

/** How long the files of a merge rest after its first, second, third failure; after that, a day each time. */
export const RETRY_AFTER_MS: readonly number[] = [10 * 60_000, 3_600_000, 6 * 3_600_000, 24 * 3_600_000]

/** The most files of a failed merge that the next one takes, if that many make a merge (src/compact.ts `pick`). */
export const nextInputs = (f: Pick<FailedMerge, 'tried'>): number => Math.max(1, Math.ceil(f.tried / 2))

/** When the files of a failed merge may be merged again. */
export const retryAt = (f: Pick<FailedMerge, 'times' | 'at'>): number => f.at + RETRY_AFTER_MS[Math.min(f.times, RETRY_AFTER_MS.length) - 1]!

/**
 * After so many merges of a kind that fail one after another, none succeeding in between, no merge of older
 * files and no retry is started until `PAUSE_MS` after the last failure. New files of the newest day may still
 * be merged: many old files that no merge can take say nothing of them. If the last failure was of
 * those, the kind itself seems at fault (an engine that is broken for a table) and nothing of it is merged.
 * After the pause one merge is tried, the newest first. If it fails the kind pauses again, so a tenant
 * pays for this many merges and then for about four a day, however many files it has (eight, if one of
 * older files and one of the newest take turns); if it succeeds the kind goes on at once, as if none had failed.
 */
export const FAILURES_BEFORE_PAUSE = 8
export const PAUSE_MS = 6 * 3_600_000

/** Failed merges of one kind that are remembered each by itself. Past it, the files of one are set aside: of the one that had the fewest. */
export const MAX_FAILED = 100

/**
 * Files of one kind that are set aside: they failed alone, or there were too many failed merges to remember.
 * One of them is tried a day, in turn. If it merges, whatever was wrong may be over, and the next is due at once.
 */
export interface Aside {
  kind: MergeKind
  /** By content hash, the next to be tried first. */
  files: string[]
  /** When the next one may be tried (milliseconds). */
  due: number
}

/**
 * Files of one kind that are set aside at most: 40 KB of the record. Past it the one that has waited the longest
 * is forgotten, and so tried again like any other, after all that is newer.
 */
export const MAX_ASIDE = 5_000
const DAY_MS = 86_400_000

/** The merges of a kind that failed since one last succeeded. */
export interface FailedRow {
  kind: MergeKind
  failures: number
  /** When the last of them failed (milliseconds). */
  at: number
  /** Whether that one was of new files of the newest day. */
  newest: boolean
}

/** A merge started this long ago is no longer running: a step gives up before its swap after `maxStepMs`, 5 minutes. */
export const GONE_AFTER_MS = 5 * 60_000

/** The content hash in a data file's key: `…-{hash8}.parquet` (contracts/TABLES.md, "Object keys"). */
export const contentHash = (key: string): string => key.slice(-16, -8)

/** The earlier of two times, null standing for never. */
export const earliest = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b))

/** The failed merges of one tenant. Mutable: a run reads it, adds what fails, and the caller keeps what is left. */
export class FailedMerges {
  private list: FailedMerge[]
  private rows: Map<MergeKind, FailedRow>
  private readonly apart: Map<MergeKind, Aside>
  /** Of a merge noted before it starts: how often its files had failed, whether they were set aside, and its kind's row, as they were. */
  private readonly before = new WeakMap<FailedMerge, { times: number; aside: boolean; row: FailedRow | undefined }>()

  constructor(list: readonly FailedMerge[] = [], rows: readonly FailedRow[] = [], aside: readonly Aside[] = []) {
    this.apart = new Map(aside.map((a) => [a.kind, { ...a, files: [...a.files] }]))
    this.list = list.map((f) => ({ ...f, files: [...f.files] }))
    this.rows = new Map(rows.map((r) => [r.kind, { ...r }]))
    this.tidy()
  }

  get all(): readonly FailedMerge[] {
    return this.list
  }

  /** How many merges of each kind have failed in a row, for the kinds with files that are known to fail. */
  get inARow(): readonly FailedRow[] {
    return [...this.rows.values()]
  }

  /** The files that are set aside, by kind. */
  get aside(): readonly Aside[] {
    return [...this.apart.values()]
  }

  /** The files no new merge of `kind` may take. */
  filesOf(kind: MergeKind): Set<string> {
    return new Set([...this.list.filter((f) => f.kind === kind).flatMap((f) => f.files), ...(this.apart.get(kind)?.files ?? [])])
  }

  /** The files of `kind` that are set aside, if one of them may be tried at `now`; the next first. */
  asideDue(kind: MergeKind, now: number): readonly string[] {
    const a = this.apart.get(kind)
    return a && a.due <= now ? a.files : []
  }

  /** The failed merges of `kind` whose files may be tried again at `now`, the longest due first. */
  retries(kind: MergeKind, now: number): FailedMerge[] {
    return this.list.filter((f) => f.kind === kind && retryAt(f) <= now).sort((a, b) => retryAt(a) - retryAt(b))
  }

  /** Whether any kind, those in `skip` and those that pause aside, has files to try again at `now`. */
  hasRetries(now: number, skip?: ReadonlySet<MergeKind>): boolean {
    const may = (kind: MergeKind) => !skip?.has(kind) && this.may(kind, now) === 'all'
    return this.list.some((f) => retryAt(f) <= now && may(f.kind)) || this.aside.some((a) => a.due <= now && may(a.kind))
  }

  /** When all merges of `kind` may start again, or null if it does not pause (`FAILURES_BEFORE_PAUSE`). */
  private resumesAt(kind: MergeKind): number | null {
    const row = this.rows.get(kind)
    return row && row.failures >= FAILURES_BEFORE_PAUSE ? row.at + PAUSE_MS : null
  }

  /** Which merges of `kind` may start at `now`: all, those of new files of the newest day, or none. */
  may(kind: MergeKind, now: number): 'all' | 'newest' | 'none' {
    if ((this.resumesAt(kind) ?? now) <= now) return 'all'
    return this.rows.get(kind)!.newest ? 'none' : 'newest'
  }

  /** The earliest time after `now` at which files may be tried again, or a kind that pauses may go on; or null. */
  nextAt(now: number): number | null {
    const times = [...this.list.map((f) => Math.max(retryAt(f), this.resumesAt(f.kind) ?? 0)), ...this.aside.map((a) => Math.max(a.due, this.resumesAt(a.kind) ?? 0)), ...[...this.rows.keys()].map((k) => this.resumesAt(k) ?? 0)]
    return times.reduce<number | null>((a, t) => (t > now ? earliest(a, t) : a), null)
  }

  /** What has no file left is forgotten, and with a kind's last file its row. */
  private tidy(): void {
    this.list = this.list.filter((f) => f.files.length > 0)
    for (const a of this.aside) if (a.files.length === 0) this.apart.delete(a.kind)
    for (const kind of [...this.rows.keys()]) if (!this.apart.has(kind) && !this.list.some((f) => f.kind === kind)) this.rows.delete(kind)
  }

  /**
   * Forget the files of `kind` that are no longer live: merged by another run, or expired. Of the
   * others, a merge that was started and never ended is found out here, once: the invocation that
   * started it is gone.
   */
  refresh(kind: MergeKind, live: ReadonlySet<string>, now: number): Found[] {
    const { over } = this.drop(kind, (x) => !live.has(x))
    this.tidy()
    const cutOff = this.list.filter((f) => f.kind === kind && f.reason === 'started' && f.at + GONE_AFTER_MS <= now)
    for (const f of cutOff) f.reason = 'cut_off'
    return [...over, ...cutOff.map((merge) => ({ what: 'cut_off' as const, merge }))]
  }

  /** Files of `kind` leave whatever is noted here: the notes they left, and what is over with them (`Found`). */
  private drop(kind: MergeKind, leaves: (file: string) => boolean): { left: FailedMerge[]; aside: boolean; over: Found[] } {
    const over: Found[] = []
    const a = this.apart.get(kind)
    const gone = a?.files.filter(leaves) ?? []
    if (a && gone.length > 0) {
      a.files = a.files.filter((x) => !leaves(x))
      over.push({ what: 'over', merge: { kind, files: gone, times: RETRY_AFTER_MS.length } }) // at least: it is not counted any more
    }
    const left = this.list.filter((f) => f.kind === kind && f.files.some(leaves))
    for (const f of left) {
      const rest = f.files.filter((x) => !leaves(x))
      // One that was only noted to have started has not failed.
      const times = f.reason === 'started' ? (this.before.get(f)?.times ?? f.times - 1) : f.times
      if (rest.length === 0 && times > 0) over.push({ what: 'over', merge: { kind, files: f.files, times } })
      f.files = rest
    }
    return { left, aside: gone.length > 0, over }
  }

  /** The files of `kind` leave whatever is noted here; returns how often a merge of them had failed, the most of them, and whether one was set aside. */
  private leave(kind: MergeKind, files: readonly string[]): { times: number; aside: boolean; over: Found[] } {
    const mine = new Set(files)
    const dropped = this.drop(kind, (x) => mine.has(x))
    let times = dropped.aside ? RETRY_AFTER_MS.length : 0
    let aside = dropped.aside
    for (const f of dropped.left) {
      // One that was only noted to have started has not failed: what is said of it now is its end.
      const before = f.reason === 'started' ? this.before.get(f) : undefined
      if (before?.row) this.rows.set(kind, before.row)
      else if (before) this.rows.delete(kind)
      times = Math.max(times, before ? before.times : f.times)
      aside ||= before?.aside ?? false
    }
    return { times, aside, over: dropped.over }
  }

  /** `files` are set aside, behind the others. */
  private setAside(kind: MergeKind, files: readonly string[], now: number): void {
    const a = this.apart.get(kind) ?? { kind, files: [], due: now + DAY_MS }
    this.apart.set(kind, { kind, files: [...a.files, ...files].slice(-MAX_ASIDE), due: a.due })
  }

  /** A merge of `files` came to an end that says nothing about them: another run changed what is live. */
  end(kind: MergeKind, files: readonly string[]): Found[] {
    const { over } = this.leave(kind, files)
    this.tidy()
    return over
  }

  /** A merge of `files` succeeded: nothing is known against them, and its kind can be merged. */
  succeeded(kind: MergeKind, files: readonly string[], now: number): Found[] {
    const { aside, over } = this.leave(kind, files)
    const others = this.apart.get(kind)
    if (aside && others) others.due = now
    this.rows.delete(kind)
    this.tidy()
    return over
  }

  /** When the files of a merge that `add` noted may be tried again, at the earliest. */
  againAt(f: FailedMerge): number {
    const at = this.list.includes(f) ? retryAt(f) : (this.apart.get(f.kind)?.due ?? retryAt(f))
    return Math.max(at, this.resumesAt(f.kind) ?? 0)
  }

  /**
   * A merge of `files` failed (or is about to start: `started`). It counts one failure more than what they
   * were part of, but for a merge tried when its kind had paused: that one says more of the kind than of its
   * files, which so do not wait longer once the kind can be merged again. A file that failed alone is set
   * aside. `newest`: the merge was of new files of the newest day.
   */
  add(kind: MergeKind, files: readonly string[], reason: FailReason, now: number, newest = true): FailedMerge {
    const { times: earlier, aside } = this.leave(kind, files)
    const row = this.rows.get(kind)
    const failures = row?.failures ?? 0
    const times = failures >= FAILURES_BEFORE_PAUSE ? Math.max(1, earlier) : earlier + 1
    const failed: FailedMerge = { kind, files: [...files], tried: files.length, times, at: now, reason }
    if (reason === 'started') this.before.set(failed, { times: earlier, aside, row })
    // One that was set aside had the turn, whatever comes of it: the next is a day later, unless it merges.
    const others = this.apart.get(kind)
    if (aside && others) others.due = now + DAY_MS
    if (files.length === 1 && reason !== 'started') this.setAside(kind, files, now)
    else this.list.push(failed)
    this.rows.set(kind, { kind, failures: failures + 1, at: now, newest })
    // Bounded: past the limit, the files of the merge that had the fewest, and of those the one due the longest, are set aside.
    const same = this.list.filter((f) => f.kind === kind && f.files.length > 0 && f.reason !== 'started').sort((a, b) => a.tried - b.tried || retryAt(a) - retryAt(b))
    if (same.length > MAX_FAILED) {
      this.list = this.list.filter((f) => f !== same[0])
      this.setAside(kind, same[0]!.files, now)
    }
    this.tidy()
    return failed
  }
}
