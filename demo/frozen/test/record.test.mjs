/** What `frozen.mjs record` makes of the stage's answers (scripts/record.mjs): plain Node, `node --test`. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { canonical } from '../scripts/frozen.mjs'
import { ofOneMoment, record, recordingOf, sceneProblems, take } from '../scripts/record.mjs'
import { reworded } from '../scripts/reword.mjs'
import { liveQueries, requests } from '../requests.mjs'

const T = Date.parse('2026-12-24T10:15:00Z') / 1000
const ok = (path, body) => ({ path, status: 200, type: 'application/json; charset=utf-8', body: typeof body === 'string' ? body : JSON.stringify(body) })
const monitor = (id, over = {}) => ({ id, name: `monitor ${id}`, state: 'ok', intervalMs: 60_000, lastEvaluationMs: T * 1000 - 17_000, ...over })
/** The answers that `ofOneMoment` and `sceneProblems` look at. */
const scene = (list, docs = list) => [ok('/api/v1/monitors?filter=all', { monitors: list }), ...docs.map((m) => ok(`/api/v1/monitors/${m.id}`, { monitor: m }))]
const made = (answers, names = {}) => recordingOf({ frozenAt: '2026-12-24T10:15:00Z', source: 'a test', answers, names, canonical })

test('every request of the list is one the Worker can look up, and none is there twice', () => {
  const all = requests(T)
  for (const r of all) {
    assert.ok(['instant', 'settled'].includes(r.when), r.get)
    // As a URL carries it: nothing that a client would have to encode again.
    assert.equal(new URL(r.get, 'https://x').pathname + new URL(r.get, 'https://x').search, r.get)
  }
  const keys = all.map((r) => canonical('GET', new URL(r.get, 'https://x')))
  assert.equal(new Set(keys).size, keys.length)
  assert.ok(liveQueries(T).length >= 10)
  // What moves with the next evaluation is asked at the instant.
  for (const r of all) if (/monitors|rules|alerts/.test(r.get)) assert.equal(r.when, 'instant', r.get)
})

test('a request\'s `then` asks for more, each path once', async () => {
  const asked = []
  const ask = async (path) => (asked.push(path), ok(path, { rows: ['a', 'b', 'a'] }))
  const got = await take(ask, [{ get: '/list', then: (r) => r.rows.map((x) => `/doc/${x}`) }, { get: '/other' }])
  assert.deepEqual(asked.sort(), ['/doc/a', '/doc/b', '/list', '/other'])
  assert.deepEqual(got.map((a) => a.path), ['/list', '/other', '/doc/a', '/doc/b'])
})

test('a list and documents of two evaluations are not one moment', () => {
  const list = [monitor('a'), monitor('b')]
  assert.equal(ofOneMoment(scene(list)), true)
  assert.equal(ofOneMoment(scene(list, [list[0], monitor('b', { lastEvaluationMs: T * 1000 })])), false)
  assert.equal(ofOneMoment(scene(list, [list[0], monitor('b', { state: 'firing' })])), false)
  assert.equal(ofOneMoment(scene(list, [list[0]])), false)
  assert.equal(ofOneMoment([]), false)
})

test('who did something is said by name, everywhere; a key nobody named is refused', () => {
  const body = { history: [{ by: 'key:0123456789abcdef' }], lastChangedBy: { subject: 'key:0123456789abcdef', name: 'shop-ci' } }
  const { recording, refused } = made([ok('/api/v1/monitors/mon_1', body)], { 'key:0123456789abcdef': 'shop-ci' })
  assert.deepEqual(refused, [])
  assert.deepEqual(JSON.parse(recording.answers['GET /api/v1/monitors/mon_1'].body), { history: [{ by: 'shop-ci' }], lastChangedBy: { subject: 'shop-ci', name: 'shop-ci' } })
  assert.match(made([ok('/api/v1/monitors/mon_1', body)]).refused[0], /names a key by its id/)
})

test('an answer that failed, or that holds a key or a stage\'s address, is not recorded', () => {
  const key = `viz_${'a'.repeat(16)}_${'b'.repeat(40)}`
  const { recording, refused } = made([{ ...ok('/a', {}), status: 404 }, ok('/b', { key }), ok('/c', { url: 'https://viz-demo-receiver.someone.workers.dev/x' }), ok('/d?z=1&a=2', { fine: true })])
  assert.deepEqual(refused, ['/a answered HTTP 404', '/b holds something shaped like a viz key', '/c holds a workers.dev address'])
  assert.deepEqual(recording.answers, { 'GET /d?a=2&z=1': { status: 200, type: 'application/json', body: '{"fine":true}' } })
})

