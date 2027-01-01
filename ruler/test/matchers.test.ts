/**
 * The regular expressions in the notifier's matchers: routes, inhibition rules, silences.
 *
 * Properties held here:
 *   - they mean what they mean in Prometheus (contracts/regex.ts), and what is refused there is refused
 *     when a config or a silence is saved, with its place;
 *   - what is saved means the same to the release before, and what is stored is read with all of Go's
 *     syntax;
 *   - one an earlier release accepted takes nothing with it: nobody knows whether its matcher holds,
 *     `=~` or `!~`, so its route is taken, with one group for all alerts, and the search for others goes
 *     on, its silence or inhibition does nothing, and whoever reads the config or the silences is told;
 *   - what expressions may cost for one alert is known before any is asked, and follows from its labels
 *     and the config: a label that does not fit has no answer, and no route is taken by it, but an alert
 *     that would come to nobody for that still comes to somebody;
 *   - no alert, and nothing that was asked before, changes the answers for another;
 *   - a config or a silence that is too large is refused before its expressions are read.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate, Silence, SilenceInput, ValidationError } from '../contracts-proposal/rules.v2'
import { compileConfig, compileSilenceMatchers, configProblems, groupKey, groupLabels, holdAll, inhibitedBy, inhibitors, matchRoutes, MAX_MATCHER_CHARS, MAX_MATCHERS, mayTakeOthers, validateSilence, type CompiledConfig } from '../src/amconfig'
import { Expression } from '../../contracts/regex'
import { bytesOf, MAX_ALERT_COST, MAX_NAMES, MAX_STATES, MAX_TABLES_BYTES, Patterns, unasked } from '../src/matching'
import { Silencing, type Stored } from '../src/silencing'
import { fingerprint } from '../src/util'
import { ALL_SCOPES, apiKey, call } from './api'
import { T0, tenantWorld, world } from './harness'
import { MIN, newTenant, notifierStub, ok, runNotifierUntil } from './helpers'

beforeEach(() => {
  world.now = T0
})

const receivers = ['ops', 'db', 'web'].map((name) => ({ name, webhook_configs: [{ url: `https://hooks.example.com/${name}` }] }))
const route = (routes: object[]) => ({ receiver: 'ops', group_by: ['alertname'], group_wait: '0s', group_interval: '1m', repeat_interval: '4h', routes })
const firing = (labels: Record<string, string>): AlertUpdate => ({
  fingerprint: fingerprint(labels), labels, annotations: {}, status: 'firing', startsAt: T0, endsAt: null, at: T0, value: 1,
  generator: { group: 'g', rule: labels.alertname as string, monitor: 'm_1' }, expiresAt: null,
})
type Body = { status: string; alerts: { labels: Record<string, string> }[] }
const silence = (...matchers: SilenceInput['matchers']): SilenceInput => ({ matchers, startsAt: T0, endsAt: T0 + 600 * MIN, createdBy: 'me', comment: 'c' })
const re = (name: string, value: string, isEqual = true) => ({ name, value, isRegex: true, isEqual })

/** What an earlier release accepted and this one cannot use. */
const LOOK = 'db-(?!test).*'

describe('a matcher that is being saved', () => {
  const errorsOf = (config: unknown): [string, string][] => {
    const c = compileConfig(config)
    return c.ok ? [] : c.errors.map((e) => [e.path, e.message])
  }

  it('is refused with its place when its expression is not one of Prometheus\'s', () => {
    const config = {
      receivers,
      route: route([{ match_re: { team: LOOK } }, { matchers: ['team=~"(a)\\\\1"', 'team=~"a|b"'] }, { matchers: [`team=~"${'a'.repeat(1025)}"`] }]),
      inhibit_rules: [{ source_match_re: { a: '[' }, target_matchers: ['b!~"a**"'] }],
    }
    expect(errorsOf(config)).toEqual([
      ['route.routes[0].match_re.team', 'invalid regex: look-around ("(?!") is not supported, as in Prometheus'],
      ['route.routes[1].matchers[0]', 'invalid regex: a backreference ("\\\\1") is not supported, as in Prometheus'],
      ['route.routes[2].matchers[0]', 'invalid regex: it is longer than 1024 characters'],
      ['inhibit_rules[0].source_match_re.a', 'invalid regex: there is a "[" without its "]"'],
      ['inhibit_rules[0].target_matchers[0]', expect.stringContaining('repeats a repetition')],
    ])
    expect(validateSilence(silence(re('team', LOOK)), T0).map((e) => [e.path, e.message])).toEqual([['matchers[0].value', 'invalid regex: look-around ("(?!") is not supported, as in Prometheus']])
  })

  it('is refused when the states of all that have no table are too large together', () => {
    // 3,992 states each, and a table that would be far too large.
    const big = (n: number) => ({ receivers, route: route(Array.from({ length: n }, (_, i) => ({ match_re: { team: `.*${i % 10}${(i / 10) | 0}.{0,1000}.{0,989}y` } }))) })
    const { states } = new Expression('.*00.{0,1000}.{0,989}y')
    const room = Math.floor(MAX_STATES / (states + 5))
    expect([states, room]).toEqual([3984, 50])
    expect(errorsOf(big(room))).toEqual([])
    expect(errorsOf(big(room + 1))).toEqual([[`route.routes[${room}].match_re.team`, 'the regular expressions of the config are too large together']])
  })

  it('names only so many Unicode categories, one that is used twice counted once', () => {
    const NAMES = ['L', 'Lu', 'Ll', 'N', 'Nd', 'P', 'S', 'Z', 'M']
    const c = (names: string[]) => compileConfig({ receivers, route: route(names.map((n) => ({ match_re: { team: `[\\p{${n}}-]+` } }))) }, null, true)
    const problems = (names: string[]) => { const r = c(names); return r.ok && configProblems(r.config).map((p) => p.path) }
    expect(MAX_NAMES).toBe(8)
    expect(problems([...NAMES.slice(0, 8), 'L', 'Lu'])).toEqual([])
    expect(problems(NAMES)).toEqual(['route.routes[8].match_re.team'])
  })

  it('is refused before anything is read when there are too many matchers, or they are too long, and the list of what is wrong has an end', () => {
    const lists = (n: number, of: (i: number) => string) => ({ receivers, route: route([{ matchers: Array.from({ length: n }, (_, i) => of(i)) }]) })
    expect(errorsOf(lists(MAX_MATCHERS, () => 'a="b"'))).toEqual([])
    expect(errorsOf(lists(MAX_MATCHERS + 1, () => 'a=~"["'))).toEqual([['', `the config has ${MAX_MATCHERS + 1} matchers; the limit is ${MAX_MATCHERS}`]])
    const split = { receivers, route: route([{ match: { a: 'b' } }, { routes: [{ match_re: Object.fromEntries(Array.from({ length: MAX_MATCHERS - 1 }, (_, i) => [`a${i}`, 'b'])) }] }]), inhibit_rules: [{ source_match: { a: 'b' }, target_match: { a: 'c' } }] }
    expect(errorsOf(split)).toEqual([['', `the config has ${MAX_MATCHERS + 2} matchers; the limit is ${MAX_MATCHERS}`]])
    expect(errorsOf(lists(300, () => `a=~"${'x'.repeat(1000)}("`))).toEqual([['', `the names and values of the matchers are ${300 * 1006} characters together; the limit is ${MAX_MATCHER_CHARS}`]])
    // One that was stored is used as it is.
    expect(compileConfig(lists(MAX_MATCHERS + 1, () => 'a="b"'), null, true).ok).toBe(true)
    const many = errorsOf(lists(200, () => 'a=~"["'))
    expect([many.length, many.at(-1)]).toEqual([51, ['', 'and perhaps more: the rest was not read']])
    const unknown = compileConfig({ receivers, route: { ...route([]), ...Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`x${i}`, 1])) } })
    expect(!unknown.ok && [unknown.errors.length, unknown.errors.at(-1)!.message]).toEqual([51, 'and 20 more'])
  })

  it('is refused for now when only Go has its syntax, in a config and in a silence; a stored one is read', () => {
    const GO: [string, string, string, string][] = [
      ['(?i)prod', '(?i)', '[aA]', 'PROD'], ['(?s).*', '(?s)', 'newline', 'a'], ['(?-s:.)', '(?-s:', '"[^\\n]"', 'a'], ['(?U)a+', '(?U)', 'without it', 'a'], ['(?P<n>a)b', '(?P<n>', 'Leave out the name', 'ab'],
      ['\\Q(\\E', '\\Q', 'backslash', '('], ['[]a]', '[]', 'backslash', ']'],
      // The release before would load these and take them for something else.
      ['[[:alpha:]]', '[:alpha:]', '[a-zA-Z]', 'z'], ['\\pL', '\\pL', '[a-zA-Z]', 'z'], ['x\\P{Lu}', '\\P{Lu}', '[a-zA-Z]', 'xz'], ['\\Aab', '\\A', 'Leave it out', 'ab'], ['ab\\z', '\\z', 'Leave it out', 'ab'],
      ['\\a', '\\a', '\\x07', '\x07'], ['\\x{61}', '\\x{61}', '\\x07', 'a'],
      // And these mean the same there.
      ['(?:a|b)', '', '', 'a'], ['\\s', '', '', ' '], ['[\\w.-]+', '', '', 'a-b'], ['\\x61', '', '', 'a'],
    ]
    const SAME = GO.findIndex(([p]) => p === '(?:a|b)')
    for (const [i, [p, form, fix, value]] of GO.entries()) {
      const config = { receivers, route: route([{ match_re: { l: p } }]) }
      const c = compileConfig(config)
      const s = validateSilence(silence(re('l', p)), T0)
      expect([p, c.ok, s.length]).toEqual([p, i >= SAME, i >= SAME ? 0 : 1])
      if (c.ok) new RegExp(`^(?:${p})$`, 's')
      else {
        expect([c.errors.map((e) => e.path), c.errors[0]!.message, s[0]!.message]).toEqual([['route.routes[0].match_re.l'], `viz does not take this form yet${form && `: ${form}`}`, c.errors[0]!.message])
        expect(c.errors[0]!.fix).toContain(fix)
      }
      const read = compileConfig(config, null, true)
      expect([p, read.ok && configProblems(read.config), read.ok && matchRoutes(read.config.root, { l: value })[0] !== read.config.root]).toEqual([p, [], true])
      expect([p, holdAll(compileSilenceMatchers([re('l', p)]), { l: value })]).toEqual([p, 'yes'])
    }
  })

  it('reads nothing more once there is no room', () => {
    const room = new Patterns('too large')
    const big = (c: string) => `.*${c}.{0,1000}.{0,990}y`
    const many = Array.from({ length: 60 }, (_, i) => room.pattern('l', big(String.fromCharCode(0x100 + i))))
    expect([many[0]!.problem, many.at(-1)!.problem, room.full]).toEqual([null, 'too large', true])
    // Neither one that would fit nor one that is wrong.
    expect([room.pattern('l', 'c').problem, room.pattern('l', '[').problem]).toEqual(['too large', 'too large'])
    expect(room.pattern('l', big('\u0100')).problem).toBeNull()
  })

  it('reads the text of a matcher with blanks around its parts, and no value over two lines', () => {
    const read = (text: string) => {
      const c = compileConfig({ receivers, route: route([{ matchers: [text] }]) })
      return c.ok ? c.config.root.routes.at(-1)!.matchers.map((m) => [m.name, m.equal, m.re !== null, m.value]) : c.errors.map((e) => e.message)
    }
    expect(read('  team =~ "a|b"  ')).toEqual([['team', true, true, 'a|b']])
    expect(read('team!=a  b ')).toEqual([['team', false, false, 'a  b']])
    expect(read('team=')).toEqual([['team', true, false, '']])
    expect(read('team="a\nb"')).toEqual(['not a matcher'])
    expect(read(`team=a${' '.repeat(100)}b`)).toHaveLength(1)
  })
})

