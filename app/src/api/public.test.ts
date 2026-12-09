import { existsSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOT_RECORDED, PUBLIC_PATH, READ_ONLY, RECORDING_ENDED, fetchPublicSession, frozenAtMs, heldFromMs, parsePublicSession } from './public'

const good = { readOnly: true, tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', notice: 'Public demo · read only · data is synthetic' }
const frozen = { ...good, notice: 'A recording of the synthetic demo shop', frozenAt: '2026-12-09T20:28:00Z', heldFrom: '2026-12-08T20:28:00Z', landing: '/dashboards?id=shop_overview' }

describe('public read mode (D93)', () => {
  // The app mirrors the contract (it cannot import contracts/: its build exports only what it needs).
  // Where the repository is there, the mirror is held to it.
  const contract = new URL('../../../contracts/public.ts', import.meta.url)
  it.runIf(existsSync(contract))('mirrors contracts/public.ts: the path and the fields of PublicSession', () => {
    const text = readFileSync(contract, 'utf8')
    expect(text).toContain(`export const PUBLIC_PATH = '${PUBLIC_PATH}'`)
    const body = /export interface PublicSession \{([\s\S]*?)\n\}/.exec(text)?.[1] ?? ''
    const fields = [...body.matchAll(/^\s+(\w+)\??: /gm)].map((m) => m[1]).sort()
    expect(fields).toEqual(Object.keys(frozen).sort())
    for (const name of [NOT_RECORDED, READ_ONLY, RECORDING_ENDED]) expect(text).toContain(`'${name}'`)
  })

  it('takes a session only when it is exactly one', () => {
    expect(parsePublicSession(good)).toEqual(good)
    for (const bad of [null, 'x', {}, { ...good, readOnly: false }, { ...good, readOnly: 'true' }, { ...good, tenant: '' }, { ...good, expiresAt: 'soon' }, { ...good, notice: 1 }]) {
      expect(parsePublicSession(bad)).toBeNull()
    }
  })

  it('takes a recording\'s instant and landing page (D97), and only a path of this app as the landing', () => {
    expect(parsePublicSession(frozen)).toEqual(frozen)
    expect(frozenAtMs(parsePublicSession(frozen))).toBe(Date.parse('2026-12-09T20:28:00Z'))
    expect(frozenAtMs(parsePublicSession(good))).toBeNull()
    expect(parsePublicSession({ ...frozen, frozenAt: 'then' })).toBeNull()
    expect(parsePublicSession({ ...frozen, frozenAt: 1 })).toBeNull()
    for (const landing of ['//evil.example/x', 'https://evil.example/', 'dashboards', '/a b', '/\\evil']) expect(parsePublicSession({ ...frozen, landing })?.landing).toBeUndefined()
  })

  it('takes where a recording\'s metrics begin, only before its instant and only on a recording (review 2 M2)', () => {
    expect(heldFromMs(parsePublicSession(frozen))).toBe(Date.parse('2026-12-08T20:28:00Z'))
    for (const heldFrom of ['2026-12-09T20:28:00Z', '2026-12-10T00:00:00Z', 'then', 5]) expect(parsePublicSession({ ...frozen, heldFrom })?.heldFrom).toBeUndefined()
    expect(parsePublicSession({ ...good, heldFrom: '2026-12-08T20:28:00Z' })?.heldFrom).toBeUndefined()
    expect(heldFromMs(parsePublicSession(good))).toBeNull()
  })

  afterEach(() => vi.unstubAllGlobals())

  it('asks with no credential, and any answer but a 200 session is "not public"', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const answer = (res: Response | Error) =>
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        calls.push([url, init])
        if (res instanceof Error) throw res
        return res
      })
    answer(Response.json(good))
    expect(await fetchPublicSession('')).toEqual(good)
    expect(calls[0]![0]).toBe('/api/v1/public')
    expect(new Headers(calls[0]![1]?.headers).has('Authorization')).toBe(false)
    expect(calls[0]![1]?.credentials).toBe('omit')
    answer(Response.json({ error: 'not found' }, { status: 404 }))
    expect(await fetchPublicSession('')).toBeNull()
    answer(new Response('<html>', { status: 200 }))
    expect(await fetchPublicSession('')).toBeNull()
    answer(new TypeError('offline'))
    expect(await fetchPublicSession('')).toBeNull()
  })
})
