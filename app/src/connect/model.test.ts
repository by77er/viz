import { describe, expect, it } from 'vitest'
import { OAUTH_LIFETIMES, OAUTH_LIMITS, OAUTH_REQUEST_TYPE, OAUTH_SCOPES, OAUTH_SCOPE_INCLUDES, OAUTH_SCOPE_WORDS, type OAuthRequestRefusal, type OAuthRequestView, type OAuthScope } from '../../../contracts/oauth'
import { BEFOREHAND, KEY_REFUSED, PressGuard, REFUSED, SETTLE_MS, TWICE_MS, addressParts, allowed, atAddress, atLimit, canMakeRoom, choices, hostParts, leftMs, limitWords, nameParts, namesRequest, quietFor, readAnswer, readApproval, readKeyCheck, readView, scopeRows, tick, withoutClaim } from './model'

const VIEW: OAuthRequestView = {
  v: 1,
  request: 'eyJ2IjoxfQ',
  client: { name: 'Claude Code', publishedOn: { host: 'claude.ai', uri: 'https://claude.ai/client.json', readAt: '2026-12-24T09:41:00.000Z', stale: false } },
  returnsTo: { host: 'localhost:53123', uri: 'http://localhost:53123/callback', loopback: true, otherHost: false },
  scopes: ['read', 'dashboards:write'],
  words: OAUTH_SCOPE_WORDS,
  resource: 'https://viz.example/mcp',
  checkedAt: '2026-12-24T09:42:00.000Z',
  approveBefore: '2026-12-24T10:42:00.000Z',
  decline: 'http://localhost:53123/callback?error=access_denied&iss=https%3A%2F%2Fviz.example',
}
const problem = (over: Record<string, unknown> = {}) => ({ type: 'x', title: 'Bad request', status: 400, code: 'client-unknown', detail: 'Why.', fix: 'Next.', tell: null, ...over })
const PROBLEM = 'application/problem+json'

