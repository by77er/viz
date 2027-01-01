// Breaks the app's recording mode (design D97) one property at a time, runs the unit suite for each, and reports which test caught
// it. AGENTS.md "Tests must have teeth". Two kinds matter most: that a recording never reads as live, and that a live deployment
// is not changed by any of this.
//
//   node scripts/recording-mutants.mjs [name filter]
//   node scripts/recording-mutants.mjs --check   runs nothing: every mutant still applies to the source (deploy/ci/mutants-check.cjs)
//
// It edits the app it is part of in place, so run it from a copy outside any git work tree, with contracts/, dashboard/, design-system/ (its
// dist/ generated) and ruler/openapi.json beside it; its node_modules may be a link to a directory of that name. The unmutated
// suite runs first and has to pass: in a copy that lacks something, every mutant would seem caught. Each run gets a module cache
// of its own, so none is served the previous mutant's code.
// Temporary files go under VIZ_SCRATCH, or the system's temp directory.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

/** [name, file, text in the file, what replaces it] */
const MUTANTS = [
  ['live: a 429 is asked again by itself', 'src/api/errors.ts', 'isFrozen() && e instanceof PromApiError && e.status === 429', 'e instanceof PromApiError && e.status === 429'],
  ['limit: a short wait is a busy API\'s', 'src/api/errors.ts', "errorKind(error) !== 'busy' || isLimited(error)", "errorKind(error) !== 'busy'"],
  ['live: a date far away carries its year', 'src/lib/timeInput.ts', '(isFrozen() && (y !==', '(true && (y !=='],
  ['live: any error in the common envelope is read as a refusal', 'src/api/client.ts', "b.status === 'error' && RECORDING_REFUSALS.includes(b.errorType as string) ?", "b.status === 'error' ?"],
  ['live: "/" opens another page than Explore', 'src/router.tsx', "    throw redirect({ to: '/explore' })\n", "    throw redirect({ to: '/dashboards' })\n"],
  ['clock: "now" is the wall clock on a recording', 'src/lib/clock.ts', 'recording()?.frozenAt ?? Date.now()', 'Date.now()'],
  ['clock: a recording is never frozen', 'src/lib/clock.ts', 'export const isFrozen = (): boolean => recording() !== null', 'export const isFrozen = (): boolean => false'],
  ['descriptor: its examples are not read', 'src/lib/recording.ts', "words(x?.title) && words(x?.query) ? [{ title: x.title, q: x.query }] : []", '[]'],
  ['descriptor: an example without a query is offered', 'src/lib/recording.ts', 'words(x?.title) && words(x?.query) ?', 'words(x?.title) ?'],
  ['descriptor: any landing is taken, another site\'s too', 'src/lib/recording.ts', " && /^\\/(?!\\/)[^\\s\\\\]*$/.test(o.landing) ?", ' ?'],
  ['descriptor: an unreadable instant is taken', 'src/lib/recording.ts', ' || !Number.isFinite(frozenAt)', ''],
  ['descriptor: one that does not say it is read-only is taken', 'src/lib/recording.ts', 'o.readOnly !== true || ', ''],
  ['descriptor: metrics that begin after the instant are taken', 'src/lib/recording.ts', 'heldFrom: heldFrom < frozenAt ? heldFrom : null,', 'heldFrom: Number.isFinite(heldFrom) ? heldFrom : null,'],
  ['landing: "/" opens Explore, empty', 'src/router.tsx', '    if (landing) {', '    if (landing && false) {'],
  ['session: a key the tab held is kept', 'src/shell/session.tsx', "    if (recorded) {\n      writeKey('')\n      writeIdentity(null)\n    }\n", ''],
  ['session: nothing is shown until whoami is answered', 'src/shell/session.tsx', "(recorded ? { status: 'in', identity: recordingIdentity(recorded) } : readKey() !== ''", "(readKey() !== ''"],
  ['identity: a recording may acknowledge', 'src/shell/session.tsx', "scopes: ['read', 'dashboards:read', 'monitors:read'] }\n}", "scopes: ['read', 'dashboards:read', 'monitors:read', 'monitors:ack'] }\n}"],
  ['notice: the instant is left out', 'src/shell/RecordingBanner.tsx', ', recorded ${instantText(r.frozenAt, readerNowMs)}. Not', '. Not'],
  ['notice: that nothing is live goes unsaid', 'src/shell/RecordingBanner.tsx', ' Not live, read-only.`', '`'],
  ['notice: the instant may break over two lines', 'src/shell/RecordingBanner.tsx', ".replaceAll(' ', '\\u00a0')", ''],
  ['notice: it is an alert, not a note', 'src/shell/RecordingBanner.tsx', '<div role="note"', '<div role="alert"'],
  ['errors: a refusal is a fault', 'src/api/errors.ts', "  if (isRecordingRefusal(error)) return 'recording'\n", ''],
  ['errors: not_recorded reads as a fault to report', 'src/api/errors.ts', '  return `This demo is a recording of one instant, and it holds no answer for this request. Nothing failed.', '  return `The API failed on its side; report it. This demo is a recording of one instant, and it holds no answer for this request. Nothing failed.'],
  ['errors: the ruler\'s client does not know a refusal', 'src/api/monitors.ts', '  throw recordingRefusal(r.body, r.status, r.retryAfterMs) ?? new PromApiError(', '  throw new PromApiError('],
  ['refusal: it carries the critical mark', 'src/shell/RecordingRefusal.tsx', '<p className="vz-empty-title">{words.title}</p>', '<p className="vz-empty-title"><span className="vz-mark" data-state="critical" />{words.title}</p>'],
  ['refusal: it shows the API\'s path and type', 'src/shell/RecordingRefusal.tsx', '<p data-testid={`${testId}-text`}>{words.text}</p>', '<p data-testid={`${testId}-text`}>{words.text} {(error as Error).message}</p>'],
  ['refusal: an unknown dashboard guesses deletion', 'src/shell/RecordingRefusal.tsx', "'This recording holds the shop\\'s dashboards; this link names none of them.'", "'It may have been deleted, or the link may be another tenant\\'s.'"],
  ['refusal: the count is left out', 'src/shell/RecordingRefusal.tsx', "count !== null ? `This recording has ${counted(count, 'monitor')}; this link names another.` :", ''],
  ['age: a recorded result says "updated just now"', 'src/explore/waiting.tsx', '  if (frozen) return <span data-testid="age">· as recorded</span>\n', ''],
  ['age: a monitor was evaluated "… ago"', 'src/monitors/Status.tsx', '  if (!frozen) return age\n', '  return age\n'],
  ['range: "(now)" at a recording\'s end', 'src/lib/timeInput.ts', '(isFrozen() ? " (the recording\'s end)" : \' (now)\')', "' (now)'"],
  ['range: 7 d is offered', 'src/explore/TimeRangeField.tsx', '  if (heldFromMs === null) return [...PRESETS]\n  return PRESETS.filter(', '  return [...PRESETS]\n  return PRESETS.filter('],
  ['range: Show earlier moves past the start', 'src/explore/TimeRangeField.tsx', '    if (start <= first + 0.5) return null\n', ''],
  ['range: Show earlier is not held at the start', 'src/explore/TimeRangeField.tsx', '    if (start - half < first) return [absoluteSpec(first), absoluteSpec(first + (end - start))]\n', ''],
  ['range: Show later moves past the instant', 'src/explore/TimeRangeField.tsx', '    if (end >= now - 0.5) return null\n', ''],
  ['range: Show later is not held at the instant', 'src/explore/TimeRangeField.tsx', "    if (end + half >= now) return [absoluteSpec(now - (end - start)), 'now']\n", ''],
  ['range: a To after the instant is taken', 'src/explore/TimeRangeField.tsx', '  if (!frozen || resolveTimeSpec(to, nowMs / 1000) <= nowMs / 1000 + 0.5) return null', '  return null'],
  ['range: one that reaches before the recording is not said', 'src/explore/TimeRangeField.tsx', '  if (startSec >= first - 0.5) return null', '  return null'],
  ['range: one wholly before it reads as partial', 'src/explore/TimeRangeField.tsx', '  if (endSec <= first + 0.5) return `This range is before the recording, which starts ${begins}.`\n', ''],
  ['limit: refused panels are never asked again', 'src/dashboards/store.ts', '    for (const [id, s] of [...this.states]) if (!s.waiting && isLimited(s.error)) this.reload(id)\n', ''],
  ['limit: asked again before Retry-After', 'src/dashboards/store.ts', '    const wait = error.retryAfterMs ?? LIMITED_RETRY_MS', '    const wait = 0'],
  ['limit: not said once for the page', 'src/dashboards/store.ts', '    if (limited > 0 && this.limit) {', '    if (false) {'],
  ['limit: said in the small facts line, not a banner', 'src/dashboards/LoadSummary.tsx', '<div className="vz-banner" data-testid="limited-line">', '<div data-testid="limited-line">'],
  ['limit: the banner carries a status mark', 'src/dashboards/LoadSummary.tsx', '      <p>\n        {limited.error.message}', '      <span className="vz-mark" data-state="warn" />\n      <p>\n        {limited.error.message}'],
  ['facts: "all answered" for a range before the recording', 'src/dashboards/LoadSummary.tsx', '      ) : before ? (', '      ) : false ? ('],
  ['refusal: a monitor is refused in other words than a dashboard', 'src/shell/RecordingRefusal.tsx', "`This recording has ${counted(count, 'monitor')}; this", "`This demo recorded ${counted(count, 'monitor')}; this"],
  ['date: one that could be read as another year\'s goes without its year', 'src/lib/timeInput.ts', ' || Math.abs(ms - nowMs) > FAR)', ')'],
  ['date: a reader in another year is not told the recording\'s', 'src/lib/timeInput.ts', '(y !== wallOf(Date.now(), zone).y || Math', '(Math'],
  ['date: a result\'s head leaves out the day of the recording\'s last hours, as if it were today', 'src/lib/timeInput.ts', 'isFrozen() ? Date.now() : nowMs', 'nowMs'],
  ['limit: a page\'s one query is never asked again', 'src/shell/Limited.tsx', 'const timer = setTimeout(ask, wait)', 'const timer = setTimeout(() => {}, wait)'],
  ['limit: a query is asked again after the page has moved on', 'src/shell/Limited.tsx', 'cancel: () => clearTimeout(timer)', 'cancel: () => {}'],
  ['limit: the seconds run inside the announced words', 'src/shell/Limited.tsx', 'Asked again ${aboutWords(error.retryAfterMs ?? LIMITED_RETRY_MS)}.`}', 'Asked again in ${left}.`}'],
  ['limit: the seconds are announced too', 'src/shell/Limited.tsx', '<p aria-hidden="true" data-testid="query-limited-left">', '<p role="status" data-testid="query-limited-left">'],
  ['limit: when the query goes again is not said', 'src/shell/Limited.tsx', '${error.message} Asked again ${aboutWords(error.retryAfterMs ?? LIMITED_RETRY_MS)}.', '${error.message}'],
  ['limit: a monitor\'s chart reads it as a failure', 'src/monitors/ChartFailure.tsx', '  if (isLimited(error) && againAt !== null) return <LimitedState error={error} retryAt={againAt} />\n', ''],
  ['monitor: any refusal of its chart says that it cannot be checked', 'src/monitors/ChartFailure.tsx', 'words={refusedForWhatItAsks(error) ? ', 'words={true ? '],
  ['monitor: a range too long says that it cannot be checked', 'src/api/errors.ts', "['query', 'unsupported'].includes", "['query', 'unsupported', 'limit', 'resolution'].includes"],
  ['monitor: that nobody has it goes unsaid', 'src/monitors/MonitorPage.tsx', "!monitor.acknowledged ? 'Not acknowledged. '", "!monitor.acknowledged && !recorded ? 'Not acknowledged. '"],
  ['monitor: who has it goes unsaid', 'src/monitors/MonitorPage.tsx', '{recorded && doneText && (', '{false && ('],
  ['note: a list of links is prose', 'src/dashboards/Note.tsx', 'leadsOn(b) ? (', 'false ? ('],
  ['note: the words after a link are not one block', 'src/dashboards/Note.tsx', '        <span>\n          <Inline line={line} parts={rest} />\n        </span>', '        <Inline line={line} parts={rest} />'],
  ['note: one link makes a list of sentences a list of links', 'src/dashboards/Note.tsx', 'b.lines.every((l)', 'b.lines.some((l)'],
  ['link: the app\'s own address opens a new tab', 'src/shell/AppLink.tsx', 'if (own || u.origin === origin) return', 'if (own) return'],
  ['link: another site\'s address that begins with the app\'s is its own', 'src/shell/AppLink.tsx', 'u.origin === origin) return', 'href.startsWith(origin)) return'],
  ['link: whatever this origin serves opens in the tab that has the key', 'src/shell/AppLink.tsx', 'PAGES.includes(u.pathname) ?', 'true ?'],
  ['link: a page is known by how its path begins', 'src/shell/AppLink.tsx', 'PAGES.includes(u.pathname) ?', 'PAGES.some((p) => u.pathname.startsWith(p)) ?'],
  ['link: "//elsewhere" is taken for a path of the app', 'src/shell/AppLink.tsx', '/^\\/(?![/\\\\])/.test(href)', "href.startsWith('/')"],
]

