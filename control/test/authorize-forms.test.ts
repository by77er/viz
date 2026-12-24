/**
 * The three forms of `/oauth/authorize` (decision D107, contracts/oauth.ts OAUTH_APPROVAL_PATH): plain
 * text for every client as before, a page that opens the approval page for a browser, and the facts as
 * JSON for that page. What each carries, what none of them does, and that text and JSON say the same.
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_METADATA, OAUTH_APPROVAL_PATH, OAUTH_REQUEST_TYPE, OAUTH_SCOPES, OAUTH_SCOPE_WORDS, OAUTH_TEXT_PARAM, type OAuthRequestProblem, type OAuthRequestView } from '../../contracts/oauth'
import { resetDocumentCache } from '../src/cimd'
import { DOOR_SCRIPT, DOOR_SCRIPT_SHA256, authorizeForm } from '../src/oauth-http'
import { decodeRequest } from '../src/oauth'
import { resetLimiterState } from '../src/ratelimit'
import worker from '../src/index'
import { makeKey, newTenant } from './helpers'
import { ORIGIN, REDIRECT, RESOURCE, type Res, approve, authorizeUrl, newClient, oauthFetch, pkce } from './oauth'

const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'
const html = (path: string, init: RequestInit = {}) => oauthFetch(path, { ...init, headers: { Accept: BROWSER } })
const facts = async (path: string, init: RequestInit = {}): Promise<Res & { body: OAuthRequestView & OAuthRequestProblem }> => (await oauthFetch(path, { ...init, headers: { Accept: OAUTH_REQUEST_TYPE } })) as never
const text = (path: string) => oauthFetch(path)

let n = 0
const docUrl = () => `https://agent-${++n}.example.com/client.json`
const serveDoc = (id: string, over: Record<string, unknown> = {}) =>
  vi.fn(async () => new Response(JSON.stringify({ client_id: id, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', `https://${new URL(id).hostname}/cb`, 'https://login.other-cloud.example/cb'], token_endpoint_auth_method: 'none', ...over }), { headers: { 'Content-Type': 'application/json' } }))

beforeEach(() => {
  resetDocumentCache()
  resetLimiterState()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('which form a request gets', () => {
  const none = new URLSearchParams()
  it.each([
    [null, 'text'],
    ['', 'text'],
    ['*/*', 'text'],
    ['text/*', 'text'],
    ['text/plain', 'text'],
    // JSON as every client asks for it was answered with the text before, and is.
    ['application/json', 'text'],
    ['application/json, text/plain, */*', 'text'],
    ['application/json, text/event-stream', 'text'],
    [BROWSER, 'html'],
    ['text/html', 'html'],
    ['TEXT/HTML', 'html'],
    // Lynx and w3m name both alike; the HTML form links to the text.
    ['text/html, text/plain, text/sgml, */*;q=0.01', 'html'],
    ['text/plain, text/html;q=0.5', 'text'],
    ['text/html;q=0, */*', 'text'],
    ['text/html;q=bad', 'text'],
    [OAUTH_REQUEST_TYPE, 'json'],
    [`${OAUTH_REQUEST_TYPE}, text/html`, 'json'],
    [`${OAUTH_REQUEST_TYPE};q=0, text/html`, 'html'],
  ])('Accept: %s is %s', (accept, form) => {
    expect(authorizeForm(accept, none)).toBe(form)
  })

  it('the text parameter gives a browser the text, and not the approval page', () => {
    const q = new URLSearchParams({ [OAUTH_TEXT_PARAM]: '1' })
    expect(authorizeForm(BROWSER, q)).toBe('text')
    expect(authorizeForm(OAUTH_REQUEST_TYPE, q)).toBe('json')
  })

  it('a client that asks for no HTML is answered as before, and every form varies by Accept', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge, { scope: 'read' })
    const plain = await text(url)
    expect(plain.status).toBe(200)
    expect(plain.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    for (const accept of ['*/*', 'application/json', 'text/plain', 'application/json, text/plain, */*']) {
      const r = await oauthFetch(url, { headers: { Accept: accept } })
      expect(r.text, accept).toBe(plain.text)
      expect(r.headers.get('Content-Type'), accept).toBe('text/plain; charset=utf-8')
    }
    for (const r of [plain, await html(url), await facts(url)]) expect(r.headers.get('Vary')).toBe('Accept')
    expect(plain.text).toContain('\nOpened in a browser, this address shows a page to sign in and approve on.\nTo approve from a terminal, send this with an admin key that a person holds, not an agent\'s:\n')
    // Reached by its parameter, the same address shows text in a browser too, so it does not say otherwise.
    const asked = await html(`${url}&${OAUTH_TEXT_PARAM}=1`)
    expect(asked.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(asked.text).toContain('\nThe page to approve on needs JavaScript.\nTo approve without it, send this with an admin key that a person holds, not an agent\'s:\n')
    expect(asked.text).not.toContain('Opened in a browser')
    // The handle once, in the command, and how to end what is approved.
    for (const t of [plain.text, asked.text]) {
      expect(t.split(/"request":"([A-Za-z0-9_-]+)"/.exec(t)![1]!)).toHaveLength(2)
      expect(t).toContain('An admin can end it at any time: POST /api/v1/control/oauth/grants/{grant}/revoke.')
    }
    for (const t of [plain.text, asked.text]) for (const l of t.split('\n').filter((x) => !x.includes('://') && !x.startsWith('    -'))) expect(l.length, l).toBeLessThanOrEqual(125)
  })
})