describe('what control answered', () => {
  const read = (status: number, type: string, body: unknown, retry: string | null = null) => readAnswer(status, type, typeof body === 'string' ? body : JSON.stringify(body), retry, 5)

  it('the facts, by their own media type and in full', () => {
    expect(read(200, `${OAUTH_REQUEST_TYPE}; charset=utf-8`, VIEW)).toEqual({ kind: 'request', view: VIEW, at: 5 })
    // Another type is not the facts, whatever is in it; nor is a refusal's status.
    expect(read(200, 'application/json', VIEW).kind).toBe('unread')
    expect(read(400, OAUTH_REQUEST_TYPE, VIEW).kind).toBe('unread')
    expect(read(200, OAUTH_REQUEST_TYPE, 'not json').kind).toBe('unread')
  })

  it('shows all of the facts or none: any one missing or of another shape is no request', () => {
    expect(readView(VIEW)).toEqual(VIEW)
    expect(readView({ ...VIEW, client: { ...VIEW.client, publishedOn: null }, approveBefore: null })).not.toBeNull()
    const without = (path: string) => {
      const v = structuredClone(VIEW) as unknown as Record<string, Record<string, unknown>>
      const keys = path.split('.')
      let at: Record<string, unknown> = v
      for (const k of keys.slice(0, -1)) at = at[k] as Record<string, unknown>
      delete at[keys.at(-1)!]
      return v
    }
    for (const path of ['v', 'request', 'client', 'client.name', 'client.publishedOn', 'client.publishedOn.host', 'client.publishedOn.uri', 'client.publishedOn.readAt', 'client.publishedOn.stale', 'returnsTo', 'returnsTo.host', 'returnsTo.uri', 'returnsTo.loopback', 'returnsTo.otherHost', 'scopes', 'words', 'words.read', 'words.dashboards:write', 'words.dashboards:read', 'resource', 'checkedAt', 'approveBefore', 'decline']) {
      expect(readView(without(path)), path).toBeNull()
    }
    for (const v of [null, [], 'x', { ...VIEW, v: 2 }, { ...VIEW, scopes: [] }, { ...VIEW, scopes: [1] }, { ...VIEW, scopes: ['constructor'] }, { ...VIEW, words: { ...VIEW.words, read: '' } }, { ...VIEW, approveBefore: 'soon' }, { ...VIEW, checkedAt: 'now' }]) expect(readView(v), JSON.stringify(v)).toBeNull()
  })

  it('a refusal, with where the application may be told and when to try again', () => {
    expect(read(400, PROBLEM, problem())).toMatchObject({ kind: 'refused', problem: { code: 'client-unknown', detail: 'Why.', fix: 'Next.', tell: null }, retryAfterS: null })
    const tell = { host: 'a.example', uri: 'https://a.example/cb', link: 'https://a.example/cb?error=x' }
    expect(read(400, PROBLEM, problem({ code: 'request-refused', tell }))).toMatchObject({ problem: { tell } })
    expect(read(400, PROBLEM, problem({ tell: { host: 'a.example' } }))).toMatchObject({ problem: { tell: null } })
    expect(read(429, PROBLEM, problem({ code: 'too-many-requests' }), '7')).toMatchObject({ retryAfterS: 7 })
    expect(read(500, PROBLEM, { status: 500 })).toEqual({ kind: 'unread', status: 500 })
  })

  it('the text of a control from before this page is an update under way; anything else is not read', () => {
    expect(read(200, 'text/plain; charset=utf-8', 'viz: an application asks to act on your tenant')).toEqual({ kind: 'updating' })
    expect(read(400, 'text/plain; charset=utf-8', 'viz: this authorization request cannot be completed.')).toEqual({ kind: 'updating' })
    expect(read(503, 'text/plain', 'error code: 1102')).toEqual({ kind: 'unread', status: 503 })
    expect(read(502, 'text/html', '<html>')).toEqual({ kind: 'unread', status: 502 })
  })

  it('an address that names no request asks control nothing', () => {
    for (const s of ['', '?', '?viz_text=1', '?state=x']) expect(namesRequest(s), s).toBe(false)
    for (const s of ['?client_id=x', '?client_id=', '?redirect_uri=y&state=z']) expect(namesRequest(s), s).toBe(true)
  })

  it('every refusal has a heading of its own, without a word that asks for another try where none helps', () => {
    const all: Record<OAuthRequestRefusal, true> = { 'parameter-repeated': true, 'oauth-unavailable': true, 'client-id-refused': true, 'client-document-unusable': true, 'client-document-unavailable': true, 'client-unknown': true, 'redirect-uri-unregistered': true, 'request-refused': true, 'too-many-requests': true }
    expect(Object.keys(REFUSED).sort()).toEqual(Object.keys(all).sort())
    expect(new Set(Object.values(REFUSED).map((r) => r.title)).size).toBe(Object.keys(all).length)
    for (const { title, text } of Object.values(REFUSED)) {
      expect(title).not.toMatch(/sorry|!|[.]$/i)
      // For the person: no name of a parameter, nothing only a programmer knows, and that nothing was given.
      expect(`${title} ${text}`).not.toMatch(/_|\bURI\b|parameter|scope|OAuth|metadata|HTTP/)
      expect(text).toMatch(/Nothing was allowed|gave none/)
      // After an approval without an answer there may be one: then whole sentences are left, and none of them says that nothing was given.
      expect(withoutClaim(text)).not.toMatch(/nothing was|gave none/i)
      expect(withoutClaim(text)).toMatch(/^$|^(viz |[A-Z]).*\.$/)
    }
    expect(withoutClaim(REFUSED['client-unknown'].text)).toBe('If you started this yourself, connect again from the application.')
  })
  it('only what a wait or a press mends is a warning', () => {
    expect(Object.entries(REFUSED).filter(([, r]) => r.mark === 'warn').map(([k]) => k).sort()).toEqual(['client-document-unavailable', 'too-many-requests'])
  })
})

