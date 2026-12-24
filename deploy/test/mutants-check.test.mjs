// Every mutation harness of the repository still applies: a change that rewrites the text a mutant replaces leaves that mutant
// unable to run, and the property it guarded unguarded, without any test failing (in December 2026, 61 mutants of 14 harnesses had
// gone that way, and one harness ran none of its mutants because it stopped at the first such one). Each harness's `--check` runs
// and writes nothing and fails when one of its mutants no longer applies (deploy/ci/mutants-check.cjs, or its Python equivalent);
// this runs them all, whatever component a change is in. When one fails here: re-point the mutant named at the changed text, so
// that it breaks the same property again, and run it on a copy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../lib/common.mjs'

const HARNESSES = [
  'anomaly/scripts/mutants.mjs',
  'app/e2e/mutants.cjs',
  'app/e2e/mutants-dashboards.cjs',
  'app/e2e/mutants-keys.cjs',
  'app/e2e/mutants-layers.cjs',
  'app/e2e/mutants-monitors.cjs',
  'app/e2e/mutants-spacing.cjs',
  'control/scripts/mutants.mjs',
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
