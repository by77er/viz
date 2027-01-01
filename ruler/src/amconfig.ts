/**
 * Alertmanager's configuration model: validation of the notifier config document, the
 * routing tree, matchers, inhibition rules and silence matching. Pure; no storage.
 */
import type { NotificationTarget, WebhookFormat } from '../../contracts/control'
import { SHORTENED, webhookUrlProblem, type WebhookUrlProblem } from '../../contracts/webhook'
import { CONTROL_RECEIVER, RECEIVER_LABEL, type InhibitRuleInput, type NotifierConfigInput, type ReceiverSummary, type RouteInput, type SilenceInput, type SilenceMatcher, type ValidationError } from '../contracts-proposal/rules.v2'
import { DEADMAN_ALERT } from './rules'
import { formatDuration, LABEL_NAME_RE, labelValue, parseDuration, type Labels } from './util'

/** The shortest secret a webhook may have; `/openapi.json` says it too. */
export const MIN_SECRET_CHARS = 16

/** A name that nobody gives an alert: a matcher that lets it pass lets any name pass. */
const NO_ALERT = 'NobodyCallsAnAlertThis'

export interface Matcher {
  name: string
  value: string
  /** Anchored regex for `=~` / `!~`; null for equality. */
  re: RegExp | null
  /** False for the negated forms. */
  equal: boolean
}

export interface Route {
  /** Path of matcher sets and places in the list from the root, e.g. `{}/{team="db"}/1`. Groups are stored under it (`carried`). */
  key: string
  /** The same without the places, as far as it stays unique: what a receiver sees of it, `{}/{team="db"}`. */
  name: string
  /** It, or one that it is under, has a matcher on `alertname` that the watchdog's alert passes, and not whatever comes. */
  watchdog: boolean
  receiver: string
  /** Label names, or 'all' for Alertmanager's `group_by: ['...']`. */
  groupBy: string[] | 'all'
  matchers: Matcher[]
  continue: boolean
  groupWaitMs: number
  groupIntervalMs: number
  repeatIntervalMs: number
  routes: Route[]
}

export interface Integration {
  /** `webhook[0]`, `slack[0]`, ... */
  key: string
  kind: 'webhook' | 'slack'
  url: string
  /** What the rule for addresses (contracts/webhook.ts) has against `url`: only in a config stored before the rule. */
  problem: WebhookUrlProblem | null
  sendResolved: boolean
  maxAlerts: number
  channel: string | null
  /** Signs outbound requests (`signature.ts`). Never returned by any RPC. */
  secret: string | null
  /** Webhooks: the body (`payload.ts`). Slack: always its own. */
  format: WebhookFormat
}

export interface InhibitRule {
  source: Matcher[]
  target: Matcher[]
  equal: string[]
}

export interface Delivery {
  maxAttempts: number
  baseBackoffMs: number
  maxBackoffMs: number
  timeoutMs: number
}

export interface CompiledConfig {
  root: Route
  receivers: Map<string, Integration[]>
  inhibit: InhibitRule[]
  externalUrl: string
  delivery: Delivery
  maxGroupIntervalMs: number
}

const MAX_REGEX_LENGTH = 1024

/** Compile a fully anchored regex, as Prometheus and Alertmanager anchor theirs. */
export function anchored(pattern: string): RegExp {
  if (pattern.length > MAX_REGEX_LENGTH) throw new Error(`regex is longer than ${MAX_REGEX_LENGTH} characters`)
  return new RegExp(`^(?:${pattern})$`, 's')
}

export function matches(m: Matcher, labels: Labels): boolean {
  const v = labelValue(labels, m.name)
  const hit = m.re ? m.re.test(v) : v === m.value
  return hit === m.equal
}

export function matchesAll(ms: Matcher[], labels: Labels): boolean {
  for (const m of ms) if (!matches(m, labels)) return false
  return true
}

function matcherText(m: Matcher): string {
  return `${m.name}${m.re ? (m.equal ? '=~' : '!~') : m.equal ? '=' : '!='}${JSON.stringify(m.value)}`
}

const routeText = (r: Pick<Route, 'matchers'>): string => `{${r.matchers.map(matcherText).join(',')}}`