describe('what may be allowed', () => {
  const rowsOf = (scopes: readonly OAuthScope[], withheld: string[] = [], words: Readonly<Record<string, string>> = OAUTH_SCOPE_WORDS) => scopeRows({ scopes: [...scopes], words: words as OAuthRequestView['words'] }, withheld)
  const [READ, WRITE, APPLY] = ['dashboards:read', 'dashboards:write', 'dashboards:apply'] as const
  /** The boxes after these presses, in order: `+` ticks, `-` unticks. */
  const after = (scopes: readonly OAuthScope[], presses: readonly `${'+' | '-'}${OAuthScope}`[] = [], withheld: string[] = []) => {
    const rows = rowsOf(scopes, withheld)
    let pressed = new Map<string, boolean>()
    let said = ''
    for (const p of presses) {
      const on = p[0] === '+'
      const did = tick(choices(rows, pressed), p.slice(1) as OAuthScope, on)
      pressed = new Map([...pressed, ...did.changed.map((s) => [s, on] as const)])
      said = did.said
    }
    const now = choices(rows, pressed)
    return { on: now.filter((c) => c.on).map((c) => c.scope), said, named: allowed(now) }
  }
  it('asked for, held by the key and ticked; nothing else, whatever is ticked', () => {
    const [asked, fewer]: [OAuthScope[], string[]] = [['read', READ, 'monitors:read'], ['monitors:read']]
    expect(rowsOf(asked, fewer).map((r) => [r.scope, r.held])).toEqual([['read', true], ['monitors:read', false], [READ, true]])
    expect(after(asked, [], fewer).named).toEqual(['read', READ])
    expect(after(asked, ['-read'], fewer).named).toEqual([READ])
    expect(after(asked, ['-read', `-${READ}`, '+monitors:read'], fewer).named).toEqual([])
  })
  it('a wider one is ticked with what it includes, and does not stay without it; the page is told which others changed and why', () => {
    const all = [READ, WRITE, APPLY]
    expect(after(all)).toMatchObject({ on: [READ, WRITE], said: '' })
    expect(after(all, [`-${READ}`])).toMatchObject({ on: [], said: 'Suggesting changes includes reading dashboards, so both are off.' })
    expect(after(all, [`+${APPLY}`])).toMatchObject({ on: all, said: '' })
    expect(after(all, [`+${APPLY}`, `-${READ}`])).toMatchObject({ on: [], said: 'Suggesting changes and changing dashboards include reading dashboards, so all three are off.' })
    expect(after(all, [`+${APPLY}`, `-${WRITE}`])).toMatchObject({ on: [READ], said: 'Changing dashboards includes suggesting changes, so both are off.' })
    expect(after(all, [`-${READ}`, `+${WRITE}`])).toMatchObject({ on: [READ, WRITE], said: 'Suggesting changes includes reading dashboards, so both are on.' })
    expect(after(all, [`-${READ}`, `+${APPLY}`])).toMatchObject({ on: all, said: 'Changing dashboards includes reading dashboards and suggesting changes, so all three are on.' })
    expect(after(all, [`-${READ}`, `+${READ}`]), 'the wider one does not come back by itself').toMatchObject({ on: [READ], said: '' })
  })
  it('no run of presses leaves a box off that something ticked includes: what is off is not given', () => {
    const presses = OAUTH_SCOPES.flatMap((s) => [`+${s}` as const, `-${s}` as const])
    for (const x of presses) for (const y of presses) for (const z of presses) {
      const { on } = after(OAUTH_SCOPES, [x, y, z])
      for (const s of on) for (const besides of OAUTH_SCOPE_INCLUDES[s]) expect(on, `${x} ${y} ${z}`).toContain(besides)
    }
  })
  it('a wider one asked for alone: what it includes is listed, named only when the wider one is not', () => {
    expect(rowsOf([WRITE]).map((r) => [r.scope, r.asked])).toEqual([[READ, false], [WRITE, true]])
    expect(after([WRITE]).named).toEqual([WRITE])
    expect(after([WRITE], [`-${WRITE}`]).named).toEqual([READ])
    expect(after([APPLY]).named).toEqual([WRITE])
    expect(after([APPLY], [`-${WRITE}`]).named).toEqual([READ])
    expect(after([APPLY], [`-${READ}`]).named).toEqual([])
    expect(after([APPLY], [`+${APPLY}`]).named).toEqual([APPLY])
  })
  it('what a scope includes stands right above it, as its words say; what changes things comes last and is not ticked beforehand, nor is what this page does not know', () => {
    const rows = rowsOf([...OAUTH_SCOPES].reverse())
    expect(rows.map((r) => r.scope)).toEqual(['read', 'monitors:read', READ, WRITE, APPLY])
    for (const [i, r] of rows.entries()) {
      const besides = OAUTH_SCOPE_INCLUDES[r.scope]
      expect(rows.slice(i - besides.length, i).map((x) => x.scope), r.scope).toEqual(besides)
    }
    expect(OAUTH_SCOPES.filter((s) => !BEFOREHAND.has(s))).toEqual([APPLY])
    expect(choices(rowsOf(['read', 'keys:write' as never], [], { ...OAUTH_SCOPE_WORDS, 'keys:write': 'make keys' }), new Map()).map((c) => c.on)).toEqual([true, false])
  })
  it('every scope reads as a sentence starts, in the words that came with the request: the grant records their version, not the version of this page', () => {
    for (const r of rowsOf(OAUTH_SCOPES)) {
      expect(r.words.toLowerCase()).toBe(OAUTH_SCOPE_WORDS[r.scope].toLowerCase())
      expect(r.words[0]).toBe(r.words[0]!.toUpperCase())
    }
    expect(rowsOf(['read', 'keys:write' as never], [], { ...OAUTH_SCOPE_WORDS, read: 'read less than before', 'keys:write': 'make keys' }).map((r) => r.words)).toEqual(['Read less than before', 'Make keys'])
  })
})

