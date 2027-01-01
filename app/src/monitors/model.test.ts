import { describe, expect, it } from 'vitest'
import { createMockApi } from '../../mock/handler'
import { PromClient } from '../api/client'
import { getMonitor, listMonitors, type Monitor, type TimelineEntry } from '../api/monitors'
import { fixedZone } from '../lib/timeInput'
import { namesOfKey } from '../shell/session'
import { alertState, historyLines, isShare, leftOutWords, listText, mayAct, messageRow, monitorText, monitorUnit, nextTurn, notToldWords, parseMonitorsSearch, passedWord, plain, ReadGuard, reasonWords, renderMessage, sameLabels, sortMonitors, stateWords, telling, roomForNotified, tellingWords, thresholdWords, undoOpen, unitValue, valueWords, when, who, withoutEnded } from './model'

const NOW = Date.UTC(2026, 10, 28, 9, 30)
const mock = () => createMockApi({ now: () => NOW / 1000 })
const client = (api = mock()) => new PromClient({ fetch: api.fetch })
/** Lee's key, as the ruler names it. */
const LEE = ['key:mockLee000000001']

describe('monitors, as the views say them (monitors/model.ts)', () => {
  it('the list is attention first: firing that nobody has, then what cannot be checked, then what somebody has, then pending, then the quiet', async () => {
    const list = await listMonitors(client(), 'all')
    const sorted = sortMonitors(list.monitors).map((m) => `${m.state}${m.acknowledged || m.silencedUntil ? '+' : ''}`)
    expect(sorted).toEqual(['firing', 'no_data', 'error', 'firing+', 'pending', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok'])
  })

  it('every state has a mark and words: never colour alone, and the words say what it is', async () => {
    const list = await listMonitors(client(), 'all')
    const seen = new Map<string, string>()
    const states: Monitor['state'][] = ['firing', 'pending', 'no_data', 'error', 'ok', 'unknown', 'warming']
    for (const state of states) {
      const m = { ...list.monitors[0]!, state, acknowledged: null, silencedUntil: null }
      const w = stateWords(m, NOW)
      expect(plain(w).length, state).toBeGreaterThan(5)
      seen.set(state, plain(w).replace(/[\d:]/g, ''))
    }
    // Two states never read the same once their colour is taken away.
    expect(new Set(seen.values()).size).toBe(states.length)
    // Someone's acknowledgement takes the neutral mark and the row says both facts.
    const firing = list.monitors.find((m) => m.name === 'Checkout 5xx ratio')!
    const acked = { ...firing, acknowledged: { by: 'key:dana', at: NOW } }
    expect(stateWords(acked, NOW).mark).toBe('ack')
    expect(plain(stateWords(acked, NOW))).toMatch(/^Acknowledged, firing since \d\d:\d\d$/)
    // On the monitor's own page the state line keeps its words: who and when is said once, beside the action.
    expect(plain(stateWords(acked, NOW, true))).toMatch(/^Firing since \d\d:\d\d \(\d+ (h|min)/)
    expect(stateWords({ ...firing, silencedUntil: NOW + 3_600_000 }, NOW).mark).toBe('silenced')
    expect(stateWords(firing, NOW).mark).toBe('critical')
  })

  it('one event has one time: clock time today, the date another day, to the minute', () => {
    const z = fixedZone(60)
    expect(when(Date.UTC(2026, 10, 28, 12, 7, 41), Date.UTC(2026, 10, 28, 13, 0), z)).toBe('13:07')
    expect(when(Date.UTC(2026, 10, 27, 12, 7), Date.UTC(2026, 10, 28, 13, 0), z)).toBe('27 Nov 13:07')
    expect(when(Date.UTC(2025, 10, 27, 12, 7), Date.UTC(2026, 10, 28, 13, 0), z)).toBe('27 Nov 2025 13:07')
  })

  it('the history is newest first, in sentences with who did what; the text form carries the head\'s facts', async () => {
    const c = client()
    const firing = (await listMonitors(c, 'all')).monitors.find((m) => m.name === 'Catalog p99 latency')!
    const doc = await getMonitor(c, firing.id)
    const lines = historyLines(doc, LEE)
    expect(lines[0]!.sentence).toMatch(/^Silenced by you until /)
    expect(lines[1]!.sentence).toBe('Acknowledged by you. Repeat notifications stop until it resolves.')
    expect(lines.at(-1)!.sentence).toBe('Created by you.')
    expect(lines.map((l) => l.at)).toEqual([...lines.map((l) => l.at)].sort((a, b) => b - a))
    const text = monitorText(doc, LEE, NOW, 'Acknowledged by you at 08:41')
    expect(text.split('\n')[0]).toMatch(/^Catalog p99 latency\. Firing since \d\d:\d\d \(\d+ min\)\. Acknowledged by you at 08:41\.$/)
    expect(text).toContain('Threshold: > 80 ms for 5 min.')
    expect(text).toContain('Receiver: catalog-team (Slack #catalog)')
    expect(listText([firing], 'silenced', 7, NOW)).toMatch(/^1 of 7 monitors are silenced\.\nCatalog p99 latency: Silenced until \d\d:\d\d, firing since \d\d:\d\d\./)
  })

  it('a chart marks where the query passed the threshold by the side it is on (code defect 1)', () => {
    expect(['>', '>=', '<', '<=', '=='].map(passedWord)).toEqual(['Above', 'Above', 'Below', 'Below', 'Pending'])
  })

  it('"you" is whoever holds this tab\'s key, by control\'s name for it or the ruler\'s; anybody else is the key\'s name, or its id as Settings shows it (APP-F4)', () => {
    const me = namesOfKey({ tenant: 't', subject: 'key:k_3f0c', kind: 'key', name: 'on-call', scopes: ['read'] }, 'viz_AbCdEf0123456789_theSecret')
    expect(me).toEqual(['key:k_3f0c', 'key:AbCdEf0123456789'])
    expect(who({ by: 'key:AbCdEf0123456789' }, me)).toBe('you') // the ruler, before D112
    expect(who({ by: 'key:k_3f0c', byName: 'on-call' }, me)).toBe('you') // and after
    expect(who({ by: 'key:k_9aa1', byName: 'Dana' }, me)).toBe('Dana')
    expect(who({ by: 'key:mockDana00000001' }, me)).toBe('viz_mockDana00000001')
    expect(who({ by: 'key:k_9aa1' }, me)).toBe('k_9aa1')
    expect(who({ by: 'user:dana@example.com' }, me)).toBe('user:dana@example.com')
    expect(who(undefined, me)).toBe('someone')
    // Nobody is "you" in a tab without a key whose holder is not known, whatever the API writes.
    expect(namesOfKey(null, '')).toEqual([])
    expect(who({ by: '' }, namesOfKey({ tenant: 't', subject: '', kind: 'recording', name: null, scopes: [] }, ''))).toBe('someone')
  })

  it('who has been told of a firing is what became of the notifications, never that one was queued (APP-F1)', async () => {
    const api = mock()
    const c = client(api)
    const id = (await listMonitors(c, 'all')).monitors.find((m) => m.name === 'Checkout 5xx ratio')!.id
    const head = async () => {
      const doc = await getMonitor(c, id)
      return { doc, words: tellingWords(doc.monitor, telling(doc.monitor, doc.history.entries), NOW).map((w) => `${w.mark && `[${w.mark}] `}${plain(w)}`) }
    }
    const hook = (q: string) => api.handle('GET', `/__mock/monitors?${q}`)
    expect((await head()).words).toEqual([expect.stringMatching(/^Notified checkout-oncall \(Slack #checkout-oncall\) at \d\d:\d\d; repeats at \d\d:\d\d\.$/)])
    hook(`delivery=${encodeURIComponent('HTTP 405')}`)
    const failed = await head()
    expect(failed.words).toEqual([expect.stringMatching(/^\[warn\] Could not notify checkout-oncall \(Slack #checkout-oncall\) at \d\d:\d\d: the receiver refused it \(HTTP 405\); the next try is at \d\d:\d\d\. Nobody has been told\. Tell them yourself, or correct the receiver\.$/)])
    expect(failed.doc.monitor.alerts[0]!.lastNotifiedAt).not.toBeNull() // what the page used to read as "Notified"
    expect(historyLines(failed.doc, [])[0]).toMatchObject({ mark: 'warn', sentence: 'Could not notify checkout-oncall in #checkout-oncall: the receiver refused it (HTTP 405).' })
    expect(monitorText(failed.doc, [], NOW, null)).toContain('Could not notify checkout-oncall (Slack #checkout-oncall)')
    expect(monitorText(failed.doc, [], NOW, null)).not.toMatch(/^Notified/m)
    hook('delivery=waiting')
    expect((await head()).words).toEqual([expect.stringMatching(/^Notifying checkout-oncall \(Slack #checkout-oncall\) since \d\d:\d\d; it has not arrived yet\.$/)])
    expect(historyLines((await head()).doc, [])[0]!.sentence).toBe('Notifying checkout-oncall in #checkout-oncall. It has not arrived yet.')
    // Without the history (a list's row, shown until the monitor's own answer) nothing is claimed.
    expect(tellingWords(failed.doc.monitor, telling(failed.doc.monitor, null), NOW).map(plain)).toEqual(['Notifies checkout-oncall (Slack #checkout-oncall).'])
    // But the head keeps the room of what it will most likely say.
    expect(plain(roomForNotified(failed.doc.monitor, NOW)!)).toMatch(/^ at \d\d:\d\d; repeats at \d\d:\d\d$/)
    // The ruler with D112 says it beside the alert, so a list's row can say it too.
    hook(`d112=1&delivery=${encodeURIComponent('HTTP 405')}`)
    const said = (await listMonitors(c, 'all')).monitors.find((m) => m.id === id)!
    expect(tellingWords(said, telling(said, null), NOW).map(plain)).toEqual([expect.stringMatching(/^Could not notify checkout-oncall \(Slack #checkout-oncall\) at \d\d:\d\d: the receiver refused it \(HTTP 405\); the next try is at \d\d:\d\d\. Nobody has been told\. Tell them yourself, or correct the receiver\.$/)])
    expect((await head()).words).toHaveLength(1)
    // In its row as well, and in the list's text: "Notifies checkout-oncall" would read as if all were well.
    const row = 'Could not notify checkout-oncall (Slack #checkout-oncall): the receiver refused it (HTTP 405)'
    expect(notToldWords(said)).toMatchObject({ mark: 'warn' })
    expect(plain(notToldWords(said)!)).toBe(row)
    expect(listText([said], 'all', 1, NOW)).toContain(`${row}.`)
    expect(listText([said], 'all', 1, NOW)).not.toContain('Notifies')
    expect(notToldWords({ ...said, alerts: said.alerts.map((a) => ({ ...a, lastFailure: null })) })).toBeNull()
    // Somebody has it, or somebody else was told: nobody is asked to run.
    expect(plain(tellingWords({ ...said, acknowledged: { by: 'key:dana', at: NOW } }, telling(said, null), NOW)[0]!)).not.toMatch(/Nobody|Tell them/)
    expect(plain(tellingWords(said, { ...telling(said, null), arrived: { to: 'pager', at: NOW - 60_000 } }, NOW)[0]!)).not.toMatch(/Nobody|Tell them/)
    // While it cannot be read: what was so by the last reading. Another try that was due since may have arrived, so they are asked first.
    const seen = NOW
    const next = said.alerts[0]!.lastFailure!.nextAttemptAt!
    const t = telling(said, null)
    const then = (later: number, gone = false, tell = t) => plain(tellingWords(said, tell, seen + later, gone, seen)[0]!).replace(/^.*\(HTTP 405\)/, '')
    const by = `. Nobody had been told by ${when(seen, NOW)}`
    for (const later of [next - seen, 20 * 60_000, 3_600_000]) expect(then(later)).toBe(`${by}; another try was due at ${when(next, NOW)}. Ask them, or tell them yourself.`)
    expect(then(1000)).toBe(`${by}; another try is due at ${when(next, NOW)}. Ask them, or tell them yourself.`)
    expect(then(3_600_000, false, { ...t, failed: { ...t.failed!, nextAt: null } })).toBe(`${by}. Tell them yourself, or correct the receiver.`)
    expect(then(3_600_000, true)).toBe(`${by}.`)
    const old = monitorText({ ...failed.doc, monitor: said }, [], seen + 3_600_000, null, seen)
    expect(old).toContain(`${by.slice(2)}; another try was due at`)
    // Its alerts are of then as well, in every state.
    expect(old).toMatch(/^- Was firing, since \d\d:\d\d, /m)
    expect(old).not.toMatch(/has been told|Firing since/)
    expect(monitorText({ ...failed.doc, monitor: said }, [], seen, null)).toMatch(/^- Firing since \d\d:\d\d, /m)
    expect((['firing', 'pending'] as const).flatMap((state) => [true, false].map((noData) => alertState({ state, noData }, true)))).toEqual(['Had no data and was firing, since ', 'Was firing, since ', 'Was pending, since ', 'Was pending, since '])
    expect(roomForNotified(said, NOW)).toBeNull() // what it says now is what it will say
    hook('delivery=ok')
    const well = (await listMonitors(c, 'all')).monitors.find((m) => m.id === id)!
    expect(tellingWords(well, telling(well, null), NOW).map(plain)).toEqual([expect.stringMatching(/^Notified checkout-oncall \(Slack #checkout-oncall\) at \d\d:\d\d; repeats at \d\d:\d\d\.$/)])
  })

  it('a place nothing can arrive at is said with the mark, in the API\'s words, also while nothing fires; nothing is said while the API says nothing', async () => {
    const api = mock()
    const c = client(api)
    const read = async (name: string) => getMonitor(c, (await listMonitors(c, 'all')).monitors.find((m) => m.name === name)!.id)
    const said = (d: Awaited<ReturnType<typeof read>>) => tellingWords(d.monitor, telling(d.monitor, d.history.entries), NOW).map((w) => `${w.mark && `[${w.mark}] `}${plain(w)}`)
    api.handle('GET', '/__mock/monitors?problem=nobody%20listens%20there')
    expect((await read('Checkout 5xx ratio')).monitor.notifies[0]!.integrations[0]!.problem).toBeNull() // today's ruler has no such field
    api.handle('GET', '/__mock/monitors?d112=1')
    const words = '[warn] checkout-oncall (Slack #checkout-oncall): nobody listens there.'
    expect(said(await read('Checkout 5xx ratio'))).toEqual([words, expect.stringMatching(/^Notified checkout-oncall/)])
    const quiet = await read('Checkout pod memory')
    expect(quiet.monitor.state).toBe('ok')
    // Not also "Notifies …": nothing arrives there.
    expect(said(quiet)).toEqual([expect.stringMatching(/^\[warn\] .*: nobody listens there\.$/)])
    expect(monitorText(quiet, [], NOW, null).split('\n')[1]).toMatch(/: nobody listens there\.$/)
    // One of two places: the other one is still told.
    const two = { ...quiet.monitor, notifies: [{ name: 'team', integrations: [{ kind: 'slack', channel: '#team', problem: null }, { kind: 'webhook', channel: null, problem: 'nobody listens there.' }] }] }
    expect(tellingWords(two, telling(two, []), NOW).map(plain)).toEqual(['team (a webhook): nobody listens there.', 'Notifies team (Slack #team, a webhook).'])
  })

  it('a label that is too long for the patterns of the settings is named, before who is told (D142)', async () => {
    const api = mock()
    const c = client(api)
    const read = async (name: string) => getMonitor(c, (await listMonitors(c, 'all')).monitors.find((m) => m.name === name)!.id)
    expect((await read('Checkout pod memory')).monitor.notifiesNotAsked).toEqual([]) // an earlier ruler has no such field
    api.handle('GET', '/__mock/monitors?long=http_route')
    const line = ' The label http_route is too long (1,204 characters) to compare with the 120 patterns in the notification settings. Shorten the label, or use fewer patterns for it.'
    const quiet = await read('Checkout pod memory')
    const words = (text: string, why: string) => ({ mark: 'warn', parts: [{ text, strong: true }, { text: why }] })
    expect(leftOutWords(quiet.monitor)).toEqual(words('Somebody may not be told when this fires.', line))
    // A deleted one fires no more.
    expect(leftOutWords(quiet.monitor, true)).toBeNull()
    expect(monitorText(quiet, [], NOW, null).split('\n')[1]).toBe(`Somebody may not be told when this fires.${line}`)
    const firing = (await read('Checkout 5xx ratio')).monitor
    for (const gone of [false, true]) expect(leftOutWords(firing, gone)).toEqual(words('Somebody may not have been told.', line))
    const two = { ...firing, notifiesNotAsked: [...firing.notifiesNotAsked, { label: 'pod', characters: 9, expressions: 1 }] }
    expect(leftOutWords(two)).toEqual(words('Somebody may not have been told.', `${line} The label pod is too long (9 characters) to compare with the pattern in the notification settings. Shorten the label, or use a simpler pattern for it.`))
    expect(leftOutWords({ ...firing, notifiesNotAsked: [] })).toBeNull()
  })

  it('each destination speaks for itself: one that failed is not made good by another, a later delivery makes it good, and another firing\'s notifications say nothing of this one', async () => {
    const c = client()
    const m = (await listMonitors(c, 'all')).monitors.find((x) => x.name === 'Checkout 5xx ratio')!
    const since = m.alerts[0]!.firingSince!
    const fp = [m.alerts[0]!.fingerprint]
    const entry = (at: number, over: Partial<TimelineEntry>): TimelineEntry => ({ at, source: 'notifier', kind: 'notified', receiver: 'pager', integration: 'webhook[0]', channel: null, status: 'firing', repeat: false, fingerprints: fp, deliveredAt: null, failed: null, ...over })
    const t = (...entries: TimelineEntry[]) => telling(m, entries)
    const slack = { receiver: 'team', integration: 'slack[1]', channel: '#team' }
    expect(t(entry(since + 1000, { failed: 'HTTP 405' }), entry(since + 1000, { ...slack, deliveredAt: since + 1500 }))).toMatchObject({ failed: { to: 'pager (a webhook)', reason: 'HTTP 405', more: 0 }, arrived: { to: 'team (Slack #team)', at: since + 1500 }, waiting: null })
    expect(t(entry(since + 1000, { failed: 'HTTP 405' }), entry(since + 2000, { ...slack, failed: 'timeout' }))).toMatchObject({ failed: { to: 'team (Slack #team)', reason: 'timeout', more: 1 }, arrived: null })
    // The repeat arrived: the failure before it is history. The other way round both are said.
    expect(t(entry(since + 1000, { failed: 'HTTP 502' }), entry(since + 9000, { repeat: true, deliveredAt: since + 9100 }))).toMatchObject({ failed: null, arrived: { at: since + 9100 } })
    expect(t(entry(since + 1000, { deliveredAt: since + 1100 }), entry(since + 9000, { repeat: true, failed: 'HTTP 502' }))).toMatchObject({ failed: { at: since + 9000, reason: 'HTTP 502' }, arrived: { at: since + 1100 } })
    // Before this firing, of another alert, or that the last one resolved: not about it.
    expect(t(entry(since - 1, { deliveredAt: since }), entry(since + 1, { fingerprints: ['another'], failed: 'x' }), entry(since + 2, { status: 'resolved', failed: 'x' }))).toEqual({ arrived: null, failed: null, waiting: null })
    expect(telling({ ...m, alerts: [{ ...m.alerts[0]!, state: 'pending' }] }, [entry(since + 1000, { failed: 'x' })])).toEqual({ arrived: null, failed: null, waiting: null })
  })

  it('why a notification did not arrive is said for somebody who does not know the codes', () => {
    expect(reasonWords('HTTP 405')).toBe('the receiver refused it (HTTP 405)')
    expect(reasonWords('HTTP 503')).toBe('the receiver failed (HTTP 503)')
    expect(reasonWords('HTTP 301: the receiver points to another address')).toBe('the receiver points to another address (HTTP 301)')
    expect(reasonWords('timeout')).toBe('timeout')
  })

  it('a monitor that cannot be read is said as it was at the last reading, and nothing is counted past it', async () => {
    const c = client()
    const list = (await listMonitors(c, 'all')).monitors
    const at = (ms: number) => when(ms, NOW)
    const firing = list.find((m) => m.name === 'Checkout 5xx ratio')!
    const since = firing.firingSince!
    const seen = since + 37 * 60_000
    const say = (m: Monitor, later: number, seenAt: number | null = seen) => plain(stateWords(m, seen + later, true, seenAt))
    // However long ago that was.
    for (const later of [1000, 20 * 60_000, 3_600_000]) expect(say(firing, later)).toBe(`Was firing at ${at(seen)}, since ${at(since)} (37 min)`)
    expect(say(firing, 0, null)).toBe(`Firing since ${at(since)} (37 min)`)
    expect(stateWords(firing, NOW, true, seen).mark).toBe('critical')
    // Every state: none of them is said of now.
    const states: Monitor['state'][] = ['firing', 'no_data', 'pending', 'error', 'ok', 'warming', 'unknown']
    for (const state of states) expect(say({ ...firing, state }, 3_600_000), state).toMatch(new RegExp(`^(Was|Had|Could not) .*at ${at(seen)}`))
    for (const state of states) expect(say({ ...firing, state }, 3_600_000), state).not.toMatch(/Fires|1 h/)
    // The text form is the same page.
    const doc = await getMonitor(c, firing.id)
    expect(monitorText(doc, [], seen + 3_600_000, null, seen).split('\n')[0]).toBe(`${firing.name}. Was firing at ${at(seen)}, since ${at(since)} (37 min).`)
    // Of a deleted one nothing is to come: it is not told again, and nobody is asked to do anything about it.
    const gone = plain(tellingWords(doc.monitor, telling(doc.monitor, doc.history.entries), NOW, true)[0]!)
    expect(gone).toMatch(/^Notified checkout-oncall \(Slack #checkout-oncall\) at \d\d:\d\d\.$/)
    expect(monitorText(doc, [], NOW, null, seen, true)).not.toMatch(/repeats at/)
    expect(tellingWords({ ...doc.monitor, alerts: [] }, telling({ ...doc.monitor, alerts: [] }, []), NOW, true)).toEqual([])
  })

  it('what was to come goes when its time has come and nothing has been read: a forecast, a repeat, a silence', async () => {
    const list = (await listMonitors(client(), 'all')).monitors
    const pending = list.find((m) => m.state === 'pending')!
    const fires = pending.alerts[0]!.firesAt!
    expect(plain(stateWords(pending, fires - 1000))).toMatch(/^Pending since \d\d:\d\d\. Fires at \d\d:\d\d if it holds$/)
    expect(plain(stateWords(pending, fires))).toMatch(/^Pending since \d\d:\d\d$/)
    const firing = list.find((m) => m.name === 'Checkout 5xx ratio')!
    const repeats = firing.alerts[0]!.nextRepeatAt!
    const told = (nowMs: number) => plain(tellingWords(firing, { arrived: { to: 'x', at: NOW }, failed: null, waiting: null }, nowMs)[0]!)
    expect(told(repeats - 1)).toMatch(/; repeats at/)
    expect(told(repeats)).not.toMatch(/repeats/)
    const until = NOW + 600_000
    const silenced = { ...firing, silencedUntil: until, alerts: firing.alerts.map((a) => ({ ...a, silencedUntil: until })) }
    expect(withoutEnded(silenced, until - 1)).toBe(silenced)
    const open = withoutEnded(silenced, until)
    expect([open.silencedUntil, open.alerts[0]!.silencedUntil, stateWords(open, until).mark]).toEqual([null, null, 'critical'])
    // The list is drawn again at the first of these moments.
    expect(nextTurn([pending, silenced], NOW)).toBe(Math.min(fires, until))
    expect(nextTurn([pending], fires)).toBeNull()
  })

  it('who may act: the key\'s scopes when the API has said them, and nobody is refused before the API has', () => {
    expect(mayAct(['read', 'monitors:read', 'monitors:ack'])).toBe(true)
    expect(mayAct(['read', 'monitors:read'])).toBe(false)
    expect(mayAct([])).toBe(false)
    expect(mayAct(null)).toBe(null)
  })

  it('an undo is open only for its own monitor and only before the API\'s undoUntil, by the API\'s clock', () => {
    const u = { monitor: 'mon_a', token: 't', undoUntil: 1_060_000, until: 4_600_000, skewMs: 5_000 }
    // This tab's clock is 5 s behind the API's.
    expect(undoOpen(u, 'mon_a', 1_054_999)).toBe(true)
    expect(undoOpen(u, 'mon_a', 1_055_000)).toBe(false)
    expect(undoOpen(u, 'mon_b', 1_000_000)).toBe(false)
    expect(undoOpen(null, 'mon_a', 0)).toBe(false)
  })

  it('a read that started before a write began or ended is not painted; the read after it is', () => {
    const g = new ReadGuard()
    const before = g.stamp()
    g.bump() // the write starts
    const during = g.stamp()
    g.bump() // the write is answered
    const after = g.stamp()
    expect([g.current(before), g.current(during), g.current(after)]).toEqual([false, false, true])
  })

  it('the address: an id the API could have given, a filter (attention is the default and left out), a range', () => {
    expect(parseMonitorsSearch({ id: 'mon_0123456789abcdef', filter: 'all', from: 'now-6h', to: 'now' })).toEqual({ id: 'mon_0123456789abcdef', filter: 'all', from: 'now-6h', to: 'now' })
    expect(parseMonitorsSearch({ id: '../x', filter: 'attention', from: 'yesterday' })).toEqual({})
  })

  it('a monitor\'s values carry its unit (M-M2): the condition\'s, else the message template\'s, else a share from the query, else Explore\'s guess', () => {
    const base = { condition: { op: '>', threshold: 0.02 }, message: '', query: null, expr: 'up' } as const
    const ratio = 'sum(rate(http_requests_total{service="checkout",status="500"}[5m])) / sum(rate(http_requests_total{service="checkout"}[5m]))'
    expect(isShare(ratio)).toBe(true)
    expect(isShare('sum(rate(a_total[5m])) / sum(rate(b_total[5m]))')).toBe(false)
    expect(isShare('sum(rate(http_requests_total{route="/a/b"}[5m]))')).toBe(false)
    expect(monitorUnit({ ...base, query: ratio })).toBe('percentunit')
    expect(monitorUnit({ ...base, message: 'Checkout is failing {{ $value | humanizePercentage }} of requests' })).toBe('percentunit')
    expect(monitorUnit({ ...base, condition: { op: '>', threshold: 0.25, unit: 's' } })).toBe('seconds')
    expect(monitorUnit({ ...base, query: 'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))' })).toBe('seconds')
    const m = { ...base, query: ratio, forMs: 300_000, thresholdText: '> 0.02 for 5m' }
    expect(valueWords(0.0837, m)).toBe('8.4%')
    expect(thresholdWords(m)).toBe('> 2% for 5 min')
    expect(thresholdWords(m, false)).toBe('> 2%')
    expect(unitValue(0.231, 'seconds')).toBe('231 ms')
    expect(unitValue(3 * 1024 ** 3, 'bytes')).toBe('3 GiB')
    expect(unitValue(0.0004, 'percentunit')).toBe('0.04%')
  })

  it('a unit the app does not know is written after the number as the condition names it, and numbers are written in full', () => {
    const queue = { condition: { op: '>', threshold: 1000, unit: 'messages' }, message: 'Queue is at {{ $value }}', query: 'queue_depth', expr: 'queue_depth', forMs: 300_000, thresholdText: '> 1000 for 5m' }
    expect(monitorUnit(queue)).toBe('messages')
    expect(thresholdWords(queue)).toBe('> 1,000 messages for 5 min')
    expect(valueWords(1234, queue)).toBe('1,234 messages')
    expect(valueWords(999_999, queue)).toBe('999,999 messages')
    expect(valueWords(0.0004, queue)).toBe('0.0004 messages')
    // With no unit at all, the number alone, and never in powers of ten.
    const plain_ = { ...queue, condition: { op: '>', threshold: 1000 } }
    expect(thresholdWords(plain_, false)).toBe('> 1,000')
    expect(valueWords(41_231, plain_)).toBe('41,231')
    // A threshold is not rounded: at 99.95% "100%" would be another condition.
    expect(thresholdWords({ ...queue, condition: { op: '<', threshold: 0.9995, unit: 'ratio' } }, false)).toBe('< 99.95%')
    // A division by zero is not "no value".
    expect(valueWords(Infinity, queue)).toBe('+Inf')
    expect(valueWords(null, queue)).toBe('no value')
  })

  it('the message row is the ruler\'s own rendering for the alert of the latest firing entry, never the app\'s filling under the ruler\'s name', () => {
    const template = 'Checkout is failing {{ $value | humanizePercentage }} of requests'
    const a = { alertname: 'Checkout 5xx ratio', service: 'checkout' }
    const b = { alertname: 'Checkout 5xx ratio', service: 'payments' }
    // The latest firing entry is b's; a is listed first, as firing[0] was.
    const fired = { at: NOW - 600_000, source: 'ruler' as const, kind: 'firing', labels: b, value: 0.0412, noData: false }
    const rendered = { alerts: [{ labels: a, annotations: { summary: 'Checkout is failing 9.876% of requests' }, state: 'firing' }, { labels: b, annotations: { summary: 'Checkout is failing 4.123% of requests' }, state: 'firing' }], lastEvaluationMs: NOW - 30_000 }
    expect(messageRow(template, fired, rendered, true)).toEqual({ kind: 'ruler', text: 'Checkout is failing 4.123% of requests', at: NOW - 30_000 })
    // No rendered text for that alert (resolved, or the ruler could not be read): filled in here, with the entry's value and labels, and said so.
    expect(messageRow(template, fired, { alerts: [rendered.alerts[0]!], lastEvaluationMs: NOW }, true)).toEqual({ kind: 'here', text: 'Checkout is failing 4.1% of requests', at: NOW - 600_000 })
    expect(messageRow('{{ $labels.service }} is failing', fired, null, true)).toEqual({ kind: 'here', text: 'payments is failing', at: NOW - 600_000 })
    expect(messageRow('{{ range $x }}', fired, null, true).kind).toBe('none')
    expect(messageRow(template, fired, undefined, true)).toEqual({ kind: 'none', text: 'Loading the message.' })
    expect(messageRow(template, undefined, rendered, true)).toEqual({ kind: 'none', text: 'Not sent: it has not fired.' })
    expect(messageRow(template, fired, rendered, false)).toEqual({ kind: 'none', text: 'Loading the history.' })
    expect(sameLabels(a, { ...a })).toBe(true)
    expect(sameLabels(a, { ...a, pod: 'x' })).toBe(false)
    expect(sameLabels({ ...a, pod: 'x' }, a)).toBe(false)
  })

  it('a message template filled in here, or the template it is (o2)', () => {
    expect(renderMessage('Checkout is failing {{ $value | humanizePercentage }} of requests', 0.0412, {})).toBe('Checkout is failing 4.1% of requests')
    expect(renderMessage('{{ $labels.service }} is slow: {{ $value | humanizeDuration }}', 0.4, { service: 'catalog' })).toBe('catalog is slow: 400 ms')
    expect(renderMessage('{{ range $x }}', 1, {})).toBeNull()
  })
})

