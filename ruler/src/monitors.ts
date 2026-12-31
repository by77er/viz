/**
 * Monitors: the mapping between what the Monitor screens show and what the ruler and the
 * notifier hold. Pure: no storage, no I/O.
 *
 * A monitor IS one alerting rule. Its message, description and runbook are the rule's
 * `summary`, `description` and `runbook_url` annotations (so an imported Prometheus rule
 * file already has them); its receiver is the `viz_receiver` label; the rest (id, owner,
 * the threshold as the author wrote it, who changed it) is the rule's `monitor` block.
 */
import {
  ANOMALY_DETECTORS,
  RECEIVER_LABEL,
  type Acknowledgement,
  type AlertingRuleInputV2,
  type AlertingRuleV2,
  type AnomalyRuleInputV2,
  type AnomalyRuleV2,
  type AnomalySpecInput,
  type DetectorGuide,
  type AlertNotifyState,
  type ConditionOp,
  type DeliveryFailure,
  type DescribeResult,
  type GroupSnapshot,
  type MonitorAlertView,
  type MonitorInput,
  type MonitorMeta,
  type MonitorState,
  type MonitorView,
  type NoDataMode,
  type RuleSnapshot,
  type SloRuleInputV2,
  type SloRuleV2,
  type Timeline,
  type TimelineEntry,
  type ValidationError,
} from '../contracts-proposal/rules.v2'
import { DETECTOR_GUIDE } from './anomaly'
import { sloText } from './slo'
import { bareRuleId } from './ruler'
import { DEADMAN_GROUP, ruleKey } from './rules'
import { isNoDataAlert } from './statemachine'
import { formatDuration, hash64, labelsKey, parseDuration } from './util'

const OPS: ConditionOp[] = ['>', '>=', '<', '<=', '==', '!=']
const MODES: NoDataMode[] = ['ok', 'alerting', 'keep']
/** A monitor is an alerting rule, an anomaly rule or an SLO rule. */
export type MonitorRule = AlertingRuleV2 | AnomalyRuleV2 | SloRuleV2

const FIELDS = ['name', 'expr', 'query', 'condition', 'anomaly', 'slo', 'for', 'keepFiringFor', 'interval', 'group', 'description', 'message', 'runbookUrl', 'owner', 'notify', 'noData', 'noDataFor', 'startInvestigation', 'labels', 'annotations', 'dryRun']
const ANOMALY_FIELDS = ['detector', 'params', 'unit', 'severity', 'maxSeries']
const SLO_FIELDS = ['objective', 'window', 'sli', 'alerts', 'minEvents', 'minCoverage', 'maxSeries']
/**
 * Defaults of an anomaly monitor beyond the detector's (`anomaly.ts`): alarms are onsets (the
 * held-out evaluation scored the first flagged point of each run), so no `for`; the alert is held
 * for 10 minutes after the last flagged point so that it does not resolve and re-fire on every
 * gap between flags (a choice, not a measured one).
 */
export const ANOMALY_MONITOR_DEFAULTS = { for: '0s', keepFiringFor: '10m' } as const

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const DEFAULT_MONITOR_INTERVAL = '1m'
/** Monitors with the same interval share a group (one batch per tick) until it holds this many. */
export const MONITOR_GROUP_CAP = 500

export type GroupPrefix = 'monitors' | 'anomalies' | 'slos'

export function defaultGroup(interval: string, n: number, prefix: GroupPrefix = 'monitors'): string {
  const ms = parseDuration(interval)
  const base = `${prefix}/${ms === null ? interval : formatDuration(ms)}`
  return n <= 1 ? base : `${base}/${n}`
}

/** A stable id for a rule that arrives without one (a rule file): the same rule gets the same id at every import. */
export function derivedMonitorId(group: string, name: string, labels: Record<string, string>): string {
  return `mon_${hash64(`viz-monitor\n${group}\n${name}\n${labelsKey(labels)}`)}`
}

export interface MonitorPlan {
  rule: AlertingRuleInputV2 | AnomalyRuleInputV2 | SloRuleInputV2
  /** Null: the caller picks the default group for `interval`. */
  group: string | null
  interval: string
  /** An anomaly monitor: default groups are `anomalies/<interval>`, apart from threshold monitors. */
  anomaly: boolean
  /** An SLO monitor: default groups are `slos/<interval>`, for the same reason. */
  slo: boolean
}

