/**
 * The keys section of Settings, as rules and words: what each scope lets a key do, which key is
 * this tab's, which is the last admin key (control refuses to disable or delete it), a key's
 * state, and the text form of the list. Pure: tested in model.test.ts.
 */
import type { ApiKey } from '../api/keys'
import type { Identity } from '../api/types'
import { LOCAL, type Zone } from '../lib/timeInput'

export const ADMIN = 'admin'

/** Every scope a key can be created with (control/src/routes.ts SCOPES), in the order a person reads them, with what it lets a key do. */
export const SCOPE_INFO: readonly { scope: string; words: string; detail: string }[] = [
  { scope: 'read', words: 'Read metrics', detail: 'Explore, Grafana and other tools that query viz.' },
  { scope: 'dashboards:read', words: 'Read dashboards', detail: 'List and open dashboards.' },
  { scope: 'monitors:read', words: 'Read monitors', detail: 'List monitors and their history.' },
  { scope: 'monitors:ack', words: 'Acknowledge and silence monitors', detail: 'What an on-call person does.' },
  { scope: 'write', words: 'Send data', detail: 'Prometheus remote write and OpenTelemetry senders.' },
  { scope: 'dashboards:write', words: 'Propose dashboard changes', detail: 'For someone who may change dashboards to review.' },
  { scope: 'dashboards:apply', words: 'Change dashboards', detail: 'Create and edit dashboards, and apply proposed changes.' },
  { scope: 'monitors:write', words: 'Create and change monitors', detail: 'Their queries, thresholds and receivers.' },
  { scope: ADMIN, words: 'Manage this tenant', detail: 'Keys, settings and the audit log, and every dashboard action. It does not read metrics by itself.' },
]

/** Whether the identity this tab signed in with may manage keys (every key route needs admin). Null: not known. */
export function mayManage(identity: Identity | null): boolean | null {
  return identity ? identity.scopes.includes(ADMIN) : null
}

/** Whether a key is the one this tab is signed in with: by its public part (`viz_<keyId>`), or by the subject whoami gave. */
export function isThisTab(k: ApiKey, keyLabel: string, identity: Identity | null): boolean {
  if (keyLabel && keyLabel.startsWith(`${k.prefix}_`)) return true
  return !!identity && identity.subject === `key:${k.id}`
}

/** How long another admin key must last to count as "an admin remains" (control's ADMIN_MARGIN_MS, D84). */
export const ADMIN_MARGIN_MS = 3_600_000
/** The shortest overlap control allows when rotating the last usable admin key (LAST_ADMIN_MIN_OVERLAP_S, D84). */
export const LAST_ADMIN_MIN_OVERLAP_S = 3600

/** A usable admin key: admin, enabled, not expired. Only its loss can lock the tenant out. */
const usableAdmin = (k: ApiKey, nowMs: number) => k.scopes.includes(ADMIN) && !k.disabled && !k.expired && (k.expiresAt === null || k.expiresAt > nowMs)
/** Another admin key counts only when it is enabled and lasts at least another hour (D84). */
const lastingAdmin = (k: ApiKey, nowMs: number) => k.scopes.includes(ADMIN) && !k.disabled && (k.expiresAt === null || k.expiresAt > nowMs + ADMIN_MARGIN_MS)

/**
 * The key control guards as the last usable admin key (D84): it is a usable admin key, and no other
 * enabled admin key lasts another hour. control refuses to disable or delete it, and to rotate it
 * with an overlap under an hour.
 */
export function isLastAdmin(k: ApiKey, all: readonly ApiKey[], nowMs: number): boolean {
  if (!usableAdmin(k, nowMs)) return false
  return !all.some((o) => o.id !== k.id && lastingAdmin(o, nowMs))
}

/** The other admin keys that keep this one from being the last, all of which expire within the hour: worth saying (review d83-keys, m-3). */
export function briefAdmins(k: ApiKey, all: readonly ApiKey[], nowMs: number): ApiKey[] {
  return all.filter((o) => o.id !== k.id && usableAdmin(o, nowMs) && !lastingAdmin(o, nowMs))
}

/** Whether Rotate… is offered: not for an expired key, whose new secret would be refused (control: key-expired). */
export const mayRotate = (k: ApiKey, nowMs: number) => !(k.expired || (k.expiresAt !== null && k.expiresAt <= nowMs))