class Ctx {
  errors: ValidationError[] = []
  /**
   * `stored`: the config was accepted by a release with fewer rules. What later rules refuse in it
   * is not an error then, because that would take the whole config, and every notification, with it.
   */
  constructor(readonly stored = false) {}
  err(path: string, message: string, fix: string) {
    this.errors.push({ path, message, fix })
  }
  /** What an earlier release accepted: an error only in a config that is being saved. */
  late(path: string, message: string, fix: string) {
    if (!this.stored) this.err(path, message, fix)
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function compileMatchers(c: Ctx, path: string, eq: unknown, re: unknown, list?: unknown): Matcher[] {
  const out: Matcher[] = []
  const add = (name: string, value: unknown, isRegex: boolean, equal: boolean, p: string) => {
    if (!LABEL_NAME_RE.test(name)) return c.err(p, `"${name}" is not a valid label name`, 'Label names contain only letters, digits and underscores.')
    if (typeof value !== 'string') return c.err(p, 'matcher value must be a string', 'Quote the value.')
    let compiled: RegExp | null = null
    if (isRegex) {
      try {
        compiled = anchored(value)
      } catch (e) {
        return c.err(p, `invalid regex: ${e instanceof Error ? e.message : String(e)}`, 'Fix the regular expression; it is matched against the whole label value.')
      }
    }
    out.push({ name, value, re: compiled, equal })
  }
  if (eq !== undefined) {
    if (!isObject(eq)) c.err(`${path}`, 'match must be a map of label: value', 'Write match as { "severity": "page" }.')
    else for (const [k, v] of Object.entries(eq)) add(k, v, false, true, `${path}.${k}`)
  }
  if (re !== undefined) {
    if (!isObject(re)) c.err(`${path}_re`, 'match_re must be a map of label: regex', 'Write match_re as { "service": "api|web" }.')
    else for (const [k, v] of Object.entries(re)) add(k, v, true, true, `${path}_re.${k}`)
  }
  if (list !== undefined) {
    if (!Array.isArray(list)) c.err(`${path}ers`, 'matchers must be a list of strings', 'Write matchers as ["severity=\\"page\\""].')
    else {
      list.forEach((text: unknown, i: number) => {
        const m = typeof text === 'string' ? /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)\s*(.*?)\s*$/.exec(text) : null
        if (!m) return c.err(`${path}ers[${i}]`, 'not a matcher', 'Write name="value", name!="value", name=~"regex" or name!~"regex".')
        let value = m[3] as string
        if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
          try {
            value = JSON.parse(value) as string
          } catch {
            return c.err(`${path}ers[${i}]`, 'badly quoted matcher value', 'Use a double-quoted string.')
          }
        }
        const op = m[2] as string
        add(m[1] as string, value, op.endsWith('~'), !op.startsWith('!'), `${path}ers[${i}]`)
      })
    }
  }
  return out
}

function duration(c: Ctx, v: unknown, path: string, fallback: number, min: number): number {
  if (v === undefined) return fallback
  const ms = typeof v === 'string' ? parseDuration(v) : null
  if (ms === null) {
    c.err(path, `${JSON.stringify(v)} is not a duration`, 'Write a duration string such as "30s" or "5m".')
    return fallback
  }
  if (ms < min) {
    c.err(path, `must be at least ${min} ms`, 'Use a longer duration.')
    return fallback
  }
  return ms
}

/** Destinations of one receiver. Each of them is a row for every group that has something to say, and requests until it is accepted. */
export const MAX_DESTINATIONS = 16

/** A duration of `delivery`. Earlier releases had no upper bound: what they stored counts as the nearest value inside. */
function bounded(c: Ctx, v: unknown, path: string, fallback: number, min: number, max: number): number {
  const ms = duration(c, v, path, fallback, 1)
  if (ms < min || ms > max) c.late(path, `must be from ${formatDuration(min)} to ${formatDuration(max)}`, `Use e.g. "${formatDuration(fallback)}", or leave it out for that.`)
  return Math.min(max, Math.max(min, ms))
}

/**
 * The routes of one tree in another, by key: a route is the same one wherever it stands in its list,
 * as long as its matchers are the same and so is the route it is under. Where several have the same
 * matchers, the one that names the same receiver is taken first.
 */
export function carried(from: Route, to: Route): Map<string, string> {
  const out = new Map([[from.key, to.key]])
  const taken = new Set<Route>()
  const pairs: [Route, Route][] = []
  for (const same of [(a: Route, b: Route) => a.receiver === b.receiver, () => true]) {
    for (const a of from.routes) {
      const b = pairs.some(([x]) => x === a) ? undefined : to.routes.find((r) => !taken.has(r) && routeText(r) === routeText(a) && same(a, r))
      if (!b) continue
      taken.add(b)
      pairs.push([a, b])
    }
  }
  for (const [a, b] of pairs) for (const [x, y] of carried(a, b)) out.set(x, y)
  return out
}

const ROUTE_FIELDS = new Set(['receiver', 'group_by', 'match', 'match_re', 'matchers', 'continue', 'group_wait', 'group_interval', 'repeat_interval', 'routes'])

