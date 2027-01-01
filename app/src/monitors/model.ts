/**
 * Monitors, as the views say them: the order of the list, each state as a mark and words, the
 * one time each event has, the history as sentences, the text forms, and the rules the two
 * actions follow (who may act, when an undo is still open, which answer may be painted).
 * Pure: the views and the tests use the same functions.
 */
import { PromApiError } from '../api/client'
import { errorKind } from '../api/errors'
import { ACK_SCOPE, type DeliveryFailure, type Monitor, type MonitorDocument, type MonitorFilter, type MonitorState, type RenderedAlerts, type TimelineEntry } from '../api/monitors'
import { LOCAL, spanWords, type Zone } from '../lib/timeInput'
import { inferUnit, type UnitId } from '../lib/units'
import { chartUnit, figureWords, writtenWords } from '../charts/spec'

export interface MonitorsSearch {
  id?: string
  filter?: MonitorFilter
  from?: string
  to?: string
}

const FILTERS: MonitorFilter[] = ['all', 'attention', 'silenced']
const ID = /^(mon|r)_[0-9a-f]{16}$/
const SPEC = /^(now(-\d+[smhdwy])*|\d{10,14})$/

/** The address of the monitors views: `filter` for the list (the default, "attention", is left out), `id`, `from` and `to` for one monitor. */
export function parseMonitorsSearch(raw: Record<string, unknown>): MonitorsSearch {
  const out: MonitorsSearch = {}
  if (typeof raw.id === 'string' && ID.test(raw.id)) out.id = raw.id
  if (typeof raw.filter === 'string' && (FILTERS as string[]).includes(raw.filter) && raw.filter !== 'attention') out.filter = raw.filter as MonitorFilter
  for (const k of ['from', 'to'] as const) {
    const v = raw[k]
    const s = typeof v === 'number' ? String(v) : v
    if (typeof s === 'string' && SPEC.test(s)) out[k] = s
  }
  return out
}
export const filterOf = (s: MonitorsSearch): MonitorFilter => s.filter ?? 'attention'
/** The range around now a monitor's chart shows unless the address says otherwise. */
export const DEFAULT_RANGE = { from: 'now-3h', to: 'now' } as const

/**
 * Attention first: what fires and nobody has; then what cannot be checked, because nobody will be told of what it would find and nobody
 * chose that (design review of the platform, finding 13); then what fires and somebody has, what is pending, and what is quiet.
 */
const RANK: Record<MonitorState, number> = { firing: 0, no_data: 1, error: 2, pending: 5, warming: 6, unknown: 7, ok: 8 }
const rank = (m: Monitor) => (handled(m) && RANK[m.state] < 2 ? RANK[m.state] + 3 : RANK[m.state])
export const NEEDS_ATTENTION = new Set<MonitorState>(['firing', 'pending', 'no_data', 'error'])

/** Whether someone has the monitor: every firing alert acknowledged, or every alert silenced. */
export const handled = (m: Monitor) => m.acknowledged !== null || m.silencedUntil !== null