export type KeyState = 'enabled' | 'disabled' | 'expired'
export function stateOf(k: ApiKey, nowMs: number): KeyState {
  if (k.disabled) return 'disabled'
  if (k.expired || (k.expiresAt !== null && k.expiresAt <= nowMs)) return 'expired'
  return 'enabled'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "13:07" today, "18 Nov 13:07" another day this year, "18 Nov 2025 13:07" another year. To the minute. */
export function when(ms: number, nowMs: number, zone: Zone = LOCAL): string {
  const wall = (t: number) => new Date(t + zone.offsetMin(t) * 60_000)
  const d = wall(ms)
  const n = wall(nowMs)
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  if (d.getUTCFullYear() === n.getUTCFullYear() && d.getUTCMonth() === n.getUTCMonth() && d.getUTCDate() === n.getUTCDate()) return hm
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${d.getUTCFullYear() === n.getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`} ${hm}`
}

/** An age as the system writes it: "just now" under 5 s, then s, min, h; beyond a day the time itself. */
export function ago(ms: number, nowMs: number, zone: Zone = LOCAL): string {
  const s = Math.max(0, Math.round((nowMs - ms) / 1000))
  if (s < 5) return 'just now'
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  return when(ms, nowMs, zone)
}

/** Who made a key, as a person reads it. */
export function byWords(k: ApiKey, mine: (subject: string) => boolean): string {
  const by = k.createdBy
  if (!by) return 'unknown'
  if (by.kind === 'system') return 'viz'
  if (mine(by.subject)) return 'this tab\'s key'
  const name = by.name ?? by.subject
  return by.kind === 'agent' ? `${name} (agent)` : name
}

/** What a key's state line says: its state, and what it means in time. */
export function stateWords(k: ApiKey, nowMs: number, zone: Zone = LOCAL): { state: KeyState; words: string } {
  const state = stateOf(k, nowMs)
  if (state === 'disabled') return { state, words: 'Disabled' }
  if (state === 'expired') return { state, words: `Expired ${when(k.expiresAt ?? nowMs, nowMs, zone)}` }
  if (k.previousSecretValidUntil !== null && k.previousSecretValidUntil > nowMs) return { state, words: `Enabled. The old secret works until ${when(k.previousSecretValidUntil, nowMs, zone)}` }
  if (k.expiresAt !== null) return { state, words: `Enabled until ${when(k.expiresAt, nowMs, zone)}` }
  return { state, words: 'Enabled' }
}

/**
 * Last use of a key on the data path, as control reports it (`lastUsedAt`, from the data path's
 * report): its age, or "Not reported". Never "Never": use of the control API (this page, a CI key
 * that only applies dashboards) is not reported at all, so no report does not mean no use (design
 * review B1).
 */
export function usedWords(k: ApiKey, nowMs: number, zone: Zone = LOCAL): string {
  return k.lastUsedAt !== null ? ago(k.lastUsedAt, nowMs, zone) : 'Not reported'
}

export const scopeWords = (s: string) => SCOPE_INFO.find((x) => x.scope === s)?.words ?? s
/** What a key can do, in words, in the order a person reads them (SCOPE_INFO), unknown scopes last as they are. */
export function canWords(scopes: readonly string[]): string {
  const known = SCOPE_INFO.filter((x) => scopes.includes(x.scope)).map((x) => x.words)
  const other = scopes.filter((s) => !SCOPE_INFO.some((x) => x.scope === s))
  const all = [...known, ...other]
  return all.length ? all.join(', ') : 'Nothing'
}

/** The expiry choices of a new key, and the overlap choices of a rotation, in seconds. */
export const EXPIRY: readonly { id: string; words: string; days: number | null }[] = [
  { id: 'never', words: 'Never', days: null },
  { id: '30d', words: '30 days', days: 30 },
  { id: '90d', words: '90 days', days: 90 },
  { id: '1y', words: '1 year', days: 365 },
]
export const OVERLAP: readonly { id: string; words: string; seconds: number }[] = [
  { id: '1h', words: '1 h', seconds: 3600 },
  { id: '24h', words: '24 h', seconds: 86_400 },
  { id: '7d', words: '7 days', seconds: 7 * 86_400 },
  { id: 'now', words: 'End it now', seconds: 0 },
]
/** The overlap a rotation starts with: a day, never "end it now" (D84; design review M3). */
export const DEFAULT_OVERLAP = '24h'
/**
 * The overlaps offered for a key. For the last usable admin key and for this tab's own key, none
 * under an hour: ending the old secret at once would leave the new one, still only in a dialog, as
 * the only way in (review d83-keys, B-1).
 */
export function overlapChoices(guarded: boolean): readonly { id: string; words: string; seconds: number }[] {
  return guarded ? OVERLAP.filter((x) => x.seconds >= LAST_ADMIN_MIN_OVERLAP_S) : OVERLAP
}

/** The masked form of a secret: "viz_" and its last four characters ("viz_••••4f2a"), so it is recognised without being shown. */
export const masked = (secret: string) => `viz_••••${secret.slice(-4)}`

/** The list as sentences: the same facts as the table, for a screen reader or to paste. */
export function listText(keys: readonly ApiKey[], tenant: string, nowMs: number, thisTab: (k: ApiKey) => boolean, mine: (subject: string) => boolean, zone: Zone = LOCAL): string {
  const lines = [`${keys.length} ${keys.length === 1 ? 'key' : 'keys'} in ${tenant}, oldest first. Last data use is what the data path reports; use of this page and the rest of the control API is not reported.`]
  for (const k of keys) {
    const st = stateWords(k, nowMs, zone).words
    const can = k.scopes.map((x) => `${scopeWords(x).toLowerCase()} (${x})`).join(', ')
    const last = isLastAdmin(k, keys, nowMs) ? ' It is the last admin key, so it cannot be disabled or deleted, and rotates only with an overlap of an hour or more.' : ''
    lines.push(
      `${k.name} (${k.prefix}${thisTab(k) ? ', this tab\'s key' : ''}): ${k.kind === 'agent' ? 'an agent\'s key' : 'a key'}. Can: ${can}. ${st}. Created ${when(k.createdAt, nowMs, zone)} by ${byWords(k, mine)}. Last data use: ${usedWords(k, nowMs, zone).toLowerCase()}.${last}`,
    )
  }
  return lines.join('\n')
}