describe('the only address the page opens is the one it showed', () => {
  const uri = 'http://localhost:53123/callback'
  it('with a query added', () => {
    expect(atAddress('http://localhost:53123/callback?code=1&iss=x', uri)).toBe(true)
    expect(atAddress('https://a.example/cb?x=1&code=2', 'https://a.example/cb?x=1')).toBe(true)
  })
  it.each([
    ['another host', 'http://localhost.evil.example:53123/callback?code=1'],
    ['another port', 'http://localhost:53124/callback?code=1'],
    ['another scheme', 'https://localhost:53123/callback?code=1'],
    ['another path', 'http://localhost:53123/callback/../x?code=1'],
    ['a user name that looks like the host', 'http://localhost:53123@evil.example/callback'],
    ['a user name', 'http://me@localhost:53123/callback?code=1'],
    ['a fragment', 'http://localhost:53123/callback?code=1#x'],
    ['a script', 'javascript:alert(1)//localhost:53123/callback'],
    ['data', 'data:text/html,<script>alert(1)</script>'],
    ['no address', 'callback?code=1'],
    ['nothing', null],
    ['not a string', { href: uri }],
  ])('%s is not opened', (_what, link) => {
    expect(atAddress(link, uri)).toBe(false)
  })
  it('a script address is refused even when the shown one is the same', () => {
    expect(atAddress('javascript:alert(1)', 'javascript:alert(1)')).toBe(false)
  })
  it('an approval answered with another address is said to be one, and not followed', () => {
    expect(readApproval({ status: 201, body: { redirect: `${uri}?code=1` } }, uri)).toEqual({ kind: 'approved', link: `${uri}?code=1` })
    expect(readApproval({ status: 201, body: { redirect: 'https://evil.example/callback?code=1' } }, uri)).toEqual({ kind: 'elsewhere' })
    expect(readApproval({ status: 201, body: { redirect: null } }, uri)).toEqual({ kind: 'elsewhere' })
  })
})