export function sortMonitors(list: readonly Monitor[]): Monitor[] {
  return [...list].sort((a, b) => rank(a) - rank(b) || Number(handled(a)) - Number(handled(b)) || (a.firingSince ?? a.activeAt ?? Infinity) - (b.firingSince ?? b.activeAt ?? Infinity) || a.name.localeCompare(b.name, 'en'))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** One time for one event, everywhere: "13:07" today, "18 Nov 13:07" another day (with the year another year). To the minute. */
export function when(ms: number, nowMs: number, zone: Zone = LOCAL): string {
  const wall = (t: number) => new Date(t + zone.offsetMin(t) * 60_000)
  const d = wall(ms)
  const n = wall(nowMs)
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  if (d.getUTCFullYear() === n.getUTCFullYear() && d.getUTCMonth() === n.getUTCMonth() && d.getUTCDate() === n.getUTCDate()) return hm
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${d.getUTCFullYear() === n.getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`} ${hm}`
}
/** How long, at most two parts: "2 h 9 min", "40 s". */
export const lasted = (ms: number) => spanWords(Math.max(1, Math.round(ms / 1000)) >= 60 ? Math.floor(ms / 60_000) * 60 : Math.max(1, Math.round(ms / 1000)))

/**
 * Who did something, as a person reads it: "you" for whoever holds this tab's key (`me`: every way the API writes it, session.tsx
 * `namesOfKey`), else the key's name when the API gives one, else its id as Settings shows it ("viz_…" and its public part).
 */
export function who(a: { by?: string; byName?: string } | null | undefined, me: readonly string[]): string {
  if (!a?.by) return 'someone'
  if (me.includes(a.by)) return 'you'
  if (a.byName) return a.byName
  const id = a.by.replace(/^key:/, '')
  return id !== a.by && /^[A-Za-z0-9]{16}$/.test(id) ? `viz_${id}` : id
}

export interface StatusWords {
  /** The status component's `data-state`: severity (critical, warn, ok, info), disposition (ack, silenced), or none (the dash: unknown). */
  mark: 'critical' | 'warn' | 'ok' | 'info' | 'ack' | 'silenced' | ''
  /** The word or words, never coloured; parts in `qty` are times or durations (`vz-qty`), one in `strong` is what matters most of a longer text. */
  parts: { text: string; qty?: boolean; strong?: boolean }[]
}
const words = (mark: StatusWords['mark'], ...parts: (string | [string])[]): StatusWords => ({ mark, parts: parts.map((p) => (Array.isArray(p) ? { text: p[0], qty: true } : { text: p })) })
export const plain = (s: StatusWords) => s.parts.map((p) => p.text).join('')

/**
 * The monitor without the silences that have ended by `nowMs`. The last reading still has them when nothing has been read since, and it
 * is known since then when they end. The same object when none has.
 */
export function withoutEnded(m: Monitor, nowMs: number): Monitor {
  const ended = (until: number | null) => until !== null && until <= nowMs
  if (!ended(m.silencedUntil) && !m.alerts.some((a) => ended(a.silencedUntil))) return m
  const open = (until: number | null) => (ended(until) ? null : until)
  return { ...m, silencedUntil: open(m.silencedUntil), alerts: m.alerts.map((a) => ({ ...a, silencedUntil: open(a.silencedUntil) })) }
}

/** The next moment at which something said of these monitors is over without a reading: a silence ends, or one fires if it holds. Null: none does. */
export function nextTurn(list: readonly Monitor[], nowMs: number): number | null {
  const times = list.flatMap((m) => [m.silencedUntil, ...m.alerts.flatMap((a) => [a.silencedUntil, a.state === 'pending' ? a.firesAt : null])]).filter((t): t is number => t !== null && t > nowMs)
  return times.length ? Math.min(...times) : null
}

/**
 * A monitor's state as the list says it, in its row: the mark and the words. Someone's
 * acknowledgement or silence takes the mark (neutral) and the row says both facts
 * ("Acknowledged, firing since 13:07"); the red marks are exactly the ones nobody has.
 * `page`: the monitor's own state line, which keeps its own words and only takes the mark.
 * `seenAt`: when the monitor was last read, on a page that cannot read it now. What it does since is not known, so the line says what
 * it did then, and no time is counted past it. What was to come by now is not said, here or in the list.
 */
export function stateWords(m: Monitor, nowMs: number, page = false, seenAt: number | null = null): StatusWords {
  const since = m.firingSince ?? m.activeAt
  const then = page && seenAt !== null ? seenAt : null
  const dur: (string | [string])[] = page && since !== null ? [' (', [lasted((then ?? nowMs) - since)], ')'] : []
  const at: (string | [string])[] = then === null ? [] : [' at ', [when(then, nowMs)]]
  /** "Was firing at 10:24, since 09:47". */
  const was = (words: string): (string | [string])[] => [words, ...at, ', since ']
  const disposition: StatusWords['mark'] = m.silencedUntil !== null ? 'silenced' : m.acknowledged !== null ? 'ack' : ''
  const prefix: (string | [string])[] = page || !disposition ? [] : disposition === 'silenced' ? ['Silenced until ', [when(m.silencedUntil!, nowMs)] as [string], ', '] : ['Acknowledged, ']
  const lower = (s: string) => (prefix.length ? s[0]!.toLowerCase() + s.slice(1) : s)
  switch (m.state) {
    case 'firing':
      if (then !== null) return words(disposition || 'critical', ...was('Was firing'), [when(since!, nowMs)], ...dur)
      return words(disposition || 'critical', ...prefix, lower('Firing since '), [when(since!, nowMs)], ...dur)
    case 'no_data': {
      const firing = m.alerts.some((a) => a.state === 'firing')
      if (then !== null) return words(disposition || (firing ? 'critical' : 'warn'), ...was(`Had no data${firing ? ' and was firing' : ''}`), [when(since ?? then, nowMs)], ...dur)
      return words(disposition || (firing ? 'critical' : 'warn'), ...prefix, lower(`No data${firing ? ', firing' : ''} since `), [when(since ?? nowMs, nowMs)], ...dur)
    }
    case 'pending': {
      const fires = m.alerts.map((a) => a.firesAt).filter((t): t is number => t !== null && t > nowMs)
      if (then !== null) return words('warn', ...was('Was pending'), [when(since!, nowMs)])
      return words('warn', 'Pending since ', [when(since!, nowMs)], ...(fires.length ? ['. Fires at ', [when(Math.min(...fires), nowMs)] as [string], ' if it holds'] : []))
    }
    case 'error':
      // It is not known to be past its threshold, so it is not critical; and nobody is told while it lasts, so it is not quiet either. The page says the reason among its facts.
      if (then !== null) return words('warn', 'Could not be checked', ...at)
      return words('warn', page || !m.lastError ? 'Cannot be checked' : `Cannot be checked: ${m.lastError.replace(/[.\s]+$/, '')}`)
    case 'ok':
      return then !== null ? words('ok', 'Was not firing', ...at) : words('ok', 'Not firing')
    case 'warming':
      return then !== null ? words('info', 'Was warming up', ...at) : words('info', 'Warming up')
    default:
      return then !== null ? words('', 'Had not been checked', ...at) : words('', 'Not checked yet')
  }
}

/** One of a receiver's destinations, in words: "Slack #checkout-oncall", "a webhook". */
const wayWords = (kind: string, channel: string | null | undefined) => `${kind === 'slack' ? 'Slack' : kind === 'webhook' ? 'a webhook' : kind || 'an integration'}${channel ? ` ${channel}` : ''}`

/** Who is told, in words: "checkout-oncall (Slack #checkout-oncall)", or that nobody is and why. */
export function receiverWords(m: Monitor): string {
  if (m.notifies.length === 0) return m.notify ? `Nobody: the receiver ${m.notify} is not set up` : 'Nobody: no receiver is set'
  return m.notifies
    .map((r) => {
      const ways = r.integrations.map((i) => wayWords(i.kind ?? '', i.channel))
      return ways.length ? `${r.name} (${ways.join(', ')})` : r.name
    })
    .join(', ')
}

/** The same as a sentence without its full stop: "Notifies checkout-oncall (Slack #checkout-oncall)", "Nobody is told: no receiver is set". */
const notifiesWords = (m: Monitor) => (m.notifies.length ? `Notifies ${receiverWords(m)}` : receiverWords(m).replace(/^Nobody:/, 'Nobody is told:'))

/** What is wrong with a place the monitor notifies, as the API says it, each with the mark. */
const troubles = (m: Monitor): StatusWords[] =>
  m.notifies.flatMap((r) => r.integrations.filter((i) => i.problem).map((i) => words('warn', `${r.name} (${wayWords(i.kind ?? '', i.channel)}): ${i.problem!.replace(/[.\s]+$/, '')}.`)))

/**
 * That a route to somebody was left out, because a label is too long for the patterns of the settings; null when none was. Each label is
 * named. `gone`: the monitor was deleted, so nothing is said of when it fires.
 */
export function leftOutWords(m: Monitor, gone = false): StatusWords | null {
  const firing = m.alerts.some((a) => a.state === 'firing')
  if (m.notifiesNotAsked.length === 0 || (gone && !firing)) return null
  const why = m.notifiesNotAsked.map(({ label, characters, expressions: n }) => ` The label ${label} is too long (${characters.toLocaleString('en-US')} characters) to compare with the ${n === 1 ? 'pattern' : `${n.toLocaleString('en-US')} patterns`} in the notification settings. Shorten the label, or use ${n === 1 ? 'a simpler pattern' : 'fewer patterns'} for it.`)
  return { mark: 'warn', parts: [{ text: firing ? 'Somebody may not have been told.' : 'Somebody may not be told when this fires.', strong: true }, { text: why.join('') }] }
}

/** What became of telling somebody that a monitor fires: of its present firing only. */
export interface Telling {
  /** Who took a notification, and when the last of them did. */
  arrived: { to: string; at: number } | null
  /** The newest that did not arrive and that no later one to the same destination made good, and why; `more`: how many other destinations that is true of. */
  failed: { to: string; at: number; reason: string; more: number; nextAt: number | null } | null
  /** Queued, without an answer yet. */
  waiting: { to: string; at: number } | null
}

/**
 * Who has been told of the present firing. `entries` is the monitor's history, null when it has not been read.
 *
 * A ruler from before D112 sets an alert's `lastNotifiedAt` when it queues a notification, whatever becomes of it, so that is never read
 * as "notified": its history says for each notification whether it arrived, and without the history nothing is claimed. A ruler with D112
 * says it beside the alert: `lastNotifiedAt` is when a destination took one, `lastFailure` the last try that did not arrive.
 */
export function telling(m: Monitor, entries: readonly TimelineEntry[] | null): Telling {
  const firing = m.alerts.filter((a) => a.state === 'firing')
  const none: Telling = { arrived: null, failed: null, waiting: null }
  if (firing.length === 0) return none
  const least = (xs: (number | null)[]) => xs.reduce<number | null>((min, x) => (x !== null && (min === null || x < min) ? x : min), null)
  const to = (receiver: string, integration: string, channel: string | null | undefined) => `${receiver || 'a receiver'} (${wayWords(integration.replace(/\[\d+\]$/, ''), channel)})`
  // The history's notifications of this firing, by destination: the last one, and the last that arrived.
  const last = new Map<string, { to: string; entry: TimelineEntry; arrivedAt: number | null }>()
  for (const e of entries ?? []) {
    if (e.kind !== 'notified' || e.status === 'resolved') continue
    if (!firing.some((a) => e.at >= (a.firingSince ?? a.activeAt) && (e.fingerprints?.includes(a.fingerprint) ?? true))) continue
    const key = JSON.stringify([e.receiver, e.integration, e.channel])
    last.set(key, { to: to(e.receiver ?? '', e.integration ?? '', e.channel), entry: e, arrivedAt: e.deliveredAt ?? last.get(key)?.arrivedAt ?? null })
  }
  const destinations = [...last.values()]
  const took = destinations.filter((d) => d.arrivedAt !== null)
  const open = destinations.filter((d) => d.entry.deliveredAt == null)
  const newest = <T extends { entry: TimelineEntry }>(xs: T[]) => xs.reduce<T | null>((a, b) => (a === null || b.entry.at >= a.entry.at ? b : a), null)
  const waiting = newest(open.filter((d) => !d.entry.failed))
  const said = firing.map((a) => a.lastFailure)
  if (said.every((f) => f !== undefined)) {
    const f = said.reduce<DeliveryFailure | null>((a, b) => (b && (a === null || b.at > a.at) ? b : a), null)
    const at = firing.reduce<number | null>((max, a) => (a.lastNotifiedAt !== null && (max === null || a.lastNotifiedAt > max) ? a.lastNotifiedAt : max), null)
    return {
      arrived: at === null ? null : { to: took.length ? took.map((d) => d.to).join(', ') : receiverWords(m), at },
      failed: f && { to: to(f.receiver, f.integration, f.channel), at: f.at, reason: f.reason, more: Math.max(0, open.filter((d) => d.entry.failed).length - 1), nextAt: f.nextAttemptAt },
      waiting: f || !waiting ? null : { to: waiting.to, at: waiting.entry.at },
    }
  }
  const lost = open.filter((d) => d.entry.failed)
  const failed = newest(lost)
  return {
    arrived: took.length ? { to: took.map((d) => d.to).join(', '), at: Math.max(...took.map((d) => d.arrivedAt!)) } : null,
    // It is told again when it repeats: until then nobody is.
    failed: failed && { to: failed.to, at: failed.entry.at, reason: failed.entry.failed!, more: lost.length - 1, nextAt: least(firing.map((a) => a.nextRepeatAt)) },
    waiting: waiting && { to: waiting.to, at: waiting.entry.at },
  }
}

/** Why a notification did not arrive, for somebody who does not know the codes: "the receiver refused it (HTTP 405)". Any other reason is the API's own words. */
export function reasonWords(reason: string): string {
  const http = /^HTTP (\d{3})(?:: (.+))?$/.exec(reason)
  if (!http) return reason
  const what = http[2] ?? (http[1]! >= '500' ? 'the receiver failed' : 'the receiver refused it')
  return `${what} (HTTP ${http[1]})`
}

/** What follows "Notified somebody": when, and when they are told again. A monitor that was deleted (`gone`) repeats nothing. */
function sinceNotified(m: Monitor, arrivedAt: number, nowMs: number, gone = false): (string | [string])[] {
  const at = (ms: number): [string] => [when(ms, nowMs)]
  if (gone) return [' at ', at(arrivedAt)]
  const repeats = m.alerts.map((a) => (a.state === 'firing' ? a.nextRepeatAt : null)).filter((x): x is number => x !== null && x > nowMs)
  // Silenced, not acknowledged: nobody has it (review round 4, n-o1).
  const next: (string | [string])[] = m.acknowledged ? ['; no repeats while it is acknowledged'] : m.silencedUntil !== null ? ['; no repeats while it is silenced (until ', at(m.silencedUntil), ')'] : repeats.length ? ['; repeats at ', at(Math.min(...repeats))] : []
  return [' at ', at(arrivedAt), ...next]
}

/**
 * While nobody can say yet whether a notification arrived (`telling` without a history), how much longer the head's "Notifies …" will
 * most likely be once it can: the page keeps that much room, so that nothing under the head moves when the history comes. Never shown.
 */
export function roomForNotified(m: Monitor, nowMs: number): StatusWords | null {
  const t = telling(m, null)
  const queued = m.alerts.flatMap((a) => (a.state === 'firing' && a.lastNotifiedAt !== null ? [a.lastNotifiedAt] : []))
  return t.arrived || t.failed || t.waiting || queued.length === 0 || m.state === 'error' ? null : words('', ...sinceNotified(m, Math.max(...queued), nowMs))
}

/**
 * The head's sentences about who has been told, each with its mark; a page draws them as `Words`, a text form as plain text. `gone`: the
 * monitor was deleted, so what it was going to do is not said. `seenAt`: as `stateWords` takes it.
 */
export function tellingWords(m: Monitor, t: Telling, nowMs: number, gone = false, seenAt: number | null = null): StatusWords[] {
  const out = troubles(m)
  const everywhere = out.length > 0 && m.notifies.every((r) => r.integrations.every((i) => i.problem))
  const at = (ms: number): [string] => [when(ms, nowMs)]
  if (t.failed) {
    const f = t.failed
    const nobody = !t.arrived && !t.waiting && !handled(m)
    // Said once: with "Nobody had been told by …" where that stands.
    const next = !gone && f.nextAt !== null && f.nextAt > nowMs && !(nobody && seenAt !== null)
    out.push(words('warn', `Could not notify ${f.to}${f.more ? ` and ${f.more} more` : ''} at `, at(f.at), `: ${reasonWords(f.reason)}`, ...(next ? ['; the next try is at ', at(f.nextAt!)] : []), '.', ...(nobody ? nobodyWords(f.nextAt, nowMs, gone, seenAt) : [])))
  }
  if (t.waiting) out.push(words('', `Notifying ${t.waiting.to} since `, at(t.waiting.at), '; it has not arrived yet.'))
  if (t.arrived) {
    out.push(words('', `Notified ${t.arrived.to}`, ...sinceNotified(m, t.arrived.at, nowMs, gone), '.'))
  }
  if (!t.arrived && !t.failed && !t.waiting && !everywhere && !gone) out.push(m.state === 'error' ? words('', 'Nobody is told until it can be checked again.') : words('', `${notifiesWords(m)}.`))
  return out
}

/**
 * After a notification that did not arrive, when nobody else was told: that, and what to do now. Whether somebody has been told since the
 * last reading (`seenAt`) is not known, and where another try was due since then it may have arrived: so they are asked first.
 */
function nobodyWords(nextAt: number | null, nowMs: number, gone: boolean, seenAt: number | null): (string | [string])[] {
  if (seenAt === null) return [gone ? ' Nobody had been told.' : ' Nobody has been told. Tell them yourself, or correct the receiver.']
  const by: (string | [string])[] = [' Nobody had been told by ', [when(seenAt, nowMs)]]
  if (gone) return [...by, '.']
  if (nextAt === null) return [...by, '. Tell them yourself, or correct the receiver.']
  return [...by, `; another try ${nextAt > nowMs ? 'is' : 'was'} due at `, [when(nextAt, nowMs)], '. Ask them, or tell them yourself.']
}

/** An alert's state before its time, in the table and in the text. `past`: on a page that cannot read it now, so it is said of then. */
export function alertState(a: Pick<Monitor['alerts'][number], 'state' | 'noData'>, past: boolean): string {
  if (a.state !== 'firing') return past ? 'Was pending, since ' : 'Pending since '
  if (a.noData) return past ? 'Had no data and was firing, since ' : 'No data, firing since '
  return past ? 'Was firing, since ' : 'Firing since '
}

/** In a list's row, where somebody could not be told: who and why. Null when the API says nothing of it. */
export function notToldWords(m: Monitor): StatusWords | null {
  const f = telling(m, null).failed
  return f && words('warn', `Could not notify ${f.to}${f.more ? ` and ${f.more} more` : ''}: ${reasonWords(f.reason)}`)
}

/** Two label sets are the same alert's: the same names with the same values. */
export function sameLabels(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && a[k] === b[k])
}

/**
 * The monitor page's message row, for the monitor's latest firing entry (`fired`).
 * - `ruler`: the ruler's own rendering of the `summary` annotation, for the live alert with the
 *   entry's labels (`rendered`, from `getRenderedAlerts`). The ruler renders annotations again at
 *   every evaluation, as Prometheus does, so this is the text as of `at`, which is what a
 *   notification sent now carries. It is never called "as sent": history keeps no message.
 * - `here`: no such text (the alert is no longer listed, or the ruler could not be read), so the
 *   template is filled in by this app, with the entry's own value and labels, and labelled so.
 * - otherwise the row says why there is no message.
 * `rendered` is undefined while it is being asked for, null when it could not be read.
 */
export type MessageRow =
  | { kind: 'ruler'; text: string; at: number | null }
  | { kind: 'here'; text: string; at: number }
  | { kind: 'none'; text: string }
export function messageRow(template: string, fired: TimelineEntry | undefined, rendered: RenderedAlerts | null | undefined, hasDoc: boolean): MessageRow {
  if (!hasDoc) return { kind: 'none', text: 'Loading the history.' }
  if (!fired) return { kind: 'none', text: 'Not sent: it has not fired.' }
  if (rendered === undefined) return { kind: 'none', text: 'Loading the message.' }
  const labels = fired.labels ?? {}
  const live = rendered?.alerts.find((a) => sameLabels(a.labels, labels) && typeof a.annotations.summary === 'string')
  if (live) return { kind: 'ruler', text: live.annotations.summary!, at: rendered!.lastEvaluationMs }
  const filled = fired.noData ? null : renderMessage(template, fired.value ?? null, labels)
  if (filled !== null) return { kind: 'here', text: filled, at: fired.at }
  return { kind: 'none', text: 'Not known. The template is below.' }
}

/**
 * A message template filled in by this app (o2), when the ruler's own rendering is not there: Prometheus's `{{ $value }}` (with `humanizePercentage`,
 * `humanizeDuration`, `humanize1024` or `humanize`) and `{{ $labels.<name> }}` filled in with this
 * app's own number formats, which are not the ruler's (4.1% where the ruler writes 4.12%); null when
 * it holds anything else, which is then shown as the template it is.
 */
export function renderMessage(template: string, value: number | null, labels: Record<string, string>): string | null {
  let unread = false
  const out = template.replace(/\{\{\s*([^}]*?)\s*\}\}/g, (_, inner: string) => {
    const v = /^\$value(?:\s*\|\s*(humanizePercentage|humanizeDuration|humanize1024|humanize))?$/.exec(inner)
    if (v && value !== null) {
      const f = v[1]
      return f === 'humanizePercentage' ? unitValue(value, 'percentunit') : f === 'humanizeDuration' ? unitValue(value, 'seconds') : f === 'humanize1024' ? unitValue(value, 'bytes') : unitValue(value, 'none')
    }
    const l = /^\$labels\.([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(inner)
    if (l && labels[l[1]!] !== undefined) return labels[l[1]!]!
    unread = true
    return ''
  })
  return unread ? null : out
}

// ---- the unit (M-M2 of the third design review)

/** The units a condition may name (ruler's `condition.unit`, free text), as the app's units. */
const CONDITION_UNIT: Record<string, UnitId> = { s: 'seconds', seconds: 'seconds', bytes: 'bytes', B: 'bytes', '/s': 'rps', '%': 'percent', percent: 'percent', ratio: 'percentunit', cores: 'cores', 'bytes/s': 'bytes/s', 'B/s': 'bytes/s' }

/** The index of the division at the top of an expression (outside every bracket and string), or -1. */
function topDivision(q: string): number {
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < q.length; i++) {
    const c = q[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
    } else if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth--
    else if (c === '/' && depth === 0) return i
  }
  return -1
}
/** The metric names an expression reads (a name followed by its matchers or its range). */
const metricsOf = (q: string) => new Set([...q.replace(/"(?:[^"\\]|\\.)*"/g, '""').matchAll(/([a-zA-Z_:][a-zA-Z0-9_:]*)\s*[{[]/g)].map((m) => m[1]!))

/** A query that divides part of one metric by all of the same metric: a share, from 0 to 1 ("the 500s of all requests"). */
export function isShare(query: string): boolean {
  const at = topDivision(query)
  if (at < 0) return false
  const a = metricsOf(query.slice(0, at))
  const b = metricsOf(query.slice(at + 1))
  return a.size === 1 && b.size === 1 && [...a][0] === [...b][0]
}

/**
 * The unit of a monitor's values: the one its condition names, also one the app does not know
 * ("messages"), which is written after the number as it is; else the one its message template
 * formats its value in (`humanizePercentage` is a share, `humanizeDuration` seconds,
 * `humanize1024` bytes); else a share when its query divides part of a metric by all of it;
 * else what Explore's "Automatic" unit guesses from the query (lib/units `inferUnit`).
 */
export function monitorUnit(m: Pick<Monitor, 'condition' | 'message' | 'query' | 'expr'>): UnitId | (string & {}) {
  const named = m.condition?.unit?.trim()
  if (named) return Object.hasOwn(CONDITION_UNIT, named) ? CONDITION_UNIT[named]! : named
  const msg = m.message ?? ''
  if (/\|\s*humanizePercentage\b/.test(msg)) return 'percentunit'
  if (/\|\s*humanizeDuration\b/.test(msg)) return 'seconds'
  if (/\|\s*humanize1024\b/.test(msg)) return 'bytes'
  const q = m.query ?? m.expr
  if (isShare(q)) return 'percentunit'
  return inferUnit(q)
}

/**
 * A value in a unit, as the monitor's views write it everywhere, in the chart's words: "312 ms", "1.5 GiB", "0.8/s", "1,235 messages".
 * A percentage has one decimal place, none when it is whole ("8.4%", "2%"), and two digits when it is below 0.1.
 */
export function unitValue(v: number, unit: UnitId | (string & {})): string {
  if (!Number.isFinite(v) || (unit !== 'percentunit' && unit !== 'percent')) return figureWords(chartUnit(unit), v)
  const n = unit === 'percentunit' ? v * 100 : v
  return `${n !== 0 && Math.abs(n) < 0.1 ? Number(n.toPrecision(2)) : Number(n.toFixed(1))}%`
}

/** A value as the history, the alerts and the list say it, in the monitor's unit. */
export function valueWords(v: number | null | undefined, m: Pick<Monitor, 'condition' | 'message' | 'query' | 'expr'>): string {
  if (v === null || v === undefined) return 'no value'
  return unitValue(v, monitorUnit(m))
}

/** The threshold as the app writes it ("> 2% for 5 min", o1), from the condition; the ruler's text when there is no condition. */
export function thresholdWords(m: Pick<Monitor, 'condition' | 'message' | 'query' | 'expr' | 'forMs' | 'thresholdText'>, withFor = true): string | null {
  if (!m.condition) return m.thresholdText
  return `${m.condition.op} ${writtenWords(chartUnit(monitorUnit(m)), m.condition.threshold)}${withFor && m.forMs > 0 ? ` for ${lasted(m.forMs)}` : ''}`
}

/** What a condition's comparison has found, before the threshold: "Above 2%". */
/** What the query did when the monitor began to wait: passed its threshold, on either side, or what else its rule asks for. */
export const passedWord = (op: string): string => (op.startsWith('<') ? 'Below' : op.startsWith('>') ? 'Above' : 'Pending')

const OP_WORDS: Record<string, string> = { '>': 'Above', '>=': 'At or above', '<': 'Below', '<=': 'At or below', '==': 'At', '!=': 'Not at' }

export interface HistoryLine {
  at: number
  mark: 'critical' | 'warn' | 'ok' | 'info' | 'ack' | 'silenced' | ''
  sentence: string
}

/** The merged history (oldest first from the API) as the timeline says it: newest first, a page about now. */
export function historyLines(doc: MonitorDocument, me: readonly string[]): HistoryLine[] {
  const m = doc.monitor
  const out: HistoryLine[] = []
  for (const e of doc.history.entries) {
    const by = who(e, me)
    const By = by === 'you' ? 'You' : by === 'someone' ? 'Someone' : by
    const many = (e.fingerprints?.length ?? 0) > 1 ? ` (${e.fingerprints!.length} alerts)` : ''
    const line = (mark: HistoryLine['mark'], sentence: string) => out.push({ at: e.at, mark, sentence })
    switch (e.kind) {
      case 'created':
        line('info', `Created by ${by}.`)
        break
      case 'edited':
        line('info', `Changed by ${by}.`)
        break
      case 'pending': {
        // "Above 2% (8.4%)": the comparison as a word, never as its symbol (review round 4, n-o5).
        const found = e.noData ? 'No data' : m.condition ? `${OP_WORDS[m.condition.op] ?? m.condition.op} ${writtenWords(chartUnit(monitorUnit(m)), m.condition.threshold)} (${valueWords(e.value, m)})` : `Past its threshold (${valueWords(e.value, m)})`
        const wait = e.noData ? m.noDataForMs || m.forMs : m.forMs
        line('warn', `${found}.${wait ? ` Fires if it lasts ${lasted(wait)}.` : ''}`)
        break
      }
      case 'firing':
        line('critical', e.noData ? 'Fired: no data.' : `Fired at ${valueWords(e.value, m)}.`)
        break
      case 'resolved':
        line('ok', 'Resolved.')
        break
      case 'cleared':
        line('ok', 'Over before it fired.')
        break
      case 'notified': {
        // What became of it is the sentence's verb: a notification that did not arrive notified nobody.
        const to = `${e.receiver ?? 'a receiver'}${e.channel ? ` in ${e.channel}` : ''}`
        const over = e.status === 'resolved'
        if (e.deliveredAt) line('info', over ? `Told ${to} it resolved.` : `Notified ${to}${e.repeat ? ' again' : ''}.`)
        else if (e.failed) line('warn', `Could not ${over ? `tell ${to} it resolved` : `notify ${to}${e.repeat ? ' again' : ''}`}: ${reasonWords(e.failed)}.`)
        else line('info', `${over ? `Telling ${to} it resolved` : `Notifying ${to}${e.repeat ? ' again' : ''}`}. It has not arrived yet.`)
        break
      }
      case 'acknowledged':
        line('ack', `Acknowledged by ${by}${many}. Repeat notifications stop until it resolves.`)
        break
      case 'unacknowledged':
        line('info', `${By} removed the acknowledgement${many}. Repeat notifications resume.`)
        break
      case 'silenced':
        line('silenced', `Silenced by ${by} until ${e.until ? when(e.until, doc.nowMs) : 'a later time'}.`)
        break
      case 'silence_undone':
        line('info', `${By} undid the silence.`)
        break
      case 'silence_expired':
        line('info', `${By} ended the silence.`)
        break
      default:
        line('', `${e.kind}.`)
    }
  }
  return out.reverse()
}

/** The last silence of this monitor's history, for who silenced it. */
export function lastSilencer(doc: MonitorDocument): TimelineEntry | null {
  for (let i = doc.history.entries.length - 1; i >= 0; i--) {
    const e = doc.history.entries[i]!
    if (e.kind === 'silenced') return e.by ? e : null
    if (e.kind === 'silence_undone' || e.kind === 'silence_expired') return null
  }
  return null
}
/** The definition's last change (created or edited) from the history: the list API does not carry it. */
export function lastChange(entries: readonly TimelineEntry[]): TimelineEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.kind === 'created' || entries[i]!.kind === 'edited') return entries[i]!
  return null
}

