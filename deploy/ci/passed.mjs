#!/usr/bin/env node
// ci.yml's last job, "CI passed": one check that stands for all of them, so that a branch rule can require it by name. Which jobs run
// depends on what a pull request changes (deploy/ci/browsers.mjs) and on what is in the checkout (matrix.mjs); a rule that named a job
// which then does not run would wait for it for ever, and one that names none lets a red pull request be merged.
//
// A job that was skipped passes only when its own list was empty. Any other skip (the job before it failed, a mistake in its `if`)
// is a check that was not made, and fails.
//
//   NEEDS='${{ toJSON(needs) }}' node deploy/ci/passed.mjs
import { pathToFileURL } from 'node:url'

/** The output of `discover` that says what each job has to do. A job not named here always has something to do. */
export const LISTS = { wasm: 'wasm', rust: 'rust', typescript: 'ts', browsers: 'browsers', 'local-stack': 'stack' }

/** `needs` as GitHub gives it → what stops the check from passing, in words; empty when nothing does. */
export function problems(needs) {
  if (needs?.discover?.result !== 'success') return [`discover: ${needs?.discover?.result ?? 'missing'}; what there was to check is not known`]
  const found = []
  for (const [job, { result }] of Object.entries(needs)) {
    if (result === 'success') continue
    const list = needs.discover.outputs?.[LISTS[job]]
    if (result === 'skipped' && list === '[]') continue
    found.push(result === 'skipped' ? `${job}: skipped, although it had something to do` : `${job}: ${result}`)
  }
  return found
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const needs = JSON.parse(process.env.NEEDS)
  for (const [job, { result }] of Object.entries(needs)) console.log(`${result.padEnd(10)} ${job}`)
  const found = problems(needs)
  for (const p of found) console.log(`::error::${p}`)
  process.exitCode = found.length ? 1 : 0
}
