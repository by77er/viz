/**
 * The approval page's rules (decision D107), apart from the page: what an answer of control comes to, which
 * scopes may be ticked, which address may be opened, until when, and which press counts. Pure: model.test.ts.
 */
import { unquoted } from '../../../contracts/text'
import { OAUTH_LIFETIMES, OAUTH_LIMITS, OAUTH_REQUEST_TYPE, OAUTH_SCOPE_INCLUDES, type OAuthRequestProblem, type OAuthRequestRefusal, type OAuthRequestView, type OAuthScope } from '../../../contracts/oauth'

/** A refusal in control's own words (RFC 9457 with viz's `code` and `fix`). */
export interface Refusal {
  status: number
  code: string
  detail: string
  fix: string
  /** When control said how long to wait: in how many seconds. */
  retryAfterS: number | null
}

/** What asking control about the request came to. */
export type Reading =
  | { kind: 'request'; view: OAuthRequestView; /** `performance.now()` when it arrived: the time left is counted from here. */ at: number }
  | { kind: 'refused'; problem: OAuthRequestProblem; retryAfterS: number | null }
  /** The address of this page names no request at all. */
  | { kind: 'nothing' }
  /** No answer (status 0), or one this page cannot read. */
  | { kind: 'unread'; status: number }
  /** A control from before this page answered: the release is still being rolled out. */
  | { kind: 'updating' }

/** Whether the address names a request. Control decides everything else about it, and reads it as it stands. */
export function namesRequest(search: string): boolean {
  const q = new URLSearchParams(search)
  return q.has('client_id') || q.has('redirect_uri')
}

const text = (v: unknown): v is string => typeof v === 'string' && v !== ''
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The facts, if this is what they are: a page that shows half of them would mislead the person deciding. */
export function readView(v: unknown): OAuthRequestView | null {
  if (!record(v) || v.v !== 1 || !text(v.request) || !text(v.resource) || !text(v.decline) || !text(v.checkedAt) || !record(v.client) || !record(v.returnsTo)) return null
  const { client, returnsTo } = v
  if (typeof client.name !== 'string' || !text(returnsTo.host) || !text(returnsTo.uri) || typeof returnsTo.loopback !== 'boolean' || typeof returnsTo.otherHost !== 'boolean') return null
  const doc = client.publishedOn
  if (doc !== null && !(record(doc) && text(doc.host) && text(doc.uri) && text(doc.readAt) && typeof doc.stale === 'boolean')) return null
  // Every scope with its words, and those it includes: what a person cannot read, they cannot allow.
  const { scopes, words } = v
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every(text) || !record(words) || !scopes.flatMap((s) => [s, ...includes(s)]).every((s) => Object.hasOwn(words, s) && text(words[s]))) return null
  if (v.approveBefore !== null && !Number.isFinite(Date.parse(String(v.approveBefore)))) return null
  if (!Number.isFinite(Date.parse(v.checkedAt))) return null
  return v as unknown as OAuthRequestView
}

/** Control's answer to the page's question, by its media type: the facts and a refusal each have their own. */
export function readAnswer(status: number, contentType: string, body: string, retryAfter: string | null, at: number): Reading {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  let v: unknown
  try {
    v = JSON.parse(body)
  } catch {
    v = undefined
  }
  if (type === OAUTH_REQUEST_TYPE) {
    const view = status === 200 ? readView(v) : null
    return view ? { kind: 'request', view, at } : { kind: 'unread', status }
  }
  if (type === 'application/problem+json' && record(v) && text(v.code) && text(v.detail)) {
    const tell = record(v.tell) && text(v.tell.host) && text(v.tell.uri) && text(v.tell.link) ? v.tell : null
    return { kind: 'refused', problem: { ...v, status, fix: text(v.fix) ? v.fix : '', tell } as unknown as OAuthRequestProblem, retryAfterS: retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null }
  }
  // Plain text is the form a control without this page gives, whatever it was asked for.
  if (type === 'text/plain' && (status === 200 || status === 400)) return { kind: 'updating' }
  return { kind: 'unread', status }
}