/** Whether this tab's key may act: true, false, or null when the API has not said what the key may do. */
export function mayAct(scopes: readonly string[] | null): boolean | null {
  return scopes === null ? null : scopes.includes(ACK_SCOPE)
}

export type Action = 'acknowledge' | 'unacknowledge' | 'silence' | 'undo'

/** Whether the monitor is as the action would have left it. */
export function isDone(action: Action, m: Monitor): boolean {
  if (action === 'acknowledge') return m.acknowledged !== null
  if (action === 'unacknowledge') return m.acknowledged === null
  return (m.silencedUntil !== null) === (action === 'silence')
}

/**
 * What an action that was refused, or had no answer, left: what is still so, why, and what that means for whoever is told. An action
 * without an answer may have been done, so nothing is claimed of it until the monitor has been read again (`readSince`).
 */
export function actionFailure(action: Action, error: unknown, readSince: boolean): string {
  const kind = errorKind(error)
  if (kind === 'network' && !readSince) return `viz did not answer, so it is not known whether the monitor is ${action === 'acknowledge' || action === 'unacknowledge' ? 'acknowledged' : 'silenced'}. It is being read again.`
  const status = error instanceof PromApiError ? error.status : 0
  const why = kind === 'network' ? 'viz did not answer' : status === 503 || status === 504 ? 'viz did not answer in time' : kind === 'busy' ? 'viz is busy' : kind === 'auth' ? 'your key no longer works' : kind === 'scope' ? 'your key may not do that' : status === 404 ? 'the monitor no longer exists' : 'viz could not do it'
  const left = { acknowledge: 'Not acknowledged', unacknowledge: 'Still acknowledged', silence: 'Not silenced', undo: 'Still silenced' }[action]
  return `${left}: ${why}.${(action === 'acknowledge' || action === 'silence') && status !== 404 ? ' Notifications go on.' : ''}`
}