function compileRoute(c: Ctx, input: unknown, path: string, parent: Route | null, index: number, receivers: Set<string>, budget: { routes: number }): Route | null {
  if (!isObject(input)) {
    c.err(path, 'a route must be an object', 'Give the route a receiver and, for child routes, matchers.')
    return null
  }
  if (++budget.routes > 256) {
    c.err(path, 'more than 256 routes', 'Simplify the routing tree.')
    return null
  }
  const r = input as RouteInput & Record<string, unknown>
  for (const k of Object.keys(r)) if (!ROUTE_FIELDS.has(k)) c.err(`${path}.${k}`, `unknown field "${k}"`, `A route has: ${[...ROUTE_FIELDS].join(', ')}.`)
  const matchers = compileMatchers(c, `${path}.match`, r.match, r.match_re, r.matchers)
  if (!parent && matchers.length > 0) c.err(`${path}.match`, 'the root route cannot have matchers', 'The root route must match every alert; move the matchers to a child route.')
  let receiver = parent?.receiver ?? ''
  if (r.receiver !== undefined) {
    if (typeof r.receiver !== 'string' || !receivers.has(r.receiver)) c.err(`${path}.receiver`, `receiver ${JSON.stringify(r.receiver)} is not defined`, 'Add it under "receivers" or use an existing name.')
    else receiver = r.receiver
  } else if (!parent) {
    c.err(`${path}.receiver`, 'the root route needs a receiver', 'Name the default receiver.')
  }
  let groupBy: string[] | 'all' = parent?.groupBy ?? []
  if (r.group_by !== undefined) {
    if (!Array.isArray(r.group_by) || r.group_by.some((x) => typeof x !== 'string')) c.err(`${path}.group_by`, 'group_by must be a list of label names', 'Write e.g. ["alertname", "cluster"], or ["..."] to group by every label.')
    else if (r.group_by.includes('...')) {
      if (r.group_by.length > 1) c.err(`${path}.group_by`, '"..." cannot be combined with label names', 'Use ["..."] alone.')
      groupBy = 'all'
    } else {
      for (const n of r.group_by) if (!LABEL_NAME_RE.test(n)) c.err(`${path}.group_by`, `"${n}" is not a valid label name`, 'Label names contain only letters, digits and underscores.')
      groupBy = [...new Set(r.group_by)].sort()
    }
  }
  if (r.continue !== undefined && typeof r.continue !== 'boolean') c.err(`${path}.continue`, 'continue must be true or false', 'Use a boolean.')
  const set = routeText({ matchers })
  // Another route beside it may have the same matchers.
  const nth = parent?.routes.filter((x) => routeText(x) === set).length ?? 0
  const route: Route = {
    key: parent ? `${parent.key}/${set}/${index}` : '{}',
    name: parent ? `${parent.name}/${set}${nth > 0 ? `/${nth}` : ''}` : '{}',
    watchdog: (parent?.watchdog ?? false) || matchers.some((m) => m.name === 'alertname' && m.equal && matches(m, { alertname: DEADMAN_ALERT }) && !matches(m, { alertname: NO_ALERT })),
    receiver,
    groupBy,
    matchers,
    continue: r.continue === true,
    groupWaitMs: duration(c, r.group_wait, `${path}.group_wait`, parent?.groupWaitMs ?? 30_000, 0),
    groupIntervalMs: duration(c, r.group_interval, `${path}.group_interval`, parent?.groupIntervalMs ?? 5 * 60_000, 1000),
    repeatIntervalMs: duration(c, r.repeat_interval, `${path}.repeat_interval`, parent?.repeatIntervalMs ?? 4 * 3_600_000, 1000),
    routes: [],
  }
  if (r.routes !== undefined) {
    if (!Array.isArray(r.routes)) c.err(`${path}.routes`, 'routes must be a list', 'List the child routes.')
    else {
      r.routes.forEach((child: unknown, i: number) => {
        const cr = compileRoute(c, child, `${path}.routes[${i}]`, route, i, receivers, budget)
        if (cr) route.routes.push(cr)
      })
    }
  }
  return route
}

/** The fields of a part of a config, each with the type of its value (`typeof`). */
type Fields = Readonly<Record<string, string>>
const WEBHOOK_FIELDS: Fields = { url: 'string', send_resolved: 'boolean', max_alerts: 'number', format: 'string', secret: 'string' }
const SLACK_FIELDS: Fields = { api_url: 'string', channel: 'string', send_resolved: 'boolean' }
const INHIBIT_FIELDS: Fields = { source_match: 'object', source_match_re: 'object', source_matchers: 'object', target_match: 'object', target_match_re: 'object', target_matchers: 'object', equal: 'object' }
const DELIVERY_FIELDS: Fields = { max_attempts: 'number', base_backoff: 'string', max_backoff: 'string', timeout: 'string' }

/** Every field of a part is one viz uses. Alertmanager has more (`http_config`): silence about them would say that they work. */
function onlyKnown(c: Ctx, o: Record<string, unknown>, fields: Fields, path: string) {
  for (const k of Object.keys(o)) if (!Object.hasOwn(fields, k)) c.late(`${path}.${k}`, `viz does not use "${k}"`, `Remove it. Supported: ${Object.keys(fields).join(', ')}.`)
}

/** An address under the one rule for them (contracts/webhook.ts). A stored one the rule refuses keeps its place, with the problem. */
function address(c: Ctx, v: unknown, path: string): { url: string; problem: WebhookUrlProblem | null } {
  const problem = webhookUrlProblem(v)
  if (problem) c.late(path, problem.message, problem.shown ? `${problem.fix} ${problem.shown}` : problem.fix)
  return { url: typeof v === 'string' ? v : '', problem }
}

/** Why nothing is sent to this destination, as the reason of a notification that failed; null when it is sent to. */
export function unsendable(i: Integration): string | null {
  return i.problem && i.problem.kind !== 'unsafe' ? `the address ${i.problem.message}; give this receiver another one` : null
}

/** The receiver standing for control's destination (contracts/rules.ts `CONTROL_RECEIVER`): one webhook, or none. */
export function controlIntegrations(target: NotificationTarget | null): Integration[] {
  if (!target) return []
  return [{ key: 'webhook[0]', kind: 'webhook', url: target.url, problem: webhookUrlProblem(target.url), sendResolved: target.sendResolved, maxAlerts: 0, channel: null, secret: target.secret, format: target.format === 'json' ? 'json' : 'alertmanager' }]
}

/**
 * Compile the tenant's notifier config, with the destination set in control
 * (`control`, contracts/control.ts) added as the receiver `CONTROL_RECEIVER`. No own config:
 * the whole config is one route to `CONTROL_RECEIVER`, grouped by `alertname`, with Alertmanager's default
 * timers, or nothing at all when control has no destination either (`null`). `own` is what is
 * stored, so it is held to the rules it was saved under (`Ctx.stored`).
 */
