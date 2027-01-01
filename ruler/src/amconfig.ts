/**
 * Alertmanager's configuration model: validation of the notifier config document, the
 * routing tree, matchers, inhibition rules and silence matching. Pure; no storage.
 */
import type { NotificationTarget, WebhookFormat } from '../../contracts/control'
import { Expression } from '../../contracts/regex'
import { SHORTENED, webhookUrlProblem, type WebhookUrlProblem } from '../../contracts/webhook'
import { CONTROL_RECEIVER, RECEIVER_LABEL, type InhibitRuleInput, type NotAsked, type NotifierConfigInput, type ReceiverSummary, type RouteInput, type SilenceInput, type SilenceMatcher, type ValidationError } from '../contracts-proposal/rules.v2'
import { MAX_ALERT_COST, NONE, Patterns, unasked, type Library, type Pattern } from './matching'
import { DEADMAN_ALERT } from './rules'
import { formatDuration, LABEL_NAME_RE, labelValue, parseDuration, type Labels } from './util'

/** The shortest secret a webhook may have; `/openapi.json` says it too. */
export const MIN_SECRET_CHARS = 16

/** A name that nobody gives an alert: a matcher that lets it pass lets any name pass. */
const NO_ALERT = 'NobodyCallsAnAlertThis'

export interface Matcher {
  name: string
  value: string
  /** For `=~` and `!~`; null for equality. */
  re: Pattern | null
  /** False for the negated forms. */
  equal: boolean
}

/** Names of labels, in order and each once. */
export interface Names {
  list: readonly string[]
  set: ReadonlySet<string>
}
const namesOf = (names: string[]): Names => {
  const set = new Set(names)
  return { list: [...set].sort(), set }
}
const NO_NAMES = namesOf([])

/** The labels with one of these names that are not empty, in the order of their names. It costs as much as the shorter of the two is long. */
function picked(names: Names, labels: Labels): [string, string][] {
  const own = Object.keys(labels)
  const both = own.length < names.list.length ? own.filter((n) => names.set.has(n)).sort() : names.list
  return both.map((n): [string, string] => [n, labelValue(labels, n)]).filter(([, v]) => v !== '')
}

export interface Route {
  /** Path of matcher sets and places in the list from the root, e.g. `{}/{team="db"}/1`. Groups are stored under it (`carried`). */
  key: string
  /** The same without the places, as far as it stays unique: what a receiver sees of it, `{}/{team="db"}`. */
  name: string
  /** It, or one that it is under, has a matcher on `alertname` that the watchdog's alert passes, or may pass, and not whatever comes. */
  watchdog: boolean
  receiver: string
  /** Label names, or 'all' for Alertmanager's `group_by: ['...']`. */
  groupBy: Names | 'all'
  /** It, or one that it is under, asks by an expression that cannot be read. It takes what may be others' alerts, so it has one group and not one for each of them. */
  unread: boolean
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
  equal: Names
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
  /** The regular expressions of its matchers, each with where it stands. */
  patterns: { path: string; re: Pattern }[]
  answers: Answers
}

/**
 * Whether a matcher, or all of several, hold for an alert. `unread`: nobody knows, because an expression
 * cannot be read. `unasked`: nobody knows, because the value of the label is too long (`matching.ts`).
 */
type Held = 'yes' | 'no' | 'unread' | 'unasked'

/** `left`: the labels that no expression is asked about. */
function holds(m: Matcher, labels: Labels, left: ReadonlySet<string>): Held {
  const v = labelValue(labels, m.name)
  if (!m.re) return (v === m.value) === m.equal ? 'yes' : 'no'
  if (m.re.problem !== null) return 'unread'
  if (left.has(m.name)) return 'unasked'
  return m.re.test(v) === m.equal ? 'yes' : 'no'
}

/** One that does not hold decides it, whatever is known of the others; and one that was not asked before one that cannot be read. */
export function holdAll(ms: Matcher[], labels: Labels, left: ReadonlySet<string> = NONE): Held {
  // The plain ones first: they cost nothing.
  for (const m of ms) if (!m.re && holds(m, labels, left) === 'no') return 'no'
  let all: Held = 'yes'
  for (const m of ms) {
    if (!m.re) continue
    const one = holds(m, labels, left)
    if (one === 'no') return 'no'
    if (one === 'unasked' || all === 'yes') all = one
  }
  return all
}

