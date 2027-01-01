#!/usr/bin/env node
// Mutation check for what a deploy asks of the viz it has just deployed (design/DECISIONS.md D120; AGENTS.md, "Tests must have
// teeth"): the checks of the data and the parts (lib/checks.mjs), which
// releases smoke.mjs expects, what it says when nobody checked, the API client under it (lib/cf.mjs), and whether
// the web app draws anything (lib/drawn.mjs, asked by app.mjs before a build is released). Each
// mutant is one text replacement; the test files it names must fail with it. The file is restored after every mutant, also on
// failure. (The smoke test's checks of the web app, the hosts and the docs are mutated by mutants-app.mjs.)
//
//   node scripts/mutants-smoke.mjs [text]   (from deploy/, in a COPY outside any git work tree; with text, only the mutants
//                                            whose name contains it; `re:<pattern>` for a regular expression)
//   node scripts/mutants-smoke.mjs --check  (anywhere, also in the work tree: changes nothing; lists the mutants whose text is
//                                            not in their file exactly once)
//
// The copy needs deploy/ with node_modules linked, contracts/ and app/serve.json (for app.test.mjs, also app/, design-system/ and
// dashboard/). The tests bring their own viz and their own Cloudflare; drawn.test.mjs uses the machine's Chrome, if it has one.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../lib/common.mjs'

