// Mutation check for the janitor's registration-before-writes changes (D61; spec/README.md F16
// and F15): break one at a time, run the tests that should notice, expect them to FAIL, restore.
// The older janitor mutants are in stack/scripts/mutants.mjs (`npm run mutants`).
//   node scripts/mutants.mjs [substring of a mutant name]       (from janitor/, in a COPY)
//   node scripts/mutants.mjs --check                             only check that every pattern applies
//
// The tests a chosen mutant names must first pass without it: any failure below counts as a kill, so
// a copy whose tests cannot start would kill every mutant. When they do not pass, it exits with 2.
//
// AGENTS.md (Evidence): never in place in the shared checkout; the script refuses to run inside
// a git checkout. Copy `contracts/`, `janitor/`, `shard/`, `ledger/`, `flush/`, `compact/`,
// `publisher/`, `control/test/` and `engine/wasm/` (each with a link to its node_modules) elsewhere.
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const check = process.argv[2] === '--check'
if (!check && existsSync(`${ROOT}.git`)) {
  console.error(`mutants: ${ROOT} is a git checkout. Run this on a copy in a scratch directory (AGENTS.md, Evidence).`)
  process.exit(2)
}

const F = 'src/janitor.ts'
// No module cache: it may serve the previous mutant's code (AGENTS.md, Shared machine).
const W = '--maxWorkers=2 --no-fsModuleCache'
const T = { registration: `npx vitest run ${W} test/registration.test.ts`, signals: `npx vitest run ${W} test/signals.test.ts` }
// [name, file, from, to, tests]
const mutants = [
  ['D61: the sweep counts a committed incarnation (F15 back)', F, '  const newer = w.loggedIncarnation !== undefined ? w.loggedIncarnation > inc : w.incarnation > inc && w.seq > 0', '  const newer = w.incarnation > inc', T.registration],
  ["D61: the sweep keeps D30's rule (a logged unit of the newer incarnation; F16 back)", F, '  const newer = w.loggedIncarnation !== undefined ? w.loggedIncarnation > inc : w.incarnation > inc && w.seq > 0', '  const newer = w.incarnation > inc && w.seq > 0', T.registration],
  ['D61: the sweep skips ensureStream (F16 back)', F, '  if (env.SHARD) {', '  if (false) {', T.registration],
  ['D61: a shard without ensureStream stops the sweep (m-6)', F, '        out.ensured.push({ shard, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) })', '        throw e', T.registration],
  // review m-1 (design/reviews/signals-end-to-end.md): an unreadable trace_days or log_days stops that signal only
  ['m-1: an unreadable signal field refuses the whole record, metrics included (the fix undone)', F, "  return { status: 'ok', policy, source: 'record', ...(reasons.length ? { unreadable: reasons } : {}),", "  if (reasons.length) return unreadable(reasons[0]!)\n  return { status: 'ok', policy, source: 'record',", T.signals],
  ['m-1: an unreadable signal field falls back to the default (fails open)', F, '    reasons.push(`${k} is ${JSON.stringify(x)}, not a positive integer`)\n    return null', '    return DEFAULT_SIGNAL_DAYS', T.signals],
  ['m-1: an unreadable signal is expired as if it kept no days', F, '    if (keepDays === null) continue\n', '', T.signals],
  ['m-1: only trace_days is checked; a bad log_days is taken as a number or the default', F, "log_days: signal('log_days') }", "log_days: typeof (rec as Record<string, unknown>).log_days === 'number' ? ((rec as Record<string, unknown>).log_days as number) : DEFAULT_SIGNAL_DAYS }", T.signals],
  ['m-1: a partly unreadable record is not reported (no hourly look, no marker)', F, '  if (read.unreadable) {', '  if (false) {', T.signals],
]
if (check) (await import('../../deploy/ci/mutants-check.cjs')).default(`${ROOT}janitor`, mutants.map(([name, file, from, to]) => ({ name, edits: [[file, from, to]] })), { first: true })

/** The output of a command that failed, or null. */
const failure = (tests) => {
  try {
    execSync(tests, { cwd: `${ROOT}janitor`, stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
    return null
  } catch (e) {
    return String(e.stdout) + String(e.stderr)
  }
}

const only = process.argv[2]
const chosen = mutants.filter(([name]) => !only || name.includes(only))
if (chosen.length === 0) {
  console.error(`no mutant is chosen by ${JSON.stringify(process.argv.slice(2))}`)
  process.exit(2)
}
for (const tests of new Set(chosen.map((m) => m[4]))) {
  const out = failure(tests)
  if (out === null) continue
  console.error(`the unmutated tests fail (${tests}):\n${out.split('\n').filter((l) => /FAIL|×|[Ee]rror|not found/.test(l)).slice(0, 8).join('\n') || out.slice(0, 800)}`)
  process.exit(2)
}
let survived = 0
let missing = 0
for (const [name, file, from, to, tests] of chosen) {
  const path = `${ROOT}janitor/${file}`
  const original = readFileSync(path, 'utf8')
  if (!original.includes(from)) {
    console.log(`NOT APPLIED  ${name} (pattern not found in ${file})`)
    missing++
    continue
  }
  writeFileSync(path, original.replace(from, () => to))
  let out
  try {
    out = failure(tests)
  } finally {
    writeFileSync(path, original)
  }
  const failed = out !== null
  const detail = failed ? [...out.matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1]).slice(0, 2).join(' | ') || (out.match(/Error: .*/)?.[0] ?? '') : ''
  if (!failed) survived++
  console.log(`${failed ? 'KILLED  ' : 'SURVIVED'}  ${name}${detail ? `  ← ${detail}` : ''}`)
}
console.log(survived + missing === 0 ? 'all mutants killed' : `${survived} survived, ${missing} not applied`)
process.exit(survived + missing === 0 ? 0 : 1)
