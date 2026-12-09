// App mutants for the recording mode (D97), applied one at a time to a copy of app/ outside the
// work tree (AGENTS.md: never in place). Each run gets a fresh vitest module cache.
//   node scripts/recording-mutants.mjs <copy of app/>   (the copy's node_modules may be a symlink; dashboard/,
//   design-system/ and contracts/ beside it). Temporary files go under VIZ_SCRATCH, or the system's temp directory.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const APP = process.argv[2]
const M = [
  ['clock: "now" is the wall clock on a recording', 'src/lib/clock.ts', 'export const now = (): number => frozenAt ?? Date.now()', 'export const now = (): number => Date.now()'],
  ['clock: a recording is never frozen', 'src/lib/clock.ts', 'export const isFrozen = (): boolean => frozenAt !== null', 'export const isFrozen = (): boolean => false'],
  ['age: a recorded result says "updated just now"', 'src/explore/waiting.tsx', '  if (frozen) return <span data-testid="age">· as recorded</span>\n', ''],
  ['identity: a recording may acknowledge', 'src/shell/session.tsx', "export const RECORDING_SCOPES = ['read', 'dashboards:read', 'monitors:read']", "export const RECORDING_SCOPES = ['read', 'dashboards:read', 'monitors:read', 'monitors:ack']"],
  ['errors: a recording\'s refusal is a fault', 'src/api/errors.ts', "  if (RECORDING_TYPES.includes(errorType)) return 'recording'", "  if (RECORDING_TYPES.includes(errorType)) return 'server'"],
  ['errors: not_recorded reads as a fault to report', 'src/api/errors.ts', "  return 'This demo is a recording of one instant, and it holds no answer for this request. Nothing failed.", "  return 'The API failed on its side; report it. This demo is a recording of one instant, and it holds no answer for this request. Nothing failed."],
  ['descriptor: any landing is taken, another site\'s too', 'src/api/public.ts', "/^\\/(?!\\/)[^\\s\\\\]*$/.test(o.landing)", 'true'],
  ['descriptor: an unreadable instant is taken', 'src/api/public.ts', "    if (typeof o.frozenAt !== 'string' || !Number.isFinite(Date.parse(o.frozenAt))) return null\n", ''],
  ['notice: the instant is left out', 'src/shell/AppShell.tsx', '  return `${mode.notice} as of ${momentText(ms / 1000, ms)} ${zoneName(LOCAL, ms)}.`', '  return `${mode.notice}.`'],
  ['range: Show later moves past the instant', 'src/explore/TimeRangeField.tsx', '    if (end >= now - 0.5) return null\n', ''],
  ['range: Show later is not held at the instant', 'src/explore/TimeRangeField.tsx', "    if (end + half >= now) return [absoluteSpec(now - (end - start)), 'now']\n", ''],
  ['range: a To after the instant is taken', 'src/explore/TimeRangeField.tsx', '  if (!frozen || resolveTimeSpec(to, nowMs / 1000) <= nowMs / 1000 + 0.5) return null', '  return null'],
  ['monitor text: "Not acknowledged" on a demo', 'src/monitors/model.ts', ": readOnly ? '' : 'Not acknowledged.'}", ": 'Not acknowledged.'}"],
]
let killed = 0
for (const [name, file, from, to] of M) {
  const p = join(APP, file), orig = readFileSync(p, 'utf8')
  if (!orig.includes(from)) { console.log(`MISSING  ${name}`); continue }
  writeFileSync(p, orig.replace(from, to))
  const dir = mkdtempSync(join(process.env.VIZ_SCRATCH ?? tmpdir(), 'viz-appmut-'))
  let failed = []
  try {
    execFileSync('npx', ['vitest', 'run', '--maxWorkers=2', '--reporter=json', `--outputFile=${dir}/r.json`, `--fsModuleCachePath=${dir}/cache`], { cwd: APP, stdio: 'ignore' })
  } catch {}
  try {
    const r = JSON.parse(readFileSync(`${dir}/r.json`, 'utf8'))
    for (const f of r.testResults) for (const a of f.assertionResults) if (a.status === 'failed') failed.push(`${f.name.split('/src/')[1]}: ${a.title}`)
  } catch { failed = ['(no report: the run died)'] }
  writeFileSync(p, orig)
  if (failed.length && !failed[0].startsWith('(')) killed++
  console.log(`${failed.length && !failed[0].startsWith('(') ? 'killed  ' : 'SURVIVED'} ${name} — ${failed.length} failed${failed.length ? `, e.g. ${failed[0]}` : ''}`)
}
console.log(`${killed} of ${M.length} killed`)