export function effectiveConfig(own: unknown | null, control: NotificationTarget | null): CompiledConfig | null {
  if (own === null || own === undefined) {
    if (!control) return null
    const compiled = compileConfig({ route: { receiver: CONTROL_RECEIVER, group_by: ['alertname'] }, receivers: [] }, control)
    return compiled.ok ? compiled.config : null
  }
  const compiled = compileConfig(own, control, true)
  return compiled.ok ? compiled.config : null
}

export function compileConfig(input: unknown, control: NotificationTarget | null = null, stored = false): { ok: true; config: CompiledConfig } | { ok: false; errors: ValidationError[] } {
  const c = new Ctx(stored)
  if (!isObject(input)) return { ok: false, errors: [{ path: '', message: 'config must be an object', fix: 'Send { "route": {...}, "receivers": [...] }.' }] }
  const doc = input as unknown as NotifierConfigInput & Record<string, unknown>
  for (const k of Object.keys(doc)) {
    if (!['route', 'receivers', 'inhibit_rules', 'external_url', 'delivery'].includes(k)) c.err(k, `unknown field "${k}"`, 'Supported: route, receivers, inhibit_rules, external_url, delivery.')
  }
  const receivers = new Map<string, Integration[]>()
  if (!Array.isArray(doc.receivers)) c.err('receivers', 'receivers must be a list', `List the receivers; a route may also name "${CONTROL_RECEIVER}", the webhook set in the control plane's notification settings.`)
  else if (doc.receivers.length > 64) c.err('receivers', 'more than 64 receivers', 'Remove unused receivers.')
  else {
    doc.receivers.forEach((r: unknown, i: number) => {
      const p = `receivers[${i}]`
      if (!isObject(r) || typeof r.name !== 'string' || r.name === '') return c.err(`${p}.name`, 'receiver name is required', 'Name the receiver.')
      if (r.name === CONTROL_RECEIVER) return c.err(`${p}.name`, `"${CONTROL_RECEIVER}" is reserved: it is the webhook set in the control plane's notification settings`, `Choose another name, or route to "${CONTROL_RECEIVER}" without defining it.`)
      if (receivers.has(r.name)) return c.err(`${p}.name`, `receiver "${r.name}" is defined twice`, 'Receiver names must be unique.')
      for (const k of Object.keys(r)) if (!['name', 'webhook_configs', 'slack_configs'].includes(k)) c.err(`${p}.${k}`, `unsupported receiver field "${k}"`, 'Supported integrations: webhook_configs, slack_configs.')
      const list: Integration[] = []
      const each = (v: unknown, field: string, fn: (cfg: Record<string, unknown>, path: string, idx: number) => void) => {
        if (v === undefined) return
        if (!Array.isArray(v)) return c.err(`${p}.${field}`, `${field} must be a list`, 'Wrap the config in a list.')
        v.forEach((cfg: unknown, j: number) => (isObject(cfg) ? fn(cfg, `${p}.${field}[${j}]`, j) : c.err(`${p}.${field}[${j}]`, 'must be an object', 'Give the integration its settings.')))
      }
      each(r.webhook_configs, 'webhook_configs', ({ has_secret: _shown, ...cfg }, path, j) => {
        onlyKnown(c, cfg, WEBHOOK_FIELDS, path)
        const max = cfg.max_alerts === undefined ? 0 : cfg.max_alerts
        if (typeof max !== 'number' || !Number.isInteger(max) || max < 0) c.err(`${path}.max_alerts`, 'max_alerts must be a non-negative integer', 'Use 0 for no limit.')
        if (cfg.secret !== undefined && (typeof cfg.secret !== 'string' || cfg.secret.length > 512)) c.err(`${path}.secret`, 'secret must be a string of at most 512 characters', 'Give the shared secret the receiver verifies the signature with.')
        else if (typeof cfg.secret === 'string' && cfg.secret !== '' && cfg.secret.length < MIN_SECRET_CHARS) c.err(`${path}.secret`, `secret is shorter than ${MIN_SECRET_CHARS} characters`, `Use a random secret of at least ${MIN_SECRET_CHARS} characters.`)
        if (cfg.send_resolved !== undefined && typeof cfg.send_resolved !== 'boolean') c.late(`${path}.send_resolved`, 'send_resolved must be true or false', 'Leave it out for true.')
        if (cfg.format !== undefined && cfg.format !== 'alertmanager' && cfg.format !== 'json') c.err(`${path}.format`, 'format must be "alertmanager" or "json"', '"alertmanager" sends Alertmanager\'s webhook JSON (version 4); "json" sends viz.notification/v1.')
        list.push({ key: `webhook[${j}]`, kind: 'webhook', ...address(c, cfg.url, `${path}.url`), sendResolved: cfg.send_resolved !== false, maxAlerts: typeof max === 'number' ? max : 0, channel: null, secret: typeof cfg.secret === 'string' && cfg.secret !== '' ? cfg.secret : null, format: cfg.format === 'json' ? 'json' : 'alertmanager' })
      })
      each(r.slack_configs, 'slack_configs', (cfg, path, j) => {
        onlyKnown(c, cfg, SLACK_FIELDS, path)
        if (cfg.send_resolved !== undefined && typeof cfg.send_resolved !== 'boolean') c.late(`${path}.send_resolved`, 'send_resolved must be true or false', 'Leave it out for false.')
        if (cfg.channel !== undefined && typeof cfg.channel !== 'string') c.late(`${path}.channel`, 'channel must be a string', 'Write e.g. "#alerts", or leave it out for the address\'s own channel.')
        list.push({ key: `slack[${j}]`, kind: 'slack', ...address(c, cfg.api_url, `${path}.api_url`), sendResolved: cfg.send_resolved === true, maxAlerts: 0, channel: typeof cfg.channel === 'string' ? cfg.channel : null, secret: null, format: 'alertmanager' })
      })
      if (list.length > MAX_DESTINATIONS) c.late(p, `receiver "${r.name}" has ${list.length} destinations; the limit is ${MAX_DESTINATIONS}`, 'Send to one address that passes it on, or split the receiver and route to both parts with "continue": true.')
      receivers.set(r.name, list)
    })
  }
  // Always present, after the tenant's own: the default destination set in the control plane (no integration when none is set).
  receivers.set(CONTROL_RECEIVER, controlIntegrations(control))
  const root = compileRoute(c, doc.route, 'route', null, 0, new Set(receivers.keys()), { routes: 0 })
  const inhibit: InhibitRule[] = []
  if (doc.inhibit_rules !== undefined) {
    if (!Array.isArray(doc.inhibit_rules) || doc.inhibit_rules.length > 64) c.err('inhibit_rules', 'inhibit_rules must be a list of at most 64 rules', 'List the inhibition rules.')
    else {
      ;(doc.inhibit_rules as unknown[]).forEach((raw, i) => {
        const p = `inhibit_rules[${i}]`
        const r = raw as InhibitRuleInput
        if (!isObject(r)) return c.err(p, 'an inhibit rule must be an object', 'Give source_match, target_match and equal.')
        onlyKnown(c, r, INHIBIT_FIELDS, p)
        const source = compileMatchers(c, `${p}.source_match`, r.source_match, r.source_match_re, r.source_matchers)
        const target = compileMatchers(c, `${p}.target_match`, r.target_match, r.target_match_re, r.target_matchers)
        if (source.length === 0) c.err(`${p}.source_match`, 'an inhibit rule needs source matchers', 'Say which alerts inhibit.')
        if (target.length === 0) c.err(`${p}.target_match`, 'an inhibit rule needs target matchers', 'Say which alerts are inhibited.')
        const equal = r.equal === undefined ? [] : r.equal
        if (!Array.isArray(equal) || equal.some((x) => typeof x !== 'string' || !LABEL_NAME_RE.test(x))) return c.err(`${p}.equal`, 'equal must be a list of label names', 'Write e.g. ["cluster"].')
        inhibit.push({ source, target, equal })
      })
    }
  }
  if (doc.delivery !== undefined && !isObject(doc.delivery)) c.late('delivery', 'delivery must be an object', 'Give max_attempts, base_backoff, max_backoff or timeout, or leave it out.')
  const d = isObject(doc.delivery) ? doc.delivery : {}
  onlyKnown(c, d, DELIVERY_FIELDS, 'delivery')
  const maxAttempts = d.max_attempts === undefined ? 8 : d.max_attempts
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50) c.err('delivery.max_attempts', 'max_attempts must be an integer from 1 to 50', 'Use e.g. 8.')
  const baseBackoffMs = bounded(c, d.base_backoff, 'delivery.base_backoff', 1000, 1000, 3_600_000)
  const delivery: Delivery = {
    maxAttempts: typeof maxAttempts === 'number' ? maxAttempts : 8,
    baseBackoffMs,
    maxBackoffMs: bounded(c, d.max_backoff, 'delivery.max_backoff', Math.max(baseBackoffMs, 5 * 60_000), baseBackoffMs, 3_600_000),
    timeoutMs: bounded(c, d.timeout, 'delivery.timeout', 10_000, 100, 30_000),
  }
  if (doc.external_url !== undefined && typeof doc.external_url !== 'string') c.err('external_url', 'external_url must be a string', 'Give the URL of the alerting UI.')
  if (c.errors.length > 0 || !root) return { ok: false, errors: c.errors }
  let maxGroupIntervalMs = 0
  const visit = (r: Route) => {
    maxGroupIntervalMs = Math.max(maxGroupIntervalMs, r.groupIntervalMs)
    r.routes.forEach(visit)
  }
  visit(root)
  // A rule can name its receiver directly with the `viz_receiver` label (a monitor's
  // "notify"). Those alerts are routed here, ahead of the tree, with the root's grouping
  // and timing. Alerts without the label never match, so the tree behaves as written.
  const direct: Route[] = [...receivers.keys()].map((name) => ({
    key: `{}/{${RECEIVER_LABEL}=${JSON.stringify(name)}}/viz`,
    name: `{}/{${RECEIVER_LABEL}=${JSON.stringify(name)}}/viz`,
    watchdog: false,
    receiver: name,
    groupBy: root.groupBy,
    matchers: [{ name: RECEIVER_LABEL, value: name, re: null, equal: true }],
    continue: false,
    groupWaitMs: root.groupWaitMs,
    groupIntervalMs: root.groupIntervalMs,
    repeatIntervalMs: root.repeatIntervalMs,
    routes: [],
  }))
  root.routes = [...direct, ...root.routes]
  return { ok: true, config: { root, receivers, inhibit, externalUrl: typeof doc.external_url === 'string' ? doc.external_url : '', delivery, maxGroupIntervalMs } }
}