/** An undo the API gave: open while the API's clock (estimated from this tab's) is before `undoUntil`. */
export interface Undo {
  monitor: string
  token: string
  /** The API's time (ms) the window closes. */
  undoUntil: number
  /** What the silences end at. */
  until: number | null
  /** The API's clock minus this tab's when the token arrived. */
  skewMs: number
}
export function undoOpen(u: Undo | null, monitorId: string, localNowMs: number): boolean {
  return u !== null && u.monitor === monitorId && localNowMs + u.skewMs < u.undoUntil
}
/** Milliseconds of the window left, by this tab's clock. */
export const undoLeftMs = (u: Undo, localNowMs: number) => Math.max(0, u.undoUntil - (localNowMs + u.skewMs))

/**
 * Reads and writes of one monitor: a read that started before the latest write began or ended
 * describes the monitor as it was, so its answer is not painted (the read after the write is).
 */
export class ReadGuard {
  private generation = 0
  /** A write starts or ends: every read in flight is superseded. */
  bump(): void {
    this.generation++
  }
  /** Stamp a read as it starts; `current(stamp)` says whether its answer may be painted. */
  stamp(): number {
    return this.generation
  }
  current(stamp: number): boolean {
    return stamp === this.generation
  }
}

/** The list as text: the same facts as its rows. */
export function listText(list: readonly Monitor[], filter: MonitorFilter, total: number, nowMs: number): string {
  const head = filter === 'all' ? `${total} monitors, attention first.` : filter === 'attention' ? `${list.length} of ${total} monitors need attention, firing first.` : `${list.length} of ${total} monitors are silenced.`
  const rows = list.map((m) => {
    const lost = notToldWords(m)
    return `${m.name}: ${plain(stateWords(m, nowMs))}. Threshold ${thresholdWords(m) ?? 'in the query'}. Owner ${m.owner || 'nobody'}. ${lost ? plain(lost) : notifiesWords(m)}.`
  })
  return [head, ...rows].join('\n')
}

