/** Notification bodies: Alertmanager's webhook JSON (version "4"), viz's plain JSON (`viz.notification/v1`) and a Slack incoming-webhook message. */
import type { JsonNotification, WebhookPayload } from '../contracts-proposal/rules'
import { labelsBytes, MAX_BODY_BYTES } from './sizes'
import { byteLength, rfc3339, type Labels } from './util'

export interface PayloadAlert {
  fingerprint: string
  labels: Labels
  annotations: Labels
  status: 'firing' | 'resolved'
  startsAt: number
  endsAt: number | null
  /** The sample value at the transition (the plain JSON form carries it). */
  value?: number
}

export interface PayloadGroup {
  groupKey: string
  receiver: string
  groupLabels: Labels
  externalUrl: string
  /** Under this `groupKey` an alert fires that the message does not list. Only the body of a webhook names the group, so Slack's does not use it. */
  fires?: boolean
}

const ZERO_TIME = '0001-01-01T00:00:00Z'

function common(maps: Labels[]): Labels {
  const first = maps[0]
  if (!first) return {}
  const out: Labels = {}
  for (const [k, v] of Object.entries(first)) if (maps.every((m) => m[k] === v)) out[k] = v
  return out
}

/** Firing alerts first, then resolved; each part ordered by fingerprint so the body is deterministic. */
function ordered(alerts: PayloadAlert[]): PayloadAlert[] {
  return [...alerts].sort((a, b) => (a.status === b.status ? (a.fingerprint < b.fingerprint ? -1 : 1) : a.status === 'firing' ? -1 : 1))
}

/**
 * A body with as many of `all` as it may hold: `maxAlerts` (0 is any number) and `MAX_BODY_BYTES` at
 * most, but one alert at least. The rest are counted in `truncatedAlerts`. `rest` is the body
 * without its alerts; what they have in common is never more than the first of them has.
 */
function fitting<T>(rest: object, all: PayloadAlert[], maxAlerts: number, view: (a: PayloadAlert) => T): { shown: PayloadAlert[]; alerts: T[] } {
  const first = all[0]
  let bytes = byteLength(JSON.stringify(rest)) + (first ? labelsBytes([first.labels, first.annotations]) : 0)
  const alerts: T[] = []
  for (const a of maxAlerts > 0 ? all.slice(0, maxAlerts) : all) {
    const v = view(a)
    bytes += byteLength(JSON.stringify(v)) + 1
    if (bytes > MAX_BODY_BYTES && alerts.length > 0) break
    alerts.push(v)
  }
  return { shown: all.slice(0, alerts.length), alerts }
}

export function webhookPayload(g: PayloadGroup, alerts: PayloadAlert[], maxAlerts = 0): WebhookPayload {
  const all = ordered(alerts)
  const { shown, alerts: listed } = fitting(g, all, maxAlerts, (a) => ({
    status: a.status,
    labels: a.labels,
    annotations: a.annotations,
    startsAt: rfc3339(a.startsAt),
    endsAt: a.endsAt === null ? ZERO_TIME : rfc3339(a.endsAt),
    generatorURL: '',
    fingerprint: a.fingerprint,
  }))
  return {
    version: '4',
    groupKey: g.groupKey,
    truncatedAlerts: all.length - shown.length,
    status: g.fires || all.some((a) => a.status === 'firing') ? 'firing' : 'resolved',
    receiver: g.receiver,
    groupLabels: g.groupLabels,
    commonLabels: common(shown.map((a) => a.labels)),
    commonAnnotations: common(shown.map((a) => a.annotations)),
    externalURL: g.externalUrl,
    alerts: listed,
  }
}

/**
 * viz's plain webhook body (contracts/rules.ts `JsonNotification`, contract version 3). Built
 * once, when the notification is decided, and stored in the outbox: every attempt sends the
 * same bytes under the same `idempotencyKey`. Nothing secret is in it: not the URL, not the
 * signing secret, not a credential.
 */
