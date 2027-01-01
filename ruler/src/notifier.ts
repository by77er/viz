import { DurableObject } from 'cloudflare:workers'
import { openSchema, refusalOf, type SchemaState } from '../../contracts/schema'
import {
  CONTROL_RECEIVER,
  IDEMPOTENCY_HEADER,
  SIGNATURE_HEADER,
  type Acknowledgement,
  type AlertActionResult,
  type AlertGeneratorV2,
  type AlertNotifyState,
  type AlertUpdateV2 as AlertUpdate,
  type DeliveryFailure,
  type DescribeItem,
  type DescribeResult,
  type IngestResult,
  type NotifierAlertV2 as NotifierAlert,
  type NotifierHealth,
  type NotifierRpcV2 as NotifierRpc,
  type OutboxEntry,
  type ReceiverSummary,
  type Silence,
  type SilenceAlertsResult,
  type SilenceInput,
  type Timeline,
  type TimelineEntry,
  type Refused,
  type ValidationError,
} from '../contracts-proposal/rules.v2'
import { CONTROL_SERVICE_VERSION, type NotificationTarget, type NotificationTargetResult, type TenantServiceRpc } from '../../contracts/control'
import {
  addressesOf,
  carried,
  compileConfig,
  configProblems,
  listed,
  mutingAt,
  effectiveConfig,
  groupKey,
  groupLabels,
  groupName,
  inhibitors,
  keepSecrets,
  mayTakeOthers,
  receiverSummary,
  redactConfig,
  shownAddress,
  unsendable,
  validateSilence,
  type CompiledConfig,
  type CompiledSilence,
  type Integration,
  type Marks,
  type Route,
} from './amconfig'
import { Silencing } from './silencing'
import { jsonPayload, SLACK_LINES, slackPayload, webhookPayload, type PayloadAlert } from './payload'
import { DEADMAN_GROUP } from './rules'
import { NOTIFIER_SCHEMA } from './schema'
import { signatureHeader } from './signature'
import { boundAlert, historyBody, shortened } from './sizes'
import { backoffMs, hash64, LABEL_NAME_RE, resolveObjectName, stageExpired, type Labels } from './util'

/**
 * The notifier: Alertmanager's model for one tenant, owned by a single object.
 *
 * It is a sibling of the Ruler rather than part of it because routing, grouping and above
 * all inhibition are defined over ALL of a tenant's alerts, and a tenant's rules are spread
 * over several ruler shards (`<tenant>/<n>`). One owner of group state also removes the
 * need for Alertmanager's gossip and notification-log replication. The price is a hop:
 * rulers hand transitions over through their own outbox (`Ruler.handoff`), and `ingest`
 * here is idempotent, so the hop is at-least-once with exactly-once effect.
 *
 * Time. A group is flushed only at its ticks: `anchor + k * group_interval`, where the
 * anchor is the group's creation plus `group_wait`. A flush decides from the state "as of
 * the tick": an alert counts once it was received at or before the tick, and counts as
 * resolved once its resolution was received at or before the tick. Decisions are therefore
 * a function of stored rows and the tick time, not of when the alarm happened to run, so a
 * replayed or late alarm decides the same thing, and the notification log (in the group
 * row, written in the same transaction as the outbox row) stops a second send.
 *
 * Delivery (D112). `flush` inserts outbox rows; `drain` POSTs them. A destination has been told
 * something once it answered 2xx: only then does the row go, and only then does the log hold for
 * it. Until then the notification waits, one for each group and destination, and is tried again.
 * Every tick of its group decides anew from what the destination was really told: the notification
 * stays as it is, a newer one takes its place, or there is nothing left to say. Every try of one
 * notification sends the same bytes under the same `Idempotency-Key`. One that was answered with a
 * redirect may have done its work: it is not sent there again before `repeat_interval` has passed or
 * the settings change.
 */

export const DEFAULT_NOTIFIER_LIMITS = {
  maxAlerts: 5000,
  maxSilences: 1000,
  maxPayloadAlerts: 500,
  /** Notifications an address is sent in one go, one after the other. */
  drainBatch: 25,
  /** Addresses that are sent to at the same time. An object may have six requests out; one stays free for control's destination. */
  maxDeliveries: 5,
  /** An alarm handler may run for 15 minutes. After this long it begins no more requests, and another alarm goes on. */
  alarmRunMs: 10 * 60_000,
  /** So long control is waited for. Alerts and deliveries wait with it. */
  controlWaitMs: 3000,
  /** Entries kept per monitor in the notification log; older ones are dropped and counted. */
  logLimit: 200,
  /** Monitors one notification is logged under; a group notification rarely spans more than one. */
  maxLogSubjects: 50,
  /** How long a silence made from an alert can be undone as if it had never been made. */
  undoWindowMs: 60_000,
  maxSilenceMs: 30 * 86_400_000,
}

interface StoredAlert {
  fingerprint: string
  labels: Labels
  annotations: Labels
  status: 'firing' | 'resolved'
  startsAt: number
  endsAt: number | null
  value: number
  /** Evaluation time of the last applied update. */
  at: number
  /** Clock time the firing state was first received. */
  receivedAt: number
  /** Clock time the resolution was received. */
  resolvedReceivedAt: number | null
  expiresAt: number | null
  source: string
  /** The rule whose alert it is; of several with the same name and labels the one that is shown (`others`). */
  generator: AlertGeneratorV2
  /** The other rules that have had it. It fires while one of them does. An earlier release reads none of this, and ends it with the first that is over. */
  others?: Holder[]
  /** Who acknowledged the alert and when. Gone when the alert resolves. */
  ack?: Acknowledgement | null
}

/** One of several rules with the same name and labels, as it was last heard of. */
interface Holder {
  generator: AlertGeneratorV2
  /** As `StoredAlert.at`. */
  at: number
  over: boolean
  /** When its end was received. */
  receivedAt?: number
  value: number
  /** To be shown when it is the one that is left. */
  annotations?: Labels
}

/** So many rules that share an alert have their annotations kept: they have to fit into its row. */
const MAX_KEPT_ANNOTATIONS = 10

interface StoredSilence {
  input: SilenceInput
  updatedAt: number
  /** Present on silences made from an alert: the token that removes them while the window is open. */
  undo?: { token: string; until: number }
  /** Monitor ids whose history mentions this silence. */
  subjects?: string[]
}

interface LogEntry {
  /** What fires, as far as the destination is concerned. */
  firing: string[]
  /** Alerts whose end it need not be told any more: it was told, or it had never heard of them. */
  resolved: string[]
  /** The tick it was decided at; once it is accepted, the tick it was accepted in. A repeat counts from here. */
  ts: number
  /** Notifications decided so far for this (group, integration). */
  n: number
  /** When the destination accepted it. Absent until then, and in entries of earlier releases. */
  at?: number
  /** What it may have heard besides, from a notification that was given up on when the config changed (`settle`). */
  maybe?: Heard
}

interface GroupBody {
  /** `Route.key` of its route, and the beginning of the key it is stored under. */
  routeKey: string
  /** What its destinations know it by (`groupName`), for as long as it lasts. Absent in one that an earlier release began: then it is the key that it had there. */
  name?: string
  receiver: string
  labels: Labels
  createdAt: number
  /** First flush time; later flushes are at `anchor + k * group_interval`. */
  anchor: number
  /**
   * The notification log: the last notification decided, per integration. That is what the
   * destination has been told, unless the notification still waits (`Open`).
   */
  log: Record<string, LogEntry>
  /** Numbers (`LogEntry.n`) up to this one were used by destinations that have moved or gone since, so a key never names two notifications. */
  n0?: number
}

interface GroupRt {
  key: string
  route: Route
  body: GroupBody
  members: Set<string>
}

/** What a flush does for a group. */
interface Plan {
  g: GroupRt
  tick: number
  decisions: Decision[]
}

/** What a flush does for one integration of a group. */
type Decision = {
  integration: Integration
  /** The notification that waits for this destination. */
  open: Open | undefined
} & (
  | {
      /** There is something to say; a notification that waits gives way to it. */
      do: 'send'
      entry: LogEntry
      about: About
    }
  /** Nothing to say (any more). The log becomes `entry`, and a notification that waits is given up on. */
  | { do: 'rest'; entry: LogEntry; why: string }
  /** One that was given up on, by an earlier release or because of a redirect, still has something to say. */
  | { do: 'revive'; open: Open }
)

type OutboxRow = {
  id: number
  gkey: string
  receiver: string
  integration: string
  url: string
  idem_key: string
  body: string
  status: string
  attempts: number
  created_at: number
  next_attempt_at: number
  last_error: string | null
  subjects: string | null
  about: string | null
}

/** An outbox row without its (large) body: a notification that its destination has not accepted yet. */
type Waiting = Omit<OutboxRow, 'body'>
const WAITING = 'id, gkey, receiver, integration, url, idem_key, status, attempts, created_at, next_attempt_at, last_error, subjects, about'

/** Alerts by what somebody was told about them. */
interface Heard {
  firing: string[]
  resolved: string[]
}

/** What it takes to decide again about a notification that waits (`outbox.about`). Rows of earlier releases have none. */
interface About {
  /** `LogEntry.n` of the decision. While the log has the same, this is the group's last word to the destination. */
  n: number
  /** What the destination accepted last, null when it has accepted nothing. */
  told: LogEntry | null
  /** What earlier notifications, which it did not answer, may have told it since. */
  maybe: Heard
  /** The alerts the request lists. An end that was told before is not among them, nor, in a repeat, an alert that somebody has acknowledged. */
  lists: Heard
  repeat?: true
  /** When it was last tried. */
  triedAt?: number
  /** It lists only ends, and says `firing` all the same, because another group that is known by the same name has an alert that fires. */
  also?: true
  /** A try of this one was not answered: it may have arrived. */
  unanswered?: boolean
  /** It was answered with a redirect, so it may have arrived: `dead` until it is taken up again (`takenUpAt`), or the settings change (`adopt`). */
  parked?: boolean
}

/** A waiting notification that is its group's last word to a destination. */
interface Open {
  row: Waiting
  about: About
  g: GroupRt
  /** What it says: the group's log entry. */
  last: LogEntry
}

/** What waits, sorted out: the last word of each group to each destination, and rows that belong to none. */
interface Outbox {
  open: Map<string, Open>
  /** Decided by an earlier release and overtaken since, or left behind when the routes changed. */
  loose: Waiting[]
}

/** An address that does not accept what it is sent (`meta` k `failing`). The first 2xx ends it. */
interface Failure {
  /** Failures in a row, and when the first of them was. */
  n: number
  since: number
  /** The last one. */
  at: number
  why: string
  /** Nothing answers there, or it says itself that it cannot take anything now. Otherwise it answered that it does not want the request, and may well want another one. */
  away: boolean
  /** Not tried again before. */
  next: number
}

/** What came of one try. */
type Answer =
  | { ok: true }
  | {
      ok: false
      why: string
      /** It does not want this one (3xx, 4xx): trying again seldom helps. */
      refused: boolean
      /** `Failure.away` */
      away: boolean
      /** It may have arrived all the same. */
      unanswered: boolean
      /** `About.parked` */
      parked: boolean
    }

/** Whether alerts that fire at a tick mute one with these labels. */
type Inhibition = (labels: Labels, tick: number) => boolean

/** When an alert was over, and when that was received. */
interface End {
  endsAt: number | null
  receivedAt: number
}

/** viz's own alert, which always fires (`deadmanGroup`). A rule of the tenant may have the same name. */
const isWatchdog = (a: StoredAlert): boolean => [a.generator, ...(a.others ?? []).map((o) => o.generator)].every((g) => g.group === DEADMAN_GROUP)

/** The monitors whose alert it is, or was at its end. */
const monitorsOf = (a: StoredAlert): string[] =>
  [...new Set([a.generator, ...(a.others ?? []).filter((o) => !o.over || o.at >= a.startsAt).map((o) => o.generator)].flatMap((g) => g.monitor ?? []))]

const withoutMonitor = (g: AlertGeneratorV2, gone: Set<string>): AlertGeneratorV2 => {
  const { monitor, ...rest } = g
  return monitor !== undefined && gone.has(monitor) ? rest : g
}

/** An alert as if it were one of the `others`. */
const holderOf = (a: StoredAlert): Holder => ({ generator: a.generator, at: a.at, over: a.status === 'resolved', value: a.value, annotations: a.annotations })

/**
 * What the alert `cur` is after `u`, null when that changes nothing. Updates come at least once, and
 * those of different rules in any order, so each rule is held to what was last heard of itself.
 */
function applied(cur: StoredAlert | undefined, u: AlertUpdate, now: number, source: string): StoredAlert | null {
  // An end outlasts whatever an earlier release left of the others.
  const others = (cur?.others ?? []).map((o) => (cur?.status === 'resolved' ? { ...o, over: true } : o))
  const all = cur ? [holderOf(cur), ...others] : []
  const { group, rule, key } = u.generator
  const me =
    all.find((o) => o.generator.group === group && o.generator.key !== undefined && o.generator.key === key) ??
    all.find((o) => o.generator.group === group && o.generator.rule === rule && (o.generator.key === undefined || key === undefined))
  if (me) {
    if (u.at < me.at) return null
    // At the same evaluation time a resolution outranks a firing, so a redelivered
    // "firing" can never undo the "resolved" that followed it.
    if (u.at === me.at && (me.over || (u.status === 'firing' && (me !== all[0] || u.expiresAt === cur?.expiresAt)))) return null
  }
  const shown = me !== undefined && me === all[0]
  const rest = others.filter((o) => o !== me)
  const kept = rest.length > 0 ? { others: rest } : {}
  if (u.status === 'firing') {
    const { labels, annotations } = boundAlert(u.labels, u.annotations)
    if (cur?.status === 'firing') {
      if (shown) return { ...cur, annotations, value: u.value, at: u.at, expiresAt: u.expiresAt, generator: u.generator }
      const room = rest.filter((o) => o.annotations).length < MAX_KEPT_ANNOTATIONS
      return { ...cur, others: [...rest, { generator: u.generator, at: u.at, over: false, value: u.value, ...(room ? { annotations } : {}) }] }
    }
    const before = all.filter((o) => o !== me).map(({ annotations: _gone, ...o }) => o)
    return {
      fingerprint: u.fingerprint, labels, annotations, status: 'firing', startsAt: u.startsAt, endsAt: null,
      value: u.value, at: u.at, receivedAt: now, resolvedReceivedAt: null, expiresAt: u.expiresAt, source, generator: u.generator,
      ...(before.length > 0 ? { others: before } : {}),
    }
  }
  // A resolution of something this notifier never saw firing has nothing to resolve.
  if (!cur || cur.status !== 'firing') return null
  // The acknowledgement ends with the alert: if it fires again, it pages again.
  const over: StoredAlert = { ...cur, ...kept, status: 'resolved', endsAt: u.endsAt ?? u.at, at: u.at, resolvedReceivedAt: now, expiresAt: null, ack: null }
  // An earlier release stored one rule, which need not be the one that still fires, and dropped what the others said. viz's own alert it stored alike.
  if (!me && cur.generator.key === undefined && !cur.others && cur.generator.group !== DEADMAN_GROUP && u.at >= cur.at) return over
  if (!me || me.over) return null
  const ended: Holder = { generator: me.generator, at: u.at, over: true, value: me.value, receivedAt: now }
  if (!shown) return { ...cur, others: [...rest, ended] }
  const next = rest.find((o) => !o.over)
  if (next) return { ...cur, generator: next.generator, at: next.at, value: next.value, annotations: next.annotations ?? cur.annotations, expiresAt: null, others: [...rest.filter((o) => o !== next), ended] }
  return over
}


