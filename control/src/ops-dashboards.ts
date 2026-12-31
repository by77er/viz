import { type Dashboard, type Issue, ID_PATTERN, type PatchOp, applyPatch, lint, resolve, revisionOf, summarizeDiff, validate } from '../../dashboard/src/index.ts'
import { DAY_MS, DELETED_RETENTION_DAYS } from './caps'
import { Problem, invalid, notFound } from './errors'
import type { Actor } from './identity'
import { type Removed, makeRoom, requireRoomForDashboard, trimDeleted } from './kept'
import { createProposal } from './ops-proposals'
import { general } from './ops-settings'
import type { OpName } from './routes'
import { queriesOf } from './querycheck'
import { type Ctx, NoChange, type Op, type Tenant } from './tenant'
import { decodeCursor, encodeCursor, fields, isRecord, iso, nameStr, oneOf, pageLimit, str, utf8Length } from './util'

/**
 * Dashboards: `viz.dashboard/v1` specs with their whole history.
 *
 * A revision is the full spec plus its content hash (`revisionOf`, the id callers use as
 * `baseRevision` and `ETag`) and a number that counts up by one per dashboard (what people
 * say: "revision 14"). History is linear: revision n came after n-1, and a revert is a
 * new revision whose content equals an old one. Numbers are never used again, so they have
 * gaps where old revisions were removed (src/kept.ts).
 */

const DASH_ID = new RegExp(ID_PATTERN)

export interface DashRow {
  id: string
  head: number
  revision: string
  title: string
  intent: string
  tags: string
  owner: string | null
  panel_count: number
  created_at: number
  created_by: string
  updated_at: number
  updated_by: string
  deleted_at: number | null
  deleted_by: string | null
  purge_at: number | null
}

interface RevRow {
  number: number
  revision: string
  spec: string
  bytes: number
  at: number
  by: string
  message: string
  kind: string
  summary: string
  proposal: string | null
  proposed_by: string | null
  reverted_to: number | null
}

const DASH_COLUMNS = 'id, head, revision, title, intent, tags, owner, panel_count, created_at, created_by, updated_at, updated_by, deleted_at, deleted_by, purge_at'
const REV_COLUMNS = 'number, revision, spec, bytes, at, by, message, kind, summary, proposal, proposed_by, reverted_to'

/** A live dashboard, or 404. A deleted one is 404 too, with a hint that it can be restored. */
export function loadDashboard(t: Tenant, id: string, deleted: 'live' | 'deleted' | 'any' = 'live'): DashRow {
  const row = DASH_ID.test(id) ? t.one<DashRow>(`SELECT ${DASH_COLUMNS} FROM dashboards WHERE tenant = ? AND id = ?`, t.tenant, id) : undefined
  if (!row) throw notFound('dashboard')
  if (deleted === 'live' && row.deleted_at !== null) {
    throw new Problem(404, 'dashboard-deleted', `Dashboard "${id}" was deleted.`, `Restore it with POST /api/v1/control/dashboards/${id}/restore before ${iso(row.purge_at)}; after that it is gone.`, { restorableUntil: iso(row.purge_at) })
  }
  if (deleted === 'deleted' && row.deleted_at === null) throw new Problem(409, 'not-deleted', `Dashboard "${id}" is not deleted.`, 'Nothing to restore.')
  return row
}

export function revisionRow(t: Tenant, dashboard: string, number: number): RevRow | undefined {
  return t.one<RevRow>(`SELECT ${REV_COLUMNS} FROM revisions WHERE tenant = ? AND dashboard = ? AND number = ?`, t.tenant, dashboard, number)
}

export function specAt(t: Tenant, dashboard: string, number: number): Dashboard {
  const row = revisionRow(t, dashboard, number)
  if (!row) throw noRevision(dashboard)
  return JSON.parse(row.spec) as Dashboard
}

const noRevision = (dashboard: string): Problem =>
  new Problem(404, 'not-found', 'No such revision, or it is no longer kept.', `List the ones there are with GET /api/v1/control/dashboards/${dashboard}/revisions. When a dashboard has very many, some of the old ones are removed.`)