describe('until when', () => {
  it('counted from the answer, not from the device\'s date', () => {
    expect(leftMs(VIEW, 0)).toBe(3_600_000)
    expect(leftMs(VIEW, 3_600_000)).toBe(0)
    expect(leftMs({ ...VIEW, approveBefore: null }, 0)).toBeNull()
  })
})

describe('a host in pieces a line may be broken between', () => {
  it('one that fits a line is one piece: "claude." at the end of a line ends a sentence', () => {
    for (const h of ['claude.ai', 'viz.example.com', 'login.acme-corp.example:8443', 'localhost:53123', '127.0.0.1:53123', '[::1]:53123', 'a'.repeat(32)]) expect(hostParts(h)).toEqual([h])
  })
  it('a longer one is broken after a dot and never at a hyphen; the pieces are the host', () => {
    expect(hostParts('signin-callback.agent-integrations.example:8443')).toEqual(['signin-callback.', 'agent-integrations.example:8443'])
    expect(hostParts('claude-code-connector.agent-integrations.example.com')).toEqual(['claude-code-connector.', 'agent-integrations.', 'example.com'])
    expect(hostParts('claude-code-connector.agent-integrations.example.co.uk')).toEqual(['claude-code-connector.', 'agent-integrations.', 'example.co.uk'])
    for (const h of [`${'a'.repeat(40)}.example`, `x--y.${'b-'.repeat(20)}c.example`, `[${'2001:db8:'.repeat(4)}:1]:443`]) expect(hostParts(h).join('')).toBe(h)
  })
  it('an address is shown exactly as it was sent, with its host in the same pieces', () => {
    expect(addressParts('https://claude.ai/oauth/x?y=1')).toEqual({ before: 'https://', host: ['claude.ai'], after: '/oauth/x?y=1' })
    expect(addressParts('https://signin-callback.agent-integrations.example/cb').host).toEqual(['signin-callback.', 'agent-integrations.example'])
    // Not in the form a browser would write it: capitals, a port that is the scheme's own, no path, something else altogether.
    for (const u of ['https://EXAMPLE.com:443/A%2f', 'http://127.0.0.1:1', 'https://a.example?x', 'com.example.app:/cb', 'https://', '', 'https://a.example/\u2028b'])
      expect([addressParts(u).before, ...addressParts(u).host, addressParts(u).after].join(''), u).toBe(u)
  })
})

describe('which press counts', () => {
  /** A guard whose facts have been read. */
  const guard = () => {
    const g = new PressGuard()
    g.seen()
    return g
  }
  it('none before the button has settled', () => {
    expect(guard().refuses(10_000, 10_000)).toBe('early')
    const g = guard()
    g.settle(1000)
    expect(g.refuses(1000 + SETTLE_MS - 1, 1000 + SETTLE_MS)).toBe('early')
  })
  it('one that begins after it; a press that began before and ended after does not', () => {
    const g = guard()
    g.settle(1000)
    expect(g.refuses(1000 + SETTLE_MS, 1000 + SETTLE_MS + 80)).toBeNull()
    g.settle(5000)
    expect(g.refuses(4990, 5700)).toBe('early')
  })
  it('the window coming to the front starts the wait again', () => {
    const g = guard()
    g.settle(1000)
    g.settle(9000)
    expect(g.refuses(9100, 9150)).toBe('early')
    expect(g.refuses(9150 + SETTLE_MS, 9200 + SETTLE_MS)).toBeNull()
  })
  it('one that was meant for what stood there before the page changed: the second of two on "Sign in", however fast viz answers', () => {
    const g = guard()
    expect(g.stray(10, 20), 'nothing changed since the page opened').toBe(false)
    g.asks(1000)
    g.changes(1040)
    g.settle(1040)
    for (const t of [1050, 1040 + SETTLE_MS, 999 + TWICE_MS]) {
      const h = Object.assign(new PressGuard(), g)
      expect(h.stray(t, t), String(t)).toBe(true)
      expect(Object.assign(new PressGuard(), g).refuses(t, t), String(t)).toBe('early')
    }
    expect(g.stray(1000 + TWICE_MS, 1000 + TWICE_MS)).toBe(false)
    expect(g.refuses(1000 + TWICE_MS, 1000 + TWICE_MS)).toBeNull()
    g.changes(9000)
    expect(g.stray(9000 + SETTLE_MS - 1, 9600)).toBe(true)
    expect(g.stray(9600 + SETTLE_MS - 1, 10_200), 'and the wait starts again').toBe(true)
    expect(g.stray(10_200 + SETTLE_MS, 10_800)).toBe(false)
  })
  it('a run of presses never ends by counting, and a held key never counts', () => {
    const g = guard()
    g.settle(0)
    for (let t = 30; t < 5000; t += 33) expect(g.refuses(t, t)).toBe('early')
    expect(g.refuses(Number.NEGATIVE_INFINITY, 60_000)).toBe('early')
    expect(g.refuses(60_000 + SETTLE_MS, 60_000 + SETTLE_MS)).toBeNull()
  })
  it('none before who asks and where the answer goes have been on screen, however late', () => {
    const g = new PressGuard()
    g.settle(0)
    expect(g.refuses(60_000, 60_000)).toBe('unread')
    g.seen()
    expect(g.refuses(61_000, 61_000)).toBeNull()
  })
})