describe('what an expression means', () => {
  it('is what it means in Prometheus, also where a JavaScript expression meant something else', () => {
    const hit = (pattern: string, value: string) => holdAll(compileSilenceMatchers([re('l', pattern)]), { l: value }) === 'yes'
    // What people write means the same.
    for (const [pattern, yes, no] of [
      ['web-.*', 'web-1', 'aweb-1'], ['api|web', 'api', 'apiweb'], ['.+', 'x', ''], ['5\\d\\d', '503', '50'], ['[a-z0-9-]+\\.example\\.com', 'a-1.example.com', 'a.example_com'],
      ['(prod|staging)-(eu|us)-\\w+', 'prod-eu-x1', 'dev-eu-x1'], ['node[0-9]{1,3}', 'node12', 'node1234'], ['.*', 'two\nlines', null], ['\\/var\\/.*', '/var/log', 'var'],
    ] as [string, string, string | null][]) {
      expect([pattern, hit(pattern, yes), no !== null && hit(pattern, no)]).toEqual([pattern, true, false])
    }
    // These meant something else, or nothing.
    expect([hit('\\s', '\u00a0'), hit('\\s', '\v'), hit('\\s', ' ')]).toEqual([false, false, true])
    expect([hit('[[:digit:]]+', '12'), hit('\\pL+', 'né'), hit('\\Qa.b\\E', 'a.b'), hit('\\Aab\\z', 'ab')]).toEqual([true, true, true, true])
    expect([hit('(?i)prod', 'PROD'), hit('(?i:p)rod', 'Prod'), hit('(?i:p)rod', 'PROD')]).toEqual([true, true, false])
    expect(hit('.', '😀')).toBe(true)
    expect(hit('[]a]', ']')).toBe(true)
  })
})