const panelCount = (spec: Dashboard): number => Object.keys(resolve(spec).panels).length

/** The row of screen 1. `state` comes from data, which this object never sees: see README, "state hook". */
export function dashboardView(row: DashRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.title,
    intent: row.intent,
    tags: JSON.parse(row.tags) as string[],
    owner: row.owner,
    panels: row.panel_count,
    revision: row.revision,
    number: row.head,
    createdAt: iso(row.created_at),
    createdBy: JSON.parse(row.created_by) as Actor,
    lastChangedAt: iso(row.updated_at),
    lastChangedBy: JSON.parse(row.updated_by) as Actor,
    state: null,
    ...(row.deleted_at !== null ? { deletedAt: iso(row.deleted_at), deletedBy: JSON.parse(row.deleted_by!) as Actor, restorableUntil: iso(row.purge_at) } : {}),
  }
}

function revisionView(row: RevRow, withSpec: boolean): Record<string, unknown> {
  return {
    number: row.number,
    revision: row.revision,
    at: iso(row.at),
    by: JSON.parse(row.by) as Actor,
    message: row.message,
    kind: row.kind,
    summary: JSON.parse(row.summary) as string[],
    proposal: row.proposal,
    proposedBy: row.proposed_by === null ? null : (JSON.parse(row.proposed_by) as Actor),
    revertedTo: row.reverted_to,
    bytes: row.bytes,
    ...(withSpec ? { spec: JSON.parse(row.spec) as Dashboard } : {}),
  }
}

/** Validate a whole spec, or refuse with every error and its suggestion. */
export function mustValidate(spec: unknown): Dashboard {
  const v = validate(spec)
  if (!v.ok) throw invalidDashboard(v.errors)
  return spec as Dashboard
}

export const invalidDashboard = (errors: Issue[]): Problem =>
  new Problem(422, 'invalid-dashboard', `The dashboard would not be valid: ${errors.length} error${errors.length === 1 ? '' : 's'}. Nothing was changed.`, 'Fix each entry in "errors": each has a JSON Pointer "path" and usually a "suggestion". Use dryRun to check before writing.', { errors })

/** People may always write with the apply scope. Agents only if the tenant says so. */
export function mayApply(t: Tenant, c: Ctx): boolean {
  if (!c.id.scopes.includes('dashboards:apply') && !c.id.scopes.includes('admin')) return false
  return c.id.kind !== 'agent' || general(t).agentsMayApply
}

/** The changes that need the right to apply: what each is called, and how to propose it, where that can be done. */
const DIRECT = {
  'dashboards.create': ['create a dashboard', 'POST /api/v1/control/proposals with the whole "spec"'],
  'revisions.revert': ['revert a dashboard', 'POST /api/v1/control/dashboards/{dashboard}/proposals with the change'],
  'dashboards.delete': ['delete a dashboard', null],
  'dashboards.restore': ['restore a dashboard', null],
  'dashboards.setOwner': ['change a dashboard\'s owner', null],
} satisfies Partial<Record<OpName, [what: string, proposing: string | null]>>

/** The refusal for a key that may propose and not apply, with what it can do instead; null for an operation that is none of these. */
export function applyScopeProblem(op: OpName): Problem | null {
  if (!Object.hasOwn(DIRECT, op)) return null
  const [what, proposing] = DIRECT[op as keyof typeof DIRECT]
  return new Problem(403, 'missing-scope', `To ${what} needs the dashboards:apply scope.`, `Use a key with dashboards:apply, or ${proposing ? `propose it (${proposing}) for someone with that scope to apply` : 'ask someone who has that scope: this cannot be proposed'}.`, { required: ['admin', 'dashboards:apply'] })
}

