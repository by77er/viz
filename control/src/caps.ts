/**
 * Size caps. A dashboard spec is small, so revisions are stored whole; these keep that true.
 *
 * What is at a cap either gives way (old revisions, closed proposals, deleted dashboards) or is
 * refused in a way that whoever is refused can end at once. Dashboards and proposals are counted
 * apart: a key that may only propose cannot use up what the dashboards need.
 */
export interface Caps {
  /** One spec, as UTF-8 JSON. A SQLite value in a Durable Object is capped at 2 MB. */
  maxSpecBytes: number
  /** Revisions kept of one dashboard. Past it, old ones go, so that those left are spread over its whole history. */
  maxRevisionsPerDashboard: number
  /** The newest revisions of a dashboard, which go last. */
  newestRevisions: number
  /** The revisions of all dashboards in use. Past it, old revisions go. The deleted ones may come to as much again. */
  maxTenantBytes: number
  /** Dashboards that are not deleted. */
  maxDashboards: number
  /** Deleted dashboards kept for a restore. Past it, or past `maxTenantBytes`, the ones that existed for the shortest time go early. */
  maxDeletedDashboards: number
  maxKeys: number
  maxOpenProposalsPerDashboard: number
  /** Open proposals of one proposer, in number and in bytes. */
  maxOpenProposalsPerKey: number
  maxOpenProposalBytesPerKey: number
  /** Open proposals of the tenant, in number and in bytes. */
  maxOpenProposals: number
  maxOpenProposalBytes: number
  /** Closed proposals kept, in number and in bytes. Past either, the ones closed first go. */
  maxClosedProposals: number
  maxClosedProposalBytes: number
  maxOpsPerRequest: number
}

const MIB = 1024 * 1024

export const DEFAULT_CAPS: Caps = {
  maxSpecBytes: 256 * 1024,
  maxRevisionsPerDashboard: 500,
  newestRevisions: 50,
  maxTenantBytes: 64 * MIB,
  maxDashboards: 2_000,
  maxDeletedDashboards: 2_000,
  maxKeys: 200,
  maxOpenProposalsPerDashboard: 50,
  maxOpenProposalsPerKey: 100,
  maxOpenProposalBytesPerKey: 4 * MIB,
  maxOpenProposals: 1_000,
  maxOpenProposalBytes: 16 * MIB,
  maxClosedProposals: 1_000,
  maxClosedProposalBytes: 16 * MIB,
  maxOpsPerRequest: 500,
}

/** `CONTROL_CAPS` (JSON) may override any field with a positive integer; anything else is ignored. */
export function capsFrom(json: string | undefined): Caps {
  const out = { ...DEFAULT_CAPS }
  if (!json) return out
  try {
    const o = JSON.parse(json) as Record<string, unknown>
    for (const k of Object.keys(out) as (keyof Caps)[]) {
      const v = o[k]
      if (typeof v === 'number' && Number.isInteger(v) && v > 0) out[k] = v
    }
  } catch {
    // unreadable configuration keeps the defaults
  }
  return out
}

export const PROPOSAL_TTL_DAYS = 30
export const DELETED_RETENTION_DAYS = 30
/** How long a proposal can still be read after it was applied, declined or expired. */
export const CLOSED_RETENTION_DAYS = 30
export const DAY_MS = 86_400_000