/**
 * The routes an alert is delivered through (alertmanager/dispatch/route.go `Match`):
 * depth first; the first matching child wins unless it says `continue`; a route with no
 * matching child handles the alert itself.
 */
export function matchRoutes(route: Route, labels: Labels): Route[] {
  if (!matchesAll(route.matchers, labels)) return []
  const all: Route[] = []
  for (const child of route.routes) {
    const m = matchRoutes(child, labels)
    for (const r of m) all.push(r)
    if (m.length > 0 && !child.continue) break
  }
  if (all.length === 0) all.push(route)
  return all
}

/** Whether an alert that has `labels` and others that are not known may take other routes than `matchRoutes` gives for `labels`. */
export function mayTakeOthers(route: Route, labels: Labels): boolean {
  for (const child of route.routes) {
    const known = child.matchers.filter((m) => m.name in labels)
    // Not a label that alerts get from the series: a monitor that names its receiver has it itself.
    if (!matchesAll(known, labels) || child.matchers.some((m) => m.name === RECEIVER_LABEL && !(m.name in labels))) continue
    if (known.length < child.matchers.length || mayTakeOthers(child, labels)) return true
    if (!child.continue) return false
  }
  return false
}

/** The labels a route groups an alert by: only those the alert actually has. */
export function groupLabels(route: Route, labels: Labels): Labels {
  const out: Labels = {}
  const names = route.groupBy === 'all' ? Object.keys(labels).sort() : route.groupBy
  for (const n of names) {
    const v = labelValue(labels, n)
    if (v !== '') out[n] = v
  }
  return out
}