function requireApply(t: Tenant, c: Ctx, op: keyof typeof DIRECT): void {
  if (mayApply(t, c)) return
  if (c.id.kind !== 'agent' || !(c.id.scopes.includes('dashboards:apply') || c.id.scopes.includes('admin'))) throw applyScopeProblem(op)!
  const [what, proposing] = DIRECT[op]
  throw new Problem(403, 'agents-may-not-apply', `An agent may not ${what} directly in this tenant.`, `${proposing ? `Propose it instead (${proposing}) and let a person apply it` : 'Ask a person with dashboards:apply to do it (this cannot be proposed)'}, or have an admin set the general setting "agentsMayApply" to true.`)
}

/** The revision the caller says it is working from: `baseRevision` in the body, or `If-Match`. */
export function baseOf(c: Ctx, body: Record<string, unknown>, required: boolean): string | undefined {
  const fromBody = body.baseRevision
  if (fromBody !== undefined && typeof fromBody !== 'string') throw invalid('"baseRevision" must be a string.', 'Send the "revision" you last read.', { field: 'baseRevision' })
  const fromHeader = c.input.ifMatch
  if (fromBody !== undefined && fromHeader !== undefined && fromBody !== fromHeader) {
    throw new Problem(400, 'base-mismatch', '"baseRevision" and If-Match name different revisions.', 'Send one of them, or the same revision in both.')
  }
  const base = fromBody ?? fromHeader
  if (base === undefined && required) {
    throw new Problem(428, 'base-required', 'This write needs the revision it is based on.', 'Send "baseRevision" in the body or an If-Match header, with the "revision" (or ETag) from your last read of the dashboard.')
  }
  return base
}

/** 409 for a write based on a revision that is no longer current, saying what changed underneath. */
export function staleProblem(t: Tenant, dash: DashRow, base: string): Problem {
  const known = t.one<{ number: number }>('SELECT MAX(number) AS number FROM revisions WHERE tenant = ? AND dashboard = ? AND revision = ?', t.tenant, dash.id, base)?.number ?? null
  const since = known === null ? [] : t.all<RevRow>(`SELECT ${REV_COLUMNS} FROM revisions WHERE tenant = ? AND dashboard = ? AND number > ? ORDER BY number LIMIT 20`, t.tenant, dash.id, known)
  return new Problem(
    409,
    'stale-revision',
    known === null
      ? `No revision ${base} of this dashboard is known (one that was removed is not); it is at ${dash.revision} (number ${dash.head}). Nothing was changed.`
      : `The dashboard changed since revision ${base}; it is now ${dash.revision} (number ${dash.head}). Nothing was changed.`,
    `Read the dashboard again, rebuild the ops against "currentRevision"${known === null ? '' : ' (see "changedUnderneath" for what moved)'}, and resend. dryRun shows the outcome without writing.`,
    {
      baseRevision: base,
      currentRevision: dash.revision,
      currentNumber: dash.head,
      // Null when the base is not a revision of this dashboard, or one that is no longer kept.
      changedUnderneath: known === null ? null : summarizeDiff(specAt(t, dash.id, known), specAt(t, dash.id, dash.head)),
      revisionsSince: since.map((r) => ({ number: r.number, revision: r.revision, at: iso(r.at), by: JSON.parse(r.by) as Actor, message: r.message })),
    },
    { ETag: `"${dash.revision}"` },
  )
}

export function parseOps(t: Tenant, v: unknown, field = 'ops'): PatchOp[] {
  if (!Array.isArray(v) || v.length === 0 || !v.every(isRecord)) throw invalid(`"${field}" must be a non-empty list of RFC 6902 operations.`, 'Send e.g. [{"op":"replace","path":"/panels/p_err/title","value":"Error ratio"}].', { field })
  if (v.length > t.caps.maxOpsPerRequest) throw invalid(`"${field}" has ${v.length} operations; the most is ${t.caps.maxOpsPerRequest}.`, 'Split the change.', { field })
  return v as PatchOp[]
}

