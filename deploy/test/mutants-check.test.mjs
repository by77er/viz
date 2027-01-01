// Every mutation harness of the repository still applies: a change that rewrites the text a mutant replaces leaves that mutant
// unable to run, and the property it guarded unguarded, without any test failing (in December 2026, 61 mutants of 14 harnesses had
// gone that way, and one harness ran none of its mutants because it stopped at the first such one). Each harness's `--check` runs
// and writes nothing and fails when one of its mutants no longer applies (deploy/ci/mutants-check.cjs, or its Python equivalent);
// this runs them all, whatever component a change is in. When one fails here: re-point the mutant named at the changed text, so
// that it breaks the same property again, and run it on a copy.
//
// And every harness first shows that the tests pass without a mutant; a run whose tests could not start proves nothing. A harness
// that counts any failure as a kill gives a broken copy a perfect score: shard's printed "all mutants killed" in a copy that
// lacked a directory its tests import. The second half of this file runs each harness where no test can start.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { REPO_ROOT } from '../lib/common.mjs'

const HARNESSES = [
  'anomaly/scripts/mutants.mjs',
  'app/e2e/mutants.cjs',
  'app/e2e/mutants-connect.cjs',
  'app/e2e/mutants-dashboards.cjs',
  'app/e2e/mutants-keys.cjs',
  'app/e2e/mutants-layers.cjs',
  'app/e2e/mutants-monitors.cjs',
  'app/e2e/mutants-spacing.cjs',
  'app/scripts/recording-mutants.mjs',
  'control/scripts/mutants.mjs',
  'demo/frozen/scripts/mutants.mjs',
  'demo/scripts/mutants.mjs',
  'deploy/gateway/scripts/mutants.mjs',
  'deploy/scripts/mutants-app.mjs',
  'deploy/scripts/mutants-bootstrap.mjs',
  'deploy/scripts/mutants-ci.mjs',
  'deploy/scripts/mutants-release.mjs',
  'deploy/scripts/mutants-secrets.mjs',
  'deploy/scripts/mutants-smoke.mjs',
  'design-system/tools/mutants.mjs',
  'docs/scripts/mutants.mjs',
  'edge/scripts/mutants.mjs',
  'engine/logql/tools/mutate.py',
  'engine/promql/tools/mutate.py',
  'engine/query/tools/mutants.py',
  'engine/storage/tools/mutants.py',
  'engine/traceql/tools/mutate.py',
  'flush/scripts/mutants.mjs',
  'janitor/scripts/mutants.mjs',
  'ledger/scripts/mutants.mjs',
  'mcp/scripts/mutants.mjs',
  'publisher/tools/mutants.mjs',
  'query/tools/mutants.mjs',
  'ruler/scripts/mutants.mjs',
  'shard/scripts/mutants.mjs',
  'stack/scripts/mutants.mjs',
]

/** Files with the name of a harness that are none, or that nobody runs again. */
const NOT_HARNESSES = {
  'demo/scripts/mutate.mjs': "what both of demo's harnesses run on",
  'deploy/ci/mutants-check.cjs': 'what --check calls',
  'deploy/test/mutants-check.test.mjs': 'this test',
  'design-system/tools/mutants-corpus.mjs': "the list of design-system/tools/mutants.mjs",
  'design-system/reviews/chart-speed/tools/legend-mutants.sh': 'kept with the review it was written for; the chart has changed since',
  'spikes/s8-managed-catalog/mutants.mjs': 'a finished experiment',
}

const tracked = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })

test('every mutation harness in the repository is on the list, and every one on the list exists', { skip: tracked.status !== 0 && 'not a git checkout' }, () => {
  const named = tracked.stdout.split('\n').filter((f) => /(mutant|mutate)[^/]*\.(mjs|cjs|js|ts|py|sh)$/.test(f))
  assert.deepEqual(
    named.filter((f) => !(f in NOT_HARNESSES)).sort(),
    [...HARNESSES].sort(),
    'a new harness gets a --check (deploy/ci/mutants-check.cjs) and a line in HARNESSES; one that is gone loses its line',
  )
})

