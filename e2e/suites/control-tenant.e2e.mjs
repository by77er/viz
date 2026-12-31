// What a setting, or a full list of keys, does to the whole tenant. While these tests run, queries of
// the tenant are refused, no key can be made and agents may apply their changes, so they are skipped
// unless asked for, against a tenant nothing else is using at that moment (the same switch as
// ingest-tenant.e2e.mjs, which has the limits that refuse what is sent: ING-90 to ING-92):
//
//   VIZ_E2E_TENANT_LIMITS=1 node e2e/run.mjs … --only control-tenant
//
// It takes about 10 minutes, most of it waiting for a limit to reach the query service and deleting keys. Every section
// is put back as it was. Where alerts are sent (CTL-105) needs a receiver, too: `--sink`. The findings
// are in design/reviews/platform-2026-12/control.md.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { attrs, cleanup, eventually, hexId, http, lokiPush, ns, ok, onCleanup, otlp, runId, sleep } from '../lib/viz.mjs'
import { auditOf, control, current, deleteKey, keyOf, makeDashboard, propose, small, titled, wholeList } from '../lib/control.mjs'
import { feed, monitorsApi, openSink } from '../lib/monitors.mjs'

after(cleanup)

const S = 1_000
const REACHED = { within: 150 * S, every: 1_500 } // the documentation gives no time for a setting; 58 s was measured
const asked = process.env.VIZ_E2E_TENANT_LIMITS === '1' ? {} : { skip: 'changes the whole tenant for minutes: VIZ_E2E_TENANT_LIMITS=1, on a tenant nothing else is using' }

const put = async (section, value, more = {}) => ok(await control('PUT', `/settings/${section}`, { json: { value, ...more } }), 200).json
const read = async (section) => ok(await control('GET', `/settings/${section}`), 200).json
/**
 * Sets fields of a section while `fn` runs, and puts back the value it had, whatever happens. A tenant that had no
 * limits gets the default number of active series, which is the same as none: a record of limits cannot be emptied again.
 */
async function withSetting(section, value, fn) {
  const set = (await read(section)).value ?? {}
  const was = section === 'limits' && !Object.keys(set).length ? { active_series: 1_000_000 } : set
  try {
    await put(section, { ...was, ...value })
    return await fn()
  } finally {
    await put(section, was)
  }
}
/** The same for the notifications. Their secret can be read by nobody, so it could not be put back: a tenant that has one is left alone. */
async function withNotifications(value, fn) {
  const { webhookSecretSetAt, ...was } = (await read('notifications')).effective
  assert.equal(webhookSecretSetAt, null, 'this tenant has a webhook secret, which this test would lose')
  try {
    await put('notifications', { ...was, ...value })
    return await fn()
  } finally {
    await put('notifications', { ...was, webhookSecret: null })
  }
}

test('CTL-100 a setting that is written has the next version and says who wrote it; writing the same again changes nothing', asked, async () => {
  const was = await read('general')
  const { name } = ok(await control('GET', '/whoami'), 200).json
  const days = was.effective.proposalTtlDays === 7 ? 8 : 7
  await withSetting('general', { proposalTtlDays: days }, async () => {
    const now = await read('general')
    assert.deepEqual([now.version, now.value.proposalTtlDays, now.effective.proposalTtlDays, now.updatedBy.name], [was.version + 1, days, days, name])
    const same = await put('general', now.value)
    assert.deepEqual([same.outcome, same.version], ['unchanged', now.version])
    const stale = await control('PUT', '/settings/general', { json: { value: {}, version: was.version } })
    assert.deepEqual([stale.status, stale.json.code], [409, 'stale-version'])
    const [entry] = await auditOf('general', { targetType: 'setting' })
    assert.deepEqual([entry.action, entry.by.name, entry.after], ['settings.general', name, { version: now.version, value: now.value }])
    assert.deepEqual([entry.before.version, entry.before.value], [was.version, was.value ?? entry.before.value])
    // The days apply to the proposals made from now on.
    const { id } = await makeDashboard('ttl')
    const { proposal } = await propose(undefined, id, titled('Soon over'))
    assert.equal(Math.round((Date.parse(proposal.expiresAt) - Date.now()) / (24 * 3600 * S)), days)
  })
})

test('CTL-101 with agentsMayApply on, an agent’s changes take effect at once, its own proposal too; off again, they are proposals again', asked, async () => {
  const agent = await keyOf('agent', 'dashboards:apply')
  const may = async () => ok(await control('GET', '/whoami', { key: agent.key }), 200).json.mayApply
  const { id } = await makeDashboard('agents')
  const patch = async (title) => control('PATCH', `/dashboards/${id}`, { key: agent.key, json: { baseRevision: (await current(id)).revision, ops: titled(title), message: 'm' } })
  await withSetting('general', { agentsMayApply: true }, async () => {
    assert.equal(await may(), true)
    assert.equal(ok(await patch('Directly'), 200).json.outcome, 'applied')
    const { proposal } = await propose(agent.key, id, titled('Its own'))
    ok(await control('POST', `/proposals/${proposal.id}/apply`, { key: agent.key, json: {} }), 200)
    assert.equal((await current(id)).spec.metadata.title, 'Its own')
    const { by } = ok(await control('GET', `/dashboards/${id}/revisions/3`), 200).json
    assert.deepEqual([by.kind, by.name], ['agent', agent.name], 'still shown as made by an agent')
    const made = `made_by_agent_${runId}`
    ok(await control('POST', '/dashboards', { key: agent.key, json: { spec: small(made) } }), 201)
    ok(await control('DELETE', `/dashboards/${made}`, { key: agent.key }), 200)
  })
  await withSetting('general', { agentsMayApply: false }, async () => {
    assert.equal(await may(), false)
    const { proposal } = ok(await patch('Asked again'), 202).json
    ok(await control('POST', `/proposals/${proposal.id}/decline`, { json: { reason: 'over' } }), 200)
  })
})

