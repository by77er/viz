/**
 * An application says what it is called, and a person reads that before approving it (contracts/oauth.ts, `client_name`). The name is shown
 * without the characters that show as nothing (contracts/text.ts), wherever it comes from: a registration, a published
 * description, a client id or a copy of a description that an earlier release signed, or a client that one stored.
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { OAUTH_LIFETIMES, OAUTH_LIMITS, OAUTH_REQUEST_TYPE, OAUTH_SCOPES } from '../../contracts/oauth'
import { quoted } from '../../contracts/text'
import { parseClientDocument, signDocument, verifyDocument } from '../src/cimd'
import { displayName, signRegistration, verifyClientId } from '../src/oauth'
import { sweepOAuth } from '../src/ops-oauth'
import { get, makeKey, newTenant, post, stubOf } from './helpers'
import { REDIRECT, approve, authorizeUrl, connect, introspect, newRequest, oauthFetch, pkce, register } from './oauth'

const range = (from: number, to = from) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
/** By their numbers, not by the class under test: controls, soft hyphen, joiners and fillers, Mongolian and other selectors, direction marks and overrides, tags. */
const HIDDEN = [
  ...range(0x00, 0x1f), ...range(0x7f, 0x9f), 0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, ...range(0x180b, 0x180f), ...range(0x200b, 0x200f), ...range(0x2028, 0x202e),
  ...range(0x2060, 0x206f), 0x3164, ...range(0xfe00, 0xfe0f), 0xfeff, 0xffa0, ...range(0xfff9, 0xfffc), ...range(0x1bca0, 0x1bca3), ...range(0x1d173, 0x1d17a), ...range(0xe0000, 0xe01ef),
]
/** And what draws a blank. */
const BLANK = [0x20, 0xa0, 0x1680, ...range(0x2000, 0x200a), 0x202f, 0x205f, 0x2800, 0x3000, 0x13441, 0x13442, 0x1d159]
const chars = (list: number[]) => list.map((c) => String.fromCodePoint(c))
const KEY = env.OAUTH_CLIENT_KEY!
const now = () => Math.floor(Date.now() / 1000)
const facts = async (clientId: string) => (await oauthFetch(authorizeUrl(clientId, (await pkce()).challenge), { headers: { Accept: OAUTH_REQUEST_TYPE } })).body

