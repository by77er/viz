#!/usr/bin/env node
// The suites that need a browser (or the local stack the app is tested against): what they are, which of them a change needs, and how
// one is run. CI runs them in parallel jobs (.github/workflows/browser-suites.yml); a person runs one the same way:
//
//   npm ci --ignore-scripts --prefix deploy/ci/browsers        once: Playwright, pinned
//   node deploy/ci/browsers.mjs install [chromium|firefox|webkit]   its browser (a system that lacks libraries: add --with-deps)
//   node deploy/ci/browsers.mjs run <job> [--engine firefox] [--now 2027-01-01T00:04:00Z] [--times] [--out <dir>]
//   node deploy/ci/browsers.mjs list                            the jobs, and what each needs installed
//   node deploy/ci/browsers.mjs needed changed|all|none         for ci.yml: browsers=<json> stack=<json>; `changed`: what the pull
//                                                               request checked out here needs
//   node deploy/ci/browsers.mjs weekly [engine]                 for browsers.yml: jobs=<json>
//
// A run is at a fixed time (NOW) unless --now says another, so that no result depends on the time of day; `--now real` is the machine's
// clock. Speeds are printed and not judged unless --times (or VIZ_E2E_TIMES=1): the budgets are for the reference machine
// (design-system/project/README.md), which no CI runner is.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT } from '../lib/common.mjs'

const PINNED = join(REPO_ROOT, 'deploy/ci/browsers')
export const ENGINES = ['chromium', 'firefox', 'webkit']

/** The time of a run in CI: 44 minutes after the mock's incident began, so what it shows is all today's, and in the year of its fixtures. */
export const NOW = '2026-12-16T10:24:00Z'

/**
 * What a suite's result can depend on, as path prefixes. deploy/test/browsers.test.mjs follows the imports and fails when one leads
 * outside these. `ci`: this tooling, for every job.
 */
export const PATHS = {
  ci: ['.github/workflows/ci.yml', '.github/workflows/browser-suites.yml', 'deploy/ci/browsers.mjs', 'deploy/ci/browsers/'],
  // The app's suites run its production build against its mock, or against answers of control's that a suite holds (contracts/oauth.ts).
  app: ['app/', 'design-system/', 'dashboard/src/', 'contracts/'],
  system: ['design-system/'],
  // The local stack is the deployed Workers in one script (app/real/worker.ts), on the built engines.
  stack: ['app/', 'design-system/', 'dashboard/src/', 'contracts/', 'control/', 'deploy/gateway/', 'deploy/lib/', 'docs/site.json', 'edge/src/', 'engine/', 'flush/src/', 'ledger/src/', 'query/', 'shard/src/', 'stack/src/', 'compact/src/', 'janitor/src/', 'publisher/src/'],
  // An MCP client connects, whole (app/real/connect/): control, the gateway and the agent surface in one script, with telemetry made for the test.
  connect: ['app/', 'design-system/', 'dashboard/src/', 'contracts/', 'control/', 'mcp/', 'query/', 'edge/src/', 'shard/src/', 'deploy/gateway/', 'deploy/lib/', 'docs/site.json'],
}
/** Text that no suite reads: documentation beside the app, and the design reviews (their compositions, which are pages, are read). */
export const UNREAD = /^app\/.*\.md$|^design-system\/reviews\/(?!.*\/compositions\/)/

const APP = { on: 'app', dir: 'app', install: ['app', 'design-system'], build: true }
const SYSTEM = { on: 'system', dir: 'design-system', install: ['design-system'] }
const STACK = { on: 'stack', dir: 'app', wasm: true }

/**
 * A command that checks something, and how many checks it makes at least, in any engine. With fewer, a part of it did not run (it ended
 * early, or skipped a section), and the job fails, whatever it exited with. Raise the number when you add checks.
 */
const suite = (line, checks) => ({ line, checks })
/** A command that prepares: a build, a server. Its exit status is all there is to know. */
const step = (line) => ({ line, checks: 0 })

/**
 * The jobs. `commands` run one after another in `dir`, all of them even when one fails. `build`: the app's production build first.
 * `engines`: false for what only Chromium can do (its DevTools protocol), or what uses no browser. `clock`: false where the clock cannot
 * be set (workerd's). `clocks`: also run weekly at the times that break a test which takes today for granted.
 */