const C = 'lib/checks.mjs'
const S = 'smoke.mjs'
const CHECKS = ['test/checks.test.mjs']
const SMOKE = ['test/smoke.test.mjs']
const API = ['test/cf.test.mjs']
const D = 'lib/drawn.mjs'
const DRAWN = ['test/drawn.test.mjs']
const APP = ['test/app.test.mjs']
const MUTANTS = [
  // ── a web app that draws nothing is released ──
  ['drawn: an empty page is drawn', D, "return { ok: false, said: text ?", "return { ok: !text, said: text ?", DRAWN],
  ['drawn: the page that says it stopped working is drawn', D, 'if (heading && ', 'if (words(main) && ', DRAWN],
  ['drawn: a heading alone is drawn', D, 'if (heading && /<(input|button)\\b/.test(main))', 'if (heading)', DRAWN],
  ['drawn: a field anywhere on the page counts', D, '/<(input|button)\\b/.test(main)', '/<(input|button)\\b/.test(root)', DRAWN],
  ['drawn: the page is served without its content security policy', D, "return send('index.html', serve.headers.document)", "return send('index.html', { 'Content-Type': 'text/html' })", DRAWN],
  ['drawn: the API lets anybody in', D, "refuse(path.startsWith('/api/') ? 401 : 404)", 'refuse(404)', DRAWN],
  ['drawn: any path is the page', D, "    refuse(path.startsWith('/api/') ? 401 : 404)\n", "    if (!path.startsWith('/api/')) return send('index.html', serve.headers.document)\n    refuse(401)\n", DRAWN],
  ['drawn: the browser gets this process\'s environment', D, "env: { PATH: process.env.PATH,", 'env: { ...process.env, PATH: process.env.PATH,', DRAWN],
  ['drawn: Chrome\'s sandbox is off for everybody', D, "process.getuid?.() === 0 ? ['--no-sandbox', ...args] : args", "['--no-sandbox', ...args]", DRAWN],
  ['drawn: a page is judged by the first try', D, 'for (let i = 0; i < attempts; i++) {', 'for (let i = 0; i < 1; i++) {', DRAWN],
  ['drawn: a browser that dies is a page that draws nothing', D, 'last = r.error || r.late || !r.out ? { ok: null,', 'last = r.error || r.late || !r.out ? { ok: false,', DRAWN],
  ['drawn: a browser that hangs is waited for', D, 'const timer = setTimeout(() => ((late = true), stop()), timeoutMs)', 'const timer = setTimeout(() => ((late = true), stop()), 20 * timeoutMs)', DRAWN],
  ['drawn: what the browser started outlives it', D, 'process.kill(-child.pid, ', 'process.kill(child.pid, ', DRAWN],
  ['drawn: the browser\'s profile is left behind', D, '    rmSync(home, {', '    if (false) rmSync(home, {', DRAWN],
  ['drawn: a build that draws nothing is released', 'app.mjs', '  if (d.ok === false) throw new Error(', '  if (false) throw new Error(', APP],
  ['drawn: a description that says its page draws nothing is taken', 'lib/app.mjs', '  if (d.draws?.ok === false) problems.push(', '  if (false) problems.push(', APP],
  ['drawn: taking a handed-over build runs its page', 'app.mjs', '    if (from === null) draws = await', '    if (true) draws = await', APP],
  ['drawn: that nobody looked is no warning', 'app.mjs', '  if (!d.ok && process.env.GITHUB_ACTIONS) log(', '  if (false) log(', APP],
  ['drawn: the smoke test does not say that nobody looked', S, "log(`smoke: ${app.draws?.ok ? '' : 'WARNING: '}${drawnWords(app.draws)}`)", "if (app.draws?.ok) log(`smoke: ${drawnWords(app.draws)}`)", ['test/app-http.test.mjs']],
  // ── a viz that keeps, stores or answers nothing passes ──
  ['metrics: samples that do not come back are not missed', C, 'return right === want.size && got.size === want.size ? true :', 'return true ? true :', CHECKS],
  ['metrics: samples nobody wrote are not noticed', C, 'return right === want.size && got.size === want.size ? true :', 'return right === want.size ? true :', CHECKS],
  ['metrics: only the times are compared, not the values', C, 'got.add(`${x.metric.series}@${Math.round(t * 1000)}=${Number(v)}`)', 'got.add([...want].find((w) => w.startsWith(`${x.metric.series}@${Math.round(t * 1000)}=`)))', CHECKS],
  ['logs: lines that do not come back are not missed', C, 'return JSON.stringify(got) === JSON.stringify([...want].sort()) ? true :', 'return true ? true :', CHECKS],
  ['logs and traces: a partial success passes', C, 'return lost > 0 ? `${path} refused', 'return false ? `${path} refused', CHECKS],
  ['traces: a lost span is not missed', C, "    if (JSON.stringify(names) !== JSON.stringify(spans.map((s) => s.name).sort())) return", '    if (names.length === 0) return', CHECKS],
  ['traces: TraceQL is not asked', C, "    const q = await ask('GET', '/api/search',", "    if (names) return true\n    const q = await ask('GET', '/api/search',", CHECKS],
  ['traces: a search that finds every trace passes', C, 'return found.length === 1 && found[0] === traceId(id) ? true :', 'return found.includes(traceId(id)) ? true :', CHECKS],
  ['storage: what is still in the ingest buffer counts as stored', C, "return files > 0 ? { files } : 'they are", "return true ? { files } : 'they are", CHECKS],
  ['storage: rows that are in a file twice are not noticed', C, '    if (count !== lines) return', '    if (count < lines) return', CHECKS],
  ['storage: rows lost on the way to a file are not missed', C, '    if (count !== lines) return', '    if (count === 0) return', CHECKS],
  ['agents: a tool that failed passes', C, '    if (said.result.isError === true) return', '    if (false) return', CHECKS],
  ['agents: what the tool computed is not looked at', C, 'return /\\b42\\b/.test(text) ? true :', 'return true ? true :', CHECKS],
  ['agents: an answer as an event stream is not read', C, "l.startsWith('data:')", "l.startsWith('json:')", CHECKS],
  ['rules: a rule that records nothing passes', C, "return q.body.data?.result?.[0]?.value?.[1] === '1' ? true :", 'return true ? true :', CHECKS],
  ['rules: an old evaluation of the watchdog passes', C, 'return w.lastEvaluationMs !== null && w.lastEvaluationMs >= start ?', 'return w.lastEvaluationMs !== null ?', CHECKS],
  ['a failed check does not fail the smoke test', C, 'return { ok: checks.every((c) => c.ok !== false), checks,', 'return { ok: true, checks,', CHECKS],
  ['a check that breaks takes the others with it', C, '      return failed(name, redact(`the check itself broke: ${e.message}`), Date.now() - start)', '      throw e', ['test/checks.test.mjs']],
  // ── what is not a fault, and what must not be hidden ──
  ['one wrong answer is a failure (a location that still runs the version before)', C, "    if (typeof got !== 'string') return { ok: true, got, ms: Date.now() - start }", "    if (typeof got !== 'string') return { ok: true, got, ms: Date.now() - start }\n    if (got) return { ok: false, last: got, ms: Date.now() - start }", CHECKS],
  ['a signal that is gone passes as switched off', C, '    if (r.status === 404 && mayBeOff) return { off: true }', '    if (r.status === 404) return { off: true }', CHECKS],
  ['a signal that may be off is a failure', C, '    if (r.status === 404 && mayBeOff) return { off: true }\n', '', CHECKS],
  ['a check that was not made passes as made', C, 'const notMade = (name, said) => ({ name, ok: null, said, ms: 0 })', 'const notMade = (name, said) => ({ name, ok: true, said, ms: 0 })', CHECKS],
  ['a key that may not write rules is asked to', C, "mayWrite: (await control).scopes?.includes('monitors:write') === true", 'mayWrite: true', CHECKS],
  ['a key that may write rules is only asked for the watchdog', C, "mayWrite: (await control).scopes?.includes('monitors:write') === true", 'mayWrite: false', CHECKS],
  ['the tenant of the key is named in the log', C, '`whoami knows the key, with', '`whoami knows the key (tenant ${JSON.stringify(r.got)}), with', CHECKS],
  // ── what a check leaves behind ──
  ['the rule of a check stays', C, "      const d = await ask('DELETE', `${MONITORS}/groups/${name}`)", '      const d = { status: 200 }', CHECKS],
  ['the rules of a killed check stay for good', C, "    if (made && start - Number(made[1]) * SECOND > GROUP_LEFT_MS) await ask(", '    if (false) await ask(', CHECKS],
  ['the rule of a check that runs beside this one is deleted', C, "    if (made && start - Number(made[1]) * SECOND > GROUP_LEFT_MS) await ask(", '    if (made) await ask(', CHECKS],
  ["somebody else's rules are deleted", C, "const GROUP = /^viz-deploy-(\\d{10})-[a-z0-9]+$/", 'const GROUP = /viz-deploy-(\\d{10})-[a-z0-9]+$/', CHECKS],
  // ── the key ──
  ['the key is printed by a check that quotes an answer', C, "const redact = (s) => String(s).replace(/viz_[A-Za-z0-9]{1,64}_[A-Za-z0-9_-]{8,}/g, 'viz_…')", 'const redact = (s) => String(s)', CHECKS],
  // The independent review of D120, OPS-2: neither a key that does not work nor a fault that was there before is the release's.
  ['key: one that is refused is not told from a viz in trouble', C, "    if (w.status === 401 || w.status === 403) return { state: 'refused',", "    if (false) return { state: 'refused',", CHECKS],
  ['key: one that lacks a scope is taken as one that works', C, 'return lacks.length ? { state:', 'return false ? { state:', CHECKS],
  ['key: one that worked nowhere is asked for once', C, 'export async function askKey({ base, key, tick = SECOND, tries = 3,', 'export async function askKey({ base, key, tick = SECOND, tries = 1,', CHECKS],
  ['key: OPS2-1, one that was refused before the deploy is not asked again', S, "    if (now.state === 'refused') return", '    if (true) return', SMOKE],
  ['key: OPS2-1, one that is still refused is used after the deploy', S, "  if (earlier?.key?.state === 'refused') {\n", '  if (false) {\n', SMOKE],
  ['key: OPS2-1, whoami out of order after the deploy counts as a refusal', S, "    if (now.state === 'refused') return", "    if (now.state !== 'works') return", SMOKE],
  ['key: OPS2-1, smoke.json does not say that the key was refused', S, '...(result.keyRefused ? { keyRefused: true } : {}), ', '', SMOKE],
  ['key: OPS2-1, no key at all counts as one that is refused', S, "return { why: 'SMOKE_KEY is not set' }", "return { why: 'SMOKE_KEY is not set', keyRefused: true }", SMOKE],
  ['before: the data is written with a key that does not work', S, "const asked = known.state === 'works' || known.state === 'unknown'", 'const asked = true', SMOKE],
  ['before: a viz in trouble is not looked at', S, "const asked = known.state === 'works' || known.state === 'unknown'", "const asked = known.state === 'works'", SMOKE],
  ['before: what an earlier deploy found is left', S, '  rmSync(file, { force: true })\n', '', SMOKE],
  ['before: a check that fails since counts as one that failed before', S, '!dataOk && data.checks.every((c) => c.ok !== false || c.already)', '!dataOk && data.checks.some((c) => c.already)', SMOKE],
  ['before: a page that fails is forgiven with the data', S, 'const asBefore = hostsOk && webOk && docsOk && !dataOk', 'const asBefore = !dataOk', SMOKE],
  ['before: a check that passed then counts as failed then', S, '(earlier?.checks ?? []).filter((c) => c.ok === false).map(', '(earlier?.checks ?? []).map(', SMOKE],
  ['control: an answer that lacks something is quoted, tenant and all', C, 'return `whoami answered 200 without ${', 'return `${answered(w)} without ${', CHECKS],
  ['a deploy without a key says nothing of it', S, '    log(`smoke: WARNING: ${step2.why}: ${NOT_CHECKED}. ${SET_THE_KEY}`)\n', '', SMOKE],
  ['a deploy without a key does not say how to set it', S, '${NOT_CHECKED}. ${SET_THE_KEY}` : ', '${NOT_CHECKED}` : ', SMOKE],
  ['SMOKE_KEY is not used where it is set', S, 'key = process.env.SMOKE_KEY, check = checkData, earlier', 'key, check = checkData, earlier', SMOKE],
  ["the run's summary on GitHub does not show it", S, '    if (process.env.GITHUB_ACTIONS) log(', '    if (false) log(', SMOKE],
  ["deploy.sh's summary does not show it", S, 'return result.dataWhy ? `WARNING, DATA NOT CHECKED: ', 'return result.dataWhy ? `data: ', SMOKE],
  ["a check that failed is left out of deploy.sh's summary", S, "    ['FAILED: ', (c) => c.ok === false && !c.already],\n", '', SMOKE],
  // ── which release answers ──
  ['a Worker behind the gateway on another release passes', S, 'const wrong = expectRelease && parsed.release !== expectRelease ? [`release ${parsed.release} is answering, not ${expectRelease}`] : wrongReleases(parsed, backends)', 'const wrong = expectRelease && parsed.release !== expectRelease ? [`release ${parsed.release} is answering, not ${expectRelease}`] : []', SMOKE],
  ['a Worker that does not say its release passes after a deploy', S, "    else if (typeof expected === 'string') out.push(", '    else if (false) out.push(', SMOKE],
  ['a Worker that does not say its release fails after a rollback', S, "    else if (typeof expected === 'string') out.push(", '    else out.push(', SMOKE],
  ['after a rollback every Worker must serve what the gateway serves', S, 'restored ? restored.backends : expectRelease)', 'expected)', SMOKE],
  ['after a rollback the release put back is not expected', S, 'const expected = restored ? restored.gateway : expectRelease', 'const expected = expectRelease', SMOKE],
  ['only the word "healthy" passes for 200', S, "if (res.status === 200 && typeof parsed?.status === 'string') {", "if (res.status === 200 && parsed?.status === 'healthy') {", SMOKE],
  ['what /healthz notes is not printed', S, "  for (const note of h.body.notes ?? []) log(`smoke: /healthz notes: ${note}`)\n", '', SMOKE],
  ['a signal this release was configured with may be missing', S, 'mayBeOff: { logs: afterRollback || !taken.logs, traces: afterRollback || !taken.traces } })', 'mayBeOff: { logs: true, traces: true } })', SMOKE],
  ['a smoke test after a rollback is written down as one of the release', S, "    if (!args['no-app'] && !back) writeSmokeRecord(", "    if (!args['no-app']) writeSmokeRecord(", SMOKE],
  // ── the API client ──
  ["cf: a body is sent as JSON where it is text", 'lib/cf.mjs', '      init.body = text ? body : JSON.stringify(body)', '      init.body = JSON.stringify(body)', API],
  ['cf: text goes out as JSON whatever type was asked for', 'lib/cf.mjs', "typeof text === 'string' ? text : 'application/json'", "'application/json'", API],
  ['cf: a refused token is not named', 'lib/cf.mjs', '    super(token ? `${said}\\n  ${TOKEN_WORDS}` : said)', '    super(said)', API],
  ['cf: any refusal is blamed on the token', 'lib/cf.mjs', 'const token = status === 401 || (errors ?? []).some((e) => TOKEN_REFUSED.has(e.code))', 'const token = status >= 400', API],
]

