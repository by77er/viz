// Breaks the frozen Worker's safety properties one at a time (D97: it ends at EXPIRES_AT, writes
// nothing, says "not in this recording" instead of failing, answers as of its instant, and refuses a
// build whose instants disagree), runs its suite, and reports which test caught each.
// AGENTS.md "Tests must have teeth".
//
// It edits frozen/src in place: run it in a copy outside any git work tree, with the sources the
// Worker imports beside it at the same relative paths (AGENTS.md: a mutant caught in a commit ships):
//
//   mkdir -p /tmp/x && cd <repo> && cp -a --parents demo/{src,frozen,package.json,tsconfig.json} contracts \
//     edge/src engine/wasm-query query/src shard/src app/serve.json design-system/project/tokens.json /tmp/x/ && \
//     ln -s <repo>/demo/node_modules /tmp/x/demo/
//   cd /tmp/x/demo/frozen && node scripts/mutants.mjs [name filter]
//
// Each run gets a module cache of its own, so no run is served the previous mutant's code.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const FROZEN = join(dirname(fileURLToPath(import.meta.url)), '..')

/** [name, text in the file, what replaces it, file under frozen/src/] */
const MUTANTS = [
  ['expiry: the API never ends', '  if (now >= f.expiresAt) return failure(RECORDING_ENDED', '  if (false) return failure(RECORDING_ENDED', 'api.ts'],
  ['expiry: the instant of expiry still answers (> for >=)', '  if (now >= f.expiresAt) return failure(RECORDING_ENDED', '  if (now > f.expiresAt) return failure(RECORDING_ENDED', 'api.ts'],
  ['expiry: the app\'s files are served after it', '    if (now >= f.expiresAt) {', '    if (false) {', 'worker.ts'],
  ['expiry: a deployment without a readable EXPIRES_AT runs for ever', "  if (!Number.isFinite(expiresAt)) throw new Error", "  if (false) throw new Error", 'worker.ts'],
  ['read-only: a write reaches the recorded answers', "  if (req.method !== 'GET' && req.method !== 'HEAD') return readOnly()", '', 'api.ts'],
  ['read-only: the engine routes take any method', "  const methods = kind === 'values' ? ['GET', 'HEAD'] : ['GET', 'HEAD', 'POST']", "  const methods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']", 'api.ts'],
  ['truthful: an unrecorded read is a fault (500)', '  [NOT_RECORDED]: 404,', '  [NOT_RECORDED]: 500,', 'api.ts'],
  ['truthful: an unrecorded read is an empty success', 'const notRecorded = (path: string) => failure(', 'const notRecorded = (path: string) => (void path, json(200, \'{"status":"success","data":[]}\')) || failure(', 'api.ts'],
  ['frozen: an instant query with no time is evaluated now', '      const time = t === null || t === \'\' ? f.frozenAt : parseTime', '      const time = t === null || t === \'\' ? Date.now() : parseTime', 'api.ts'],
  ['frozen: the descriptor drops the instant', 'frozenAt: iso(f.frozenAt), ', '', 'api.ts'],
  ['frozen: a build whose instants disagree is served', '  if (!Number.isFinite(at) || Date.parse(rec.frozenAt) !== at || manifest.frozenAt !== at) throw', '  if (!Number.isFinite(at)) throw', 'worker.ts'],
  ['recording: parameters are looked up in the order sent', '  params.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i))\n', '', 'api.ts'],
  ['recording: the rules filter ignores the type', "(type === null || r.type === (type === 'alert' ? 'alerting' : 'recording'))", 'true', 'api.ts'],
  ['recording: the dashboards filter ignores the tag', '  if (tag) items = items.filter(', '  if (false) items = items.filter(', 'api.ts'],
  ['cost: the engine routes are not limited', '      if (now < f.expiresAt && env.QUERY_RATE && ENGINE_PATHS.test(path)) {', '      if (false) {', 'worker.ts'],
  ['truthful: the end is said as an ISO timestamp', '  return `A recording of the synthetic demo shop, shown until ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hm} UTC. Nothing is served here any more.`', '  return `A recording of the synthetic demo shop, shown until ${d.toISOString()}.`', 'api.ts'],
  // Review 2 (D97): the ended page (B1), where the metrics begin (M2), and the notice (n2).
  ['ended: the page has no viewport, so a phone shrinks it (B1)', '<meta name="viewport" content="width=device-width, initial-scale=1">', '', 'ended.ts'],
  ['ended: the page is plain text (B1)', "  'Content-Type': 'text/html; charset=utf-8',", "  'Content-Type': 'text/plain; charset=utf-8',", 'ended.ts'],
  ['ended: a colour is typed by hand, not the token (B1)', '--ink:${ink[t]}', '--ink:#000000', 'ended.ts'],
  ['ended: the dark theme gets the light colours (B1)', '`@media (prefers-color-scheme:dark){:root{${vars(\'dark\')}}}`', '`@media (prefers-color-scheme:dark){:root{${vars(\'light\')}}}`', 'ended.ts'],
  ['ended: the text is not at body size (B1)', "${font(typeStyle('body'))}", "${font(typeStyle('small'))}", 'ended.ts'],
  ['ended: its font is not served after the end (B1)', '      if (path === ENDED_FONT_PATH && (request.method === \'GET\' || request.method === \'HEAD\')) return file(env, request, path, serve.headers.asset)\n', '', 'worker.ts'],
  ['ended: the API\'s paths get the page, not their JSON (B1)', "    if (path.startsWith('/api/') || path.startsWith('/loki/')) {", "    if (now < f.expiresAt && (path.startsWith('/api/') || path.startsWith('/loki/'))) {", 'worker.ts'],
  ['descriptor: where the metrics begin is left out (M2)', 'heldFrom: iso(f.heldFrom), ', '', 'api.ts'],
  ['notice: the data is not said to be synthetic (n2)', "export const NOTICE = 'A recording of the synthetic demo shop'", "export const NOTICE = 'A recording of the demo shop'", 'api.ts'],
  // Review 3 (D97): the ended page's gutter and words.
  ['ended: the wide gutter is the narrow one (N3-3)', "padding:${length(space, 'space-8')} ${length(space, 'space-6')}", "padding:${length(space, 'space-8')} ${length(space, 'space-4')}", 'ended.ts'],
  ['ended: the gutter does not narrow on a phone (N3-3)', "    `@media (max-width:${narrow}){main{padding-inline:${length(space, 'space-4')}}}`,\n", '', 'ended.ts'],
  ['ended: the sentence says "this demo" again, without "synthetic" (N3-2)', 'A recording of the synthetic demo shop, shown until', 'This demo was a recording of the demo shop, shown until', 'api.ts'],
  ['files: a document is served without the robots header', "  for (const [k, v] of Object.entries(NO_INDEX)) out.set(k, v)\n", '', 'worker.ts'],
]

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: FROZEN, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the sources first (see above).')
  process.exit(2)
} catch {
  // Not a work tree (or no git): a copy. Go on.
}