test('CTL-102 the log and trace query limits refuse a query past them with 422 and which limit it was, and let it through when they are gone', asked, async () => {
  const [w, r] = [(await keyOf('key', 'write')).key, (await keyOf('key', 'read')).key]
  const service = `ctl_query_${runId}`
  ok(await lokiPush(w, [{ stream: { service_name: service }, values: Array.from({ length: 20 }, (_, i) => [ns(Date.now() - i), `line ${i}`]) }]), 204)
  const span = (i) => ({ traceId: hexId(16), spanId: hexId(8), name: `op ${i}`, kind: 1, startTimeUnixNano: ns(Date.now() - 2_000), endTimeUnixNano: ns(Date.now() - 1_000) })
  ok(await otlp(w, 'traces', { resourceSpans: [{ resource: { attributes: attrs({ 'service.name': service }) }, scopeSpans: [{ scope: { name: 'e2e' }, spans: Array.from({ length: 20 }, (_, i) => span(i)) }] }] }), 200)
  const askLogs = () => http('GET', '/loki/api/v1/query_range', { key: r, query: { query: `{service_name="${service}"}`, start: ns(Date.now() - 600 * S), end: ns(Date.now()), limit: 100 } })
  const askSpans = () => http('GET', '/api/search', { key: r, query: { q: `{ resource.service.name = "${service}" }`, limit: 50, start: Math.floor(Date.now() / S) - 900, end: Math.floor(Date.now() / S) } })
  const whole = async () => ok(await askLogs(), 200).json.data.result.reduce((n, s) => n + s.values.length, 0) === 20 && ok(await askSpans(), 200).json.traces.length === 20
  await eventually('the 20 lines and the 20 spans', whole, { within: 60 * S })
  for (const [limits, saysLogs, saysSpans] of [
    [{ log_query_max_rows: 1, trace_query_max_spans: 1 }, /limit max_rows/, /limit max_spans/],
    [{ log_query_max_bytes: 1, trace_query_max_bytes: 1 }, /limit max_fetch_bytes/, /limit max_(query_)?fetch_bytes/],
  ]) {
    await withSetting('limits', limits, async () => {
      for (const [what, ask, says] of [['log', askLogs, saysLogs], ['trace', askSpans, saysSpans]]) {
        const { value: res } = await eventually(`${Object.keys(limits)} to be in effect for a ${what} query`, async () => { const x = await ask(); return says.test(x.text) && x }, REACHED)
        assert.equal(res.status, 422, res.text.slice(0, 200))
      }
    })
  }
  await eventually('both to answer in full again', whole, REACHED)
})

test('CTL-103 the webhook secret can be set, kept and removed, and is never shown: not by the setting, not by the audit log', asked, async () => {
  const secret = `e2e-${hexId(16)}`
  const hook = { webhookUrl: `https://example.com/hook/${runId}`, webhookFormat: 'json', sendResolved: false }
  await withNotifications({ ...hook, webhookSecret: secret }, async () => {
    const set = await control('GET', '/settings/notifications')
    const { webhookSecretSetAt, ...value } = ok(set, 200).json.value
    assert.deepEqual([value.webhookUrl, value.webhookFormat, value.sendResolved, value.webhookSecret], [hook.webhookUrl, 'json', false, undefined])
    assert.ok(Math.abs(webhookSecretSetAt - Date.now()) < 60 * S, `${webhookSecretSetAt}`)
    const audited = ok(await control('GET', '/audit', { query: { targetType: 'setting', limit: 50 } }), 200)
    assert.ok(audited.text.includes(hook.webhookUrl))
    for (const res of [set, audited]) assert.ok(!res.text.includes(secret), `${res.what} shows the secret`)
    assert.equal((await put('notifications', { ...hook, sendResolved: true })).value.webhookSecretSetAt, webhookSecretSetAt, 'left out: kept')
    assert.ok(!(await put('notifications', { ...hook, webhookSecret: null })).value.webhookSecretSetAt, 'null: removed')
  })
})

