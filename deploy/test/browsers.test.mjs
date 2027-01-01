// node --test deploy/test/: the suites that need a browser (deploy/ci/browsers.mjs) — every one is in a job or says why not, a change
// to anything a job reads starts it, Playwright is pinned, and "CI passed" (deploy/ci/passed.mjs) passes only when all of it did.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { ENGINES, JOBS, LONG, NOW, PATHS, UNREAD, WEEKLY_CLOCKS, changedFiles, entry, neededFor, run, summary, wanted, weekly } from '../ci/browsers.mjs'
import { LISTS, problems } from '../ci/passed.mjs'
import { REPO_ROOT } from '../lib/common.mjs'

const read = (f) => readFileSync(join(REPO_ROOT, f), 'utf8')
/** Every file of the checkout; in a copy without git (a mutation run's), every file that was not installed or built. */
const files = (() => {
  const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })
  if (git.status === 0) return git.stdout.split('\n').filter((f) => f && existsSync(join(REPO_ROOT, f)))
  const made = new Set(['.git', 'node_modules', 'dist', 'target', '.wrangler', 'generated'])
  const walk = (d) => readdirSync(join(REPO_ROOT, d), { withFileTypes: true }).flatMap((e) => (made.has(e.name) ? [] : e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
  return walk('.')
})()
const has = new Set(files)
const names = (jobs) => jobs.map((j) => j.name)
const ALL = [...JOBS, ...LONG]

test('every suite that needs a browser is run by a job, or is of a kind that is not a suite', () => {
  /** What stands beside the suites and why CI does not run it. A file that is neither fails here: put it in a job, or say why not. */
  const NOT_SUITES = [
    [/^app\/e2e\/(lib|clock|connect-states|connect-client)\.cjs$/, 'shared by the suites'],
    [/^app\/e2e\/(measure(-[a-z0-9]+)?|summarise)\.cjs$/, 'measures speed: the budgets are for the reference machine, which no runner is'],
    [/^app\/e2e\/([a-z0-9]+-shots)\.cjs$/, 'takes the images of a design review'],
    [/^app\/e2e\/mutants(-[a-z]+)?\.cjs$/, 'breaks the app on a copy, by hand after a change to a suite; deploy/test/mutants-check.test.mjs checks that each mutant still applies'],
    [/^design-system\/tools\/(css|chart-script|build|previews|reference|mutants|mutants-corpus)\.mjs$/, 'builds, or breaks, what the checks read'],
    [/^design-system\/tools\/shots\.mjs$/, 'takes the images of a design review'],
    [/^design-system\/tools\/speed\.mjs$/, 'measures speed'],
    [/^design-system\/tools\/first-screen\.mjs$/, 'prints and pictures first screens by hand; audit.mjs judges the same counts in its job'],
  ]
  const run = ALL.flatMap((j) => j.commands.flatMap((c) => [...c.line.matchAll(/^node (\S+)/g)].map((m) => `${j.dir}/${m[1]}`)))
  for (const f of files.filter((x) => /^app\/e2e\/[^/]+\.cjs$|^design-system\/tools\/[^/]+\.mjs$/.test(x))) {
    const why = NOT_SUITES.filter(([re]) => re.test(f))
    assert.equal(Number(run.includes(f)) + why.length, 1, `${f}: in no job of deploy/ci/browsers.mjs and in no exception here (or in both)`)
  }
  for (const f of run) assert.ok(has.has(f), `${f}: a job runs it and it is not there`)
  // The functional suites are required (on a pull request), not left to the weekly run.
  const required = JOBS.flatMap((j) => j.commands.map((c) => c.line)).join('\n')
  for (const s of ['app', 'errors', 'dashboards', 'monitors', 'keys', 'layers', 'spacing', 'prod', 'real', 'contract', 'connect', 'connect-flow']) assert.match(required, new RegExp(`e2e/${s}\\.cjs`))
  assert.match(required, /tools\/check\.mjs$/m, 'the design system\'s check with its rendered part (without --no-render)')
  assert.match(required, /tools\/audit\.mjs --quick$/m)
  // Each suite's entry names how many checks it makes; only what prepares (a build, a server) names none.
  for (const c of ALL.flatMap((j) => j.commands)) assert.equal(c.checks > 0, !/^npm run build$|^node real\/stack\.mjs (start|seed)$/.test(c.line), `${c.line}: ${c.checks} checks`)
})

