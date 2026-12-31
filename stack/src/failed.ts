import { type Aside, FAIL_REASONS, type FailReason, type FailedMerge, FailedMerges, type FailedRow, MAX_ASIDE, MAX_FAILED, type MergeKind, retryAt } from '../../compact/src/failed'

/**
 * A tenant's failed merges (compact/src/failed.ts) between its maintenance runs: the KV key
 * `maint-failed:<tenant>`, which exists only while a merge of the tenant is failing.
 *
 * Why here (design/DECISIONS.md D113): it is a hint, so a write that is lost or not yet visible
 * costs one more attempt at a merge that fails. It is apart from the maintenance marker because
 * every flush rewrites that one from the copy it can read, up to a minute old, and would undo what
 * a run has just noted. KV drops it by itself a day after its last merge was due again, so nothing is
 * left of a tenant that is gone, and a release that does not know it is not affected by it.
 */
export const FAILED_MERGES_PREFIX = 'maint-failed:'
export const failedMergesKey = (tenant: string): string => `${FAILED_MERGES_PREFIX}${tenant}`

/** `{"v":1,"failed":[{"kind","files","tried","times","at","reason"}, …],"rows":[{"kind","failures","at","newest"}, …],"aside":[{"kind","files","due"}, …]}`, the `files` of `aside` one string, eight characters a file (format `kv.maint-failed`, src/formats.ts). */
export const FAILED_MERGES_VERSION = 1
/** How long the record outlives the time its last merge may be tried again. */
const KEEP_MS = 86_400_000

const KINDS: readonly MergeKind[] = ['metric', 'spans', 'trace_index', 'logs']

export const encodeFailed = (f: Pick<FailedMerges, 'all' | 'inARow' | 'aside'>): string =>
  JSON.stringify({
    v: FAILED_MERGES_VERSION,
    failed: f.all.map(({ kind, files, tried, times, at, reason }) => ({ kind, files, tried, times, at, reason })),
    rows: f.inARow.map(({ kind, failures, at, newest }) => ({ kind, failures, at, newest })),
    aside: f.aside.map(({ kind, files, due }) => ({ kind, files: files.join(''), due })),
  })

const counts = (...xs: unknown[]): boolean => xs.every((x) => Number.isInteger(x) && (x as number) > 0)

/** The record's merges, or null for a record this code cannot read (another version, not JSON): then nothing is known to fail. */
export function decodeFailed(text: string): FailedMerges | null {
  let r: { v?: unknown; failed?: unknown; rows?: unknown; aside?: unknown }
  try {
    r = JSON.parse(text) as typeof r
  } catch {
    return null
  }
  if (typeof r !== 'object' || r === null || (r.v ?? 1) !== FAILED_MERGES_VERSION || !Array.isArray(r.failed)) return null
  // An entry this code does not understand (a table or a reason of a later release) is left out.
  const known = (r.failed as Partial<FailedMerge>[]).filter(
    (f): f is FailedMerge => typeof f === 'object' && f !== null && KINDS.includes(f.kind as MergeKind) && FAIL_REASONS.includes(f.reason as FailReason) && counts(f.at, f.times, f.tried) && Array.isArray(f.files) && f.files.every((x) => /^[0-9a-f]{8}$/.test(x)),
  )
  const rows = (Array.isArray(r.rows) ? (r.rows as Partial<FailedRow>[]) : []).filter(
    (x): x is FailedRow => typeof x === 'object' && x !== null && KINDS.includes(x.kind as MergeKind) && counts(x.failures, x.at) && typeof x.newest === 'boolean',
  )
  const aside = (Array.isArray(r.aside) ? (r.aside as { [k in keyof Aside]?: unknown }[]) : []).flatMap((a): Aside[] =>
    typeof a === 'object' && a !== null && KINDS.includes(a.kind as MergeKind) && counts(a.due) && typeof a.files === 'string' && /^([0-9a-f]{8})+$/.test(a.files)
      ? [{ kind: a.kind as MergeKind, files: a.files.match(/.{8}/g)!.slice(-MAX_ASIDE), due: a.due as number }]
      : [],
  )
  return new FailedMerges(known.slice(0, KINDS.length * MAX_FAILED), rows, aside)
}

export interface Remembered {
  failed: FailedMerges
  /** The record as it was read or last written; null if there is none, or none this code can read. */
  stored: string | null
}

/** What is known to fail for a tenant. A record that cannot be read is no reason not to run. */
export async function readFailed(env: { CONFIG: KVNamespace }, tenant: string): Promise<Remembered> {
  const text = await env.CONFIG.get(failedMergesKey(tenant)).catch(() => null)
  const failed = text === null ? null : decodeFailed(text)
  return { failed: failed ?? new FailedMerges(), stored: failed === null ? null : text }
}

/** Keep what a run has learnt, if that is anything new since it was read or last kept. `now` is the clock the merges' times are on. */
export async function writeFailed(env: { CONFIG: KVNamespace }, tenant: string, remembered: Remembered, now: number): Promise<void> {
  const { all, aside } = remembered.failed
  const text = all.length + aside.length === 0 ? null : encodeFailed(remembered.failed)
  if (text === remembered.stored) return
  if (text === null) await env.CONFIG.delete(failedMergesKey(tenant))
  else await env.CONFIG.put(failedMergesKey(tenant), text, { expirationTtl: Math.max(60, Math.ceil((Math.max(...all.map(retryAt), ...aside.map((a) => a.due)) - now + KEEP_MS) / 1000)) })
  remembered.stored = text
}