/** How a page that ends is marked: `ok`, nothing is wrong; `warn`, a wait or a press mends it; `critical`, not to be gone on with. */
export type Mark = 'ok' | 'warn' | 'critical'

/**
 * A refused request, for the person: what is wrong, and what to do. Control's own sentence names parameters and is for whoever makes the
 * application; the page gives it last, to be passed on. Said of a `warn`, it would say the same thing twice, and is left out.
 */
export const REFUSED: Readonly<Record<OAuthRequestRefusal, { mark: Mark; title: string; text: string }>> = {
  'parameter-repeated': { mark: 'critical', title: 'This link is not a valid request', text: 'Nothing was allowed. If someone gave you the link, close this page. If you started this yourself, connect again from the application.' },
  'oauth-unavailable': { mark: 'critical', title: 'This viz is not set up to connect applications', text: 'Nothing was allowed. Ask whoever runs your viz.' },
  'client-id-refused': { mark: 'critical', title: 'viz does not accept this application', text: 'Nothing was allowed, and connecting again would end the same way. Only whoever makes the application can mend this.' },
  'client-document-unusable': { mark: 'critical', title: "The application's description cannot be used", text: 'Nothing was allowed, and connecting again would end the same way. Only whoever makes the application can mend this.' },
  'client-document-unavailable': { mark: 'warn', title: "The application's address did not answer", text: 'viz reads there what the application says about itself. Nothing was allowed.' },
  'client-unknown': { mark: 'critical', title: 'viz does not know this application', text: 'Nothing was allowed. If you started this yourself, connect again from the application.' },
  'redirect-uri-unregistered': { mark: 'critical', title: 'This link names an address the application did not register', text: 'The access would have gone there, so viz gave none. If someone gave you the link, close this page. If you started this yourself, connect again from the application.' },
  'request-refused': { mark: 'critical', title: 'viz cannot give what this application asks for', text: 'It asked in a way that viz does not accept, or for access that viz gives to no application. Nothing was allowed.' },
  'too-many-requests': { mark: 'warn', title: 'Too many requests', text: 'Your network sent too many in the last minute. Nothing was allowed.' },
}

/** The same words where an approval was sent before and has no answer, without the sentence that says that nothing was allowed: something may have been. */
export const withoutClaim = (text: string): string => text.replace(/(Nothing was allowed|The access would have gone there)[^.]*\.\s?/, '').trim()

export interface ScopeRow {
  scope: OAuthScope
  /** What it allows, in control's words, as a sentence starts. */
  words: string
  /** The key signed in with holds it. True until a key has been checked. */
  held: boolean
  /** The application named it. False: it named only a wider one, which includes this. */
  asked: boolean
}

/** By what they reach: reading, then suggesting, then changing things. What a scope includes stands right above it. */
const REACH: readonly string[] = ['read', 'monitors:read', 'dashboards:read', 'dashboards:write', 'dashboards:apply']
const includes = (wide: string): readonly OAuthScope[] => (Object.hasOwn(OAUTH_SCOPE_INCLUDES, wide) ? OAUTH_SCOPE_INCLUDES[wide as OAuthScope] : [])

/** A scope of `OAUTH_SCOPE_INCLUDES` in the middle of a sentence. */
const DOING: Partial<Record<OAuthScope, string>> = { 'dashboards:read': 'reading dashboards', 'dashboards:write': 'suggesting changes', 'dashboards:apply': 'changing dashboards' }
const doing = (scopes: readonly OAuthScope[]): string => scopes.map((s) => DOING[s] ?? s).join(' and ')
const capital = (s: string): string => `${s[0]!.toUpperCase()}${s.slice(1)}`

/** What the application asks for, and what comes with it: a wider scope lets its holder do what it includes, asked for or not (contracts/oauth.ts, `OAUTH_SCOPE_INCLUDES`). */
export function scopeRows({ scopes, words }: Pick<OAuthRequestView, 'scopes' | 'words'>, withheld: readonly string[]): ScopeRow[] {
  const all = new Set<string>([...scopes, ...scopes.flatMap(includes)])
  const known = REACH.filter((s) => all.delete(s))
  return ([...known, ...all] as OAuthScope[]).map((scope) => ({ scope, words: capital(words[scope]), held: !withheld.includes(scope), asked: scopes.includes(scope) }))
}