const MAX_RUNBOOK = 2048

/**
 * The address of a runbook if it is a web address, else ''. Whatever shows it makes a link of it, so
 * the one rule holds for a monitor's `runbookUrl`, for its `runbook_url` annotation and for what a read
 * says. A template may be part of the address ("https://runbooks/{{ $labels.alertname }}") but not its
 * beginning, which decides what kind of address it becomes. A rule file may hold any annotation, as in
 * Prometheus: one that is no address is shown with the annotations, and is not a link.
 */
export function runbookLink(v: string): string {
  return v.length <= MAX_RUNBOOK && /^https?:\/\/\S+$/i.test(v.replace(/\{\{.*?\}\}/gs, 'x')) ? v : ''
}

/**
 * Check a monitor document and turn it into the alerting rule that implements it.
 * Problems are addressed by the monitor's own field names.
 */
export function planMonitor(input: unknown, meta: MonitorMeta, receivers: string[] | null): { ok: true; plan: MonitorPlan } | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = []
  const err = (path: string, message: string, fix: string) => void errors.push({ path, message, fix })
  if (!isObject(input)) return { ok: false, errors: [{ path: '', message: 'a monitor is an object', fix: 'Send { "name": ..., "query": ..., "condition": { "op": ">", "threshold": 0.5 } }.' }] }
  const m = input as MonitorInput & Record<string, unknown>
  for (const k of Object.keys(m)) if (!FIELDS.includes(k)) err(k, `unknown field "${k}"`, `A monitor has: ${FIELDS.filter((f) => f !== 'dryRun').join(', ')}.`)
  const str = (k: string, max: number, required = false): string | undefined => {
    const v = m[k]
    if (v === undefined || v === null) {
      if (required) err(k, `${k} is required`, `Give the monitor a ${k}.`)
      return undefined
    }
    if (typeof v !== 'string' || v.length > max || (required && v.trim() === '')) {
      err(k, `${k} must be ${required ? 'a non-empty' : 'a'} string of at most ${max} characters`, required ? `Give the monitor a ${k}.` : 'Shorten it.')
      return undefined
    }
    return v
  }
  const name = str('name', 256, true)
  const exprText = str('expr', 16_384)
  const query = str('query', 16_000)
  let condition: MonitorMeta['condition'] = null
  let anomaly: AnomalySpecInput | null = null
  let slo: Record<string, unknown> | null = null
  if (m.slo !== undefined) {
    // An SLO monitor: the SLI is the expression, the burn-rate alerts decide (contract version 4).
    const v = m.slo
    if (!isObject(v)) err('slo', 'slo must be an object', 'Send { "objective": 0.999, "sli": { "bad": "...", "total": "..." } }.')
    else {
      for (const k of Object.keys(v)) if (!SLO_FIELDS.includes(k)) err(`slo.${k}`, `unknown field "${k}"`, `slo has: ${SLO_FIELDS.join(', ')}.`)
      slo = {}
      if (v.objective !== undefined) slo.objective = v.objective
      if (v.window !== undefined) slo.window = v.window
      if (isObject(v.sli)) {
        const sli: Record<string, unknown> = {}
        for (const [k, x] of Object.entries(v.sli)) sli[k === 'errorRatio' ? 'error_ratio' : k] = x
        slo.sli = sli
      } else if (v.sli !== undefined) slo.sli = v.sli
      if (Array.isArray(v.alerts)) {
        slo.alerts = v.alerts.map((a: unknown) => (isObject(a) ? Object.fromEntries(Object.entries(a).map(([k, x]) => [k === 'longWindow' ? 'long_window' : k === 'shortWindow' ? 'short_window' : k === 'burnRate' ? 'burn_rate' : k, x])) : a))
      } else if (v.alerts !== undefined) slo.alerts = v.alerts
      if (v.minEvents !== undefined) slo.min_events = v.minEvents
      if (v.minCoverage !== undefined) slo.min_coverage = v.minCoverage
      if (v.maxSeries !== undefined) slo.max_series = v.maxSeries
    }
    if (m.anomaly !== undefined) err('anomaly', 'a monitor is an anomaly monitor or an SLO monitor, not both', 'Remove one of anomaly and slo.')
    if (exprText !== undefined || query !== undefined) err(query !== undefined ? 'query' : 'expr', 'an SLO monitor has no query: slo.sli is its expression', 'Remove it; give the bad (or good) and total events in slo.sli.')
    if (m.condition !== undefined) err('condition', 'an SLO monitor has no condition: the burn-rate alerts decide', 'Remove "condition".')
  } else if (m.anomaly !== undefined) {
    // An anomaly monitor: `query` is what to watch; the detector decides when it alerts.
    const a = m.anomaly
    if (!isObject(a)) err('anomaly', 'anomaly must be an object', 'Send {} for the default detector (robust z with the quantile spread; a static threshold when severity is page), or { "detector": "...", "params": {...} }.')
    else {
      for (const k of Object.keys(a)) if (!ANOMALY_FIELDS.includes(k)) err(`anomaly.${k}`, `unknown field "${k}"`, `anomaly has: ${ANOMALY_FIELDS.join(', ')}.`)
      if (a.detector !== undefined && (typeof a.detector !== 'string' || !(ANOMALY_DETECTORS as readonly string[]).includes(a.detector))) {
        const guide = typeof a.detector === 'string' ? DETECTOR_GUIDE[a.detector] : undefined
        err('anomaly.detector', guide && !guide.inRules ? `"${a.detector}" cannot run in a monitor: ${guide.notFor}` : `unknown detector ${JSON.stringify(a.detector)}`, `Use one of ${ANOMALY_DETECTORS.join(', ')}; leave it out for robust_z with the quantile spread. GET /api/v1/monitors/detectors says what each is for.`)
      }
      if (a.maxSeries !== undefined && (typeof a.maxSeries !== 'number' || !Number.isInteger(a.maxSeries))) err('anomaly.maxSeries', 'maxSeries must be a whole number', 'Give the most series the query may return, e.g. 100.')
      anomaly = {}
      if (a.detector !== undefined) anomaly.detector = a.detector as AnomalySpecInput['detector']
      if (a.params !== undefined) anomaly.params = a.params as AnomalySpecInput['params']
      if (a.unit !== undefined) anomaly.unit = a.unit as string
      if (a.severity !== undefined) anomaly.severity = a.severity as AnomalySpecInput['severity']
      if (a.maxSeries !== undefined) anomaly.max_series = a.maxSeries as number
    }
    if (exprText !== undefined) err('expr', 'an anomaly monitor watches "query"', 'Move the expression to "query"; it is the series to watch, not a comparison.')
    if (m.condition !== undefined) err('condition', 'an anomaly monitor has no condition: the detector decides', 'Remove "condition", or remove "anomaly" for a threshold monitor.')
    if (query === undefined && exprText === undefined) err('query', 'an anomaly monitor needs "query", the series to watch', 'Give the query from Explore, e.g. sum by (service) (rate(http_requests_total[5m])).')
  } else if (exprText !== undefined && (query !== undefined || m.condition !== undefined)) err('expr', 'give either "expr", or "query" with "condition", not both', 'Remove one of them.')
  else if (exprText === undefined && query === undefined) err('query', 'a monitor needs "query" with "condition", or "expr"', 'Give the query from Explore and the threshold to compare it with.')
  else if (query !== undefined && anomaly === null) {
    const c = m.condition
    if (!isObject(c)) err('condition', 'a monitor written as a query needs a condition', 'Add { "op": ">", "threshold": 0.5 }.')
    else {
      if (typeof c.op !== 'string' || !OPS.includes(c.op as ConditionOp)) err('condition.op', `op must be one of ${OPS.join(' ')}`, 'Use ">" for "above" and "<" for "below".')
      if (typeof c.threshold !== 'number' || !Number.isFinite(c.threshold)) err('condition.threshold', 'threshold must be a number', 'Give the threshold in the unit the query returns: a ratio of 1% is 0.01.')
      if (c.unit !== undefined && (typeof c.unit !== 'string' || c.unit.length > 32)) err('condition.unit', 'unit must be a string of at most 32 characters', 'Use e.g. "ms" or "%".')
      for (const k of Object.keys(c)) if (!['op', 'threshold', 'unit'].includes(k)) err(`condition.${k}`, `unknown field "${k}"`, 'A condition has: op, threshold, unit.')
      if (errors.length === 0) condition = { query, op: c.op as ConditionOp, threshold: c.threshold as number, unit: typeof c.unit === 'string' ? c.unit : '' }
    }
  }
  const noData = m.noData === undefined ? 'ok' : m.noData
  if (typeof noData !== 'string' || !MODES.includes(noData as NoDataMode)) err('noData', `noData must be one of ${MODES.join(', ')}`, 'Use "ok" (resolve), "alerting" (fire after noDataFor) or "keep" (keep the last state).')
  const notify = str('notify', 256)
  if (notify !== undefined) {
    if (receivers === null) err('notify', 'no notifier config is set, so there is nobody to notify', 'Save the notifier config (receivers and routes) first, or leave "notify" out.')
    else if (!receivers.includes(notify)) err('notify', `receiver "${notify}" is not defined`, receivers.length > 0 ? `Use one of: ${receivers.join(', ')}.` : 'Add a receiver to the notifier config.')
  }
  const runbookUrl = str('runbookUrl', MAX_RUNBOOK)
  const runbook = (path: string, v: unknown) => {
    if (typeof v === 'string' && v !== '' && runbookLink(v) === '') err(path, `${path} must be an http(s) URL`, 'Give the full link to the runbook.')
  }
  runbook('runbookUrl', runbookUrl)
  if (m.startInvestigation !== undefined && typeof m.startInvestigation !== 'boolean') err('startInvestigation', 'startInvestigation must be true or false', 'Use a boolean.')
  const map = (k: 'labels' | 'annotations'): Record<string, string> => {
    const v = m[k]
    if (v === undefined || v === null) return {}
    if (!isObject(v)) {
      err(k, `${k} must be a map of strings`, 'Write key: value pairs.')
      return {}
    }
    return v as Record<string, string>
  }
  const labels = { ...map('labels') }
  const annotations = { ...map('annotations') }
  runbook('annotations.runbook_url', annotations.runbook_url)
  if (RECEIVER_LABEL in labels) err(`labels.${RECEIVER_LABEL}`, `${RECEIVER_LABEL} is set from "notify"`, 'Remove the label and use "notify".')
  const interval = str('interval', 32) ?? DEFAULT_MONITOR_INTERVAL
  const group = str('group', 256) ?? null
  const owner = str('owner', 256) ?? ''
  const description = str('description', 4096)
  const message = str('message', 4096)
  const forText = str('for', 32) ?? (anomaly ? ANOMALY_MONITOR_DEFAULTS.for : undefined)
  const keep = str('keepFiringFor', 32) ?? (anomaly ? ANOMALY_MONITOR_DEFAULTS.keepFiringFor : undefined)
  if (slo !== null && 'severity' in labels) err('labels.severity', 'an SLO monitor sets severity itself: page or ticket, from the burn-rate alert that fires', 'Remove the label; route on severity.')
  const noDataFor = str('noDataFor', 32)
  if (errors.length > 0 || name === undefined) return { ok: false, errors }

  if (notify !== undefined) labels[RECEIVER_LABEL] = notify
  if (message !== undefined && message !== '') annotations.summary = message
  if (description !== undefined && description !== '') annotations.description = description
  if (runbookUrl !== undefined && runbookUrl !== '') annotations.runbook_url = runbookUrl
  const rule = (slo !== null
    ? { alert: name, slo }
    : { alert: name, expr: condition ? `(${condition.query}) ${condition.op} ${condition.threshold}` : anomaly ? (query as string) : (exprText as string) }) as AlertingRuleInputV2 | AnomalyRuleInputV2 | SloRuleInputV2
  if (anomaly) (rule as AnomalyRuleInputV2).anomaly = anomaly
  if (forText !== undefined) rule.for = forText
  if (keep !== undefined) rule.keep_firing_for = keep
  if (Object.keys(labels).length > 0) rule.labels = labels
  if (Object.keys(annotations).length > 0) rule.annotations = annotations
  if (noData !== 'ok') {
    rule.no_data = noData as NoDataMode
    if (noData === 'alerting') rule.no_data_for = noDataFor ?? '0s'
    // The comparison is empty whenever the system is healthy; only the bare query tells "no data" apart.
    // (An anomaly monitor's query is already bare: no data means it returned no series.)
    if (condition) rule.no_data_expr = condition.query
  }
  rule.monitor = { ...meta, owner, startInvestigation: m.startInvestigation === true, condition }
  return { ok: true, plan: { rule, group, interval, anomaly: anomaly !== null, slo: slo !== null } }
}