describe('a matcher that an earlier release stored and this one cannot use', () => {
  const OLD = {
    receivers,
    route: route([{ matchers: [`host=~"${LOOK}"`], receiver: 'db' }, { matchers: [`host!~"${LOOK}"`, 'team="x"'], receiver: 'db' }, { match_re: { host: 'web-.*' }, receiver: 'web' }]),
    inhibit_rules: [{ source_match_re: { alertname: LOOK }, target_match: { team: 'x' } }, { source_matchers: [`alertname!~"${LOOK}"`], target_match: { team: 'x' } }, { source_match: { alertname: 'Root' }, target_match: { team: 'y' } }],
  }

  it('has no answer, whether it says =~ or !~: its route is taken and the search goes on, its inhibition does nothing, and everything beside it holds as before', () => {
    const c = compileConfig(OLD, null, true)
    if (!c.ok) throw new Error(JSON.stringify(c.errors))
    const to = (labels: Record<string, string>) => matchRoutes(c.config.root, labels).map((r) => r.receiver)
    // Nobody knows whether the first one is right, so the one above them is told too.
    expect(to({ host: 'db-1' })).toEqual(['db', 'ops'])
    expect(to({ host: 'other', team: 'x' })).toEqual(['db', 'db', 'ops'])
    // The last one says yes, and no one after it is asked.
    expect(to({ host: 'web-1' })).toEqual(['db', 'web'])
    const by = (source: string, team: string) => inhibitedBy(c.config.inhibit, { alertname: 'T', team }, [{ fingerprint: 's', labels: { alertname: source } }])
    expect([by('db-1', 'x'), by('other', 'x'), by('Root', 'y')]).toEqual([null, null, 's'])
    const then = (path: string) => (path.startsWith('inhibit') ? 'the rule inhibits nothing by it' : 'if the others of its route hold, the receiver is told, in one group for all alerts, and the search for other routes goes on')
    expect(configProblems(c.config)).toEqual(['route.routes[0].matchers[0]', 'route.routes[1].matchers[0]', 'inhibit_rules[0].source_match_re.alertname', 'inhibit_rules[1].source_matchers[0]'].map((path) => ({
      path, message: `invalid regex: look-around ("(?!") is not supported, as in Prometheus. For every alert viz cannot say whether the matcher holds: ${then(path)}`, fix: expect.stringContaining('RE2'),
    })))
  })

  it('takes an alert at least to the routes it would take with an answer, whatever that were', () => {
    let x = 7
    const chance = (n: number) => ((x = (x * 1103515245 + 12345) & 0x7fffffff) >> 8) % n
    const all = Array.from({ length: 64 }, (_, i) => ({ name: `r${i}`, webhook_configs: [] }))
    interface Shape { receiver: string; goesOn: boolean; says: string[]; routes: Shape[] }
    let trees = 0
    for (let n = 0; n < 5000; n++) {
      let [routes, unknown] = [0, 0]
      // Each matcher says yes, no, or nothing. Those that say nothing have a number, to be given either answer below.
      const tree = (depth: number): Shape => ({
        receiver: `r${routes++}`, goesOn: chance(3) === 0,
        says: Array.from({ length: depth === 0 ? 0 : 1 + chance(2) }, () => ['yes', 'yes', 'no', `?${unknown++}`][chance(4)] as string),
        routes: depth === 3 ? [] : Array.from({ length: chance(4) }, () => tree(depth + 1)),
      })
      const shape = tree(0)
      if (unknown === 0 || unknown > 4 || routes > 64) continue
      trees++
      const taken = (answer: (i: number) => 'yes' | 'no' | 'none'): string[] => {
        const filled = (r: Shape): object => ({
          receiver: r.receiver, continue: r.goesOn, routes: r.routes.map(filled),
          matchers: r.says.map((s) => ({ yes: 'l=~".*"', no: 'l!~".*"', none: `l=~"${LOOK}"` })[s.startsWith('?') ? answer(Number(s.slice(1))) : (s as 'yes' | 'no')]),
        })
        const c = compileConfig({ receivers: all, route: filled(shape) }, null, true)
        if (!c.ok) throw new Error(JSON.stringify(c.errors))
        return matchRoutes(c.config.root, { l: 'v' }).map((r) => r.receiver)
      }
      const most = taken(() => 'none')
      expect(new Set(most).size).toBe(most.length)
      for (let bits = 0; bits < 1 << unknown; bits++) {
        const missing = taken((i) => ((bits >> i) & 1 ? 'yes' : 'no')).filter((r) => !most.includes(r))
        expect([shape, missing]).toEqual([shape, []])
      }
    }
    expect(trees).toBeGreaterThan(200)
  })

  it('an inhibition of which nobody knows whether the alert is on its other side too inhibits nothing it should not', () => {
    const by = (source: string, target: string, labels: object) => {
      const c = compileConfig({ receivers, route: route([]), inhibit_rules: [{ source_matchers: [source], target_matchers: [target] }] }, null, true)
      return c.ok && inhibitedBy(c.config.inhibit, labels as Record<string, string>, [{ fingerprint: 's', labels: { a: 'x', b: 'y' } }])
    }
    expect(by('a="x"', 'b="z"', { b: 'z' })).toBe('s')
    // Both sides hold for both alerts: then neither inhibits the other, nor itself.
    expect(by('a="x"', 'b="y"', { a: 'x', b: 'y' })).toBe(null)
    // The same where one of them has no answer.
    expect(by('a="x"', `b=~"${LOOK}"`, { b: 'z' })).toBe(null)
    expect(by(`a=~"${LOOK}"`, 'b="y"', { a: 'x', b: 'y' })).toBe(null)
  })

  it('does not matter beside one that says no, wherever it stands', () => {
    for (const matchers of [[`a=~"${LOOK}"`, 'b=~"y.*"'], ['b=~"y.*"', `a=~"${LOOK}"`], [`a=~"${LOOK}"`, 'b="y"']]) {
      const c = compileConfig({ receivers, route: route([{ matchers, receiver: 'db' }]) }, null, true)
      expect(c.ok && ['x', 'y'].map((b) => matchRoutes(c.config.root, { a: 'x', b }).map((r) => r.receiver))).toEqual([['ops'], ['db', 'ops']])
    }
  })

  it('of a label that is known, nobody says that the routes depend on it', () => {
    const c = compileConfig({ receivers, route: route([{ matchers: [`host=~"${LOOK}"`], receiver: 'db' }, { matchers: ['zone="a"'], receiver: 'web' }]) }, null, true)
    expect(c.ok && [{ host: 'x' }, { host: 'x', zone: 'a' }, { zone: 'a' }].map((l) => mayTakeOthers(c.config.root, l as unknown as Record<string, string>))).toEqual([true, false, true])
  })

  it('may be the watchdog\'s route: who was named for it goes on hearing', () => {
    const c = compileConfig({ receivers, route: route([{ matchers: ['alertname=~"(?=)DeadMansSwitch"'] }, { matchers: ['alertname!~"(?=)x"'] }, { matchers: ['alertname=~"Dead.*"'] }, { matchers: ['alertname=~".*"'] }]) }, null, true)
    expect(c.ok && c.config.root.routes.slice(-4).map((r) => r.watchdog)).toEqual([true, false, true, false])
  })

  it('a receiver that heard of an alert before the release hears that it is over after it', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    // What the earlier release has stored: the same config, groups and messages, with its expression in the place of this one.
    const THEN = 'db-XX-.*'
    ok(await stub.setConfig(tenant, { receivers, route: route([{ matchers: [`host=~"${THEN}"`], receiver: 'db' }]) }))
    const a = firing({ alertname: 'A', host: 'db-XX-1' })
    ok(await stub.ingest(tenant, `${tenant}/0`, [a]))
    await runNotifierUntil(stub, tenant, T0 + 2 * MIN)
    const heard = () => tenantWorld(tenant).received.map((r) => [r.url, (r.body as Body).status])
    expect(heard()).toEqual([['https://hooks.example.com/db', 'firing']])
    await runInDurableObject(stub, (_i, st) => {
      st.storage.sql.exec(`UPDATE meta SET v = replace(v, ?, ?)`, THEN, LOOK)
      st.storage.sql.exec(`UPDATE agg_group SET gkey = replace(gkey, ?, ?), body = replace(body, ?, ?)`, THEN, LOOK, THEN, LOOK)
      st.storage.sql.exec(`UPDATE outbox SET gkey = replace(gkey, ?, ?)`, THEN, LOOK)
      expect(st.storage.sql.exec(`SELECT 1 FROM agg_group WHERE gkey LIKE '%test%'`).toArray()).toHaveLength(1)
    })
    await evictDurableObject(stub)
    world.now = T0 + 3 * MIN
    ok(await stub.ingest(tenant, `${tenant}/0`, [{ ...a, status: 'resolved', endsAt: world.now, at: world.now }]))
    await runNotifierUntil(stub, tenant, T0 + 6 * MIN)
    expect(heard()).toEqual([['https://hooks.example.com/db', 'firing'], ['https://hooks.example.com/db', 'resolved']])
  })

  it('does not keep the notifier from its work: whoever may be meant is told, the reads say what is wrong, and the config is refused when it is saved again', async () => {
    const tenant = newTenant('match')
    const key = await apiKey(tenant, ALL_SCOPES)
    const stub = notifierStub(tenant)
    ok(await stub.health(tenant))
    const mute = { input: silence(re('alertname', LOOK)), updatedAt: T0 }
    const fine = { input: silence(re('alertname', 'Quiet.*')), updatedAt: T0 }
    await runInDurableObject(stub, (_i, st) => {
      st.storage.sql.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'config', ?)`, tenant, JSON.stringify(OLD))
      for (const [id, s] of [['old', mute], ['fine', fine]] as const) st.storage.sql.exec(`INSERT INTO silence (tenant, id, body) VALUES (?, ?, ?)`, tenant, id, JSON.stringify(s))
    })
    await evictDurableObject(stub)
    ok(await stub.ingest(tenant, `${tenant}/0`, [firing({ alertname: 'db-1', host: 'db-1' }), firing({ alertname: 'Quiet1', host: 'web-1' }), firing({ alertname: 'Loud', host: 'web-1' })]))
    await runNotifierUntil(stub, tenant, T0 + 5 * MIN)
    expect(tenantWorld(tenant).received.map((r) => r.url).sort()).toEqual(['db', 'ops', 'web'].map((r) => `https://hooks.example.com/${r}`))

    const read = (await call(key.auth, 'GET', '/api/v1/monitors/notifier')).json as { problems: ValidationError[]; config: unknown }
    expect(read.problems.map((p) => p.path)).toEqual(['route.routes[0].matchers[0]', 'route.routes[1].matchers[0]', 'inhibit_rules[0].source_match_re.alertname', 'inhibit_rules[1].source_matchers[0]'])
    const { silences } = (await call(key.auth, 'GET', '/api/v1/monitors/silences')).json as { silences: Silence[] }
    expect(Object.fromEntries(silences.map((s) => [s.id, s.problem]))).toEqual({
      old: 'alertname=~"db-(?!test).*": invalid regex: look-around ("(?!") is not supported, as in Prometheus. For every alert viz cannot say whether the matcher holds: the silence does not mute it', fine: null,
    })
    const put = await call(key.auth, 'PUT', '/api/v1/monitors/notifier', read.config)
    expect([put.status, put.json.problems.map((p: ValidationError) => p.path)]).toEqual([422, read.problems.map((p) => p.path)])
    const good = await call(key.auth, 'PUT', '/api/v1/monitors/notifier', { receivers, route: route([]) })
    expect(good.status).toBe(200)
    expect((await call(key.auth, 'GET', '/api/v1/monitors/notifier')).json.problems).toEqual([])
  })
})

