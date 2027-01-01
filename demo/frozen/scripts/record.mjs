/**
 * `frozen.mjs record`: the stage's answers at the instant (`FROZEN_AT` in wrangler.jsonc), as recording/recording.json and
 * recording/live-queries.json. Run from demo/frozen/ any time before the instant; it waits.
 *
 *   node scripts/frozen.mjs record --state DIR [--settle 90]
 *
 * DIR holds the stage's `url` and the keys of demo/scripts/demo.mjs; only reader.key asks for what is recorded, and each key file
 * is used once to ask the stage for its own name. In order:
 *   1. a rehearsal at once: every request of requests.mjs, so that a mistake in the list is found before the instant, not at it
 *   2. for the last minutes, the monitors' list every four seconds (WATCH_MS says why)
 *   3. at the instant, the requests marked `instant`, together: the set is taken again when an evaluation fell between two answers
 *   4. `--settle` seconds later, the others and the metric reads
 *   5. every raw answer to DIR/recorded-<instant>/, then the checks, then the two files
 * The instant does not come back: a request that fails is asked again within seconds, and a failed check is reported after
 * everything has been written.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const KEY_RE = /viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}/
const CLOCK = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }
/** The six requests a browser would have in flight at most. */
const IN_FLIGHT = 6
/**
 * How long before the instant the monitors' list is first read, and how often. The ruler keeps the time of each evaluation in memory
 * and writes it down every five minutes. When nobody asks for a while the memory goes, and the list then says that a monitor was
 * evaluated minutes ago although it is evaluated every minute. Two evaluations while somebody reads put that right. Ten seconds
 * between two reads are too long: on the stage a rehearsal so recorded evaluations 136 s old, and reads 12 s apart said 276, 48 and
 * 300 s. With reads 4 s apart no time was older than 59 s for three minutes (measured on Cloudflare, 2026-12-24).
 */
const WATCH_MS = 150_000
const WATCH_EVERY_MS = 4_000
/** A request that failed, or that the stage was too busy for, is asked again after these waits. */
const RETRY_MS = [300, 1000, 3000]

/** Runs `job` over `items`, at most IN_FLIGHT at a time; the results in the items' order. */
async function each(items, job) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await job(items[i])
    }
  }))
  return out
}

/** One list of requests, and what follows from their answers: [{ path, status, type, body }]. */
export async function take(ask, list) {
  const first = await each(list, (r) => ask(r.get))
  const more = new Set()
  list.forEach((r, i) => {
    if (r.then && first[i].status === 200) for (const p of r.then(JSON.parse(first[i].body))) more.add(p)
  })
  return [...first, ...(await each([...more], ask))]
}

/** What the stage said on a path; null when it did not answer it, or answered with a refusal (which need not be JSON). */
const said = (answers, path) => {
  const a = answers.find((x) => x.path === path)
  return a?.status === 200 ? JSON.parse(a.body) : null
}

/** Whether the monitors' list and documents are of one moment: no evaluation fell between two of the answers. */
export function ofOneMoment(answers) {
  const list = said(answers, '/api/v1/monitors?filter=all')
  return !!list && list.monitors.every((m) => {
    const doc = said(answers, `/api/v1/monitors/${m.id}`)?.monitor
    return doc && doc.state === m.state && doc.lastEvaluationMs === m.lastEvaluationMs
  })
}

/**
 * The recording from the stage's answers. A monitor's history says who did something by the key ("key:<id>"), and a dashboard by
 * the key's name, which is what people read. Here every such id becomes the key's name, so that no key's id is public.
 * @param answers what `take` gave
 * @param names   subject → name
 */
export function recordingOf({ frozenAt, source, answers, names, canonical }) {
  const out = {}
  const refused = []
  for (const { path, status, type, body: raw } of answers) {
    let body = raw
    for (const [subject, name] of Object.entries(names)) body = body.replaceAll(`"${subject}"`, JSON.stringify(name))
    const why =
      status !== 200 ? `answered HTTP ${status}`
      : KEY_RE.test(body) ? 'holds something shaped like a viz key'
      : /"key:/.test(body) ? 'names a key by its id'
      : /\.workers\.dev/.test(body) ? 'holds a workers.dev address'
      : null
    if (why) refused.push(`${path} ${why}`)
    else out[canonical('GET', new URL(path, 'https://x'))] = { status, type: type.split(';')[0].trim() || 'application/json', body }
  }
  return { recording: { frozenAt, source, answers: out }, refused }
}

/** What the scene must hold for the demo to show something alive at `T` (in milliseconds): the sentences of what is missing. */
export function sceneProblems(answers, T) {
  const list = said(answers, '/api/v1/monitors?filter=all')?.monitors ?? []
  const problems = []
  if (!list.length) problems.push('no monitors')
  for (const m of list) if (m.lastEvaluationMs === null || ['unknown', 'warming', 'error', 'no_data'].includes(m.state)) problems.push(`"${m.name}" is ${m.state}${m.lastEvaluationMs === null ? ', never evaluated' : ''}`)
  for (const m of list) if (m.lastEvaluationMs !== null && T - m.lastEvaluationMs > 2 * m.intervalMs) problems.push(`"${m.name}" was last evaluated ${Math.round((T - m.lastEvaluationMs) / 1000)} s before the instant`)
  if (!list.some((m) => m.state === 'firing')) problems.push('no monitor is firing')
  if (!list.some((m) => m.state === 'ok')) problems.push('no monitor is quiet')
  for (const a of answers) if (a.path.startsWith('/api/search?') && a.status === 200 && !(JSON.parse(a.body).traces ?? []).length) problems.push(`no trace found by ${a.path}`)
  return problems
}

