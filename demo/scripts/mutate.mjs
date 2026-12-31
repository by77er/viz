// Breaks sources one mutant at a time and reports which test caught each: what scripts/mutants.mjs and frozen/scripts/mutants.mjs
// share. AGENTS.md "Tests must have teeth".
//
// It edits files in place, so it refuses to run inside a git work tree (a mutant caught in a commit ships). A copy with everything
// the tests import beside it, from the repository's root, with the engines built and demo/'s packages installed:
//
//   C=$(mktemp -d) && cp -a --parents demo/{src,test,scripts,frozen,*.ts,*.json,*.jsonc} contracts {dashboard,anomaly,edge,query,shard,ledger}/src \
//     ruler/{src,contracts-proposal} engine/{wasm,wasm-query}/js app/serve.json app/src/lib design-system/project "$C" && \
//     ln -s "$PWD/demo/node_modules" "$C/demo/" && cd "$C/demo"
//
// then `node scripts/mutants.mjs [name filter]` for the generator and the feeder, and, once `node frozen/scripts/frozen.mjs
// snapshot` has made the snapshot, `node frozen/scripts/mutants.mjs [name filter]` for the frozen Worker and its recorder. With
// `--check` in place of the filter each only says whether its mutants still apply to the source; that runs in a checkout too.
//
// The unmutated tests run first and have to pass: in a copy that lacks something, every mutant would seem caught. Only a test
// that ran and failed kills a mutant; a suite that did not load or finish gave no result, and the mutant counts as alive.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The titles of the vitest tests that fail in `cwd`: [] when all pass, null when there is no result. */
export function vitestFailures(cwd, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'viz-demo-mutant-'))
  const out = join(dir, 'report.json')
  try {
    // A module cache of its own, so that no run is served the previous mutant's code.
    execFileSync('npx', ['vitest', 'run', ...args, '--maxWorkers=2', '--reporter=json', `--outputFile=${out}`, '--fsModuleCachePath', join(dir, 'cache')], { cwd, stdio: 'ignore', timeout: 600_000 })
    return []
  } catch {
    try {
      const failed = JSON.parse(readFileSync(out, 'utf8')).testResults.flatMap((f) => f.assertionResults.filter((a) => a.status === 'failed').map((a) => a.title))
      return failed.length ? failed : null
    } catch {
      return null
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The same for one file of `node --test`. A file that does not load is reported under its own name, which is no test's. */
export function nodeTestFailures(cwd, file) {
  try {
    execFileSync('node', ['--test', '--test-reporter=tap', file], { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 })
    return []
  } catch (e) {
    const failed = [...String(e.stdout).matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]).filter((title) => !title.endsWith(file))
    return failed.length ? failed : null
  }
}

/**
 * Runs `mutants` ([name, text in the file, what replaces it, file under `root`]) whose name holds `filter`, each against
 * `suiteOf(file)`, one of the caller's functions that return as the two above do. Returns the exit code: 0 when all are killed.
 */
export function runMutants({ root, mutants, suiteOf, filter }) {
  if (filter === '--check') createRequire(import.meta.url)('../../deploy/ci/mutants-check.cjs')(root, mutants.map(([name, from, to, file]) => ({ name, edits: [[file, from, to]] })))
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'pipe' })
    console.error('Refusing to mutate sources inside a git work tree. Copy them first (the head of this script says how).')
    return 2
  } catch {
    // Not a work tree (or no git): a copy. Go on.
  }
  const chosen = mutants.filter(([name]) => !filter || name.includes(filter))
  for (const suite of new Set(chosen.map(([, , , file]) => suiteOf(file)))) {
    const failed = suite()
    if (failed?.length === 0) continue
    console.error(`the unmutated tests ${failed === null ? 'gave no result' : `fail: ${failed.join('; ')}`}; nothing was mutated`)
    return 2
  }
  console.log('the unmutated tests pass')
  let killed = 0
  for (const [name, from, to, file] of chosen) {
    const path = join(root, file)
    const original = readFileSync(path, 'utf8')
    if (original.split(from).length !== 2) throw new Error(`mutant "${name}": its text is not in ${file} exactly once`)
    let failed = null
    try {
      // A function, so that `$` in a mutant's text is not read as a replacement pattern.
      writeFileSync(path, original.replace(from, () => to))
      failed = suiteOf(file)()
    } finally {
      writeFileSync(path, original)
    }
    if (failed?.length) killed++
    console.log(`${failed?.length ? 'killed  ' : 'SURVIVED'} ${name} — ${failed === null ? 'NO RESULT: the suite did not load or finish; rerun' : failed.length ? `${failed.length} failed, e.g. "${failed[0]}"` : 'every test passes'}`)
  }
  console.log(`${killed} of ${chosen.length} killed`)
  return killed === chosen.length ? 0 : 1
}
