// The slow half of monitors.e2e.mjs, about fifteen minutes: what takes a five-minute mark or two hundred
// monitors to show. All but one use the second tenant (other.key), because a tenant has one notifier
// config and one notifications setting, and monitors.e2e.mjs, which may run beside it, changes the first's.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { addToNotifier, changeNotifier, groupsOf, life, monitorsApi, named, openSink } from '../lib/monitors.mjs'
import { cleanup, eventually, http, mint, ok, onCleanup, prom, runId, sleep, target } from '../lib/viz.mjs'

after(cleanup)

const SEC = 1_000
const R = `run="${runId}"`
const owner = target().other
const sink = openSink()
/** On every test, not on its `describe`: a skipped `describe` leaves its tests out of the report. */
const needsBoth = owner ? (sink ? false : 'needs --sink') : 'needs other.key'
/** The monitors API of a tenant, what makes its rule groups, and a key that reads its data; without `by`, of the first. */
const tenant = async (by) => {
  const [m, w, r] = await Promise.all([mint(['monitors:read', 'monitors:write'], { by }), mint(['write'], { by }), mint(['read'], { by })])
  const api = monitorsApi(m.key)
  return { api, group: groupsOf(api, w.key), reader: r.key }
}
let api
let group
let reader
before(async () => { if (owner) ({ api, group, reader } = await tenant(owner)) })
/**
 * A rule that writes down when its group was evaluated, and what it wrote: the account of the evaluations
 * that does not depend on what the monitors API says of them (MON-F22).
 */
const account = (name) => ({ record: `e2e:soak_${name}_${runId}`, expr: 'time()' })
const evaluated = async ({ record }) => ((await prom.query(reader, `${record}[10m]`)).result[0]?.values ?? []).map(([at]) => Math.round(at * 1000))
const sample = (name, who, value) => ({ labels: { __name__: name, run: runId, who }, value })

// First and alone, because any other group at a short interval keeps the tenant's rules in memory.
describe('a monitor nobody is watching', () => {
  test('MON-74 whoever looks after a while is told when a monitor was last evaluated', { skip: owner ? false : 'needs other.key', todo: 'MON-F22: the time is kept in memory and written down every five minutes; between two evaluations a minute apart it is forgotten, and the one last written down is shown' }, async () => {
    const wrote = account('quiet')
    const g = await group('quiet', [{ alert: 'Quiet', expr: 'vector(1) > 2' }, wrote], '1m')
    const told = []
    for (const n of [1, 2]) { // two in a row: about one in six is written down, and right
      await sleep(g.tick(n) + 50 * SEC - Date.now())
      assert.equal((await evaluated(wrote)).at(-1), g.tick(n), `evaluation ${n} took place`)
      told.push((await api.list()).monitors.find((m) => m.group === g.name).lastEvaluationMs)
    }
    assert.deepEqual(told.map((at) => new Date(at).toISOString()), [1, 2].map((n) => new Date(g.tick(n)).toISOString()))
  })
})

describe('monitors over minutes', { concurrency: true }, () => {
  test('MON-70 with nothing set but the webhook in the settings, an alert is there within a minute', { skip: needsBoth, todo: "MON-F3: the watchdog's DeadMansSwitch, always firing, goes to the same webhook and holds its one group open, so an alert waits for the group's next five-minute mark" }, async () => {
    const setting = '/api/v1/control/settings/notifications'
    const { value: was } = ok(await http('GET', setting, { key: owner }), 200).json
    assert.equal(was?.webhookUrl ?? null, null, 'the second tenant has a webhook of its own')
    const save = async (value) => ok(await http('PUT', setting, { key: owner, json: { value } }), 200)
    onCleanup('the notifications setting', () => save({ webhookUrl: null }))
    const tag = `${runId}-default`
    const messages = async () => (await sink.received(tag)).length
    await messages()
    await save({ webhookUrl: sink.hook(tag), webhookFormat: 'json', webhookSecret: sink.secret })

    // The notifier asks for the setting when an alert is handed to it, at most once a minute. Two alerts
    // that nobody is told about, seventy seconds apart, see to that.
    const nobody = named('nobody')
    await addToNotifier(api, { routes: [{ matchers: [R, 'alertname="Wake"'], receiver: nobody }], receivers: [{ name: nobody }] })
    const wake = await group('wake', [{ alert: 'Wake', expr: `e2e_soak_wake{${R}} > 10` }])
    const awake = wake.feed((n) => [sample('e2e_soak_wake', 'a', 50), sample('e2e_soak_wake', 'b', n > 6.5 ? 50 : 1)])
    onCleanup('the samples of wake', () => awake.stop())
    // While the watchdog goes to this webhook, its message is there by then. Start its group anew, by grouping
    // by name for a moment, so that the group's next five-minute mark is five minutes away. (It answers with a
    // message at once, unless the default route groups by name anyway: then there is no such group to wait for.)
    const heard = await eventually('a message about the watchdog', messages, { within: wake.tick(7) + 10 * SEC - Date.now(), every: SEC }).catch(() => null)
    if (heard) {
      let had
      await changeNotifier(api, (c) => { had = c.route.group_by; return { ...c, route: { ...c.route, group_by: ['alertname'] } } })
      await changeNotifier(api, (c) => ({ ...c, route: { ...c.route, group_by: had } }))
      await eventually('the watchdog once more', async () => (await messages()) > heard.value, { within: 15 * SEC, every: SEC }).catch(() => {})
    }

    const g = await group('default', [{ alert: 'Default', expr: `e2e_soak_default{${R}} > 10` }])
    const f = g.feed(() => [sample('e2e_soak_default', 'a', 50)])
    onCleanup('the samples of default', () => f.stop())
    const told = async () => (await sink.received(tag)).find((r) => r.json.alerts.some((a) => a.labels.alertname === 'Default'))
    const { value } = await eventually('the alert at the receiver', told, { within: g.tick(0) + 60 * SEC - Date.now(), every: 2 * SEC })
    assert.equal(value.json.status, 'firing')
  })

  test('MON-71 the alert of a series that stops without a word resolves at the first evaluation five minutes after its last sample', async () => {
    const first = await tenant() // where its messages do not come between those of MON-70
    const g = await first.group('silent', [{ alert: 'Silent', expr: `e2e_soak_silent{${R}} > 10` }])
    const f = g.feed((n) => (n < 1 ? [sample('e2e_soak_silent', 'a', 50)] : [])) // the last one 2.5 s before evaluation 1
    await g.reached(2)
    await f.stop()
    await g.reached(29)
    assert.equal((await g.monitor('Silent')).monitor.state, 'firing')
    await g.reached(31)
    assert.equal(life(await g.monitor('Silent'), g), 'firing@0 resolved@31')
  })
})

