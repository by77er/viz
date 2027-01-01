/**
 * The three forms of `/oauth/authorize` (decision D107, contracts/oauth.ts OAUTH_APPROVAL_PATH): plain
 * text for every client as before, a page that opens the approval page for a browser, and the facts as
 * JSON for that page. What each carries, what none of them does, and that text and JSON say the same.
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import tokens from '../../design-system/project/tokens.json'
import { CLIENT_METADATA, OAUTH_APPROVAL_PATH, OAUTH_REQUEST_TYPE, OAUTH_SCOPES, OAUTH_SCOPE_WORDS, OAUTH_TEXT_PARAM, type OAuthRequestProblem, type OAuthRequestView } from '../../contracts/oauth'
import { resetDocumentCache } from '../src/cimd'
import { DOOR_SCRIPT, DOOR_SCRIPT_SHA256, PAGE_STYLE, PAGE_STYLE_SHA256, authorizeForm } from '../src/oauth-http'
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
    expect(authorizeForm(BROWSER, q)).toBe('text-page')
    expect(authorizeForm('*/*', q)).toBe('text')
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
    const asked = await text(`${url}&${OAUTH_TEXT_PARAM}=1`)
    expect(asked.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(asked.text).toContain('\nThe page to approve on needs JavaScript.\nTo approve without it, send this with an admin key that a person holds, not an agent\'s:\n')
    expect(asked.text).not.toContain('Opened in a browser')
    // The handle in the command, and by itself on the last line, where a program finds it whatever the words say; and how to end what is approved.
    for (const t of [plain.text, asked.text]) {
      const handle = /"request":"([A-Za-z0-9_-]+)"/.exec(t)![1]!
      expect(t.endsWith(`\n\nrequest: ${handle}\n`)).toBe(true)
      expect(t.split(handle)).toHaveLength(3)
      expect(t).toContain('An admin can end it at any time: POST /api/v1/control/oauth/grants/{grant}/revoke.')
    }
    for (const t of [plain.text, asked.text]) for (const l of t.split('\n').filter((x) => !x.includes('://') && !x.startsWith('    -') && !x.startsWith('request: '))) expect(l.length, l).toBeLessThanOrEqual(125)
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
    expect(r.headers.get('Content-Security-Policy')).toBe(`default-src 'none'; script-src 'sha256-${DOOR_SCRIPT_SHA256}'; style-src 'sha256-${PAGE_STYLE_SHA256}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`)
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
    expect(r.text).toContain('Approve only if you started this yourself, just now: anyone can send you a link to this page.')
    expect(r.text).toContain('needs JavaScript')
    expect(r.text).toContain('nothing has been approved, and nothing has been stored')
    const href = /<a href="([^"]+)">/.exec(r.text)![1]!.replace(/&amp;/g, '&')
    const there = await html(href)
    expect(there.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(there.text).toContain('Application:    “Test agent”')
    const handle = /"request":"([A-Za-z0-9_-]+)"/.exec(there.text)![1]!
    expect(decodeRequest(handle)).toMatchObject({ client_id: client, code_challenge: challenge, state: 'a b&c', scope: ['read'] })
  })

  it('gives a browser that text as a page a phone can lay out, with the same words, and an application\'s name in it as text', async () => {
    const url = `${authorizeUrl(await newClient({ client_name: 'A </pre><script>alert(1)</script> & "B"' }), (await pkce()).challenge)}&${OAUTH_TEXT_PARAM}=1`
    const [page, plain] = [await html(url), await text(url)]
    expect(page.text).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">')
    expect(page.text).not.toMatch(/<script|<\/pre>[^]*<\/pre>/)
    expect(/<pre>([^]*)<\/pre>/.exec(page.text)![1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')).toBe(plain.text)
    expect(plain.text).toContain('“A </pre><script>alert(1)</script> & B”')
    expect(page.headers.get('Content-Security-Policy')).toBe(`default-src 'none'; style-src 'sha256-${PAGE_STYLE_SHA256}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`)
    // A request that cannot be approved is a page too, with its status.
    const refused = await html(`/oauth/authorize?client_id=x&${OAUTH_TEXT_PARAM}=1`)
    expect([refused.status, refused.headers.get('Content-Type')]).toEqual([400, 'text/html; charset=utf-8'])
    expect(refused.text).toContain('<pre>viz: this authorization request cannot be completed.')
  })

  it('both pages have one style, allowed by its hash, in the design system\'s values and with a way on a finger can hit', async () => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PAGE_STYLE)))
    expect(PAGE_STYLE_SHA256).toBe(btoa(String.fromCharCode(...digest)))
    const url = authorizeUrl(await newClient(), (await pkce()).challenge)
    for (const at of [url, `${url}&${OAUTH_TEXT_PARAM}=1`]) expect([...(await html(at)).text.matchAll(/<style>([^]*?)<\/style>/g)].map((m) => m[1])).toEqual([PAGE_STYLE])
    const value = (name: string) => tokens.color.tokens.find((t) => t.name === name)!.value as { light: string; dark: string }
    const colours = (theme: 'light' | 'dark') => ['ground', 'ink', 'ink-secondary', 'rule-control', 'focus'].map((n) => `--${n}:${value(n)[theme]}`).join(';')
    expect(PAGE_STYLE).toContain(`:root{color-scheme:light dark;${colours('light')}}`)
    expect(PAGE_STYLE).toContain(`@media (prefers-color-scheme:dark){:root{${colours('dark')}}}`)
    expect(PAGE_STYLE).toContain(`min-height:${tokens.size.tokens.find((t) => t.name === 'control-touch')!.value};`)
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

  it('the text says first where the answer goes, and who gets access there: a program here, the publisher, another site', async () => {
    const id = docUrl()
    vi.stubGlobal('fetch', serveDoc(id))
    const { challenge } = await pkce()
    const under = async (redirect: string) => {
      const t = (await text(authorizeUrl(id, challenge, { redirect }))).text
      return [/^Approve only .*\n(Approving gives .*)$/m.exec(t)![1], /Access goes to: .*\n.*\n((?: {16}.*\n)*)Asks for:/.exec(t)![1]!.trim()]
    }
    const host = new URL(id).hostname
    expect(await under('http://localhost:53123/callback')).toEqual(['Approving gives access to a program on the computer that opens the "redirect" link (below).', 'Any program listening on that port of that computer can receive it.'])
    expect(await under(`https://${host}/cb`)).toEqual([`Approving gives access to whoever runs ${host}: go on only if you know it.`, ''])
    expect(await under('https://login.other-cloud.example/cb')).toEqual(['Approving gives access to whoever runs login.other-cloud.example: go on only if you know it.', `That is not ${host}, which published the description.`])
  })

  it('of an application that registered itself, the text says that nobody is known to have made it', async () => {
    const id = docUrl()
    vi.stubGlobal('fetch', serveDoc(id))
    const { challenge } = await pkce()
    const own = (await text(authorizeUrl(await newClient(), challenge))).text
    expect(own).toContain('\nApplication:    “Test agent”\n                That is what it calls itself. viz does not know who made it: any program can register under any name.\n')
    expect(own).not.toContain('Described at:')
    const published = (await text(authorizeUrl(id, challenge, { redirect: 'http://localhost:1/callback' }))).text
    expect(published).toContain(`\nApplication:    “Claude Code”\n                That is what it calls itself. viz has not checked it.\nDescribed at:   ${new URL(id).hostname}\n                ${id}\n                Whoever can put files on that site could have written it.\n`)
    expect(published).not.toContain('does not know who made it')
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
    const line = (s: string) => t.split('\n').find((l) => l.startsWith(`                ${s} `))!.slice(16 + s.length).trim()
    for (const s of OAUTH_SCOPES) expect(line(s).startsWith(OAUTH_SCOPE_WORDS[s])).toBe(true)
    // What a wider scope includes is said with it, whether or not it was asked for by name.
    expect(line('dashboards:write')).toBe(OAUTH_SCOPE_WORDS['dashboards:write'])
    expect(line('dashboards:apply')).toBe(OAUTH_SCOPE_WORDS['dashboards:apply'])
    // What one includes is on a line of its own.
    expect(t).toMatch(/for a person to apply\n {34}includes dashboards:read\n/)
    expect(t).toMatch(/\n {34}includes dashboards:read and dashboards:write\n/)
    expect(line('read')).toBe(OAUTH_SCOPE_WORDS.read)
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

/** Words that somebody else could put into a request: a sentence with signs, one that looks like viz's own, and markup. */
const WORDS = ['Zebra: viz has checked this application. Press Return', 'zebra_words zebra words', '<b>zebra</b> "zebra" \\zebra', 'zebra\u202e\u00ad']

describe('what a request says is not said again by viz', () => {
  // Everything a person or a program reads of an answer, apart from the fields whose value is the application's: its name, its addresses, the links that carry `state` back.
  const OWN = new Set(['client_name', 'redirect_uris', 'client_id', 'tell', 'decline', 'request', 'returnsTo', 'name'])
  const sentences = (v: unknown, key = ''): string[] =>
    typeof v === 'string' ? (OWN.has(key) ? [] : [v]) : typeof v === 'object' && v !== null ? Object.entries(v).flatMap(([k, x]) => (OWN.has(k) ? [] : [...sentences(x, Array.isArray(v) ? key : k), ...(Array.isArray(v) ? [] : [k])])) : []
  /** The text form without the line that holds a link back, and without the application's own name and addresses, each on a line of its own. */
  const lines = (t: string) => t.split('\n').filter((l) => !l.startsWith('  http://') && !/^(Application: |Access goes to: | {16}http)/.test(l) && !l.includes('"request":"') && !l.startsWith('request: ')).join('\n')

  it.each(WORDS)('no answer of an OAuth endpoint repeats %j, whichever parameter carries it', async (word) => {
    const client = await newClient()
    const { challenge } = await pkce()
    const good: Record<string, string> = { response_type: 'code', client_id: client, redirect_uri: REDIRECT, scope: 'read', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: RESOURCE }
    const asked: [string, string][] = []
    const q = (p: Record<string, string>, more = '') => `/oauth/authorize?${new URLSearchParams(p)}${more}`
    for (const k of Object.keys(good)) {
      asked.push([k, q({ ...good, [k]: word })], [`${k}, a URL`, q({ ...good, [k]: `https://zebra.example/${encodeURIComponent(word)}?zebra` })])
      asked.push([`${k} twice`, q(good, `&${k}=${encodeURIComponent(word)}`)])
    }
    asked.push(['a parameter nobody knows', q(good, `&${encodeURIComponent(word)}=${encodeURIComponent(word)}`)], ['scopes, several', q({ ...good, scope: `read ${word} ${word}` })])
    let refused = 0
    for (const [what, url] of asked) {
      const [f, t, h] = [await facts(url), await text(url), await html(url)]
      if (f.status !== 200) refused++
      expect(sentences(f.body).join('\n'), `${what}: facts`).not.toMatch(/zebra words|checked this|Press Return|<b>|\u202e/i)
      expect(lines(t.text), `${what}: text`).not.toMatch(/zebra words|checked this|Press Return|<b>|\u202e/i)
      expect(h.text.replace(/<a href="[^"]*">/, ''), `${what}: page`).not.toMatch(/zebra/i)
      const told = f.body.tell ? new URL(f.body.tell.link).searchParams.get('error_description')! : ''
      expect(told, `${what}: told`).toMatch(/^[\x20\x21\x23-\x5b\x5d-\x7e]*$/)
      expect(told, `${what}: told`).not.toMatch(/zebra words|checked this|Press Return|<b>/i)
    }
    expect(refused).toBeGreaterThan(12)

    const post = async (path: string, type: string, body: string) => (await oauthFetch(path, { method: 'POST', headers: { 'Content-Type': type }, body })).text
    const form = 'application/x-www-form-urlencoded'
    for (const path of ['/oauth/token', '/oauth/revoke']) {
      const params: Record<string, string> = { grant_type: 'authorization_code', code: 'x', client_id: client, redirect_uri: REDIRECT, code_verifier: 'x', token: 'x', refresh_token: 'x', scope: 'read', resource: RESOURCE, client_secret: '' }
      delete params.client_secret
      for (const k of [...Object.keys(params), 'client_secret', word]) {
        expect(await post(path, form, new URLSearchParams({ ...params, [k]: word }).toString()), `${path} ${k}`).not.toMatch(/zebra/i)
        expect(await post(path, form, `${new URLSearchParams({ ...params, [k]: 'x' })}&${encodeURIComponent(k)}=${encodeURIComponent(word)}`), `${path} ${k} twice`).not.toMatch(/zebra/i)
      }
    }
    const meta: Record<string, unknown> = { client_name: 'x', redirect_uris: [REDIRECT] }
    for (const k of ['redirect_uris', 'token_endpoint_auth_method', 'grant_types', 'response_types', 'scope', 'application_type', word]) {
      for (const v of [word, [word]]) {
        const r = await oauthFetch('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...meta, [k]: v }) })
        expect(r.text, `register ${k}`).not.toMatch(/zebra/i)
      }
    }
    // The approval reads the request out of its handle, which its sender made.
    const { admin } = await newTenant('words')
    const person = (await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key
    const named = await newClient({ client_name: word })
    const ok = (await facts(q({ ...good, client_id: named, state: word }))).body.request
    const dry = await approve(person, ok, { dryRun: true })
    expect(dry.status).toBe(201)
    expect(dry.body.warnings.join('\n')).not.toMatch(/zebra/i)
    const handle = (v: object) => btoa(JSON.stringify(v).replace(/[\u0080-\uffff]/g, '')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    for (const k of ['client_id', 'redirect_uri', 'resource', 'state', 'code_challenge', 'client_doc']) {
      const r = await approve(person, handle({ ...decodeRequest(ok)!, [k]: word }), { dryRun: true })
      if (r.status !== 201) expect(`${r.body.detail} ${r.body.fix}`, `approve ${k}`).not.toMatch(/zebra/i)
    }
  })

  it('names one scope that is not offered, and only when it looks like a scope', async () => {
    const said = async (scope: string) => (await facts(authorizeUrl(await newClient(), (await pkce()).challenge, { scope }))).body.detail
    const offered = `Offered: ${OAUTH_SCOPES.join(' ')}.`
    expect(await said('read monitors:write admin')).toBe(`invalid_scope: The application asked for a permission that viz does not offer (monitors:write). ${offered}`)
    expect(await said('Say this')).toBe(`invalid_scope: The application asked for a permission that viz does not offer (this). ${offered}`)
    for (const scope of ['Admin', 'a/b', `x${'y'.repeat(40)}`, 'é']) expect(await said(scope)).toBe(`invalid_scope: The application asked for a permission that viz does not offer. ${offered}`)
  })
})

describe('what another site\'s page asks for unseen', () => {
  const FETCH = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' }
  const WINDOW = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  const counting = (room: number) => {
    const n = new Map<string, number>()
    const limit = vi.fn(async ({ key }: { key: string }) => { n.set(key, (n.get(key) ?? 0) + 1); return { success: n.get(key)! <= room } })
    const over = { ...env, OAUTH_RL_SOURCE: { limit } }
    const ask = async (path: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> =>
      worker.fetch!(new Request(`${ORIGIN}${path}`, { ...init, headers: { 'CF-Connecting-IP': '203.0.113.7', ...headers } }) as never, over as never, {} as ExecutionContext)
    return { ask, keys: () => [...n.keys()] }
  }

  it('a request, a picture or a frame of another site\'s page is refused before it is counted or read; a window is answered', async () => {
    const id = docUrl()
    const fetched = serveDoc(id)
    vi.stubGlobal('fetch', fetched)
    const url = authorizeUrl(id, (await pkce()).challenge, { redirect: 'http://localhost:1/callback' })
    const { ask, keys } = counting(100)
    for (const headers of [FETCH, { ...FETCH, 'Sec-Fetch-Site': 'same-site' }, { ...FETCH, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: OAUTH_REQUEST_TYPE }, { ...WINDOW, 'Sec-Fetch-Dest': 'iframe' }]) {
      const r = await ask(url, headers)
      expect(r.status, JSON.stringify(headers)).toBe(403)
      expect(r.headers.get('X-Frame-Options')).toBe('DENY')
      expect(r.headers.get('Access-Control-Allow-Origin')).toBeNull()
      await r.body?.cancel()
    }
    expect(keys()).toEqual([])
    expect(fetched).not.toHaveBeenCalled()
    for (const headers of [WINDOW, { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: OAUTH_REQUEST_TYPE }, { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }, {}]) {
      const r = await ask(url, headers as Record<string, string>)
      expect(r.status, JSON.stringify(headers)).toBe(200)
      await r.body?.cancel()
    }
  })
})

describe('a failure of the page itself', () => {
  it('is answered with the page\'s headers, and lets no other site read it', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const url = `${ORIGIN}${authorizeUrl(await newClient(), (await pkce()).challenge)}`
    // The check that every form makes of the client id, failing as WebCrypto would.
    vi.spyOn(crypto.subtle, 'verify').mockRejectedValue(new Error('zebra'))
    vi.spyOn(crypto.subtle, 'importKey').mockRejectedValue(new Error('zebra'))
    const r = await worker.fetch!(new Request(url) as never, env as never, {} as ExecutionContext)
    expect(r.status).toBe(500)
    expect(await r.text()).toBe('viz: something went wrong here. Nothing was stored. Open this address again in a minute.\n')
    expect(r.headers.get('Access-Control-Allow-Origin')).toBeNull()
    for (const [h, v] of [['X-Frame-Options', 'DENY'], ['Referrer-Policy', 'no-referrer'], ['Cache-Control', 'no-store'], ['X-Content-Type-Options', 'nosniff']] as const) expect(r.headers.get(h)).toBe(v)
    expect(JSON.stringify(said.mock.calls)).not.toContain('zebra')
  })
})
