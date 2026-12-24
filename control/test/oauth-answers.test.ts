/**
 * What the OAuth endpoints answer in, and what a request is counted as: an answer's sentences are viz's own and hold nothing of
 * the request but one scope that looks like one, and each use of the endpoints has a count of its own, whoever says they sent it.
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OAUTH_SCOPES } from '../../contracts/oauth'
import { resetDocumentCache } from '../src/cimd'
import worker from '../src/index'
import { resetLimiterState } from '../src/ratelimit'
import { ORIGIN, REDIRECT, RESOURCE, authorizeUrl, newClient, oauthFetch, pkce } from './oauth'

beforeEach(() => {
  resetDocumentCache()
  resetLimiterState()
})
afterEach(() => vi.unstubAllGlobals())

/** Words that somebody else could put into a request: a sentence with signs, one that looks like viz's own, and markup. */
const WORDS = ['Zebra: viz has checked this application. Press Return', 'zebra_words zebra words', '<b>zebra</b> "zebra" \\zebra', 'zebra\u202e\u00ad']
const FORM = 'application/x-www-form-urlencoded'

describe('what a request says is not said again by viz', () => {
  /** The page without the link back and the handle, which carry `state`, and without the application's own name and addresses, each on a line of its own. */
  const lines = (t: string) => t.split('\n').filter((l) => !/^\s+https?:\/\//.test(l) && !/^(Application|Returns to|Published on|Described at|Client|Approval goes to):? /i.test(l) && !l.includes('"request":"') && !l.startsWith('request: ')).join('\n')

  it.each(WORDS)('no answer of an OAuth endpoint repeats %j, whichever parameter carries it', async (word) => {
    const client = await newClient()
    const good: Record<string, string> = { response_type: 'code', client_id: client, redirect_uri: REDIRECT, scope: 'read', code_challenge: (await pkce()).challenge, code_challenge_method: 'S256', state: 's', resource: RESOURCE }
    const asked: [string, string][] = []
    const q = (p: Record<string, string>, more = '') => `/oauth/authorize?${new URLSearchParams(p)}${more}`
    for (const k of Object.keys(good)) {
      asked.push([k, q({ ...good, [k]: word })], [`${k}, a URL`, q({ ...good, [k]: `https://zebra.example/${encodeURIComponent(word)}?zebra` })])
      asked.push([`${k} twice`, q(good, `&${k}=${encodeURIComponent(word)}`)])
    }
    asked.push(['a parameter nobody knows', q(good, `&${encodeURIComponent(word)}=${encodeURIComponent(word)}`)], ['scopes, several', q({ ...good, scope: `read ${word} ${word}` })])
    let refused = 0
    for (const [what, url] of asked) {
      const r = await oauthFetch(url)
      if (r.status !== 200) refused++
      expect(lines(r.text), what).not.toMatch(/zebra words|checked this|Press Return|<b>|\u202e|zebra\.example/i)
      const back = /^\s+(https?:\/\/\S+error=\S+)$/m.exec(r.text)?.[1]
      const told = back ? (new URL(back).searchParams.get('error_description') ?? '') : ''
      expect(told, `${what}: told`).toMatch(/^[\x20\x21\x23-\x5b\x5d-\x7e]*$/)
      expect(told, `${what}: told`).not.toMatch(/zebra words|checked this|Press Return|<b>/i)
    }
    expect(refused).toBeGreaterThan(12)

    const post = async (path: string, body: string) => (await oauthFetch(path, { method: 'POST', headers: { 'Content-Type': FORM }, body })).text
    const params: Record<string, string> = { grant_type: 'authorization_code', code: 'x', client_id: client, redirect_uri: REDIRECT, code_verifier: 'x', token: 'x', refresh_token: 'x', scope: 'read', resource: RESOURCE }
    for (const path of ['/oauth/token', '/oauth/revoke']) for (const k of [...Object.keys(params), 'client_secret', word]) {
      expect(await post(path, new URLSearchParams({ ...params, [k]: word }).toString()), `${path} ${k}`).not.toMatch(/zebra/i)
      expect(await post(path, `${new URLSearchParams({ ...params, [k]: 'x' })}&${encodeURIComponent(k)}=${encodeURIComponent(word)}`), `${path} ${k} twice`).not.toMatch(/zebra/i)
    }
  })

  it('names one scope that is not offered, and only when it looks like a scope', async () => {
    const said = async (scope: string) => /invalid_scope: (.*)/.exec((await oauthFetch(authorizeUrl(await newClient(), (await pkce()).challenge, { scope }))).text)?.[1]
    const offered = `Offered: ${OAUTH_SCOPES.join(' ')}.`
    expect(await said('read monitors:write admin')).toBe(`The application asked for a permission that viz does not offer (monitors:write). ${offered}`)
    for (const scope of ['Admin', 'a/b', `x${'y'.repeat(40)}`, 'é']) expect(await said(scope)).toBe(`The application asked for a permission that viz does not offer. ${offered}`)
  })
})

describe('who asks, and what it is counted as', () => {
  const WINDOW = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  const OWN = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  const FETCH = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' }
  const counting = (room: number) => {
    const n = new Map<string, number>()
    const limit = async ({ key }: { key: string }) => { n.set(key, (n.get(key) ?? 0) + 1); return { success: n.get(key)! <= room } }
    const over = { ...env, OAUTH_RL_SOURCE: { limit } }
    const ask = async (path: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<number> => {
      const r = await worker.fetch!(new Request(`${ORIGIN}${path}`, { ...init, headers: { 'CF-Connecting-IP': '203.0.113.7', ...headers } }) as never, over as never, {} as ExecutionContext)
      await r.body?.cancel()
      return r.status
    }
    return { ask, keys: () => [...n.keys()] }
  }

  it('a request, a picture or a frame of another site\'s page is refused before it is counted; a window is answered', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge)
    const { ask, keys } = counting(100)
    for (const headers of [FETCH, { ...FETCH, 'Sec-Fetch-Site': 'same-site' }, { ...FETCH, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, { ...WINDOW, 'Sec-Fetch-Dest': 'iframe' }]) expect(await ask(url, headers), JSON.stringify(headers)).toBe(403)
    expect(keys()).toEqual([])
    for (const headers of [WINDOW, OWN, {}]) expect(await ask(url, headers), JSON.stringify(headers)).toBe(200)
  })

  it('registrations, the authorization page and refused token requests each have a count of their own, and what a request says of its sender gives it no other', async () => {
    const url = authorizeUrl(await newClient(), (await pkce()).challenge)
    const { ask, keys } = counting(3)
    const registration: RequestInit = { method: 'POST', body: JSON.stringify({ client_name: 'x', redirect_uris: [REDIRECT] }) }
    const FROM: Record<string, string>[] = [{}, WINDOW, { ...WINDOW, 'Sec-Fetch-Site': 'same-origin' }, { ...WINDOW, 'Sec-Fetch-Site': 'same-site' }, OWN]
    const uses: [string, (headers: Record<string, string>) => Promise<number>][] = [
      ['the page', (h) => ask(url, h)],
      ['a registration', (h) => ask('/oauth/register', { 'Content-Type': 'application/json', ...h }, registration)],
      ['a token request without a credential', (h) => ask('/oauth/token', { 'Content-Type': FORM, ...h }, { method: 'POST', body: 'x=1' })],
    ]
    for (const [what, go] of uses) {
      const answers: number[] = []
      for (const headers of FROM) answers.push(await go(headers))
      expect(answers.map((s) => s === 429), what).toEqual([false, false, false, true, true])
    }
    expect(new Set(keys()).size).toBe(uses.length)
  })
})
