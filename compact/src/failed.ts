import type { SignalTable } from '../../contracts/ledger'

/**
 * What is remembered of merges that failed (design/DECISIONS.md D113).
 *
 * The policy is a function of the live files, so a merge that fails would be chosen again by the
 * next step, and by every run after it: paid for each time, and in front of all other work of the
 * tenant. So the files of a failed merge are left out of every other merge until a time, then tried
 * again among themselves, half as many as before: a file that no merge can take is soon alone, and
 * what it was merged with goes on without it. Files are immutable and named after their content, so
 * the names say exactly what failed; new files are never held up by old ones.
 *
 * This is a hint. Losing it, or reading an old copy, costs one more attempt at a merge that fails,
 * never a wrong result, so it can live where a write may be lost (stack/src/failed.ts keeps it in KV).
 */

/** What one merge is of: the two metric tables together, or one span or log table. */
export type MergeKind = 'metric' | SignalTable

/** Why a merge failed. A closed list: it is safe to log, where an exception's text is not. */
export const FAIL_REASONS = [
  'invalid', 'row_count', 'too_slow', 'too_many_inputs', 'exception', 'conflict',
  /** Noted before the merge began, so that it counts as failed if the invocation ends under it. */
  'started',
  /** The invocation did end under it: it was started and never came to anything (`refresh`). */
  'cut_off',
] as const
export type FailReason = (typeof FAIL_REASONS)[number]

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

/** How long the files of a merge rest after its first, second, third failure; after that, a day each time. */
export const RETRY_AFTER_MS: readonly number[] = [10 * 60_000, 3_600_000, 6 * 3_600_000, 24 * 3_600_000]

/** The most files of a failed merge that the next one takes, if that many make a merge (src/compact.ts `pick`). */
export const nextInputs = (f: Pick<FailedMerge, 'tried'>): number => Math.max(1, Math.ceil(f.tried / 2))

/** When the files of a failed merge may be merged again. */
export const retryAt = (f: Pick<FailedMerge, 'times' | 'at'>): number => f.at + RETRY_AFTER_MS[Math.min(f.times, RETRY_AFTER_MS.length) - 1]!

/**
 * Failed merges of one kind that may wait at once. When this many wait, nothing of the kind is
 * merged until the first of them is due: if everything fails (an engine that is broken for a
 * table), a tenant pays for this many merges and then for a few a day, not for one after every flush.
 */
export const MAX_FAILED = 8

/** A merge started this long ago is no longer running: a step gives up before its swap after `maxStepMs`, 5 minutes. */
export const GONE_AFTER_MS = 5 * 60_000

/** The content hash in a data file's key: `…-{hash8}.parquet` (contracts/TABLES.md, "Object keys"). */
export const contentHash = (key: string): string => key.slice(-16, -8)

/** The earlier of two times, null standing for never. */
export const earliest = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b))

/** The failed merges of one tenant. Mutable: a run reads it, adds what fails, and the caller keeps what is left. */
export class FailedMerges {
  private list: FailedMerge[]

  constructor(list: readonly FailedMerge[] = []) {
    this.list = list.map((f) => ({ ...f, files: [...f.files] }))
  }

  get all(): readonly FailedMerge[] {
    return this.list
  }

  /** The files no new merge of `kind` may take. */
  filesOf(kind: MergeKind): Set<string> {
    return new Set(this.list.filter((f) => f.kind === kind).flatMap((f) => f.files))
  }

  /** The failed merges of `kind` whose files may be tried again at `now`, the longest due first. */
  retries(kind: MergeKind, now: number): FailedMerge[] {
    return this.list.filter((f) => f.kind === kind && retryAt(f) <= now).sort((a, b) => retryAt(a) - retryAt(b))
  }

  /** Whether any kind, those in `skip` aside, has files to try again at `now`. */
  hasRetries(now: number, skip?: ReadonlySet<MergeKind>): boolean {
    return this.list.some((f) => retryAt(f) <= now && !skip?.has(f.kind))
  }

  /** Whether so many merges of `kind` wait that no new one is started (`MAX_FAILED`). */
  resting(kind: MergeKind, now: number): boolean {
    return this.list.filter((f) => f.kind === kind && retryAt(f) > now).length >= MAX_FAILED
  }

  /** The earliest time after `now` at which files may be tried again, or null. */
  nextAt(now: number): number | null {
    return this.list.reduce<number | null>((a, f) => (retryAt(f) > now ? earliest(a, retryAt(f)) : a), null)
  }

  /**
   * Forget the files of `kind` that are no longer live: merged by another run, or expired. Returns the
   * merges of the others that were started and never ended, each of them once: the invocation that
   * started them is gone.
   */
  refresh(kind: MergeKind, live: ReadonlySet<string>, now: number): FailedMerge[] {
    for (const f of this.list) if (f.kind === kind) f.files = f.files.filter((x) => live.has(x))
    this.list = this.list.filter((f) => f.files.length > 0)
    const cutOff = this.list.filter((f) => f.kind === kind && f.reason === 'started' && f.at + GONE_AFTER_MS <= now)
    for (const f of cutOff) f.reason = 'cut_off'
    return cutOff
  }

  /** The files of `kind` leave whatever merge is noted here; returns how often such a merge had failed, the most of them. */
  private leave(kind: MergeKind, files: readonly string[]): number {
    const mine = new Set(files)
    let times = 0
    for (const f of this.list) {
      if (f.kind !== kind || !f.files.some((x) => mine.has(x))) continue
      // One that was only noted to have started has not failed before: what is said of it now is its end.
      times = Math.max(times, f.reason === 'started' ? f.times - 1 : f.times)
      f.files = f.files.filter((x) => !mine.has(x))
    }
    this.list = this.list.filter((f) => f.files.length > 0)
    return times
  }

  /** A merge of `files` came to an end that is no failure: nothing is known against them. */
  end(kind: MergeKind, files: readonly string[]): void {
    this.leave(kind, files)
  }

  /** A merge of `files` failed (or is about to start: `started`). It counts one failure more than what they were part of. */
  add(kind: MergeKind, files: readonly string[], reason: FailReason, now: number): FailedMerge {
    const times = this.leave(kind, files) + 1
    const failed: FailedMerge = { kind, files: [...files], tried: files.length, times, at: now, reason }
    this.list.push(failed)
    // Bounded: past the limit, the one that has been due the longest is forgotten.
    const same = this.list.filter((f) => f.kind === kind).sort((a, b) => retryAt(a) - retryAt(b))
    if (same.length > MAX_FAILED) this.list = this.list.filter((f) => f !== same[0])
    return failed
  }
}
