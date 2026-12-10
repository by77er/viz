// App mutants for the recording mode (D97), applied one at a time to a copy of app/ outside the
// work tree (AGENTS.md: never in place). Each run gets a fresh vitest module cache.
//   node scripts/recording-mutants.mjs <copy of app/> [name filter]   (the copy's node_modules may be a symlink; dashboard/,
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
  ['notice: the instant is left out', 'src/shell/AppShell.tsx', '  return `${mode.notice} as of ${momentText(ms / 1000, ms)}\\u00a0${zoneName(LOCAL, ms)}.`', '  return `${mode.notice}.`'],
  // Review 2 (D97): the refusals, the recording's window, nothing read as live, no whoami, a limit said once.
  ['notice: the zone may wrap away from its time (n1)', 'src/shell/AppShell.tsx', '\\u00a0${zoneName(LOCAL, ms)}', ' ${zoneName(LOCAL, ms)}'],
  ['refusal: it carries the critical mark (M1)', 'src/shell/RecordingRefusal.tsx', '<p className="vz-empty-title">{words.title}</p>', '<p className="vz-empty-title"><span className="vz-mark" data-state="critical" />{words.title}</p>'],
  ['refusal: it shows the API\'s path and type (M1)', 'src/shell/RecordingRefusal.tsx', '<p data-testid={`${testId}-text`}>{words.text}</p>', '<p data-testid={`${testId}-text`}>{words.text} {(error as Error).message}</p>'],
  ['refusal: an unknown dashboard guesses deletion (m2)', 'src/shell/RecordingRefusal.tsx', "'This recording holds the shop\\'s dashboards; this link names none of them.'", "'It may have been deleted, or the link may be another tenant\\'s.'"],
  ['refusal: the count is left out (M1)', 'src/shell/RecordingRefusal.tsx', "count !== null ? `This demo recorded ${counted(count, 'monitor')}; this link names another.` :", ''],
  ['presets: 7 d offered on a recording (M2)', 'src/explore/TimeRangeField.tsx', '  if (heldFromMs === null) return [...PRESETS]', '  return [...PRESETS]'],
  ['range: Show earlier moves past the recording\'s start (M2)', 'src/explore/TimeRangeField.tsx', '    if (start <= first + 0.5) return null\n', ''],
  ['range: Show earlier is not held at the start (M2)', 'src/explore/TimeRangeField.tsx', '    if (start - half < first) return [absoluteSpec(first), absoluteSpec(first + (end - start))]\n', ''],
  ['range: a range before the recording is not said (M2)', 'src/explore/TimeRangeField.tsx', '  if (startSec >= first - 0.5) return null', '  return null'],
  ['range: a range wholly before reads as partial (M2)', 'src/explore/TimeRangeField.tsx', '  if (endSec <= first + 0.5) return `This range is before the recording, which starts ${begins}.`\n', ''],
  ['clock: a start after the instant is taken (M2)', 'src/lib/clock.ts', ' && fromMs < frozenAt ?', ' ?'],
  ['descriptor: a heldFrom after the instant is taken (M2)', 'src/api/public.ts', 'Date.parse(o.heldFrom) < Date.parse(o.frozenAt)', 'true'],
  ['range text: "(now)" on a recording (m1)', 'src/lib/timeInput.ts', '(isFrozen() ? " (the recording\'s end)" : \' (now)\')', "' (now)'"],
  ['age: monitors "evaluated … ago" on a recording (m1)', 'src/monitors/Status.tsx', '  if (!frozen) return age\n', '  return age\n'],
  ['session: whoami asked of a recording (m4)', 'src/shell/session.tsx', '  if (pub && frozenAtMs(pub) !== null) return { pub, outcome: null }\n', ''],
  ['limit: refused panels are never asked again (m3)', 'src/dashboards/store.ts', '    for (const [id, s] of [...this.states]) if (!s.waiting && isLimited(s.error)) this.reload(id)\n', ''],
  ['limit: asked again before Retry-After (m3)', 'src/dashboards/store.ts', '    const wait = error.retryAfterMs ?? LIMITED_RETRY_MS', '    const wait = 0'],
  ['limit: not said once for the page (m3)', 'src/dashboards/store.ts', '    if (limited > 0 && this.limit) s.limited =', '    if (false) s.limited ='],
  ['limit: Explore calls a limit "busy" (m3)', 'src/api/errors.ts', '      if (error instanceof PromApiError && error.status === 429) return `Run the query again in ${seconds(error.retryAfterMs ?? 60_000)}.`\n', ''],
  // Review 3 (D97): a range before the recording said once, and the limit in a banner.
  ['facts: "all answered" for a range before the recording (N3-1)', 'src/dashboards/LoadSummary.tsx', '      ) : before ? (', '      ) : false ? ('],
  ['limit: said in the small facts line, not a banner (N3-4)', 'src/dashboards/LoadSummary.tsx', '<div className="vz-banner" data-testid="limited-line">', '<div data-testid="limited-line">'],
  ['limit: the banner carries a status mark (N3-4)', 'src/dashboards/LoadSummary.tsx', '      <p>\n        {limited.error.message}', '      <span className="vz-mark" data-state="warn" />\n      <p>\n        {limited.error.message}'],
  ['range: Show later moves past the instant', 'src/explore/TimeRangeField.tsx', '    if (end >= now - 0.5) return null\n', ''],
  ['range: Show later is not held at the instant', 'src/explore/TimeRangeField.tsx', "    if (end + half >= now) return [absoluteSpec(now - (end - start)), 'now']\n", ''],
  ['range: a To after the instant is taken', 'src/explore/TimeRangeField.tsx', '  if (!frozen || resolveTimeSpec(to, nowMs / 1000) <= nowMs / 1000 + 0.5) return null', '  return null'],
  ['monitor text: "Not acknowledged" on a demo', 'src/monitors/model.ts', ": readOnly ? '' : 'Not acknowledged.'}", ": 'Not acknowledged.'}"],
]
const only = process.argv[3]
const run = only ? M.filter(([name]) => name.includes(only)) : M
let killed = 0
for (const [name, file, from, to] of run) {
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
console.log(`${killed} of ${run.length} killed`)