function matcherText(m: Matcher): string {
  return `${m.name}${m.re ? (m.equal ? '=~' : '!~') : m.equal ? '=' : '!='}${JSON.stringify(m.value)}`
}

const texts = new WeakMap<Matcher[], string>()
function routeText({ matchers }: Pick<Route, 'matchers'>): string {
  let text = texts.get(matchers)
  if (text === undefined) texts.set(matchers, (text = `{${matchers.map(matcherText).join(',')}}`))
  return text
}

/** Of what is wrong, so much is listed. */
const MAX_ERRORS = 50
/** What is wrong, and how much more: `Infinity` when nobody looked any further. */
export function listed(errors: ValidationError[], more = 0): ValidationError[] {
  const left = more + errors.length - MAX_ERRORS
  return left <= 0 ? errors : [...errors.slice(0, MAX_ERRORS), { path: '', message: left === Infinity ? 'and perhaps more: the rest was not read' : `and ${left} more`, fix: 'Correct these first.' }]
}
/** The matchers of a config that is saved, and the characters of their names and values together. */
export const MAX_MATCHERS = 4000
export const MAX_MATCHER_CHARS = 262_144
const MAX_ROUTES = 256
const MAX_RECEIVERS = 64
const MAX_INHIBIT_RULES = 64

class Ctx {
  errors: ValidationError[] = []
  /** How many more there were than are listed. */
  more = 0
  readonly room = new Patterns('the regular expressions of the config are too large together')
  /**
   * `stored`: the config was accepted by a release with fewer rules. What later rules refuse in it
   * is not an error then, because that would take the whole config, and every notification, with it.
   */
  constructor(readonly stored = false) {}
  readonly patterns: CompiledConfig['patterns'] = []
  /** The regular expression of a matcher. One that cannot be used is an error in a config that is being saved; in a stored one it has no answer. */
  pattern(path: string, name: string, value: string): Pattern {
    // Nobody reads what will be refused.
    if (!this.stored && this.errors.length >= MAX_ERRORS) {
      this.room.full = true
      this.more = Infinity
    }
    const { full } = this.room
    const re = this.room.pattern(name, value)
    if (re.problem && !full) this.late(path, re.problem, FIX_REGEX)
    const later = this.stored || re.problem !== null ? null : notYet(value)
    if (later) this.err(path, later.message, later.fix)
    this.patterns.push({ path, re })
    return re
  }
  /** Counts the matchers of a config that is being saved, before anything is made of them. False when there are too many. */
  count(doc: Record<string, unknown>): boolean {
    let [matchers, chars, routes] = [0, 0, 0]
    const count = (o: Record<string, unknown>, fields: string[]) => {
      for (const f of fields) {
        const v = o[f]
        for (const [name, value] of Array.isArray(v) ? v.map((m) => ['', m]) : isObject(v) ? Object.entries(v) : []) {
          matchers++
          chars += name.length + (typeof value === 'string' ? value.length : 0)
        }
      }
    }
    const visit = (route: unknown) => {
      if (!isObject(route) || ++routes > MAX_ROUTES) return
      count(route, ['match', 'match_re', 'matchers'])
      if (Array.isArray(route.routes)) for (const r of route.routes.slice(0, MAX_ROUTES)) visit(r)
    }
    visit(doc.route)
    if (Array.isArray(doc.inhibit_rules)) for (const r of doc.inhibit_rules.slice(0, MAX_INHIBIT_RULES)) if (isObject(r)) count(r, Object.keys(INHIBIT_FIELDS).filter((f) => f !== 'equal'))
    if (matchers > MAX_MATCHERS) this.err('', `the config has ${matchers} matchers; the limit is ${MAX_MATCHERS}`, 'Use fewer, for example one regular expression in place of several routes.')
    else if (chars > MAX_MATCHER_CHARS) this.err('', `the names and values of the matchers are ${chars} characters together; the limit is ${MAX_MATCHER_CHARS}`, 'Use fewer or shorter matchers.')
    else return true
    return false
  }
  err(path: string, message: string, fix: string) {
    if (this.errors.length < MAX_ERRORS) this.errors.push({ path, message, fix })
    else this.more++
  }
  /** What an earlier release accepted: an error only in a config that is being saved. */
  late(path: string, message: string, fix: string) {
    if (!this.stored) this.err(path, message, fix)
  }
}

