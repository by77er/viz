// Breaks the feeder's safety properties (it stops by itself at EXPIRES_AT; it sends nothing
// timestamped at or after it) and the generator's determinism one at a time, runs the suite, and
// reports which test caught each. AGENTS.md "Tests must have teeth".
//
// It edits demo/src in place: run it in a copy outside any git work tree (AGENTS.md: a mutant caught
// in a commit ships), e.g.
//
//   cp -a demo /tmp/x/demo && cd /tmp/x/demo && node scripts/mutants.mjs [name filter]
//
// Each run gets a module cache of its own, so no run is served the previous mutant's code.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEMO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

/** [name, text in the file, what replaces it, file under src/] */
const MUTANTS = [
  ['deadline: the feeder never expires', '  return now >= at\n', '  return false\n', 'feeder.ts'],
  ['deadline: the deadline itself is still live (> instead of >=)', '  return now >= at\n', '  return now > at\n', 'feeder.ts'],
  ['deadline: a missing EXPIRES_AT counts as no deadline', "  if (typeof expiresAt !== 'string' || expiresAt.trim() === '') return true", "  if (typeof expiresAt !== 'string' || expiresAt.trim() === '') return false", 'feeder.ts'],
  ['deadline: an EXPIRES_AT that does not parse counts as no deadline', '  if (!Number.isFinite(at)) return true', '  if (!Number.isFinite(at)) return false', 'feeder.ts'],
  ['deadline: a tick does not check the deadline', "  if (expired(now, env.EXPIRES_AT)) return { sent: false, reason: 'expired' }\n", '', 'feeder.ts'],
  ['deadline: the minute sent is the one that is running, not the one that ended', '  const minute = Math.floor(now / MINUTE) * MINUTE - MINUTE\n', '  const minute = Math.floor(now / MINUTE) * MINUTE\n', 'feeder.ts'],
  ['deadline: a slow tick that crosses the deadline keeps sending', "    if (expired(clock(), env.EXPIRES_AT)) return Promise.resolve(new Response(null, { status: 499, statusText: 'not sent: past EXPIRES_AT' }))\n", '', 'feeder.ts'],
  ['determinism: the generator ignores its seed', '  let h = mix(seed ^ 0x9e3779b9)', '  let h = mix(0x9e3779b9)', 'rng.ts'],
  ['determinism: a draw depends on the wall clock', '  return h / 4294967296\n', '  return ((h + (Date.now() & 1)) >>> 0) / 4294967296\n', 'rng.ts'],
  ['schedule: the payments incident is a minute shorter', 'fromMinute: 20, toMinute: 32', 'fromMinute: 20, toMinute: 31', 'schedule.ts'],
  ['schedule: the database incident runs every hour', 'everyHours: 3, hourOffset: 1', 'everyHours: 1, hourOffset: 1', 'schedule.ts'],
]

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEMO_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy demo/ first (see above).')
  process.exit(2)
} catch {
  // Not a work tree (or no git): a copy. Go on.
}

const originals = new Map()
const results = []
try {
  for (const [name, from, to, file] of MUTANTS) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue
    const src = join(DEMO_DIR, 'src', file)
    if (!originals.has(src)) originals.set(src, readFileSync(src, 'utf8'))
    const original = originals.get(src)
    if (!original.includes(from)) throw new Error(`mutant "${name}": text not found in ${file}`)
    // A function, so that `$` in a mutant's text is not read as a replacement pattern.
    writeFileSync(src, original.replace(from, () => to))
    let killed = false
    let failed = ''
    const dir = mkdtempSync(join(tmpdir(), 'viz-demo-mutant-'))
    const out = join(dir, 'report.json')
    try {
      execFileSync('npx', ['vitest', 'run', '--maxWorkers=2', '--reporter=json', `--outputFile=${out}`, '--fsModuleCachePath', join(dir, 'cache')], { cwd: DEMO_DIR, stdio: 'ignore', timeout: 600_000 })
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