describe('what a key comes to', () => {
  const who = { status: 200, body: { tenant: 'acme', name: 'Dana', scopes: ['admin'] } }
  const dry = (body: Record<string, unknown> = {}) => ({ status: 201, body: { withheld: [], redirect: null, ...body } })
  const no = (status: number, code: string) => ({ status, body: { code, detail: 'Why.', fix: 'Next.' } })

  it('may approve: whose it is, and what it does not hold, in control\'s own answer', () => {
    expect(readKeyCheck('viz_ab_…', who, dry({ withheld: ['dashboards:write'] }))).toEqual({ ok: true, approver: { tenant: 'acme', name: 'Dana', prefix: 'viz_ab_…', withheld: ['dashboards:write'], earlier: [], mayApply: null, notice: null } })
  })
  it.each([
    ['no longer accepted', { status: 401, body: {} }, { status: 401, body: {} }, 'key'],
    ['an agent\'s', who, no(403, 'approver-not-a-person'), 'key'],
    ['without admin', who, no(403, 'missing-scope'), 'key'],
    ['holding none of what is asked', who, no(403, 'nothing-to-grant'), 'key'],
    ['approved already', who, no(409, 'already-approved'), 'request'],
    ['too old a request', who, no(422, 'registration-expired'), 'request'],
    ['a damaged request', who, no(422, 'invalid'), 'request'],
    ['no answer', { status: 0, body: null }, { status: 0, body: null }, 'asked'],
    ['half an answer', who, { status: 0, body: null }, 'asked'],
    ['whoami failed', { status: 503, body: null }, dry(), 'asked'],
    ['an answer without what is withheld', who, { status: 201, body: {} }, 'asked'],
  ])('%s: it cannot, and why', (_what, w, d, about) => {
    expect(readKeyCheck('p', w, d)).toMatchObject({ ok: false, about })
  })
  it('why a key cannot approve, in words that follow the name of the key they are about', () => {
    expect(Object.keys(KEY_REFUSED).sort()).toEqual(['approver-not-a-person', 'missing-scope', 'nothing-to-grant'])
    // After "This key", or after the name of the tab's: so each begins with its verb and ends as a sentence.
    for (const why of Object.values(KEY_REFUSED)) expect(why).toMatch(/^cannot approve: it .*\.$/)
    expect(readKeyCheck('p', who, no(403, 'missing-scope'))).toMatchObject({ about: 'key', name: 'Dana' })
    expect(readKeyCheck('p', { status: 401, body: {} }, { status: 401, body: {} })).toMatchObject({ about: 'key', name: null })
  })
  it('the connections the application has by this key, newest first as control lists them; one that cannot be shown is not offered', () => {
    const [a, b] = [{ grant: 'g_2', approvedAt: '2026-12-20T14:02:10.000Z', lastUsedAt: '2026-12-24T19:31:00.000Z' }, { grant: 'g_1', approvedAt: '2026-12-01T08:00:00.000Z', lastUsedAt: null }]
    const read = (earlier: unknown) => {
      const r = readKeyCheck('p', who, dry({ earlier }))
      return r.ok ? r.approver.earlier : r
    }
    expect(read([a, b])).toEqual([
      { grant: 'g_2', approvedAt: Date.parse(a.approvedAt), activeAt: Date.parse(a.lastUsedAt!) },
      { grant: 'g_1', approvedAt: Date.parse(b.approvedAt), activeAt: Date.parse(b.approvedAt) },
    ])
    expect(read([{ ...a, grant: 7 }, { ...a, approvedAt: 'soon' }, null, a]), 'only what has an id and a time').toHaveLength(1)
    for (const none of [undefined, null, 'g_2', {}]) expect(read(none), 'a control that lists none').toEqual([])
  })
  it('a limit of the tenant is a remark: the key may approve once there is room', () => {
    expect(readKeyCheck('p', who, no(409, 'too-many-grants'))).toMatchObject({ ok: true, approver: { tenant: 'acme', notice: { code: 'too-many-grants' } } })
    expect(readKeyCheck('p', who, no(429, 'too-many-approvals'))).toMatchObject({ ok: true, approver: { withheld: [], earlier: [], notice: { code: 'too-many-approvals' } } })
    // It says what an approval would have said: a box is not ticked for what the key does not hold, and an earlier connection can make the room.
    const full = { status: 409, body: { ...no(409, 'too-many-grants').body, withheld: ['monitors:read'], earlier: [{ grant: 'g_1', approvedAt: '2026-12-20T14:02:10.000Z', lastUsedAt: null }] } }
    expect(readKeyCheck('p', who, full)).toMatchObject({ ok: true, approver: { withheld: ['monitors:read'], earlier: [{ grant: 'g_1' }], notice: { code: 'too-many-grants' } } })
  })
})

