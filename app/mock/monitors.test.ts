import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createMockApi } from './handler'
import { fmtG } from './render'

/**
 * The mock's monitors API against the ruler's own description of it (ruler/openapi.json): every
 * answer the mock gives in these tests is validated against the operation's response schema for
 * its status, by a small validator of the JSON Schema the file uses (type, const, enum, required,
 * properties, items, additionalProperties, oneOf, $ref). The real ruler is not run here; this
 * is the contract the mock is held to instead (README, "Monitors": the real ruler was not
 * compared).
 */
type Schema = Record<string, unknown>
const SPEC = JSON.parse(readFileSync(new URL('../../ruler/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, { responses: Record<string, Schema> }>>; components: Record<string, Record<string, Schema>> }

function deref(s: Schema): Schema {
  let cur = s
  while (typeof cur.$ref === 'string') {
    const [, , kind, name] = (cur.$ref as string).split('/')
    cur = SPEC.components[kind!]![name!]!
  }
  return cur
}
const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v)
/** Problems of `v` against `schema`, with their paths; empty when it conforms. */
export function validateSchema(schema: Schema, v: unknown, path = '$'): string[] {
  const s = deref(schema)
  if (Array.isArray(s.oneOf)) {
    const ok = (s.oneOf as Schema[]).filter((o) => validateSchema(o, v, path).length === 0).length
    return ok === 1 ? [] : [`${path}: matches ${ok} of oneOf`]
  }
  const out: string[] = []
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string]
    const t = typeOf(v)
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return [`${path}: ${t} is not ${types.join('|')}`]
  }
  if ('const' in s && s.const !== v) out.push(`${path}: ${JSON.stringify(v)} is not ${JSON.stringify(s.const)}`)
  if (Array.isArray(s.enum) && !(s.enum as unknown[]).includes(v)) out.push(`${path}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`)
  if (typeOf(v) === 'object') {
    const o = v as Record<string, unknown>
    for (const r of (s.required as string[] | undefined) ?? []) if (!(r in o)) out.push(`${path}: ${r} is required`)
    const props = (s.properties as Record<string, Schema> | undefined) ?? {}
    for (const [k, x] of Object.entries(o)) {
      if (props[k]) out.push(...validateSchema(props[k]!, x, `${path}.${k}`))
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') out.push(...validateSchema(s.additionalProperties as Schema, x, `${path}.${k}`))
    }
  }
  if (typeOf(v) === 'array' && s.items) (v as unknown[]).forEach((x, i) => out.push(...validateSchema(s.items as Schema, x, `${path}[${i}]`)))
  return out
}

const ON_CALL = 'viz_oncallKey000000000_secretSecret'
/** How the ruler names that key: by its public part (ruler/src/http.ts). */
const ON_CALL_BY = 'key:oncallKey000000000'
const READER = 'viz_monReadKey00000000_secretSecret'
const READ_ONLY = 'viz_readKey00000000000_secretSecret'
const OPTS = { requireToken: READ_ONLY, monitorsToken: READER, oncallToken: ON_CALL }

/** One mock, as the server keeps it for its life; each call's answer is checked against the operation it is for. */
function mock(now = Date.UTC(2026, 10, 28, 9, 30) / 1000) {
  let t = now
  const api = createMockApi({ ...OPTS, now: () => t })
  const checked: string[] = []
  const call = (method: string, path: string, body?: unknown, token: string | null = ON_CALL, op?: string) => {
    const r = api.handle(method, path, body === undefined ? '' : JSON.stringify(body), token ? { authorization: `Bearer ${token}` } : {})
    const template = op ?? path.split('?')[0]!.replace(/\/mon_[0-9a-f]{16}/, '/{id}')
    const operation = SPEC.paths[template]?.[method.toLowerCase()]
    expect(operation, `${method} ${template} is in ruler/openapi.json`).toBeDefined()
    const response = operation!.responses[String(r.status)]
    expect(response, `${method} ${template} ${r.status} is a documented answer`).toBeDefined()
    const schema = (deref(response!).content as Record<string, { schema: Schema }> | undefined)?.['application/json']?.schema
    expect(schema, `${method} ${template} ${r.status} has a JSON schema`).toBeDefined()
    expect(validateSchema(schema!, r.body), `${method} ${path} -> ${r.status}`).toEqual([])
    checked.push(`${method} ${template} ${r.status}`)
    return { status: r.status, body: r.body as Record<string, any>, headers: r.headers ?? {} }
  }
  return { call, checked, advance: (ms: number) => (t += ms / 1000), api }
}