const labelSet = (group: Labels): string => `{${Object.keys(group).sort().map((n) => `${n}=${JSON.stringify(group[n])}`).join(',')}}`

/** Under which a group is stored: `<route key>:{a="b",c="d"}`. */
export function groupKey(route: Route, group: Labels): string {
  return `${route.key}:${labelSet(group)}`
}

/** What a receiver is told as `groupKey`, in Alertmanager's shape. It stays the same when other routes come or go. */
export function groupName(route: Route, group: Labels): string {
  return `${route.name}:${labelSet(group)}`
}

/** An alert that may inhibit others: it fires from `from` on, and no more at `until`. */
export interface InhibitSource {
  fingerprint: string
  labels: Labels
  from: number
  until: number
}

/**
 * Which of `sources` (the firing alerts) inhibits a target, or null: one question, asked for many targets.
 * alertmanager/inhibit/inhibit.go: a source inhibits when the rule's source matchers match
 * it, the target matchers match the target, and both carry the same value for every
 * `equal` label (a label missing on both counts as equal). An alert that matches both
 * sides of a rule cannot be inhibited by a source that also matches both sides, which
 * stops an alert from inhibiting itself.
 *
 * The sources are gone over once for each rule, when it is first needed, and a target's rules once;
 * after that an answer is a search in a sorted list, whatever the time that is asked for. So many
 * targets, each asked about at a time of its own, cost the number of alerts, not its square.
 */
export function inhibitors(rules: InhibitRule[], sources: () => Iterable<InhibitSource>): (target: Labels, at: number) => string | null {
  /** Who inhibits when, in order and without overlap. */
  type Spans = { from: number; until: number; by: string }[]
  /** By the values of the `equal` labels: all sources there are, and those that are not targets too. */
  type Index = { any: Map<string, Spans>; only: Map<string, Spans> }
  const indexes = new Map<InhibitRule, Index>()
  let list: InhibitSource[] | null = null
  const equal = (rule: InhibitRule, labels: Labels): string => JSON.stringify(rule.equal.map((n) => labelValue(labels, n)))
  /** `s` comes after all that are there; what it adds is the time they do not cover. */
  const add = (index: Map<string, Spans>, key: string, s: InhibitSource): void => {
    const spans = index.get(key) ?? []
    if (spans.length === 0) index.set(key, spans)
    const from = Math.max(s.from, spans.at(-1)?.until ?? -Infinity)
    if (s.until > from) spans.push({ from, until: s.until, by: s.fingerprint })
  }
  const indexOf = (rule: InhibitRule): Index => {
    let index = indexes.get(rule)
    if (index) return index
    indexes.set(rule, (index = { any: new Map(), only: new Map() }))
    list ??= [...sources()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
    for (const s of list) {
      if (!matchesAll(rule.source, s.labels)) continue
      const key = equal(rule, s.labels)
      add(index.any, key, s)
      if (!matchesAll(rule.target, s.labels)) add(index.only, key, s)
    }
    return index
  }
  const spansAt = (spans: Spans, at: number): string | null => {
    let [lo, hi] = [0, spans.length]
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((spans[mid] as Spans[number]).until > at) hi = mid
      else lo = mid + 1
    }
    const span = spans[lo]
    return span && span.from <= at ? span.by : null
  }
  const known = new Map<Labels, Spans[]>()
  const spansFor = (target: Labels): Spans[] => {
    const out: Spans[] = []
    for (const rule of rules) {
      if (!matchesAll(rule.target, target)) continue
      const { any, only } = indexOf(rule)
      const spans = (matchesAll(rule.source, target) ? only : any).get(equal(rule, target))
      if (spans) out.push(spans)
    }
    known.set(target, out)
    return out
  }
  return (target, at) => {
    for (const spans of known.get(target) ?? spansFor(target)) {
      const by = spansAt(spans, at)
      if (by !== null) return by
    }
    return null
  }
}

/** The same question for one target and sources that all fire. */
export function inhibitedBy(rules: InhibitRule[], target: Labels, sources: Iterable<{ fingerprint: string; labels: Labels }>): string | null {
  return inhibitors(rules, () => [...sources].map((s) => ({ ...s, from: 0, until: Infinity })))(target, 0)
}

