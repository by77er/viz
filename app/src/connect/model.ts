/**
 * The approval page's rules (decision D107), apart from the page: what an answer of control comes to, which
 * scopes may be ticked, which address may be opened, until when, and which press counts. Pure: model.test.ts.
 */
import { OAUTH_REQUEST_TYPE, OAUTH_SCOPE_WORDS, type OAuthRequestProblem, type OAuthRequestRefusal, type OAuthRequestView, type OAuthScope } from '../../../contracts/oauth'

/** A refusal in control's own words (RFC 9457 with viz's `code` and `fix`). */
export interface Refusal {
  status: number
  code: string
  detail: string
  fix: string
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
  if (!Array.isArray(v.scopes) || v.scopes.length === 0 || !v.scopes.every(text)) return null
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

/** A refused request's heading: what is wrong, before control's sentences say why and what to do. */
export const REFUSED_TITLE: Readonly<Record<OAuthRequestRefusal, string>> = {
  'parameter-repeated': 'This link is not a valid request',
  'oauth-unavailable': 'viz is not set up to connect applications',
  'client-id-refused': 'This application\'s address is not accepted',
  'client-document-unusable': 'The application\'s description cannot be used',
  'client-document-unavailable': 'The description could not be read just now',
  'client-unknown': 'viz does not know this application',
  'redirect-uri-unregistered': 'The return address is not registered',
  'request-refused': 'viz does not offer what was asked for',
  'too-many-requests': 'Too many requests',
}

/**
 * What it means for the person, before control's sentence, where that one names parameters: it is for whoever wrote the application,
 * and the person can hand it on.
 */
export const REFUSED_WHY: Partial<Record<OAuthRequestRefusal, string>> = {
  'parameter-repeated': 'The application, or whoever sent you this link, made it in a way that viz does not accept.',
  'redirect-uri-unregistered': 'The request asks for the answer at an address the application did not register, so viz sends nothing there.',
  'request-refused': 'The application asked in a way that viz does not accept. If you return to it, it is told:',
}

export interface ScopeRow {
  scope: OAuthScope
  /** What it allows, as a sentence starts; null when this page has no words for it (a control newer than the page), and then it cannot be allowed here. */
  words: string | null
  /** The key signed in with holds it. True until a key has been checked. */
  held: boolean
}

export function scopeRows(scopes: readonly OAuthScope[], withheld: readonly string[]): ScopeRow[] {
  return scopes.map((scope) => {
    const words = Object.hasOwn(OAUTH_SCOPE_WORDS, scope) ? OAUTH_SCOPE_WORDS[scope] : null
    return { scope, words: words === null ? null : `${words[0]!.toUpperCase()}${words.slice(1)}`, held: !withheld.includes(scope) }
  })
}

/** What an approval would name: ticked, describable, and held by the key. */
export const allowed = (rows: readonly ScopeRow[], unticked: ReadonlySet<string>): OAuthScope[] => rows.filter((r) => r.words !== null && r.held && !unticked.has(r.scope)).map((r) => r.scope)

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
 * "login.acme" on one line and "-corp.example" on the next reads as another host.
 */
export const hostParts = (host: string): string[] => (host.length <= LINE ? [host] : host.split(/(?<=\.)/))

/** An address exactly as it was sent, with its host in the same pieces: the end of a broken host reads as a host here too. */
export function addressParts(uri: string): { before: string; host: string[]; after: string } {
  const [, before, host, after] = /^(https?:\/\/)([^/?#]+)(.*)$/s.exec(uri) ?? [uri, '', '', uri]
  return { before: before!, host: host === '' ? [] : hostParts(host!), after: after! }
}

/**
 * Which press on Approve counts.
 *
 * - One that began within `SETTLE_MS` of the button appearing, or of the window coming to the front or being shown
 *   again, does not: it was aimed at whatever was there before. That is a double click on "Sign in", and it is a page of
 *   someone else's that asks for a double click and uncovers this window under the pointer between the two. A key held
 *   down since before never counts either: another page can ask for that, and open this one meanwhile.
 * - Nor does one before who asks and where the answer goes have been on screen. Whoever writes the link to this page can
 *   have a browser open it further down (a text fragment, `#:~:text=`), and can open it in a window a few lines high.
 */
export const SETTLE_MS = 500
export class PressGuard {
  private since = Number.POSITIVE_INFINITY
  private read = false
  /** The window or the button changed under the person's hand at `now`. */
  settle(now: number): void {
    this.since = now
  }
  /** Who asks and where the answer goes have been on screen. */
  seen(): void {
    this.read = true
  }
  /** Why a press that began at `began` does not count, or null. A press that came too early starts the wait again, so a run of them never ends by counting. */
  refuses(began: number, now: number): 'early' | 'unread' | null {
    if (began - this.since < SETTLE_MS) {
      this.since = Math.max(this.since === Number.POSITIVE_INFINITY ? now : this.since, now)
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
  return { status: a.status, code: a.body.code, detail: a.body.detail, fix: text(a.body.fix) ? a.body.fix : '' }
}

/**
 * Why a key that viz knows may not approve, said at the field: control's own sentences are for whoever sends the request by hand
 * ("grant fewer scopes"). Any other refusal is said in control's words. `key` names the key: the one in the field, or the
 * tab's, when the field under these words is empty.
 */
export const KEY_REFUSED: Readonly<Record<string, (key: string) => string>> = {
  'missing-scope': (key) => `${key} may not approve: it does not hold the admin scope. Paste a person's key that does.`,
  'approver-not-a-person': (key) => `${key} is an agent's, and an agent may not approve an application. Paste a person's key that holds the admin scope.`,
  'nothing-to-grant': (key) =>
    `${key} holds nothing of what the application asks for, and an application never gets more than the key that approves it. Paste a key that also holds one of the scopes above.`,
}

export type KeyCheck =
  | { ok: true; approver: Approver }
  /** `key`: this key cannot approve, said at the field. `asked`: whether it can is not known. `request`: nobody can approve this request any more. */
  | { ok: false; about: 'key' | 'asked' | 'request'; refusal: Refusal | null; status: number }

/** The earlier connections a dry run lists. One without an id or a time cannot be shown, so it is not offered; a control that lists none has none. */
function readEarlier(list: unknown): Earlier[] {
  const at = (v: unknown): number => (text(v) ? Date.parse(v) : Number.NaN)
  return (Array.isArray(list) ? list : []).flatMap((e: unknown) => {
    if (!record(e) || !text(e.grant) || !Number.isFinite(at(e.approvedAt))) return []
    return [{ grant: e.grant, approvedAt: at(e.approvedAt), activeAt: Number.isFinite(at(e.lastUsedAt)) ? at(e.lastUsedAt) : at(e.approvedAt) }]
  })
}

/** Refusals of a dry run that no other key and no second try would change: the request itself is over. */
const REQUEST_OVER = new Set(['already-approved', 'registration-expired', 'client-unknown', 'invalid', 'oauth-unavailable'])

/** What a key comes to: `who` is whoami's answer, `dry` the dry run of the approval, which is control's own word on what the key may grant. */
export function readKeyCheck(prefix: string, who: Answer, dry: Answer): KeyCheck {
  if (who.status === 401 || dry.status === 401) return { ok: false, about: 'key', refusal: refusalOf(who) ?? refusalOf(dry), status: 401 }
  const refusal = refusalOf(dry)
  if (dry.status === 403) return { ok: false, about: refusal ? 'key' : 'asked', refusal, status: 403 }
  if (refusal && REQUEST_OVER.has(refusal.code)) return { ok: false, about: 'request', refusal, status: dry.status }
  const me = record(who.body) && who.status === 200 && text(who.body.tenant) ? { tenant: who.body.tenant, name: text(who.body.name) ? who.body.name : null } : null
  if (!me) return { ok: false, about: 'asked', refusal: null, status: who.status }
  if (dry.status === 201 && record(dry.body) && Array.isArray(dry.body.withheld)) return { ok: true, approver: { ...me, prefix, withheld: dry.body.withheld.filter(text), earlier: readEarlier(dry.body.earlier), notice: null } }
  // A limit of the tenant (409, 429): the key may approve, and the person can make room and press Approve.
  if (refusal && (dry.status === 409 || dry.status === 429)) return { ok: true, approver: { ...me, prefix, withheld: [], earlier: [], notice: refusal } }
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