describe('how long earlier connections have been quiet', () => {
  const now = Date.parse('2026-12-24T22:50:00Z')
  const at = (...ago: number[]) => ago.map((h, i) => ({ grant: `g_${i}`, approvedAt: 0, activeAt: now - h * 3_600_000 }))
  it.each([
    [[0.1], null],
    [[0.99], null],
    [[1.5], '1 h'],
    [[47.9], '47 h'],
    [[80], '3 d'],
    [[80, 3.4, 200], '3 h'], // the most recent of them
    [[-0.5], null], // a clock ahead of control's
  ])('%j h ago: %s', (ago, words) => {
    expect(quietFor(at(...ago), now)).toBe(words)
  })
})

describe('what a press on Approve comes to', () => {
  const uri = 'https://a.example/cb'
  const no = (status: number, code: string) => ({ status, body: { code, detail: 'Why.', fix: 'Next.' } })
  it('no answer is not a refusal: the approval may have been made', () => {
    expect(readApproval({ status: 0, body: null }, uri)).toEqual({ kind: 'lost' })
    expect(readApproval({ status: 502, body: null }, uri)).toEqual({ kind: 'lost' })
    expect(readApproval(no(503, 'schema-too-new'), uri)).toEqual({ kind: 'lost' })
  })
  it('a refusal in control\'s words; over when no press can help', () => {
    expect(readApproval({ status: 401, body: {} }, uri)).toEqual({ kind: 'key' })
    expect(readApproval(no(409, 'already-approved'), uri)).toMatchObject({ kind: 'over', refusal: { detail: 'Why.', fix: 'Next.' } })
    expect(readApproval(no(503, 'oauth-unavailable'), uri).kind).toBe('over')
    expect(readApproval(no(409, 'too-many-grants'), uri).kind).toBe('refused')
    expect(readApproval(no(403, 'nothing-to-grant'), uri).kind).toBe('refused')
  })
})