const RULE_PATHS: [RegExp, (m: RegExpExecArray, viaCondition: boolean) => string][] = [
  [/^expr$/, (_m, c) => (c ? 'query' : 'expr')],
  [/^anomaly\.max_series$/, () => 'anomaly.maxSeries'],
  [/^slo\.max_series$/, () => 'slo.maxSeries'],
  [/^slo\.min_events$/, () => 'slo.minEvents'],
  [/^slo\.min_coverage$/, () => 'slo.minCoverage'],
  [/^slo\.sli\.error_ratio$/, () => 'slo.sli.errorRatio'],
  [/^slo\.alerts\[(\d+)\]\.long_window$/, (m) => `slo.alerts[${m[1]}].longWindow`],
  [/^slo\.alerts\[(\d+)\]\.short_window$/, (m) => `slo.alerts[${m[1]}].shortWindow`],
  [/^slo\.alerts\[(\d+)\]\.burn_rate$/, (m) => `slo.alerts[${m[1]}].burnRate`],
  [/^slo(\..*)?$/, (m) => m[0]],
  [/^anomaly(\..*)?$/, (m) => m[0]],
  [/^no_data_expr$/, () => 'query'],
  [/^alert$/, () => 'name'],
  [/^for$/, () => 'for'],
  [/^keep_firing_for$/, () => 'keepFiringFor'],
  [/^no_data_for$/, () => 'noDataFor'],
  [/^no_data$/, () => 'noData'],
  [/^annotations\.summary$/, () => 'message'],
  [/^annotations\.description$/, () => 'description'],
  [/^annotations\.runbook_url$/, () => 'runbookUrl'],
  [new RegExp(`^labels\\.${RECEIVER_LABEL}$`), () => 'notify'],
]