test('a scene without a firing monitor, or with one never evaluated or not lately, is said', () => {
  const problems = (answers) => sceneProblems(answers, T * 1000)
  assert.deepEqual(problems(scene([monitor('a'), monitor('b', { state: 'firing' })])), [])
  assert.deepEqual(problems(scene([monitor('a')])), ['no monitor is firing'])
  assert.deepEqual(problems(scene([monitor('a', { state: 'firing' })])), ['no monitor is quiet'])
  assert.match(problems(scene([monitor('a'), monitor('b', { state: 'firing' }), monitor('c', { state: 'unknown', lastEvaluationMs: null })]))[0], /"monitor c" is unknown, never evaluated/)
  assert.deepEqual(problems(scene([monitor('a', { lastEvaluationMs: T * 1000 - 120_000 }), monitor('b', { state: 'firing', lastEvaluationMs: T * 1000 - 172_000 })])), ['"monitor b" was last evaluated 172 s before the instant'])
  assert.match(problems([...scene([monitor('a'), monitor('b', { state: 'firing' })]), ok('/api/search?q=x', { traces: [] })])[0], /no trace found/)
})

test('record waits for the instant, asks again when an evaluation falls between two answers or a request fails, and writes both files and the raw answers', async () => {
  const instant = T * 1000
  const dir = mkdtempSync(join(tmpdir(), 'viz-record-'))
  writeFileSync(join(dir, 'url'), 'https://the-stage.example\n')
  const key = `viz_0123456789abcdef_${'s'.repeat(40)}`
  writeFileSync(join(dir, 'reader.key'), `${key}\n`)
  let t = instant - 9 * 3600_000
  const clock = { now: () => t, sleep: async (ms) => void (t += ms) }
  const asked = []
  let lists = 0
  /** What the stage does with a path before it answers it: a status, or an error to throw. */
  let trouble = {}
  const fetch = async (url, init) => {
    const { pathname, search } = new URL(url)
    asked.push([pathname + search, t - instant])
    assert.equal(init.headers.Authorization, `Bearer ${key}`)
    const wrong = trouble[pathname]?.shift()
    if (wrong instanceof Error) throw wrong
    if (wrong) return new Response('busy', { status: wrong })
    // The ruler names a key by the id in it, control by a subject of its own.
    const by = 'key:0123456789abcdef'
    const subject = 'key:k_1'
    // The instant's first list is of the evaluation before its documents'.
    const evaluated = instant - (pathname === '/api/v1/monitors' && t === instant && ++lists === 1 ? 77_000 : 17_000)
    const list = [monitor('a', { state: 'firing', lastEvaluationMs: evaluated, by }), monitor('b', { lastEvaluationMs: evaluated, owner: { subject } })]
    const body =
      pathname === '/api/v1/control/whoami' ? { subject, name: 'demo reader' }
      : pathname === '/api/v1/monitors' ? { monitors: list }
      : pathname.startsWith('/api/v1/monitors/') ? { monitor: list.find((m) => pathname.endsWith(m.id)) }
      : pathname === '/api/v1/status/buildinfo' ? { data: { version: '9', revision: 'abc' } }
      : { data: search }
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  }
  const list = () => [
    { when: 'instant', get: '/api/v1/monitors?filter=all', then: (r) => r.monitors.map((m) => `/api/v1/monitors/${m.id}`) },
    { when: 'settled', get: '/api/v1/status/buildinfo' },
  ]
  const lines = []
  const run = (at) => record({ at, state: dir, settleMs: 90_000, requests: list, liveQueries: () => ['/live?x=1'], canonical, outDir: join(dir, 'out'), log: (s) => lines.push(s), clock, fetch })

  await assert.rejects(run('2026-12-24T10:15:30Z'), /not a whole minute/)
  await assert.rejects(run('2026-12-23T10:15:00Z'), /is past/)
  assert.deepEqual(asked, [])
  await run('2026-12-24T10:15:00Z')

  // The rehearsal hours before, the monitors every four seconds towards the instant and at it (twice), the rest when the data has settled.
  const when = (path) => asked.filter(([p]) => p === path).map(([, ms]) => ms)
  const watched = Array.from({ length: 38 }, (_, i) => i * 4_000 - 150_000)
  assert.deepEqual(when('/api/v1/monitors?filter=all'), [-9 * 3600_000, ...watched, 0, 0])
  assert.deepEqual(when('/api/v1/status/buildinfo'), [-9 * 3600_000, 90_000])
  assert.deepEqual(when('/live?x=1'), [-9 * 3600_000, 90_000])
  assert.match(lines.join('\n'), /rehearsal passed; 1 keys named/)
  assert.match(lines.join('\n'), /an evaluation fell between them, asking again/)
  const out = JSON.parse(readFileSync(join(dir, 'out', 'recording.json'), 'utf8'))
  assert.equal(out.frozenAt, '2026-12-24T10:15:00Z')
  assert.equal(out.source, 'the demo stage, viz 9 (abc), asked at 2026-12-24T10:15:00Z with a read-only key')
  assert.deepEqual(Object.keys(out.answers), ['GET /api/v1/monitors?filter=all', 'GET /api/v1/monitors/a', 'GET /api/v1/monitors/b', 'GET /api/v1/status/buildinfo'])
  assert.equal(JSON.parse(out.answers['GET /api/v1/monitors/a'].body).monitor.by, 'demo reader')
  assert.deepEqual(JSON.parse(out.answers['GET /api/v1/monitors/b'].body).monitor.owner, { subject: 'demo reader' })
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'out', 'live-queries.json'), 'utf8')), [{ path: '/live?x=1', status: 200, body: { data: '?x=1' } }])
  // As the stage said it, for whoever has to look: outside the repository, with the ids still there.
  assert.match(readFileSync(join(dir, 'recorded-20261224T101500Z', 'answers.json'), 'utf8'), /key:0123456789abcdef/)

  // Started late, with a stage that stumbles: it reads the list in the time that is left, and what fails is asked again.
  asked.length = 0
  t = instant - 35_000
  trouble = { '/api/v1/status/buildinfo': [undefined, 503, new Error('reset'), 429], '/live': [undefined, 500] }
  await run('2026-12-24T10:15:00Z')
  assert.deepEqual(when('/api/v1/monitors?filter=all'), [-35_000, ...watched.filter((ms) => ms >= -35_000), 0])
  assert.deepEqual(when('/api/v1/status/buildinfo'), [-35_000, 90_000, 90_300, 91_300, 94_300])
  assert.equal(JSON.parse(readFileSync(join(dir, 'out', 'recording.json'), 'utf8')).answers['GET /api/v1/status/buildinfo'].status, 200)

  // One that goes on failing is said, after everything else has been written.
  t = instant - 35_000
  trouble = { '/api/v1/status/buildinfo': [undefined, 503, 503, 503, 503], '/live': [undefined, 503, 503, 503, 503] }
  await assert.rejects(run('2026-12-24T10:15:00Z'), /written, but:\n {2}\/api\/v1\/status\/buildinfo answered HTTP 503\n {2}\/live\?x=1 answered HTTP 503/)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'out', 'recording.json'), 'utf8')).answers), ['GET /api/v1/monitors?filter=all', 'GET /api/v1/monitors/a', 'GET /api/v1/monitors/b'])
})