for (const script of HARNESSES) {
  // A copy of part of the tree (a mutation run's own, say) need not hold every component.
  const skip = !existsSync(join(REPO_ROOT, script)) && `${script} is not in this copy`
  test(`every mutant of ${script} applies to the source as it is`, { skip }, () => {
    const [cmd, args] = script.endsWith('.py') ? ['python3', ['-I']] : ['node', []]
    const r = spawnSync(cmd, [...args, join(REPO_ROOT, script), '--check'], { cwd: join(REPO_ROOT, script.split('/')[0]), encoding: 'utf8', maxBuffer: 64 << 20 })
    assert.equal(r.status, 0, `${r.error?.message ?? ''}${r.stdout}${r.stderr}`)
    assert.match(r.stdout, /^([1-9]\d*) of \1 mutants apply$/m)
  })
}

describe('a harness whose tests cannot start says so, kills no mutant and exits with 2', { concurrency: 4 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'viz-harnesses-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  // The components as they are, without their tests and what they installed or built, and without git (a harness refuses to run in
  // a checkout). Empty directories stand where a harness copies the tests or makes a link to node_modules.
  const tree = join(dir, 'tree')
  const left = /^(\.git|\.wrangler|node_modules|dist|target.*|generated|test|tests|reviews|screenshots|measurements|data)$/
  const parts = [...new Set(HARNESSES.map((h) => h.split('/')[0])), 'compact', 'contracts', 'dashboard'].filter((p) => existsSync(join(REPO_ROOT, p)))
  for (const part of parts) {
    cpSync(join(REPO_ROOT, part), join(tree, part), { recursive: true, filter: (src) => !left.test(basename(src)) })
    for (const empty of ['node_modules', 'test']) mkdirSync(join(tree, part, empty), { recursive: true })
  }
  mkdirSync(join(tree, 'design-system', 'reviews'), { recursive: true })
  // No test, though it lies with them: what the tests of five services hold their answers with. The documentation's harness changes it.
  cpSync(join(REPO_ROOT, 'docs/test/document.mjs'), join(tree, 'docs/test/document.mjs'))
  // The commands that start tests or a build, each of which fails; node and python3 stay, for the harnesses themselves.
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  for (const name of ['npx', 'npm', 'cargo', 'go']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "Error: ${name} cannot start here" >&2\nexit 1\n`)
    chmodSync(join(bin, name), 0o755)
  }
  for (const [i, script] of HARNESSES.entries()) {
    const skip = !existsSync(join(REPO_ROOT, script)) && `${script} is not in this copy`
    test(script, { skip }, async () => {
      // Every name a harness has for its scratch directory; engine/traceql takes it as an argument.
      const scratch = join(dir, `scratch-${i}`)
      mkdirSync(scratch)
      const names = ['TMPDIR', 'VIZ_MUTANT_DIR', 'VIZ_MUTANTS_DIR', 'MUTANT_DIR', 'MUTANT_SCRATCH', 'MUTATE_DIR']
      const env = { ...process.env, ...Object.fromEntries(names.map((n) => [n, scratch])), PATH: `${bin}${delimiter}${process.env.PATH}`, NODE_PATH: '', NODE_TEST_CONTEXT: undefined }
      const [cmd, args] = script.endsWith('.py') ? ['python3', ['-I', join(tree, script)]] : ['node', [join(tree, script)]]
      if (script === 'engine/traceql/tools/mutate.py') args.push(scratch)
      const p = spawn(cmd, args, { cwd: join(tree, script.split('/')[0]), env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 })
      let out = ''
      p.stdout.on('data', (b) => (out += b))
      p.stderr.on('data', (b) => (out += b))
      const code = await new Promise((done) => p.on('close', done))
      assert.ok(code === 2 && /the unmutated (tests|suite)/.test(out), `it must say "the unmutated tests fail" and exit with 2 before its first mutant; it exited with ${code} and said:\n${out.slice(0, 1000)}\n…\n${out.slice(-1000)}`)
    })
  }
})