/** Rewrite the ruler's rule-file paths (`groups[0].rules[3].for`) into the monitor's field names. `viaCondition`: the monitor was written with `query` (a condition or an anomaly monitor). */
export function monitorPaths(errors: ValidationError[], ruleIndex: number, viaCondition: boolean): ValidationError[] {
  const prefix = `groups[0].rules[${ruleIndex}]`
  return errors.map((e) => {
    if (e.path === 'groups[0].interval') return { ...e, path: 'interval' }
    if (e.path === 'groups[0].name') return { ...e, path: 'group' }
    if (!e.path.startsWith(prefix)) return e
    const rest = e.path.slice(prefix.length).replace(/^\./, '')
    for (const [re, to] of RULE_PATHS) {
      const m = re.exec(rest)
      if (m) return { ...e, path: to(m, viaCondition) }
    }
    return { ...e, path: rest }
  })
}

// ───────────────────────────── views ─────────────────────────────

export function monitorIdOf(group: string, rule: MonitorRule): string {
  return rule.monitor?.id ?? bareRuleId(group, rule.key)
}

const num = (v: unknown) => (typeof v === 'number' ? String(v) : '?')

/** One line for the list: what the detector flags, e.g. `ewma: 8 σ from a 100-point mean`. */
export function anomalyText(rule: AnomalyRuleV2): string {
  const a = rule.anomaly
  const p = a.params
  const u = a.unit ? ` ${a.unit}` : ''
  switch (a.detector) {
    case 'ewma':
      return `ewma: ${num(p.k)} σ from a ${num(p.halfLifePoints)}-point mean`
    case 'threshold':
      return `threshold: ${[typeof p.above === 'number' ? `> ${p.above}${u}` : '', typeof p.below === 'number' ? `< ${p.below}${u}` : ''].filter(Boolean).join(' or ')}`
    case 'robust_z':
      return `robust_z: ${num(p.k)} ${p.spread === 'quantile' ? `× the ${num(p.spreadQuantile)} quantile deviation` : 'robust σ'} from the trailing median`
    case 'seasonal':
      return `seasonal: ${num(p.k)} ${p.spread === 'quantile' ? '× the quantile deviation' : 'robust σ'} from the same phase of ${num(p.seasons)} × ${typeof p.periodMs === 'number' ? formatDuration(p.periodMs) : '?'}`
    case 'cusum':
      return `cusum: a mean shift beyond h = ${num(p.h)} σ`
  }
}

