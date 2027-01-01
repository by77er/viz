/**
 * The keys section of Settings, as rules and words: what each scope lets a key do, which key is
 * this tab's, which is the last admin key (control refuses to disable or delete it), a key's
 * state, and the text form of the list. Pure: tested in model.test.ts.
 */
import { OAUTH_SCOPE_WORDS, type OAuthScope } from '../../../contracts/oauth'
import type { ApiKey } from '../api/keys'
import type { Identity } from '../api/types'
import { LOCAL, type Zone } from '../lib/timeInput'

export const ADMIN = 'admin'

/** A scope an application can be given too: in the words its approval page uses, so that one permission has one name. */
const approved = (s: OAuthScope) => OAUTH_SCOPE_WORDS[s].replace(/^./, (c) => c.toUpperCase())

/** Every scope a key can be created with (control/src/routes.ts SCOPES), in the order a person reads them, with what it lets a key do. */
export const SCOPE_INFO: readonly { scope: string; words: string; detail: string }[] = [
  { scope: 'read', words: approved('read'), detail: 'Explore, Grafana and other tools that query viz.' },
  { scope: 'dashboards:read', words: approved('dashboards:read'), detail: 'List and open dashboards.' },
  { scope: 'monitors:read', words: approved('monitors:read'), detail: 'List monitors and their history.' },
  { scope: 'monitors:ack', words: 'Acknowledge and silence monitors', detail: 'What an on-call person does.' },
  { scope: 'write', words: 'Send data', detail: 'Prometheus remote write and OpenTelemetry senders.' },
  { scope: 'dashboards:write', words: approved('dashboards:write'), detail: 'For someone who may change dashboards to review.' },
  { scope: 'dashboards:apply', words: approved('dashboards:apply'), detail: 'Create and edit dashboards, and apply proposed changes.' },
  { scope: 'monitors:write', words: 'Create and change monitors', detail: 'Their queries, thresholds and receivers.' },
  { scope: ADMIN, words: 'Manage this tenant', detail: 'Keys, settings and the audit log, and every dashboard action. It does not read metrics, logs or traces by itself.' },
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

/** How long another admin key must last to count as "an admin remains" when the tenant has no standing admin key (control's ADMIN_MARGIN_MS, D84). */
export const ADMIN_MARGIN_MS = 3_600_000
/** The shortest overlap control allows when rotating the key the last-admin rule protects (LAST_ADMIN_MIN_OVERLAP_S, D84). */
export const LAST_ADMIN_MIN_OVERLAP_S = 3600

/** A usable admin key: admin, enabled, not expired. Only its loss can lock the tenant out. */
const usableAdmin = (k: ApiKey, nowMs: number) => k.scopes.includes(ADMIN) && !k.disabled && !k.expired && (k.expiresAt === null || k.expiresAt > nowMs)
/** A standing admin key: admin, enabled, with no expiry. The tenant keeps one (D84; review d83-keys-r2, N-1). */
const standingAdmin = (k: ApiKey) => k.scopes.includes(ADMIN) && !k.disabled && !k.expired && k.expiresAt === null
/** When the tenant has no standing admin key: another admin key counts only when it is enabled and lasts at least another hour. */
const lastingAdmin = (k: ApiKey, nowMs: number) => k.scopes.includes(ADMIN) && !k.disabled && (k.expiresAt === null || k.expiresAt > nowMs + ADMIN_MARGIN_MS)

/**
 * Which last-admin rule guards `k`, as control's lastAdminRule (D84):
 * - `standing`: the tenant's last standing admin key. Every other admin key expires.
 * - `usable`: the tenant has no standing admin key, and `k` is its last usable admin key that another
 *   lasting one does not back.
 * Admin keys in `unsaved` are not counted: this page knows their secret never reached it, or was never
 * confirmed saved (review d83-keys-r2, N-4). control cannot know that, so here the page is stricter than control.
 */
export function lastAdminRule(k: ApiKey, all: readonly ApiKey[], nowMs: number, unsaved: readonly string[] = []): 'standing' | 'usable' | null {
  const others = all.filter((o) => o.id !== k.id && !unsaved.includes(o.id))
  if (standingAdmin(k) && !others.some(standingAdmin)) return 'standing'
  if (usableAdmin(k, nowMs) && !others.some((o) => lastingAdmin(o, nowMs))) return 'usable'
  return null
}

/** Whether `k` is guarded: Disable and Delete are not offered, and Rotate… has no "end it now". */
export function isLastAdmin(k: ApiKey, all: readonly ApiKey[], nowMs: number, unsaved: readonly string[] = []): boolean {
  return lastAdminRule(k, all, nowMs, unsaved) !== null
}

/**
 * Why `k` is guarded, in words, for its menu: said before any press (review d83-keys-r2, N-1, N-4).
 * Names the admin keys that do not count and why.
 */
export function lastAdminWords(k: ApiKey, all: readonly ApiKey[], nowMs: number, unsaved: readonly string[] = [], zone: Zone = LOCAL): string {
  const rule = lastAdminRule(k, all, nowMs, unsaved)
  if (!rule) return ''
  const quote = (ks: readonly ApiKey[]) => ks.map((o) => `“${o.name}”`).join(' and ')
  const parts: string[] = []
  const others = all.filter((o) => o.id !== k.id && usableAdmin(o, nowMs))
  if (rule === 'standing') {
    parts.push('Disable and Delete are not offered: this is the last admin key with no expiry, and the tenant must keep one: admin keys that expire would leave nobody able to manage it once they expired. Make another admin key with no expiry first.')
    const expiring = others.filter((o) => o.expiresAt !== null && !unsaved.includes(o.id))
    if (expiring.length) parts.push(`${quote(expiring)} ${expiring.length === 1 ? 'expires' : 'expire'} (${expiring.map((o) => when(o.expiresAt!, nowMs, zone)).join(', ')}), so ${expiring.length === 1 ? 'it does' : 'they do'} not count.`)
  } else {
    parts.push('Disable and Delete are not offered: this is the last admin key, and without it nobody could manage this tenant. Make another admin key first.')
    const brief = others.filter((o) => !lastingAdmin(o, nowMs) && !unsaved.includes(o.id))
    if (brief.length) parts.push(`${quote(brief)} ${brief.length === 1 ? 'expires' : 'expire'} within the hour, so ${brief.length === 1 ? 'it does' : 'they do'} not count.`)
  }
  const lost = others.filter((o) => unsaved.includes(o.id))
  if (lost.length) parts.push(`${quote(lost)} ${lost.length === 1 ? 'does' : 'do'} not count either: this page knows ${lost.length === 1 ? 'its secret' : 'their secrets'} never reached it or ${lost.length === 1 ? 'was' : 'were'} not confirmed saved.`)
  return parts.join(' ')
}

/**
 * A tenant-wide warning when no admin key here is without an expiry (review d83-keys-r3, N3-2). Only a
 * tenant from before D84 can be in that state; there the hour rule still applies, so the API lets its
 * admin keys go down to one that ends soon, and no key's menu says anything. Null when a standing admin
 * key exists, or when no usable admin key is left to warn about. Unsaved keys do not count, as above.
 */
export function noStandingAdminWords(all: readonly ApiKey[], nowMs: number, unsaved: readonly string[] = [], zone: Zone = LOCAL): string | null {
  const counted = all.filter((k) => !unsaved.includes(k.id))
  if (counted.some(standingAdmin)) return null
  const usable = counted.filter((k) => usableAdmin(k, nowMs)).sort((a, b) => b.expiresAt! - a.expiresAt!)
  const last = usable[0]
  if (!last) return null
  const which = usable.length === 1 ? `the only admin key, “${last.name}”,` : `the last of its ${usable.length} admin keys, “${last.name}”,`
  return `Every admin key of this tenant expires. Once ${which} expires (${when(last.expiresAt!, nowMs, zone)}), nobody will be able to manage it. Make an admin key with no expiry now; the tenant then keeps one.`
}

/**
 * What to say when control answers kv "refused" (D88): KV would not take the key's record, so control removed it
 * and the key, or its new secret, does not work on the data path or here (review d83-keys-r4, N4-1). Never "wait".
 * In the person's terms first: what happened, what to do, whom to tell; the internal name last, for whoever is
 * told (design review r5, m-r5-2).
 */
export function kvRefusedWords(what: 'create' | 'rotate' | 'enable', name: string, oldUntil: number | null, nowMs: number, zone: Zone = LOCAL): string {
  const why = 'viz could not pass it on to the services that check keys'
  const tell = 'If this happens again, tell whoever runs viz for you (its operator, or your administrator), with the time; viz records it in its audit log as “kv.refused”.'
  if (what === 'create') return `“${name}” was made, but it cannot be used: ${why}. Delete it and make another. ${tell}`
  if (what === 'rotate') return `The new secret cannot be used: ${why}. ${oldUntil !== null && oldUntil > nowMs ? `The old secret works until ${when(oldUntil, nowMs, zone)}; rotate again before then.` : 'Rotate again.'} ${tell}`
  return `“${name}” is enabled, but it cannot be used: ${why}. Rotate it to try again. ${tell}`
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
 * When a key was last used on the data path, as control reports it (`lastUsedAt`): its age, or "Unknown". Never "Never": use of the
 * control API (this page, a CI key that only applies dashboards) is not reported at all, so no report does not mean no use (design
 * review B1).
 */
export function usedWords(k: ApiKey, nowMs: number, zone: Zone = LOCAL): string {
  return k.lastUsedAt !== null ? ago(k.lastUsedAt, nowMs, zone) : 'Unknown'
}

export const scopeWords = (s: string) => SCOPE_INFO.find((x) => x.scope === s)?.words ?? s
/** What a key can do, in words, in the order a person reads them (SCOPE_INFO), unknown scopes last as they are. */
export function canWords(scopes: readonly string[]): string {
  const known = SCOPE_INFO.filter((x) => scopes.includes(x.scope)).map((x) => x.words)
  const other = scopes.filter((s) => !SCOPE_INFO.some((x) => x.scope === s))
  const all = [...known, ...other]
  // The words have commas of their own.
  return all.length ? all.join('; ') : 'Nothing'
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
export function listText(keys: readonly ApiKey[], tenant: string, nowMs: number, thisTab: (k: ApiKey) => boolean, mine: (subject: string) => boolean, zone: Zone = LOCAL, unsaved: readonly string[] = []): string {
  const usesRecorded = keys.some((k) => k.lastUsedAt !== null)
  const lines = [`${keys.length} ${keys.length === 1 ? 'key' : 'keys'} in ${tenant}, oldest first. ${usesRecorded ? 'Last used is updated every hour and does not count Settings.' : 'viz does not record yet when a key was last used.'}`]
  for (const k of keys) {
    const st = stateWords(k, nowMs, zone).words
    const can = k.scopes.map((x) => `${scopeWords(x).toLowerCase()} (${x})`).join(', ')
    const rule = lastAdminRule(k, keys, nowMs, unsaved)
    const last = rule ? ` It is the last admin key${rule === 'standing' ? ' with no expiry' : ''}, so it cannot be disabled or deleted, and rotates only with an overlap of an hour or more.` : ''
    lines.push(
      `${k.name} (${k.prefix}${thisTab(k) ? ', this tab\'s key' : ''}): ${k.kind === 'agent' ? 'an agent\'s key' : 'a key'}. Can: ${can}. ${st}. Created ${when(k.createdAt, nowMs, zone)} by ${byWords(k, mine)}.${usesRecorded ? ` Last used: ${usedWords(k, nowMs, zone)}.` : ''}${last}`,
    )
  }
  const floor = noStandingAdminWords(keys, nowMs, unsaved, zone)
  if (floor) lines.splice(1, 0, floor)
  return lines.join('\n')
}

/**
 * The list's first frame holds the rows the window can show, the rest follow in the next frame, and the final
 * rendering is the same. Twenty rows in one frame took the phone's first paint past 100 ms (round 2) and the desktop's
 * (design review r4, R4-B1); eight still took the phone's past it when three sessions were pooled (round 5): the time
 * is React's render and commit of the rows ("Speed (keys)"). So the first frame holds as many rows as fit between
 * where the keys region starts and the bottom of the window, counted at the smallest a row can be (a wide row is one
 * line; a folded one, under 1200 px of table, three), at least one and at most FIRST_ROWS. Below the fold that is one.
 */
export const FIRST_ROWS = 8
/** The least height of a row, in CSS pixels, as drawn by components.css: wide (one line) and folded (three lines). */
const ROW_LEAST = { wide: 32, folded: 96 } as const
/** The table folds below this width of its container (components.css, data-fold="wide"). */
const FOLDS_BELOW = 1200
export function rowsInWindow(regionTop: number, windowHeight: number, regionWidth: number): number {
  const room = windowHeight - Math.max(0, regionTop)
  const least = regionWidth < FOLDS_BELOW ? ROW_LEAST.folded : ROW_LEAST.wide
  return Math.max(1, Math.min(FIRST_ROWS, Math.ceil(room / least)))
}
