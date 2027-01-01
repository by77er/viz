import {
  type Dashboard,
  type Issue,
  type PatchOp,
  applyOps,
  canonicalJson,
  diff,
  formatNumber,
  lint,
  summarizeDiff,
  validate,
} from '../../../dashboard/src/index.ts'
import { CURSOR_ARG, MAX_TOKENS_ARG, TIME_ARG, VARIABLES_ARG } from '../args'
import { hasScopes } from '../auth'
import type { ControlResponse } from '../clients'
import { budgetOf, type Item } from '../page'
import type { Session } from '../session'
import { LANG_NAME } from '../signals'
import { type ToolDef, ToolError, type ToolResult, pagedResult } from '../tool'
import { cell, clean, cleanDeep, MAX, quoted } from '../untrusted'
import { type PanelRun, badgeOf, cleanDigest, controlError, cursorOf, pinRange, rangeOf, rangeText, resolveSpec, runPanels } from './common'
import { ID_ARG, loadSpec } from './dashboards'

const OP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['op', 'path'],
  properties: {
    op: { type: 'string', enum: ['add', 'remove', 'replace', 'move', 'copy', 'test'] },
    path: { type: 'string', maxLength: 500, description: 'JSON Pointer, e.g. /panels/p_err/title. Panels are a map by id, so /panels/<id> never shifts.' },
    from: { type: 'string', maxLength: 500 },
    value: { description: 'Any JSON value.' },
  },
} as const

const CHANGE_NAME = '^[a-z][a-z0-9_-]{0,47}$'

/** Signs that a string is a copy of cleaned display text rather than what is stored. */
const SANITIZED = /…\[\+\d+ chars\]|…\[cut to fit|\[:\/\/\]|\b(?:javascript|vbscript|mailto|data)\[:\]|www\[\.\]| ⏎ | ␠×\d+ |[∶♯�]/

function sanitizedCopies(value: unknown, path: string, out: string[]): void {
  if (out.length >= 20) return
  if (typeof value === 'string') {
    if (SANITIZED.test(value)) out.push(path)
  } else if (Array.isArray(value)) value.forEach((v, i) => sanitizedCopies(v, `${path}/${i}`, out))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) sanitizedCopies(v, `${path}/${k}`, out)
}

/** Panels of `after` that are new or whose definition or resolved queries differ from `before`. */
function changedPanels(before: Dashboard | null, after: Dashboard, s: Session, vars: Record<string, string | string[]> | undefined, r: { start: number; end: number; step: number }): { ids: string[]; removed: string[] } {
  const ra = resolveSpec(after, vars, r)
  const shape = (res: ReturnType<typeof resolveSpec>, id: string) => {
    const p = res.panels[id]!
    const { source: _s, instance: _i, ...panel } = p
    const queries = p.kind === 'text' ? [] : p.queries.map((q) => res.queries[q] ? { lang: res.queries[q]!.lang, expr: res.queries[q]!.expr, instant: res.queries[q]!.instant ?? false } : null)
    return canonicalJson({ panel, queries })
  }
  if (!before) return { ids: ra.order, removed: [] }
  const rb = resolveSpec(before, vars, r)
  const ids = ra.order.filter((id) => !(id in rb.panels) || shape(rb, id) !== shape(ra, id))
  const removed = rb.order.filter((id) => !(id in ra.panels))
  void s
  return { ids, removed }
}

interface Warning {
  code: string
  /** Untrusted: may name panels, metrics, paths. */
  text: string
  suggestions?: string[]
}

function previewText(run: PanelRun): string {
  const d = cleanDigest(run.digest)
  const b = badgeOf(run.digest, run.problem)
  const top = d.series.slice(0, 3).map((x) => `${cell(x.name)} = ${formatNumber(x.value)}${x.state && x.state !== 'ok' ? ` (${x.state.toUpperCase()}${x.breached ? ' ' + x.breached : ''})` : ''}`).join(' ; ')
  return `preview ${cell(run.id, 100)}: [${b || 'ok'}] ${d.kind}${d.unit ? `, ${d.unit}` : ''} "${cell(d.title, MAX.title)}"; ${d.seriesCount} series${top ? `; top: ${top}` : ''}${run.problem ? `; ${clean(run.problem.text, { max: MAX.error })}` : ''}\n`
}