/** Where an alert goes. The watchdog's goes only to who is named for it: to everybody else it would be a message about nothing, and its group would never end. */
const routesOf = (cfg: CompiledConfig, a: StoredAlert): Route[] => cfg.answers.routes(a.labels).filter((route) => route.watchdog || !isWatchdog(a))

/**
 * The end of the tenant's own alert where viz's watchdog has the same name and labels and goes on: of
 * the last of the tenant's rules. Who is not named for the watchdog has heard of it because of those.
 */
function ownEnd(a: StoredAlert): End | null {
  const own = (a.others ?? []).filter((o) => o.generator.group !== DEADMAN_GROUP)
  if (a.status !== 'firing' || a.generator.group !== DEADMAN_GROUP || own.length === 0 || own.some((o) => !o.over)) return null
  return own.map((o): End => ({ endsAt: o.at, receivedAt: o.receivedAt ?? o.at })).reduce((x, y) => (y.receivedAt > x.receivedAt ? y : x))
}

/** When it was over for who is told by `route`, null while it fires. */
const endFor = (route: Route, a: StoredAlert): End | null =>
  a.status === 'resolved' ? { endsAt: a.endsAt, receivedAt: a.resolvedReceivedAt as number } : route.watchdog ? null : ownEnd(a)

const firingAsOf = (route: Route, a: StoredAlert, tick: number): boolean => {
  const end = endFor(route, a)
  return a.receivedAt <= tick && !(end && end.receivedAt <= tick)
}

/** What the destinations of a group know it by. */
const nameOf = (g: { key: string; body: GroupBody }): string => g.body.name ?? g.key
const slot = (gkey: string, integration: string): string => `${gkey}\n${integration}`
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])
const union = (a: string[], b: string[]): string[] => (b.length === 0 ? a : [...new Set([...a, ...b])].sort())

function isSubset(a: string[], b: string[]): boolean {
  if (a.length === 0) return true
  const set = new Set(b)
  for (const x of a) if (!set.has(x)) return false
  return true
}

/** The same destination, whatever its receiver is called and wherever in the list it stands. */
const sameDestination = (a: Integration, b: Integration): boolean => a.kind === b.kind && a.url === b.url && a.channel === b.channel

/** ... and it gets the same messages: a notification made for one of them can go to the other. */
const sameMessages = (a: Integration, b: Integration): boolean =>
  sameDestination(a, b) && a.format === b.format && a.maxAlerts === b.maxAlerts && a.sendResolved === b.sendResolved

/**
 * Where the destinations of one list are in another, by the keys they had. One that is not there has
 * no entry. An address can stand in a list more than once, so the closest match is taken first.
 */
function moves(was: Integration[], list: Integration[]): Map<string, Integration> {
  const out = new Map<string, Integration>()
  const taken = new Set<Integration>()
  for (const match of [(a: Integration, b: Integration) => a.key === b.key && sameMessages(a, b), sameMessages, sameDestination]) {
    for (const from of was) {
      const to = out.has(from.key) ? undefined : list.find((i) => !taken.has(i) && match(from, i))
      if (!to) continue
      out.set(from.key, to)
      taken.add(to)
    }
  }
  return out
}

/** Where a stored notification goes, by its address alone. */
const byAddress = (list: Integration[], row: Pick<Waiting, 'integration' | 'url'>): Integration | undefined =>
  list.find((i) => i.key === row.integration && i.url === row.url) ?? list.find((i) => i.url === row.url && row.integration.startsWith(`${i.kind}[`))

/** What tries without an answer may have told a destination, besides what it has accepted. */
function mayHaveHeard({ maybe, lists, unanswered }: About): Heard {
  return unanswered ? { firing: union(maybe.firing, lists.firing), resolved: union(maybe.resolved, lists.resolved) } : maybe
}

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 500)
}

/**
 * A delivery failure as it may be stored and shown (`last_error`, the monitors' history, the
 * outbox RPC): the error's kind and message with every URL cut out. A receiver URL can carry
 * a credential in its path or query (Slack's does), and a runtime's network error may quote
 * the URL it failed on.
 */
export function deliveryError(e: unknown): string {
  const name = e instanceof Error || e instanceof DOMException ? e.name : 'Error'
  const message = errorText(e).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, '<url>')
  return `${name}: ${message}`.slice(0, 300)
}

/** How often the notifier asks control for the tenant's default destination while it has work. */
export const CONTROL_REFRESH_MS = 60_000

/**
 * For how long an alert that began makes the notifier ask by itself, each `CONTROL_REFRESH_MS`. Who sets a
 * webhook because of it hears of it within a minute then. Later it asks when it is handed something, and
 * the watchdog's alert sees to that every few minutes.
 */
export const CONTROL_ASKED_MS = 60 * 60_000

/**
 * While the stored config is one this release cannot use (after a rollback, say), nothing says where
 * a notification goes: those that wait are neither sent nor given up on, and an alert that comes gets
 * no group. The alarm looks again after this long, so all of them are told once a release that can
 * read it runs.
 */
export const UNUSABLE_CONFIG_RETRY_MS = 15 * 60_000

/**
 * An alarm that failed comes back after this long, doubling to the cap. Whatever failed (storage,
 * a row that cannot be written) may fail again, and an alarm at once would do so without a pause.
 */
const ALARM_RETRY_BASE_MS = 1_000
const ALARM_RETRY_MAX_MS = 60_000

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/** What a proxy answers when the receiver behind it did not (504, Cloudflare's 520 and 524): that one may have the request. */
const UNANSWERED: ReadonlySet<number> = new Set([504, 520, 524])

/** Says nothing about the message: the receiver, or what stands before it, takes nothing at the moment. */
const isAway = (status: number): boolean => status === 408 || status === 429 || (status >= 502 && status <= 504) || (status >= 520 && status <= 530)

/**
 * The wait between two tries doubles up to `PROMPT_MS`, so that a receiver that restarts is asked
 * again within a minute. At an address that has failed for long it is a hundredth of that time, up
 * to `delivery.max_backoff`: one that is gone for good must not cost much.
 */
const PROMPT_MS = 60_000
const PATIENCE = 100

/**
 * `n` failures in a row, the first of them `forMs` ago. A shorter `delivery.max_backoff` holds for the
 * first `delivery.max_attempts` tries only: they go on for as long as an alert fires, so after those
 * the pause grows to `PROMPT_MS` whatever is set.
 */
function waitMs(delivery: CompiledConfig['delivery'], n: number, forMs: number, seed: string): number {
  const most = Math.min(delivery.maxBackoffMs, Math.max(delivery.baseBackoffMs, PROMPT_MS, forMs / PATIENCE))
  return backoffMs(n, delivery.baseBackoffMs, n > delivery.maxAttempts ? Math.max(most, PROMPT_MS) : most, seed)
}

/**
 * How long a destination that does not answer is still to be told that an alert is over. The alert
 * is kept until then, because a newer notification of its group has to say so too.
 */
export const END_KEPT_MS = 24 * 60 * 60_000

/**
 * How long a notification that tells of an end waits after a redirect, at most. An end is not repeated,
 * so `repeat_interval` says nothing about it, and a longer one would outlast the day that an end is
 * kept: this is the default of that, some copies in that day.
 */
export const END_AGAIN_MS = 4 * 60 * 60_000

/** What a monitor's history says of a notification that is not tried any more, after what the last try brought. */
export const DESTINATION_REMOVED = 'the destination was removed before this could be delivered'
export const GIVEN_UP = {
  over: 'the alert was over before this could be delivered',
  again: 'the alert fired again before this could be delivered',
  muted: 'the alert was silenced or inhibited before this could be delivered',
  acknowledged: 'the alert was acknowledged before this could be delivered',
  changed: 'the settings were changed before this could be delivered',
  replaced: 'a newer notification took its place',
  rerouted: 'the routes were changed before this could be delivered',
  late: 'given up, because the alert has been over for long',
} as const

export interface NotifierEnv {
  /** control's `Tenant` object (contracts/control.ts), for `CONTROL_RECEIVER`'s destination. */
  TENANT?: DurableObjectNamespace
  VIZ_STAGE_EXPIRES_AT?: string
}

/** The copy of control's destination kept in `meta` (k `control_target`), so a control outage changes nothing. */
interface ControlCopy {
  version: number
  target: NotificationTarget | null
}

export class Notifier extends DurableObject<NotifierEnv> implements NotifierRpc {
  protected tenant = ''
  /** What opening storage found. Anything but `ok`: every RPC answers `schema_too_new` and nothing is written. */
  private schema: SchemaState = { status: 'schema_too_new', component: NOTIFIER_SCHEMA.component, found: 0, compat: 0, known: 0, retryAfterMs: 0 }
  /** Memory is what storage says (`load`). */
  private loaded = false
  private cfg: CompiledConfig | null = null
  /** A config of the tenant's own is stored, and this release cannot use it (`cfg` is null then too). */
  private unusable = false
  private alerts = new Map<string, StoredAlert>()
  private silences = new Map<string, StoredSilence & { compiled: CompiledSilence }>()
  private groups = new Map<string, GroupRt>()
  /** A firing alert has no group yet: it came while the config was `unusable`. */
  private ungrouped = false
  /** Addresses that fail (`meta` `failing`), by address. */
  private failing = new Map<string, Failure>()
  private nextOutboxId = 1
  private silenceCounter = 0
  /** control's destination as last stored (`meta` `control_target`); rebuilt in `load`. */
  private control: ControlCopy | null = null
  /** When control was last asked (memory only: after an eviction it is asked again, which is harmless). */
  private controlAskedAt = -Infinity
  /** Requests that are out: by address, the rows that are being sent there. What storage has of it is the mark `sending`. */
  private out = new Map<string, number[]>()
  /** What went wrong while the answer to one of them was written down. */
  private outError: { error: unknown } | null = null
  /** Wakes the alarm that waits for requests: one has ended, or something has changed (`rearm`). */
  private wake: () => void = () => {}
  /** The alarm has run for long: nothing more is begun. */
  private closing = false
  /** Alarms in a row that failed (memory only: after an eviction the back-off starts again). */
  private alarmFailures = 0
  /** Which silences hold for which alert. */
  private readonly silencing = new Silencing()
  private counters = { sqlRowsWritten: 0, alarmsSet: 0, delivered: 0, attempts: 0 }

  constructor(ctx: DurableObjectState, env: NotifierEnv) {
    super(ctx, env)
    // The object's name IS the tenant.
    // Versioned storage (contracts/COMPATIBILITY.md §2): migrate, or refuse storage a newer
    // release wrote. Local SQLite only, so holding other events off for it is allowed.
    void ctx.blockConcurrencyWhile(async () => {
      this.schema = openSchema(ctx.storage, NOTIFIER_SCHEMA)
      if (this.schema.status !== 'ok') return
      // The object's own identity, not tenant data: one row, written with the first config.
      this.tenant = resolveObjectName(ctx.id.name, ctx.storage.sql.exec<{ name: string }>(`SELECT name FROM self`).toArray()[0]?.name)
      this.load()
    })
  }

  // ───────────────────────── injection points ─────────────────────────

  protected now(): number {
    return Date.now()
  }

  /** The outbound HTTP client. Tests substitute a fake receiver. */
  protected fetcher(): (url: string, init: RequestInit) => Promise<Response> {
    return (url, init) => fetch(url, init)
  }

  /** Fault-injection point for crash tests. Does nothing in production. */
  protected fault(_point: 'control-commit' | 'flush-commit' | 'flush-committed' | 'sent' | 'ack-commit'): void {}

  /** The tenant's default destination, from its control plane. Rejects when there is no binding or it cannot be reached. */
  protected controlTarget(): Promise<NotificationTargetResult> {
    const ns = this.env?.TENANT
    if (!ns) return Promise.reject(new Error('no TENANT binding'))
    return (ns.get(ns.idFromName(this.tenant)) as unknown as TenantServiceRpc).notificationTarget(this.tenant)
  }

  /** An unguessable token. Not derived from the clock or from data: it must not be predictable. */
  protected token(): string {
    return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  // ───────────────────────── storage ─────────────────────────

  private exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): T[] {
    const cursor = this.ctx.storage.sql.exec<T>(query, ...bindings)
    const rows = cursor.toArray()
    this.counters.sqlRowsWritten += cursor.rowsWritten
    return rows
  }

  private putAlert(a: StoredAlert): void {
    this.exec(`INSERT INTO alert (tenant, fp, body) VALUES (?, ?, ?) ON CONFLICT (tenant, fp) DO UPDATE SET body = excluded.body`, this.tenant, a.fingerprint, JSON.stringify(a))
  }

  private putGroup(g: GroupRt): void {
    this.exec(`INSERT INTO agg_group (tenant, gkey, body) VALUES (?, ?, ?) ON CONFLICT (tenant, gkey) DO UPDATE SET body = excluded.body`, this.tenant, g.key, JSON.stringify(g.body))
  }

