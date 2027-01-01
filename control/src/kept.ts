import { CLOSED_RETENTION_DAYS, DAY_MS } from './caps'
import { Problem } from './errors'
import type { Tenant } from './tenant'

/**
 * What is kept of a tenant's dashboards and proposals, and what gives way when a cap is reached
 * (src/caps.ts; D114 e). Called inside the transaction of the change that adds something.
 *
 * - **Revisions** are never the reason to refuse a change. Past a cap old ones go, so that those left are spread
 *   over the dashboard's whole history (`grid`): what was current for a day stays, and of a thousand that
 *   were current for a second each a few do.
 * - **Whatever is done to a dashboard, an earlier state can be put back**: what it was at the end of each of the
 *   last seven days and of the last five weeks stays (`moments`). Deleted dashboards are kept too, for 30 days
 *   within a cap of their own.
 * - **Deleted dashboards** are counted apart from those in use, so deleting one makes room at once.
 * - **Proposals** are counted apart from dashboards, so a key that may only propose cannot keep anybody
 *   from changing one. Open ones are limited, with a share for each proposer; closed ones go after 30 days, or
 *   sooner past a cap. (The limit for one dashboard, 50, is lower than a proposer's share, 100.)
 */

/** Of each dashboard, what it was at the end of so many days, and of so many weeks, stays. UTC; a week ends with its Sunday. */
const STAYS_DAYS = 7
const STAYS_WEEKS = 5
/** The most revisions one change removes. What is over after that goes with the next one. */
const MOST_AT_ONCE = 1_000
/** Which revisions went, by dashboard, for the audit entry of the change that made them go. */
export type Removed = Record<string, number[]>

/**
 * How coarse a grid of moments still finds a revision that was current from `at` to `until`: 0 when no moment
 * does, else k for the largest k with a multiple of 2^(k-1) ms in that time. One that was current for long has
 * a high k; of many short ones half have the lowest, a quarter the next, and so on. So taking the lowest away
 * first leaves revisions about evenly spread, however many went before: a revision that goes had no higher k
 * than the one before it, which then stands for the time of both.
 */
function grid(at: number, until: number): number {
  let k = 0
  for (let a = at - 1, b = until - 1; a !== b; k++) [a, b] = [Math.floor(a / 2), Math.floor(b / 2)]
  return k
}

/**
 * The moments at which what a dashboard was stays, the latest first: at most eleven, since one of the weeks ends in
 * the last seven days. They are fixed in time, and the end of a week is the end of a day: a moment that counts
 * now has counted ever since it was over, so what a dashboard was then has not been removed before. (Moments
 * counted back from now would not do: what it was three days ago would be free to go, and missing in four days.)
 */
export function moments(now: number): number[] {
  const today = Math.floor(now / DAY_MS) // days since 1970-01-01, a Thursday
  const monday = today - ((today + 3) % 7)
  const starts = new Set([...Array.from({ length: STAYS_DAYS }, (_, i) => today - i), ...Array.from({ length: STAYS_WEEKS }, (_, i) => monday - 7 * i)])
  return [...starts].map((day) => day * DAY_MS)
}

/** What the tenant's open proposals are based on, by dashboard. */
function openBases(t: Tenant): Map<string, number[]> {
  const bases = new Map<string, number[]>()
  for (const p of t.all<{ dashboard: string; base: number }>("SELECT dashboard, base_number AS base FROM proposals WHERE tenant = ? AND status = 'open'", t.tenant)) bases.set(p.dashboard, [...(bases.get(p.dashboard) ?? []), p.base])
  return bases
}

/**
 * Take revisions of one dashboard away, `count` of them or `bytes` in all, whichever is more, as long
 * as there are any that may go, and never more than `most`: the newest ones last, before them by `grid`, and of equals the oldest first.
 */
function thin(t: Tenant, dash: { id: string; head: number }, now: number, bases: readonly number[], want: { count?: number; bytes?: number }, most: number): { numbers: number[]; bytes: number } {
  const { count = 0, bytes = 0 } = want
  const kept = t.all<{ number: number; at: number; bytes: number }>('SELECT number, at, bytes FROM revisions WHERE tenant = ? AND dashboard = ? ORDER BY number', t.tenant, dash.id)
  // The current one, what open proposals are based on, and what it was at each of the moments (or at first).
  const stays = new Set([dash.head, ...bases])
  for (const moment of moments(now)) stays.add((kept.filter((r) => r.at <= moment).at(-1) ?? kept[0]!).number)

  const may = kept
    .map((r, i) => ({ ...r, newest: i >= kept.length - t.caps.newestRevisions, grid: grid(r.at, kept[i + 1]?.at ?? r.at) }))
    .filter((r) => !stays.has(r.number))
    .sort((a, b) => Number(a.newest) - Number(b.newest) || a.grid - b.grid || a.number - b.number)
  const gone = { numbers: [] as number[], bytes: 0 }
  for (const r of may) {
    if (gone.numbers.length >= most || (gone.numbers.length >= count && gone.bytes >= bytes)) break
    gone.numbers.push(r.number)
    gone.bytes += r.bytes
  }
  if (gone.numbers.length > 0) t.run('DELETE FROM revisions WHERE tenant = ? AND dashboard = ? AND number IN (SELECT value FROM json_each(?))', t.tenant, dash.id, JSON.stringify(gone.numbers))
  return gone
}