const FIX_REGEX = 'Write a regular expression as Prometheus takes it (RE2). It is matched against the whole label value.'

/**
 * Whether what is saved may have all of Go's syntax. What is stored is read with all of it; what is
 * saved must be one the release before this can make something of too (D142, contracts/COMPATIBILITY.md §3.3).
 */
const STORES_GO_SYNTAX = false
/** What to write in place of a form that earlier releases read as something else, or not at all. */
function insteadOf(form: string): string {
  if (form.startsWith('(?P')) return 'Leave out the name: write "(…)".'
  if (/^\(\?[a-zA-Z]*i/.test(form)) return 'Write [aA] for a letter of both cases.'
  if (/^\(\?[a-zA-Z]*-[a-zA-Z]*s/.test(form)) return 'For every character but a newline write "[^\\n]".'
  if (form.startsWith('(?')) return 'Write the expression without it. "." takes every character, a newline too.'
  if (/^\\p|^\[:/i.test(form)) return 'Write the characters themselves, such as "[a-zA-Z]".'
  if (form === '\\A' || form === '\\z') return 'Leave it out: the whole value is matched anyway.'
  if (form === '\\a' || form.startsWith('\\x')) return 'Write the character itself, or its number in two digits, such as "\\x07".'
  return 'Write a sign that stands for itself with a backslash before it, such as "\\[" or "\\(".'
}

/** What is wrong with an expression that is right and cannot be saved yet; null when it can. */
function notYet(value: string): { message: string; fix: string } | null {
  if (STORES_GO_SYNTAX) return null
  let form = new Expression(value).goOnly
  if (form === null) {
    try {
      // Made, and never matched with.
      new RegExp(`^(?:${value})$`, 's')
      return null
    } catch {
      form = ''
    }
  }
  return { message: `viz does not take this form yet${form ? `: ${form}` : ''}`, fix: insteadOf(form) }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function compileMatchers(c: Ctx, path: string, eq: unknown, re: unknown, list?: unknown): Matcher[] {
  const out: Matcher[] = []
  const add = (name: string, value: unknown, isRegex: boolean, equal: boolean, p: string) => {
    if (!LABEL_NAME_RE.test(name)) return c.err(p, `"${name}" is not a valid label name`, 'Label names contain only letters, digits and underscores.')
    if (typeof value !== 'string') return c.err(p, 'matcher value must be a string', 'Quote the value.')
    out.push({ name, value, re: isRegex ? c.pattern(p, name, value) : null, equal })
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
        const m = typeof text === 'string' ? /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)/.exec(text) : null
        let value = m ? (text as string).slice(m[0].length).trim() : ''
        if (!m || /[\n\r\u2028\u2029]/.test(value)) return c.err(`${path}ers[${i}]`, 'not a matcher', 'Write name="value", name!="value", name=~"regex" or name!~"regex".')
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

/** Whether a matcher on `alertname` lets this name pass, null when nobody knows. */
const lets = (m: Matcher, name: string): boolean | null => (m.re ? m.re.test(name) : name === m.value)

const ROUTE_FIELDS = new Set(['receiver', 'group_by', 'match', 'match_re', 'matchers', 'continue', 'group_wait', 'group_interval', 'repeat_interval', 'routes'])

function compileRoute(c: Ctx, input: unknown, path: string, parent: Route | null, index: number, receivers: Set<string>, budget: { routes: number }): Route | null {
  if (!isObject(input)) {
    c.err(path, 'a route must be an object', 'Give the route a receiver and, for child routes, matchers.')
    return null
  }
  if (++budget.routes > MAX_ROUTES) {
    c.err(path, `more than ${MAX_ROUTES} routes`, 'Simplify the routing tree.')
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
  let groupBy: Names | 'all' = parent?.groupBy ?? NO_NAMES
  if (r.group_by !== undefined) {
    if (!Array.isArray(r.group_by) || r.group_by.some((x) => typeof x !== 'string')) c.err(`${path}.group_by`, 'group_by must be a list of label names', 'Write e.g. ["alertname", "cluster"], or ["..."] to group by every label.')
    else if (r.group_by.includes('...')) {
      if (r.group_by.length > 1) c.err(`${path}.group_by`, '"..." cannot be combined with label names', 'Use ["..."] alone.')
      groupBy = 'all'
    } else {
      for (const n of r.group_by) if (!LABEL_NAME_RE.test(n)) c.err(`${path}.group_by`, `"${n}" is not a valid label name`, 'Label names contain only letters, digits and underscores.')
      groupBy = namesOf(r.group_by)
    }
  }
  if (r.continue !== undefined && typeof r.continue !== 'boolean') c.err(`${path}.continue`, 'continue must be true or false', 'Use a boolean.')
  const set = routeText({ matchers })
  // Another route beside it may have the same matchers.
  const nth = parent?.routes.filter((x) => routeText(x) === set).length ?? 0
  const unread = (parent?.unread ?? false) || matchers.some((m) => m.re !== null && m.re.problem !== null)
  const route: Route = {
    key: parent ? `${parent.key}/${set}/${index}` : '{}',
    name: parent ? `${parent.name}/${set}${nth > 0 ? `/${nth}` : ''}` : '{}',
    watchdog: (parent?.watchdog ?? false) || matchers.some((m) => m.name === 'alertname' && m.equal && lets(m, DEADMAN_ALERT) !== false && lets(m, NO_ALERT) !== true),
    receiver,
    groupBy: unread ? NO_NAMES : groupBy,
    unread,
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
  if (!stored && !c.count(doc)) return { ok: false, errors: c.errors }
  for (const k of Object.keys(doc)) {
    if (!['route', 'receivers', 'inhibit_rules', 'external_url', 'delivery'].includes(k)) c.err(k, `unknown field "${k}"`, 'Supported: route, receivers, inhibit_rules, external_url, delivery.')
  }
  const receivers = new Map<string, Integration[]>()
  if (!Array.isArray(doc.receivers)) c.err('receivers', 'receivers must be a list', `List the receivers; a route may also name "${CONTROL_RECEIVER}", the webhook set in the control plane's notification settings.`)
  else if (doc.receivers.length > MAX_RECEIVERS) c.err('receivers', `more than ${MAX_RECEIVERS} receivers`, 'Remove unused receivers.')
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
    if (!Array.isArray(doc.inhibit_rules) || doc.inhibit_rules.length > MAX_INHIBIT_RULES) c.err('inhibit_rules', `inhibit_rules must be a list of at most ${MAX_INHIBIT_RULES} rules`, 'List the inhibition rules.')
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
        inhibit.push({ source, target, equal: namesOf(equal) })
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
  if (c.errors.length > 0 || !root) return { ok: false, errors: listed(c.errors, c.more) }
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
    unread: false,
    matchers: [{ name: RECEIVER_LABEL, value: name, re: null, equal: true }],
    continue: false,
    groupWaitMs: root.groupWaitMs,
    groupIntervalMs: root.groupIntervalMs,
    repeatIntervalMs: root.repeatIntervalMs,
    routes: [],
  }))
  root.routes = [...direct, ...root.routes]
  return { ok: true, config: { root, receivers, inhibit, externalUrl: typeof doc.external_url === 'string' ? doc.external_url : '', delivery, maxGroupIntervalMs, patterns: c.patterns, answers: new Answers(root, inhibit, receivers, c.room) } }
}

/** What is known of one alert; `routes` and `rules` as in `Answers`. */
interface Answer {
  routes: Uint8Array
  rules: Uint8Array
  /** The labels for which a route on its way was left out, because no expression is asked about them. */
  missed: ReadonlySet<string>
}

/**
 * What the matchers of a config say about alerts: which routes an alert takes, and on which side of which
 * inhibition rule it stands. It follows from the config and the alert's labels alone. An answer is kept in
 * memory for as long as the alert has these labels, because it is asked for at every tick.
 */
export class Answers {
  /** All routes, in their order; `routes` in an entry has a bit for each. */
  private readonly all: Route[] = []
  private readonly numbers = new Map<Route, number>()
  private readonly kept = new WeakMap<Labels, Answer>()

  constructor(
    private readonly root: Route,
    private readonly inhibit: InhibitRule[],
    private readonly receivers: Map<string, Integration[]>,
    private readonly patterns: Patterns,
  ) {
    const visit = (r: Route) => {
      this.numbers.set(r, this.all.push(r) - 1)
      r.routes.forEach(visit)
    }
    visit(root)
  }

  private of(labels: Labels): Answer {
    let known = this.kept.get(labels)
    if (!known) {
      const left = unasked(labels, this.patterns.weights)
      const routes = new Uint8Array((this.all.length + 7) >> 3)
      const missed = new Set<string>()
      for (const r of this.taken(labels, left, missed)) {
        const n = this.numbers.get(r) as number
        routes[n >> 3] = (routes[n >> 3] as number) | (1 << (n & 7))
      }
      this.kept.set(labels, (known = { routes, rules: sidesOf(this.inhibit, labels, left), missed: missed.size > 0 ? missed : NONE }))
    }
    return known
  }

  /** The routes of an alert (`matchRoutes`), in the order of the config. */
  routes(labels: Labels): Route[] {
    const { routes } = this.of(labels)
    return this.all.filter((_, n) => ((routes[n >> 3] as number) >> (n & 7)) & 1)
  }

  /** For each inhibition rule the sides of it that an alert is on (`sidesOf`). */
  rules(labels: Labels): Uint8Array {
    return this.of(labels).rules
  }

  /**
   * The labels for which an alert did not take a route on its way, because their values are too long to
   * ask about. None when that decided nothing: another route came first, or only inhibitions ask.
   */
  notAsked(labels: Labels): NotAsked[] {
    return [...this.of(labels).missed].map((label) => ({ label, characters: labelValue(labels, label).length, expressions: this.patterns.counts.get(label) as number }))
  }

  /** Labels for whose values the expressions of the config leave little room, each with what is wrong. */
  tight(): ValidationError[] {
    const byRoutes = new Set(this.all.flatMap((r) => r.matchers.filter((m) => m.re).map((m) => m.name)))
    return [...this.patterns.weights].filter(([, w]) => w * LITTLE_ROOM > MAX_ALERT_COST).map(([name, w]) => {
      const n = this.patterns.counts.get(name) as number
      return {
        path: '',
        message: `values of ${name} over ${Math.floor(MAX_ALERT_COST / w)} bytes are not asked about: ${n === 1 ? 'the regular expression' : `the ${n} regular expressions`} on this label cost too much for longer ones, so ${byRoutes.has(name) ? 'no route is taken' : 'nothing is inhibited'} by ${n === 1 ? 'it' : 'them'}`,
        fix: 'Use fewer expressions on this label, such as one "a|b|c" in place of several routes, without repetitions like "{8,16}" after ".*".',
      }
    })
  }

  private taken(labels: Labels, left: ReadonlySet<string>, missed: Set<string>): Route[] {
    const all = matchRoutes(this.root, labels, left, missed)
    if (left.size === 0 || all.some((r) => this.sends(r))) return all
    const other = this.insteadOfNobody(this.root, labels, left, missed)
    return other ? [...all, other] : all
  }

  private sends(r: Route): boolean {
    return (this.receivers.get(r.receiver) ?? []).some((i) => unsendable(i) === null)
  }

  /** The first route that sends somewhere among those that were not taken only because nobody asked. */
  private insteadOfNobody(route: Route, labels: Labels, left: ReadonlySet<string>, missed: Set<string>): Route | null {
    for (const child of route.routes) {
      const held = holdAll(child.matchers, labels, left)
      if (held === 'no') continue
      const would: Route[] = []
      // What it would take if its own matchers held.
      const passed = new Set<string>()
      if (held === 'unasked') below(child, labels, left, would, passed)
      const other = would.find((r) => this.sends(r)) ?? this.insteadOfNobody(child, labels, left, missed)
      if (other) {
        for (const label of passed) missed.add(label)
        return other
      }
      if (held === 'yes' && !child.continue) return null
    }
    return null
  }
}

/** Bytes: a config that leaves less for the values of a label is saved with a word about that. */
const LITTLE_ROOM = 200

/**
 * The routes an alert is delivered through (alertmanager/dispatch/route.go `Match`):
 * depth first; the first matching child wins unless it says `continue`; a route with no
 * matching child handles the alert itself.
 *
 * A route with an expression that was not asked (`unasked`) is not taken. One with an expression that
 * cannot be read, which only a config of an earlier release has, is taken as well, with its children, and
 * decides nothing: the search goes on, and the route above it handles the alert itself unless another
 * child does. So nobody is told less than that release told.
 */
export function matchRoutes(route: Route, labels: Labels, left: ReadonlySet<string> = NONE, missed?: Set<string>): Route[] {
  const all: Route[] = []
  take(route, labels, left, all, missed)
  return all
}

/** Adds the routes at and below `route` to `all`, and to `missed` the labels for which one was left out; returns whether it holds. */
function take(route: Route, labels: Labels, left: ReadonlySet<string>, all: Route[], missed?: Set<string>): Held {
  const held = holdAll(route.matchers, labels, left)
  if (held === 'yes' || held === 'unread') below(route, labels, left, all, missed)
  else if (held === 'unasked') for (const m of route.matchers) if (holds(m, labels, left) === 'unasked') missed?.add(m.name)
  return held
}

/** Adds the routes that an alert takes once it has come to `route`. */
function below(route: Route, labels: Labels, left: ReadonlySet<string>, all: Route[], missed?: Set<string>): void {
  let handled = false
  for (const child of route.routes) {
    if (take(child, labels, left, all, missed) !== 'yes') continue
    handled = true
    if (!child.continue) break
  }
  if (!handled) all.push(route)
}

/** Whether an alert that has `labels` and others that are not known may take other routes than `matchRoutes` gives for `labels`. */
export function mayTakeOthers(route: Route, labels: Labels): boolean {
  for (const child of route.routes) {
    const known = child.matchers.filter((m) => m.name in labels)
    const held = holdAll(known, labels)
    // Not a label that alerts get from the series: a monitor that names its receiver has it itself.
    if (held === 'no' || child.matchers.some((m) => m.name === RECEIVER_LABEL && !(m.name in labels))) continue
    if (known.length < child.matchers.length || mayTakeOthers(child, labels)) return true
    if (held === 'yes' && !child.continue) return false
  }
  return false
}

/** The labels a route groups an alert by: only those the alert actually has. */
export function groupLabels(route: Route, labels: Labels): Labels {
  return Object.fromEntries(picked(route.groupBy === 'all' ? namesOf(Object.keys(labels)) : route.groupBy, labels))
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

/** In `sidesOf`: what is certain of an alert and a rule. */
const [SOURCE, NO_SOURCE, TARGET, NO_TARGET] = [1, 2, 4, 8] as const

/** For each rule whether an alert is a source, a target, both or neither. Where nobody knows, neither the one nor the other is set. */
function sidesOf(rules: InhibitRule[], labels: Labels, left: ReadonlySet<string>): Uint8Array {
  const side = (ms: Matcher[], yes: number, no: number): number => {
    const held = holdAll(ms, labels, left)
    return held === 'yes' ? yes : held === 'no' ? no : 0
  }
  return Uint8Array.from(rules, (r) => side(r.source, SOURCE, NO_SOURCE) | side(r.target, TARGET, NO_TARGET))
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
 * stops an alert from inhibiting itself. Where nobody knows whether matchers hold, nothing is inhibited.
 *
 * The sources are gone over once for each rule, when it is first needed, and a target's rules once;
 * after that an answer is a search in a sorted list, whatever the time that is asked for. So many
 * targets, each asked about at a time of its own, cost the number of alerts, not its square.
 */
export function inhibitors(rules: InhibitRule[], sources: () => Iterable<InhibitSource>, sides: (labels: Labels) => Uint8Array = (labels) => sidesOf(rules, labels, NONE)): (target: Labels, at: number) => string | null {
  /** Who inhibits when, in order and without overlap. */
  type Spans = { from: number; until: number; by: string }[]
  /** By the values of the `equal` labels: all sources there are, and those that are not targets too. */
  type Index = { any: Map<string, Spans>; only: Map<string, Spans> }
  const indexes = new Map<number, Index>()
  let list: InhibitSource[] | null = null
  /** Two that lack the same label have the same key too. */
  const equal = (rule: InhibitRule, labels: Labels): string => JSON.stringify(picked(rule.equal, labels))
  /** `s` comes after all that are there; what it adds is the time they do not cover. */
  const add = (index: Map<string, Spans>, key: string, s: InhibitSource): void => {
    const spans = index.get(key) ?? []
    if (spans.length === 0) index.set(key, spans)
    const from = Math.max(s.from, spans.at(-1)?.until ?? -Infinity)
    if (s.until > from) spans.push({ from, until: s.until, by: s.fingerprint })
  }
  const indexOf = (rule: InhibitRule, n: number): Index => {
    let index = indexes.get(n)
    if (index) return index
    indexes.set(n, (index = { any: new Map(), only: new Map() }))
    list ??= [...sources()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
    for (const s of list) {
      const side = sides(s.labels)[n] as number
      if (!(side & SOURCE)) continue
      const key = equal(rule, s.labels)
      add(index.any, key, s)
      if (side & NO_TARGET) add(index.only, key, s)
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
    const own = sides(target)
    rules.forEach((rule, n) => {
      const side = own[n] as number
      if (!(side & TARGET)) return
      const { any, only } = indexOf(rule, n)
      const spans = (side & NO_SOURCE ? any : only).get(equal(rule, target))
      if (spans) out.push(spans)
    })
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

/** The matchers of a silence. One whose expression cannot be read holds for no alert (`silenceProblem`). */
export function compileSilenceMatchers(ms: SilenceMatcher[], room = silenceRoom()): Matcher[] {
  return ms.map((m) => ({ name: m.name, value: m.value, re: m.isRegex ? room.pattern(m.name, m.value) : null, equal: m.isEqual !== false }))
}

/** Room for the regular expressions of all silences of a tenant. */
export const silenceRoom = (library?: Library): Patterns => new Patterns('the regular expressions of all silences are too large together', library)

/** Why a silence mutes nothing; null when nothing is wrong with it. */
export function silenceProblem(s: CompiledSilence): string | null {
  for (const m of s.matchers) if (m.re && m.re.problem !== null) return says(`${matcherText(m)}: ${m.re.problem}`, 'the silence does not mute it')
  return null
}

const says = (problem: string, then: string): string => `${problem}. For every alert viz cannot say whether the matcher holds: ${then}`
const NOT_INHIBITED = 'the rule inhibits nothing by it'
const STILL_TOLD = 'if the others of its route hold, the receiver is told, in one group for all alerts, and the search for other routes goes on'
/** What is wrong with the matchers of a stored config. */
export function configProblems(config: CompiledConfig): ValidationError[] {
  return listed(config.patterns.flatMap(({ path, re }) => (re.problem === null ? [] : [{ path, message: says(re.problem, path.startsWith('inhibit_rules') ? NOT_INHIBITED : STILL_TOLD), fix: FIX_REGEX }])))
}

/** What is wrong with a silence that somebody sent. Its regular expressions take their place in `room`; `room.full` says that there was none. */
export function validateSilence(input: unknown, now: number, room = silenceRoom()): ValidationError[] {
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
      const { full } = room
      const compiled = compileSilenceMatchers([m], room)[0] as Matcher
      if (room.full) return full ? undefined : c.err('matchers', compiled.re?.problem as string, 'Use a smaller regular expression, or expire silences that are no longer needed.')
      if (compiled.re && compiled.re.problem !== null) return c.err(`${p}.value`, compiled.re.problem, FIX_REGEX)
      const later = m.isRegex ? notYet(m.value) : null
      if (later) return c.err(`${p}.value`, later.message, later.fix)
      if (holdAll([compiled], {}) !== 'yes') matchesEmpty = false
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

/** Ids of those that mute at `at`. */
export const mutingAt = (silences: CompiledSilence[], at: number): string[] => silences.filter((s) => s.startsAt <= at && at < s.endsAt).map((s) => s.id)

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
  // What has too many receivers or destinations is refused when it is compiled, whatever its secrets are.
  if (list(out.receivers).length > MAX_RECEIVERS) return { config: out, errors: [] }
  list(out.receivers).forEach((r, i) => {
    if (!isObject(r)) return
    for (const s of configs(r.slack_configs)) s.api_url = full.get(s.api_url as string) ?? s.api_url
    const hooks = list(r.webhook_configs).map((w, j) => (isObject(w) ? { w, says: w.has_secret, shown: full.get(w.url as string), path: `receivers[${i}].webhook_configs[${j}]` } : null)).filter((h) => h !== null)
    for (const { w, shown } of hooks) {
      delete w.has_secret
      if (shown !== undefined) w.url = shown
    }
    if (hooks.length > MAX_DESTINATIONS) return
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