describe('the mock\'s monitors API, against ruler/openapi.json', () => {
  it('the list, each filter, and one monitor with its history, conform to the ruler\'s schemas', () => {
    const m = mock()
    const all = m.call('GET', '/api/v1/monitors?filter=all')
    expect(all.status).toBe(200)
    expect(all.body.monitors.map((x: { state: string }) => x.state).sort()).toEqual(['error', 'firing', 'firing', 'no_data', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'pending'])
    expect(all.body.total).toBe(11)
    expect(all.body.counts).toMatchObject({ firing: 2, pending: 1, no_data: 1, error: 1, ok: 6 })
    const attention = m.call('GET', '/api/v1/monitors?filter=attention')
    expect(attention.body.monitors.map((x: { state: string }) => x.state).sort()).toEqual(['error', 'firing', 'firing', 'no_data', 'pending'])
    const silenced = m.call('GET', '/api/v1/monitors?filter=silenced')
    expect(silenced.body.monitors.map((x: { name: string }) => x.name)).toEqual(['Catalog p99 latency'])
    expect(m.call('GET', '/api/v1/monitors').body.monitors).toHaveLength(11)
    for (const mon of all.body.monitors) {
      const one = m.call('GET', `/api/v1/monitors/${mon.id}`)
      expect(one.body.monitor).toEqual(mon)
      // Merged history, oldest first (ruler/src/monitors.ts mergeTimelines).
      const ats = one.body.history.entries.map((e: { at: number }) => e.at)
      expect([...ats].sort((a, b) => a - b)).toEqual(ats)
    }
    m.call('GET', '/api/v1/monitors/silences')
  })

  it('has a monitor for each way the ruler has of deciding that one fires, with what the ruler says of each (ruler/src/monitors.ts monitorView)', () => {
    const list = mock().call('GET', '/api/v1/monitors?filter=all').body.monitors as Record<string, any>[]
    const one = (name: string) => list.find((x) => x.name === name)!
    // A detector: its query is there to be drawn, and there is no condition; what it compares with is a sentence.
    expect(one('Unusual traffic')).toMatchObject({ condition: null, query: one('Unusual traffic').expr, thresholdText: 'robust_z: 2 × the 0.99 quantile deviation from the trailing median', anomaly: { detector: 'robust_z' }, slo: null })
    // An objective: neither; the expression is its share of failures over one interval.
    expect(one('Orders availability')).toMatchObject({ condition: null, query: null, thresholdText: 'SLO 99.9% over 30d: page at 14.4×/6×, ticket at 3×/1×', anomaly: null, slo: { objective: 0.999 } })
    expect(one('Orders availability').expr).toContain('[1m]')
    expect(one('Orders availability').expr).not.toContain('$window')
    // Imported from a rule file: the comparison is in the expression, and nothing else says what it is.
    expect(one('Failures anywhere')).toMatchObject({ condition: null, query: null, thresholdText: null, anomaly: null, slo: null })
    expect(one('Failures anywhere').expr).toMatch(/> 40$/)
    expect(one('Orders traffic is low')).toMatchObject({ condition: { op: '<', threshold: 5, unit: '/s' }, state: 'ok' })
    for (const name of ['Unusual traffic', 'Orders availability', 'Orders traffic is low']) expect(one(name).cost, name).toBeDefined()
  })

  it('refuses as the ruler does: an unknown filter, an unknown monitor, a route it does not have, a method it does not take', () => {
    const m = mock()
    // 400 is not among the list's documented answers in ruler/openapi.json (the ruler does send it: http.ts listMonitors), so it is checked here without a schema.
    expect(m.api.handle('GET', '/api/v1/monitors?filter=firing', '', { authorization: `Bearer ${ON_CALL}` }).body).toEqual({ error: { code: 'bad_request', message: 'filter must be all, attention or silenced' } })
    const missing = m.call('GET', '/api/v1/monitors/mon_0000000000000000')
    expect([missing.status, missing.body.error]).toEqual([404, { code: 'not_found', message: 'monitor mon_0000000000000000 not found' }])
    const api = createMockApi(OPTS)
    expect(api.handle('GET', '/api/v1/monitors/a/b/c', '', { authorization: `Bearer ${ON_CALL}` }).body).toEqual({ error: { code: 'not_found', message: 'no such route' } })
    expect(api.handle('PATCH', '/api/v1/monitors', '', { authorization: `Bearer ${ON_CALL}` }).status).toBe(405)
  })

  it('the key decides: none is 401 with a challenge, a key without the scope is 403 in the ruler\'s words, before anything is done', () => {
    const m = mock()
    const none = m.call('GET', '/api/v1/monitors', undefined, null)
    expect([none.status, none.body.error.message, none.headers['WWW-Authenticate']]).toEqual([401, 'missing API key', 'Bearer realm="viz"'])
    const readOnly = m.call('GET', '/api/v1/monitors', undefined, READ_ONLY)
    expect([readOnly.status, readOnly.body.error]).toEqual([403, { code: 'forbidden', message: 'API key lacks the monitors:read scope' }])
    const id = m.call('GET', '/api/v1/monitors?filter=attention').body.monitors.find((x: { state: string }) => x.state === 'firing').id
    const ack = m.call('POST', `/api/v1/monitors/${id}/acknowledge`, {}, READER)
    expect([ack.status, ack.body.error.message]).toEqual([403, 'API key lacks the monitors:ack scope'])
    const sil = m.call('POST', `/api/v1/monitors/${id}/silence`, { duration: '1h' }, READER)
    expect(sil.status).toBe(403)
    // Nothing was done by either refusal.
    const after = m.call('GET', `/api/v1/monitors/${id}`, undefined, READER).body.monitor
    expect([after.acknowledged, after.silencedUntil]).toEqual([null, null])
  })

  it('acknowledge: every firing alert, who and when; the first stands; unacknowledge takes it back; both are in the history', () => {
    const m = mock()
    const firing = m.call('GET', '/api/v1/monitors?filter=attention').body.monitors.find((x: { name: string }) => x.name === 'Checkout 5xx ratio')
    const r = m.call('POST', `/api/v1/monitors/${firing.id}/acknowledge`)
    expect(r.body).toMatchObject({ dryRun: false, id: firing.id, acknowledged: [firing.alerts[0].fingerprint], by: ON_CALL_BY })
    const at = r.body.at
    m.advance(5000)
    const second = m.call('POST', `/api/v1/monitors/${firing.id}/acknowledge`, {}, ON_CALL)
    expect(second.body.at).toBe(at + 5000)
    const doc = m.call('GET', `/api/v1/monitors/${firing.id}`).body
    expect(doc.monitor.acknowledged).toEqual({ by: ON_CALL_BY, at })
    expect(doc.monitor.state).toBe('firing') // hides nothing
    expect(doc.history.entries.filter((e: { kind: string }) => e.kind === 'acknowledged')).toHaveLength(1)
    m.call('POST', `/api/v1/monitors/${firing.id}/unacknowledge`, {})
    const back = m.call('GET', `/api/v1/monitors/${firing.id}`).body
    expect(back.monitor.acknowledged).toBeNull()
    expect(back.history.entries.at(-1)).toMatchObject({ kind: 'unacknowledged', by: ON_CALL_BY, source: 'notifier' })
    // One alert by fingerprint; one that is not firing is 404.
    expect(m.call('POST', `/api/v1/monitors/${firing.id}/acknowledge`, { fingerprint: firing.alerts[0].fingerprint }).status).toBe(200)
    expect(m.call('POST', `/api/v1/monitors/${firing.id}/acknowledge`, { fingerprint: '0000000000000000' }).status).toBe(404)
  })

  it('silence: one silence per firing alert for the duration, an undo token for 60 s that undoes exactly that call, 410 after the window', () => {
    const m = mock()
    const firing = m.call('GET', '/api/v1/monitors?filter=attention').body.monitors.find((x: { name: string }) => x.name === 'Checkout 5xx ratio')
    expect(m.call('POST', `/api/v1/monitors/${firing.id}/silence`, {}).status).toBe(422)
    expect(m.call('POST', `/api/v1/monitors/${firing.id}/silence`, { duration: '31d' }).body.problems[0].path).toBe('duration')
    const r = m.call('POST', `/api/v1/monitors/${firing.id}/silence`, { duration: '1h' })
    const now = Date.UTC(2026, 10, 28, 9, 30)
    expect(r.body).toMatchObject({ dryRun: false, id: firing.id, silenced: [firing.alerts[0].fingerprint], undoUntil: now + 60_000 })
    expect(r.body.silences[0]).toMatchObject({ endsAt: now + 3_600_000, state: 'active', createdBy: ON_CALL_BY })
    expect(r.body.silences[0].matchers.map((x: { name: string }) => x.name)).toEqual(Object.keys(firing.alerts[0].labels).sort())
    expect(m.call('GET', `/api/v1/monitors/${firing.id}`).body.monitor.silencedUntil).toBe(now + 3_600_000)
    expect(m.call('POST', '/api/v1/monitors/silences/undo', { undoToken: 'nope' }).status).toBe(404)
    expect(m.call('POST', '/api/v1/monitors/silences/undo', {}).status).toBe(422)
    // Inside the window: removed, as if never made.
    m.advance(59_000)
    const undone = m.call('POST', '/api/v1/monitors/silences/undo', { undoToken: r.body.undoToken })
    expect(undone.body.removed).toEqual([r.body.silences[0].id])
    expect(m.call('GET', `/api/v1/monitors/${firing.id}`).body.monitor.silencedUntil).toBeNull()
    // A second silence, and its window allowed to close.
    const again = m.call('POST', `/api/v1/monitors/${firing.id}/silence`, { duration: '15m' })
    m.advance(60_001)
    const late = m.call('POST', '/api/v1/monitors/silences/undo', { undoToken: again.body.undoToken })
    expect(late.status).toBe(410)
    expect(late.body.error.code).toBe('undo_expired')
    expect(late.body.error.message).toMatch(/^the undo window closed at 2026-11-28T09:\d\d:\d\d\.\d{3}Z; expire the silence instead$/)
    expect(m.call('GET', `/api/v1/monitors/${firing.id}`).body.monitor.silencedUntil).not.toBeNull()
    const kinds = m.call('GET', `/api/v1/monitors/${firing.id}`).body.history.entries.map((e: { kind: string }) => e.kind)
    expect(kinds.slice(-3)).toEqual(['silenced', 'silence_undone', 'silenced'])
  })

  it('names a key as each part of the API does: whoami by control\'s id of it, the ruler by its public part; with D112 both by the id, and its name beside it', () => {
    const m = mock()
    const who = m.api.handle('GET', '/api/v1/control/whoami', '', { authorization: `Bearer ${ON_CALL}` }).body as { subject: string; name: string }
    expect(who.subject).toMatch(/^key:k_mock[0-9a-f]{18}$/)
    expect(who.name).toBe('on-call key')
    const id = m.call('GET', '/api/v1/monitors?filter=all').body.monitors.find((x: { name: string }) => x.name === 'Checkout 5xx ratio').id
    expect(m.call('POST', `/api/v1/monitors/${id}/acknowledge`).body.by).toBe(ON_CALL_BY)
    expect(who.subject).not.toBe(ON_CALL_BY)
    const byOf = (kind: string) => m.call('GET', `/api/v1/monitors/${id}`).body.history.entries.findLast((e: { kind: string }) => e.kind === kind)
    expect([byOf('acknowledged').by, byOf('created').by, 'byName' in byOf('created')]).toEqual([ON_CALL_BY, 'key:mockDana00000001', false])
    m.api.handle('GET', '/__mock/monitors?d112=1')
    expect(byOf('acknowledged')).toMatchObject({ by: who.subject, byName: 'on-call key' })
    expect(byOf('created')).toMatchObject({ by: 'key:k_mockDana00000000000001', byName: 'Dana' })
    // A mock that needs no key has sent no public part: both name its one caller by the id.
    const keyless = createMockApi({})
    const kid = (keyless.handle('GET', '/api/v1/monitors?filter=all').body as { monitors: { id: string; name: string }[] }).monitors.find((x) => x.name === 'Checkout 5xx ratio')!.id
    expect((keyless.handle('POST', `/api/v1/monitors/${kid}/acknowledge`, '{}').body as { by: string }).by).toBe((keyless.handle('GET', '/api/v1/control/whoami').body as { subject: string }).subject)
  })

  it('a notification that does not arrive: its history entry has the reason and no delivery, and lastNotifiedAt is when it was queued; with D112 that is null and lastFailure says it', () => {
    const m = mock()
    const id = m.call('GET', '/api/v1/monitors?filter=all').body.monitors.find((x: { name: string }) => x.name === 'Checkout 5xx ratio').id
    const read = () => m.call('GET', `/api/v1/monitors/${id}`).body
    const latest = (d: ReturnType<typeof read>) => d.history.entries.findLast((e: { kind: string }) => e.kind === 'notified')
    const before = read()
    expect(latest(before)).toMatchObject({ receiver: 'checkout-oncall', integration: 'slack[0]', status: 'firing', failed: null })
    expect(latest(before).deliveredAt).toBeGreaterThan(latest(before).at)
    m.api.handle('GET', `/__mock/monitors?delivery=${encodeURIComponent('HTTP 405')}`)
    const failed = read()
    expect(latest(failed)).toMatchObject({ deliveredAt: null, failed: 'HTTP 405' })
    expect(failed.monitor.alerts[0].lastNotifiedAt).toBe(latest(failed).at) // as today's ruler does: set when it queues
    expect('lastFailure' in failed.monitor.alerts[0]).toBe(false)
    // Only what fires now: the notifications of the incident before it arrived, and still say so.
    expect(failed.history.entries.filter((e: { kind: string; failed: unknown }) => e.kind === 'notified' && e.failed !== null)).toHaveLength(1)
    m.api.handle('GET', '/__mock/monitors?delivery=waiting')
    expect(latest(read())).toMatchObject({ deliveredAt: null, failed: null })
    m.api.handle('GET', `/__mock/monitors?d112=1&delivery=${encodeURIComponent('HTTP 405')}`)
    const now = read().monitor
    expect(now.alerts[0]).toMatchObject({ lastNotifiedAt: null, nextRepeatAt: null, lastFailure: { receiver: 'checkout-oncall', integration: 'slack[0]', channel: '#checkout-oncall', reason: 'HTTP 405' } })
    expect([now.lastNotifiedAt, now.lastFailure]).toEqual([null, now.alerts[0].lastFailure])
    m.api.handle('GET', '/__mock/monitors?reset=1')
    expect(latest(read()).failed).toBeNull()
  })

  it('dryRun changes nothing (the app never sends it; the mock answers it as the ruler does)', () => {
    const m = mock()
    const firing = m.call('GET', '/api/v1/monitors?filter=attention').body.monitors.find((x: { name: string }) => x.name === 'Checkout 5xx ratio')
    expect(m.call('POST', `/api/v1/monitors/${firing.id}/acknowledge?dryRun=true`, {}, ON_CALL, '/api/v1/monitors/{id}/acknowledge').body.dryRun).toBe(true)
    const s = m.call('POST', `/api/v1/monitors/${firing.id}/silence`, { duration: '1h', dryRun: true })
    expect([s.body.dryRun, s.body.undoToken]).toEqual([true, null])
    const after = m.call('GET', `/api/v1/monitors/${firing.id}`).body.monitor
    expect([after.acknowledged, after.silencedUntil]).toEqual([null, null])
  })

  it('a pending monitor has nothing to act on: acknowledging it applies to no alert', () => {
    const m = mock()
    const pending = m.call('GET', '/api/v1/monitors?filter=attention').body.monitors.find((x: { state: string }) => x.state === 'pending')
    expect(m.call('POST', `/api/v1/monitors/${pending.id}/acknowledge`).body.acknowledged).toEqual([])
    const s = m.call('POST', `/api/v1/monitors/${pending.id}/silence`, { duration: '1h' })
    expect([s.body.undoToken, s.body.undoUntil, s.body.silences]).toEqual([null, null, []])
  })

  it('the validator has teeth: a monitor without its state, or with a state the ruler does not have, is refused', () => {
    const m = mock()
    const mon = m.call('GET', '/api/v1/monitors').body.monitors[0]
    const schema = { $ref: '#/components/schemas/Monitor' }
    expect(validateSchema(schema, mon)).toEqual([])
    const { state: _s, ...noState } = mon
    expect(validateSchema(schema, noState)).toEqual(['$: state is required'])
    expect(validateSchema(schema, { ...mon, state: 'broken' })).toHaveLength(1)
    expect(validateSchema(schema, { ...mon, firingSince: 'soon' })).toHaveLength(1)
  })
})