export function thresholdText(rule: MonitorRule): string | null {
  if (rule.kind === 'anomaly') return anomalyText(rule) + (rule.forMs > 0 ? ` for ${formatDuration(rule.forMs)}` : '')
  if (rule.kind === 'slo') return sloText(rule) + (rule.forMs > 0 ? ` for ${formatDuration(rule.forMs)}` : '')
  const c = rule.monitor?.condition
  if (!c) return null
  return `${c.op} ${c.threshold}${c.unit ? ` ${c.unit}` : ''}${rule.forMs > 0 ? ` for ${formatDuration(rule.forMs)}` : ''}`
}

/** The static part of a rule's alert labels: where its alerts are routed when their templates add nothing. */
export function routingLabels(rule: MonitorRule, externalLabels: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = { ...externalLabels }
  for (const [k, v] of Object.entries(rule.labels)) if (!v.includes('{{') && v !== '') out[k] = v
  out.alertname = rule.name
  return out
}

function monitorState(snap: RuleSnapshot, alerts: MonitorAlertView[]): MonitorState {
  if (alerts.some((a) => a.state === 'firing' && !a.noData)) return 'firing'
  if (snap.noData || alerts.some((a) => a.noData)) return 'no_data'
  if (snap.health === 'err') return 'error'
  if (alerts.length > 0) return 'pending'
  if (snap.health === 'unknown') return 'unknown'
  // Nor is an SLO with nothing to judge: no alert can come of it (contracts/rules.ts `SloEvalStatus`).
  if (snap.slo?.status === 'no_data') return 'no_data'
  // An anomaly monitor whose detector has scored nothing yet is not "ok": it is not watching yet.
  if (snap.anomaly?.status === 'warming' || snap.slo?.status === 'warming') return 'warming'
  return 'ok'
}

