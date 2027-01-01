/** What the name of a key and of a dashboard's owner may hold: the lists and the audit log name people and keys by them. */
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { call, createDashboard, example, get, makeKey, newTenant, post, stubOf } from './helpers'
import { dumpOf } from './storage'

type T = { tenant: string; admin: string }
const stored = (t: T) => runInDurableObject(stubOf(t.tenant), (_i, s) => JSON.stringify(dumpOf(s).rows))
let n = 0
const dashboard = async (t: T) => {
  const id = `board_${++n}`
  return { id, revision: (await createDashboard(t.admin, id)).body.revision as string }
}

describe('a name', () => {
  const UNSEEN: [character: string, point: string][] = [
    ['\n', 'U+000A'], ['\t', 'U+0009'], ['\u0000', 'U+0000'], ['\u007f', 'U+007F'], ['\u0085', 'U+0085'], ['\u00ad', 'U+00AD'], ['\u200b', 'U+200B'], ['\u200d', 'U+200D'],
    ['\u202e', 'U+202E'], ['\u2028', 'U+2028'], ['\u2029', 'U+2029'], ['\u2066', 'U+2066'], ['\ufeff', 'U+FEFF'], ['\ud83d', 'U+D83D'], ['\u{e0041}', 'U+E0041'], ['\u3164', 'U+3164'], ['\u2800', 'U+2800'], ['\u{13441}', 'U+13441'], ['\u{1d159}', 'U+1D159'],
    ['\u{1d173}', 'U+1D173'], ['\u{e01f0}', 'U+E01F0'], ['\ufff9', 'U+FFF9'],
  ]

  it('of a key, or of a dashboard\'s owner, has no character that is not shown or that turns the text around it', async () => {
    const t = await newTenant('name')
    const d = await dashboard(t)
    const naming: [field: string, send: (name: string) => ReturnType<typeof call>][] = [
      ['name', (name) => post(t.admin, '/keys', { name, scopes: ['read'] })],
      ['owner', (owner) => call(t.admin, 'PUT', `/dashboards/${d.id}/owner`, { owner })],
      ['owner', (owner) => post(t.admin, '/dashboards', { spec: example('service_red', `made_${++n}`), owner })],
    ]
    for (const [field, send] of naming) {
      const before = await stored(t)
      for (const [character, point] of UNSEEN) {
        const res = await send(`a${character}b`)
        expect(res.status, `${field} with ${point}: ${res.text}`).toBe(422)
        expect(res.body).toMatchObject({ code: 'invalid', field, detail: `"${field}" has a character that is not shown, or that changes how the text around it is shown: ${point}.` })
      }
      expect(await stored(t)).toBe(before)
      for (const name of ['Größe "x" <b>', '漢字 かな', 'مفتاح القراءة', 'رقم \u0600١٢', 'कुंजी', 'e\u0301te\u0301', 'deploy \u{1f680}\ufe0f', '\n  trimmed\t']) {
        const res = await send(name)
        expect(res.status, `${field} ${name}: ${res.text}`).toBeLessThan(300)
        expect((res.body.key?.name ?? res.body.dashboard.owner), name).toBe(name.trim())
      }
    }
  })

  it('that an older release stored is shown as it is, and its key can be disabled, rotated and deleted', async () => {
    const t = await newTenant('name')
    const old = 'pay\u202eroll\n'
    const k = await makeKey(t.admin, ['read'])
    await runInDurableObject(stubOf(t.tenant), (_i, s) => void s.storage.sql.exec('UPDATE keys SET name = ? WHERE tenant = ? AND id = ?', old, t.tenant, k.id))
    expect((await get(t.admin, `/keys/${k.id}`)).body.key.name).toBe(old)
    for (const verb of ['disable', 'enable', 'rotate']) expect((await post(t.admin, `/keys/${k.id}/${verb}`)).body.key.name, verb).toBe(old)
    expect((await call(t.admin, 'DELETE', `/keys/${k.id}`, { confirmName: old })).body).toMatchObject({ deleted: k.id })
  })
})