type Mode = 'dry_run' | 'propose' | 'apply'

const INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { ...ID_ARG, description: 'The dashboard to change. Omit to create one from spec.' },
    spec: { type: 'object', description: 'A whole viz.dashboard/v1 spec (see get_schema).' },
    ops: { type: 'array', items: OP_SCHEMA, minItems: 1, maxItems: 200, description: 'RFC 6902 operations against base_revision.' },
    changes: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      description: 'Named changes for a reviewer to accept one by one.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'reason', 'ops'],
        properties: {
          name: { type: 'string', pattern: CHANGE_NAME, description: 'e.g. "add_error_panel".' },
          reason: { type: 'string', minLength: 1, maxLength: 500, description: 'Why, for the reviewer.' },
          ops: { type: 'array', items: OP_SCHEMA, minItems: 1, maxItems: 200 },
        },
      },
    },
    base_revision: { type: 'string', pattern: '^[0-9a-f]{32}$', description: 'The revision the change was made against (get_dashboard view "spec"). Required to propose or apply a change to an existing dashboard.' },
    message: { type: 'string', maxLength: 500, description: 'What and why, for the revision or proposal.' },
    from: TIME_ARG('Start of the preview', 'now-1h', 'the dashboard\'s own, else '),
    to: TIME_ARG('End of the preview', 'now', 'the dashboard\'s own, else '),
    variables: VARIABLES_ARG,
    max_tokens: MAX_TOKENS_ARG(2000),
    cursor: CURSOR_ARG,
  },
} as const

/** The writers' input: the preview's without `cursor`, since a writer does not page (review A6; round 2, B6). */
const { cursor: _cursor, ...WRITE_PROPERTIES } = INPUT.properties
const WRITE_INPUT = { ...INPUT, properties: WRITE_PROPERTIES } as const

const GIVE = 'Give one of: spec (a whole new dashboard, or a replacement for id), ops (RFC 6902 against base_revision) or changes (named groups of ops with reasons). Get base_revision from get_dashboard view "spec".'
const CHECKS = 'It validates against viz.dashboard/v1, lints, summarises the diff, and runs the queries of every new or changed panel over the range, reporting "no data", failed queries and metric names this tenant does not have (with near names) as warnings.'

/** The tool each mode is (D105): reads and writes are separate tools, so each one\'s annotations are true of every call. */
export const CHANGE_TOOLS: Record<Mode, string> = { dry_run: 'preview_dashboard_change', propose: 'propose_dashboard_change', apply: 'apply_dashboard_change' }