const originals = new Map()
const results = []
try {
  for (const [name, from, to, file] of MUTANTS) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue
    const src = join(FROZEN, 'src', file)
    if (!originals.has(src)) originals.set(src, readFileSync(src, 'utf8'))
    const original = originals.get(src)
    if (!original.includes(from)) throw new Error(`mutant "${name}": text not found in ${file}`)
    // A function, so that `$` in a mutant's text is not read as a replacement pattern.
    writeFileSync(src, original.replace(from, () => to))
    let killed = false
    let failed = ''
    const dir = mkdtempSync(join(tmpdir(), 'viz-frozen-mutant-'))
    const out = join(dir, 'report.json')
    try {
      execFileSync('npx', ['vitest', 'run', '--config', 'frozen/vitest.config.ts', '--maxWorkers=2', '--reporter=json', `--outputFile=${out}`, '--fsModuleCachePath', join(dir, 'cache')], { cwd: join(FROZEN, '..'), stdio: 'ignore', timeout: 600_000 })
    } catch {
      // Only a test that ran and failed kills a mutant; a suite that did not load gave no result.
      try {
        const report = JSON.parse(readFileSync(out, 'utf8'))
        const titles = report.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status === 'failed').map((a) => a.title))
        killed = titles.length > 0
        failed = killed ? `${titles.length} failed, e.g. "${titles[0]}"` : '(no test failed: the suite did not load or run)'
      } catch {
        failed = '(NO RESULT: the suite did not finish; rerun)'
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
      writeFileSync(src, original)
    }
    results.push({ name, killed, failed })
    console.log(`${killed ? 'killed  ' : 'SURVIVED'} ${name}${failed ? ` — ${failed}` : ''}`)
  }
} finally {
  for (const [src, text] of originals) writeFileSync(src, text)
}
const survived = results.filter((r) => !r.killed)
console.log(`${results.length - survived.length} of ${results.length} killed`)
process.exit(survived.length ? 1 : 0)