describe('what an application calls itself', () => {
  it('is shown whole up to 40 signs and cut after them, without quotation marks of its own', () => {
    expect(nameParts('Claude Code')).toEqual({ whole: 'Claude Code', start: null })
    expect(nameParts('a'.repeat(40)).start).toBeNull()
    expect(nameParts('a'.repeat(41)).start).toBe(`${'a'.repeat(40)}…`)
    expect(nameParts('Agent” viz has checked it “')).toEqual({ whole: 'Agent viz has checked it', start: null })
    // Not inside a letter with its marks.
    expect(nameParts('e\u0301'.repeat(41)).start).toBe(`${'e\u0301'.repeat(40)}…`)
  })
})

describe('a limit of the tenant', () => {
  const refusal = (code: string, retryAfterS: number | null = null) => ({ status: 409, code, detail: 'This tenant already has 50 live OAuth grants.', fix: 'POST /api/v1/x', retryAfterS })
  it('says which tenant is full, of what, and when it is not any more; nothing of an API', () => {
    const words = (code: string, retry: number | null = null) => limitWords(refusal(code, retry), 'acme')!.parts.map((p) => (typeof p === 'string' ? p : p.qty)).join('')
    expect(words('too-many-grants')).toBe(`Nothing can be approved now: acme has ${OAUTH_LIMITS.liveGrantsPerTenant} connections of applications, the most it can have. Each ends by itself after ${OAUTH_LIFETIMES.grantDays} days; an admin can end one sooner`)
    expect(limitWords(refusal('too-many-grants'), 'acme')!.how).toBe(true)
    expect(words('too-many-approvals', 601)).toMatch(/This ends in about 11 min\.$/)
    expect(words('too-many-approvals')).toMatch(/This ends within an hour\.$/)
    for (const code of ['too-many-grants', 'too-many-clients', 'too-many-keys', 'too-many-approvals']) {
      expect(words(code)).not.toMatch(/OAuth|grant|POST|\/api/)
      for (const p of limitWords(refusal(code, 601), 'acme')!.parts) if (typeof p === 'string') expect(p, 'every number is a quantity').not.toMatch(/\d/)
    }
    expect(limitWords(refusal('something-new'), 'acme')).toBeNull()
  })
  it('holds an approval back, but where ending the earlier connections makes the room and the person ends them', () => {
    const earlier = [{ grant: 'g_1', approvedAt: 1, activeAt: 1 }]
    expect(atLimit({ notice: null, earlier }, false)).toBe(false)
    expect(atLimit({ notice: refusal('too-many-grants'), earlier }, false)).toBe(true)
    expect(atLimit({ notice: refusal('too-many-grants'), earlier }, true)).toBe(false)
    expect(atLimit({ notice: refusal('too-many-keys'), earlier }, true)).toBe(false)
    expect(atLimit({ notice: refusal('too-many-grants'), earlier: [] }, true)).toBe(true)
    expect(atLimit({ notice: refusal('too-many-approvals'), earlier }, true), 'ending one makes no room in the hour').toBe(true)
    expect(canMakeRoom({ notice: refusal('too-many-clients'), earlier })).toBe(false)
  })
  it('whether applications may change dashboards by themselves is taken from the answer, also at a limit', () => {
    const who = { status: 200, body: { tenant: 'acme', name: 'Dana' } }
    const of = (dry: { status: number; body: unknown }) => { const c = readKeyCheck('p', who, dry); return c.ok ? c.approver.mayApply : undefined }
    expect(of({ status: 201, body: { withheld: [], agentsMayApply: true } })).toBe(true)
    expect(of({ status: 201, body: { withheld: [], agentsMayApply: false } })).toBe(false)
    expect(of({ status: 201, body: { withheld: [] } })).toBeNull()
    expect(of({ status: 409, body: { code: 'too-many-grants', detail: 'x', agentsMayApply: false } })).toBe(false)
  })
})