export interface CompiledSilence {
  id: string
  matchers: Matcher[]
  startsAt: number
  endsAt: number
}

export function compileSilenceMatchers(ms: SilenceMatcher[]): Matcher[] {
  return ms.map((m) => ({ name: m.name, value: m.value, re: m.isRegex ? anchored(m.value) : null, equal: m.isEqual !== false }))
}

export function validateSilence(input: unknown, now: number): ValidationError[] {
  const c = new Ctx()
  if (!isObject(input)) return [{ path: '', message: 'a silence must be an object', fix: 'Send matchers, startsAt, endsAt, createdBy and comment.' }]
  const s = input as unknown as SilenceInput
  if (!Array.isArray(s.matchers) || s.matchers.length === 0) c.err('matchers', 'a silence needs at least one matcher', 'Add a matcher such as { "name": "alertname", "value": "X", "isRegex": false }.')
  else if (s.matchers.length > 32) c.err('matchers', 'more than 32 matchers', 'Remove matchers.')
  else {
    let matchesEmpty = true
    s.matchers.forEach((m, i) => {
      const p = `matchers[${i}]`
      if (!isObject(m) || typeof m.name !== 'string' || !LABEL_NAME_RE.test(m.name)) return c.err(`${p}.name`, 'matcher name must be a label name', 'Label names contain only letters, digits and underscores.')
      if (typeof m.value !== 'string') return c.err(`${p}.value`, 'matcher value must be a string', 'Quote the value.')
      if (typeof m.isRegex !== 'boolean') return c.err(`${p}.isRegex`, 'isRegex must be true or false', 'Say whether the value is a regular expression.')
      try {
        const [compiled] = compileSilenceMatchers([m])
        if (compiled && !matches(compiled, {})) matchesEmpty = false
      } catch (e) {
        c.err(`${p}.value`, `invalid regex: ${e instanceof Error ? e.message : String(e)}`, 'Fix the regular expression.')
      }
    })
    if (matchesEmpty && c.errors.length === 0) c.err('matchers', 'the matchers would match alerts with no labels at all', 'Add a matcher that requires a non-empty label value.')
  }
  if (!Number.isFinite(s.startsAt) || !Number.isFinite(s.endsAt)) c.err('endsAt', 'startsAt and endsAt must be Unix milliseconds', 'Give both times as numbers.')
  else {
    if (s.endsAt <= s.startsAt) c.err('endsAt', 'endsAt must be after startsAt', 'Extend the silence.')
    if (s.endsAt <= now) c.err('endsAt', 'the silence has already ended', 'Choose an end time in the future.')
  }
  if (typeof s.createdBy !== 'string' || s.createdBy === '' || s.createdBy.length > 256) c.err('createdBy', 'createdBy is required (at most 256 characters)', 'Say who is creating the silence.')
  if (typeof s.comment !== 'string' || s.comment === '' || s.comment.length > 4096) c.err('comment', 'comment is required (at most 4096 characters)', 'Say why the alerts are silenced.')
  return c.errors
}

/** Ids of the silences muting `labels` at time `at`. */
export function silencedBy(silences: Iterable<CompiledSilence>, labels: Labels, at: number): string[] {
  const out: string[] = []
  for (const s of silences) if (s.startsAt <= at && at < s.endsAt && matchesAll(s.matchers, labels)) out.push(s.id)
  return out
}

/** What is wrong with an address that could not be saved today, and whether it is still sent to. */
function addressProblem(i: Integration): string | null {
  if (!i.problem) return null
  return `the address ${i.problem.message}. ${unsendable(i) ? 'Nothing can arrive there, so every notification for it fails' : 'It is still used, but no change of the notifier config can be saved until it is replaced'}`
}

/** Who a receiver is and how it notifies, with nothing secret in it. */
export function receiverSummary(config: CompiledConfig, name: string): ReceiverSummary {
  return { name, integrations: (config.receivers.get(name) ?? []).map((i) => ({ kind: i.kind, channel: i.channel, signed: i.secret !== null, problem: addressProblem(i) })) }
}

type RawReceiver = { name?: unknown; webhook_configs?: unknown; slack_configs?: unknown }
const configs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : [])
const receiversOf = (config: unknown): RawReceiver[] => (isObject(config) && Array.isArray(config.receivers) ? config.receivers.filter(isObject) : [])

/** Every address in a config, as often as it stands there. */
export function addressesOf(config: unknown): string[] {
  return receiversOf(config)
    .flatMap((r) => [...configs(r.webhook_configs).map((w) => w.url), ...configs(r.slack_configs).map((s) => s.api_url)])
    .filter((v) => typeof v === 'string')
}

/** The mark of each address (`WebhookConfig.url`): the notifier makes and keeps them. */
export type Marks = ReadonlyMap<string, string>

/**
 * An address as it may be shown: where it points, and its mark if it has one. The rest can be the
 * credential. It is made so that whatever a tool does to it (encodes or loses the ellipsis, drops the
 * fragment) is refused as an address, and that it ends as an earlier release knows a shown one.
 */
export function shownAddress(url: string, marks: Marks): string {
  const mark = marks.get(url)
  return `${URL.canParse(url) ? `${new URL(url).origin}/` : ''}${SHORTENED}${mark === undefined ? '' : `#${mark}${SHORTENED}`}`
}