describe('the HTML form: a door to the approval page and nothing else', () => {
  it('opens the approval page with one script, the only one its policy allows', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge)
    const r = await html(url)
    expect(r.status).toBe(200)
    expect(r.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    const scripts = [...r.text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(scripts).toEqual([DOOR_SCRIPT])
    expect(DOOR_SCRIPT).toContain(`location.replace('${OAUTH_APPROVAL_PATH}'+location.search)`)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(DOOR_SCRIPT)))
    expect(DOOR_SCRIPT_SHA256).toBe(btoa(String.fromCharCode(...digest)))
    expect(r.headers.get('Content-Security-Policy')).toBe(`default-src 'none'; script-src 'sha256-${DOOR_SCRIPT_SHA256}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`)
  })

  it('may not be framed, kept, read by another site or told to anyone, and does not redirect', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge)
    for (const r of [await html(url), await facts(url), await text(url), await facts('/oauth/authorize?client_id=x')]) {
      expect(r.headers.get('Content-Security-Policy') ?? "frame-ancestors 'none'").toContain("frame-ancestors 'none'")
      expect(r.headers.get('X-Frame-Options')).toBe('DENY')
      expect(r.headers.get('Cache-Control')).toBe('no-store')
      expect(r.headers.get('Referrer-Policy')).toBe('no-referrer')
      expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(r.headers.get('Access-Control-Allow-Origin')).toBeNull()
      expect(r.headers.get('Location')).toBeNull()
      expect(r.status < 300 || r.status >= 400).toBe(true)
    }
  })

  it('says what this is and links to the text of the same request, for a browser that runs no script', async () => {
    const client = await newClient()
    const { challenge } = await pkce()
    const r = await html(authorizeUrl(client, challenge, { scope: 'read', state: 'a b&c' }))
    expect(r.text).toContain('Approve only a connection you started yourself, in the application you mean to connect.')
    expect(r.text).toContain('needs JavaScript')
    expect(r.text).toContain('Nothing has been approved')
    const href = /<a href="([^"]+)">/.exec(r.text)![1]!.replace(/&amp;/g, '&')
    const there = await html(href)
    expect(there.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(there.text).toContain('Application:  Test agent')
    const handle = /"request":"([A-Za-z0-9_-]+)"/.exec(there.text)![1]!
    expect(decodeRequest(handle)).toMatchObject({ client_id: client, code_challenge: challenge, state: 'a b&c', scope: ['read'] })
  })

  it('writes nothing of a hostile query into the page but its own link, percent-encoded', async () => {
    const evil = `"><script>alert(1)</script><img src=x onerror=alert(1)>'\`&lt;`
    for (const url of [`/oauth/authorize?client_id=${encodeURIComponent(evil)}&${encodeURIComponent(evil)}=1&state=%22%3E%3Csvg%2Fonload%3Dalert(1)%3E`, `/oauth/authorize?${evil}`]) {
      const r = await html(url)
      const href = /<a href="([^"]*)">Read the request/.exec(r.text)![1]!
      expect(href).toMatch(/^\/oauth\/authorize\?[A-Za-z0-9*\-._+%&=;]*$/)
      const rest = r.text.replace(href, '')
      expect(rest).not.toMatch(/alert|onerror|onload|svg|<img/)
      expect([...r.text.matchAll(/<script/g)]).toHaveLength(1)
    }
  })

  it('reads and counts nothing: no document is fetched, and it is answered when the network is over its limit', async () => {
    const id = docUrl()
    const fetched = serveDoc(id)
    vi.stubGlobal('fetch', fetched)
    const over = { ...env, OAUTH_RL_SOURCE: { limit: vi.fn(async () => ({ success: false })) } }
    const url = `${ORIGIN}${authorizeUrl(id, (await pkce()).challenge)}`
    const ask = (accept: string) => worker.fetch!(new Request(url, { headers: { Accept: accept, 'CF-Connecting-IP': '203.0.113.7' } }) as never, over as never, {} as ExecutionContext)
    const page = await ask(BROWSER)
    expect(page.status).toBe(200)
    expect(over.OAUTH_RL_SOURCE.limit).not.toHaveBeenCalled()
    // The page it opens asks for the facts, which are counted, and is told on the page.
    const refused = await ask(OAUTH_REQUEST_TYPE)
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(await refused.json()).toMatchObject({ code: 'too-many-requests', status: 429, tell: null })
    expect(fetched).not.toHaveBeenCalled()
  })

  it('HEAD answers the headers of each form without a body', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge)
    for (const accept of [BROWSER, OAUTH_REQUEST_TYPE, '*/*']) {
      const [get, head] = [await oauthFetch(url, { headers: { Accept: accept } }), await oauthFetch(url, { method: 'HEAD', headers: { Accept: accept } })]
      expect(head.status).toBe(200)
      expect(head.text).toBe('')
      expect(head.headers.get('Content-Type')).toBe(get.headers.get('Content-Type'))
    }
  })
})