/** Apply ops to the current revision, or refuse. Writes nothing. */
export function planPatch(t: Tenant, dash: DashRow, ops: PatchOp[], base: string): { before: Dashboard; spec: Dashboard; revision: string } {
  if (base !== dash.revision) throw staleProblem(t, dash, base)
  const before = specAt(t, dash.id, dash.head)
  const r = applyPatch(before, ops, { baseRevision: base })
  if (!r.ok) {
    if ('conflict' in r) throw staleProblem(t, dash, base)
    throw invalidDashboard(r.errors)
  }
  if (r.spec.metadata.id !== dash.id) throw invalid('A patch cannot change /metadata/id.', 'Create a new dashboard under the new id instead.', { path: '/metadata/id' })
  return { before, spec: r.spec, revision: r.revision }
}

/**
 * Append a revision and move the dashboard's head to it. Old revisions may go to make room: `gone` says
 * which, for the audit entry. Caller is inside a transaction.
 */
export function commitRevision(
  t: Tenant,
  actor: Actor,
  now: number,
  dash: { id: string; head: number },
  spec: Dashboard,
  summary: string[],
  meta: { kind: 'create' | 'patch' | 'revert' | 'apply'; message: string; proposal?: string; proposedBy?: Actor; revertedTo?: number },
): { rev: { number: number; revision: string }; gone: { revisionsRemoved?: Removed } } {
  const text = JSON.stringify(spec)
  const bytes = utf8Length(text)
  if (bytes > t.caps.maxSpecBytes) {
    throw new Problem(413, 'spec-too-large', `The dashboard is ${bytes} bytes; the most is ${t.caps.maxSpecBytes}.`, 'Split it into several dashboards, or move repeated panels into a fragment.', { bytes, limitBytes: t.caps.maxSpecBytes })
  }
  const number = dash.head + 1
  const revision = revisionOf(spec)
  t.run(
    'INSERT INTO revisions (tenant, dashboard, number, revision, spec, bytes, at, by, message, kind, summary, proposal, proposed_by, reverted_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    t.tenant, dash.id, number, revision, text, bytes, now, JSON.stringify(actor), meta.message, meta.kind, JSON.stringify(summary),
    meta.proposal ?? null, meta.proposedBy ? JSON.stringify(meta.proposedBy) : null, meta.revertedTo ?? null,
  )
  t.run(
    'UPDATE dashboards SET head = ?, revision = ?, title = ?, intent = ?, tags = ?, panel_count = ?, updated_at = ?, updated_by = ? WHERE tenant = ? AND id = ?',
    number, revision, spec.metadata.title, spec.metadata.intent, JSON.stringify(spec.metadata.tags ?? []), panelCount(spec), now, JSON.stringify(actor), t.tenant, dash.id,
  )
  return { rev: { number, revision }, gone: goneOf(makeRoom(t, { id: dash.id, head: number }, now)) }
}

const goneOf = (removed: Removed): { revisionsRemoved?: Removed } => (Object.keys(removed).length > 0 ? { revisionsRemoved: removed } : {})

const etag = (revision: string): Record<string, string> => ({ ETag: `"${revision}"` })

/** A short projection for a reader that wants the shape, not the queries. */
function outline(spec: Dashboard): Record<string, unknown> {
  const r = resolve(spec)
  return {
    metadata: spec.metadata,
    time: spec.time ?? null,
    variables: Object.entries(spec.variables ?? {}).map(([id, v]) => ({ id, kind: v.kind, label: v.label ?? null })),
    panels: r.order.map((id) => {
      const p = r.panels[id]!
      return { id, kind: p.kind, title: p.title, unit: 'unit' in p ? (p.unit ?? null) : null, queries: 'queries' in p ? p.queries : [] }
    }),
    fragments: Object.keys(spec.fragments ?? {}),
  }
}

// ---- operations ----