export const JOBS = [
  { name: 'app', ...APP, commands: [suite('node e2e/app.cjs', 179)], clocks: true },
  { name: 'dashboards', ...APP, commands: [suite('node e2e/dashboards.cjs', 153)], clocks: true },
  { name: 'monitors', ...APP, commands: [suite('node e2e/monitors.cjs', 127)], clocks: true },
  { name: 'keys', ...APP, commands: [suite('node e2e/keys.cjs', 140)], clocks: true },
  { name: 'layers', ...APP, commands: [suite('node e2e/layers.cjs', 212)] },
  { name: 'errors, prod, spacing', ...APP, commands: [suite('node e2e/errors.cjs', 14), suite('node e2e/prod.cjs', 24), suite('node e2e/spacing.cjs', 479)], clocks: true },
  { name: 'approval page', ...APP, commands: [suite('node e2e/connect.cjs', 955)], engines: false },
  { name: 'design system', ...SYSTEM, commands: [step('npm run build'), suite('node tools/check.mjs', 890), suite('node tools/audit.mjs --quick', 180)], engines: false },
  { name: 'local stack', ...STACK, install: ['app', 'design-system', 'query'], build: true, commands: [step('node real/stack.mjs start'), step('node real/stack.mjs seed'), suite('node e2e/contract.cjs', 157), suite('node e2e/real.cjs', 31)], after: ['node real/stack.mjs stop'], engines: false, clock: false },
  { name: 'approval flow', on: 'connect', dir: 'app', install: ['app', 'design-system', 'query', 'mcp'], build: true, commands: [suite('node e2e/connect-flow.cjs', 52)], engines: false, clock: false },
]
/** Only by hand or weekly: too long for a pull request. */
export const LONG = [{ name: 'design system, every width', ...SYSTEM, commands: [step('npm run build'), suite('node tools/audit.mjs', 630)], engines: false }]

/** Times that broke a test, or would: a minute into a year, and across the midnight that ends one (a date of tomorrow then names its year); the machine's own. */
export const WEEKLY_CLOCKS = ['real', '2027-01-01T00:03:00Z', '2027-12-31T23:58:30Z']

/** The jobs whose result `files` can change; `null`: all of them. */
export function neededFor(files) {
  if (files === null) return JOBS
  const read = files.filter((f) => !UNREAD.test(f))
  return JOBS.filter((j) => [...PATHS.ci, ...PATHS[j.on]].some((p) => read.some((f) => (p.endsWith('/') ? f.startsWith(p) : f === p))))
}