/** Ticked beforehand: what only reads or suggests. Not what takes effect without anybody looking at it first, nor a scope this page does not know. */
export const BEFOREHAND: ReadonlySet<string> = new Set(REACH.filter((s) => s !== 'dashboards:apply'))

export interface Choice extends ScopeRow {
  /** Would be allowed by a press on Approve. */
  on: boolean
}

/** What stands ticked. `pressed`: the boxes the person changed, and those that changed with them (`tick`). */
export const choices = (rows: readonly ScopeRow[], pressed: ReadonlyMap<string, boolean>): Choice[] =>
  rows.map((r) => ({ ...r, on: r.held && (pressed.get(r.scope) ?? BEFOREHAND.has(r.scope)) }))

/**
 * A press on the box of `scope`. Ticking a wider one ticks what it includes, and unticking what it includes unticks it: whoever may suggest changes to
 * dashboards can read them, so a box for reading that could be off beside it would say a thing that is not so. `said`: which others changed, and why.
 */
export function tick(of: readonly Choice[], scope: OAuthScope, on: boolean): { changed: OAuthScope[]; said: string } {
  const others = of.filter((c) => c.held && c.on !== on && (on ? includes(scope).includes(c.scope) : includes(c.scope).includes(scope))).map((c) => c.scope)
  const [wide, narrow] = on ? [[scope], others] : [others, [scope]]
  return {
    changed: [scope, ...others],
    said: others.length === 0 ? '' : `${capital(doing(wide))} ${wide.length === 1 ? 'includes' : 'include'} ${doing(narrow)}, so ${others.length === 1 ? 'both' : 'all three'} are ${on ? 'on' : 'off'}.`,
  }
}

/** What an approval would name: what is ticked, but not what only comes with something wider that is. */
export const allowed = (of: readonly Choice[]): OAuthScope[] =>
  of.filter((c) => c.on && (c.asked || !of.some((w) => w.on && includes(w.scope).includes(c.scope)))).map((c) => c.scope)

/**
 * Whether `link` is the address the person was shown (`uri`) with a query added: the page opens nothing else,
 * whatever an answer says. Same scheme, host, port and path, http or https, and no user name in it.
 */
export function atAddress(link: unknown, uri: string): link is string {
  if (typeof link !== 'string') return false
  try {
    const [a, b] = [new URL(link), new URL(uri)]
    return (a.protocol === 'https:' || a.protocol === 'http:') && a.origin === b.origin && a.pathname === b.pathname && a.username === '' && a.password === '' && a.hash === ''
  } catch {
    return false
  }
}

/** Milliseconds until control stops accepting an approval of this request, or null when it sets no such time. Counted by the browser's running clock from the answer, so a wrong date on the device does not matter. */
export function leftMs(view: Pick<OAuthRequestView, 'checkedAt' | 'approveBefore'>, sinceAnswerMs: number): number | null {
  return view.approveBefore === null ? null : Date.parse(view.approveBefore) - Date.parse(view.checkedAt) - sinceAnswerMs
}

/** A host this long fits one line of the narrowest screen (320 px) in the mono face. */
const LINE = 32

/**
 * A host in the pieces a line may be broken between. One that fits a line is one piece: "claude." at the end of a line and "ai could
 * have written it" on the next read as two sentences. A longer one is broken after a dot, and not at a hyphen, where a browser would:
 * "login.acme" on one line and "-corp.example" on the next reads as another host. Its end stays together, with a short label before it
 * ("example.co.uk"): the end says whose host it is, and "com could have" at the start of a line reads as a word.
 */
export function hostParts(host: string): string[] {
  if (host.length <= LINE) return [host]
  const labels = host.split(/(?<=\.)/)
  const end = labels.length > 2 && labels.at(-2)!.length <= 4 ? 3 : 2
  return [...labels.slice(0, -end), labels.slice(-end).join('')]
}