const list: Op = (t, c) => {
  const q = c.input.query
  const limit = pageLimit(q.limit?.[0])
  const after = decodeCursor(q.cursor?.[0], ['string'])
  const where = ['tenant = ?', oneOf(q.deleted?.[0], 'deleted', ['true', 'false']) === 'true' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL']
  const bind: (string | number)[] = [t.tenant]
  if (q.owner?.[0]) {
    where.push('owner = ?')
    bind.push(q.owner[0])
  }
  const same = (s: string): string => s.normalize('NFC').toLowerCase()
  const words = same(q.q?.[0]?.trim().slice(0, 200) ?? '')
  const tag = same(q.tag?.[0] ?? '')
  if (words || tag) {
    // Compared here and not in SQL, whose lower() knows the letters of ASCII only. It reads the rows that
    // counting them reads anyway, and a tenant has at most 2,000.
    const found = t.all<Pick<DashRow, 'id' | 'title' | 'intent' | 'tags' | 'owner'>>(`SELECT id, title, intent, tags, owner FROM dashboards WHERE ${where.join(' AND ')}`, ...bind).filter((d) => {
      const tags = (JSON.parse(d.tags) as string[]).map(same)
      return (!tag || tags.includes(tag)) && [same(d.title), same(d.id), same(d.intent), same(d.owner ?? ''), ...tags].some((s) => s.includes(words))
    })
    where.push('id IN (SELECT value FROM json_each(?))')
    bind.push(JSON.stringify(found.map((d) => d.id)))
  }
  const total = t.one<{ n: number }>(`SELECT COUNT(*) AS n FROM dashboards WHERE ${where.join(' AND ')}`, ...bind)!.n
  const rows = t.all<DashRow>(`SELECT ${DASH_COLUMNS} FROM dashboards WHERE ${where.join(' AND ')} AND id > ? ORDER BY id LIMIT ?`, ...bind, (after?.[0] as string) ?? '', limit + 1)
  const page = rows.slice(0, limit)
  return { status: 200, body: { items: page.map(dashboardView), total, next: rows.length > limit ? encodeCursor([page[page.length - 1]!.id]) : null } }
}

const create: Op = (t, c) => {
  const b = fields(c.input.body, ['spec', 'owner', 'message', 'dryRun'], 'request body')
  // Anyone who may write may dry-run a new spec to have it validated; only the real write needs the right to apply.
  const permitted = mayApply(t, c)
  if (!c.dryRun) requireApply(t, c, 'dashboards.create')
  const spec = mustValidate(b.spec)
  const owner = nameStr(b.owner, 'owner', { max: 80, optional: true }) ?? null
  const message = str(b.message, 'message', { min: 0, max: 500, optional: true }) ?? 'Created'
  const id = spec.metadata.id
  const { summary, rev, gone } = insertDashboard(t, c.actor, c.now, spec, { owner, message, kind: 'create' })
  t.audit(c.actor, c.now, 'dashboard.create', 'dashboard', id, null, { ...rev, owner, message, ...gone })
  return { status: 201, body: { dashboard: dashboardView(loadDashboard(t, id)), ...rev, summary, lint: lint(spec), ...(permitted ? {} : { permitted: false }) }, headers: etag(rev.revision), queries: queriesOf(spec) }
}

/** Whether a dashboard, live or deleted (and so restorable), already holds this id. */
export function idHolder(t: Tenant, id: string): 'live' | 'deleted' | null {
  const row = t.one<{ deleted_at: number | null }>('SELECT deleted_at FROM dashboards WHERE tenant = ? AND id = ?', t.tenant, id)
  return !row ? null : row.deleted_at === null ? 'live' : 'deleted'
}

/** 409 when the id is taken. `how`: for a direct creation, for a new proposal of one, or for one that has been made; the fix says what to do then. */
export function requireFreeId(t: Tenant, id: string, how: 'create' | 'propose' | 'proposed'): void {
  const holder = idHolder(t, id)
  if (holder === 'live') {
    const difference = `the difference as a change to the existing dashboard (POST /api/v1/control/dashboards/${id}/proposals)`
    const fix = { create: 'Patch the existing dashboard, or choose another /metadata/id.', propose: `Propose ${difference}, or a dashboard with another /metadata/id.`, proposed: `Decline this proposal and propose ${difference}, or propose under another /metadata/id.` }[how]
    throw new Problem(409, 'dashboard-exists', `A dashboard with id "${id}" already exists.`, fix)
  }
  if (holder === 'deleted') {
    throw new Problem(409, 'dashboard-deleted', `A deleted dashboard still holds the id "${id}".`, `Restore it (POST /api/v1/control/dashboards/${id}/restore), or choose another /metadata/id.`)
  }
}

/** The one line a creation contributes to a diff summary. */
export const createdSummary = (spec: Dashboard): string[] => [`+ dashboard ${spec.metadata.id} "${spec.metadata.title}" (${Object.keys(spec.panels).length} panels)`]

/**
 * Insert a new dashboard and its revision 1. Shared by a direct create and by applying a
 * proposal that creates one, so both refuse the same things. Caller is inside a transaction.
 */
export function insertDashboard(
  t: Tenant,
  actor: Actor,
  now: number,
  spec: Dashboard,
  meta: { owner: string | null; message: string; kind: 'create' | 'apply'; proposal?: string; proposedBy?: Actor },
): ReturnType<typeof commitRevision> & { summary: string[] } {
  const id = spec.metadata.id
  requireFreeId(t, id, meta.proposal === undefined ? 'create' : 'proposed')
  requireRoomForDashboard(t)
  const by = JSON.stringify(actor)
  t.run(
    "INSERT INTO dashboards (tenant, id, head, revision, title, intent, tags, owner, panel_count, created_at, created_by, updated_at, updated_by) VALUES (?, ?, 0, '', '', '', '[]', ?, 0, ?, ?, ?, ?)",
    t.tenant, id, meta.owner, now, by, now, by,
  )
  const summary = createdSummary(spec)
  return { ...commitRevision(t, actor, now, { id, head: 0 }, spec, summary, { kind: meta.kind, message: meta.message, proposal: meta.proposal, proposedBy: meta.proposedBy }), summary }
}

const get: Op = (t, c) => {
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const q = c.input.query
  const view = q.view?.[0] ?? 'spec'
  if (view !== 'spec' && view !== 'outline' && view !== 'resolved') throw new Problem(400, 'bad-view', '"view" must be spec, outline or resolved.', 'Use ?view=spec (the default), ?view=outline, or ?view=resolved with var.<name>=<value> for each variable.')
  let number = dash.head
  if (q.revision?.[0] !== undefined) {
    number = Number(q.revision[0])
    if (!Number.isInteger(number) || number < 1) throw noRevision(dash.id)
  }
  const row = revisionRow(t, dash.id, number)
  if (!row) throw noRevision(dash.id)
  const spec = JSON.parse(row.spec) as Dashboard
  const body: Record<string, unknown> = { dashboard: dashboardView(dash), number: row.number, revision: row.revision, current: row.number === dash.head, view }
  if (view === 'spec') body.spec = spec
  else if (view === 'outline') body.outline = outline(spec)
  else {
    const variables: Record<string, string | string[]> = {}
    for (const [k, values] of Object.entries(q)) if (k.startsWith('var.') && k.length > 4) variables[k.slice(4)] = values.length === 1 ? values[0]! : values
    body.resolved = resolve(spec, { variables })
  }
  return { status: 200, body, headers: etag(row.revision) }
}

const patch: Op = (t, c) => {
  const b = fields(c.input.body, ['ops', 'baseRevision', 'message', 'propose', 'dryRun'], 'request body')
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const ops = parseOps(t, b.ops)
  const base = baseOf(c, b, true)!
  const message = str(b.message, 'message', { min: 0, max: 500, optional: true }) ?? ''
  if (b.propose !== undefined && typeof b.propose !== 'boolean') throw invalid('"propose" must be true or false.', 'Send "propose": true to ask for review instead of writing.', { field: 'propose' })
  // Without the right to apply, or on request, the same patch becomes a proposal for a person to review.
  if (b.propose === true || !mayApply(t, c)) {
    return createProposal(t, c, dash, base, message || 'Proposed change', [{ name: 'change', reason: message || 'Proposed change', ops }])
  }
  const plan = planPatch(t, dash, ops, base)
  if (plan.revision === dash.revision) {
    throw new NoChange({ status: 200, body: { outcome: 'unchanged', dashboard: dashboardView(dash), number: dash.head, revision: dash.revision, summary: ['No changes.'], lint: lint(plan.spec) }, headers: etag(dash.revision) })
  }
  const summary = summarizeDiff(plan.before, plan.spec)
  const { rev, gone } = commitRevision(t, c.actor, c.now, dash, plan.spec, summary, { kind: 'patch', message })
  t.audit(c.actor, c.now, 'dashboard.patch', 'dashboard', dash.id, { number: dash.head, revision: dash.revision }, { ...rev, message, summary, ...gone })
  return { status: 200, body: { outcome: 'applied', dashboard: dashboardView(loadDashboard(t, dash.id)), ...rev, previousRevision: dash.revision, summary, lint: lint(plan.spec) }, headers: etag(rev.revision), queries: queriesOf(plan.spec, plan.before) }
}

const revert: Op = (t, c) => {
  const b = fields(c.input.body, ['baseRevision', 'message', 'dryRun'], 'request body')
  requireApply(t, c, 'revisions.revert')
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const number = Number(c.input.params.number)
  const target = Number.isInteger(number) && number >= 1 ? revisionRow(t, dash.id, number) : undefined
  if (!target) throw noRevision(dash.id)
  const base = baseOf(c, b, true)!
  if (base !== dash.revision) throw staleProblem(t, dash, base)
  const before = specAt(t, dash.id, dash.head)
  if (target.revision === dash.revision) {
    throw new NoChange({ status: 200, body: { outcome: 'unchanged', dashboard: dashboardView(dash), number: dash.head, revision: dash.revision, summary: ['No changes.'] }, headers: etag(dash.revision) })
  }
  // An old revision was valid when it was written; check again, since it is about to become current.
  const spec = mustValidate(JSON.parse(target.spec))
  const message = str(b.message, 'message', { min: 0, max: 500, optional: true }) ?? `Reverted to revision ${number}`
  const summary = summarizeDiff(before, spec)
  const { rev, gone } = commitRevision(t, c.actor, c.now, dash, spec, summary, { kind: 'revert', message, revertedTo: number })
  t.audit(c.actor, c.now, 'dashboard.revert', 'dashboard', dash.id, { number: dash.head, revision: dash.revision }, { ...rev, revertedTo: number, message, summary, ...gone })
  return { status: 200, body: { outcome: 'applied', dashboard: dashboardView(loadDashboard(t, dash.id)), ...rev, revertedTo: number, previousRevision: dash.revision, summary, lint: lint(spec) }, headers: etag(rev.revision), queries: queriesOf(spec, before) }
}

const remove: Op = (t, c) => {
  const b = fields(c.input.body, ['baseRevision', 'dryRun'], 'request body')
  requireApply(t, c, 'dashboards.delete')
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const base = baseOf(c, b, false)
  if (base !== undefined && base !== dash.revision) throw staleProblem(t, dash, base)
  t.run('UPDATE dashboards SET deleted_at = ?, deleted_by = ?, purge_at = ? WHERE tenant = ? AND id = ?', c.now, JSON.stringify(c.actor), c.now + DELETED_RETENTION_DAYS * DAY_MS, t.tenant, dash.id)
  trimDeleted(t, c.now)
  const restorableUntil = iso(loadDashboard(t, dash.id, 'deleted').purge_at)
  t.audit(c.actor, c.now, 'dashboard.delete', 'dashboard', dash.id, { number: dash.head, revision: dash.revision }, { deleted: true, restorableUntil })
  return { status: 200, body: { deleted: dash.id, restorableUntil } }
}

const restore: Op = (t, c) => {
  fields(c.input.body, ['dryRun'], 'request body')
  requireApply(t, c, 'dashboards.restore')
  const dash = loadDashboard(t, c.input.params.dashboard!, 'deleted')
  requireRoomForDashboard(t)
  t.run('UPDATE dashboards SET deleted_at = NULL, deleted_by = NULL, purge_at = NULL WHERE tenant = ? AND id = ?', t.tenant, dash.id)
  const gone = goneOf(makeRoom(t, dash, c.now))
  t.audit(c.actor, c.now, 'dashboard.restore', 'dashboard', dash.id, { deleted: true }, { number: dash.head, revision: dash.revision, ...gone })
  return { status: 200, body: { dashboard: dashboardView(loadDashboard(t, dash.id)) }, headers: etag(dash.revision) }
}

const setOwner: Op = (t, c) => {
  const b = fields(c.input.body, ['owner', 'dryRun'], 'request body')
  requireApply(t, c, 'dashboards.setOwner')
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const owner = b.owner === null ? null : nameStr(b.owner, 'owner', { max: 80 })!
  if (owner === dash.owner) throw new NoChange({ status: 200, body: { outcome: 'unchanged', dashboard: dashboardView(dash) } })
  t.run('UPDATE dashboards SET owner = ? WHERE tenant = ? AND id = ?', owner, t.tenant, dash.id)
  t.audit(c.actor, c.now, 'dashboard.owner', 'dashboard', dash.id, { owner: dash.owner }, { owner })
  return { status: 200, body: { outcome: 'applied', dashboard: dashboardView(loadDashboard(t, dash.id)) } }
}

const revisions: Op = (t, c) => {
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const limit = pageLimit(c.input.query.limit?.[0])
  const after = decodeCursor(c.input.query.cursor?.[0], ['number'])
  const rows = t.all<RevRow>(
    `SELECT ${REV_COLUMNS} FROM revisions WHERE tenant = ? AND dashboard = ? AND number < ? ORDER BY number DESC LIMIT ?`,
    t.tenant, dash.id, (after?.[0] as number) ?? Number.MAX_SAFE_INTEGER, limit + 1,
  )
  const page = rows.slice(0, limit)
  return { status: 200, body: { items: page.map((r) => revisionView(r, false)), current: dash.head, next: rows.length > limit ? encodeCursor([page[page.length - 1]!.number]) : null } }
}

const revision: Op = (t, c) => {
  const dash = loadDashboard(t, c.input.params.dashboard!)
  const number = Number(c.input.params.number)
  const row = Number.isInteger(number) && number >= 1 ? revisionRow(t, dash.id, number) : undefined
  if (!row) throw noRevision(dash.id)
  return { status: 200, body: { ...revisionView(row, true), current: row.number === dash.head }, headers: etag(row.revision) }
}

/** Remove dashboards whose 30 days are up, or that `trimDeleted` gave up, with their revisions and proposals. Idempotent. */
export function purgeDashboards(t: Tenant, actor: Actor, now: number): void {
  for (const d of t.all<DashRow>(`SELECT ${DASH_COLUMNS} FROM dashboards WHERE tenant = ? AND deleted_at IS NOT NULL AND purge_at <= ?`, t.tenant, now)) {
    t.run('DELETE FROM dashboards WHERE tenant = ? AND id = ?', t.tenant, d.id) // first: a revision that goes would be taken off its size
    t.run('DELETE FROM revisions WHERE tenant = ? AND dashboard = ?', t.tenant, d.id)
    // Proposals for the dashboard go with it, except an open proposal to create one under this id: it waited for the id to be free.
    t.run("DELETE FROM proposals WHERE tenant = ? AND dashboard = ? AND NOT (base_number = 0 AND spec IS NOT NULL AND status = 'open')", t.tenant, d.id)
    t.audit(actor, now, 'dashboard.purge', 'dashboard', d.id, { number: d.head, revision: d.revision, deletedAt: iso(d.deleted_at) }, null)
  }
}

export const dashboardOps = {
  'dashboards.list': list,
  'dashboards.create': create,
  'dashboards.get': get,
  'dashboards.patch': patch,
  'dashboards.delete': remove,
  'dashboards.restore': restore,
  'dashboards.setOwner': setOwner,
  'revisions.list': revisions,
  'revisions.get': revision,
  'revisions.revert': revert,
} satisfies Record<string, Op>