/** `clock` and `fetch` are a test's own. */
export async function record({ at, state, settleMs, requests, liveQueries, canonical, outDir, log, clock = CLOCK, fetch = globalThis.fetch }) {
  const url = readFileSync(join(state, 'url'), 'utf8').trim()
  const key = (file) => readFileSync(join(state, file), 'utf8').trim()
  const once = async (k, path) => {
    try {
      const r = await fetch(url + path, { headers: { Authorization: `Bearer ${k}`, 'User-Agent': 'viz-demo/1' }, redirect: 'error' })
      return { path, status: r.status, type: r.headers.get('content-type') ?? '', body: await r.text() }
    } catch (e) {
      return { path, status: 0, type: '', body: `no answer: ${e?.message ?? e}` }
    }
  }
  const asking = (k) => async (path) => {
    let a = await once(k, path)
    for (const wait of RETRY_MS) {
      if (a.status !== 0 && a.status !== 429 && a.status < 500) break
      await clock.sleep(wait)
      a = await once(k, path)
    }
    return a
  }
  const ask = asking(key('reader.key'))
  const T = Date.parse(at)
  if (!Number.isFinite(T) || T % 60_000 !== 0) throw new Error(`record: FROZEN_AT ${at} is not a whole minute`)
  if (clock.now() > T + 5000) throw new Error(`record: ${at} is past; set FROZEN_AT in wrangler.jsonc to an instant to come`)

  // Whose key did what, by the name control gave it: control's own subject for the key, and the id that the key carries, by which
  // the ruler names it.
  const names = {}
  let named = 0
  for (const file of readdirSync(state).filter((f) => f.endsWith('.key'))) {
    const k = key(file)
    const r = await asking(k)('/api/v1/control/whoami')
    const who = r.status === 200 ? JSON.parse(r.body) : null
    if (!who?.name) continue
    named++
    names[who.subject] = who.name
    names[`key:${k.split('_')[1]}`] = who.name
  }
  const S = T / 1000
  const all = requests(S)
  const problems = (answers) => recordingOf({ frozenAt: at, source: '', answers, names, canonical }).refused

  // The rehearsal asks for the hour that has been, so that every request has data.
  const now = Math.floor(clock.now() / 60_000) * 60 - 120
  const early = problems([...(await take(ask, requests(now))), ...(await each(liveQueries(now), ask))])
  for (const p of early) log(`record: rehearsal: ${p}`)
  log(`record: rehearsal ${early.length ? `found ${early.length} problems; mend requests.mjs or the stage and start again before ${at}` : 'passed'}; ${named} keys named`)

  for (let t = T - WATCH_MS; t < T; t += WATCH_EVERY_MS) {
    if (t < clock.now()) continue
    await clock.sleep(t - clock.now())
    await once(key('reader.key'), '/api/v1/monitors?filter=all')
  }
  await clock.sleep(Math.max(0, T - clock.now()))
  let instant
  for (let i = 0; i < 6; i++) {
    const t0 = clock.now()
    instant = await take(ask, all.filter((r) => r.when === 'instant'))
    const whole = ofOneMoment(instant)
    log(`record: ${instant.length} answers of the instant, asked ${t0 - T} to ${clock.now() - T} ms after it${whole ? '' : '; an evaluation fell between them, asking again'}`)
    if (whole) break
  }
  await clock.sleep(Math.max(0, T + settleMs - clock.now()))
  const settled = await take(ask, all.filter((r) => r.when === 'settled'))
  const live = await each(liveQueries(S), ask)
  log(`record: ${settled.length} answers and ${live.length} metric reads, ${Math.round((clock.now() - T) / 1000)} s after the instant`)

  const answers = [...instant, ...settled]
  const raw = join(state, `recorded-${at.replace(/[^0-9TZ]/g, '')}`)
  mkdirSync(raw, { recursive: true, mode: 0o700 })
  writeFileSync(join(raw, 'answers.json'), JSON.stringify({ at, names, answers, live }), { mode: 0o600 })

  const build = said(answers, '/api/v1/status/buildinfo')?.data ?? {}
  const { recording, refused } = recordingOf({ frozenAt: at, source: `the demo stage, viz ${build.version ?? 'of an unknown version'}${build.revision ? ` (${build.revision})` : ''}, asked at ${at} with a read-only key`, answers, names, canonical })
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'recording.json'), JSON.stringify(recording, null, 1) + '\n')
  writeFileSync(join(outDir, 'live-queries.json'), JSON.stringify(live.map(({ path, status, body }) => ({ path, status, body: status === 200 ? JSON.parse(body) : body }))) + '\n')
  const bad = [...refused, ...live.filter((l) => l.status !== 200).map((l) => `${l.path} answered HTTP ${l.status}`), ...sceneProblems(answers, T)]
  log(`record: ${Object.keys(recording.answers).length} answers, ${JSON.stringify(recording).length} bytes, and ${live.length} metric reads written; the raw answers are in ${raw}`)
  if (bad.length) throw new Error(`record: written, but:\n  ${bad.join('\n  ')}`)
}