export function jsonPayload(g: PayloadGroup, alerts: PayloadAlert[], idempotencyKey: string, maxAlerts = 0): JsonNotification {
  const all = ordered(alerts)
  const { alerts: listed } = fitting(g, all, maxAlerts, (a) => ({
    status: a.status,
    name: a.labels.alertname ?? '',
    labels: a.labels,
    annotations: a.annotations,
    startsAt: rfc3339(a.startsAt),
    endsAt: a.endsAt === null ? null : rfc3339(a.endsAt),
    value: a.value !== undefined && Number.isFinite(a.value) ? a.value : null,
    fingerprint: a.fingerprint,
  }))
  return {
    version: 'viz.notification/v1',
    idempotencyKey,
    status: g.fires || all.some((a) => a.status === 'firing') ? 'firing' : 'resolved',
    receiver: g.receiver,
    groupKey: g.groupKey,
    groupLabels: g.groupLabels,
    externalURL: g.externalUrl,
    truncatedAlerts: all.length - listed.length,
    alerts: listed,
  }
}

export interface SlackMessage {
  channel?: string
  username: string
  text: string
  attachments: { color: string; title: string; title_link?: string; text: string; fallback: string; footer: string; ts: number }[]
}

/**
 * Slack reads `<…>` as a link or as a mention (`<!channel>` calls everybody in the channel) and `&` as
 * the start of an entity. Label values and annotations come from whoever sends telemetry, so all that
 * viz puts into a message goes through here: Slack shows it as it was written.
 * https://docs.slack.dev/messaging/formatting-message-text#escaping
 */
export const slackText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Alerts a Slack message has a line for, and the most characters of a line and of the title. */
export const SLACK_LINES = 20
const SLACK_LINE_CHARS = 5000
const SLACK_TITLE_CHARS = 1000

/** The beginning of a longer text, and how much of it that is; `cut` gets that, too. */
function beginning(s: string, max: number, what: string, cut: string[]): string {
  if (s.length <= max) return s
  const at = s.slice(0, max).replace(/[\ud800-\udbff]$/, '')
  const howMuch = `${at.length} of ${s.length} characters`
  cut.push(`${what}: ${howMuch}`)
  return `${at}… (${howMuch})`
}

/** A message any Slack-compatible incoming webhook accepts, shaped like Alertmanager's default Slack template. `cut` gets what was too long for it. */
export function slackPayload(g: PayloadGroup, alerts: PayloadAlert[], channel: string | null, atMs: number, cut: string[] = []): SlackMessage {
  const all = ordered(alerts)
  const firing = all.filter((a) => a.status === 'firing')
  const status = firing.length > 0 ? 'firing' : 'resolved'
  const labels = common(all.map((a) => a.labels))
  const name = labels.alertname ?? g.groupLabels.alertname ?? 'alerts'
  const rest = Object.entries(g.groupLabels).filter(([k]) => k !== 'alertname').map(([k, v]) => `${k}=${v}`).join(' ')
  const title = slackText(beginning(`[${status.toUpperCase()}${status === 'firing' ? `:${firing.length}` : ''}] ${name}${rest ? ` (${rest})` : ''}`, SLACK_TITLE_CHARS, 'title', cut))
  const line = (a: PayloadAlert) => {
    const what = a.annotations.summary ?? a.annotations.description ?? Object.entries(a.labels).filter(([k]) => !(k in labels)).map(([k, v]) => `${k}=${v}`).join(' ')
    return `${a.status === 'firing' ? '•' : '✓'} ${slackText(beginning(what || name, SLACK_LINE_CHARS, 'line', cut))}`
  }
  const lines = all.slice(0, SLACK_LINES).map(line)
  if (all.length > SLACK_LINES) lines.push(`… and ${all.length - SLACK_LINES} more`)
  const msg: SlackMessage = {
    username: 'viz',
    text: title,
    attachments: [
      {
        color: status === 'firing' ? 'danger' : 'good',
        title,
        text: lines.join('\n'),
        fallback: title,
        footer: slackText(g.receiver),
        ts: Math.floor(atMs / 1000),
      },
    ],
  }
  if (g.externalUrl) (msg.attachments[0] as { title_link?: string }).title_link = g.externalUrl
  if (channel) msg.channel = channel
  return msg
}