describe('a route with an expression that cannot be read has one group', () => {
  const compiled = (routes: object[]): CompiledConfig => {
    const c = compileConfig({ receivers, route: route(routes) }, null, true)
    if (!c.ok) throw new Error(JSON.stringify(c.errors))
    return c.config
  }

  it('and so has every route below it, whatever group_by says; no other', () => {
    const c = compiled([{ matchers: [`host=~"${LOOK}"`], group_by: ['...'], routes: [{ matchers: ['a="b"'], group_by: ['host'] }] }, { matchers: ['a="b"'], group_by: ['host', 'a', 'host'] }])
    const labels = { alertname: 'A', host: 'h', a: 'b' }
    const keys = matchRoutes(c.root, labels).map((r) => groupKey(r, groupLabels(r, labels)))
    expect(keys).toEqual([`{}/{host=~${JSON.stringify(LOOK)}}/0/{a="b"}/0:{}`, '{}/{a="b"}/1:{a="b",host="h"}'])
  })

  it('many alerts and many such routes are one group and one message for each route, and a later alert one more', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    ok(await stub.health(tenant))
    await runInDurableObject(stub, (_i, st) => {
      const config = { receivers, route: route(Array.from({ length: 20 }, (_, i) => ({ matchers: [`host=~"${LOOK}${i}"`], receiver: 'db', group_by: ['...'] }))) }
      st.storage.sql.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'config', ?)`, tenant, JSON.stringify(config))
    })
    await evictDurableObject(stub)
    const rows = () => runInDurableObject(stub, (_i, st) => st.storage.sql.exec(`SELECT 1 FROM agg_group`).toArray().length)
    ok(await stub.ingest(tenant, `${tenant}/0`, Array.from({ length: 100 }, (_, i) => firing({ alertname: 'A', host: `h${i}` }))))
    expect(await rows()).toBe(21)
    await runNotifierUntil(stub, tenant, T0 + MIN / 2)
    expect(tenantWorld(tenant).received.map((r) => (r.body as Body).alerts.length)).toEqual(Array(21).fill(100))
    ok(await stub.ingest(tenant, `${tenant}/0`, [firing({ alertname: 'A', host: 'new' })]))
    await runNotifierUntil(stub, tenant, T0 + 2 * MIN)
    expect([await rows(), tenantWorld(tenant).received.length]).toEqual([21, 42])
  })

  it('which goes on with what the groups it had have told: nobody hears twice of what fires, and everybody of its end', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    const THEN = 'db-XX-.*'
    ok(await stub.setConfig(tenant, { receivers, route: route([{ matchers: [`host=~"${THEN}"`], receiver: 'db' }]) }))
    const alerts = ['A', 'B', 'C'].map((alertname) => firing({ alertname, host: 'db-XX-1' }))
    const heard = () => tenantWorld(tenant).received.map((r) => `${r.url.split('/').at(-1)} ${(r.body as Body).status} ${(r.body as Body).alerts.map((a) => a.labels.alertname).join('')}`).sort()
    ok(await stub.ingest(tenant, `${tenant}/0`, alerts.slice(0, 2)))
    await runNotifierUntil(stub, tenant, T0 + 2 * MIN)
    expect(heard()).toEqual(['db firing A', 'db firing B'])
    await runInDurableObject(stub, (_i, st) => {
      st.storage.sql.exec(`UPDATE meta SET v = replace(v, ?, ?)`, THEN, LOOK)
      st.storage.sql.exec(`UPDATE agg_group SET gkey = replace(gkey, ?, ?), body = replace(body, ?, ?)`, THEN, LOOK, THEN, LOOK)
      st.storage.sql.exec(`UPDATE outbox SET gkey = replace(gkey, ?, ?)`, THEN, LOOK)
    })
    await evictDurableObject(stub)
    ok(await stub.ingest(tenant, `${tenant}/0`, alerts.slice(0, 2).map((a) => ({ ...a, at: world.now }))))
    await runNotifierUntil(stub, tenant, T0 + 5 * MIN)
    const groups = await runInDurableObject(stub, (_i, st) => st.storage.sql.exec<{ gkey: string }>(`SELECT gkey FROM agg_group WHERE gkey LIKE '%test%'`).toArray().map((r) => r.gkey))
    expect(groups).toEqual([`{}/{host=~${JSON.stringify(LOOK)}}/0:{}`])
    // The root is told too now, and nobody else hears anything again.
    expect(heard()).toEqual(['db firing A', 'db firing B', 'ops firing A', 'ops firing B'])
    world.now = T0 + 6 * MIN
    ok(await stub.ingest(tenant, `${tenant}/0`, alerts.slice(0, 1).map((a) => ({ ...a, status: 'resolved' as const, endsAt: world.now, at: world.now }))))
    await runNotifierUntil(stub, tenant, T0 + 9 * MIN)
    expect(heard().filter((x) => x.startsWith('db'))).toEqual(['db firing A', 'db firing B', 'db firing BA'])
  })
})

describe('the group that takes the place of others', () => {
  it('has all they have told and may have told, goes on with their numbers, and is as old as the first of them', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    const THEN = 'db-XX-.*'
    ok(await stub.setConfig(tenant, { receivers, route: route([{ matchers: [`host=~"${THEN}"`], receiver: 'db' }]) }))
    const alerts = ['A', 'B', 'C'].map((alertname) => firing({ alertname, host: 'db-XX-1' }))
    ok(await stub.ingest(tenant, `${tenant}/0`, alerts))
    await runNotifierUntil(stub, tenant, T0 + MIN)
    type Stored = { anchor: number; n0?: number; log: Record<string, { at?: number; firing: string[]; maybe?: { firing: string[]; resolved: string[] } }> }
    const bodies = () => runInDurableObject(stub, (_i, st) => st.storage.sql.exec<{ gkey: string; body: string }>(`SELECT gkey, body FROM agg_group WHERE gkey LIKE '%host=~%' ORDER BY gkey`).toArray().map((r) => JSON.parse(r.body) as Stored))
    await runInDurableObject(stub, (_i, st) => {
      const sql = st.storage.sql
      const rows = sql.exec<{ gkey: string; body: string }>(`SELECT gkey, body FROM agg_group WHERE gkey LIKE '%host=~%' ORDER BY gkey`).toArray()
      expect(rows).toHaveLength(3)
      // The second is the oldest, has the highest number and was heard last, so that neither the first nor the last of them decides.
      rows.forEach((r, i) => {
        const body = JSON.parse(r.body) as Stored
        const k = [1, 2, 0][i] as number
        body.anchor = T0 - k * MIN
        body.n0 = 10 + k
        for (const e of Object.values(body.log)) Object.assign(e, { at: T0 + k, maybe: { firing: [`f${i}`], resolved: [`r${i}`] } })
        sql.exec(`UPDATE agg_group SET body = ? WHERE gkey = ?`, JSON.stringify(body), r.gkey)
      })
      sql.exec(`UPDATE meta SET v = replace(v, ?, ?)`, THEN, LOOK)
      sql.exec(`UPDATE agg_group SET gkey = replace(gkey, ?, ?), body = replace(body, ?, ?)`, THEN, LOOK, THEN, LOOK)
    })
    await evictDurableObject(stub)
    ok(await stub.listAlerts(tenant))
    const [one, ...others] = await bodies()
    expect(others).toEqual([])
    expect(one).toMatchObject({ anchor: T0 - 2 * MIN, n0: 12 })
    const [log] = Object.values(one!.log)
    expect(log).toMatchObject({ at: T0 + 2, firing: alerts.map((a) => a.fingerprint).sort() })
    expect([log!.maybe!.firing.sort(), log!.maybe!.resolved.sort()]).toEqual([['f0', 'f1', 'f2'], ['r0', 'r1', 'r2']])
  })
})

describe('what an alert may cost', () => {
  const compiled = (config: object): CompiledConfig => {
    const c = compileConfig({ receivers: [...receivers, { name: 'null' }], ...config }, null, true)
    if (!c.ok) throw new Error(JSON.stringify(c.errors))
    return c.config
  }
  const to = (c: CompiledConfig, labels: Record<string, string>) => c.answers.routes(labels).map((r) => r.receiver)
  /** `n` routes that ask about `label`, of which none holds for what these tests ask. */
  const asking = (n: number, label = 'path') => Array.from({ length: n }, (_, i) => ({ matchers: [`${label}=~"never${i}-.*"`], receiver: 'web' }))

  it('is the bytes of each value, times what all expressions on that label weigh, and the cheapest labels come first', () => {
    const weights = new Map([['a', 10], ['b', 100], ['c', 1]])
    const left = (labels: Record<string, string>) => [...unasked(labels, weights)]
    const x = (n: number) => 'x'.repeat(n)
    expect(MAX_ALERT_COST).toBe(50_000)
    expect([left({ a: x(5000) }), left({ a: x(5001) }), left({ z: x(100_000) })]).toEqual([[], ['a'], []])
    // Together too much: the dearest is left out, whatever its name and its length.
    expect([left({ a: x(3000), b: x(300) }), left({ a: x(3000), b: x(100), c: x(20_000) }), left({ b: x(600), c: x(30_000) })]).toEqual([['b'], ['a'], ['b']])
    // Of equal cost, the order of the names decides, and not that of the labels.
    expect([left({ a: x(3000), b: x(300) }), left({ b: x(300), a: x(3000) })]).toEqual([['b'], ['b']])
    expect(['', 'a', 'é', '一', '😀'].map(bytesOf)).toEqual([0, 1, 2, 3, 4])
    expect([left({ a: '一'.repeat(1666) }), left({ a: '一'.repeat(1667) })]).toEqual([[], ['a']])
  })

  it('a route that asks about a label that is left out is not taken, whether it says =~ or !~; plain matchers and other labels decide', () => {
    const c = compiled({ route: route([...asking(200), { matchers: ['path!~"never.*"'], receiver: 'web' }, { matchers: ['path=~".*"'], receiver: 'web' }, { matchers: ['service=~"api|cart"'], receiver: 'db' }]) })
    const long = `/${'x'.repeat(300)}`
    expect([to(c, { path: '/x', service: 'api' }), to(c, { path: long, service: 'api' }), to(c, { path: long, service: 'x' })]).toEqual([['web'], ['db'], ['ops']])
    expect(c.answers.notAsked({ path: long, service: 'api' })).toEqual([{ label: 'path', characters: 301, expressions: 202 }])
    expect(c.answers.notAsked({ path: '/x' })).toEqual([])
    // A plain matcher on the same label still says what it says.
    const plain = compiled({ route: route([...asking(200), { matchers: [`path="${long}"`], receiver: 'db' }]) })
    expect(to(plain, { path: long })).toEqual(['db'])
  })

  it('an alert that would come to nobody for that comes to the first route that was not asked and sends somewhere, and only to that', () => {
    const long = 'x'.repeat(300)
    const over = (routes: object[], root = 'null') => compiled({ route: { ...route([...asking(200, 'path').map((r) => ({ ...r, matchers: [...r.matchers, 'no="t"'] })), ...routes]), receiver: root } })
    const hit = (o: object = {}) => ({ matchers: ['path=~".*"'], receiver: 'db', ...o })
    expect(to(over([hit({ receiver: 'null' }), hit(), hit({ receiver: 'web' })]), { path: long })).toEqual(['null', 'db'])
    // Somebody is told already.
    expect(to(over([hit()], 'ops'), { path: long })).toEqual(['ops'])
    expect(to(over([hit(), { matchers: ['a="b"'], receiver: 'web' }]), { path: long, a: 'b' })).toEqual(['web'])
    // Its other matchers have to hold, and the search ends where it always does.
    expect(to(over([hit({ matchers: ['path=~".*"', 'a="b"'] }), hit({ receiver: 'web' })]), { path: long })).toEqual(['null', 'web'])
    expect(to(over([hit({ matchers: ['path=~".*"', 'a=~"c.*"'] }), hit({ receiver: 'web' })]), { path: long, a: 'b' })).toEqual(['null', 'web'])
    expect(to(over([{ matchers: ['a="b"'], receiver: 'null' }, hit()]), { path: long, a: 'b' })).toEqual(['null'])
    // Below it, the route that it would take.
    const deep = over([hit({ receiver: 'null', routes: [{ matchers: ['a="c"'], receiver: 'ops' }, { matchers: ['a="b"'], receiver: 'web' }] })])
    expect([to(deep, { path: long, a: 'b' }), to(deep, { path: long, a: 'x' })]).toEqual([['null', 'web'], ['null']])
    const below = over([{ matchers: ['a="b"'], receiver: 'null', routes: [hit()] }])
    expect(to(below, { path: long, a: 'b' })).toEqual(['null', 'db'])
    // An address that nothing can arrive at is none.
    const dead = compileConfig({ receivers: [{ name: 'ops', webhook_configs: [{ url: 'nowhere' }] }, receivers[1]], route: route([...asking(200).map((r) => ({ ...r, receiver: 'db' }))]) }, null, true)
    expect(dead.ok && to(dead.config, { path: long })).toEqual(['ops', 'db'])
  })

  it('only a label for which a route on the way was left out is named', () => {
    const named = (routes: object[], labels: Record<string, string>, more: object = {}) => compiled({ route: route(routes), ...more }).answers.notAsked(labels).map((x) => x.label)
    const [path, pod] = [`/${'x'.repeat(500)}`, 'y'.repeat(500)]
    expect(named(asking(200), { path })).toEqual(['path'])
    // The monitor names its receiver; a plain route comes first; only an inhibition asks.
    expect(named(asking(200), { path, viz_receiver: 'db' })).toEqual([])
    expect(named([{ matchers: ['service="api"'], receiver: 'db' }, ...asking(200)], { path, service: 'api' })).toEqual([])
    const inhibit_rules = [{ source_matchers: Array.from({ length: 200 }, (_, i) => `path=~"s${i}.*"`), target_match: { a: 'b' } }]
    expect(named([], { path }, { inhibit_rules })).toEqual([])
    // With \`continue\` the others are on the way, and a route that another matcher of its own rules out is not.
    expect(named([{ matchers: ['service="api"'], receiver: 'db', continue: true }, ...asking(200)], { path, service: 'api' })).toEqual(['path'])
    expect(named(asking(200).map((r) => ({ ...r, matchers: [...r.matchers, 'a="b"'] })), { path })).toEqual([])
    // What is below a route that is taken in place of nobody is on the way too.
    const below = [{ matchers: ['path=~".*"'], receiver: 'web', routes: asking(120, 'pod') }, ...asking(120)]
    const nobody = (routes: object[]) => compiled({ route: { ...route(routes), receiver: 'null' } }).answers.notAsked({ path, pod }).map((x) => x.label).sort()
    expect([nobody(below), named(below, { path, pod })]).toEqual([['path', 'pod'], ['path']])
  })

  it('such an alert is neither muted nor inhibited by what was not asked, nor does it inhibit by that', () => {
    const long = 'x'.repeat(300)
    const rules = (source: string, target: string) => compiled({ route: route(asking(200)), inhibit_rules: [{ source_matchers: [source], target_matchers: [target] }] })
    const by = (c: CompiledConfig, source: Record<string, string>, target: Record<string, string>) =>
      inhibitors(c.inhibit, () => [{ fingerprint: 's', labels: source, from: 0, until: Infinity }], (l) => c.answers.rules(l))(target, 0)
    const target = rules('a="x"', 'path=~"x+"')
    expect([by(target, { a: 'x' }, { path: 'xx' }), by(target, { a: 'x' }, { path: long })]).toEqual(['s', null])
    const source = rules('path=~"x+"', 'a="y"')
    expect([by(source, { path: 'xx' }, { a: 'y' }), by(source, { path: long }, { a: 'y' })]).toEqual(['s', null])
    // Of a source that may be a target too, and of a target that may be a source too, nobody is certain.
    expect([by(target, { a: 'x', path: 'y' }, { a: 'x', path: 'xx' }), by(target, { a: 'x', path: long }, { a: 'x', path: 'xx' })]).toEqual(['s', null])
    expect([by(source, { path: 'xx', a: 'y' }, { a: 'y', path: 'z' }), by(source, { path: 'xx', a: 'y' }, { a: 'y', path: long })]).toEqual(['s', null])
  })

  it('follows from the labels and the config alone: in any order, asked before or not, alone or among others', () => {
    const word = (i: number) => ((i * 7919 + 1000) % 46_656).toString(36)
    const routes = Array.from({ length: 120 }, (_, i) => ({ matchers: [`${['path', 'pod', 'service'][i % 3]}=~"${[`.*${word(i)}.*`, `${word(i)}.*|x${word(i)}`, `.*-[a-z]{8,${9 + (i % 8)}}`][i % 4 % 3]}"`], continue: i % 2 === 0, receiver: ['db', 'web'][i % 2] }))
    const of = () => compiled({ route: { ...route(routes), receiver: 'null' } })
    const alerts = Array.from({ length: 300 }, (_, i) => ({ path: `${word(i)}-`.repeat(1 + 10 * (i % 50)), pod: `${word(i % 120)}-abcdefgh`, service: word(i % 40).repeat(1 + (i % 7)) }))
    const keys = (c: CompiledConfig, l: Record<string, string>) => c.answers.routes(l).map((r) => r.key).join()
    const c = of()
    const once = alerts.map((l) => keys(c, l))
    const d = of()
    const back = [...alerts].reverse().map((l) => keys(d, { ...l })).reverse()
    expect(back).toEqual(once)
    expect(alerts.slice(0, 5).map((l) => keys(of(), l))).toEqual(once.slice(0, 5))
    expect([new Set(once).size > 20, alerts.filter((l) => c.answers.notAsked(l).length > 0).length > 20]).toEqual([true, true])
  })

  it('an expression without a table counts its states, and who has a table follows from the order in the config', () => {
    const one = compiled({ route: route([{ matchers: ['pod=~".*-[a-z0-9-]{8,16}"'], receiver: 'db' }]) })
    expect([to(one, { pod: `x-${'a'.repeat(16)}` }), to(one, { pod: `x-${'a'.repeat(17)}` }), to(one, { pod: 'x-a' })]).toEqual([['db'], ['ops'], ['ops']])
    expect([one.answers.notAsked({ pod: 'x'.repeat(1700) }).length, one.answers.notAsked({ pod: 'x'.repeat(1800) }).length]).toEqual([0, 1])
    // Names of three letters far apart have large tables. All of these are too much for the room; the last ones do without.
    const room = new Patterns()
    const all = Array.from({ length: 250 }, (_, i) => room.pattern('l', Array.from({ length: 75 }, (_, k) => `${String.fromCharCode(...[1, 2, 3].map((j) => 0x4e00 + ((i * 7919 + k * 104_729 + j * 1299) % 20_000)))}.*`).join('|')))
    const by = all.map((p) => p.regex!.by)
    const first = by.indexOf('states')
    expect([first > 20, by.every((b) => b === 'table' || b === 'states'), all.every((p) => p.problem === null)]).toEqual([true, true, true])
    const bytes = all.reduce((n, p) => n + (((p.regex as unknown as { bytes?: number }).bytes) ?? 0), 0)
    expect([bytes > 0.9 * MAX_TABLES_BYTES, bytes <= MAX_TABLES_BYTES]).toEqual([true, true])
    expect(room.weights.get('l')).toBe(all.reduce((n, p) => n + p.weight, 0))
  })

  it('what people write has tables, for as many routes as there may be', () => {
    const word = (i: number) => ((i * 7919 + 1000) % 46_656).toString(36).padStart(3, 'x')
    const names = (i: number, n: number) => Array.from({ length: n }, (_, k) => `${word(61 * i + k)}-svc`)
    const shapes: [string, (i: number) => string][] = [
      ['a-.*|b-.* of 300 characters', (i) => names(i, 30).map((w) => `${w}.*`).join('|')], ['.*(60 names).*', (i) => `.*(${names(i, 60).join('|')}).*`],
      ['.*a.*|.*b.* of 300 characters', (i) => names(i, 25).map((w) => `.*${w}.*`).join('|')], ['1,000 characters of names', (i) => names(i, 120).join('|')],
    ]
    for (const [name, of] of shapes) {
      const room = new Patterns()
      const by = new Set(Array.from({ length: 250 }, (_, i) => room.pattern('service', of(i)).regex!.by))
      expect([name, by.has('states'), room.weights.get('service')]).toEqual([name, false, 250])
    }
  })

  it('a config that leaves little room for a label is saved, and whoever saves it is told', async () => {
    const tenant = newTenant('match')
    const key = await apiKey(tenant, ALL_SCOPES)
    const config = (n: number) => ({ receivers, route: route(asking(n)) })
    const inhibit_rules = (n: number) => [{ source_matchers: Array.from({ length: n }, (_, i) => `path=~"s${i}.*"`), target_match: { a: 'b' } }]
    const only = await call(key.auth, 'PUT', '/api/v1/monitors/notifier?dryRun=true', { ...config(0), inhibit_rules: inhibit_rules(281) })
    expect(only.json.warnings.map((w: ValidationError) => w.message)).toEqual(['values of path over 177 bytes are not asked about: the 281 regular expressions on this label cost too much for longer ones, so nothing is inhibited by them'])
    for (const query of ['?dryRun=true', '']) {
      const r = await call(key.auth, 'PUT', `/api/v1/monitors/notifier${query}`, { ...config(256 - 5), inhibit_rules: inhibit_rules(30) })
      expect([r.status, (r.json.warnings ?? [{ message: JSON.stringify(r.json) }]).map((w: ValidationError) => w.message)]).toEqual([200, ['values of path over 177 bytes are not asked about: the 281 regular expressions on this label cost too much for longer ones, so no route is taken by them']])
    }
    expect((await call(key.auth, 'PUT', '/api/v1/monitors/notifier', config(200))).json.warnings).toEqual([])
  })

  it('the monitor says which label was not asked about', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    ok(await stub.setConfig(tenant, { receivers, route: route(asking(200)) }))
    const a = firing({ alertname: 'A', path: 'x'.repeat(400) })
    ok(await stub.ingest(tenant, `${tenant}/0`, [a]))
    const described = ok(await stub.describe(tenant, [{ ref: 'x', fingerprints: [a.fingerprint], labels: {} }, { ref: 'y', fingerprints: [], labels: { alertname: 'A' } }]))
    expect(described.results.map((r) => r.notAsked)).toEqual([[{ label: 'path', characters: 400, expressions: 200 }], []])
  })

  it('many alerts with long and chosen labels make no more groups, rows or messages than one without', async () => {
    const WIDE = Array.from({ length: 1500 }, (_, i) => String.fromCharCode(0x4e00 + 7 * i))
    const shapes: [string, (i: number) => string, (i: number) => string][] = [
      ['one letter far beyond ASCII after the other', (i) => `.*${WIDE[i]}${WIDE[i + 1]}.*`, (i) => WIDE.slice(i % 700, (i % 700) + 800).join('')],
      ['the same state never twice', (i) => `.*a.{${300 + i}}`, (i) => Array.from({ length: 2000 }, (_, k) => 'ab'[(((k + 31 * i) * 7919) >> 3) % 2]).join('')],
      ['ordinary', (i) => `svc-${i}-.*`, (i) => `svc-${i % 3}-${'x'.repeat(300)}`],
    ]
    for (const [name, pattern, value] of shapes) {
      const tenant = newTenant('match')
      const stub = notifierStub(tenant)
      ok(await stub.setConfig(tenant, { receivers, route: route(Array.from({ length: 200 }, (_, i) => ({ matchers: [`l=~"${pattern(i)}"`], receiver: 'db', group_by: ['...'] }))) }))
      const alerts = Array.from({ length: 300 }, (_, i) => firing({ alertname: 'A', i: `${i}`, l: value(i) }))
      const groups = () => runInDurableObject(stub, (_i, st) => st.storage.sql.exec(`SELECT 1 FROM agg_group`).toArray().length)
      ok(await stub.ingest(tenant, `${tenant}/0`, alerts.slice(0, 5)))
      expect([name, await groups()]).toEqual([name, 1])
      ok(await stub.ingest(tenant, `${tenant}/0`, alerts.slice(5)))
      await runNotifierUntil(stub, tenant, T0 + 2 * MIN)
      const count = await runInDurableObject(stub, (_i, st) => ['agg_group', 'alert', 'outbox', 'meta'].map((table) => st.storage.sql.exec(`SELECT 1 FROM ${table}`).toArray().length))
      expect([name, count, tenantWorld(tenant).received.map((r) => [r.url.split('/').at(-1), (r.body as Body).alerts.length])]).toEqual([name, [1, 300, 0, expect.any(Number)], [['ops', 300]]])
    }
  })

  it('the same config saved again changes nothing, and nobody is told anything again', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    const config = { receivers, route: route([...asking(200), { matchers: ['alertname=~"A|B"'], receiver: 'db' }]) }
    ok(await stub.setConfig(tenant, config))
    ok(await stub.ingest(tenant, `${tenant}/0`, [firing({ alertname: 'A', path: 'x'.repeat(4000) }), firing({ alertname: 'C', path: 'never3-x' })]))
    await runNotifierUntil(stub, tenant, T0 + 2 * MIN)
    const stored = () => runInDurableObject(stub, (_i, st) => ['agg_group', 'alert', 'outbox', 'meta', 'silence'].map((table) => st.storage.sql.exec(`SELECT * FROM ${table}`).toArray()))
    const before = await stored()
    expect(tenantWorld(tenant).received).toHaveLength(2)
    ok(await stub.setConfig(tenant, config))
    await evictDurableObject(stub)
    await runNotifierUntil(stub, tenant, T0 + 5 * MIN)
    expect(await stored()).toEqual(before)
    expect(tenantWorld(tenant).received).toHaveLength(2)
  })
})

describe('the names in group_by and equal', () => {
  /** Labels that count how often anybody asks for one. */
  const counted = (labels: Record<string, string>) => {
    const n = { asked: 0 }
    const proxy = new Proxy(labels, {
      get: (o, k) => (n.asked++, Reflect.get(o, k)), has: (o, k) => (n.asked++, Reflect.has(o, k)),
      getOwnPropertyDescriptor: (o, k) => (n.asked++, Reflect.getOwnPropertyDescriptor(o, k)),
    })
    return { n, proxy }
  }
  const NAMES = Array.from({ length: 20_000 }, (_, i) => `name_${(i * 7919) % 20_011}`)

  it('cost what the alert has labels, and not what the config has names', () => {
    const c = compileConfig({ receivers, route: { ...route([]), group_by: [...NAMES, 'zone', 'alertname', 'zone'] }, inhibit_rules: [{ source_match: { a: 'x' }, target_match: { b: 'y' }, equal: [...NAMES, 'zone', 'rack'] }] })
    if (!c.ok) throw new Error(JSON.stringify(c.errors))
    const labels = { zone: 'z', name_7919: 'n', other: 'o', alertname: 'A', a: 'x', empty: '' }
    const { n, proxy } = counted(labels)
    const { root, inhibit } = c.config
    expect(groupKey(root, groupLabels(root, proxy))).toBe('{}:{alertname="A",name_7919="n",zone="z"}')
    expect(n.asked).toBeLessThan(40)
    const source = counted({ a: 'x', zone: 'z' })
    const target = counted({ b: 'y', zone: 'z' })
    expect(inhibitedBy(inhibit, target.proxy, [{ fingerprint: 's', labels: source.proxy }])).toBe('s')
    expect(source.n.asked + target.n.asked).toBeLessThan(60)
    // In whatever order the two have them.
    expect(inhibitedBy(inhibit, { zone: 'z', b: 'y', rack: 'r' }, [{ fingerprint: 's', labels: { rack: 'r', zone: 'z', a: 'x' } }])).toBe('s')
  })

  it('a label that both sides lack is equal, also when one has it empty, and one that only one side has is not', () => {
    const c = compileConfig({ receivers, route: route([]), inhibit_rules: [{ source_match: { a: 'x' }, target_match: { b: 'y' }, equal: ['zone', 'rack'] }] })
    const by = (source: object, target: object) => c.ok && inhibitedBy(c.config.inhibit, { b: 'y', ...target }, [{ fingerprint: 's', labels: { a: 'x', ...source } }]) === 's'
    expect([by({}, {}), by({ zone: '' }, {}), by({ zone: 'z' }, { zone: 'z', rack: '' }), by({ zone: 'z', rack: 'r', c: 'd' }, { rack: 'r', zone: 'z' })]).toEqual([true, true, true, true])
    expect([by({ zone: 'z' }, {}), by({}, { rack: 'r' }), by({ zone: 'z' }, { rack: 'z' }), by({ zone: 'z', rack: 'q' }, { zone: 'z', rack: 'r' })]).toEqual([false, false, false, false])
  })
})

describe('the silences of an alert', () => {
  const made = (list: [string, Stored][]): Map<string, Stored> => new Map(list)
  const one = (id: number | string, matchers: SilenceInput['matchers'], o: { at?: number; startsAt?: number; endsAt?: number } = {}): [string, Stored] =>
    [`s${id}`, { updatedAt: o.at ?? 0, input: { ...silence(...matchers), startsAt: o.startsAt ?? T0, endsAt: o.endsAt ?? T0 + 600 * MIN } }]
  const use = (list: [string, Stored][], now = T0) => {
    const s = new Silencing()
    s.use(made(list), now)
    return s
  }
  const ids = (s: Silencing, labels: Record<string, string>) => s.of(labels).map((x) => x.id).sort()
  const plain = (name: string, value: string) => ({ name, value, isRegex: false })
  /** They ask about `l` and mute nothing here; with 1,000 characters 50 of them use up what there is. */
  const others = (n: number, at = 0) => Array.from({ length: n }, (_, i) => one(`x${i}`, [re('l', `never${i}.*`)], { at }))
  const LONG = { l: 'y'.repeat(1000), a: 'b' }

  it('are asked in the order they were made, up to the first that does not fit; plain ones always', () => {
    const last = (at: number) => one('last', [re('l', 'y+')], { at })
    expect(ids(use([...others(49, 1), last(2)]), LONG)).toEqual(['slast'])
    expect(ids(use([...others(50, 1), last(2)]), LONG)).toEqual([])
    expect(ids(use([...others(50, 1), last(0)]), LONG)).toEqual(['slast'])
    expect(ids(use([...others(50, 1), last(2), one('plain', [plain('a', 'b')], { at: 3 }), one('small', [re('a', 'b|c')], { at: 4 })]), LONG)).toEqual(['splain'])
    // After one that does not fit, no other is asked, though there is room for it.
    expect(ids(use([...others(49, 1), one('two', [re('l', 'y+'), re('l', 'y*')], { at: 2 }), last(3)]), LONG)).toEqual([])
    // One whose plain matchers do not hold costs nothing, and one expression is paid once.
    expect(ids(use([...others(50, 1).map(([id, s]): [string, Stored] => [id, { ...s, input: { ...s.input, matchers: [...s.input.matchers, plain('a', 'c')] } }]), last(2)]), LONG)).toEqual(['slast'])
    expect(ids(use([...Array.from({ length: 200 }, (_, i) => one(i, [re('l', 'never.*')], { at: 1 })), last(2)]), LONG)).toEqual(['slast'])
  })

  it('a silence that mutes an alert goes on doing so whatever is made later, and one that goes only makes room', () => {
    const silences = made([...others(30, 1), one('mine', [re('l', 'y+')], { at: 2 })])
    const s = new Silencing()
    s.use(silences, T0)
    expect(ids(s, LONG)).toEqual(['smine'])
    for (let i = 0; i < 40; i++) {
      const [id, x] = one(`later${i}`, [re('l', `later${i}|y*`)], { at: 3 + i })
      silences.set(id, x)
      s.use(silences, T0)
      expect(ids(s, LONG)).toContain('smine')
      // And what was added to what was known is what somebody who knew nothing finds.
      const anew = new Silencing()
      anew.use(silences, T0)
      expect(ids(s, LONG)).toEqual(ids(anew, { ...LONG }))
    }
    expect(ids(s, LONG)).toHaveLength(1 + 19)
    for (let i = 0; i < 30; i++) silences.delete(`sx${i}`)
    s.use(silences, T0)
    expect(ids(s, LONG)).toHaveLength(41)
  })

  it('one that has ended no longer takes the room of others, and one that has not begun does', () => {
    const end = T0 + MIN
    const list = [...others(50, 1).map(([id, x]): [string, Stored] => [id, { ...x, input: { ...x.input, endsAt: end } }]), one('last', [re('l', 'y+')], { at: 2 })]
    const s = use(list)
    expect([ids(s, LONG), s.until]).toEqual([[], end])
    s.use(made(list), end)
    expect([ids(s, LONG), s.until]).toEqual([['slast'], T0 + 600 * MIN])
    const ahead = others(50, 1).map(([id, x]): [string, Stored] => [id, { ...x, input: { ...x.input, startsAt: end } }])
    expect(ids(use([...ahead, one('last', [re('l', 'y+')], { at: 2 })]), LONG)).toEqual([])
    // The notifier asks anew when one has ended, without anybody writing.
  })

  it('the notifier takes up the room of one that has ended by itself', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    ok(await stub.setConfig(tenant, { receivers, route: route([]) }))
    for (let k = 0; k < 2; k++) ok(await stub.createSilence(tenant, { ...silence(...Array.from({ length: 25 }, (_, i) => re('l', `never${k}x${i}.*`, false)), plain('alertname', 'A')), endsAt: T0 + MIN }))
    world.now = T0 + 1
    ok(await stub.createSilence(tenant, silence(re('l', 'y+'))))
    ok(await stub.ingest(tenant, `${tenant}/0`, [firing({ alertname: 'A', ...LONG })]))
    const last = async () => (ok(await stub.listSilences(tenant)) as unknown as { silences: Silence[] }).silences.find((x) => x.matchers.length === 1)!
    const by = async () => (ok(await stub.listAlerts(tenant)).alerts[0] as unknown as { silencedBy: string[] }).silencedBy
    const { id, problem } = await last()
    expect([(await by()).includes(id), (await by()).length]).toEqual([false, 2])
    expect(problem).toContain('One alert that fires was not asked about its regular expressions, and is not muted by them')
    world.now = T0 + MIN
    expect([await by(), (await last()).problem]).toEqual([[id], null])
  })

  it('one that is deleted or ended leaves nothing behind, in memory or stored', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    ok(await stub.setConfig(tenant, { receivers, route: route([]) }))
    ok(await stub.ingest(tenant, `${tenant}/0`, [firing({ alertname: 'A', l: 'y' })]))
    const meta = () => runInDurableObject(stub, (_i, st) => st.storage.sql.exec(`SELECT k, v FROM meta ORDER BY k`).toArray())
    const before = await meta()
    const by = async () => (ok(await stub.listAlerts(tenant)).alerts[0] as unknown as { silencedBy: string[] }).silencedBy
    const undone = await stub.silenceAlerts(tenant, [firing({ alertname: 'A', l: 'y' }).fingerprint], 60 * MIN, 'me', 'c')
    const made = await stub.createSilence(tenant, silence(re('l', 'y+')))
    if (undone.status !== 'ok' || made.status !== 'ok') throw new Error('not made')
    expect(await by()).toHaveLength(2)
    ok(await stub.undoSilence(tenant, undone.undoToken, 'me'))
    expect(await by()).toEqual([made.id])
    ok(await stub.expireSilence(tenant, made.id, 'me'))
    expect([await by(), await meta()]).toEqual([[], before])
    await runInDurableObject(stub, (i) => {
      const { byId, library } = (i as unknown as { silencing: { byId: Map<string, unknown>; library: { all: Map<string, unknown> } } }).silencing
      expect([byId.size, [...library.all.keys()]]).toEqual([1, ['y+']])
    })
  })

  it('numbers that are used up begin anew, and nothing is mistaken for something else', () => {
    const s = new Silencing()
    const silences = made([one('keeps', [plain('a', 'b')])])
    for (let i = 0; i < 2500; i++) {
      silences.set('snow', one('now', [re('l', i % 2 === 0 ? 'y+' : 'z')])[1])
      s.use(silences, T0)
      if (i % 50 < 2) expect([i, ids(s, LONG)]).toEqual([i, i % 2 === 0 ? ['skeeps', 'snow'] : ['skeeps']])
      silences.delete('snow')
      s.use(silences, T0)
    }
    const { byNumber, library } = s as unknown as { byNumber: unknown[]; library: { all: Map<string, unknown> } }
    expect([byNumber.length < 1100, library.all.size]).toEqual([true, 0])
  })

  it('one that could not be read mutes when it can be, also alerts that were there before', () => {
    const silences = made(['Lu', 'Ll', 'Nd', 'Sm', 'Zs', 'Pd', 'Lo', 'Mn', 'Sc'].map((category, i) => one(i, [re('l', `\\p{${category}}|y+`)], { at: i })))
    const s = new Silencing()
    s.use(silences, T0)
    expect([MAX_NAMES, ids(s, LONG)]).toEqual([8, ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7']])
    silences.delete('s0')
    s.use(silences, T0)
    expect(ids(s, LONG)).toContain('s8')
  })

  it('a table for which there is no room is made once, and again only when there is', () => {
    const tables = vi.spyOn(Expression.prototype, 'table')
    try {
      const silences = made(Array.from({ length: 60 }, (_, i) => one(i, [re('l', `.*a${10 + i}.{19}`)], { at: i })))
      const s = new Silencing()
      const withTable = () => [...silences.keys()].filter((id) => s.get(id).matchers[0]!.re!.regex!.by === 'table')
      const made_ = () => tables.mock.calls.length
      s.use(silences, T0)
      const [first, before] = [withTable(), made_()]
      expect([first.length > 5 && first.length < 60, before]).toEqual([true, 60])
      s.roomWith(silences, T0)
      s.use(silences, T0)
      expect([withTable(), made_()]).toEqual([first, before])
      // One goes, and the next that had no room has it, as for somebody who begins with these.
      silences.delete('s0')
      s.use(silences, T0)
      const fresh = new Silencing()
      expect([made_() - before, withTable().length]).toEqual([1, first.length])
      fresh.use(silences, T0)
      expect(withTable()).toEqual([...silences.keys()].filter((id) => fresh.get(id).matchers[0]!.re!.regex!.by === 'table'))
    } finally {
      tables.mockRestore()
    }
  })

  it('why one does not mute is found out once for each alert, until the silences change', () => {
    const silences = made([...others(50, 1), one('last', [re('l', 'y+'), plain('a', 'b')], { at: 2 }), one('other', [re('l', 'y+'), plain('a', 'c')], { at: 3 })])
    const s = new Silencing()
    s.use(silences, T0)
    let reads = 0
    const labels = [1, 2].map(() => new Proxy({ ...LONG } as Record<string, string>, { get: (o, k) => (reads++, o[k as string]), getOwnPropertyDescriptor: (o, k) => (reads++, Object.getOwnPropertyDescriptor(o, k)), has: (o, k) => (reads++, k in o) }))
    const says = () => ['slast', 'sother', 'sx0'].map((id) => s.problems(labels)(id)?.slice(0, 31) ?? null)
    expect([says(), reads > 0]).toEqual([['2 alerts that fire were not ask', null, null], true])
    reads = 0
    expect([says(), reads]).toEqual([['2 alerts that fire were not ask', null, null], 0])
    silences.delete('sx0')
    s.use(silences, T0)
    expect([s.problems(labels)('slast'), ids(s, labels[0]!)]).toEqual([null, ['slast']])
  })

  it('have a bound for the states of their expressions too: a new one is refused, a stored one does not mute', async () => {
    const tenant = newTenant('match')
    const stub = notifierStub(tenant)
    ok(await stub.setConfig(tenant, { receivers, route: route([]) }))
    const big = (i: number) => silence(...Array.from({ length: 32 }, (_, k) => re('l', `.*s${i}x${k}.{0,1000}.{0,980}y`)))
    expect(await stub.createSilence(tenant, big(0))).toMatchObject({ status: 'ok' })
    const r = await stub.createSilence(tenant, big(1))
    expect(r.status === 'invalid' && r.errors.map((e) => [e.path, e.message])).toEqual([['matchers', 'the regular expressions of all silences are too large together']])
    expect(await stub.createSilence(tenant, silence(re('l', 'small.*')))).toMatchObject({ status: 'ok' })
    await runInDurableObject(stub, (_i, st) => {
      for (const [id, input] of [['stored', big(2)], ['ended', { ...big(3), startsAt: T0 - 2, endsAt: T0 - 1 }]] as const) {
        st.storage.sql.exec(`INSERT INTO silence (tenant, id, body) VALUES (?, ?, ?)`, tenant, id, JSON.stringify({ input, updatedAt: T0 + 1 }))
      }
    })
    await evictDurableObject(stub)
    const all = (await stub.listSilences(tenant)) as unknown as { silences: Silence[] }
    expect(all.silences.map((s) => [s.matchers.length, s.id === 'stored' || s.id === 'ended', s.problem === null]).sort()).toEqual([[1, false, true], [32, false, true], [32, true, false], [32, true, false]])
  })
})