describe('the facts for the approval page', () => {
  it('a registered application: nothing about it is verified, and the handle is the one the text shows', async () => {
    const client = await newClient({ client_name: 'Claude‮ (evil)\u0000 <b>x</b>' })
    const { challenge } = await pkce()
    const url = authorizeUrl(client, challenge, { scope: 'read dashboards:write' })
    const r = await facts(url)
    expect(r.status).toBe(200)
    expect(r.headers.get('Content-Type')).toBe(`${OAUTH_REQUEST_TYPE}; charset=utf-8`)
    expect(r.body).toMatchObject({
      v: 1,
      client: { publishedOn: null },
      returnsTo: { host: '127.0.0.1:33418', uri: REDIRECT, loopback: true, otherHost: false },
      scopes: ['read', 'dashboards:write'],
      resource: RESOURCE,
      approveBefore: null,
    })
    // Cleaned for display, and not escaped: the page writes it as text.
    expect(r.body.client.name).toBe('Claude (evil) <b>x</b>')
    expect(decodeRequest(r.body.request)).toEqual(decodeRequest(/"request":"([A-Za-z0-9_-]+)"/.exec((await text(url)).text)![1]!))
  })

  it('a decline goes to the address the application waits at, with its state and this issuer, and is never sent by the server', async () => {
    const r = await facts(authorizeUrl(await newClient(), (await pkce()).challenge, { state: 'st 1&2' }))
    const u = new URL(r.body.decline)
    expect(`${u.origin}${u.pathname}`).toBe(REDIRECT)
    expect(Object.fromEntries(u.searchParams)).toEqual({ error: 'access_denied', error_description: 'The person declined the connection.', state: 'st 1&2', iss: ORIGIN })
    const noState = new URL((await facts(authorizeUrl(await newClient(), (await pkce()).challenge, { state: null }))).body.decline)
    expect(noState.searchParams.has('state')).toBe(false)
  })

  it('an application known by its document: where it is published, when it was read, and until when it may be approved', async () => {
    const id = docUrl()
    vi.stubGlobal('fetch', serveDoc(id))
    const { challenge } = await pkce()
    const r = await facts(authorizeUrl(id, challenge, { redirect: 'http://localhost:53123/callback' }))
    expect(r.body.client).toEqual({ name: 'Claude Code', publishedOn: { host: new URL(id).hostname, uri: id, readAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/), stale: false } })
    expect(r.body.returnsTo).toEqual({ host: 'localhost:53123', uri: 'http://localhost:53123/callback', loopback: true, otherHost: false })
    expect(Date.parse(r.body.approveBefore!) - Date.parse(r.body.checkedAt)).toBe(CLIENT_METADATA.snapshotSeconds * 1000)
    expect((await facts(authorizeUrl(id, challenge, { redirect: `https://${new URL(id).hostname}/cb` }))).body.returnsTo).toMatchObject({ loopback: false, otherHost: false })
    expect((await facts(authorizeUrl(id, challenge, { redirect: 'https://login.other-cloud.example/cb' }))).body.returnsTo).toEqual({ host: 'login.other-cloud.example', uri: 'https://login.other-cloud.example/cb', loopback: false, otherHost: true })
  })

  it('the text says who receives the approval code, whatever the address: a program here, the publisher, another site', async () => {
    const id = docUrl()
    vi.stubGlobal('fetch', serveDoc(id))
    const { challenge } = await pkce()
    const under = async (redirect: string) => /Returns to: .*\n.*\n((?: {14}.*\n)+)Asks for:/.exec((await text(authorizeUrl(id, challenge, { redirect }))).text)![1]!.replace(/^ {14}/gm, '')
    expect(await under('http://localhost:53123/callback')).toBe(`That is a program on the computer that opens the "redirect" link (below), not ${new URL(id).hostname}.\nAny program listening on that port can receive the approval code.\n`)
    expect(await under(`https://${new URL(id).hostname}/cb`)).toBe('Whoever runs that site receives the approval code.\n')
    expect(await under('https://login.other-cloud.example/cb')).toBe(`The approval code goes to login.other-cloud.example, not to ${new URL(id).hostname}, which published the description.\n`)
  })

  it('a copy that could not be read again is said to be one, with when it was read', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 24, 9, 0, 0) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const id = docUrl()
    vi.stubGlobal('fetch', serveDoc(id))
    const { challenge } = await pkce()
    await facts(authorizeUrl(id, challenge, { redirect: 'http://localhost:1/callback' }))
    vi.setSystemTime(Date.UTC(2026, 11, 24, 10, 30, 0))
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    const r = await facts(authorizeUrl(id, challenge, { redirect: 'http://localhost:1/callback' }))
    expect(r.body.client.publishedOn).toMatchObject({ readAt: '2026-12-24T09:00:00.000Z', stale: true })
    expect(r.body.checkedAt).toBe('2026-12-24T10:30:00.000Z')
  })

  it('every scope has words, the text shows them, and the page gets the scopes in the order asked', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge, { scope: [...OAUTH_SCOPES].reverse().join(' ') })
    const r = await facts(url)
    const t = (await text(url)).text
    expect([...r.body.scopes].sort()).toEqual([...OAUTH_SCOPES].sort())
    for (const s of OAUTH_SCOPES) expect(t).toMatch(new RegExp(`^ {14}${s} +${OAUTH_SCOPE_WORDS[s].replace(/[()]/g, '\\$&')}$`, 'm'))
  })
})

