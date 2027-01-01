// Deterministic data for the fixture dashboard. The recipes are the demonstration charts' (src/chart-demos.js, one source), so the
// reference chart, the fixture and the compositions draw the same numbers.
//   node fixtures/generate.mjs            -> lists the panels
//   node fixtures/generate.mjs pods       -> the JSON for one panel
import { readFileSync } from 'node:fs'
import { demos } from '../src/chart-demos.js'
const root = new URL('..', import.meta.url).pathname
export const dashboard = JSON.parse(readFileSync(root + 'fixtures/dashboard.json', 'utf8'))
export function generate(panel) {
  const spec = panel.recipe === 'many' ? demos.many(panel.series ?? 36, panel.seed ?? 36) : demos[panel.recipe]()
  if (panel.scale) for (const s of spec.series) s.values = s.values.map((v) => (v == null ? null : +(v * panel.scale).toFixed(4)))
  if (panel.unit) spec.unit = panel.unit
  return spec
}
if (process.argv[1] && process.argv[1].endsWith('generate.mjs')) {
  const id = process.argv[2]
  if (!id) for (const p of dashboard.panels) console.log(`${p.id.padEnd(10)} ${p.kind.padEnd(6)} ${String(p.series ?? p.rows ?? p.stats.length).padStart(4)}  ${p.title}`)
  else console.log(JSON.stringify(generate(dashboard.panels.find((p) => p.id === id))))
}
