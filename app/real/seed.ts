/**
 * Writes known data into the real viz API with real Remote Write requests:
 *
 *   every series of the development mock (mock/data.ts), sample for sample, so the same query
 *   can be asked of the mock and of the real API and the answers compared: 128 series of
 *   counters, a classic histogram, gauges with a 12-minute gap and `up`, and the 200
 *   `viz_synthetic_series` gauges of e2e/measure.cjs's 200-series case.
 *
 * The window is 2026-11-18 08:00 to 14:00 UTC, which holds the e2e suites' fixed window
 * (09:30 to 12:30, lib.cjs) with room for `rate(...[5m])`, zooming out and the picker. With
 * --until-now it is the six hours before now, for a person who wants to look around: a
 * dashboard shows the last hours.
 *
 *   node --import tsx real/seed.ts [--until-now] [--base http://127.0.0.1:8851] [--keys real/.wrangler/keys.json]
 *
 * It also creates the mock's dashboards (mock/dashboards.ts) in the control plane: with the admin key, and with an agent's
 * key where the mock says an agent wrote the dashboard.
 *
 * The keys are read from the keys file (real/stack.mjs writes it) and never printed.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { SCRAPE_INTERVAL as SCRAPE, syntheticStorage } from '../mock/data'
import { agentOf, SEED_DASHBOARDS } from '../mock/dashboards'
import { remoteWriteBody, remoteWriteHeaders, type WriteSeries } from './remoteWrite'

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback
}
const HERE = path.dirname(new URL(import.meta.url).pathname)
const BASE = arg('base', process.env.VIZ_REAL_BASE ?? 'http://127.0.0.1:8851')
const KEYS = arg('keys', path.join(HERE, '.wrangler', 'keys.json'))

export const SEED_FROM = Date.UTC(2026, 10, 18, 8, 0) / 1000
export const SEED_TO = Date.UTC(2026, 10, 18, 14, 0) / 1000
const TO = process.argv.includes('--until-now') ? Math.floor(Date.now() / 1000 / SCRAPE) * SCRAPE : SEED_TO
const FROM = TO - (SEED_TO - SEED_FROM)
const SLICE = 30 * 60

async function main() {
  const keys = JSON.parse(readFileSync(KEYS, 'utf8')) as { write: string; admin?: string }
  if (!keys.admin) throw new Error('the keys file has no admin key: start the stack again (node real/stack.mjs stop; node real/stack.mjs start)')
  await keepTheWindow(keys.admin)
  const mock = syntheticStorage().all()
  let requests = 0
  let samples = 0
  for (let from = FROM - SCRAPE; from < TO; from += SLICE) {
    const to = Math.min(from + SLICE, TO)
    const series: WriteSeries[] = []
    for (const s of mock) {
      const got = s.samples(from, to)
      if (got.length) series.push({ labels: s.labels, samples: got.map((x) => [x.t * 1000, x.v]) })
    }
    const body = remoteWriteBody(series)
    let res: Response | null = null
    for (let attempt = 0; attempt < 5; attempt++) {
      res = await fetch(`${BASE}/api/v1/write`, { method: 'POST', headers: remoteWriteHeaders(keys.write), body })
      if (res.status !== 429 && res.status < 500) break
      const wait = Number(res.headers.get('Retry-After') ?? '1')
      await res.arrayBuffer()
      await new Promise((r) => setTimeout(r, Math.min(10, wait) * 1000))
    }
    const text = await res!.text()
    if (res!.status !== 204 && res!.status !== 200) throw new Error(`write ${new Date(from * 1000).toISOString()}: HTTP ${res!.status} ${text.slice(0, 300)}`)
    requests++
    const n = series.reduce((a, s) => a + s.samples.length, 0)
    samples += n
    console.log(`wrote ${new Date(from * 1000).toISOString().slice(11, 16)}..${new Date(to * 1000).toISOString().slice(11, 16)}: ${series.length} series, ${n} samples, ${body.length} bytes -> ${res!.status}`)
  }
  console.log(`seed: ${requests} Remote Write requests, ${samples} samples`)
  await seedDashboards(keys.admin)
}

type Answer = { status: number; json: { code?: string; detail?: string; outcome?: string; kv?: string; lint?: unknown[]; key?: { id: string }; secret?: string } | null }

async function control(method: string, route: string, key: string, body: unknown): Promise<Answer> {
  const res = await fetch(`${BASE}/api/v1/control${route}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as Answer['json'] }
}
async function mustControl(method: string, route: string, key: string, body: unknown): Promise<Answer> {
  const r = await control(method, route, key, body)
  if (r.status >= 300) throw new Error(`${method} ${route}: HTTP ${r.status} ${r.json?.code ?? ''} ${r.json?.detail ?? ''}`)
  return r
}

/**
 * The window is a fixed day and this stack's clock is the machine's, so the tenant keeps its samples as long as control allows
 * (ten years). With the default, 30 days, its maintenance deletes each file as soon as it is flushed once the day is older than
 * that, and queries answer from what is not flushed yet: correct, and not what the mock says.
 */
async function keepTheWindow(admin: string) {
  const r = await mustControl('PUT', '/settings/retention', admin, { value: { metric_samples_days: 3650 } })
  if (r.json?.outcome === 'unchanged') return // the seed was run before
  if (r.json?.kv !== 'published') throw new Error(`the retention was stored and is not published (kv: ${r.json?.kv}): start the stack again`)
}

/**
 * The mock's dashboards (mock/dashboards.ts), created in the real control plane through its own
 * API (`POST /api/v1/control/dashboards`, which validates each spec with the dashboard model),
 * so the same read requests can be sent to both and the answers compared (e2e/contract.cjs,
 * e2e/real.cjs). The one an agent wrote in the mock is created by an agent here too, because the
 * app marks what an agent wrote; an agent may create a dashboard only while the tenant's settings
 * say so, and that setting and the agent's key are put back when the dashboards are there.
 * A dashboard that is already there (the seed was run before) is left as it is.
 */
async function seedDashboards(admin: string) {
  let created = 0
  const create = async (d: (typeof SEED_DASHBOARDS)[number], key: string) => {
    const { status, json } = await control('POST', '/dashboards', key, { spec: d.spec, message: d.message, ...(d.owner !== null ? { owner: d.owner } : {}) })
    if (status === 201) created++
    else if (!(status === 409 && json?.code === 'dashboard-exists')) throw new Error(`create dashboard ${d.spec.metadata.id}: HTTP ${status} ${json?.code ?? ''} ${json?.detail ?? ''}`)
    if (status === 201 && json?.lint?.length) console.log(`  ${d.spec.metadata.id}: ${json.lint.length} lint warning(s)`)
  }
  for (const d of SEED_DASHBOARDS) {
    const agent = agentOf(d.spec.metadata.id)
    if (!agent) {
      await create(d, admin)
      continue
    }
    await mustControl('PUT', '/settings/general', admin, { value: { agentsMayApply: true } })
    const made = await mustControl('POST', '/keys', admin, { name: agent, scopes: ['dashboards:apply'], kind: 'agent' })
    try {
      await create(d, made.json!.secret!)
    } finally {
      await mustControl('DELETE', `/keys/${made.json!.key!.id}`, admin, { confirmName: agent })
      await mustControl('PUT', '/settings/general', admin, { value: {} })
    }
  }
  console.log(`seed: ${created} dashboards created, ${SEED_DASHBOARDS.length - created} already there`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