/** What an application calls itself: at most this much of it before the person asks for the rest. */
const NAME = 40
/** The name without quotation marks, which the page puts around it, and the start of it when it is long. Cut between signs a person sees as one. */
export function nameParts(name: string): { whole: string; start: string | null } {
  const whole = unquoted(name)
  const letters = Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(whole), (x) => x.segment)
  return { whole, start: letters.length <= NAME ? null : `${letters.slice(0, NAME).join('').trimEnd()}…` }
}

/** An address exactly as it was sent, with its host in the same pieces: the end of a broken host reads as a host here too. */
export function addressParts(uri: string): { before: string; host: string[]; after: string } {
  const [, before, host, after] = /^(https?:\/\/)([^/?#]+)(.*)$/s.exec(uri) ?? [uri, '', '', uri]
  return { before: before!, host: host === '' ? [] : hostParts(host!), after: after! }
}

/**
 * Which press counts, on the controls that can come to lie under a press meant for something else.
 *
 * - None that began within `SETTLE_MS` of a change of what can be pressed, or within `TWICE_MS` of the press that asked for that change: the
 *   second click of a double click on "Sign in" lands on whatever stands there once the key is accepted. (`stray`)
 * - On Approve, none that began within `SETTLE_MS` of the window coming to the front or being shown again either. A page of someone else's
 *   can ask for a double click, and uncover this window under the pointer between the two. A key held down since before never counts: another
 *   page can ask for that, and open this one meanwhile.
 * - Nor, on Approve, one before who asks and where the answer goes have been on screen. Whoever writes the link to this page can
 *   have a browser open it further down (a text fragment, `#:~:text=`), and can open it in a window a few lines high.
 */
export const SETTLE_MS = 500
export const TWICE_MS = 1000
export class PressGuard {
  private changed = Number.NEGATIVE_INFINITY
  private asked = Number.NEGATIVE_INFINITY
  /** Approve is not there before this is set. */
  private shown = Number.POSITIVE_INFINITY
  private read = false
  /** The person pressed something that changes what can be pressed, at `now` or as soon as viz answers. */
  asks(now: number): void {
    this.asked = now
  }
  /** What can be pressed changed under the person's hand. */
  changes(now: number): void {
    this.changed = now
  }
  /** Approve appeared, or its window came to the front. */
  settle(now: number): void {
    this.shown = now
  }
  /** Who asks and where the answer goes have been on screen. */
  seen(): void {
    this.read = true
  }
  /** Whether a press that began at `began` was meant for what stood there before. One that was starts the wait again, so a run of them never ends by counting. */
  stray(began: number, now: number): boolean {
    if (began - this.changed >= SETTLE_MS && began - this.asked >= TWICE_MS) return false
    this.changed = Math.max(this.changed, now)
    return true
  }
  /** Why a press on Approve does not count, or null. */
  refuses(began: number, now: number): 'early' | 'unread' | null {
    if (this.stray(began, now) || began - this.shown < SETTLE_MS) {
      this.shown = Math.max(this.shown === Number.POSITIVE_INFINITY ? now : this.shown, now)
      return 'early'
    }
    return this.read ? null : 'unread'
  }
}

/** The part of whoami the page shows. */
export interface Who {
  tenant: string
  name: string | null
}

/** Another connection of the same application that the same key approved, and that still works (contracts/oauth.ts, `earlier`). Times in ms. */
export interface Earlier {
  grant: string
  approvedAt: number
  /** When it last got a token; the approval, when control names no such time. */
  activeAt: number
}

/**
 * How long all of `earlier` have been quiet at `now`, as closely as viz knows: an application in use gets a token about once an
 * hour. Null: one was active within the last hour.
 */
export function quietFor(earlier: readonly Earlier[], now: number): string | null {
  const h = Math.floor((now - Math.max(...earlier.map((e) => e.activeAt))) / 3_600_000)
  return h < 1 ? null : h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`
}

/** Who may approve, as control answered for a key: shown before anything can be approved. */
export interface Approver extends Who {
  /** The public part of the key. */
  prefix: string
  /** Asked for and not held by the key. */
  withheld: string[]
  /** The newest first. */
  earlier: Earlier[]
  /** The tenant lets applications change dashboards by themselves now. Null: control did not say. */
  mayApply: boolean | null
  /** A refusal that is not about the key (a limit of the tenant): approving would meet it now. */
  notice: Refusal | null
}

/** One answer of control's API as `PromClient.json` gives it; status 0 when nothing answered. */
export interface Answer {
  status: number
  body: unknown
}

export function refusalOf(a: Answer): Refusal | null {
  if (a.status < 400 || !record(a.body) || !text(a.body.code) || !text(a.body.detail)) return null
  return { status: a.status, code: a.body.code, detail: a.body.detail, fix: text(a.body.fix) ? a.body.fix : '', retryAfterS: typeof a.body.retryAfterS === 'number' && a.body.retryAfterS > 0 ? a.body.retryAfterS : null }
}

/**
 * Why a key that viz knows cannot approve, after the words that name it ("This key"; the tab's, when nothing was typed): control's own sentences
 * are for whoever sends the request by hand ("grant fewer scopes"). Any other refusal is said in control's words.
 */
export const KEY_REFUSED: Readonly<Record<string, string>> = {
  'missing-scope': "cannot approve: it is not an admin's.",
  'approver-not-a-person': "cannot approve: it is an agent's.",
  'nothing-to-grant': 'cannot approve: it holds nothing of what the application asks for.',
}
/** The two after which only an admin's key helps, which many people who connect an agent do not have. */
export const NEEDS_ADMIN: ReadonlySet<string> = new Set(['missing-scope', 'approver-not-a-person'])

/** Limits at which ending the application's earlier connections makes the room. */
const ENDING_HELPS = new Set(['too-many-grants', 'too-many-keys'])
/** Whether an approval would be refused at a limit now, as far as control has said. `ending`: the person ends the earlier connections with it. */
export const atLimit = (a: Pick<Approver, 'notice' | 'earlier'>, ending: boolean): boolean => a.notice !== null && !(ending && canMakeRoom(a))
export const canMakeRoom = (a: Pick<Approver, 'notice' | 'earlier'>): boolean => a.notice !== null && a.earlier.length > 0 && ENDING_HELPS.has(a.notice.code)

/** A piece of a sentence. `qty`: a number with its unit, which stays on one line in the face of numbers (the system's `vz-qty`). */
export type Piece = string | { qty: string }

/** A limit of the tenant, for the person: what is full and what ends it. `how`: an admin can end a connection sooner, which the documentation shows. Null: not one this page knows. */
export function limitWords(r: Refusal, tenant: string): { parts: Piece[]; how: boolean } | null {
  const now = `Nothing can be approved now: ${tenant}`
  const ends: Piece[] = [', the most it can have. Each ends by itself after ', { qty: `${OAUTH_LIFETIMES.grantDays} days` }, '; an admin can end one sooner']
  switch (r.code) {
    case 'too-many-grants':
      return { parts: [`${now} has `, { qty: String(OAUTH_LIMITS.liveGrantsPerTenant) }, ' connections of applications', ...ends], how: true }
    case 'too-many-clients':
      return { parts: [`${now} has `, { qty: String(OAUTH_LIMITS.clientsPerTenant) }, ' connected applications', ...ends], how: true }
    case 'too-many-keys':
      return { parts: [`${now} has as many keys as it can have, and each connection needs one. An admin can delete a key in Settings.`], how: false }
    case 'too-many-approvals':
      return {
        parts: [
          `${now} approved `,
          { qty: String(OAUTH_LIMITS.approvalsPerHour) },
          ' connections in the last hour, the most it may. This ends ',
          ...(r.retryAfterS === null ? ['within an hour.'] : ['in about ', { qty: `${Math.ceil(r.retryAfterS / 60)} min` }, '.']),
        ],
        how: false,
      }
    default:
      return null
  }
}

export type KeyCheck =
  | { ok: true; approver: Approver }
  /** `key`: this key cannot approve, said at the field. `asked`: whether it can is not known. `request`: nobody can approve this request any more. */
  | { ok: false; about: 'key'; refusal: Refusal | null; status: number; /** The key's name, if viz still knows the key. */ name: string | null }
  | { ok: false; about: 'asked' | 'request'; refusal: Refusal | null; status: number }

/** The earlier connections a dry run lists. One without an id or a time cannot be shown, so it is not offered; a control that lists none has none. */
function readEarlier(list: unknown): Earlier[] {
  const at = (v: unknown): number => (text(v) ? Date.parse(v) : Number.NaN)
  return (Array.isArray(list) ? list : []).flatMap((e: unknown) => {
    if (!record(e) || !text(e.grant) || !Number.isFinite(at(e.approvedAt))) return []
    return [{ grant: e.grant, approvedAt: at(e.approvedAt), activeAt: Number.isFinite(at(e.lastUsedAt)) ? at(e.lastUsedAt) : at(e.approvedAt) }]
  })
}

const readMayApply = (body: unknown): boolean | null => (record(body) && typeof body.agentsMayApply === 'boolean' ? body.agentsMayApply : null)

/** Refusals of a dry run that no other key and no second try would change: the request itself is over. */
const REQUEST_OVER = new Set(['already-approved', 'registration-expired', 'client-unknown', 'invalid', 'oauth-unavailable'])

/** What a key comes to: `who` is whoami's answer, `dry` the dry run of the approval, which is control's own word on what the key may grant. */
export function readKeyCheck(prefix: string, who: Answer, dry: Answer): KeyCheck {
  const name = record(who.body) && who.status === 200 && text(who.body.name) ? who.body.name : null
  if (who.status === 401 || dry.status === 401) return { ok: false, about: 'key', refusal: refusalOf(who) ?? refusalOf(dry), status: 401, name }
  const refusal = refusalOf(dry)
  if (dry.status === 403) return refusal ? { ok: false, about: 'key', refusal, status: 403, name } : { ok: false, about: 'asked', refusal, status: 403 }
  if (refusal && REQUEST_OVER.has(refusal.code)) return { ok: false, about: 'request', refusal, status: dry.status }
  const me = record(who.body) && who.status === 200 && text(who.body.tenant) ? { tenant: who.body.tenant, name } : null
  if (!me) return { ok: false, about: 'asked', refusal: null, status: who.status }
  if (dry.status === 201 && record(dry.body) && Array.isArray(dry.body.withheld)) return { ok: true, approver: { ...me, prefix, withheld: dry.body.withheld.filter(text), earlier: readEarlier(dry.body.earlier), mayApply: readMayApply(dry.body), notice: null } }
  // A limit of the tenant (409, 429): the key may approve, and the person can make room and press Approve. The refusal says what an
  // approval would have: what the key does not hold, and the earlier connections that could make the room.
  if (refusal && (dry.status === 409 || dry.status === 429)) {
    const { withheld, earlier } = dry.body as Record<string, unknown>
    return { ok: true, approver: { ...me, prefix, withheld: Array.isArray(withheld) ? withheld.filter(text) : [], earlier: readEarlier(earlier), mayApply: readMayApply(dry.body), notice: refusal } }
  }
  return { ok: false, about: 'asked', refusal, status: dry.status }
}

export type Approval =
  | { kind: 'approved'; link: string }
  /** The key stopped being accepted since it was checked. */
  | { kind: 'key' }
  | { kind: 'over'; refusal: Refusal }
  | { kind: 'refused'; refusal: Refusal }
  /** No answer: the approval may have been made. Pressing again is safe, because a request has one approval. */
  | { kind: 'lost' }
  /** The answer names another address than the one shown. Nothing is opened. */
  | { kind: 'elsewhere' }

export function readApproval(a: Answer, uri: string): Approval {
  if (a.status === 201 && record(a.body)) return atAddress(a.body.redirect, uri) ? { kind: 'approved', link: a.body.redirect } : { kind: 'elsewhere' }
  if (a.status === 401) return { kind: 'key' }
  const refusal = refusalOf(a)
  if (!refusal || a.status >= 500) return refusal && refusal.code === 'oauth-unavailable' ? { kind: 'over', refusal } : { kind: 'lost' }
  return REQUEST_OVER.has(refusal.code) ? { kind: 'over', refusal } : { kind: 'refused', refusal }
}