function changeTool(mode: Mode): ToolDef {
  const base = { scopes: ['dashboards:write', 'read'] as const, defaultTokens: 2000, input: mode === 'dry_run' ? INPUT : WRITE_INPUT, openWorld: false }
  const head =
    mode === 'dry_run'
      ? {
          name: CHANGE_TOOLS.dry_run,
          title: 'Preview a dashboard change',
          description: `Check a change to a dashboard, or a new one, and write nothing. ${CHECKS} It also asks the control plane what applying would do (a dry run there). ${GIVE} Then propose_dashboard_change for a person to review it, or apply_dashboard_change where this key may apply.`,
          // Writes nothing: the control plane's part is a dry run (D105).
          readOnly: true,
          destructive: false,
          idempotent: true,
        }
      : mode === 'propose'
        ? {
            name: CHANGE_TOOLS.propose,
            title: 'Propose a dashboard change',
            description: `Store a change to a dashboard as a proposal for a person to review; the dashboard itself is not written. For an existing dashboard (id): named changes, each with a reason, accepted whole or in part. For a new dashboard (spec without id): the whole spec, accepted whole; proposing the same new spec again returns the open proposal. ${CHECKS} ${GIVE} Preview it first with preview_dashboard_change.`,
            // Adds a proposal and changes nothing that exists; each call on an existing dashboard adds another.
            readOnly: false,
            destructive: false,
            idempotent: false,
          }
        : {
            name: CHANGE_TOOLS.apply,
            title: 'Apply a dashboard change',
            description: `Write a change: a new revision of the dashboard id (earlier revisions are kept), or create the dashboard from spec. Needs dashboards:apply, and is refused for agent keys unless the tenant allows agents to apply; the refusal says to use propose_dashboard_change instead. ${CHECKS} ${GIVE} Preview it first with preview_dashboard_change.`,
            // dashboards:apply implies dashboards:write (auth.ts hasScopes).
            scopes: ['dashboards:apply', 'read'] as const,
            // Replaces what the dashboard shows (destructive in MCP's sense, though revisions are kept).
            readOnly: false,
            destructive: true,
            idempotent: false,
          }
  return { ...base, ...head, run: (s, args) => runChange(head.name, mode, s, args) }
}

export const previewDashboardChange: ToolDef = changeTool('dry_run')
export const proposeDashboardChange: ToolDef = changeTool('propose')
export const applyDashboardChange: ToolDef = changeTool('apply')

const PROPOSE_INSTEAD = (what: string) => `Call ${CHANGE_TOOLS.propose} with the same ${what}; a person reviews and applies ${what === 'arguments' || what === 'changes' ? 'them' : 'it'}.`