export function monitorView(group: GroupSnapshot, shard: string, snap: RuleSnapshot, notify: DescribeResult | undefined): MonitorView {
  const rule = snap.rule as MonitorRule
  const states = new Map<string, AlertNotifyState>((notify?.alerts ?? []).map((a) => [a.fingerprint, a]))
  const alerts: MonitorAlertView[] = snap.alerts
    .filter((a) => a.state !== 'inactive')
    .map((a) => {
      const n = states.get(a.fingerprint)
      const noData = isNoDataAlert(a)
      const hold = noData ? (rule.noData?.forMs ?? 0) : rule.forMs
      return {
        fingerprint: a.fingerprint,
        labels: a.labels,
        state: a.state as 'pending' | 'firing',
        activeAt: a.activeAt,
        firingSince: a.state === 'firing' ? a.firedAt : null,
        firesAt: a.state === 'pending' ? a.activeAt + hold : null,
        value: a.value,
        noData,
        acknowledged: n?.acknowledged ?? null,
        silencedUntil: n?.silencedUntil ?? null,
        inhibited: n?.inhibited ?? false,
        lastNotifiedAt: n?.lastNotifiedAt ?? null,
        nextRepeatAt: n?.nextRepeatAt ?? null,
        lastFailure: n?.lastFailure ?? null,
        handedOff: n?.known ?? false,
      }
    })
    .sort((a, b) => a.activeAt - b.activeAt || (a.fingerprint < b.fingerprint ? -1 : 1))
  const firing = alerts.filter((a) => a.state === 'firing')
  const acks = firing.map((a) => a.acknowledged)
  const allAcked = firing.length > 0 && acks.every((a) => a !== null)
  const silences = alerts.map((a) => a.silencedUntil)
  const allSilenced = alerts.length > 0 && silences.every((s) => s !== null)
  const min = (xs: number[]): number | null => (xs.length > 0 ? Math.min(...xs) : null)
  const told = firing.map((a) => a.lastNotifiedAt).filter((at) => at !== null)
  const failures = firing.map((a) => a.lastFailure).filter((f) => f != null)
  const c = rule.monitor?.condition ?? null
  return {
    id: monitorIdOf(group.name, rule),
    name: rule.name,
    group: group.name,
    shard,
    state: monitorState(snap, alerts),
    firingSince: min(firing.map((a) => a.firingSince as number)),
    activeAt: min(alerts.map((a) => a.activeAt)),
    value: alerts[0]?.value ?? null,
    thresholdText: thresholdText(rule),
    expr: rule.expr,
    query: c?.query ?? (rule.kind === 'anomaly' ? rule.expr : null),
    condition: c ? { op: c.op, threshold: c.threshold, unit: c.unit } : null,
    forMs: rule.forMs,
    keepFiringForMs: rule.keepFiringForMs,
    intervalMs: group.intervalMs,
    description: rule.annotations.description ?? '',
    message: rule.annotations.summary ?? '',
    runbookUrl: runbookLink(rule.annotations.runbook_url ?? ''),
    owner: rule.monitor?.owner ?? '',
    notify: rule.labels[RECEIVER_LABEL] ?? null,
    notifies: notify?.receivers ?? [],
    noData: rule.noData?.mode ?? 'ok',
    noDataForMs: rule.noData?.forMs ?? 0,
    startInvestigation: rule.monitor?.startInvestigation ?? false,
    labels: rule.labels,
    annotations: rule.annotations,
    cost: rule.cost,
    health: snap.health,
    lastError: snap.lastError,
    lastEvaluationMs: snap.lastEvaluationMs,
    acknowledged: allAcked ? (acks as Acknowledgement[]).reduce((a, b) => (a.at <= b.at ? a : b)) : null,
    silencedUntil: allSilenced ? Math.min(...(silences as number[])) : null,
    lastNotifiedAt: told.length > 0 ? Math.max(...told) : null,
    lastFailure: failures.reduce<DeliveryFailure | null>((a, b) => (a && a.at >= b.at ? a : b), null),
    alerts,
    historyRecorded: rule.monitor !== undefined,
    anomaly:
      rule.kind === 'anomaly'
        ? {
            detector: rule.anomaly.detector,
            params: rule.anomaly.params,
            given: rule.anomaly.given,
            unit: rule.anomaly.unit,
            severity: rule.anomaly.severity,
            maxSeries: rule.anomaly.maxSeries,
            history: rule.anomaly.history,
            status: snap.anomaly ?? null,
            guide: DETECTOR_GUIDE[rule.anomaly.detector] as DetectorGuide,
          }
        : null,
    slo:
      rule.kind === 'slo'
        ? {
            objective: rule.slo.objective,
            windowMs: rule.slo.windowMs,
            sli: rule.slo.sli,
            alerts: rule.slo.alerts,
            minEvents: rule.slo.minEvents,
            minCoverage: rule.slo.minCoverage,
            maxSeries: rule.slo.maxSeries,
            history: rule.slo.history,
            status: snap.slo ?? null,
          }
        : null,
  }
}

