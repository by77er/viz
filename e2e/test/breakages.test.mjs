// ops/smoke-breakages.mjs breaks a deployment by replacing text in the sources: each of its cases must still apply. Reads files only.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

test('every fault that the smoke test is tried with still applies to the sources', () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'ops', 'smoke-breakages.mjs'), '--check'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /^18 cases, 0 that no longer apply$/m)
})