async function runChange(name: string, mode: Mode, s: Session, args: Record<string, unknown>): Promise<ToolResult> {
    // A writer does not page its own write (review A6): following a cursor would run it again, storing
    // another proposal or applying again. Only the preview pages; the writers show what fits. Since the
    // writers' schema has no `cursor` (round 2, B6), the argument check refuses one first, with the same
    // code; this check is kept so that the refusal does not rest on the schema alone.
    if (mode !== 'dry_run' && args.cursor !== undefined) throw new ToolError('invalid-arguments', `${name} does not page: calling it again would write again, so it issues no cursor and accepts none. Nothing was written.`, `Call ${CHANGE_TOOLS.dry_run} with the same arguments (and its cursor) to read every item, or raise max_tokens.`)
    const c = cursorOf(name, args)
    const id = args.id as string | undefined
    const given = ['spec', 'ops', 'changes'].filter((k) => args[k] !== undefined)
    if (given.length !== 1) throw new ToolError('invalid-arguments', `Give exactly one of spec, ops or changes (got ${given.length}).`, 'spec for a whole dashboard; ops or changes (with id and base_revision) for an edit.')
    if (!id && args.spec === undefined) throw new ToolError('invalid-arguments', 'ops and changes edit an existing dashboard and need id.', 'Add id, or send a whole spec to create one.')
    if (mode === 'apply' && !hasScopes(s.id, ['dashboards:apply'])) {
      throw new ToolError('apply-refused', 'This key may not apply changes: it lacks the dashboards:apply scope. Nothing was written.', PROPOSE_INSTEAD('arguments'), { status: 403, meta: { offer: { tool: CHANGE_TOOLS.propose } } })
    }
    if (!s.control) throw new ToolError('not-available-yet', 'The control plane is not connected to this deployment.', 'Ask the operator to bind CONTROL.', { status: 501 })

    // 1. The dashboard as it is now, and the change as named groups of ops.
    let before: Dashboard | null = null
    let current: { revision: string; number: number } | null = null
    if (id) {
      const cur = await loadSpec(s, id)
      before = cur.spec
      current = { revision: cur.revision, number: cur.number }
      if (args.base_revision === undefined && mode !== 'dry_run') {
        throw new ToolError('base-required', 'Proposing or applying a change needs the revision it was made against.', `Send base_revision; the current one is ${cur.revision.replace(/[^0-9a-f]/g, '')} (get_dashboard view "spec" shows it).`, { status: 428 })
      }
    }
    const base = (args.base_revision as string | undefined) ?? current?.revision
    const message = (args.message as string | undefined) ?? ''
    let changes: { name: string; reason: string; ops: PatchOp[] }[] = []
    if (args.changes) changes = args.changes as typeof changes
    else if (args.ops) changes = [{ name: 'change', reason: message || 'Change proposed by an agent', ops: args.ops as PatchOp[] }]
    else if (before) changes = [{ name: 'replace', reason: message || 'Replacement proposed by an agent', ops: diff(before, args.spec as Dashboard) }]
    const flatOps = changes.flatMap((ch) => ch.ops)
    if (before && args.spec !== undefined && flatOps.length === 0) throw new ToolError('no-change', 'The spec is the same as the current revision.', 'Nothing to do.', { status: 409 })

    // 2. The candidate spec, locally.
    let candidate: Dashboard | null = null
    let patchFailure: { change: string; index: number; message: string } | null = null
    if (!before) candidate = args.spec as Dashboard
    else {
      let doc: unknown = before
      const copies = { used: 0 } // counted over all changes, as control does
      for (const ch of changes) {
        const r = applyOps(doc, ch.ops, copies)
        if (!r.ok) {
          patchFailure = { change: ch.name, index: r.error.index, message: r.error.message }
          break
        }
        doc = r.doc
      }
      if (!patchFailure) candidate = doc as Dashboard
    }
    const validation = candidate ? validate(candidate) : null
    const valid = validation?.ok === true
    if (valid && id && candidate!.metadata.id !== id) throw new ToolError('invalid-arguments', 'A change cannot alter metadata.id.', 'Keep metadata.id, or create a new dashboard under the new id.')
    const lints: Issue[] = valid ? lint(candidate!) : []
    const summary = valid ? (before ? summarizeDiff(before, candidate!) : [`+ new dashboard with ${Object.keys(candidate!.panels).length} panel(s)`]) : []

    // 3. Preview: run every new or changed panel over the range. "No data" is a warning, never hidden.
    const warnings: Warning[] = []
    const copies: string[] = []
    sanitizedCopies(args.spec ?? args.ops ?? args.changes, '', copies)
    for (const p of copies) warnings.push({ code: 'sanitized-copy', text: `the value at ${clean(p, { max: 120 })} looks copied from cleaned display text (a truncation marker, a defanged URL or a replaced character); it would be stored as shown` })
    let previews: PanelRun[] = []
    let removed: string[] = []
    const r = rangeOf(s, args, c, { from: candidate?.time?.from ?? before?.time?.from ?? 'now-1h', to: candidate?.time?.to ?? before?.time?.to ?? 'now' })
    if (valid) {
      const changed = changedPanels(before, candidate!, s, args.variables as Record<string, string | string[]> | undefined, r)
      removed = changed.removed
      const resolved = resolveSpec(candidate!, args.variables as Record<string, string | string[]> | undefined, r)
      previews = await runPanels(s, resolved, changed.ids.slice(0, s.limits.maxPanels), r, { topK: 3, checkNames: true })
      for (const pid of changed.ids.slice(s.limits.maxPanels)) warnings.push({ code: 'not-previewed', text: `panel ${clean(pid, { max: 100 })}: not previewed (more than ${s.limits.maxPanels} changed panels)` })
      for (const run of previews) {
        for (const u of run.unknownMetrics) warnings.push({ code: 'unknown-metric', text: `panel ${clean(run.id, { max: 100 })} reads metric ${quoted(u.name, MAX.name)}, which has no data in this tenant`, ...(u.suggestions.length ? { suggestions: u.suggestions } : {}) })
        if (run.problem) warnings.push({ code: run.problem.kind === 'deadline' ? 'not-evaluated' : run.problem.kind === 'list' ? 'not-numbers' : 'query-failed', text: `panel ${clean(run.id, { max: 100 })}: ${clean(run.problem.text, { max: MAX.error })}` })
        else if (run.digest.noData && run.digest.kind !== 'text') warnings.push({ code: 'no-data', text: `panel ${clean(run.id, { max: 100 })} returned no data over ${rangeText(r)}` })
        // The preview ran it, the app does not yet (app/README.md): a person would see a note where the chart should be.
        if (run.notDrawn) warnings.push({ code: 'not-drawn-yet', text: `panel ${clean(run.id, { max: 100 })} uses ${run.notDrawn.map((l) => LANG_NAME[l]).join(' and ')}, which the web app does not draw yet: people see a note instead of the panel` })
      }
    }

    // 4. What the control plane says, or does.
    let outcome = ''
    let controlDetail = ''
    const meta: Record<string, unknown> = { mode, valid, range: { start: r.start, end: r.end, step: r.step } }
    const dryRunAt = async (): Promise<ControlResponse> => {
      s.usage.upstreamCalls++
      return id
        ? s.control!.call('PATCH', `/dashboards/${encodeURIComponent(id)}`, { body: { ops: flatOps, baseRevision: base, ...(message ? { message } : {}), dryRun: true } })
        : s.control!.call('POST', '/dashboards', { body: { spec: candidate, ...(message ? { message } : {}), dryRun: true } })
    }
    const refuseApply = (why: string): never => {
      throw new ToolError('apply-refused', `${why} Nothing was written.`, `${PROPOSE_INSTEAD(id ? 'changes' : 'spec')} An admin can allow agents to apply with the tenant setting "agentsMayApply".`, { status: 403, meta: { offer: { tool: CHANGE_TOOLS.propose } }, detail: controlDetail || undefined })
    }
    if (!valid) {
      if (mode !== 'dry_run') {
        throw new ToolError('invalid-dashboard', `The change does not make a valid dashboard (${patchFailure ? 'an operation failed' : `${validation?.errors.length ?? 0} error(s)`}). Nothing was written.`, `Fix the errors listed (each has a path and usually a suggestion) and check again with ${CHANGE_TOOLS.dry_run}.`, {
          status: 422,
          detail: patchFailure ? `change ${clean(patchFailure.change, { max: 48 })}, operation ${patchFailure.index}: ${clean(patchFailure.message, { max: MAX.error })}` : (validation?.errors ?? []).slice(0, 20).map((e) => `${clean(e.path, { max: 120 })}: ${clean(e.message, { max: MAX.error })}${e.suggestion ? ` (${clean(e.suggestion, { max: MAX.error })})` : ''}`).join('\n'),
        })
      }
      outcome = 'invalid; nothing was written'
    } else if (mode === 'dry_run') {
      const res = await dryRunAt()
      const b = res.body ?? {}
      if (id && res.status === 200) outcome = b.outcome === 'unchanged' ? 'nothing was written; applying would change nothing' : `nothing was written; apply would create revision ${Number(b.number)}`
      else if (id && res.status === 202) outcome = `nothing was written; this key may not apply here, so apply would be refused: use ${CHANGE_TOOLS.propose}`
      else if (!id && res.status === 201) outcome = b.permitted === false ? `nothing was written; this key may not create dashboards here, so apply would be refused: use ${CHANGE_TOOLS.propose}` : 'nothing was written; apply would create the dashboard'
      else {
        outcome = `nothing was written; the control plane would refuse (HTTP ${res.status})`
        controlDetail = [typeof b.code === 'string' ? `code: ${cell(b.code, 40)}` : '', typeof b.detail === 'string' ? `detail: ${clean(b.detail, { max: MAX.error })}` : '', Array.isArray(b.errors) ? b.errors.slice(0, 10).map((e: any) => `${clean(e.path, { max: 120 })}: ${clean(e.message, { max: MAX.error })}`).join('\n') : ''].filter(Boolean).join('\n')
      }
      meta.wouldApply = (id && res.status === 200) || (!id && res.status === 201 && b.permitted !== false)
    } else if (mode === 'propose' && !id) {
      // A whole new dashboard, for a person to review and apply (control: POST /proposals).
      s.usage.upstreamCalls++
      const res = await s.control.call('POST', '/proposals', { body: { spec: candidate, message: message || 'Proposed by an agent' } })
      if (res.status !== 202 && !(res.status === 200 && res.body?.outcome === 'unchanged')) throw controlError(res, 'store the proposal')
      const p = res.body.proposal
      const pid = /^p_[A-Za-z0-9]{22}$/.test(String(p?.id)) ? String(p.id) : null
      outcome =
        res.status === 202
          ? `proposal ${pid ?? '(see data)'} created to add this dashboard; a person reviews it and applies it whole`
          : `this key already has proposal ${pid ?? '(see data)'} open for this same dashboard, so nothing new was stored; a person reviews it and applies it whole`
      meta.proposal = { id: pid, kind: 'create', status: 'open', existing: res.status === 200, expiresAt: typeof p?.expiresAt === 'string' ? p.expiresAt : null }
      controlDetail = `review: ${(res.body.review?.summary ?? []).slice(0, 10).map((x: unknown) => cell(x, 160)).join(' ; ')}`
    } else if (mode === 'propose' && id) {
      s.usage.upstreamCalls++
      const res = await s.control.call('POST', `/dashboards/${encodeURIComponent(id)}/proposals`, { body: { changes, message: message || 'Proposed by an agent', baseRevision: base } })
      if (res.status !== 202) throw controlError(res, 'store the proposal')
      const p = res.body.proposal
      const pid = /^p_[A-Za-z0-9]{22}$/.test(String(p?.id)) ? String(p.id) : null
      outcome = `proposal ${pid ?? '(see data)'} created with ${changes.length} named change(s); a person reviews it and can accept any of them`
      meta.proposal = { id: pid, status: 'open', changes: changes.length, expiresAt: typeof p?.expiresAt === 'string' ? p.expiresAt : null }
      controlDetail = `review: ${(res.body.review?.summary ?? []).slice(0, 10).map((x: unknown) => cell(x, 160)).join(' ; ')}`
    } else {
      // apply: the control plane said in whoami whether this caller's direct writes take effect.
      // It would turn an agent's write into a proposal unless the tenant allows agents to apply;
      // this surface refuses instead of proposing silently. No answer (an older control
      // release, or edge's fallback) is a refusal too.
      if (s.id.mayApply === false) refuseApply(s.id.kind === 'agent' ? `Agents may not ${id ? 'apply changes' : 'create dashboards'} in this tenant.` : 'This key may not apply changes here.')
      if (s.id.mayApply !== true) refuseApply('The control plane did not say whether this key may apply changes, so this surface does not try.')
      s.usage.upstreamCalls++
      const res = id
        ? await s.control.call('PATCH', `/dashboards/${encodeURIComponent(id)}`, { body: { ops: flatOps, baseRevision: base, ...(message ? { message } : {}), propose: false } })
        : await s.control.call('POST', '/dashboards', { body: { spec: candidate, ...(message ? { message } : {}) } })
      if (res.status === 202) {
        outcome = 'the control plane stored it as a proposal instead (the tenant setting changed between the check and the write)'
        meta.proposal = { id: /^p_[A-Za-z0-9]{22}$/.test(String(res.body?.proposal?.id)) ? res.body.proposal.id : null, status: 'open' }
      } else if (res.status === 200 || res.status === 201) {
        outcome = res.body.outcome === 'unchanged' ? 'nothing changed' : `applied as revision ${Number(res.body.number)}`
        meta.applied = { number: Number(res.body.number), revision: String(res.body.revision).replace(/[^0-9a-f]/g, '') }
      } else throw controlError(res, 'apply the change')
    }

    const items: Item[] = []
    if (patchFailure) items.push({ key: 'patch', text: `error patch-failed: change ${cell(patchFailure.change, 48)}, operation ${patchFailure.index}: ${cell(patchFailure.message, MAX.error)}\n`, data: cleanDeep(patchFailure) })
    for (const [i, e] of (validation?.errors ?? []).entries()) items.push({ key: `err${i}`, text: `error ${cell(e.code, 40)} at ${cell(e.path, 120)}: ${cell(e.message, MAX.error)}${e.suggestion ? ` Suggestion: ${cell(e.suggestion, MAX.error)}` : ''}\n`, data: cleanDeep(e, MAX.error) })
    for (const [i, w] of warnings.entries()) items.push({ key: `warn${i}`, text: `warning ${w.code}: ${w.text}${w.suggestions?.length ? `. Did you mean: ${w.suggestions.map((x) => cell(x, MAX.name)).join(', ')}?` : ''}\n`, data: { code: w.code, text: w.text, ...(w.suggestions ? { suggestions: w.suggestions.map((x) => clean(x, { max: MAX.name })) } : {}) } })
    for (const [i, l] of lints.entries()) items.push({ key: `lint${i}`, text: `lint ${cell(l.code, 40)} at ${cell(l.path, 120)}: ${cell(l.message, MAX.error)}${l.suggestion ? ` Suggestion: ${cell(l.suggestion, MAX.error)}` : ''}\n`, data: cleanDeep(l, MAX.error) })
    for (const [i, line] of summary.entries()) items.push({ key: `diff${i}`, text: `change ${cell(line, MAX.text)}\n`, data: { diff: clean(line, { max: MAX.text }) } })
    for (const pid of removed) items.push({ key: `rm:${pid}`, text: `removed panel ${cell(pid, 100)}\n`, data: { removed: clean(pid, { max: 100 }) } })
    for (const run of previews) items.push({ key: `pv:${run.id}`, text: previewText(run), data: { preview: { ...cleanDigest(run.digest), badge: badgeOf(run.digest, run.problem), ...(run.problem ? { problem: clean(run.problem.text, { max: MAX.error }) } : {}) } } })
    if (controlDetail) items.push({ key: 'control', text: `control plane: ${controlDetail.replace(/\n/g, ' ; ')}\n`, data: { control: controlDetail } })

    const counts = { errors: (validation?.errors.length ?? 0) + (patchFailure ? 1 : 0), warnings: warnings.length, noData: warnings.filter((w) => w.code === 'no-data').length, unknownMetrics: warnings.filter((w) => w.code === 'unknown-metric').length, lint: lints.length, changes: summary.length, previewed: previews.length }
    const header =
      `${name}: ${valid ? 'valid' : 'NOT valid'}; ${counts.errors} error(s), ${counts.warnings} warning(s) (${counts.noData} no data, ${counts.unknownMetrics} unknown metric), ${counts.lint} lint, ${counts.changes} change line(s), ${counts.previewed} panel(s) previewed over ${rangeText(r)}.\n` +
      `Outcome: ${outcome}.\n` +
      (changes.length > 1 || args.changes ? `Named changes: ${changes.length}.\n` : '')
    return pagedResult({
      tool: name,
      s,
      args,
      maxTokens: budgetOf(args.max_tokens, 2000),
      header,
      items,
      offset: c?.o ?? 0,
      pinned: pinRange(r),
      ...(mode === 'dry_run' ? {} : { unpaged: (left: number, total: number) => `Truncated: ${left} of ${total} items not shown. This tool does not page (calling it again would write again); ${CHANGE_TOOLS.dry_run} with the same arguments lists every item.\n` }),
      meta: { ...meta, counts, ...(current ? { baseRevision: (base ?? '').replace(/[^0-9a-f]/g, ''), currentRevision: current.revision.replace(/[^0-9a-f]/g, ''), currentNumber: current.number } : {}) },
      data: { changes: changes.map((ch) => ({ name: clean(ch.name, { max: 48 }), reason: clean(ch.reason, { max: MAX.text }), ops: ch.ops.length })) },
    })
}