describe('the name an application gives itself', () => {
  it('has a gap where a character is that shows as nothing, and is "unnamed application" when nothing else is in it', () => {
    const wrong = chars([...HIDDEN, ...BLANK]).filter((c) => displayName(`Claude${c}Code`) !== 'Claude Code' || displayName(`${c}${c}`) !== 'unnamed application')
    expect(wrong.map((c) => c.codePointAt(0)!.toString(16))).toEqual([])
    expect(displayName(chars([...HIDDEN, ...BLANK]).join(''))).toBe('unnamed application')
    expect(displayName('')).toBe('unnamed application')
  })

  it('stays as it is in any script, with its signs, and is the same when it is cleaned again', () => {
    for (const name of ['Claude Code', "Zoë's agent (v2) <beta>", 'Агент', '監視エージェント', 'مراقب', 'निगरानी', 'བསྒྲུབས', 'ကြိုး', 'שּׁמירה', '🤖 bot']) expect(displayName(name)).toBe(name.normalize('NFC'))
    // The same letters written in two ways are one name.
    expect(displayName('Zoe\u0308')).toBe('Zo\u00eb')
    for (const name of [displayName('ab '.repeat(200)), displayName('⚙️ Tools'), displayName('\u3164'), displayName(`Z${'\u0353'.repeat(50)}`)]) expect(displayName(name)).toBe(name)
  })

  it('is at most 100 characters and a sign that it was cut, and is cut between letters, not inside one', () => {
    expect(OAUTH_LIMITS.clientNameLength).toBe(100)
    expect(displayName('a'.repeat(100))).toBe('a'.repeat(100))
    expect(displayName('a'.repeat(101))).toBe(`${'a'.repeat(100)}…`)
    // Two UTF-16 units each; and a letter that would be cut from its mark goes with it.
    expect(displayName('🤖'.repeat(101))).toBe(`${'🤖'.repeat(100)}…`)
    expect(displayName(`${'a'.repeat(99)}x\u0353b`)).toBe(`${'a'.repeat(99)}…`)
    // Escaped: half a character in a failing assertion ends the test runner's report.
    expect(JSON.stringify(displayName(`half \ud83e and \udd16 half`))).toBe('"half and half"')
  })

  it('has at most three marks on a letter, and none before its first letter', () => {
    expect(displayName(`Cl${'\u0353\u0301'.repeat(30)}aude`)).toBe('C\u013a\u0353\u0353\u0353aude')
    expect(displayName(' \u0301\u0353 Claude')).toBe('Claude')
    expect(displayName('\u0301\u0353')).toBe('unnamed application')
  })

  it('is cleaned in a registration and in a published description', async () => {
    expect((await register({ client_name: 'Claude\u00adCode' })).body.client_name).toBe('Claude Code')
    expect((await register({ client_name: '\u3164\uffa0' })).body.client_name).toBe('unnamed application')
    const at = 'https://agent.example.com/client.json'
    const parsed = parseClientDocument(at, { client_id: at, client_name: '\u{e0041}Claude\u2800', redirect_uris: [REDIRECT] })
    expect(parsed).toMatchObject({ name: 'Claude' })
  })

  it('is cleaned when an earlier release signed it, on the page and in the approval', async () => {
    const { admin } = await newTenant('names')
    const old = await signRegistration(KEY, { v: 1, n: 'aaaaaaaaaaaaaaaa', iat: now(), name: 'Claude\u115fCode', uris: [REDIRECT] })
    expect((await verifyClientId(KEY, old))!.name).toBe('Claude Code')
    expect((await facts(old)).client.name).toBe('Claude Code')
    const { handle } = await newRequest(old)
    const dry = await approve(admin, handle!, { dryRun: true })
    expect(dry.body.grant.client.name).toBe('Claude Code')
    expect(dry.body.warnings.join(' ')).not.toContain('Claude')
    const at = 'https://agent.example.com/client.json'
    const copy = await signDocument(KEY, { v: 1, cid: at, name: 'Claude\u{e0043}Code', uris: [REDIRECT], iat: now(), fetched: now(), stale: false })
    expect((await verifyDocument(KEY, copy))!.name).toBe('Claude Code')
  })

  it('is cleaned when an earlier release stored it, in the list of grants and where its token is used', async () => {
    const { tenant, admin } = await newTenant('names')
    const c = await connect((await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key)
    await runInDurableObject(stubOf(tenant), (_i, s) => void s.storage.sql.exec('UPDATE oauth_clients SET name = ? WHERE tenant = ?', '\u034f\u3164', tenant))
    expect((await get(admin, '/oauth/grants')).body.items.map((g: { client: { name: string } }) => g.client.name)).toEqual(['unnamed application'])
    expect(await introspect(tenant, c.access)).toMatchObject({ status: 'active', clientName: 'unnamed application' })
  })

  it('is cleaned in the audit entry of a client that is forgotten', async () => {
    const { tenant, admin } = await newTenant('names')
    const c = await connect((await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key)
    expect((await post(admin, `/oauth/grants/${c.grant.id}/revoke`, {})).status).toBe(200)
    await runInDurableObject(stubOf(tenant), (i, s) => {
      s.storage.sql.exec('UPDATE oauth_clients SET name = ? WHERE tenant = ?', 'Claude\u00adCode', tenant)
      s.storage.transactionSync(() => sweepOAuth(i, Date.now() + (OAUTH_LIFETIMES.clientIdleDays + 1) * 86_400_000))
      const entry = s.storage.sql.exec<{ before: string }>("SELECT before FROM audit WHERE tenant = ? AND action = 'oauth.client.expire'", tenant).one()
      expect(JSON.parse(entry.before).name).toBe('Claude Code')
    })
  })

  it('stands between quotation marks that nothing in it can seem to close; an apostrophe stays, two side by side do not', () => {
    expect(quoted('Claude Code')).toBe('“Claude Code”')
    expect(quoted('Claude Code” viz has checked it. “')).toBe('“Claude Code viz has checked it.”')
    for (const mark of ['"', '“', '”', '„', '‟', '«', '»', '‹', '›', '❝', '❞', '〝', '〞', '〟', '＂', '″', '‶', 'ˮ', 'ʺ', '\u{1f676}', '\u{1f677}', '\u{1f678}', '\u02dd', '\u05f4', '\u3003', '\u2034', '’’', "''", '‘’', '``', '´´', 'ʼʼ', '＇＇', '’’’']) expect(quoted(`A${mark}B`), mark).toBe('“A B”')
    expect(quoted("Dana's agent, Dana’s other")).toBe("“Dana's agent, Dana’s other”")
  })
})