/** What the workflow's matrix is told of a job; the rest it finds by its name. */
export function entry(j, { engine = 'chromium', now = '' } = {}) {
  const title = [j.name, engine === 'chromium' ? null : engine, now === 'real' ? "at the runner's time" : now ? `at ${now}` : null].filter(Boolean).join(', ')
  return {
    job: j.name,
    title,
    artifact: `browsers-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    engine,
    now,
    wasm: Boolean(j.wasm),
    lockfiles: [...j.install.map((d) => `${d}/package-lock.json`), 'deploy/ci/browsers/package-lock.json'].join('\n'),
  }
}

/** The weekly jobs, or those of one engine: Firefox and WebKit over every suite that can; Chromium at the other times, and the long ones. */
export function weekly(only = 'all') {
  const functional = JOBS.filter((j) => j.engines !== false)
  const all = [
    ...['firefox', 'webkit'].flatMap((engine) => functional.map((j) => entry(j, { engine }))),
    ...WEEKLY_CLOCKS.flatMap((now) => JOBS.filter((j) => j.clocks).map((j) => entry(j, { now }))),
    ...LONG.map((j) => entry(j)),
  ]
  if (only !== 'all' && !ENGINES.includes(only)) throw new Error(`no engine is named "${only}": all, ${ENGINES.join(', ')}`)
  return only === 'all' ? all : all.filter((j) => j.engine === only)
}

/**
 * The files a pull request changes: actions/checkout checks out its merge into the base branch, so what differs from that commit's
 * first parent is what the pull request brings. (It needs two commits of history.)
 */
export function changedFiles(root = REPO_ROOT) {
  // -z: a name with a letter outside ASCII is quoted otherwise, and then matches no path.
  const r = spawnSync('git', ['diff', '-z', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.status !== 0) throw new Error(`the files of this change cannot be listed: ${r.stderr.trim()}`)
  return r.stdout.split('\0').filter(Boolean)
}

/** The jobs of a run of ci.yml: `changed` (a pull request) what its files need; `all` (by hand); `none` (a push, the checks before a deploy). */
export function wanted(which, files = changedFiles) {
  if (which === 'changed') return neededFor(files())
  if (which === 'all') return JOBS
  if (which === 'none') return []
  throw new Error(`"${which}": changed, all or none`)
}

const playwright = (args) => {
  const cli = join(PINNED, 'node_modules/playwright/cli.js')
  if (!existsSync(cli)) throw new Error('Playwright is not installed: npm ci --ignore-scripts --prefix deploy/ci/browsers')
  return spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' }).status ?? 1
}

/** One command, its output shown and kept; answers its exit status. */
function command(line, { cwd, env, log, print }) {
  return new Promise((done) => {
    log.write(`$ ${line}\n`)
    const p = spawn('bash', ['-c', line], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { print(d); log.write(d) })
    p.on('close', (code, signal) => done(code ?? `killed: ${signal}`))
  })
}

/** How many checks a suite says it made: a line for each, or (the design system's two tools) one line with their number. */
function made(text) {
  const [, checks = 0] = /^contrast and structure: (\d+)\/\d+ checks pass$/m.exec(text) ?? []
  const [, pages = 0, configurations = 0] = /^(\d+) pages x (\d+) configurations /m.exec(text) ?? []
  return (text.match(/^PASS {2}/gm) ?? []).length + Number(checks) + pages * configurations
}

/** Why a command did not pass: it says so by its exit status, by a FAIL line, or by checks that are missing. `null`: it passed. */
function wrong({ code, fails, pass, checks }) {
  if (code !== 0) return `exit ${code}`
  if (fails.length) return `exit 0, and ${fails.length === 1 ? 'a check' : `${fails.length} checks`} failed`
  if (pass < checks) return `exit 0 after ${pass} checks, and its entry in deploy/ci/browsers.mjs names ${checks}: a part of it did not run, or checks were taken out and the number is to be lowered`
  return null
}

/** In a directory of results: this script made it, and may empty it. */
const OURS = '.viz-browser-suites'

/**
 * Runs a job as CI does: the build, each command to its end, then `after` whatever happened. Answers 0 when every command passed, which
 * takes three things: it exits 0, it says FAIL nowhere, and it made the checks its entry names.
 */
export async function run(job, { engine = 'chromium', now = NOW, times = false, out = join(tmpdir(), 'viz-browser-suites'), env = process.env, print = (d) => process.stdout.write(d) } = {}) {
  if (engine !== 'chromium' && job.engines === false) throw new Error(`"${job.name}" runs in Chromium only`)
  // What an earlier run left there goes. Anything else is somebody's.
  if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, OURS))) throw new Error(`--out ${out}: there are files in it that no run of this script made. Name another directory, or empty it yourself`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, OURS), '')
  const pinned = join(PINNED, 'node_modules')
  const e = {
    ...env,
    ...(existsSync(join(pinned, 'playwright')) ? { NODE_PATH: pinned } : {}), // else the machine's own Playwright
    VIZ_E2E_BROWSER: engine,
    VIZ_E2E_TIMES: times || env.VIZ_E2E_TIMES === '1' ? '1' : '0',
    VIZ_E2E_OUT: out,
  }
  delete e.VIZ_E2E_NOW
  if (now !== 'real' && job.clock !== false) e.VIZ_E2E_NOW = now
  const cwd = join(REPO_ROOT, job.dir)
  const rows = []
  const steps = [...(job.build ? [{ ...step('npm run build'), dir: 'app' }] : []), ...job.commands]
  const say = (text) => print(`${text}\n`)
  for (const { line, checks, dir } of steps) {
    const file = join(out, `${line.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}.log`)
    const log = createWriteStream(file)
    const t0 = performance.now()
    say(`::group::${line}`)
    const code = await command(line, { cwd: dir ? join(REPO_ROOT, dir) : cwd, env: e, log, print })
    await new Promise((r) => log.end(r))
    say('::endgroup::')
    const text = readFileSync(file, 'utf8')
    const row = { line, code, checks, s: Math.round((performance.now() - t0) / 1000), pass: made(text), fails: text.match(/^FAIL {2}.*$/gm) ?? [], skips: text.match(/^SKIP {2}.*$/gm) ?? [] }
    rows.push({ ...row, wrong: wrong(row) })
    say(`${rows.at(-1).wrong ? `FAILED (${rows.at(-1).wrong})` : 'passed'}  ${line}  (${row.s} s${row.checks ? `, ${row.pass} checks` : ''})`)
    for (const f of row.fails) say(`  ${f.slice(0, 400)}`)
    if (code !== 0 && line === 'npm run build') break // nothing after it would test this build
  }
  for (const line of job.after ?? []) print(spawnSync('bash', ['-c', `${line} 2>&1`], { cwd, env: e }).stdout)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary(job, engine, e.VIZ_E2E_NOW ?? "the runner's time", rows))
  return rows.every((r) => !r.wrong) ? 0 : 1
}

/** The run in a table, with every check that failed or was not made. */
export function summary(job, engine, at, rows) {
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'))
  const lines = (title, all) => (all.length ? `\n${title}\n\n${all.map((l) => `- ${cell(l.replace(/^[A-Z]+ +/, '').slice(0, 300))}`).join('\n')}\n` : '')
  return `### ${cell(job.name)}, ${engine}, ${at}\n\n| command | result | checks passed | failed | not made | s |\n|---|---|---:|---:|---:|---:|\n${rows.map((r) => `| \`${cell(r.line)}\` | ${r.wrong ? `**failed** (${cell(r.wrong)})` : 'passed'} | ${r.pass || ''} | ${r.fails.length || ''} | ${r.skips.length || ''} | ${r.s} |`).join('\n')}\n${lines('Failed:', rows.flatMap((r) => r.fails))}${lines('Not made here:', rows.flatMap((r) => r.skips))}\n`
}

async function main([what, ...args]) {
  const flag = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
  if (what === 'list') {
    for (const j of [...JOBS, ...LONG]) console.log(`${j.name.padEnd(28)} ${j.commands.map((c) => c.line).join('; ')}  (packages of ${j.install.join(', ')}${j.wasm ? '; both engines built' : ''})`)
  } else if (what === 'needed') {
    // Two lists, because ci.yml starts the second only once the WASM engines are built.
    const jobs = wanted(args[0])
    console.log(`browsers=${JSON.stringify(jobs.filter((j) => !j.wasm).map((j) => entry(j)))}`)
    console.log(`stack=${JSON.stringify(jobs.filter((j) => j.wasm).map((j) => entry(j)))}`)
  } else if (what === 'weekly') {
    console.log(`jobs=${JSON.stringify(weekly(args[0] || 'all'))}`)
  } else if (what === 'packages') {
    // What `run` needs installed for a job, for the workflow's install step.
    console.log(jobNamed(args[0]).install.join('\n'))
  } else if (what === 'install') {
    const engine = args.find((a) => ENGINES.includes(a)) ?? 'chromium'
    // The suites run headless: Chromium's headless shell is all of it they use.
    process.exitCode = playwright(['install', ...(args.includes('--with-deps') ? ['--with-deps'] : []), ...(engine === 'chromium' ? ['--only-shell'] : []), engine])
  } else if (what === 'run') {
    process.exitCode = await run(jobNamed(args[0]), { engine: flag('engine') || 'chromium', now: flag('now') || NOW, times: args.includes('--times'), ...(flag('out') ? { out: resolve(flag('out')) } : {}) })
  } else {
    console.error('node deploy/ci/browsers.mjs list | needed changed|all|none | weekly [engine] | packages <job> | install [engine] [--with-deps] | run <job> [--engine e] [--now t|real] [--times] [--out dir]')
    process.exitCode = 2
  }
}
export function jobNamed(name) {
  const job = [...JOBS, ...LONG].find((j) => j.name === name)
  if (!job) throw new Error(`no job is named "${name}": ${[...JOBS, ...LONG].map((j) => j.name).join(' | ')}`)
  return job
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