describe('a request that cannot be approved: the text and the page say the same', () => {
  const PROBLEMS: [string, string, (c: string, ch: string) => string, boolean][] = [
    ['parameter-repeated', 'client_id twice', (c, ch) => `${authorizeUrl(c, ch)}&client_id=x`, false],
    ['parameter-repeated', 'state twice', (c, ch) => `${authorizeUrl(c, ch)}&state=x`, false],
    ['client-unknown', 'no client', () => '/oauth/authorize', false],
    ['client-unknown', 'a client id this server did not sign', (_c, ch) => authorizeUrl('vzk1.x.y', ch), false],
    ['client-id-refused', 'a client id URL that breaks the rules', (_c, ch) => authorizeUrl('https://localhost/client.json', ch), false],
    ['redirect-uri-unregistered', 'another redirect', (c, ch) => authorizeUrl(c, ch, { redirect: 'https://evil.example/cb' }), false],
    ['request-refused', 'an unknown scope', (c, ch) => authorizeUrl(c, ch, { scope: 'admin' }), true],
    ['request-refused', 'no PKCE', (c) => authorizeUrl(c, 'short'), true],
    ['request-refused', 'PKCE plain', (c, ch) => authorizeUrl(c, ch, { method: 'plain' }), true],
    ['request-refused', 'another resource', (c, ch) => authorizeUrl(c, ch, { resource: 'https://evil.example/mcp' }), true],
  ]
  it.each(PROBLEMS)('%s: %s', async (code, _what, url, tell) => {
    const at = url(await newClient(), (await pkce()).challenge)
    const [p, t] = [await facts(at), await text(at)]
    expect(p.status).toBe(400)
    expect(t.status).toBe(400)
    expect(p.headers.get('Content-Type')).toBe('application/problem+json')
    expect(p.body).toMatchObject({ code, status: 400 })
    expect(p.body).not.toHaveProperty('request')
    expect(t.text).toContain(p.body.detail)
    // The application is told only through an address it registered, and only by a press.
    if (tell) {
      expect(p.body.tell).toMatchObject({ host: '127.0.0.1:33418', uri: REDIRECT })
      expect(t.text).toContain(p.body.tell!.link)
      expect(new URL(p.body.tell!.link).searchParams.get('error')).toMatch(/^(invalid_request|invalid_scope|invalid_target)$/)
    } else {
      expect(p.body.tell).toBeNull()
      expect(t.text).toContain(p.body.fix)
      expect(p.text).not.toContain('evil.example')
    }
  })

  it('a document that did not answer for a moment, and one that is no description: 503 with when to retry, and 400', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    const away = await facts(authorizeUrl(docUrl(), (await pkce()).challenge))
    expect(away.status).toBe(503)
    expect(Number(away.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(away.body).toMatchObject({ code: 'client-document-unavailable', tell: null })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('secret of an internal page', { status: 200, headers: { 'Content-Type': 'text/plain' } })))
    const bad = await facts(authorizeUrl(docUrl(), (await pkce()).challenge))
    expect(bad.status).toBe(400)
    expect(bad.body.code).toBe('client-document-unusable')
    // What the fetch found is for the operator, never for whoever asked (review A2).
    for (const r of [away, bad]) expect(r.text).not.toMatch(/503\b.*HTTP|HTTP 503|text\/plain|secret/)
    expect(said).toHaveBeenCalled()
  })

  it('nothing is stored by any form: the tenant learns of a request only at approval', async () => {
    const { admin } = await newTenant('forms')
    const person = (await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key
    const url = authorizeUrl(await newClient(), (await pkce()).challenge, { scope: 'read' })
    await html(url)
    const { body } = await facts(url)
    const dry = await approve(person, body.request, { dryRun: true })
    expect(dry.status).toBe(201)
    expect(dry.body).toMatchObject({ redirect: null, returnsTo: { uri: REDIRECT }, withheld: [] })
    const ap = await approve(person, body.request)
    expect(ap.status).toBe(201)
    expect(new URL(ap.body.redirect).searchParams.get('code')).toMatch(/^vzc1\./)
  })
})
