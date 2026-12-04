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

/** A key counts toward "an admin remains" when it has admin, is enabled and has not expired (control's guardLastAdmin). */
const liveAdmin = (k: ApiKey, nowMs: number) => k.scopes.includes(ADMIN) && !k.disabled && (k.expiresAt === null || k.expiresAt > nowMs)

/**
 * The key control would refuse to disable or delete as the last enabled admin key: it has admin,
 * is enabled, and no other enabled, unexpired key has admin.
 */
export function isLastAdmin(k: ApiKey, all: readonly ApiKey[], nowMs: number): boolean {
  if (!k.scopes.includes(ADMIN) || k.disabled) return false
  return !all.some((o) => o.id !== k.id && liveAdmin(o, nowMs))
}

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

/** Last use: control reports it once the data path calls `recordUsage`; until then it is unknown, not "never". */
export function usedWords(k: ApiKey, usageKnown: boolean, nowMs: number, zone: Zone = LOCAL): string {
  if (k.lastUsedAt !== null) return ago(k.lastUsedAt, nowMs, zone)
  return usageKnown ? 'Never' : 'Not reported'
}

export const scopeWords = (s: string) => SCOPE_INFO.find((x) => x.scope === s)?.words ?? s

/** The expiry choices of a new key, and the overlap choices of a rotation, in seconds. */
export const EXPIRY: readonly { id: string; words: string; days: number | null }[] = [
  { id: 'never', words: 'Never', days: null },
  { id: '30d', words: '30 days', days: 30 },
  { id: '90d', words: '90 days', days: 90 },
  { id: '1y', words: '1 year', days: 365 },
]
export const OVERLAP: readonly { id: string; words: string; seconds: number }[] = [
  { id: 'now', words: 'End it now', seconds: 0 },
  { id: '1h', words: '1 h', seconds: 3600 },
  { id: '24h', words: '24 h', seconds: 86_400 },
  { id: '7d', words: '7 days', seconds: 7 * 86_400 },
]

/** The masked form of a secret: "viz_" and its last four characters ("viz_••••4f2a"), so it is recognised without being shown. */
export const masked = (secret: string) => `viz_••••${secret.slice(-4)}`

/** The list as sentences: the same facts as the table, for a screen reader or to paste. */
export function listText(keys: readonly ApiKey[], tenant: string, usageKnown: boolean, nowMs: number, thisTab: (k: ApiKey) => boolean, zone: Zone = LOCAL): string {
  const lines = [`${keys.length} ${keys.length === 1 ? 'key' : 'keys'} in ${tenant}, oldest first.${usageKnown ? '' : ' The API does not report when keys were last used yet.'}`]
  for (const k of keys) {
    const st = stateWords(k, nowMs, zone).words
    const can = k.scopes.map((x) => `${x} (${scopeWords(x).toLowerCase()})`).join(', ')
    const last = isLastAdmin(k, keys, nowMs) ? ' It is the last enabled admin key, so it cannot be disabled or deleted.' : ''
    lines.push(
      `${k.name} (${k.prefix}${thisTab(k) ? ', this tab\'s key' : ''}): ${k.kind === 'agent' ? 'an agent\'s key' : 'a key'}. Can: ${can}. ${st}. Created ${when(k.createdAt, nowMs, zone)} by ${byWords(k, () => false)}. Last used: ${usedWords(k, usageKnown, nowMs, zone).toLowerCase()}.${last}`,
    )
  }
  return lines.join('\n')
}