// After the others, because for now it delays them.
describe('two hundred monitors', () => {
  const wrote = account('many')
  let many
  before(async () => {
    if (needsBoth) return
    const rules = Array.from({ length: 200 }, (_, i) => ({ alert: `Many ${i}`, expr: `sum by (who) (e2e_soak_many{${R},who="m${i}"}) > 10`, labels: { run: runId } }))
    const tell = (name, matcher) => ({ matchers: [R, matcher], receiver: named(name), group_by: ['alertname'], group_wait: '0s' })
    const hook = (name) => ({ name: named(name), webhook_configs: [{ url: sink.hook(`${runId}-${name}`), secret: sink.secret, format: 'json' }] })
    await Promise.all(['many', 'beside'].map((name) => sink.received(`${runId}-${name}`)))
    await addToNotifier(api, { routes: [tell('many', 'alertname=~"Many .+"'), tell('beside', 'alertname="Beside"')], receivers: [hook('many'), hook('beside')] })
    many = await group('many', [...rules, wrote], '1m')
    const f = many.feed((n) => rules.map((_, i) => sample('e2e_soak_many', `m${i}`, i === 199 && n > 1 ? 50 : 1)))
    onCleanup('the samples of many', () => f.stop())
  })

  test('MON-72 two hundred monitors of one tenant are all evaluated every minute, and the last of them is heard of before the next evaluation', { skip: needsBoth }, async () => {
    await sleep(many.tick(3) - 2 * SEC - Date.now())
    assert.deepEqual((await evaluated(wrote)).filter((at) => at >= many.tick(1)), [many.tick(1), many.tick(2)])
    const { rules } = (await api.rules({ 'rule_group[]': many.name }))[0]
    assert.deepEqual([rules.length, new Set(rules.map((r) => r.health))], [201, new Set(['ok'])])
    const [first] = await sink.received(`${runId}-many`)
    assert.equal(first?.json.alerts[0].name, 'Many 199')
    assert.ok(first.receivedAt < many.tick(3), `${first.receivedAt - many.tick(2)} ms after the evaluation`)
  })

  test('MON-73 while they are evaluated, the alert of another group is heard of as soon as ever', { skip: needsBoth, todo: 'MON-F10: a shard evaluates all groups that are due in one go, and hands over their alerts after the last one' }, async () => {
    const rules = [{ alert: 'Beside', expr: `e2e_soak_beside{${R}} > 10`, labels: { run: runId } }]
    // A group has its shard and its place in the interval from its name. This one is to be on the shard
    // of the two hundred, and evaluated 0.5 to 4 s after them.
    let g
    for (let i = 0; !g; i++) {
      const [{ offsetMs, shard }] = ok(await api.putGroup(named(`beside ${i}`), { interval: '10s', rules }, { dryRun: true }), 200).json.groups
      const later = (((offsetMs - many.offset) % 10_000) + 10_000) % 10_000
      if (shard === many.shard && later > 500 && later < 4_000) g = await group(`beside ${i}`, rules)
    }
    let round = 3
    while (many.tick(round) < g.tick(1)) round++
    const n = Math.ceil((many.tick(round) - g.tick(0)) / 10_000)
    const f = g.feed((at) => [sample('e2e_soak_beside', 'a', at > n - 0.5 ? 50 : 1)])
    onCleanup('the samples of beside', () => f.stop())
    const { value } = await eventually('the alert', async () => (await sink.received(`${runId}-beside`))[0], { within: g.tick(n) + 30 * SEC - Date.now() })
    assert.equal(value.json.alerts[0].startsAt, new Date(g.tick(n)).toISOString())
    assert.ok(value.receivedAt - g.tick(n) < 3 * SEC, `${value.receivedAt - g.tick(n)} ms after the evaluation`)
  })
})