/** One monitor as text: the head, the definition, the alerts and the history, in that order. `seenAt`, `gone`: as `stateWords` and `tellingWords` take them. */
export function monitorText(doc: MonitorDocument, me: readonly string[], nowMs: number, done: string | null, seenAt: number | null = null, gone = false): string {
  const m = doc.monitor
  const lines = [`${m.name}. ${plain(stateWords(m, nowMs, true, seenAt))}.${done ? ` ${done}.` : ''}`]
  const told = m.alerts.some((a) => a.state === 'firing') ? tellingWords(m, telling(m, doc.history.entries), nowMs, gone, seenAt) : troubles(m)
  const leftOut = leftOutWords(m, gone)
  if (leftOut) lines.push(plain(leftOut))
  if (told.length) lines.push(told.map(plain).join(' '))
  if (m.message) lines.push(`${m.message.includes('{{') ? 'Message template' : 'Message'}: ${m.message}`)
  if (m.description) lines.push(`Description: ${m.description}`)
  lines.push(`Query: ${m.query ?? m.expr}`)
  lines.push(`Threshold: ${thresholdWords(m) ?? 'in the query'}. Checked every ${lasted(m.intervalMs || 60_000)}${m.lastEvaluationMs ? `, last at ${when(m.lastEvaluationMs, nowMs)}` : ''}.`)
  lines.push(`Receiver: ${receiverWords(m)}. Owner ${m.owner || 'nobody'}.${m.runbookUrl ? ` Runbook ${m.runbookUrl}.` : ''}`)
  if (m.lastError) lines.push(`Last error: ${m.lastError}`)
  lines.push(m.alerts.length ? `${m.alerts.length} alert${m.alerts.length === 1 ? '' : 's'}:` : 'No alerts.')
  for (const a of m.alerts) {
    const labels = Object.entries(a.labels).map(([k, v]) => `${k}=${v}`).join(', ')
    lines.push(`- ${alertState({ ...a, noData: false }, seenAt !== null)}${when(a.firingSince ?? a.activeAt, nowMs)}, ${a.noData ? 'no data' : valueWords(a.value, m)}. ${a.acknowledged ? `Acknowledged by ${who(a.acknowledged, me)} at ${when(a.acknowledged.at, nowMs)}.` : 'Not acknowledged.'}${a.silencedUntil ? ` Silenced until ${when(a.silencedUntil, nowMs)}.` : ''} Labels: ${labels}.`)
  }
  const hist = historyLines(doc, me)
  lines.push(`History, newest first${doc.history.dropped ? ` (${doc.history.dropped} older entries are not kept)` : ''}:`)
  for (const h of hist) lines.push(`- ${when(h.at, nowMs)} ${h.sentence}`)
  return lines.join('\n')
}