// --check: which mutants no longer apply to the source. Changes nothing, so it may run in the work tree.
if (process.argv[2] === '--check') {
  const stale = MUTANTS.filter(([, file, from]) => readFileSync(join(DEPLOY_DIR, file), 'utf8').split(from).length !== 2)
  for (const [name, file] of stale) console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
  console.log(`${MUTANTS.length - stale.length} of ${MUTANTS.length} mutants apply`)
  process.exit(stale.length ? 1 : 0)
}

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEPLOY_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see above).')
  process.exit(2)
} catch {
  // not a work tree: go on
}

const run = (tests) => {
  try {
    execFileSync('node', ['--test', '--test-concurrency=2', ...tests], { cwd: DEPLOY_DIR, stdio: 'pipe', timeout: 600_000 })
    return { failed: false, detail: '' }
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '')
    // A test file that does not load is reported under its own name: that is no test failing, not a kill.
    const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/^test\/[^ ]+\.test\.mjs$/.test(n))
    // Killed means a test ran and failed; a suite that did not load or finish is reported as such.
    return { failed: names.length > 0, crashed: names.length === 0, count: names.length, detail: names.slice(0, 2).join(' | ') || out.split('\n').slice(-5).join(' ') }
  }
}

const only = process.argv[2]
const chosen = MUTANTS.filter(([name]) => !only || (only.startsWith('re:') ? new RegExp(only.slice(3)).test(name) : name.includes(only)))
const base = run([...new Set(chosen.flatMap(([, , , , tests]) => tests))])
if (base.failed || base.crashed) {
  console.error(`the unmutated tests fail (${base.detail}); fix that first`)
  process.exit(2)
}
let killed = 0
for (const [name, file, from, to, tests] of chosen) {
  const path = join(DEPLOY_DIR, file)
  const original = readFileSync(path, 'utf8')
  if (original.split(from).length !== 2) {
    console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
    continue
  }
  writeFileSync(path, original.replace(from, () => to)) // literal: a $& in a replacement is text, not the match
  let r
  try {
    r = run(tests)
  } finally {
    writeFileSync(path, original)
  }
  if (r.failed) killed++
  console.log(`${r.failed ? `KILLED (${r.count})` : r.crashed ? 'NO RUN  ' : 'SURVIVED'}  ${name}${r.detail ? `  ← ${r.detail}` : ''}`)
}
console.log(`${killed} of ${chosen.length} killed`)
process.exit(killed === chosen.length ? 0 : 1)