/** The bytes of the revisions of the dashboards in use. `dashboards.bytes` is kept by triggers (src/schema.ts), so this reads a row a dashboard. */
const bytesInUse = (t: Tenant): number => t.one<{ n: number | null }>('SELECT SUM(bytes) AS n FROM dashboards WHERE tenant = ? AND deleted_at IS NULL', t.tenant)!.n ?? 0

/**
 * After a revision was added to `dash`, or it was restored: bring it and the tenant within the caps.
 * Refuses, and so undoes the change, only when nothing that may go is left.
 */
export function makeRoom(t: Tenant, dash: { id: string; head: number }, now: number): Removed {
  const removed: Removed = {}
  let left = MOST_AT_ONCE
  let bases: Map<string, number[]> | undefined // read once, and only when something has to go
  const take = (d: { id: string; head: number }, want: { count?: number; bytes?: number }): number => {
    bases ??= openBases(t)
    const gone = thin(t, d, now, bases.get(d.id) ?? [], want, left)
    if (gone.numbers.length > 0) removed[d.id] = [...(removed[d.id] ?? []), ...gone.numbers].sort((a, b) => a - b)
    left -= gone.numbers.length
    return gone.bytes
  }
  // A dashboard has at most as many revisions as its last number says: most need no counting.
  if (dash.head > t.caps.maxRevisionsPerDashboard) {
    const count = t.one<{ n: number }>('SELECT COUNT(*) AS n FROM revisions WHERE tenant = ? AND dashboard = ?', t.tenant, dash.id)!.n - t.caps.maxRevisionsPerDashboard
    if (count > 0) take(dash, { count })
  }
  let over = bytesInUse(t) - t.caps.maxTenantBytes
  if (over <= 0) return removed
  // From the dashboard with the most history first, until it is enough.
  const history = t.all<{ id: string; head: number }>(
    `SELECT id, head FROM (
       SELECT id, head, bytes - (SELECT r.bytes FROM revisions r INDEXED BY revisions_stood WHERE r.tenant = ? AND r.dashboard = dashboards.id AND r.number = dashboards.head) AS history
       FROM dashboards WHERE tenant = ? AND deleted_at IS NULL)
     WHERE history > 0 ORDER BY history DESC, id`,
    t.tenant, t.tenant,
  )
  for (const d of history) {
    if (over <= 0 || left <= 0) return removed
    over -= take(d, { bytes: over })
  }
  // Nothing more may go now, or nothing more may go at all: only the second is a reason to refuse.
  if (over <= 0 || left <= 0) return removed
  const used = t.caps.maxTenantBytes + over
  throw new Problem(409, 'tenant-storage-full', `The tenant's dashboards would come to ${used} bytes, with as little of their history as viz keeps; the limit is ${t.caps.maxTenantBytes}. Nothing was changed.`, 'Delete a dashboard that is no longer needed, which makes room at once (it can be restored for a while, normally 30 days), or ask the operator to raise the limit.', { usedBytes: used, limitBytes: t.caps.maxTenantBytes })
}

/** Refuse one dashboard more than the tenant may have in use. */
export function requireRoomForDashboard(t: Tenant): void {
  const n = t.one<{ n: number }>('SELECT COUNT(*) AS n FROM dashboards WHERE tenant = ? AND deleted_at IS NULL', t.tenant)!.n
  if (n >= t.caps.maxDashboards) throw new Problem(409, 'too-many-dashboards', `This tenant already has ${n} dashboards; the most it may have is ${t.caps.maxDashboards}.`, 'Delete dashboards that are no longer needed: a deleted one no longer counts.', { limit: t.caps.maxDashboards })
}

/**
 * After a dashboard was deleted: when more are being kept for a restore than the caps allow, the ones that had
 * existed for the shortest time are not kept any longer. The alarm removes them (`purgeDashboards`).
 */