/** Every file reached from `starts` through a relative path written in it (an import, a require, a URL, a config's path), as it is in the checkout. */
function reached(starts, base) {
  const seen = new Set()
  const queue = [...starts]
  while (queue.length) {
    const f = queue.pop()
    if (seen.has(f)) continue
    seen.add(f)
    if (!['.ts', '.tsx', '.mjs', '.cjs', '.js', '.css', '.html', '.jsonc'].includes(extname(f))) continue
    const text = read(f).replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
    for (const m of text.matchAll(/['"`(]((?:\.\.?\/)[\w./@-]+)['"`)]/g)) {
      for (const from of [dirname(f), base]) {
        const p = relative(REPO_ROOT, resolve(REPO_ROOT, from, m[1]))
        // Generated and ignored: what it is made from is design-system/ itself.
        if (p.startsWith('design-system/dist')) seen.add('design-system/src/components.css')
        const hit = [p, `${p}.ts`, `${p}.tsx`, `${p}.mjs`, `${p}.js`, `${p}.cjs`, `${p}/index.ts`].find((c) => has.has(c))
        if (hit) {
          queue.push(hit)
          break
        }
      }
    }
  }
  return seen
}

test('a change to any file a job reads starts that job: the paths cover what its suites and the app import', () => {
  const app = files.filter((f) => /^app\/(src|mock)\//.test(f) && !/\.test\.[a-z]+$/.test(f)).concat('app/index.html', 'app/vite.config.ts', 'app/serve.json', 'app/scripts/ensure-design-system.mjs')
  const starts = { app, system: ['design-system/tools/build.mjs', 'design-system/tools/reference.mjs', 'design-system/fixtures/build.mjs'], stack: ['app/real/worker.ts', 'app/real/stack.mjs', 'app/real/seed.ts', 'app/real/wrangler.jsonc', ...app], connect: ['app/real/connect/worker.ts', 'app/real/connect/stack.mjs', ...app] }
  for (const job of ALL) {
    const suites = job.commands.flatMap((c) => [...c.line.matchAll(/^node (\S+)/g)].map((m) => `${job.dir}/${m[1]}`))
    const all = reached([...suites, ...starts[job.on]], job.dir)
    assert.ok(all.size > (job.on === 'system' ? 4 : 80), `${job.name}: only ${all.size} files found; the scan is broken`)
    // (The weekly jobs are started by nothing; what they read is what the job of the same kind on a pull request reads.)
    const startedBy = (f) => neededFor([f]).some((j) => j.name === job.name || (LONG.includes(job) && j.on === job.on))
    for (const f of all) assert.ok(startedBy(f), `${job.name} reads ${f}, and a change to it does not start the job: add its directory to PATHS.${job.on}`)
    // What it installs is locked, and a change of the lock starts it.
    for (const d of job.install) {
      assert.ok(has.has(`${d}/package-lock.json`), `${job.name} installs ${d}, which has no lock`)
      assert.ok(startedBy(`${d}/package-lock.json`), `${job.name}: ${d}/package-lock.json`)
    }
  }
  for (const [on, paths] of Object.entries(PATHS)) for (const p of paths) assert.ok(p.endsWith('/') ? files.some((f) => f.startsWith(p)) : has.has(p), `PATHS.${on}: ${p} is not in the checkout`)
})

test('which jobs a pull request runs', () => {
  const system = ['design system']
  const app = names(JOBS.filter((j) => j.on === 'app'))
  const stacks = ['local stack', 'approval flow']
  assert.equal(app.length, 7)
  assert.deepEqual(names(neededFor(['mcp/src/index.ts'])), ['approval flow'])
  assert.deepEqual(names(neededFor(['contracts/oauth.ts'])), [...app, ...stacks])
  assert.deepEqual(names(neededFor(['app/src/explore/Explore.tsx'])), [...app, ...stacks])
  assert.deepEqual(names(neededFor(['design-system/project/tokens.json'])), names(JOBS), 'everything is drawn with the tokens')
  assert.deepEqual(names(neededFor(['dashboard/src/validate.ts'])), [...app, ...stacks])
  assert.deepEqual(names(neededFor(['query/src/http.ts', 'README.md'])), stacks)
  // Text no suite reads, and the images of a design review: nothing. A review's compositions are pages the audit reads.
  for (const f of ['README.md', 'design/DECISIONS.md', 'app/README.md', 'app/e2e/NOTES.md', 'design-system/reviews/v2-x/compare/a.webp', 'ruler/src/index.ts', 'deploy/release.mjs', 'application/x.ts', 'query-tools/x.ts']) assert.deepEqual(names(neededFor([f])), [], f)
  assert.ok(names(neededFor(['design-system/reviews/system-v9/compositions/x.html'])).includes(system[0]))
  assert.equal(UNREAD.test('design-system/project/README.md'), false)
  // This tooling: everything, or a mistake in it would first show on someone else's pull request.
  for (const f of ['.github/workflows/ci.yml', '.github/workflows/browser-suites.yml', 'deploy/ci/browsers.mjs', 'deploy/ci/browsers/package-lock.json']) assert.deepEqual(names(neededFor([f])), names(JOBS), f)
  assert.deepEqual(names(neededFor([])), [])

  assert.deepEqual(names(wanted('changed', () => ['app/index.html'])), [...app, ...stacks])
  assert.deepEqual(names(wanted('all', () => assert.fail('not asked'))), names(JOBS))
  assert.deepEqual(wanted('none', () => assert.fail('not asked')), [])
  assert.throws(() => wanted('', () => []), /changed, all or none/)
})

test('the files of a pull request are read from its merge commit: what it brings, a deletion and both ends of a rename included, and not what main brought', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'viz-changed-'))
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: tmp, encoding: 'utf8' })
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`)
  }
  const put = (f, text) => {
    mkdirSync(dirname(join(tmp, f)), { recursive: true })
    writeFileSync(join(tmp, f), text)
  }
  try {
    git('init', '-q', '-b', 'main')
    put('app/old.ts', 'a long enough line that git would call the move below a rename\n')
    put('query/src/gone.ts', 'x')
    git('add', '.'); git('commit', '-qm', 'one')
    git('checkout', '-qb', 'change')
    git('mv', 'app/old.ts', 'app-moved.ts'); git('rm', '-q', 'query/src/gone.ts'); put('docs/a.md', 'a'); put('app/src/größe.tsx', 'a'); git('add', '.'); git('commit', '-qm', 'two')
    git('checkout', '-q', 'main')
    put('design-system/x.css', 'on main'); git('add', '.'); git('commit', '-qm', 'three')
    git('merge', '-q', '--no-ff', '-m', 'merge', 'change')
    // A name with a letter outside ASCII as it is (git quotes it otherwise, and it would match no path).
    assert.deepEqual(changedFiles(tmp).sort(), ['app-moved.ts', 'app/old.ts', 'app/src/größe.tsx', 'docs/a.md', 'query/src/gone.ts'])
    // One commit of history (a checkout without fetch-depth: 2) is an error, never "nothing changed".
    const shallow = join(tmp, 'shallow')
    git('clone', '-q', '--depth', '1', `file://${tmp}`, shallow)
    assert.throws(() => changedFiles(shallow), /cannot be listed/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('Playwright is pinned: one exact version, locked with its hash, and no package that is built or deployed depends on it', () => {
  const pkg = JSON.parse(read('deploy/ci/browsers/package.json'))
  const lock = JSON.parse(read('deploy/ci/browsers/package-lock.json'))
  assert.deepEqual(Object.keys(pkg.dependencies), ['playwright'])
  assert.match(pkg.dependencies.playwright, /^\d+\.\d+\.\d+$/, 'exact: no range')
  for (const [at, p] of Object.entries(lock.packages)) {
    if (at === '') continue
    assert.equal(p.version, pkg.dependencies.playwright, at)
    assert.match(p.resolved, /^https:\/\/registry\.npmjs\.org\//)
    assert.match(p.integrity, /^sha512-/)
    assert.equal(p.license, 'Apache-2.0')
    assert.ok(!p.hasInstallScript, `${at} has an install script, which --ignore-scripts does not run`)
  }
  for (const f of files.filter((x) => /(^|\/)package\.json$/.test(x) && x !== 'deploy/ci/browsers/package.json')) {
    const p = JSON.parse(read(f))
    assert.ok(!Object.keys({ ...p.dependencies, ...p.devDependencies, ...p.optionalDependencies }).some((n) => /playwright|puppeteer/.test(n)), f)
  }
})

test('the weekly run: every functional suite in Firefox and WebKit, the suites that show times at the times that break them, the long audit; each job has an artifact name of its own', () => {
  const all = weekly()
  // The approval page has been tried in Chromium only (app/README.md, "Known risks (the approval page)").
  assert.deepEqual(JOBS.filter((j) => j.on === 'app' && j.engines === false).map((j) => j.name), ['approval page'])
  const functional = JOBS.filter((j) => j.on === 'app' && j.engines !== false).map((j) => j.name)
  for (const engine of ['firefox', 'webkit']) assert.deepEqual(all.filter((j) => j.engine === engine).map((j) => j.job), functional)
  for (const now of WEEKLY_CLOCKS) assert.ok(all.some((j) => j.now === now && j.job === 'monitors' && j.engine === 'chromium'))
  assert.ok(WEEKLY_CLOCKS.includes('real'))
  assert.ok(all.some((j) => j.job === 'design system, every width'))
  assert.equal(new Set(all.map((j) => j.artifact)).size, all.length)
  assert.equal(new Set(JOBS.map((j) => entry(j).artifact)).size, JOBS.length)
  for (const j of all) assert.match(j.artifact, /^[a-z0-9-]+$/)
  assert.ok(weekly('webkit').every((j) => j.engine === 'webkit') && weekly('webkit').length === functional.length)
  assert.throws(() => weekly('edge'), /no engine is named/)
  assert.deepEqual(ENGINES, ['chromium', 'firefox', 'webkit'])
  const yml = read('.github/workflows/browsers.yml')
  assert.match(yml, new RegExp(`options: \\[all, firefox, webkit, chromium\\]`))
  assert.equal([...yml.matchAll(/- cron: '([^']+)'/g)].length, 1)
  assert.match(yml, /- cron: '\d+ \d+ \* \* [0-6]'/, 'weekly, not more')
  // Firefox and WebKit are tried before a merge in one case: when the version that brings their builds changes.
  // GitHub compares a pull request with where it left main. A push it compares with the push before, so a branch that merges main
  // would start all of it for a change that main has run already.
  const pull = /\n {2}pull_request:\n {4}branches: \[main\]\n {4}paths: \[(.+)\]\n/.exec(yml)?.[1] ?? ''
  assert.deepEqual(pull.split(', ').sort(), ["'.github/workflows/browsers.yml'", "'deploy/ci/browsers/**'"])
  assert.ok(existsSync(join(REPO_ROOT, 'deploy/ci/browsers/package-lock.json')))
  assert.doesNotMatch(yml, /^ {2}push:/m)
  // The fixed time is in the year of the app's fixtures, or every dated row would show a year.
  assert.match(NOW, /^2026-/)
})

/** `run` of one job, whose `commands` are lines that need say nothing, or { line, checks }: its exit, what it printed and its summary. */
async function ran(commands, { job, env, ...options } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'viz-browsers-'))
  const summaryFile = join(tmp, 'summary.md')
  let text = ''
  try {
    const code = await run({ name: 'try', dir: 'deploy', commands: commands.map((c) => (typeof c === 'string' ? { line: c, checks: 0 } : c)), ...job }, { ...options, out: join(tmp, 'out'), env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_STEP_SUMMARY: summaryFile, ...env }, print: (d) => { text += d } })
    return { code, text, summary: readFileSync(summaryFile, 'utf8') }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

test('a run: every command is run even after one fails, the job then fails, and its summary names each failed check and each one not made', async () => {
  const r = await ran(['node -e "console.log(\'PASS  one\\nFAIL  two | <b>  (detail)\\nSKIP  three  (why)\');process.exit(1)"', 'node -e "console.log(\'PASS  four\')"'], { job: { after: ['true'] } })
  assert.equal(r.code, 1)
  assert.match(r.text, /FAILED \(exit 1\).*\n(.*\n)*passed {2}node -e/)
  assert.match(r.summary, /### try, chromium, 2026-/)
  assert.match(r.summary, /\| \*\*failed\*\* \(exit 1\) \| 1 \| 1 \| 1 \|/)
  assert.match(r.summary, /Failed:\n\n- two \\\| &lt;b&gt; {2}\(detail\)\n/)
  assert.match(r.summary, /Not made here:\n\n- three {2}\(why\)\n/)
  // Killed (memory, a timeout) is a failure, not a missing result.
  assert.equal((await ran(['kill -9 $$'])).code, 1)
  assert.match(summary({ name: 'x' }, 'webkit', NOW, []), /### x, webkit/)
})

/** A suite that prints `lines` and exits with `code`. */
const says = (lines, code = 0) => `node -e "for (const l of process.argv.slice(2)) console.log(l); process.exitCode = Number(process.argv[1])" ${code} ${lines.map((l) => `'${l}'`).join(' ')}`

test('a suite passes when it exits 0, says FAIL nowhere and makes at least the checks its entry names; not when one of the three is missing', async () => {
  const of = async (lines, checks, code) => (await ran([{ line: says(lines, code), checks }]))
  const two = ['PASS  one', 'PASS  two']
  const good = await of(two, 2)
  assert.equal(good.code, 0, good.text)
  assert.match(good.text, /^passed {2}node -e .* s, 2 checks\)$/m)
  assert.equal((await of(two, 1)).code, 0, 'a check more than named is no failure')
  // Every check it made passed, and it then failed.
  const exits = await of(two, 2, 3)
  assert.deepEqual([exits.code, /FAILED \(exit 3\)/.test(exits.text)], [1, true])
  // It says FAIL and exits 0: also when it made more than enough checks that passed.
  const failed = await of([...two, 'FAIL  three  (detail)'], 2)
  assert.deepEqual([failed.code, /FAILED \(exit 0, and a check failed\)/.test(failed.text)], [1, true])
  assert.match(failed.summary, /\*\*failed\*\*.*\n\nFailed:\n\n- three {2}\(detail\)/)
  // It ended early, or skipped a section; it said nothing at all.
  const short = await of(['PASS  one', 'SKIP  two  (why)'], 2)
  assert.deepEqual([short.code, /FAILED \(exit 0 after 1 checks, and its entry in deploy\/ci\/browsers\.mjs names 2: a part of it did not run/.test(short.text)], [1, true])
  assert.equal((await of([], 1)).code, 1)
  // The design system's two tools say a number. What the real ones print:
  assert.match(read('design-system/tools/check.mjs'), /console\.log\(`contrast and structure: \$\{checked - failed\}\/\$\{checked\} checks pass`\)/)
  assert.match(read('design-system/tools/audit.mjs'), /`\\n\\n\$\{pages\.length\} pages x \$\{configs\.length\} configurations \(/)
  assert.equal((await of(['contrast and structure: 890/890 checks pass'], 890)).code, 0)
  assert.equal((await of(['contrast and structure: 889/890 checks pass'], 890)).code, 1)
  assert.equal((await of(['45 pages x 4 configurations (320 coarse)'], 180)).code, 0)
  assert.equal((await of(['44 pages x 4 configurations (320 coarse)'], 180)).code, 1)
})

test('a run empties a directory an earlier run made, and refuses one with anybody else\'s files in it', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'viz-browsers-out-'))
  const to = (out) => run({ name: 'try', dir: 'deploy', commands: [{ line: says(['PASS  one']), checks: 1 }] }, { out, env: { PATH: process.env.PATH }, print: () => {} })
  try {
    const out = join(tmp, 'results')
    assert.equal(await to(out), 0)
    writeFileSync(join(out, 'left-by-the-first.png'), 'x')
    assert.equal(await to(out), 0)
    assert.equal(existsSync(join(out, 'left-by-the-first.png')), false)
    const mine = join(tmp, 'mine')
    mkdirSync(mine)
    assert.equal(await to(mine), 0, 'an empty one is nobody\'s')
    const other = join(tmp, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'thesis.txt'), 'x')
    await assert.rejects(to(other), /files in it that no run of this script made/)
    assert.deepEqual(readdirSync(other), ['thesis.txt'])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('a run is told the time, the engine and that speeds are not judged; the runner\'s own time, or speeds judged, only when asked', async () => {
  const show = 'node -e "for (const k of [\'VIZ_E2E_NOW\',\'VIZ_E2E_BROWSER\',\'VIZ_E2E_TIMES\',\'VIZ_E2E_OUT\']) console.log(k + \'=\' + process.env[k])"'
  const of = async (o) => Object.fromEntries((await ran([show], o)).text.split('\n').map((l) => /^(VIZ_\w+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))
  const usual = await of({})
  assert.equal(usual.VIZ_E2E_NOW, NOW)
  assert.equal(usual.VIZ_E2E_BROWSER, 'chromium')
  assert.equal(usual.VIZ_E2E_TIMES, '0')
  assert.ok(usual.VIZ_E2E_OUT.length > 1)
  assert.equal((await of({ now: 'real', env: { VIZ_E2E_NOW: 'left over' } })).VIZ_E2E_NOW, 'undefined')
  assert.equal((await of({ now: '2027-01-01T00:03:00Z', engine: 'webkit' })).VIZ_E2E_BROWSER, 'webkit')
  assert.equal((await of({ times: true })).VIZ_E2E_TIMES, '1')
  // The local stack's clock cannot be set: it is left alone.
  assert.equal((await of({ job: { clock: false } })).VIZ_E2E_NOW, 'undefined')
  await assert.rejects(ran([show], { engine: 'firefox', job: { engines: false } }), /Chromium only/)
})

test('"CI passed" passes when every job that had something to do did, and for nothing less', () => {
  const lists = { ts: '[{}]', rust: '["a"]', wasm: '[{}]', browsers: '[]', stack: '[{}]' }
  const needs = (over = {}, outputs = lists) => ({
    discover: { result: 'success', outputs },
    ...Object.fromEntries(Object.keys(LISTS).map((j) => [j, { result: over[j] ?? (outputs[LISTS[j]] === '[]' ? 'skipped' : 'success'), outputs: {} }])),
  })
  assert.deepEqual(problems(needs()), [])
  assert.deepEqual(problems(needs({ rust: 'failure' })), ['rust: failure'])
  assert.deepEqual(problems(needs({ typescript: 'cancelled' })), ['typescript: cancelled'])
  // Skipped although there was something to do: the WASM build before it failed, or its condition is wrong.
  assert.deepEqual(problems(needs({ 'local-stack': 'skipped' })), ['local-stack: skipped, although it had something to do'])
  assert.deepEqual(problems(needs({ browsers: 'failure' }, { ...lists, browsers: '[{}]' })), ['browsers: failure'])
  assert.equal(problems({ ...needs(), discover: { result: 'failure', outputs: {} } }).length, 1)
  assert.equal(problems({}).length, 1)
  // A job with no list of its own must succeed, and one that discover said nothing about is not "nothing to do".
  assert.deepEqual(problems({ ...needs(), other: { result: 'skipped' } }), ['other: skipped, although it had something to do'])
  assert.equal(problems(needs({ browsers: 'skipped' }, { ...lists, browsers: undefined })).length, 1)
  // Run as the workflow runs it.
  const as = (n) => spawnSync(process.execPath, [join(REPO_ROOT, 'deploy/ci/passed.mjs')], { env: { NEEDS: JSON.stringify(n) }, encoding: 'utf8' })
  assert.equal(as(needs()).status, 0)
  const bad = as(needs({ rust: 'failure' }))
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /::error::rust: failure/)
})
