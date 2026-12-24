// Asks a running Grafana (start.sh) for every query of dashboard.json from each data source, the way its
// panels do, and compares the frames it would draw. Then draws the dashboard and keeps the images.
//
//   node check.mjs http://127.0.0.1:PORT FROM TO [--shortest NAME] [--shots DIR] SOURCE OTHER [OTHER …]
//
// FROM and TO are milliseconds since 1970. --shortest: that source writes `le="1"` where the others write
// `le="1.0"`; series are then paired by number. --shots needs Playwright (PLAYWRIGHT=<path of its module>).
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf(`--${name}`)
  return i < 0 ? undefined : args.splice(i, 2)[1]
}
const shortest = flag('shortest')
const shots = flag('shots')
const [grafana, from, to, first, ...others] = args
const dashboard = JSON.parse(readFileSync(new URL('dashboard.json', import.meta.url), 'utf8'))

async function frames(source, panel) {
  const queries = panel.targets.map((t) => ({
    refId: t.refId, datasource: { type: 'prometheus', uid: source }, expr: t.expr.replaceAll('$job', '.+'), legendFormat: t.legendFormat, format: t.format ?? 'time_series',
    range: true, instant: false, intervalMs: 5000, maxDataPoints: 400,
  }))
  const r = await fetch(`${grafana}/api/ds/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries, from, to }) })
  const body = await r.json()
  if (!r.ok) throw new Error(`${source}: HTTP ${r.status} ${JSON.stringify(body).slice(0, 400)}`)
  const out = new Map()
  for (const [refId, { error, frames }] of Object.entries(body.results)) {
    if (error) throw new Error(`${source} ${refId}: ${error}`)
    for (const f of frames) {
      const [times, values] = f.data.values
      if (!times?.length) continue
      const field = f.schema.fields[1]
      const labels = { ...field.labels }
      if (labels.le !== undefined) labels.le = labels.le === '+Inf' ? 'Infinity' : String(Number(labels.le))
      out.set(`${refId} ${JSON.stringify(labels)}`, { name: field.config?.displayNameFromDS ?? field.name, points: times.map((t, i) => [t, values[i]]), nan: f.data.entities })
    }
  }
  return out
}

let different = 0
console.log('| Panel | Compared with | Series | Points | Different |')
console.log('|---|---|---|---|---|')
for (const panel of dashboard.panels) {
  const a = await frames(first, panel)
  for (const other of others) {
    const b = await frames(other, panel)
    let n = 0
    let wrong = 0
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const [x, y] = [a.get(k), b.get(k)]
      n += x?.points.length ?? 0
      const same = x && y && JSON.stringify(x.points) === JSON.stringify(y.points) && (other === shortest || x.name === y.name)
      if (!same) {
        wrong++
        if (wrong <= 3) console.error(`${panel.title}: ${k}: ${JSON.stringify(x)?.slice(0, 200)} and ${JSON.stringify(y)?.slice(0, 200)}`)
      }
    }
    if (a.size === 0) wrong++
    different += wrong
    console.log(`| ${panel.title} | ${other} | ${a.size} | ${n} | ${wrong} |`)
  }
}
console.log(different === 0 ? '\nno difference' : `\n${different} differences`)

if (shots) {
  mkdirSync(shots, { recursive: true })
  const { chromium } = (await import(process.env.PLAYWRIGHT ?? 'playwright')).default
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const problems = []
  page.on('response', async (r) => r.url().includes('/api/ds/query') && r.status() >= 400 && problems.push(`${r.status()} ${(await r.text()).slice(0, 200)}`))
  for (const source of [first, ...others]) {
    await page.goto(`${grafana}/d/latency?kiosk&var-source=${source}&from=${from}&to=${to}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(4000)
    await page.screenshot({ path: join(shots, `${source}.png`) })
  }
  await browser.close()
  console.log(problems.length ? `failed panel queries: ${problems.join('; ')}` : 'every panel query answered')
  different += problems.length
}
process.exit(different === 0 ? 0 : 1)
