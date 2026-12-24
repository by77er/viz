// The mutation harnesses still apply (review of D98, S1): a change that rewrites the text a mutant replaces leaves that mutant
// unable to run, and the property it guarded unguarded, without any test failing. Each harness's --check changes nothing and
// fails when one of its mutants' texts is not in its file exactly once; this runs them with the other tests.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../lib/common.mjs'

for (const script of ['scripts/mutants-app.mjs', 'gateway/scripts/mutants.mjs', '../docs/scripts/mutants.mjs']) {
  // docs/ may be absent from a checkout made for deploy/ alone; then its harness has nothing to apply to
  const skip = !existsSync(join(DEPLOY_DIR, script)) && `${script} is not in this checkout`
  test(`every mutant of ${script} applies to the source as it is`, { skip }, () => {
    const r = spawnSync('node', [join(DEPLOY_DIR, script), '--check'], { cwd: DEPLOY_DIR, encoding: 'utf8' })
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`)
    assert.match(r.stdout, /(\d+) of \1 mutants apply/)
  })
}