describe('the mock\'s Prometheus rules read (GET /api/v1/rules), as the ruler serves it', () => {
  it('conforms to ruler/openapi.json, filters by group and name, and carries each alert\'s annotations rendered with the ruler\'s template functions', () => {
    const m = mock()
    const mon = m.call('GET', '/api/v1/monitors?filter=all').body.monitors.find((x: { name: string }) => x.name === 'Checkout 5xx ratio')
    const q = new URLSearchParams([['type', 'alert'], ['rule_group[]', mon.group], ['rule_name[]', mon.name]])
    const r = m.call('GET', `/api/v1/rules?${q}`)
    expect(r.status).toBe(200)
    const rules = r.body.data.groups.flatMap((g: { rules: unknown[] }) => g.rules)
    expect(rules.map((x: { name: string }) => x.name)).toEqual(['Checkout 5xx ratio'])
    const alert = rules[0].alerts[0]
    expect(alert.labels).toEqual(mon.alerts[0].labels)
    // The ruler's humanizePercentage is Go's %.4g of the value times 100 ("4.123%"), not the app's figure ("4.1%").
    expect(alert.annotations.summary).toBe(`Checkout is failing ${fmtG(Number(alert.value) * 100, 4)}% of requests`)
    expect(alert.annotations.summary).toMatch(/^Checkout is failing \d+(\.\d+)?% of requests$/)
    expect(alert.annotations.description).toBe(mon.description)
    expect(m.call('GET', '/api/v1/rules?type=record').body.data.groups).toEqual([])
    // Without a key: 401 in Prometheus' error envelope, as ruler/src/http.ts errorResponse answers its Prometheus routes.
    // (ruler/openapi.json documents the monitors API's Error body for this 401: the ruler's code and its description differ; not checked against the file.)
    const anon = m.api.handle('GET', '/api/v1/rules', '', {})
    expect([anon.status, (anon.body as { status?: string }).status, (anon.body as { errorType?: string }).errorType]).toEqual([401, 'error', 'unauthorized'])
  })
})