/** `o` with only what `fields` lists of it, each as its type. The rest is not used and may be anything, a credential too, so it is only named. */
function known(o: Record<string, unknown>, fields: Fields): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.hasOwn(fields, k) && typeof v === fields[k] ? v : SHORTENED]))
}

/** The stored config as it may be shown: a webhook's secret becomes `has_secret`, an address its shown form. */
export function redactConfig(stored: unknown, marks: Marks): unknown {
  if (!isObject(stored)) return stored
  const out = JSON.parse(JSON.stringify(stored)) as Record<string, unknown>
  for (const r of receiversOf(out)) {
    if (r.webhook_configs !== undefined) {
      r.webhook_configs = configs(r.webhook_configs).map(({ secret, ...w }) => ({ ...known(w, WEBHOOK_FIELDS), url: shownAddress(String(w.url), marks), has_secret: typeof secret === 'string' && secret !== '' }))
    }
    if (r.slack_configs !== undefined) r.slack_configs = configs(r.slack_configs).map((s) => ({ ...known(s, SLACK_FIELDS), api_url: shownAddress(String(s.api_url), marks) }))
  }
  if (Array.isArray(out.inhibit_rules)) out.inhibit_rules = configs(out.inhibit_rules).map((r) => known(r, INHIBIT_FIELDS))
  if (out.delivery !== undefined) out.delivery = isObject(out.delivery) ? known(out.delivery, DELIVERY_FIELDS) : SHORTENED
  return out
}

/**
 * A config about to be saved, completed from the stored one. An address in its shown form stands
 * for the stored one, wherever in the config it has moved to and whatever its receiver is called
 * now; one that stands for none stays as it is, and is refused (contracts/webhook.ts).
 *
 * A webhook without a `secret` field keeps the secret that its receiver has for its address, or, if
 * its receiver has none, the one stored with the address: an address in its shown form brings it
 * along, and so does one with `has_secret: true`. `secret: ""` removes it. Nothing is guessed: when
 * several secrets are stored for the address and nothing says which one is meant, or `has_secret` is
 * not what is stored, that is an error. A receiver that checks signatures would refuse every
 * notification signed with another secret, or with none.
 */
export function keepSecrets(incoming: unknown, stored: unknown, marks: Marks): { config: unknown; errors: ValidationError[] } {
  const c = new Ctx()
  if (!isObject(incoming)) return { config: incoming, errors: [] }
  const out = JSON.parse(JSON.stringify(incoming)) as Record<string, unknown>
  const full = new Map(addressesOf(stored).map((url) => [shownAddress(url, marks), url]))
  /** What tells two entries of one address apart, besides the secret. */
  const like = (w: Record<string, unknown>) => JSON.stringify([w.format, w.send_resolved, w.max_alerts])
  const held = receiversOf(stored).flatMap((r) => configs(r.webhook_configs).map((w) => ({ receiver: r.name, url: w.url, like: like(w), secret: typeof w.secret === 'string' ? w.secret : '' })))
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  list(out.receivers).forEach((r, i) => {
    if (!isObject(r)) return
    for (const s of configs(r.slack_configs)) s.api_url = full.get(s.api_url as string) ?? s.api_url
    const hooks = list(r.webhook_configs).map((w, j) => (isObject(w) ? { w, says: w.has_secret, shown: full.get(w.url as string), path: `receivers[${i}].webhook_configs[${j}]` } : null)).filter((h) => h !== null)
    for (const { w, shown } of hooks) {
      delete w.has_secret
      if (shown !== undefined) w.url = shown
    }
    for (const { w, says, shown, path } of hooks) {
      if (says !== undefined && typeof says !== 'boolean') c.err(`${path}.has_secret`, 'has_secret must be true or false', 'Take it out: it is what a read shows.')
      if (w.secret === '') delete w.secret
      else if (w.secret === undefined) {
        const all = held.filter((h) => h.url === w.url)
        const own = all.filter((h) => h.receiver === r.name)
        // An address written out in full in another receiver is a new destination, unless it says that there is a secret for it.
        const known = own.length > 0 || shown !== undefined || says === true ? all : []
        const fit = typeof says === 'boolean' ? known.filter((h) => says === (h.secret !== '')) : known
        // Of something that is no address, it is enough to say that.
        if (webhookUrlProblem(w.url) && all.length === 0) continue
        if (fit.length === 0 && says === true) c.err(`${path}.has_secret`, 'has_secret is true, but no secret is stored for this address', 'Send the secret, or take has_secret out if the messages are not to be signed.')
        else if (fit.length === 0 && known.length > 0) c.err(`${path}.has_secret`, 'has_secret is false, but a secret is stored for this address', 'Send "secret": "" if the messages are not to be signed any more, or take has_secret out to keep the secret.')
        const here = hooks.filter((h) => h.w.url === w.url)
        const asBefore = JSON.stringify(here.map((h) => like(h.w))) === JSON.stringify(own.map((h) => h.like))
        const its = fit.filter((h) => (asBefore ? own[here.findIndex((x) => x.w === w)] === h : own.includes(h)))
        const secrets = [...new Set((its.length > 0 ? its : fit).map((h) => h.secret))]
        if (secrets.length > 1) c.err(`${path}.secret`, 'several secrets are stored for this address, and nothing says which one this entry signs with', 'Send the secret itself.')
        else if (secrets[0]) w.secret = secrets[0]
      }
    }
  })
  return { config: out, errors: c.errors }
}