test('reword: the dashboards say what the catalogue says, and nothing else of the recording changes', () => {
  const by = { subject: 'shop-ci', kind: 'key', name: 'shop-ci' }
  const head = (id) => ({ id, name: 'Old', intent: 'Old.', tags: ['a'], owner: 'Storefront', panels: 1, revision: `r-${id}`, number: 3, createdAt: 'then', lastChangedAt: 'then', lastChangedBy: by, state: null })
  const spec = (id, title) => ({ metadata: { id, title, intent: 'New.', tags: ['b', 'c'] }, queries: { q: { expr: 'up' } }, panels: { one: {}, two: {} } })
  const before = made([
    ok('/api/v1/monitors?filter=all', { monitors: [monitor('m1')] }),
    ok('/api/v1/control/dashboards', { items: [head('d1'), head('d2')], total: 2, next: null }),
    ...['d1', 'd2'].map((id) => ok(`/api/v1/control/dashboards/${id}`, { dashboard: head(id), number: 3, revision: `r-${id}`, current: true, view: 'full', spec: spec(id, 'Old') })),
  ]).recording
  const frozen = JSON.stringify(before)
  const after = reworded(before, [spec('d1', 'First'), spec('d2', 'Second')])
  assert.equal(JSON.stringify(before), frozen)
  const body = (r, path) => JSON.parse(r.answers[`GET ${path}`].body)
  const now = (id, name) => ({ ...head(id), name, intent: 'New.', tags: ['b', 'c'], panels: 2 })
  assert.deepEqual(body(after, '/api/v1/control/dashboards'), { items: [now('d1', 'First'), now('d2', 'Second')], total: 2, next: null })
  assert.deepEqual(body(after, '/api/v1/control/dashboards/d1'), { dashboard: now('d1', 'First'), number: 3, revision: 'r-d1', current: true, view: 'full', spec: spec('d1', 'First') })
  assert.deepEqual(after.answers['GET /api/v1/monitors?filter=all'], before.answers['GET /api/v1/monitors?filter=all'])
  assert.deepEqual([after.frozenAt, after.source, Object.keys(after.answers)], [before.frozenAt, before.source, Object.keys(before.answers)])
  // Another set of dashboards is another recording.
  assert.throws(() => reworded(before, [spec('d1', 'First')]), /takes a new recording/)
  assert.throws(() => reworded(before, [spec('d1', 'First'), spec('d3', 'Third')]), /takes a new recording/)
})