  private putMeta(k: string, v: unknown): void {
    this.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, ?, ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v`, this.tenant, k, JSON.stringify(v))
  }

  private getMeta(k: string): unknown {
    const row = this.exec<{ v: string }>(`SELECT v FROM meta WHERE tenant = ? AND k = ?`, this.tenant, k)[0]
    return row ? JSON.parse(row.v) : undefined
  }

  private dropMeta(k: string): void {
    this.exec(`DELETE FROM meta WHERE tenant = ? AND k = ?`, this.tenant, k)
  }

  /** The stored group rows. A config that this release cannot use has no groups in memory, but they are kept. */
  private storedGroups(): Map<string, GroupBody> {
    return new Map(this.exec<{ gkey: string; body: string }>(`SELECT gkey, body FROM agg_group WHERE tenant = ?`, this.tenant).map((r) => [r.gkey, JSON.parse(r.body) as GroupBody]))
  }

  /** A transaction that changes memory along with storage. When it fails, storage is the truth: memory starts again from it. */
  private change<T>(work: () => T): T {
    try {
      return this.ctx.storage.transactionSync(work)
    } catch (e) {
      this.load()
      throw e
    }
  }

  /** Memory from storage. When that fails too, nothing may be decided from what is there: whoever comes next loads again first. */
  private load(): void {
    this.loaded = false
    this.alerts.clear()
    this.silences.clear()
    this.groups.clear()
    const t = this.tenant
    const own = this.storedConfig()
    this.control = (this.getMeta('control_target') as ControlCopy | undefined) ?? null
    this.cfg = effectiveConfig(own, this.control?.target ?? null)
    this.unusable = own !== null && this.cfg === null
    for (const r of this.exec<{ body: string }>(`SELECT body FROM alert WHERE tenant = ?`, t)) {
      const a = JSON.parse(r.body) as StoredAlert
      // An earlier release stored labels of any length.
      this.alerts.set(a.fingerprint, { ...a, ...boundAlert(a.labels, a.annotations) })
    }
    const silences = this.exec<{ id: string; body: string }>(`SELECT id, body FROM silence WHERE tenant = ?`, t).map((r) => ({ id: r.id, s: JSON.parse(r.body) as StoredSilence }))
    // `useSilences` compiles them.
    for (const { id, s } of silences) this.silences.set(id, { ...s, compiled: { id, matchers: [], startsAt: s.input.startsAt, endsAt: s.input.endsAt } })
    this.useSilences()
    if (own === null) this.splitDefault()
    this.joinUnread()
    this.rebuildGroups(this.storedGroups())
    // An earlier release kept the name that a group's receiver had when the group began.
    for (const g of this.groups.values()) g.body.receiver = g.route.receiver
    this.failing = new Map((this.getMeta('failing') as [string, Failure][] | undefined) ?? [])
    this.nextOutboxId = (this.exec<{ top: number | null }>(`SELECT MAX(id) AS top FROM outbox WHERE tenant = ?`, t)[0]?.top ?? 0) + 1
    this.recover()
    this.loaded = true
  }

  /** The rows marked as being sent (`meta` k `sending`). */
  private marked(): number[] {
    return (this.getMeta('sending') as number[] | undefined) ?? []
  }

  private mark(ids: number[]): void {
    if (ids.length > 0) this.putMeta('sending', ids)
    else this.dropMeta('sending')
  }

  /**
   * `startDeliveries` marks the rows it is about to send, and the mark goes once it is known what
   * came of them. One that is there for a request that is not out was left by an object that
   * stopped, or an answer that could not be stored: that request may have arrived.
   */
  private recover(): void {
    const marked = this.marked()
    const out = new Set([...this.out.values()].flat())
    const ids = marked.filter((id) => !out.has(id))
    if (ids.length === 0) return
    this.ctx.storage.transactionSync(() => {
      for (const id of ids) {
        const about = this.exec<{ about: string | null }>(`SELECT about FROM outbox WHERE tenant = ? AND id = ?`, this.tenant, id)[0]?.about
        // A row without one counts as unanswered anyway (`openOf`).
        if (about) this.exec(`UPDATE outbox SET about = ? WHERE tenant = ? AND id = ?`, JSON.stringify({ ...(JSON.parse(about) as About), unanswered: true }), this.tenant, id)
      }
      this.mark(marked.filter((id) => out.has(id)))
    })
  }

  /**
   * An earlier release had all alerts that go to the default destination in one group. Each `alertname`
   * goes on in a group of its own, at the same times, with what that one has told about its alerts;
   * what waits is decided again. So nobody hears anything twice for it.
   */
  private splitDefault(): void {
    const { cfg } = this
    const stored = cfg && this.storedGroups()
    if (!cfg || !stored?.has(`${cfg.root.key}:{}`)) return
    const key = `${cfg.root.key}:{}`
    const old = stored.get(key) as GroupBody
    const members = new Map<string, { labels: Labels; fps: Set<string> }>()
    for (const a of this.alerts.values()) {
      if (!routesOf(cfg, a).includes(cfg.root)) continue
      const labels = groupLabels(cfg.root, a.labels)
      const to = groupKey(cfg.root, labels)
      members.set(to, { labels, fps: (members.get(to)?.fps ?? new Set<string>()).add(a.fingerprint) })
    }
    this.ctx.storage.transactionSync(() => {
      const { heard, n0 } = this.endGroup(key, old)
      for (const [to, { labels, fps }] of members) {
        const of = (x: Heard): Heard => ({ firing: x.firing.filter((fp) => fps.has(fp)), resolved: x.resolved.filter((fp) => fps.has(fp)) })
        const log: GroupBody['log'] = {}
        for (const [integration, e] of heard) {
          const [said, maybe] = [of(e), e.maybe && of(e.maybe)]
          if ([said, maybe ?? said].some((x) => x.firing.length + x.resolved.length > 0)) log[integration] = { ...e, ...said, ...(maybe ? { maybe } : {}) }
        }
        this.putGroup({ key: to, route: cfg.root, body: { ...old, name: old.name ?? key, labels, log, n0 }, members: fps })
      }
    })
  }

  /** Inside a transaction: a stored group goes, with what waits for it. Answers with what its destinations have heard, and the last number it used. */
  private endGroup(key: string, body: GroupBody): { heard: Map<string, LogEntry>; n0: number } {
    const heard = new Map<string, LogEntry>(Object.entries(body.log))
    // The release may have changed while one of these was being sent.
    const sending = new Set(this.marked())
    const waiting = this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? AND gkey = ? ORDER BY id`, this.tenant, key)
    for (const row of waiting) {
      const word = this.lastWord(row, body)
      if (!word) continue
      const { about, last } = word
      heard.set(row.integration, { ...(about.told ?? { firing: [], resolved: [], ts: last.ts, n: last.n }), maybe: mayHaveHeard(sending.has(row.id) ? { ...about, unanswered: true } : about) })
    }
    this.withdraw(waiting, GIVEN_UP.changed)
    this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, this.tenant, key)
    return { heard, n0: Math.max(body.n0 ?? 0, ...Object.values(body.log).map((e) => e.n)) }
  }

  /**
   * A route with an expression that cannot be read has one group (`Route.unread`), where the release that
   * could read it had one for each set of labels. That one goes on with what they have told, so that
   * nobody hears twice of what fires, and everybody hears of its end.
   */
  private joinUnread(): void {
    const unread: Route[] = []
    const visit = (r: Route): void => {
      if (r.unread) unread.push(r)
      r.routes.forEach(visit)
    }
    if (this.cfg) visit(this.cfg.root)
    if (unread.length === 0) return
    const byRoute = new Map<string, [string, GroupBody][]>()
    for (const [key, body] of this.storedGroups()) {
      const list = byRoute.get(body.routeKey)
      if (list) list.push([key, body])
      else byRoute.set(body.routeKey, [[key, body]])
    }
    for (const route of unread) {
      const key = groupKey(route, {})
      const old = byRoute.get(route.key) ?? []
      if (old.every(([k]) => k === key)) continue
      this.ctx.storage.transactionSync(() => {
        const log: GroupBody['log'] = {}
        let last = 0
        for (const [k, body] of old) {
          const { heard, n0 } = this.endGroup(k, body)
          last = Math.max(last, n0)
          for (const [integration, e] of heard) {
            // No alert was in two of them.
            const all = (log[integration] ??= { firing: [], resolved: [], ts: 0, n: 0, maybe: { firing: [], resolved: [] } })
            const add = (to: Heard, from: Heard): void => {
              for (const fp of from.firing) to.firing.push(fp)
              for (const fp of from.resolved) to.resolved.push(fp)
            }
            add(all, e)
            if (e.maybe) add(all.maybe as Heard, e.maybe)
            if (e.at !== undefined) all.at = Math.max(all.at ?? 0, e.at)
            ;[all.ts, all.n] = [Math.max(all.ts, e.ts), Math.max(all.n, e.n)]
          }
        }
        for (const e of Object.values(log)) for (const list of [e.firing, e.resolved]) list.sort()
        const first = old.map(([, body]) => body).reduce((a, b) => (b.anchor < a.anchor ? b : a))
        this.putGroup({ key, route, body: { routeKey: route.key, name: groupName(route, {}), receiver: first.receiver, labels: {}, createdAt: first.createdAt, anchor: first.anchor, log, n0: last }, members: new Set() })
      })
    }
  }

  /** Derive group membership from the routing tree, attaching the stored group rows. */
  private rebuildGroups(bodies: Map<string, GroupBody>): void {
    this.groups.clear()
    this.ungrouped = false
    if (!this.cfg) return
    for (const a of this.alerts.values()) {
      for (const route of routesOf(this.cfg, a)) {
        const labels = groupLabels(route, a.labels)
        const key = groupKey(route, labels)
        let g = this.groups.get(key)
        if (!g) {
          const body = bodies.get(key)
          if (!body) {
            if (!endFor(route, a)) this.ungrouped = true
            continue
          }
          this.groups.set(key, (g = { key, route, body, members: new Set() }))
        }
        g.members.add(a.fingerprint)
      }
    }
  }

  /**
   * Inside a transaction: add entries to a monitor's notification log. One row per monitor,
   * at most `logLimit` entries and no more than fits; what falls off the front is counted in `dropped`.
   */
  private appendLog(monitor: string, entries: TimelineEntry[]): void {
    if (entries.length === 0) return
    const log = this.readLog(monitor)
    log.entries.push(...entries)
    this.writeLog(monitor, log)
  }

  private readLog(monitor: string): Timeline {
    const row = this.exec<{ body: string }>(`SELECT body FROM notify_log WHERE tenant = ? AND monitor = ?`, this.tenant, monitor)[0]
    return row ? (JSON.parse(row.body) as Timeline) : { entries: [], dropped: 0 }
  }

  private writeLog(monitor: string, log: Timeline): void {
    this.exec(`INSERT INTO notify_log (tenant, monitor, body) VALUES (?, ?, ?) ON CONFLICT (tenant, monitor) DO UPDATE SET body = excluded.body`, this.tenant, monitor, historyBody(log, DEFAULT_NOTIFIER_LIMITS.logLimit))
  }

  /** Fingerprints by the monitor that generated them (alerts of plain rules have none). */
  private bySubject(fps: Iterable<string>): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const fp of fps) {
      const a = this.alerts.get(fp)
      for (const m of a ? monitorsOf(a) : []) {
        const list = out.get(m)
        if (list) list.push(fp)
        else if (out.size < DEFAULT_NOTIFIER_LIMITS.maxLogSubjects) out.set(m, [fp])
      }
    }
    return out
  }

  /** Every RPC asks this first: storage this code may not touch, or another tenant's object. */
  private wrongTenant(tenant: string): Refused | null {
    const refused = refusalOf(this.schema)
    if (refused) return refused
    if (!this.loaded) this.load()
    if (this.silencing.until <= this.now()) this.useSilences()
    return this.tenant !== '' && tenant === this.tenant ? null : { status: 'wrong_tenant' }
  }

  // ───────────────────────── control's destination ─────────────────────────

  /**
   * Ask control for the tenant's default destination at most every `CONTROL_REFRESH_MS`, and
   * when it changed, store the copy and route by it (as `setConfig` does). Any failure, and no answer
   * within `controlWaitMs`, keeps the stored copy: a control outage changes no routing. Nothing of it is logged. True when the
   * routing changed: there may be something to send sooner than the alarm is set for (`rearm`).
   */
  private async refreshControl(now: number): Promise<boolean> {
    if (this.tenant === '' || now - this.controlAskedAt < CONTROL_REFRESH_MS) return false
    this.controlAskedAt = now
    let r: NotificationTargetResult
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      r = await Promise.race([
        this.controlTarget(),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('control did not answer in time')), DEFAULT_NOTIFIER_LIMITS.controlWaitMs))),
      ])
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
    if (!r || r.status !== 'ok' || r.v !== CONTROL_SERVICE_VERSION) return false
    const next: ControlCopy = { version: r.version, target: r.target }
    if (JSON.stringify(next) === JSON.stringify(this.control)) return false
    if (this.control === null && next.target === null) return false
    const own = this.storedConfig()
    this.change(() => {
      this.exec(`INSERT OR IGNORE INTO self (one, name) VALUES (1, ?)`, this.tenant)
      this.putMeta('control_target', next)
      this.control = next
      const cfg = effectiveConfig(own, next.target)
      this.adopt(cfg, own !== null && cfg === null, now)
      this.fault('control-commit')
    })
    return true
  }

  /** Whether an alert that began not long ago goes to the default destination, or nowhere because there is none. */
  private asksControl(now: number): boolean {
    if (this.unusable || !this.env?.TENANT) return false
    const fresh = (a: StoredAlert | undefined): boolean => a !== undefined && a.status === 'firing' && a.receivedAt + CONTROL_ASKED_MS > now && !isWatchdog(a)
    if (!this.cfg) return [...this.alerts.values()].some(fresh)
    return [...this.groups.values()].some((g) => g.route.receiver === CONTROL_RECEIVER && [...g.members].some((fp) => fresh(this.alerts.get(fp))))
  }

  // ───────────────────────── another config ─────────────────────────

  /**
   * Inside a transaction: go over to another config; null is none, or one this release cannot use
   * (then everything stored stays as it is, for the release that can). Every destination the config
   * names is then to know what fires, and to hear it once: what it has been told stays with it,
   * wherever it stands now and whatever its receiver is called; a notification that waits for it
   * stays if it still fits (`settle`); and for all others the groups decide again, at once. Nothing
   * more is sent to an address that the tenant took out of its settings.
   */
  private adopt(cfg: CompiledConfig | null, unusable: boolean, now: number): void {
    const t = this.tenant
    const before = this.cfg
    if (before && cfg) this.carryGroups(before, cfg)
    if (cfg) this.lastWords(cfg, now)
    const bodies = this.storedGroups()
    for (const [key, { body }] of this.groups) (bodies.get(key) as GroupBody).receiver = body.receiver
    this.cfg = cfg
    this.unusable = unusable
    this.rebuildGroups(bodies)
    if (unusable) return
    const undone = this.settle(bodies, before)
    for (const [key, body] of bodies) {
      const g = this.groups.get(key)
      if (!g) {
        // Groups the new tree no longer produces go, with their notification log.
        this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, t, key)
        continue
      }
      const { receiver } = g.route
      const moved = before && moves(before.receivers.get(body.receiver) ?? [], cfg?.receivers.get(receiver) ?? [])
      const log: GroupBody['log'] = {}
      let same = receiver === body.receiver && !undone.has(key)
      for (const [integration, entry] of Object.entries(body.log)) {
        // After a config that could not be used, only the place says whose entry it is.
        const to = moved ? moved.get(integration)?.key : receiver === body.receiver ? integration : undefined
        if (to !== integration) same = false
        if (to !== undefined) log[to] = entry
      }
      if (same) continue
      g.body = { ...body, receiver, log, n0: Math.max(body.n0 ?? 0, ...Object.values(body.log).map((e) => e.n)) }
      this.putGroup(g)
    }
    this.groupFiring(now)
    this.takeBackEnds(new Set([...this.alerts.values()].filter((a) => a.status === 'firing').map((a) => a.fingerprint)))
    // One that was answered with a redirect may be taken now.
    for (const { id, about } of this.exec<{ id: number; about: string | null }>(`SELECT id, about FROM outbox WHERE tenant = ? AND status = 'dead'`, t)) {
      const { parked, ...rest } = JSON.parse(about ?? '{}') as About
      if (parked) this.exec(`UPDATE outbox SET status = 'pending', attempts = 0, about = ? WHERE tenant = ? AND id = ?`, JSON.stringify(rest), t, id)
    }
    // Somebody is at work on it: whatever waits is tried now, whenever its next try would have been.
    this.exec(`UPDATE outbox SET next_attempt_at = ? WHERE tenant = ? AND status = 'pending' AND next_attempt_at > ?`, now, t, now)
    for (const [url, f] of this.failing) this.failing.set(url, { ...f, next: now })
    this.putFailing()
    this.forgetFailures()
  }

  /**
   * Inside a transaction, before the config changes to `next`: a route whose place in its list changes
   * takes its groups along, with what they have told and what waits for them. Their stored keys hold
   * the place, as they always have, so that an earlier release finds them too.
   */
  private carryGroups(before: CompiledConfig, next: CompiledConfig): void {
    const to = carried(before.root, next.root)
    const moved = new Map<string, string>()
    for (const g of this.groups.values()) {
      const route = to.get(g.route.key)
      if (route !== undefined && route !== g.route.key) moved.set(g.key, `${route}${g.key.slice(g.route.key.length)}`)
    }
    if (moved.size === 0) return
    const t = this.tenant
    // What is left of a route that goes does not pass for the one that takes its place.
    for (const key of new Set(moved.values())) if (!moved.has(key)) moved.set(key, `${key} (gone)`)
    // Two can change places, so all of them leave before the first one arrives.
    for (const key of moved.keys()) this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, t, key)
    for (const row of this.exec<{ id: number; gkey: string }>(`SELECT id, gkey FROM outbox WHERE tenant = ?`, t)) {
      const key = moved.get(row.gkey)
      if (key !== undefined) this.exec(`UPDATE outbox SET gkey = ? WHERE tenant = ? AND id = ?`, key, t, row.id)
    }
    const groups = [...this.groups.values()]
    this.groups.clear()
    for (const g of groups) {
      const key = moved.get(g.key)
      if (key !== undefined) {
        g.body = { ...g.body, routeKey: to.get(g.route.key) ?? g.body.routeKey, name: nameOf(g) }
        g.key = key
        this.putGroup(g)
      }
      this.groups.set(g.key, g)
    }
  }

  /**
   * Inside a transaction: which of the waiting notifications stay under another config. One whose
   * destination is still there, and gets the same messages, goes on waiting for it, wherever in the
   * list it stands now. Any other is given up on, and its group (`bodies`) takes back that it was
   * decided, so that it decides again for whoever is named now. Answers with the groups that did.
   *
   * `before` is the config the notifications were made under. The alarm does not know it: it looks
   * for what an earlier release left waiting for an address that is gone.
   *
   * A notification for an address that nothing can arrive at stays, as `dead`, and is not tried: it
   * leaves when the address is replaced or there is nothing left to say.
   */
  private settle(bodies: Map<string, GroupBody>, before: CompiledConfig | null): Set<string> {
    const t = this.tenant
    const undone = new Set<string>()
    const given = new Map<string, Waiting[]>()
    const failed: { row: Waiting; failed: string }[] = []
    // Every message carries it.
    const link = !before || before.externalUrl === this.cfg?.externalUrl
    // For one of these a request may be out at this moment.
    const sending = new Set(this.marked())
    for (const row of this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? ORDER BY id`, t)) {
      const body = bodies.get(row.gkey)
      const word = body ? this.lastWord(row, body) : null
      const list = this.cfg?.receivers.get(row.receiver) ?? []
      const was = before?.receivers.get(row.receiver) ?? []
      const from = was.find((i) => i.key === row.integration && i.url === row.url)
      const there = from ? moves(was, list).get(from.key) : byAddress(list, row)
      const to = there && (!from || (link && sameMessages(from, there))) ? there : undefined
      // Where the route has changed, the group tells its new receiver what fires. An end is still told by the notification that was made for it.
      if (to && (!word || word.last.firing.length === 0 || this.groups.get(row.gkey)?.route.receiver === row.receiver)) {
        if (to.key !== row.integration) this.exec(`UPDATE outbox SET integration = ? WHERE tenant = ? AND id = ?`, to.key, t, row.id)
        const why = unsendable(to)
        if (why === null || row.status !== 'pending') continue
        this.exec(`UPDATE outbox SET status = 'dead', last_error = ? WHERE tenant = ? AND id = ?`, why, t, row.id)
        failed.push({ row, failed: why })
        continue
      }
      if (body && word) {
        const { about, last: { ts, n } } = word
        const { told } = about
        const maybe = mayHaveHeard(sending.has(row.id) ? { ...about, unanswered: true } : about)
        body.n0 = Math.max(body.n0 ?? 0, n)
        delete body.log[row.integration]
        // What this destination has been told is still of use while its address is known.
        if (from || there) {
          if (maybe.firing.length + maybe.resolved.length > 0) body.log[row.integration] = { ...(told ?? { firing: [], resolved: [], ts, n }), maybe }
          else if (told) body.log[row.integration] = told
        }
        undone.add(row.gkey)
      }
      const here = list.find((i) => i.key === row.integration)
      const why =
        to ? GIVEN_UP.rerouted
        : there || (here && !was.some((i) => sameDestination(i, here))) ? GIVEN_UP.changed
        : [...(this.cfg?.receivers.values() ?? [])].some((i) => byAddress(i, row)) ? GIVEN_UP.rerouted
        : DESTINATION_REMOVED
      given.set(why, [...(given.get(why) ?? []), row])
    }
    this.markLog(failed)
    for (const [why, rows] of given) this.withdraw(rows, why)
    return undone
  }

  /**
   * Inside a transaction, before the config changes to `next`: a destination that a group will not
   * speak to any more hears from it now which of its alerts are over, if it believes that they fire.
   * Nobody else would say it: the groups of `next` are made of what fires, and tell that.
   */
  private lastWords(next: CompiledConfig, now: number): void {
    if (![...this.alerts.values()].some((a) => a.status === 'resolved' || ownEnd(a))) return
    const speaksTo = new Map<string, Integration[]>()
    for (const a of this.alerts.values()) {
      for (const route of routesOf(next, a)) speaksTo.set(groupKey(route, groupLabels(route, a.labels)), next.receivers.get(route.receiver) ?? [])
    }
    const { open } = this.outboxRows()
    // For one of these a request may be out at this moment.
    const sending = new Set(this.marked())
    const inhibited = this.inhibition()
    const plans: Plan[] = []
    for (const g of this.groups.values()) {
      const leaves = (this.cfg?.receivers.get(g.route.receiver) ?? []).filter((i) => !speaksTo.get(g.key)?.some((to) => sameDestination(i, to)))
      if (leaves.length === 0) continue
      const { resolved, muted } = this.stateOf(g, now, inhibited)
      if (resolved.length === 0) continue
      const decisions: Decision[] = []
      for (const integration of leaves) {
        const o = open.get(slot(g.key, integration.key))
        const d = this.decideFor(g, now, integration, o && sending.has(o.row.id) ? { ...o, about: { ...o.about, unanswered: true } } : o, [], resolved, muted)
        if (d?.do === 'send') decisions.push(this.named(g, now, inhibited, d))
      }
      if (decisions.length > 0) plans.push({ g, tick: now, decisions })
    }
    this.carryOut(plans, now)
  }

  /** Inside a transaction: these alerts fire, so what still waits to say that one of them is over, and has no group that would correct it, goes. */
  private takeBackEnds(firing: Set<string>): void {
    const { loose } = this.outboxRows()
    this.withdraw(loose.filter((row) => row.about !== null && (JSON.parse(row.about) as About).lists.resolved.some((fp) => firing.has(fp))), GIVEN_UP.again)
  }

  // ───────────────────────── grouping and decisions ─────────────────────────

  /** Inside a transaction: every alert that fires is in its groups. */
  private groupFiring(now: number): void {
    for (const a of this.alerts.values()) if (a.status === 'firing') this.joinGroups(a, now)
    this.ungrouped = false
  }

  /** Inside a transaction: make sure the groups a firing alert belongs to exist, and add it to them. */
  private joinGroups(a: StoredAlert, now: number): void {
    if (!this.cfg) return
    for (const route of routesOf(this.cfg, a)) {
      if (endFor(route, a)) continue
      const labels = groupLabels(route, a.labels)
      const key = groupKey(route, labels)
      let g = this.groups.get(key)
      if (!g) {
        // Alertmanager: a new group waits `group_wait`, unless the alert has already been
        // firing for longer than that, in which case it is flushed at once.
        const anchor = a.startsAt + route.groupWaitMs < now ? now : now + route.groupWaitMs
        g = { key, route, body: { routeKey: route.key, name: groupName(route, labels), receiver: route.receiver, labels, createdAt: now, anchor, log: {} }, members: new Set() }
        this.putGroup(g)
        this.groups.set(key, g)
      }
      g.members.add(a.fingerprint)
    }
  }

  /** The latest flush tick of `g` at or before `t`, or null before its first flush. */
  private tickAt(g: GroupRt, t: number): number | null {
    if (t < g.body.anchor) return null
    return g.body.anchor + Math.floor((t - g.body.anchor) / g.route.groupIntervalMs) * g.route.groupIntervalMs
  }

  /** The first flush tick of `g` at or after `t`. */
  private tickAtOrAfter(g: GroupRt, t: number): number {
    if (t <= g.body.anchor) return g.body.anchor
    return g.body.anchor + Math.ceil((t - g.body.anchor) / g.route.groupIntervalMs) * g.route.groupIntervalMs
  }

  /** What is inhibited at which tick, for as long as no alert changes: for one pass over the groups, never kept. */
  private inhibition(): Inhibition {
    const { cfg } = this
    if (!cfg || cfg.inhibit.length === 0) return () => false
    // The times are those of `firingAsOf`.
    const by = inhibitors(cfg.inhibit, () =>
      [...this.alerts.values()].map((a) => ({ fingerprint: a.fingerprint, labels: a.labels, from: a.receivedAt, until: a.status === 'resolved' ? (a.resolvedReceivedAt as number) : Infinity })), (labels) => cfg.answers.rules(labels))
    return (labels, tick) => by(labels, tick) !== null
  }

  private muted(a: StoredAlert, tick: number, inhibited: Inhibition): boolean {
    return this.silencesOf(a.labels, tick).length > 0 || inhibited(a.labels, tick)
  }

  /** The silences that mute an alert at `at`. */
  private silencesOf(labels: Labels, at: number): string[] {
    return mutingAt(this.silencing.of(labels), at)
  }

  /** After a silence has come, gone or ended. */
  private useSilences(): void {
    this.silencing.use(this.silences, this.now())
    for (const [id, s] of this.silences) s.compiled = this.silencing.get(id)
  }

  /** The members of `g` as of `tick`: what fires, what is over, and what is muted. */
  private stateOf(g: GroupRt, tick: number, inhibited: Inhibition): { firing: string[]; resolved: string[]; muted: Set<string> } {
    const firing: string[] = []
    const resolved: string[] = []
    const muted = new Set<string>()
    for (const fp of g.members) {
      const a = this.alerts.get(fp)
      if (!a || a.receivedAt > tick) continue
      if (this.muted(a, tick, inhibited)) muted.add(fp)
      else if (firingAsOf(g.route, a, tick)) firing.push(fp)
      else resolved.push(fp)
    }
    return { firing: firing.sort(), resolved: resolved.sort(), muted }
  }

  /**
   * What a flush of `g` at `tick` does, per integration; nothing for one that needs nothing. This is
   * Alertmanager's pipeline: mute (inhibition, silences), then the dedup stage's `needsUpdate`,
   * against what the destination has been told.
   *
   * A notification that waits is decided again at every later tick, except while it is due: then it
   * is tried first, because it was decided for a tick that has passed and every decision is tried
   * once. `due` is left out to ask what a later tick would do.
   */
  private decide(g: GroupRt, tick: number, open: Outbox['open'], inhibited: Inhibition, due: (row: Waiting) => boolean = () => false): Decision[] {
    const { firing, resolved, muted } = this.stateOf(g, tick, inhibited)
    const out: Decision[] = []
    for (const integration of this.cfg?.receivers.get(g.route.receiver) ?? []) {
      let o = open.get(slot(g.key, integration.key))
      // What it says of the group is not true any more: it must not arrive after the word of the other one.
      const stale = o !== undefined && o.about.lists.firing.length === 0 && (o.about.also === true) !== this.alsoFires(g, tick, inhibited)
      if (o && (o.last.ts === tick || (!stale && due(o.row)))) continue
      // A request for it may be out at this moment.
      if (o && stale && this.marked().includes(o.row.id)) o = { ...o, about: { ...o.about, unanswered: true } }
      const d = this.decideFor(g, tick, integration, o, firing, resolved, muted, stale)
      if (d) out.push(this.named(g, tick, inhibited, d))
    }
    return out
  }

  /**
   * Whether another group that the receiver of `g` knows by the same name has an alert that fires.
   * The parts of an earlier release's one group have its name (`splitDefault`): who keeps one incident
   * for each `groupKey` closes it with the last of them. All others have a name of their own.
   */
  private alsoFires(g: GroupRt, tick: number, inhibited: Inhibition): boolean {
    const { name, receiver, labels } = g.body
    if (name === undefined || name === groupName(g.route, labels)) return false
    return [...this.groups.values()].some((o) => o !== g && o.body.name === name && o.body.receiver === receiver && this.stateOf(o, tick, inhibited).firing.length > 0)
  }

  /** A decision that tells only of ends, with what there is to say of the group (`About.also`). */
  private named(g: GroupRt, tick: number, inhibited: Inhibition, d: Decision): Decision {
    return d.do === 'send' && d.about.lists.firing.length === 0 && this.alsoFires(g, tick, inhibited) ? { ...d, about: { ...d.about, also: true } } : d
  }

  private decideFor(g: GroupRt, tick: number, integration: Integration, open: Open | undefined, firing: string[], over: string[], muted: Set<string>, stale = false): Decision | null {
    const last = g.body.log[integration.key] ?? null
    const told = open ? open.about.told : last && { ...last, maybe: undefined }
    const maybe = open ? mayHaveHeard(open.about) : (last?.maybe ?? { firing: [], resolved: [] })
    const received = (fp: string): number => this.alerts.get(fp)?.receivedAt ?? tick
    // An alert it speaks of began again after this tick, which cannot judge it then.
    if (open && [...open.last.firing, ...open.about.lists.resolved].some((fp) => received(fp) > tick)) return null
    const knows = new Set([...(told?.firing ?? []), ...maybe.firing])
    // An end is told once, and a destination that has missed something is not told the end of what it never heard of.
    const ends = new Set(open ? open.about.lists.resolved : told?.resolved)
    const ended = !integration.sendResolved ? [] : over.filter((fp) => knows.has(fp) || ends.has(fp) === (open !== undefined))
    /** The ends that need not be told after this: `over`, and those that were told and are muted now. */
    const settled = (): string[] => {
      const fires = new Set(firing)
      return union((told?.resolved ?? []).filter((fp) => g.members.has(fp) && !fires.has(fp)), over)
    }
    let news: boolean
    let repeat: string[] | undefined
    if (firing.length === 0) news = ended.some((fp) => knows.has(fp))
    else {
      const takenBack = new Set(maybe.resolved)
      news = !told || !isSubset(firing, told.firing) || ended.length > 0 || firing.some((fp) => takenBack.has(fp))
      if (!news && told && told.ts + g.route.repeatIntervalMs <= tick) {
        // Nothing changed, and `repeat_interval` has passed since the destination was told: again,
        // but only for alerts nobody has acknowledged. An acknowledgement counts from the moment
        // it is stored, whatever tick is being decided: once a person has taken the alert, no
        // repeat for it is decided, not even a late one.
        const untaken = firing.filter((fp) => !this.alerts.get(fp)?.ack)
        if (untaken.length > 0) repeat = untaken
      }
    }
    if (news || repeat) {
      const lists: Heard = { firing: repeat ?? firing, resolved: ended }
      if (open && !stale && same(open.last.firing, firing) && same(open.about.lists.firing, lists.firing) && same(open.about.lists.resolved, ended) && !firing.some((fp) => received(fp) > open.last.ts)) {
        const again = open.row.status === 'dead' && unsendable(integration) === null && this.takenUpAt(open) <= tick
        // As with a repeat: not while somebody has the alerts that it is about.
        return again && !(open.about.parked && ended.length === 0 && firing.every((fp) => this.alerts.get(fp)?.ack)) ? { do: 'revive', integration, open } : null
      }
      const n = Math.max(last?.n ?? 0, g.body.n0 ?? 0) + 1
      return {
        do: 'send', integration, open,
        entry: { firing, resolved: integration.sendResolved ? settled() : [], ts: tick, n },
        about: { n, told, maybe, lists, ...(repeat ? { repeat: true as const } : {}) },
      }
    }
    // A destination that does not want resolutions gets nothing when no alert fires any more, but
    // the log still moves on, as in Alertmanager: it is told when the alert fires again.
    const quiet = !integration.sendResolved && firing.length === 0 && over.length > 0
    if (!open) return quiet && told && told.firing.length > 0 ? { do: 'rest', integration, open, entry: { firing: [], resolved: [], ts: tick, n: told.n + 1 }, why: '' } : null
    const entry: LogEntry = told && !quiet ? { ...told, resolved: settled(), n: open.last.n } : { firing: [], resolved: over, ts: tick, n: open.last.n }
    const { lists } = open.about
    const begun = lists.firing.filter((fp) => !told?.firing.includes(fp))
    const spoken = begun.length > 0 ? begun : open.about.repeat ? lists.firing : lists.resolved
    const why =
      spoken.some((fp) => muted.has(fp)) ? GIVEN_UP.muted
      : begun.length > 0 ? GIVEN_UP.over
      : open.about.repeat ? (firing.length > 0 ? GIVEN_UP.acknowledged : GIVEN_UP.over)
      : spoken.some((fp) => firing.includes(fp)) ? GIVEN_UP.again
      : GIVEN_UP.late
    return { do: 'rest', integration, open, entry, why }
  }

  /** The time from which a tick takes up again one that was given up on. */
  private takenUpAt({ g, about }: Open): number {
    if (!about.parked) return -Infinity
    const { firing, resolved } = about.lists
    const every = firing.length > 0 ? g.route.repeatIntervalMs : END_AGAIN_MS
    return (about.triedAt as number) + (resolved.length > 0 ? Math.min(every, END_AGAIN_MS) : every)
  }

  /** The idempotency key of a decision. Deterministic and independent of attempts: the same decision always yields it. */
  private idemKey(key: string, group: GroupBody, integration: string, e: LogEntry): string {
    const state = hash64(`${e.firing.join(',')}|${e.resolved.join(',')}`)
    // `createdAt` tells apart two lives of the same group key: the log, and with it `n`, starts
    // again when a group empties and is later recreated.
    const seed = `${this.tenant}\n${group.receiver}\n${integration}\n${nameOf({ key, body: group })}\n${group.createdAt}\n${state}\n${e.n}`
    return hash64(seed) + hash64(`viz-notification\n${seed}`)
  }

  /** One flush pass over every group whose tick has come. Decisions and outbox rows commit together. */
  private flush(now: number): void {
    if (!this.cfg) return
    const { open } = this.outboxRows()
    const inhibited = this.inhibition()
    const plans: Plan[] = []
    for (const g of this.groups.values()) {
      const tick = this.tickAt(g, now)
      if (tick === null) continue
      const decisions = this.decide(g, tick, open, inhibited, this.isDue(now))
      if (decisions.length > 0) plans.push({ g, tick, decisions })
    }
    if (plans.length > 0) this.change(() => {
      this.carryOut(plans, now)
      this.fault('flush-commit')
    })
  }

  /** Inside a transaction: decisions become outbox rows, the groups' logs and the monitors' history. */
  private carryOut(plans: Plan[], now: number): void {
    const cfg = this.cfg
    if (!cfg) return
    const t = this.tenant
    const history = new Map<string, TimelineEntry[]>()
    for (const { g, tick, decisions } of plans) {
      const log = { ...g.body.log }
      for (const d of decisions) {
        if (d.do === 'revive') {
          const { parked, ...about } = d.open.about
          this.exec(`UPDATE outbox SET status = 'pending', attempts = 0, next_attempt_at = ?, about = ? WHERE tenant = ? AND id = ?`, now, JSON.stringify(about), t, d.open.row.id)
          continue
        }
        log[d.integration.key] = d.entry
        if (d.open) this.withdraw([d.open.row], d.do === 'rest' ? d.why : GIVEN_UP.replaced)
        if (d.do === 'rest') continue
        const { integration, entry, about } = d
        const listed = [...about.lists.firing, ...about.lists.resolved]
        const alerts = listed.map((fp): PayloadAlert => {
          const a = this.alerts.get(fp) as StoredAlert
          const end = firingAsOf(g.route, a, tick) ? null : endFor(g.route, a)
          return { fingerprint: fp, labels: a.labels, annotations: a.annotations, status: end ? 'resolved' : 'firing', startsAt: a.startsAt, endsAt: end && end.endsAt, value: a.value }
        })
        const group = { groupKey: nameOf(g), receiver: g.route.receiver, groupLabels: g.body.labels, externalUrl: cfg.externalUrl, fires: about.also }
        const cap = integration.maxAlerts > 0 ? Math.min(integration.maxAlerts, DEFAULT_NOTIFIER_LIMITS.maxPayloadAlerts) : DEFAULT_NOTIFIER_LIMITS.maxPayloadAlerts
        const idem = this.idemKey(g.key, g.body, integration.key, entry)
        // Built once, here, and stored: every attempt sends these bytes.
        const cut: string[] = []
        const body =
          integration.kind === 'slack' ? slackPayload(group, alerts, integration.channel, tick, cut)
          : integration.format === 'json' ? jsonPayload(group, alerts, idem, cap)
          : webhookPayload(group, alerts, cap)
        const unreachable = unsendable(integration)
        const address = this.failing.get(integration.url)
        // History, per monitor: who was told what, by which channel, under which key.
        const subjects = this.bySubject(listed)
        const truncatedAlerts = 'truncatedAlerts' in body ? body.truncatedAlerts : Math.max(0, listed.length - SLACK_LINES)
        for (const [monitor, fps] of subjects) {
          const list = history.get(monitor) ?? []
          history.set(monitor, list)
          const tooLong = shortened(fps.map((fp) => this.alerts.get(fp) as StoredAlert), cut)
          list.push({
            // The clock time of the decision, not the tick it was decided for: a repeat
            // released by an un-acknowledgement must read as coming after it.
            at: now, source: 'notifier', kind: 'notified', receiver: g.route.receiver, integration: integration.key, channel: integration.channel,
            status: about.lists.firing.length > 0 ? 'firing' : 'resolved', repeat: about.repeat === true, fingerprints: fps, idempotencyKey: idem, deliveredAt: null,
            failed: unreachable ?? (address && address.n >= cfg.delivery.maxAttempts ? address.why : null),
            ...(truncatedAlerts > 0 ? { truncatedAlerts } : {}), ...(tooLong.length > 0 ? { shortened: tooLong } : {}),
          })
        }
        this.exec(`INSERT INTO outbox (tenant, id, gkey, receiver, integration, url, idem_key, body, status, attempts, created_at, next_attempt_at, last_error, subjects, about)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          t, this.nextOutboxId++, g.key, g.route.receiver, integration.key, integration.url, idem, JSON.stringify(body), unreachable === null ? 'pending' : 'dead',
          d.open?.row.created_at ?? now, now, unreachable, subjects.size > 0 ? JSON.stringify([...subjects.keys()]) : null, JSON.stringify(about))
      }
      g.body = { ...g.body, log }
      this.putGroup(g)
    }
    for (const [monitor, entries] of history) this.appendLog(monitor, entries)
  }

  // ───────────────────────── forgetting ─────────────────────────

  /**
   * When a resolved alert may be forgotten: once every group that holds it has flushed past the
   * resolution. With inhibition rules it stays one more `group_interval` (the longest in the
   * tree): until then some group's latest tick may predate the resolution, and that tick must
   * still see the alert as a firing inhibitor. One that a destination is still `owed` stays until
   * that has been told, for a day at most. The same holds for the tenant's part in one that viz's
   * watchdog shares; null while it fires for everybody.
   */
  private forgetAt(a: StoredAlert, owed: Set<string>): number | null {
    const end = a.status === 'resolved' ? (a.resolvedReceivedAt as number) : ownEnd(a)?.receivedAt
    if (end === undefined) return null
    let at = end + (this.cfg && this.cfg.inhibit.length > 0 ? this.cfg.maxGroupIntervalMs : 0)
    for (const g of this.groups.values()) if (g.members.has(a.fingerprint) && (a.status === 'resolved' || !g.route.watchdog)) at = Math.max(at, this.tickAtOrAfter(g, end))
    return owed.has(a.fingerprint) ? Math.max(at, end + END_KEPT_MS) : at
  }

  /** Groups that have something to decide at the tick that has come: an update arrived exactly on it, or what they would replace is being sent. */
  private undecided(now: number, open: Outbox['open'], inhibited = this.inhibition()): Set<GroupRt> {
    return new Set([...this.groups.values()].filter((g) => {
      const tick = this.tickAt(g, now)
      return tick !== null && this.decide(g, tick, open, inhibited).length > 0
    }))
  }

  /** Alerts whose end is still to be told: to a destination that may believe they fire, and has not accepted what waits for it. */
  private owed(open: Outbox['open']): Set<string> {
    const out = new Set<string>()
    for (const o of open.values()) {
      if (!this.cfg?.receivers.get(o.row.receiver)?.find((i) => i.key === o.row.integration)?.sendResolved) continue
      // What it says itself counts too: an alert can end in the millisecond of its tick, which is decided then.
      for (const fp of [...(o.about.told?.firing ?? []), ...mayHaveHeard(o.about).firing, ...o.about.lists.firing, ...o.about.lists.resolved]) out.add(fp)
    }
    return out
  }

  /**
   * After a flush at `now`, which has decided what there was to decide: resolved alerts that nobody needs any
   * more go, with groups that held nothing else. So do rows that belong to no group (`Outbox`)
   * after a day, as nothing would ever replace them, and what is known of addresses that failed.
   */
  private forget(now: number): void {
    if (this.unusable) return
    const { open, loose } = this.outboxRows()
    const over = [...this.alerts.values()].filter((a) => a.status === 'resolved' || ownEnd(a))
    const owed = over.length > 0 ? this.owed(open) : new Set<string>()
    const gone = over.filter((a) => (this.forgetAt(a, owed) as number) <= now)
    const stale = loose.filter((row) => row.created_at + END_KEPT_MS <= now)
    if (gone.length === 0 && stale.length === 0 && this.failing.size === 0) return
    this.change(() => {
      this.dropAlerts(gone, open)
      this.withdraw(stale, GIVEN_UP.late)
      this.forgetFailures()
    })
  }

  /** Inside a transaction: how long an address has failed says nothing any more once nothing waits for it. */
  private forgetFailures(): void {
    if (this.failing.size === 0) return
    const waiting = new Set(this.pendingRows().map((row) => row.url))
    const over = [...this.failing.keys()].filter((url) => !waiting.has(url))
    if (over.length === 0) return
    for (const url of over) this.failing.delete(url)
    this.putFailing()
  }

  /** Inside a transaction: forget these alerts, of one that viz's watchdog goes on with the tenant's part, and the groups that held nothing else with what still waits for them. */
  private dropAlerts(gone: StoredAlert[], open: Outbox['open']): void {
    for (const a of gone) {
      const { fingerprint } = a
      if (a.status === 'firing') {
        const { others: _gone, ...left } = a
        this.putAlert(left)
        this.alerts.set(fingerprint, left)
        for (const g of this.groups.values()) if (!g.route.watchdog) g.members.delete(fingerprint)
        continue
      }
      this.exec(`DELETE FROM alert WHERE tenant = ? AND fp = ?`, this.tenant, fingerprint)
      this.alerts.delete(fingerprint)
      for (const g of this.groups.values()) g.members.delete(fingerprint)
    }
    for (const g of [...this.groups.values()]) {
      if (g.members.size > 0) continue
      this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, this.tenant, g.key)
      this.groups.delete(g.key)
      this.withdraw([...open.values()].filter((o) => o.g === g).map((o) => o.row), GIVEN_UP.late)
    }
  }

  /** Heartbeat alerts (the dead-man's switch) that were not refreshed in time resolve themselves. */
  private expire(now: number): void {
    const due = [...this.alerts.values()].filter((a) => a.status === 'firing' && a.expiresAt !== null && a.expiresAt <= now)
    if (due.length === 0) return
    const next = due.map((a): StoredAlert => ({ ...a, status: 'resolved', endsAt: a.expiresAt, at: a.expiresAt as number, resolvedReceivedAt: now, expiresAt: null, ack: null }))
    this.ctx.storage.transactionSync(() => {
      for (const a of next) this.putAlert(a)
    })
    for (const a of next) this.alerts.set(a.fingerprint, a)
  }

  // ───────────────────────── what waits ─────────────────────────

  /** What the row's group (`body`) last said to its destination, when this is that notification. */
  private lastWord(row: Waiting, body: GroupBody): { about: About; last: LogEntry } | null {
    const last = body.log[row.integration]
    if (!last || body.receiver !== row.receiver) return null
    if (row.about !== null) {
      const about = JSON.parse(row.about) as About
      return about.n === last.n ? { about, last } : null
    }
    // A row of an earlier release does not say what the destination had been told before: assume that it may have heard of everything.
    if (this.idemKey(row.gkey, body, row.integration, last) !== row.idem_key) return null
    return { about: { n: last.n, told: null, maybe: { firing: union(last.firing, last.resolved), resolved: [] }, lists: { firing: last.firing, resolved: last.resolved } }, last }
  }

  private openOf(row: Waiting): Open | null {
    const g = this.groups.get(row.gkey)
    const word = g && g.route.receiver === row.receiver ? this.lastWord(row, g.body) : null
    return g && word ? { row, g, ...word } : null
  }

  private outboxRows(): Outbox {
    const open: Outbox['open'] = new Map()
    const loose: Waiting[] = []
    for (const row of this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? ORDER BY id`, this.tenant)) {
      const o = this.openOf(row)
      if (o) open.set(slot(row.gkey, row.integration), o)
      else loose.push(row)
    }
    return { open, loose }
  }

  /**
   * When a notification is tried: after its own wait and its address's. One that was never tried
   * does not wait because the address did not want something else, which says nothing about this
   * one; and where nothing answers it waits for a minute at most.
   */
  private dueAt(row: Waiting): number {
    const address = this.failing.get(row.url)
    if (!address) return row.next_attempt_at
    const wait = row.attempts > 0 ? address.next : address.away ? Math.min(address.next, address.at + PROMPT_MS) : 0
    return Math.max(row.next_attempt_at, wait)
  }

  /** It is to be tried now, or is being sent: one that is out stays due until it is answered. */
  private isDue(now: number): (row: Waiting) => boolean {
    return (row) => row.status === 'pending' && this.dueAt(row) <= now
  }

  private putFailing(): void {
    if (this.failing.size > 0) this.putMeta('failing', [...this.failing])
    else this.dropMeta('failing')
  }

  /** Inside a transaction: these are not tried any more. The monitors' history says why, after what the last try brought. */
  private withdraw(rows: Waiting[], why: string): void {
    for (const row of rows) this.exec(`DELETE FROM outbox WHERE tenant = ? AND id = ?`, this.tenant, row.id)
    this.markLog(rows.map((row) => ({ row, failed: [row.last_error ?? this.failing.get(row.url)?.why, why].filter(Boolean).join('; ') })))
  }

  /** Inside a transaction: record on the monitors' history what became of notifications. */
  private markLog(marks: { row: Waiting; deliveredAt?: number; failed?: string }[]): void {
    const byMonitor = new Map<string, Map<string, { deliveredAt?: number; failed?: string }>>()
    for (const { row, ...mark } of marks) {
      for (const monitor of row.subjects ? (JSON.parse(row.subjects) as string[]) : []) {
        byMonitor.set(monitor, (byMonitor.get(monitor) ?? new Map()).set(row.idem_key, mark))
      }
    }
    for (const [monitor, byKey] of byMonitor) {
      const log = this.readLog(monitor)
      let changed = false
      for (const e of log.entries) {
        const mark = e.kind === 'notified' && e.deliveredAt === null ? byKey.get(e.idempotencyKey) : undefined
        if (!mark || e.kind !== 'notified') continue
        const { deliveredAt = null, failed = null } = mark
        if (deliveredAt === null && failed === e.failed) continue
        e.deliveredAt = deliveredAt
        e.failed = failed
        changed = true
      }
      if (changed) this.writeLog(monitor, log)
    }
  }

  // ───────────────────────── delivery ─────────────────────────

  private pendingRows(): Waiting[] {
    return this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? AND status = 'pending' ORDER BY id`, this.tenant)
  }

  /**
   * Begin to send what is due, the least tried first: to several addresses at the same time, so that
   * one that takes a request and does not answer holds up nobody else, and to each of them one after
   * the other. An address that nothing answers at leaves one of the places free, for one that does.
   * What finds no place stays due, and `alarm` comes by again when one is free.
   */
  private startDeliveries(now: number): void {
    if (this.unusable || this.closing) return
    const due = new Map<string, number[]>()
    for (const { id, url } of this.pendingRows().filter(this.isDue(now)).sort((a, b) => a.attempts - b.attempts || a.id - b.id)) {
      if (!this.out.has(url)) due.set(url, [...(due.get(url) ?? []), id])
    }
    const begin = new Map<string, number[]>()
    for (const [url, ids] of due) {
      if (this.out.size + begin.size < DEFAULT_NOTIFIER_LIMITS.maxDeliveries - (this.failing.get(url)?.away ? 1 : 0)) begin.set(url, ids.slice(0, DEFAULT_NOTIFIER_LIMITS.drainBatch))
    }
    if (begin.size === 0) return
    this.mark([...this.marked(), ...[...begin.values()].flat()])
    for (const [url, ids] of begin) this.out.set(url, ids)
    for (const [url, ids] of begin) void this.deliver(url, ids)
  }

  /** Rows for one address, one after the other. It never rejects: what goes wrong is left for the alarm (`outError`). */
  private async deliver(url: string, ids: number[]): Promise<void> {
    try {
      for (const id of ids) {
        if (this.closing) break
        if (!this.loaded) this.load()
        // Read again for every send: while one request is out the config can change, and a waiting row with it.
        const row = this.exec<OutboxRow>(`SELECT * FROM outbox WHERE tenant = ? AND id = ? AND status = 'pending'`, this.tenant, id)[0]
        const to = row ? byAddress(this.cfg?.receivers.get(row.receiver) ?? [], row) : undefined
        if (!row || !to || !this.cfg || this.dueAt(row) > this.now()) continue
        const { delivery } = this.cfg
        const answer = await this.send(row, to, delivery.timeoutMs)
        this.fault('sent')
        if (answer.ok) this.accepted(row, to.url, this.now())
        else this.missed(row, to.url, answer, delivery, this.now())
      }
      this.out.delete(url)
      this.mark(this.marked().filter((id) => !ids.includes(id)))
    } catch (error) {
      // The mark stays: what came of one of them is not known (`recover`).
      this.out.delete(url)
      this.outError ??= { error }
    }
    this.wake()
  }

  /** One request. The secret is read from the config when it is needed; it is never copied into the outbox row. */
  private async send(row: OutboxRow, to: Integration, timeoutMs: number): Promise<Answer> {
    this.counters.attempts++
    // A timer that is cleared as soon as the request settles: `AbortSignal.timeout` would
    // keep the object in memory (and billed) for the full timeout after every send.
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new DOMException('receiver did not answer in time', 'TimeoutError')), timeoutMs)
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'viz-notifier', [IDEMPOTENCY_HEADER]: row.idem_key }
      if (to.secret) headers[SIGNATURE_HEADER] = await signatureHeader(to.secret, this.now(), row.idem_key, row.body)
      const res = await this.fetcher()(to.url, {
        method: 'POST',
        headers,
        body: row.body,
        // The rule for addresses holds for the one that was saved, not for wherever that one points on to.
        redirect: 'manual',
        signal: abort.signal,
      })
      await res.body?.cancel().catch(() => {})
      if (res.ok) return { ok: true }
      const { status } = res
      // Some receivers do their work and then point to where its result can be read.
      const parked = status >= 300 && status < 400
      return {
        ok: false,
        why: `HTTP ${status}${REDIRECTS.has(status) ? ': the receiver points to another address, and viz does not follow; save the address it points to' : ''}`,
        refused: status < 500 && status !== 408 && status !== 429,
        away: isAway(status),
        unanswered: parked || UNANSWERED.has(status),
        parked,
      }
    } catch (e) {
      return { ok: false, why: deliveryError(e), refused: false, away: true, unanswered: true, parked: false }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * What a destination has been told once it accepts this. Alerts that came and went while it did
   * not answer count as told: it need not hear of their end.
   */
  private toldBy({ g, about, last }: Open, at: number): LogEntry {
    const tick = this.tickAt(g, at) ?? last.ts
    const knows = new Set([...(about.told?.firing ?? []), ...about.maybe.firing, ...about.lists.firing])
    const missed = [...g.members].filter((fp) => {
      const a = this.alerts.get(fp) as StoredAlert
      return a.receivedAt <= tick && !firingAsOf(g.route, a, tick) && !knows.has(fp)
    })
    return { ...last, resolved: union(last.resolved, missed), ts: tick, at }
  }

  /** The destination has it: from now on that is what it has been told. */
  private accepted(sent: OutboxRow, url: string, at: number): void {
    // What another address answered may have failed to be stored since this request went out.
    if (!this.loaded) this.load()
    const t = this.tenant
    this.change(() => {
      // The config may have changed while the request was out, and moved the row or removed it. It arrived all the same.
      const row = this.exec<Waiting>(`DELETE FROM outbox WHERE tenant = ? AND id = ? RETURNING ${WAITING}`, t, sent.id)[0]
      const open = row ? this.openOf(row) : null
      if (row && open) {
        const { g } = open
        g.body = { ...g.body, log: { ...g.body.log, [row.integration]: this.toldBy(open, at) } }
        this.putGroup(g)
      }
      // What the same group said earlier must not arrive after it.
      if (row) this.withdraw(this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? AND gkey = ? AND receiver = ? AND integration = ? AND id < ?`, t, row.gkey, row.receiver, row.integration, row.id), GIVEN_UP.replaced)
      this.markLog([{ row: sent, deliveredAt: at }])
      if (this.failing.delete(url)) this.putFailing()
    })
    this.counters.delivered++
  }

  /**
   * A try that did not arrive. It counts against the notification and against the address it was
   * sent to: every notification has its own wait, so one that the receiver chokes on holds up no
   * other, and the address has one, so a receiver that is gone costs the same however much waits
   * for it. One that was answered with a redirect is given up on for the time being (`About.parked`).
   */
  private missed(sent: OutboxRow, url: string, answer: Answer & { ok: false }, delivery: CompiledConfig['delivery'], at: number): void {
    if (!this.loaded) this.load()
    const t = this.tenant
    const { why, refused, away, unanswered, parked } = answer
    this.change(() => {
      const { n, since } = this.failing.get(url) ?? { n: 0, since: at }
      this.failing.set(url, { n: n + 1, since, at, why, away, next: at + waitMs(delivery, n + 1, at - since, sent.idem_key) })
      this.putFailing()
      const failed: { row: Waiting; failed: string }[] = []
      // A row that was moved to another address or withdrawn while the request was out keeps what became of it.
      const row = this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? AND id = ? AND status = 'pending' AND url = ?`, t, sent.id, url)[0]
      if (row) {
        const open = this.openOf(row)
        const attempts = row.attempts + 1
        const lost = refused || attempts >= delivery.maxAttempts
        if (lost || n + 1 === delivery.maxAttempts) failed.push({ row, failed: why })
        if (open || !lost) {
          const about = open ? JSON.stringify({ ...open.about, triedAt: at, ...(unanswered ? { unanswered } : {}), ...(parked ? { parked } : {}) } satisfies About) : row.about
          this.exec(`UPDATE outbox SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, about = ? WHERE tenant = ? AND id = ?`,
            parked ? 'dead' : 'pending', attempts, at + waitMs(delivery, attempts, at - row.created_at, row.idem_key), why, about, t, row.id)
        } else {
          // Nothing will replace it or say that it is out of date, so it is not tried for ever.
          this.exec(`DELETE FROM outbox WHERE tenant = ? AND id = ?`, t, row.id)
        }
      }
      // Whatever waits for this address has not arrived either, and will not soon.
      if (n + 1 === delivery.maxAttempts) for (const other of this.pendingRows()) if (other.url === url && other.id !== sent.id) failed.push({ row: other, failed: why })
      this.markLog(failed)
    })
  }

  // ───────────────────────── the alarm ─────────────────────────

  async alarm(): Promise<void> {
    const refused = refusalOf(this.schema)
    if (refused) {
      // Keep the alarm for the release that owns this storage; touch nothing else.
      await this.ctx.storage.setAlarm(Date.now() + refused.retryAfterMs)
      return
    }
    // A staged trial past its deadline stops by itself (AGENTS.md: timers end at a deadline).
    if (stageExpired(this.env?.VIZ_STAGE_EXPIRES_AT, Date.now())) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    const now = this.now()
    const failures = this.alarmFailures + 1
    // What committed is durable and the rest is decided again, so coming back is safe; just not at once.
    const pause = (): number => this.now() + backoffMs(failures, ALARM_RETRY_BASE_MS, ALARM_RETRY_MAX_MS, `${this.tenant}/alarm`)
    let failed = true
    this.closing = false
    try {
      if (!this.loaded) this.load()
      await this.refreshControl(now)
      // Settled when the config changed; this is for rows an earlier release left without a destination.
      if (!this.unusable) this.change(() => {
        for (const key of this.settle(new Map([...this.groups].map(([k, g]) => [k, g.body])), null)) this.putGroup(this.groups.get(key) as GroupRt)
      })
      this.pass(now)
      // While requests are out, the groups go on looking at their own times, and whoever else is to be told is.
      while (this.out.size > 0) {
        await this.somethingToDo()
        if (!this.loaded) this.load()
        if (this.now() - now >= DEFAULT_NOTIFIER_LIMITS.alarmRunMs) this.closing = true
        await this.refreshControl(this.now())
        this.pass(this.now())
      }
      failed = false
    } finally {
      // To the end: what is out when something fails is still answered, and has to be written down.
      if (this.out.size > 0) this.closing = true
      while (this.out.size > 0) await new Promise<void>((wake) => (this.wake = wake))
      this.outError = null
      this.alarmFailures = failed ? failures : 0
      if (!this.loaded) await this.ctx.storage.setAlarm(pause())
      else {
        try {
          this.recover()
          await this.rearm(this.now(), failed ? pause() : undefined)
        } catch (e) {
          // When there would be something to do cannot be said now, so the alarm comes back and asks again.
          this.alarmFailures = failures
          await this.ctx.storage.setAlarm(pause())
          throw e
        }
      }
    }
  }

  /** What has come due by `now`: alerts that lapse, what the groups decide, requests, and what can be forgotten. */
  private pass(now: number): void {
    if (this.outError) throw this.outError.error
    if (this.silencing.until <= now) this.useSilences()
    this.expire(now)
    if (this.ungrouped) this.change(() => this.groupFiring(now))
    this.flush(now)
    this.fault('flush-committed')
    this.startDeliveries(now)
    this.forget(now)
  }

  /** While requests are out: until one of them has ended, something has changed, or the next thing is due. */
  private async somethingToDo(): Promise<void> {
    const now = this.now()
    const wait = Math.min(this.nextAt(now, this.isDue(now)) - now, CONTROL_REFRESH_MS)
    let timer: ReturnType<typeof setTimeout> | undefined
    await new Promise<void>((wake) => {
      this.wake = wake
      timer = setTimeout(wake, Math.max(0, wait))
    })
    clearTimeout(timer)
  }

  /** One alarm at the earliest time anything can change, but not before `notBefore`; none when nothing can. */
  private async rearm(now: number, notBefore = -Infinity): Promise<void> {
    // While requests are out the alarm is at work. It hears of the change, and sets the next one itself when it ends;
    // this one is for the case that it does not get so far.
    const next = this.nextAt(now)
    const at = this.out.size > 0 ? now : Math.max(next, notBefore)
    this.wake()
    const cur = await this.ctx.storage.getAlarm()
    if (at === Infinity) {
      if (cur !== null) await this.ctx.storage.deleteAlarm()
    } else if (cur !== at && !(this.out.size > 0 && cur !== null && cur <= at)) {
      this.counters.alarmsSet++
      await this.ctx.storage.setAlarm(at)
    }
  }

  /** The earliest time at which there is something to do. `sent` tells which of the waiting notifications do not count, as they are being sent or are next. */
  private nextAt(now: number, sent: (row: Waiting) => boolean = () => false): number {
    let at = this.unusable && this.alerts.size > 0 ? now + UNUSABLE_CONFIG_RETRY_MS : Infinity
    const { open, loose } = this.outboxRows()
    for (const row of [...loose, ...[...open.values()].map((o) => o.row)]) {
      if (row.status !== 'pending' || sent(row)) continue
      // `startDeliveries` takes whatever is due, except under a config this release cannot use: never arm for a time it would pass over.
      at = Math.min(at, this.unusable ? Math.max(this.dueAt(row), now + UNUSABLE_CONFIG_RETRY_MS) : this.dueAt(row))
    }
    const inhibited = this.inhibition()
    if (this.asksControl(now)) at = Math.min(at, Math.max(now, this.controlAskedAt + CONTROL_REFRESH_MS))
    const undecided = this.undecided(now, open, inhibited)
    const owed = this.owed(open)
    for (const a of this.alerts.values()) {
      if (a.status === 'firing' && a.expiresAt !== null) at = Math.min(at, a.expiresAt)
      if (!this.unusable) at = Math.min(at, this.forgetAt(a, owed) ?? Infinity)
    }
    const boundaries: number[] = []
    for (const s of this.silences.values()) {
      if (s.compiled.startsAt > now) boundaries.push(s.compiled.startsAt)
      if (s.compiled.endsAt > now) boundaries.push(s.compiled.endsAt)
    }
    for (const g of this.groups.values()) {
      if (g.body.anchor > now) {
        at = Math.min(at, g.body.anchor)
        continue
      }
      const tick = this.tickAt(g, now) as number
      // What waits for a request that is out is decided once that has ended.
      if (undecided.has(g) && this.decide(g, tick, open, inhibited, sent).length > 0) {
        at = Math.min(at, now)
        continue
      }
      const nextTick = tick + g.route.groupIntervalMs
      if (this.decide(g, nextTick, open, inhibited).length > 0) {
        at = Math.min(at, nextTick)
        continue
      }
      for (const [integration, e] of Object.entries(g.body.log)) {
        // A repeat that is already overdue and still not decided is muted, or waits itself; a
        // silence boundary or an alert change, not the passing of time, is what will release it.
        const repeatAt = this.tickAtOrAfter(g, e.ts + g.route.repeatIntervalMs)
        const o = open.get(slot(g.key, integration))
        if (e.firing.length > 0 && repeatAt > now && !o) at = Math.min(at, repeatAt)
        const again = o?.about.parked && o.row.status === 'dead' ? this.tickAtOrAfter(g, this.takenUpAt(o)) : now
        if (again > now) at = Math.min(at, again)
      }
      for (const b of boundaries) at = Math.min(at, this.tickAtOrAfter(g, b))
    }
    return at
  }

  // ───────────────────────── RPC ─────────────────────────

  /** The config as it was saved, null when the tenant has none of its own. */
  private storedConfig(): unknown {
    return this.getMeta('config') ?? null
  }

  /**
   * The mark of every address in `config` (contracts/rules.ts `WebhookConfig.url`). Random, so it
   * says nothing about the address, and stored, so an address keeps it for as long as the config
   * holds it. One saved by an earlier release gets its marks when it is first shown.
   */
  private marks(config: unknown): Marks {
    const old = new Map((this.getMeta('marks') as [string, string][] | undefined) ?? [])
    const taken = new Set(old.values())
    const fresh = (): string => {
      const mark = crypto.randomUUID().slice(0, 8)
      if (taken.has(mark)) return fresh()
      taken.add(mark)
      return mark
    }
    const marks = new Map<string, string>()
    for (const url of new Set(addressesOf(config))) marks.set(url, old.get(url) ?? fresh())
    if (marks.size !== old.size || [...marks.keys()].some((url) => !old.has(url))) {
      this.putMeta('marks', [...marks])
    }
    return marks
  }

  /** A config somebody sent, with what a read had cut out of it put back, and compiled. */
  private completed(sent: unknown): { ok: true; config: unknown; compiled: CompiledConfig } | { ok: false; errors: ValidationError[] } {
    const stored = this.storedConfig()
    const { config, errors } = keepSecrets(sent, stored, this.marks(stored))
    const compiled = compileConfig(config, this.control?.target ?? null)
    if (compiled.ok && errors.length === 0) return { ok: true, config, compiled: compiled.config }
    return { ok: false, errors: listed([...errors, ...(compiled.ok ? [] : compiled.errors)]) }
  }

  async checkConfig(tenant: string, config: unknown) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const next = this.completed(config)
    return next.ok ? { status: 'ok' as const, receivers: this.summaries(next.compiled), notes: next.compiled.answers.tight() } : { status: 'invalid' as const, errors: next.errors }
  }

  private summaries(cfg: CompiledConfig): ReceiverSummary[] {
    return [...cfg.receivers.keys()].map((name) => receiverSummary(cfg, name))
  }

  /** Forget the tenant's own config: everything goes to control's destination again, or nowhere if it has none. */
  async clearConfig(tenant: string, dryRun = false) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const cfg = effectiveConfig(null, this.control?.target ?? null)
    if (!dryRun && this.storedConfig() !== null) {
      this.change(() => {
        this.dropMeta('config')
        this.marks(null)
        this.adopt(cfg, false, now)
      })
      await this.rearm(now)
    }
    return { status: 'ok' as const, receivers: cfg ? this.summaries(cfg) : [] }
  }

  async setConfig(tenant: string, config: unknown) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const next = this.completed(config)
    if (!next.ok) return { status: 'invalid' as const, errors: next.errors }
    const now = this.now()
    this.change(() => {
      this.exec(`INSERT OR IGNORE INTO self (one, name) VALUES (1, ?)`, this.tenant)
      this.putMeta('config', next.config)
      this.marks(next.config)
      this.adopt(next.compiled, false, now)
    })
    await this.rearm(now)
    return { status: 'ok' as const }
  }

  async ingest(tenant: string, source: string, updates: AlertUpdate[]): Promise<IngestResult> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    // A ruler shard may only speak for its own tenant.
    if (!source.startsWith(`${this.tenant}/`)) return { status: 'wrong_tenant' }
    if (await this.refreshControl(this.now())) await this.rearm(this.now())
    const now = this.now()
    // Later updates in one batch see the earlier ones.
    const staged = new Map<string, StoredAlert>()
    let added = 0
    for (const u of updates) {
      const cur = staged.get(u.fingerprint) ?? this.alerts.get(u.fingerprint)
      const next = applied(cur, u, now, source)
      if (!next) continue
      if (!cur) added++
      staged.set(u.fingerprint, next)
    }
    const excess = added > 0 ? this.alerts.size + added - DEFAULT_NOTIFIER_LIMITS.maxAlerts : 0
    let kept: StoredAlert[] = []
    if (excess > 0) {
      // Alerts that are over and only kept for a destination that does not answer make room, the oldest first.
      kept = [...this.alerts.values()].filter((a) => a.status === 'resolved' && !staged.has(a.fingerprint) && (this.forgetAt(a, new Set()) as number) <= now)
      if (kept.length < excess) return { status: 'overloaded', retryAfterMs: 30_000 }
      kept = kept.sort((a, b) => (a.resolvedReceivedAt as number) - (b.resolvedReceivedAt as number)).slice(0, excess)
    }
    const changes = [...staged.values()]
    if (changes.length === 0) {
      // A batch that comes again may have been stored by a call that ended before it set the alarm.
      await this.rearm(now)
      return { status: 'ok', applied: 0 }
    }
    this.change(() => {
      this.exec(`INSERT OR IGNORE INTO self (one, name) VALUES (1, ?)`, this.tenant)
      if (kept.length > 0) this.dropAlerts(kept, this.outboxRows().open)
      const begun = changes.filter((a) => a.status === 'firing' && this.alerts.get(a.fingerprint)?.status !== 'firing')
      if (begun.length > 0) this.takeBackEnds(new Set(begun.map((a) => a.fingerprint)))
      for (const a of changes) {
        this.putAlert(a)
        this.alerts.set(a.fingerprint, a)
        if (a.status === 'firing') this.joinGroups(a, now)
      }
    })
    await this.rearm(now)
    return { status: 'ok', applied: changes.length }
  }

  async createSilence(tenant: string, silence: SilenceInput) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    let room = this.silencing.roomWith(this.silences, now)
    let errors = validateSilence(silence, now, room)
    if (room.full || (errors.length === 0 && this.silences.size >= DEFAULT_NOTIFIER_LIMITS.maxSilences)) {
      // Expired silences make room first.
      for (const [id, s] of this.silences) {
        if (s.compiled.endsAt <= now) {
          this.exec(`DELETE FROM silence WHERE tenant = ? AND id = ?`, this.tenant, id)
          this.silences.delete(id)
        }
      }
      this.useSilences()
      errors = validateSilence(silence, now, (room = this.silencing.roomWith(this.silences, now)))
      if (this.silences.size >= DEFAULT_NOTIFIER_LIMITS.maxSilences) errors.push({ path: '', message: `this tenant already has ${this.silences.size} silences`, fix: 'Expire silences that are no longer needed.' })
    }
    if (errors.length > 0) return { status: 'invalid' as const, errors }
    const input: SilenceInput = { matchers: silence.matchers, startsAt: silence.startsAt, endsAt: silence.endsAt, createdBy: silence.createdBy, comment: silence.comment }
    const id = hash64(`${this.tenant}\n${now}\n${this.silenceCounter++}\n${JSON.stringify(input)}`)
    this.exec(`INSERT INTO silence (tenant, id, body) VALUES (?, ?, ?)`, this.tenant, id, JSON.stringify({ input, updatedAt: now }))
    this.silences.set(id, { input, updatedAt: now, compiled: { id, matchers: [], startsAt: input.startsAt, endsAt: input.endsAt } })
    this.useSilences()
    await this.rearm(now)
    return { status: 'ok' as const, id }
  }

  async expireSilence(tenant: string, id: string, by = '', dryRun = false) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const s = this.silences.get(id)
    if (!s) return { status: 'not_found' as const }
    const now = this.now()
    if (s.compiled.endsAt > now && !dryRun) {
      const input = { ...s.input, endsAt: now, startsAt: Math.min(s.input.startsAt, now) }
      const stored: StoredSilence = { input, updatedAt: now, subjects: s.subjects }
      this.ctx.storage.transactionSync(() => {
        this.exec(`UPDATE silence SET body = ? WHERE tenant = ? AND id = ?`, JSON.stringify(stored), this.tenant, id)
        for (const monitor of s.subjects ?? []) this.appendLog(monitor, [{ at: now, source: 'notifier', kind: 'silence_expired', by, silenceIds: [id] }])
      })
      this.silences.set(id, { ...stored, compiled: { ...s.compiled, startsAt: input.startsAt, endsAt: now } })
      this.useSilences()
      await this.rearm(now)
    }
    return { status: 'ok' as const }
  }

  // ───────────────────────── acknowledge and silence from an alert ─────────────────────────

  private split(fingerprints: string[]): { hit: StoredAlert[]; skipped: string[] } {
    const hit: StoredAlert[] = []
    const skipped: string[] = []
    for (const fp of new Set(fingerprints)) {
      const a = this.alerts.get(fp)
      if (a && a.status === 'firing') hit.push(a)
      else skipped.push(fp)
    }
    return { hit, skipped }
  }

  /**
   * Somebody has taken these alerts. Recorded on each alert with who and when; from the
   * moment the row is written no repeat notification is decided for an acknowledged alert,
   * until it resolves. Nothing is hidden: the alert stays listed, and a change in its group
   * (a new alert, a resolution) still notifies.
   */
  async acknowledge(tenant: string, fingerprints: string[], by: string, dryRun = false): Promise<AlertActionResult> {
    return this.setAck(tenant, fingerprints, by, true, dryRun)
  }

  /** Give the alerts back: repeats resume, at once if one is overdue. */
  async unacknowledge(tenant: string, fingerprints: string[], by: string, dryRun = false): Promise<AlertActionResult> {
    return this.setAck(tenant, fingerprints, by, false, dryRun)
  }

  private async setAck(tenant: string, fingerprints: string[], by: string, on: boolean, dryRun: boolean): Promise<AlertActionResult> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const { hit, skipped } = this.split(fingerprints)
    // The first acknowledgement stands: a second person acknowledging does not rewrite who took it.
    const changes = hit.filter((a) => Boolean(a.ack) !== on).map((a): StoredAlert => ({ ...a, ack: on ? { by, at: now } : null }))
    const result: AlertActionResult = { status: 'ok', applied: hit.map((a) => a.fingerprint), skipped }
    if (dryRun || changes.length === 0) return result
    this.ctx.storage.transactionSync(() => {
      for (const a of changes) this.putAlert(a)
      for (const [monitor, fps] of this.bySubject(changes.map((a) => a.fingerprint))) {
        this.appendLog(monitor, [{ at: now, source: 'notifier', kind: on ? 'acknowledged' : 'unacknowledged', by, fingerprints: fps }])
      }
      this.fault('ack-commit')
    })
    for (const a of changes) this.alerts.set(a.fingerprint, a)
    await this.rearm(now)
    return result
  }

  /**
   * Silence exactly these alerts for `durationMs`: one Alertmanager-style silence per
   * alert, with an equality matcher for every label the alert carries. The silences start
   * at the current flush tick of the alert's groups, so a notification that is due but not
   * yet decided is already muted. All of them share one undo token.
   */
  async silenceAlerts(tenant: string, fingerprints: string[], durationMs: number, by: string, comment: string, dryRun = false): Promise<SilenceAlertsResult> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 1000 || durationMs > DEFAULT_NOTIFIER_LIMITS.maxSilenceMs) {
      return { status: 'invalid', errors: [{ path: 'duration', message: 'duration must be between 1s and 30d', fix: 'Choose e.g. "15m", "1h" or "4h".' }] }
    }
    const { hit, skipped } = this.split(fingerprints)
    const usable = hit.filter((a) => Object.keys(a.labels).some((k) => LABEL_NAME_RE.test(k) && a.labels[k] !== ''))
    if (this.silences.size + usable.length > DEFAULT_NOTIFIER_LIMITS.maxSilences) {
      return { status: 'invalid', errors: [{ path: '', message: `this tenant already has ${this.silences.size} silences`, fix: 'Expire silences that are no longer needed.' }] }
    }
    const undo = { token: this.token(), until: now + DEFAULT_NOTIFIER_LIMITS.undoWindowMs }
    const made: { id: string; stored: StoredSilence }[] = []
    for (const a of usable) {
      let startsAt = now
      for (const g of this.groups.values()) if (g.members.has(a.fingerprint)) startsAt = Math.min(startsAt, this.tickAt(g, now) ?? now)
      const input: SilenceInput = {
        matchers: Object.keys(a.labels).sort().map((name) => ({ name, value: a.labels[name] as string, isRegex: false, isEqual: true })),
        startsAt, endsAt: now + durationMs, createdBy: by, comment,
      }
      const id = hash64(`${this.tenant}\n${now}\n${this.silenceCounter++}\n${JSON.stringify(input)}`)
      made.push({ id, stored: { input, updatedAt: now, undo, subjects: monitorsOf(a) } })
    }
    const view = (id: string, s: StoredSilence): Silence => ({ id, ...s.input, updatedAt: s.updatedAt, state: 'active' })
    const result: SilenceAlertsResult = {
      status: 'ok', silences: made.map((m) => view(m.id, m.stored)), applied: usable.map((a) => a.fingerprint),
      skipped: [...skipped, ...hit.filter((a) => !usable.includes(a)).map((a) => a.fingerprint)], undoToken: dryRun ? '' : undo.token, undoUntil: undo.until,
    }
    if (dryRun || made.length === 0) return made.length === 0 ? { ...result, undoToken: '' } : result
    this.ctx.storage.transactionSync(() => {
      made.forEach((m, i) => {
        this.exec(`INSERT INTO silence (tenant, id, body) VALUES (?, ?, ?)`, this.tenant, m.id, JSON.stringify(m.stored))
        const fp = (usable[i] as StoredAlert).fingerprint
        for (const monitor of m.stored.subjects ?? []) {
          this.appendLog(monitor, [{ at: now, source: 'notifier', kind: 'silenced', by, until: m.stored.input.endsAt, silenceIds: [m.id], fingerprints: [fp] }])
        }
      })
    })
    for (const m of made) {
      this.silences.set(m.id, { ...m.stored, compiled: { id: m.id, matchers: [], startsAt: m.stored.input.startsAt, endsAt: m.stored.input.endsAt } })
    }
    this.useSilences()
    await this.rearm(now)
    return result
  }

  /**
   * Take back a `silenceAlerts` call while its window is open: the silences are deleted, not
   * ended, so the alerts notify as if the silence had never existed. After the window a
   * silence can only be expired.
   */
  async undoSilence(tenant: string, undoToken: string, by: string, dryRun = false) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const ids = typeof undoToken === 'string' && undoToken !== '' ? [...this.silences.entries()].filter(([, s]) => s.undo?.token === undoToken).map(([id]) => id) : []
    if (ids.length === 0) return { status: 'not_found' as const }
    const until = (this.silences.get(ids[0] as string) as StoredSilence).undo?.until ?? 0
    if (now > until) return { status: 'expired' as const, undoUntil: until }
    if (dryRun) return { status: 'ok' as const, removed: ids }
    this.ctx.storage.transactionSync(() => {
      for (const id of ids) {
        this.exec(`DELETE FROM silence WHERE tenant = ? AND id = ?`, this.tenant, id)
        for (const monitor of this.silences.get(id)?.subjects ?? []) this.appendLog(monitor, [{ at: now, source: 'notifier', kind: 'silence_undone', by, silenceIds: [id] }])
      }
    })
    for (const id of ids) this.silences.delete(id)
    this.useSilences()
    await this.rearm(now)
    return { status: 'ok' as const, removed: ids }
  }

  /** For the monitor views: where a rule's alerts go, and what has happened to each alert. */
  async describe(tenant: string, items: DescribeItem[]) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const cfg = this.cfg
    const { open } = this.outboxRows()
    const inhibition = this.inhibition()
    const results: DescribeResult[] = items.map((item) => {
      const firing = item.fingerprints.flatMap((fp) => this.alerts.get(fp) ?? []).filter((a) => a.status === 'firing')
      const routes = !cfg ? [] : firing.length > 0 ? firing.flatMap((a) => routesOf(cfg, a)) : cfg.answers.routes(item.labels)
      const notAsked = [...new Map((firing.length > 0 ? firing : [item]).flatMap((a) => cfg?.answers.notAsked(a.labels) ?? []).map((x) => [x.label, x])).values()]
      const receivers = cfg ? [...new Set(routes.map((r) => r.receiver))].map((name) => receiverSummary(cfg, name)) : []
      const alerts = item.fingerprints.map((fp): AlertNotifyState => {
        const a = this.alerts.get(fp)
        if (!a || a.status !== 'firing') {
          return { fingerprint: fp, known: false, acknowledged: null, silencedUntil: null, silencedBy: [], inhibited: false, lastNotifiedAt: null, nextRepeatAt: null, lastFailure: null }
        }
        const by = this.silencesOf(a.labels, now)
        const inhibited = inhibition(a.labels, now)
        let last: number | null = null
        let next: number | null = null
        let failure: DeliveryFailure | null = null
        for (const g of this.groups.values()) {
          if (!g.members.has(fp)) continue
          for (const integration of cfg?.receivers.get(g.route.receiver) ?? []) {
            const o = open.get(slot(g.key, integration.key))
            const told = o ? o.about.told : g.body.log[integration.key]
            if (told?.firing.includes(fp)) {
              last = Math.max(last ?? 0, told.at ?? told.ts)
              // What waits is what this destination hears next, not a repeat.
              if (!o) next = Math.min(next ?? Infinity, this.tickAtOrAfter(g, told.ts + g.route.repeatIntervalMs))
            }
            const f = o?.about.lists.firing.includes(fp) ? this.failureOf(o, integration) : null
            if (f && (!failure || f.at > failure.at)) failure = f
          }
        }
        const quiet = Boolean(a.ack) || by.length > 0 || inhibited
        return {
          fingerprint: fp, known: true, acknowledged: a.ack ?? null,
          silencedUntil: by.length > 0 ? Math.max(...by.map((id) => this.silences.get(id)?.compiled.endsAt ?? 0)) : null,
          silencedBy: by, inhibited, lastNotifiedAt: last, nextRepeatAt: quiet ? null : next, lastFailure: failure,
        }
      })
      return { ref: item.ref, receivers, depends: cfg !== null && firing.length === 0 && mayTakeOthers(cfg.root, item.labels), notAsked, alerts }
    })
    return { status: 'ok' as const, results, configured: cfg !== null }
  }

  /** Why what waits has not arrived: its own last try, or a later one of something else at the same address. Null before the first. */
  private failureOf(o: Open, integration: Integration): DeliveryFailure | null {
    const { row, about, g } = o
    const own = row.last_error === null ? undefined : { at: about.triedAt ?? row.created_at, why: row.last_error }
    const address = this.failing.get(row.url)
    const last = address && !(own && own.at >= address.at) ? address : own
    if (!last) return null
    return {
      at: last.at, receiver: row.receiver, integration: integration.key, channel: integration.channel, reason: last.why,
      nextAttemptAt: row.status === 'pending' ? this.dueAt(row) : about.parked ? this.tickAtOrAfter(g, this.takenUpAt(o)) : null,
    }
  }

  async notificationLog(tenant: string, monitorId: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const log = this.readLog(monitorId)
    return { status: 'ok' as const, entries: log.entries, dropped: log.dropped }
  }

  /** Forget the notification history of monitors that were deleted. */
  async dropLogs(tenant: string, monitorIds: string[]) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const gone = new Set(monitorIds)
    // Alerts of a deleted monitor are still held until their resolution has been sent.
    // They stop naming the monitor, so that last notification does not start a new log.
    const orphans = [...this.alerts.values()].filter((a) => monitorsOf(a).some((m) => gone.has(m))).map((a): StoredAlert => ({
      ...a, generator: withoutMonitor(a.generator, gone), ...(a.others ? { others: a.others.map((o) => ({ ...o, generator: withoutMonitor(o.generator, gone) })) } : {}),
    }))
    this.ctx.storage.transactionSync(() => {
      for (const id of monitorIds) this.exec(`DELETE FROM notify_log WHERE tenant = ? AND monitor = ?`, this.tenant, id)
      for (const a of orphans) this.putAlert(a)
    })
    for (const a of orphans) this.alerts.set(a.fingerprint, a)
    return { status: 'ok' as const }
  }

  /** The stored config, safe to show: no secret and no secret-bearing URL leaves this object. */
  async getConfig(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const stored = this.storedConfig()
    return { status: 'ok' as const, config: redactConfig(stored, this.marks(stored)), receivers: this.cfg ? this.summaries(this.cfg) : [], problems: this.cfg ? configProblems(this.cfg) : [], notes: this.cfg?.answers.tight() ?? [] }
  }

  async listSilences(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const problem = this.silencing.problems([...this.alerts.values()].filter((a) => a.status === 'firing').map((a) => a.labels))
    const silences: Silence[] = [...this.silences.entries()].map(([id, s]) => ({
      id, ...s.input, updatedAt: s.updatedAt,
      state: s.compiled.endsAt <= now ? 'expired' : s.compiled.startsAt > now ? 'pending' : 'active',
      problem: problem(id),
    }))
    return { status: 'ok' as const, silences }
  }

  async listAlerts(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const inhibited = this.inhibition()
    const alerts: NotifierAlert[] = [...this.alerts.values()].map((a) => ({
      fingerprint: a.fingerprint,
      labels: a.labels,
      annotations: a.annotations,
      status: a.status,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      silencedBy: this.silencesOf(a.labels, now),
      acknowledged: a.ack ?? null,
      silencedUntil: this.silencesOf(a.labels, now).reduce<number | null>((m, id) => Math.max(m ?? 0, this.silences.get(id)?.compiled.endsAt ?? 0), null),
      inhibited: inhibited(a.labels, now),
      receivers: this.cfg ? [...new Set(routesOf(this.cfg, a).map((r) => r.receiver))] : [],
    }))
    return { status: 'ok' as const, alerts }
  }

  async outbox(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const marks = this.marks(this.storedConfig())
    const entries: OutboxEntry[] = this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? ORDER BY id LIMIT 1000`, this.tenant).map((r) => ({
      id: r.id, groupKey: r.gkey, receiver: r.receiver, integration: r.integration, url: shownAddress(r.url, marks), idempotencyKey: r.idem_key,
      status: r.status as 'pending' | 'dead', attempts: r.attempts, createdAt: r.created_at, nextAttemptAt: r.status === 'pending' ? this.dueAt(r) : r.next_attempt_at, lastError: r.last_error,
    }))
    return { status: 'ok' as const, entries }
  }

  async health(tenant: string): Promise<({ status: 'ok' } & NotifierHealth) | Refused> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const o = this.exec<{ pending: number; dead: number; oldest: number | null }>(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending, COALESCE(SUM(status = 'dead'), 0) AS dead,
        MIN(CASE WHEN status = 'pending' THEN created_at END) AS oldest FROM outbox WHERE tenant = ?`, this.tenant)[0]
    let firing = 0
    for (const a of this.alerts.values()) if (a.status === 'firing') firing++
    return {
      status: 'ok',
      tenant: this.tenant,
      nowMs: now,
      alerts: { firing, resolved: this.alerts.size - firing },
      groups: this.groups.size,
      silences: this.silences.size,
      outboxDepth: o?.pending ?? 0,
      oldestUndeliveredAgeMs: o?.oldest === null || o?.oldest === undefined ? null : Math.max(0, now - o.oldest),
      deadLetters: o?.dead ?? 0,
      alarmAtMs: await this.ctx.storage.getAlarm(),
      counters: { ...this.counters },
    }
  }
}