/** A rule-file `sli` block in the stored form, for comparing an imported SLO entry with a stored rule. */
function sliOf(v: unknown): unknown {
  if (!isObject(v)) return null
  const str = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : null)
  const kind = v.error_ratio !== undefined ? 'error_ratio' : v.good !== undefined ? 'good_total' : 'bad_total'
  return { kind, good: kind === 'good_total' ? str('good') : null, bad: kind === 'bad_total' ? str('bad') : null, total: kind === 'error_ratio' ? null : str('total'), errorRatio: kind === 'error_ratio' ? str('error_ratio') : null }
}

const ORDER: Record<string, number> = { ruler: 0, notifier: 1 }

/** One history from the ruler's transition logs (one per shard that ever held the monitor) and the notifier's log. */
export function mergeTimelines(parts: Timeline[]): Timeline {
  const entries: TimelineEntry[] = []
  const seen = new Set<string>()
  let dropped = 0
  for (const p of parts) {
    dropped += p.dropped
    for (const e of p.entries) {
      const key = JSON.stringify(e)
      if (seen.has(key)) continue
      seen.add(key)
      entries.push(e)
    }
  }
  entries.sort((a, b) => a.at - b.at || (ORDER[a.source] as number) - (ORDER[b.source] as number))
  return { entries, dropped }
}