const APP = resolve(import.meta.dirname, '..')
const filter = process.argv[2]
if (filter === '--check') (await import('../../deploy/ci/mutants-check.cjs')).default(APP, MUTANTS.map(([name, ...edit]) => ({ name, edits: [edit] })))
try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: APP, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy app/ and what stands beside it first (see above).')
  process.exit(2)
} catch {
  // Not a work tree (or no git): a copy. Go on.
}

const UNLOADED = 'did not load'

/** The tests that fail as the copy stands ("file: title", or "file: did not load"), or null when the suite gave no result. */
function failing() {
  const dir = mkdtempSync(join(process.env.VIZ_SCRATCH ?? tmpdir(), 'viz-app-mutant-'))
  try {
    // A test may take 30 s, so that a busy machine does not fail one that a mutant did not touch.
    execFileSync('npx', ['vitest', 'run', '--maxWorkers=2', '--testTimeout=30000', '--reporter=json', `--outputFile=${dir}/report.json`, `--fsModuleCachePath=${dir}/cache`], { cwd: APP, stdio: 'ignore' })
  } catch {
    // Some test failed, and the report says which; or the suite did not load or finish, and there is no report.
  }
  try {
    const report = JSON.parse(readFileSync(`${dir}/report.json`, 'utf8'))
    return report.testResults.flatMap((f) => (f.assertionResults.length ? f.assertionResults.filter((a) => a.status === 'failed').map((a) => `${relative(APP, f.name)}: ${a.title}`) : f.status === 'failed' ? [`${relative(APP, f.name)}: ${UNLOADED}`] : []))
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const unmutated = failing()
if (unmutated === null || unmutated.length) {
  console.error(`the unmutated suite ${unmutated === null ? 'gave no result' : `fails: ${unmutated.join('; ')}`}; nothing was mutated`)
  process.exit(2)
}
console.log('the unmutated suite passes')

const run = filter ? MUTANTS.filter(([name]) => name.includes(filter)) : MUTANTS
let killed = 0
for (const [name, file, from, to] of run) {
  const path = join(APP, file)
  const original = readFileSync(path, 'utf8')
  if (original.split(from).length !== 2) throw new Error(`mutant "${name}": its text is not in ${file} exactly once`)
  // A function, so that `$` in a mutant's text is not read as a replacement pattern.
  writeFileSync(path, original.replace(from, () => to))
  let failed = null
  try {
    failed = failing()
  } finally {
    writeFileSync(path, original)
  }
  // A test has to have run and failed: a file that no longer loads says that the mutant is broken, not that a test caught it.
  const caught = failed?.filter((x) => !x.endsWith(UNLOADED)) ?? []
  if (caught.length) killed++
  console.log(`${caught.length ? 'killed  ' : 'SURVIVED'} ${name} — ${failed === null ? 'NO RESULT: the suite did not finish; rerun' : caught.length ? `${caught.length} failed, e.g. ${caught[0]}` : failed.length ? `NO RESULT: ${failed[0]}` : 'every test passes'}`)
}
console.log(`${killed} of ${run.length} killed`)
process.exit(killed === run.length ? 0 : 1)