export function trimDeleted(t: Tenant, now: number): void {
  t.run(
    `UPDATE dashboards SET purge_at = ? WHERE tenant = ? AND id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER w AS n, SUM(bytes) OVER w AS held FROM dashboards WHERE tenant = ? AND deleted_at IS NOT NULL
         WINDOW w AS (ORDER BY deleted_at - created_at DESC, id))
       WHERE n > ? OR held > ?)`,
    now, t.tenant, t.tenant, t.caps.maxDeletedDashboards, t.caps.maxTenantBytes,
  )
}

/**
 * Refuse a proposal, or an edit that makes one larger, that would bring what is open past a cap: of its
 * dashboard, of its proposer (`proposer` null: somebody else edits it, which is not held against the
 * proposer) or of the tenant. Reads the tenant's open proposals, of which there are at most `maxOpenProposals`.
 */
export function requireRoomForProposal(t: Tenant, p: { dashboard: string; proposer: string | null; more: 0 | 1; bytes: number }): void {
  const { caps } = t
  const full = (per: string, detail: string, fix: string, extra: Record<string, number>): Problem => new Problem(409, 'too-many-proposals', detail, fix, { per, ...extra })
  const review = 'Apply or decline some of them first.'
  if (p.more > 0) {
    const n = t.one<{ n: number }>("SELECT COUNT(*) AS n FROM proposals WHERE tenant = ? AND status = 'open' AND dashboard = ?", t.tenant, p.dashboard)!.n
    if (n >= caps.maxOpenProposalsPerDashboard) throw full('dashboard', `There are already ${n} open proposals for "${p.dashboard}", the most there may be.`, review, { limit: caps.maxOpenProposalsPerDashboard })
  }
  if (p.more === 0 && p.bytes <= 0) return
  const open = t.all<{ proposer: string; n: number; bytes: number }>("SELECT proposer, COUNT(*) AS n, SUM(bytes) AS bytes FROM proposals WHERE tenant = ? AND status = 'open' GROUP BY proposer", t.tenant)
  const mine = open.find((o) => o.proposer === p.proposer)
  const own = 'Decline the ones of yours that are no longer wanted, or wait for them to be reviewed.'
  if (mine && p.more > 0 && mine.n >= caps.maxOpenProposalsPerKey) throw full('proposer', `You already have ${mine.n} open proposals, the most one proposer may have.`, own, { limit: caps.maxOpenProposalsPerKey })
  const myBytes = (mine?.bytes ?? 0) + p.bytes
  if (p.proposer !== null && myBytes > caps.maxOpenProposalBytesPerKey) throw full('proposer', `Your open proposals would come to ${myBytes} bytes; the most for one proposer is ${caps.maxOpenProposalBytesPerKey}.`, own, { usedBytes: myBytes - p.bytes, limitBytes: caps.maxOpenProposalBytesPerKey })
  const all = open.reduce((s, o) => ({ n: s.n + o.n, bytes: s.bytes + o.bytes }), { n: 0, bytes: 0 })
  if (p.more > 0 && all.n >= caps.maxOpenProposals) throw full('tenant', `This tenant already has ${all.n} open proposals, the most it may have.`, review, { limit: caps.maxOpenProposals })
  if (all.bytes + p.bytes > caps.maxOpenProposalBytes) throw full('tenant', `The tenant's open proposals would come to ${all.bytes + p.bytes} bytes; the most is ${caps.maxOpenProposalBytes}.`, review, { usedBytes: all.bytes, limitBytes: caps.maxOpenProposalBytes })
}

/** After proposals were closed: remove those closed 30 days ago, and the ones closed first when there are more than the caps allow. */
export function trimClosed(t: Tenant, now: number): void {
  t.run("DELETE FROM proposals WHERE tenant = ? AND status <> 'open' AND resolved_at <= ?", t.tenant, now - CLOSED_RETENTION_DAYS * DAY_MS)
  t.run(
    `DELETE FROM proposals WHERE tenant = ? AND id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER w AS n, SUM(bytes) OVER w AS held FROM proposals WHERE tenant = ? AND status <> 'open'
         WINDOW w AS (ORDER BY resolved_at DESC, id))
       WHERE n > ? OR held > ?)`,
    t.tenant, t.tenant, t.caps.maxClosedProposals, t.caps.maxClosedProposalBytes,
  )
}

/** When the first closed proposal is to be removed, or null. For the alarm. */
export function closedDue(t: Tenant): number | null {
  const at = t.one<{ m: number | null }>("SELECT MIN(resolved_at) AS m FROM proposals WHERE tenant = ? AND status <> 'open'", t.tenant)!.m
  return at === null ? null : at + CLOSED_RETENTION_DAYS * DAY_MS
}