/**
 * Give every alerting rule of a rule-file document a monitor block, so that rules saved
 * through the API have a history. A rule that already exists keeps who created it; it is
 * marked as edited only if something that changes its behaviour or text changed.
 */
export function adoptMonitors(file: unknown, existing: Map<string, MonitorRule>, by: string, now: number): void {
  const groups = isObject(file) && Array.isArray(file.groups) ? file.groups : []
  for (const g of groups) {
    if (!isObject(g) || typeof g.name !== 'string' || !Array.isArray(g.rules) || g.name === DEADMAN_GROUP) continue
    const groupLabels = isObject(g.labels) ? (g.labels as Record<string, string>) : {}
    for (const r of g.rules) {
      // An SLO entry has no expr (its SLI is the expression).
      if (!isObject(r) || typeof r.alert !== 'string' || (typeof r.expr !== 'string' && !isObject(r.slo))) continue
      const labels = { ...groupLabels, ...(isObject(r.labels) ? (r.labels as Record<string, string>) : {}) }
      if (Object.values(labels).some((v) => typeof v !== 'string')) continue
      const given = isObject(r.monitor) ? (r.monitor as Partial<MonitorMeta>) : null
      const id = typeof given?.id === 'string' ? given.id : derivedMonitorId(g.name, r.alert, labels)
      const old = existing.get(id)
      const sameForAndText =
        old !== undefined &&
        old.forMs === (typeof r.for === 'string' ? (parseDuration(r.for) ?? -1) : 0) &&
        JSON.stringify(old.annotations) === JSON.stringify(isObject(r.annotations) ? r.annotations : {})
      // An anomaly entry is the same rule when its expression, detector and every given parameter are.
      const a = isObject(r.anomaly) ? r.anomaly : null
      const sameAnomaly = (o: AnomalyRuleV2) =>
        a !== null && o.expr === r.expr && o.name === r.alert && o.anomaly.detector === (a.detector ?? o.anomaly.detector) &&
        Object.entries(isObject(a.params) ? a.params : {}).every(([k, v]) => o.anomaly.params[k] === v)
      // An SLO entry is the same rule when its SLI and objective are (a rule file written by the
      // ruler's export carries every other field too; a changed alert window is an edit).
      const so = isObject(r.slo) ? r.slo : null
      const sameSlo = (o: SloRuleV2) =>
        so !== null && o.name === r.alert && o.slo.objective === so.objective && JSON.stringify(o.slo.sli) === JSON.stringify(sliOf(so.sli)) && (so.alerts === undefined || JSON.stringify(o.slo.alerts.map((x) => [x.severity, x.burnRate])) === JSON.stringify((Array.isArray(so.alerts) ? so.alerts : []).map((x: Record<string, unknown>) => [x.severity, x.burn_rate])))
      const same = old !== undefined && sameForAndText && (old.kind === 'anomaly' ? sameAnomaly(old) : old.kind === 'slo' ? sameSlo(old) : a === null && so === null && old.key === ruleKey('alert', r.alert, r.expr as string, labels))
      r.monitor = {
        id,
        owner: given?.owner ?? old?.monitor?.owner ?? '',
        startInvestigation: given?.startInvestigation ?? old?.monitor?.startInvestigation ?? false,
        condition: given?.condition ?? old?.monitor?.condition ?? null,
        createdAt: old?.monitor?.createdAt ?? given?.createdAt ?? now,
        createdBy: old?.monitor?.createdBy ?? given?.createdBy ?? by,
        updatedAt: same ? (old.monitor?.updatedAt ?? now) : now,
        updatedBy: same ? (old.monitor?.updatedBy ?? by) : by,
      }
    }
  }
}