const sink = openSink()
test('CTL-105 alerts go to the webhook of the notifications setting: in its format, signed with its secret, and their end only with `sendResolved`', { ...(asked.skip || sink ? asked : { skip: 'needs --sink' }), timeout: 12 * 60 * S }, async () => {
  const api = monitorsApi((await keyOf('key', 'monitors:read', 'monitors:write')).key)
  const w = (await keyOf('key', 'write')).key
  const alertname = `Ctl ${runId}`
  // Without a notifier config everything goes to the setting's webhook, on Alertmanager's timers of 30 s and
  // 5 minutes (by hand: told after 26 s, of the end at the next 5 minutes). A quick route to the same receiver
  // saves the waiting. A tenant cannot go back to having no config; what is left behind means the same.
  const before = ok(await api.raw('GET', '/notifier'), 200).json.config ?? { route: { receiver: 'viz:default' }, receivers: [] }
  const quick = { receiver: 'viz:default', matchers: [`run="${runId}"`], group_by: ['alertname'], group_wait: '1s', group_interval: '10s' }
  onCleanup('the route', async () => ok(await api.raw('PUT', '/notifier', { json: before }), 200))
  ok(await api.raw('PUT', '/notifier', { json: { ...before, route: { ...before.route, routes: [quick, ...(before.route.routes ?? [])] } } }), 200)
  ok(await api.putGroup(alertname, { interval: '10s', rules: [{ alert: alertname, expr: `e2e_ctl_notify{run="${runId}"} > 10` }] }), 200)
  onCleanup('the rule group', async () => ok(await api.removeGroup(alertname), 200, 404))
  // The notifier asks for the setting at most once a minute, so an alert may still go where the last one said:
  // one more series goes over the threshold every 15 s until the new address is told.
  let from = Date.now()
  let high = true
  const f = feed(w, (now) => Array.from({ length: Math.floor((now - from) / (15 * S)) + 1 }, (_, i) => ({ labels: { __name__: 'e2e_ctl_notify', run: runId, since: String(from), i: String(i) }, value: high ? 100 : 1 })))
  // viz's own DeadMansSwitch, which always fires, goes to the same address in messages of its own.
  const ofOurs = async (tag) => (await sink.received(`${runId}-${tag}`)).flatMap((message) => message.json.alerts.filter((a) => (a.name ?? a.labels.alertname) === alertname).map((alert) => ({ message, alert })))
  const told = async (tag, status) => (await eventually(`the ${status} alert to arrive at ${tag}`, async () => (await ofOurs(tag)).find((x) => x.alert.status === status), { within: 150 * S, every: 2 * S })).value
  const quiet = async () => { high = false; await eventually('the alerts to end', async () => (await api.alerts()).filter((a) => a.labels.alertname === alertname).length === 0, { within: 60 * S }) }
  try {
    await withNotifications({ webhookUrl: sink.hook(`${runId}-am`), webhookFormat: 'alertmanager', sendResolved: true, webhookSecret: sink.secret }, async () => {
      const { message, alert } = await told('am', 'firing')
      assert.deepEqual([message.json.version, message.json.receiver, message.json.status, alert.labels.run], ['4', 'viz:default', 'firing', runId])
      assert.equal(message.signatureValid, true, 'X-Viz-Signature, with the secret of the setting')
      await quiet()
      const { alert: ended } = await told('am', 'resolved')
      assert.ok(Date.parse(ended.endsAt) > Date.parse(ended.startsAt), JSON.stringify(ended))
    })
    from = Date.now()
    high = true
    await withNotifications({ webhookUrl: sink.hook(`${runId}-json`), webhookFormat: 'json', sendResolved: false, webhookSecret: null }, async () => {
      const { message, alert } = await told('json', 'firing')
      assert.deepEqual([message.json.version, message.json.receiver, alert.value, alert.endsAt], ['viz.notification/v1', 'viz:default', 100, null])
      assert.equal(message.signature, null, 'no secret, no signature')
      await quiet()
      await sleep(45 * S) // four times the 10 s in which the other setting told of the end
      assert.deepEqual([...new Set((await ofOurs('json')).map((x) => x.alert.status))], ['firing'])
    })
  } finally {
    await f.stop()
  }
})

// Last, because nobody can make a key from here until the clean-up has deleted them all, which takes four minutes.
test('CTL-104 a tenant may have 200 keys; the next one is refused with 409 and what to do, and one that is deleted makes room', asked, async () => {
  const add = (i) => control('POST', '/keys', { json: { name: `ctl ${runId} fill ${i}`, scopes: ['monitors:read'] } })
  const fill = async (i) => {
    const { key } = ok(await add(i), 201).json
    onCleanup(`key ${key.name}`, () => deleteKey(key))
    return key
  }
  let last
  for (let n = (await wholeList('/keys', { limit: 200 })).items.length; n < 200; n += 8) last = (await Promise.all(Array.from({ length: Math.min(8, 200 - n) }, (_, i) => fill(n + i)))).at(-1)
  assert.equal((await wholeList('/keys', { limit: 200 })).items.length, 200)
  const over = await add('over')
  assert.deepEqual([over.status, over.json.code], [409, 'too-many-keys'])
  assert.match(over.json.detail, /\b200 keys\b/)
  assert.match(over.json.fix, /[Dd]elete keys/)
  await deleteKey(last)
  await fill('in its place')
})
