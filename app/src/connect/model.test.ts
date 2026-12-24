import { describe, expect, it } from 'vitest'
import { OAUTH_REQUEST_TYPE, OAUTH_SCOPES, OAUTH_SCOPE_WORDS, type OAuthRequestRefusal, type OAuthRequestView } from '../../../contracts/oauth'
import { KEY_REFUSED, PressGuard, REFUSED_TITLE, REFUSED_WHY, SETTLE_MS, addressParts, allowed, atAddress, hostParts, leftMs, namesRequest, quietFor, readAnswer, readApproval, readKeyCheck, readView, scopeRows } from './model'

const VIEW: OAuthRequestView = {
  v: 1,
  request: 'eyJ2IjoxfQ',
  client: { name: 'Claude Code', publishedOn: { host: 'claude.ai', uri: 'https://claude.ai/client.json', readAt: '2026-12-24T09:41:00.000Z', stale: false } },
  returnsTo: { host: 'localhost:53123', uri: 'http://localhost:53123/callback', loopback: true, otherHost: false },
  scopes: ['read', 'dashboards:write'],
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
    for (const path of ['v', 'request', 'client', 'client.name', 'client.publishedOn', 'client.publishedOn.host', 'client.publishedOn.uri', 'client.publishedOn.readAt', 'client.publishedOn.stale', 'returnsTo', 'returnsTo.host', 'returnsTo.uri', 'returnsTo.loopback', 'returnsTo.otherHost', 'scopes', 'resource', 'checkedAt', 'approveBefore', 'decline']) {
      expect(readView(without(path)), path).toBeNull()
    }
    for (const v of [null, [], 'x', { ...VIEW, v: 2 }, { ...VIEW, scopes: [] }, { ...VIEW, scopes: [1] }, { ...VIEW, approveBefore: 'soon' }, { ...VIEW, checkedAt: 'now' }]) expect(readView(v), JSON.stringify(v)).toBeNull()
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
    expect(Object.keys(REFUSED_TITLE).sort()).toEqual(Object.keys(all).sort())
    expect(new Set(Object.values(REFUSED_TITLE)).size).toBe(Object.keys(all).length)
    for (const t of Object.values(REFUSED_TITLE)) expect(t).not.toMatch(/again|sorry|!|[.]$/i)
  })

  it('where control names parameters, a sentence for the person comes first, and it names none', () => {
    expect(Object.keys(REFUSED_WHY).sort()).toEqual(['parameter-repeated', 'redirect-uri-unregistered', 'request-refused'])
    for (const t of Object.values(REFUSED_WHY)) expect(t).not.toMatch(/_|\bURI\b|parameter|scope|OAuth/)
  })
})

describe('what may be allowed', () => {
  it('asked for, held by the key and ticked; nothing else, whatever is ticked', () => {
    const rows = scopeRows(['read', 'dashboards:read', 'dashboards:write'], ['dashboards:write'])
    expect(rows.map((r) => [r.scope, r.held])).toEqual([['read', true], ['dashboards:read', true], ['dashboards:write', false]])
    expect(allowed(rows, new Set())).toEqual(['read', 'dashboards:read'])
    expect(allowed(rows, new Set(['read']))).toEqual(['dashboards:read'])
    expect(allowed(rows, new Set(['read', 'dashboards:read']))).toEqual([])
  })
  it('every scope reads as a sentence starts, in the contract\'s words', () => {
    for (const r of scopeRows(OAUTH_SCOPES, [])) {
      expect(r.words!.toLowerCase()).toBe(OAUTH_SCOPE_WORDS[r.scope].toLowerCase())
      expect(r.words![0]).toBe(r.words![0]!.toUpperCase())
    }
  })
  it('a scope this page has no words for is shown and cannot be allowed', () => {
    const rows = scopeRows(['read', 'keys:write' as never, 'constructor' as never], [])
    expect(rows.map((r) => r.words !== null)).toEqual([true, false, false])
    expect(allowed(rows, new Set())).toEqual(['read'])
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
    expect(hostParts('signin-callback.agent-integrations.example:8443')).toEqual(['signin-callback.', 'agent-integrations.', 'example:8443'])
    for (const h of [`${'a'.repeat(40)}.example`, `x--y.${'b-'.repeat(20)}c.example`, `[${'2001:db8:'.repeat(4)}:1]:443`]) expect(hostParts(h).join('')).toBe(h)
  })
  it('an address is shown exactly as it was sent, with its host in the same pieces', () => {
    expect(addressParts('https://claude.ai/oauth/x?y=1')).toEqual({ before: 'https://', host: ['claude.ai'], after: '/oauth/x?y=1' })
    expect(addressParts('https://signin-callback.agent-integrations.example/cb').host).toEqual(['signin-callback.', 'agent-integrations.', 'example'])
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
    expect(readKeyCheck('viz_ab_…', who, dry({ withheld: ['dashboards:write'] }))).toEqual({ ok: true, approver: { tenant: 'acme', name: 'Dana', prefix: 'viz_ab_…', withheld: ['dashboards:write'], earlier: [], notice: null } })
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
  it('why a key may not approve names the key it is about, and says which would do', () => {
    expect(Object.keys(KEY_REFUSED).sort()).toEqual(['approver-not-a-person', 'missing-scope', 'nothing-to-grant'])
    for (const say of Object.values(KEY_REFUSED)) {
      expect(say('This key')).toMatch(/^This key .*\. Paste a /)
      expect(say('Your key')).toMatch(/^Your key .*\. Paste a /)
    }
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
    expect(readKeyCheck('p', who, no(429, 'too-many-approvals'))).toMatchObject({ ok: true, approver: { notice: { code: 'too-many-approvals' } } })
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
