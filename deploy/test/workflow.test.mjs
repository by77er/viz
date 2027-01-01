// node --test deploy/test/: the deploy workflow runs only main's own deploy tooling (design/DECISIONS.md
// D69; the review of D69, M-2, reproduced there as RV-3 with b322599). A run on another ref would run
// that ref's deploy/ and workflow: for a commit from before the rollback floors, tooling that judges
// none of them. The jobs that hold the Cloudflare credentials refuse such a run as their first step;
// the workflow of an older commit has no such step, which is why the `production` environment must
// also allow main only (deploy/README.md, One-time setup: a repository setting, not checked here).
//
// And the rules every workflow keeps, whatever it runs: actions pinned, a read-only token that is not left on disk, no value
// written into a script, no secret beside a package's code; and what ci.yml's one required check and e2e.yml's teardown wait for.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { GENERATED_DIR, REPO_ROOT } from '../lib/common.mjs'
import { LISTS } from '../ci/passed.mjs'
import { deploy } from '../release.mjs'
import { captured, cmd, installFakeAccount } from './fake-account.mjs'

const WORKFLOWS = join(REPO_ROOT, '.github', 'workflows')
const WORKFLOW = join(WORKFLOWS, 'deploy.yml')

/** The jobs of a workflow file, by the two-space indentation GitHub's files here use: `[{ name, text }]`. */
function jobsOf(yml) {
  const lines = yml.split('\n')
  const start = lines.indexOf('jobs:')
  const jobs = []
  for (const line of lines.slice(start + 1)) {
    const m = /^ {2}([a-z][a-z0-9_-]*):\s*$/.exec(line)
    if (m) jobs.push({ name: m[1], lines: [] })
    else if (jobs.length && (line.startsWith('    ') || line.trim() === '')) jobs.at(-1).lines.push(line)
    else if (jobs.length && /^\S/.test(line)) break
  }
  return jobs.map((j) => ({ name: j.name, text: j.lines.join('\n') }))
}

/** The steps of a job: each `      - ` item, as text. */
function stepsOf(jobText) {
  const steps = []
  for (const line of jobText.split('\n')) {
    if (line.startsWith('      - ')) steps.push([line])
    else if (steps.length && (line.startsWith('        ') || line.trim() === '')) steps.at(-1).push(line)
    else if (steps.length && /^ {0,6}\S/.test(line)) break
  }
  return steps.map((s) => s.join('\n'))
}

/** A step's `run: |` script, unindented. */
function runOf(stepText) {
  const lines = stepText.split('\n')
  const i = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l))
  assert.ok(i >= 0, `no run block in:\n${stepText}`)
  const body = []
  for (const l of lines.slice(i + 1)) {
    if (l.trim() !== '' && !l.startsWith('          ')) break
    body.push(l.slice(10))
  }
  return body.join('\n')
}

test('M-2 (RV-3): only main is deployed, with main\'s own tooling: both jobs with the Cloudflare credentials refuse another ref first; nothing checks out or advises an older commit', () => {
  const yml = readFileSync(WORKFLOW, 'utf8')
  const prod = jobsOf(yml).filter((j) => /environment:\s*\n\s+name: production/.test(j.text))
  assert.deepEqual(prod.map((j) => j.name).sort(), ['deploy', 'rollback'])
  for (const job of prod) {
    assert.match(job.text, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/, `${job.name} has steps that hold the credentials`)
    const steps = stepsOf(job.text)
    assert.match(steps[0], /name: Only main, with main's own deploy tooling/, `${job.name}: the first step is the gate`)
    const script = runOf(steps[0])
    const at = (ref) => spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH, GITHUB_REF: ref }, encoding: 'utf8' })
    assert.equal(at('refs/heads/main').status, 0, `${job.name}: main passes`)
    // The review's RV-3: the Deploy workflow run on a branch at b322599, the commit before D62.
    for (const ref of ['refs/heads/rv-b322599', 'refs/heads/claude/some-branch', 'refs/tags/v1', 'refs/heads/main-old']) {
      const r = at(ref)
      assert.equal(r.status, 1, `${job.name}: ${ref} refused`)
      assert.match(r.stdout, /::error::This workflow deploys only main, with main's own deploy tooling/)
    }
    // It checks out the commit it runs for, never another one by input.
    for (const s of steps.filter((x) => /actions\/checkout@/.test(x))) assert.doesNotMatch(s, /^\s+ref:/m, `${job.name}: a checkout of another ref`)
  }
  // No input names a commit to deploy, and nothing advises running the workflow on an older commit.
  assert.doesNotMatch(yml, /deploy_commit|run this workflow on that commit/)
  const readme = readFileSync(join(REPO_ROOT, 'deploy', 'README.md'), 'utf8')
  assert.doesNotMatch(readme, /go back by deploying an old commit|run the workflow on\s+that commit/)
})

test('M-2 (RV-3): the release b322599 would make (a viz-query from before D62) is refused by the tooling main runs, once INGEST_SIGNALS has been on', async () => {
  const STAGE = 'wftest'
  const N = (w) => `viz-${STAGE}-${w}`
  const tmp = mkdtempSync(join(tmpdir(), 'viz-workflow-test-'))
  const stageDir = join(GENERATED_DIR, `stage-${STAGE}`)
  const account = installFakeAccount(tmp)
  account.writeState({ calls: [], counter: 100, workers: {} })
  const stamp = JSON.stringify({ v: 1, at: ['signal-data'] })
  const none = JSON.stringify({ v: 1, complete: true, formats: {} })
  const manifest = (name, { query = true, signals = null } = {}) => {
    const dir = join(tmp, name)
    mkdirSync(dir, { recursive: true })
    const workers = []
    const add = (worker, canonical, vars, extra) => {
      const config = join(dir, `${canonical}.jsonc`)
      writeFileSync(config, JSON.stringify({ name: worker, vars: { VIZ_RELEASE: name, VIZ_WORKER: canonical, VIZ_FORMATS: none, ...vars } }))
      workers.push({ name: worker, canonical, component: canonical, config: relative(REPO_ROOT, config), deploy: true, migrationTags: [], migrationTag: null, schemas: [], formats: [], ...extra })
    }
    add(N('ingest'), 'viz-ingest', { VIZ_FLOORS: stamp, ...(signals ? { INGEST_SIGNALS: signals } : {}) }, { floors: ['signal-data'] })
    add(N('query'), 'viz-query', query ? { VIZ_FLOORS: stamp } : {}, { floors: query ? ['signal-data'] : [] })
    mkdirSync(stageDir, { recursive: true })
    writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify({ target: `stage-${STAGE}`, stage: STAGE, release: name, durableObjectsCodeUpdate: 'deferred 30s', order: workers.map((w) => w.name), releaseFrom: N('ingest'), workers }))
  }
  try {
    for (const [name, o] of [['r1', {}], ['r2', { signals: 'traces,logs' }]]) {
      manifest(name, o)
      const r = await captured(() => deploy({ stage: STAGE }))
      assert.equal(r.result?.exit, 0, r.log + (r.error?.stack ?? ''))
    }
    manifest('b322599', { query: false })
    const before = account.readState().calls.length
    const old = await captured(() => deploy({ stage: STAGE }))
    assert.equal(old.result?.exit, 3, old.log)
    assert.match(old.log, new RegExp(`${N('query')}: this release is below its floor \\(not stamped .*${N('ingest')} version \\S+ \\(release r2\\) set INGEST_SIGNALS=traces,logs`))
    assert.deepEqual(account.readState().calls.slice(before).map(cmd), [], 'nothing uploaded')
  } finally {
    account.restore()
    rmSync(stageDir, { recursive: true, force: true })
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('D74: deploy.sh stages the web app before anything is created or uploaded, stops if that fails, and the workflow keeps the build\'s stamp', () => {
  const sh = readFileSync(join(REPO_ROOT, 'deploy', 'deploy.sh'), 'utf8')
  assert.match(sh, /^set -euo pipefail$/m)
  const at = (text) => {
    const i = sh.indexOf(text)
    assert.ok(i >= 0, `deploy.sh no longer runs: ${text}`)
    return i
  }
  // The build's failure, and the staging's, are the script's (a failed command, and an assignment from a failed command substitution, under set -e).
  const handover = at('node deploy/app.mjs handover ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --release "$VIZ_RELEASE_SHA" --out "$HANDOVER"')
  const build = at('APP_BUILT=$(node deploy/app.mjs build ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --release "$VIZ_RELEASE_SHA" --from "$HANDOVER"')
  const order = [handover, build, at('node deploy/resources.mjs ensure'), at('node deploy/configure.mjs'), at('node deploy/smoke.mjs before'), at('node deploy/release.mjs deploy'), at('node deploy/smoke.mjs ${STAGE_ARGS')]
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the app is built and staged first, then resources, configure, what works before, release, smoke')
  // Only a stage may go without the app, and configure is then told so.
  assert.match(sh, /VIZ_WITHOUT_APP:-0\}" = 1 \]; then\n {2}\[ -n "\$STAGE" \] \|\| \{ echo "VIZ_WITHOUT_APP=1 is for a stage only/)
  assert.match(sh, /VIZ_WITHOUT_APP:-0\}" = 1 \]; then CONFIGURE_ARGS\+=\(--without-app\); fi/)
  // After an automatic rollback the manifest is not of what serves: that smoke test expects what was put back (test/smoke.test.mjs).
  assert.match(sh, /smoke\.mjs \$\{STAGE_ARGS\[@\]\+"\$\{STAGE_ARGS\[@\]\}"\} --compare-before --after-rollback \|\| rc=\$\?$/m)
  const yml = readFileSync(WORKFLOW, 'utf8')
  const deployJob = jobsOf(yml).find((j) => j.name === 'deploy').text
  assert.match(deployJob, /run: deploy\/deploy\.sh$/m)
  assert.match(deployJob, /deploy\/generated\/production\/app\.json/)
  assert.match(deployJob, /fetch-depth: 0/)
  // A manual rollback may restore any older release: its smoke test expects that one and gets the one key it needs.
  const rollbackJob = jobsOf(yml).find((j) => j.name === 'rollback').text
  assert.deepEqual([...rollbackJob.matchAll(/node deploy\/smoke\.mjs.*$/gm)].map((m) => m[0]), ['node deploy/smoke.mjs --after-rollback'])
  const [, smokeEnv] = /- name: Smoke test\n {8}env:\n((?: {10}.*\n)+)/.exec(rollbackJob)
  assert.deepEqual([...smokeEnv.matchAll(/^ {10}(\w+):/gm)].map((m) => m[1]), ['SMOKE_KEY', 'SHA'])
  // The job never builds in app/ itself, never hands deploy.sh a bare dist/, and production never goes without the app.
  assert.doesNotMatch(yml, /working-directory: app|cd app|--dist|VIZ_WITHOUT_APP/)
})

/** The text of a job before its `steps:` (its own settings: environment, permissions, env). */
const settingsOf = (jobText) => jobText.slice(0, jobText.indexOf('\n    steps:'))
/** A step's name, or what it uses. */
const nameOf = (stepText) => /name: (.+)/.exec(stepText)?.[1].trim() ?? /uses: ([^@\s]+)/.exec(stepText)?.[1] ?? '?'
/** A step that installs, builds or otherwise runs code of a package: nothing a secret may sit beside. */
const RUNS_PACKAGES = /\bnpm\b|\bnpx\b|\bpnpm\b|\byarn\b|--install-only|app\.mjs handover|\bnode_modules\/\.bin\b/
const SECRET = /secrets\.|github\.token|GITHUB_TOKEN/

test('M-1: the web app is built in a job that is given no secret and no environment, and handed to the deploy job as data; no step that installs or builds has a secret; no job has one in its env', () => {
  const yml = readFileSync(WORKFLOW, 'utf8')
  const jobs = jobsOf(yml)
  assert.deepEqual(jobs.map((j) => j.name), ['checks', 'app-build', 'deploy', 'rollback'])
  const job = (name) => jobs.find((j) => j.name === name)

  // The build job: nothing in it names a secret, the workflow's token or an environment.
  const b = job('app-build')
  assert.doesNotMatch(b.text, SECRET, 'app-build is given no secret')
  assert.doesNotMatch(b.text, /^\s*environment:/m, 'app-build has no environment (so no environment secret either)')
  assert.doesNotMatch(settingsOf(b.text), /^\s*env:/m)
  assert.match(settingsOf(b.text), /permissions:\n {6}contents: read$/)
  assert.doesNotMatch(b.text, /contents: write|id-token|actions: write/)
  const bSteps = stepsOf(b.text)
  assert.deepEqual(bSteps.map(nameOf), ['actions/checkout', 'actions/setup-node', 'Build from an export of this commit\'s sources (deploy/app.mjs handover)', 'Hand the build over'])
  for (const st of bSteps) assert.doesNotMatch(st, /^\s+env:/m, `app-build: ${nameOf(st)} sets no env`)
  assert.match(bSteps[2], /run: node deploy\/app\.mjs handover --release "\$GITHUB_SHA" --out "\$RUNNER_TEMP\/app-build"$/m)
  assert.match(bSteps[3], /uses: actions\/upload-artifact@[0-9a-f]{40}/)
  assert.match(bSteps[3], /name: app-build-\$\{\{ github\.sha \}\}\n\s+path: \$\{\{ runner\.temp \}\}\/app-build\n\s+if-no-files-found: error/)
  // It builds this run's commit, never another ref.
  assert.doesNotMatch(b.text, /^\s+ref:/m)

  // No job holds a secret in its own env: a job-level variable is in every step's environment.
  for (const j of jobs) assert.doesNotMatch(settingsOf(j.text), SECRET, `${j.name}: a secret at job level reaches every step`)
  // The called checks get none either, and ask for none.
  assert.doesNotMatch(job('checks').text, /secrets:/)
  assert.doesNotMatch(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8'), /secrets\.|secrets: inherit|github\.token/)

  // Step by step: a step that installs, builds or runs a package's code never has a secret, and
  // every install is without install scripts. The steps that do hold one are exactly these.
  const holders = {}
  for (const j of jobs) {
    for (const st of stepsOf(j.text)) {
      const where = `${j.name}: ${nameOf(st)}`
      if (RUNS_PACKAGES.test(st)) assert.doesNotMatch(st, SECRET, `${where} installs or builds, and has a secret`)
      // What the step runs (its `run:`), apart from its name.
      const command = /^\s+run: \|\s*$/m.test(st) ? runOf(st) : (/^\s+run: (.+)$/m.exec(st)?.[1] ?? '')
      if (/\bnpm (ci|install|i)\b/.test(command)) assert.match(command, /npm ci --ignore-scripts /, `${where}: an install with install scripts`)
      assert.doesNotMatch(command, /\bnpm run\b|\bnpm (install|i)\b|\bnpx\b/, `${where}: runs a package script`)
      if (SECRET.test(st)) (holders[j.name] ??= []).push(nameOf(st))
    }
  }
  assert.deepEqual(holders, {
    deploy: ['Acknowledgements', 'deploy/deploy.sh'],
    // The record is found with the workflow's own token (actions: read); the two Cloudflare steps follow it.
    rollback: ['Find the release record of ${{ inputs.rollback_to }}', 'Roll back (callers first; refused across a Durable Object migration)', 'Smoke test'],
  })
  // No checkout leaves the workflow's token on disk, where a later step's packages could read it (n-6).
  const checkouts = jobs.flatMap((j) => stepsOf(j.text).filter((st) => /actions\/checkout@/.test(st)))
  assert.equal(checkouts.length, 3)
  for (const st of checkouts) assert.match(st, /persist-credentials: false/)

  // The deploy job: waits for the build, takes it as an artifact outside the checkout, installs in
  // a step without secrets, and tells deploy.sh where the build is and that nothing is left to install.
  const d = job('deploy')
  assert.match(settingsOf(d.text), /needs: \[checks, app-build\]/)
  const dSteps = stepsOf(d.text)
  const names = dSteps.map(nameOf)
  const idx = (re) => {
    const i = names.findIndex((n) => re.test(n))
    assert.ok(i >= 0, `the deploy job has no step ${re}`)
    return i
  }
  const [download, install, acks, run] = [idx(/^The web app's build \(made by app-build/), idx(/^npm ci \(deploy tooling and the deployed components; no secrets, no install scripts\)/), idx(/^Acknowledgements$/), idx(/^deploy\/deploy\.sh$/)]
  assert.deepEqual([download, install, acks, run], [...[download, install, acks, run]].sort((x, y) => x - y), 'download, install, then the steps that hold the token')
  assert.match(dSteps[download], /name: app-build-\$\{\{ github\.sha \}\}\n(\s+#.*\n)*\s+path: \$\{\{ runner\.temp \}\}\/app-build/)
  assert.doesNotMatch(dSteps[download], /run-id|repository:|github-token/, 'the artifact of this run, and no other')
  assert.match(dSteps[install], /run: deploy\/deploy\.sh --install-only$/m)
  assert.doesNotMatch(dSteps[install], /^\s+env:/m)
  assert.match(dSteps[run], /VIZ_APP_BUILD: \$\{\{ runner\.temp \}\}\/app-build/)
  assert.match(dSteps[run], /VIZ_SKIP_NPM_CI: '1'/)
  // The deploy job runs no code of app/ or design-system/, and installs nothing of theirs.
  assert.doesNotMatch(d.text, /app\/package-lock\.json|design-system\/package-lock\.json|app\.mjs (handover|build)|working-directory: (app|design-system)/)
  // m-6 and M-2: the operator's two switches reach deploy.sh from the dispatch form.
  assert.match(yml, /app_drop_kept_files:\n\s+description: .*\n\s+type: boolean\n\s+default: false/)
  assert.match(dSteps[run], /VIZ_APP_NO_CARRY: \$\{\{ inputs\.app_drop_kept_files && '1' \|\| '0' \}\}/)
  assert.match(yml, /no_automatic_rollback:\n\s+description: .*\n\s+type: boolean\n\s+default: false/)
  assert.match(dSteps[run], /VIZ_NO_ROLLBACK: \$\{\{ inputs\.no_automatic_rollback && '1' \|\| '0' \}\}/)
  // What `release.mjs passed` reads, for a record that could not be written.
  for (const f of ['release.json', 'smoke.json', 'smoke-before.json', 'failed.json', 'previous.json']) assert.ok(dSteps.at(-1).includes(`deploy/generated/production/${f}\n`), f)
  assert.match(yml, /app_without_stage_evidence:\n\s+description: .*\n\s+type: string\n\s+default: ''/)
  assert.match(dSteps[run], /VIZ_APP_WITHOUT_STAGE_EVIDENCE: \$\{\{ inputs\.app_without_stage_evidence \}\}/)

  // deploy.sh's own installs: no install scripts, and (run whole) without the credentials in their environment.
  const sh = readFileSync(join(REPO_ROOT, 'deploy', 'deploy.sh'), 'utf8')
  for (const line of sh.split('\n').filter((l) => /\bnpm (ci|install)\b/.test(l) && !/^\s*(#|echo |note |step )/.test(l))) assert.match(line, /npm ci --ignore-scripts /, line)
  assert.doesNotMatch(sh.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'), /\bnpm run\b|\bnpx\b/)
  // The README no longer reads as isolation, and says what the remaining trust is.
  const readme = readFileSync(join(REPO_ROOT, 'deploy', 'README.md'), 'utf8')
  assert.doesNotMatch(readme, /The build gets no Cloudflare credential in its environment;/)
  assert.match(readme, /### Who can read the Cloudflare token/)
  assert.match(readme, /Removing a variable from a child's environment is not isolation/)
})

test('D74, M-1: deploy.sh, run: installs and the app\'s build get no credential in their environment; a handed-over build is only staged; a failure stops before resources, configure and the release', () => {
  // deploy.sh itself, in a tree of its own, with `node` and `npm` replaced by stubs that record each
  // call, whether the (dummy) credentials were in its environment, and fail where the test says.
  const tmp = mkdtempSync(join(tmpdir(), 'viz-deploy-sh-'))
  try {
    mkdirSync(join(tmp, 'deploy'), { recursive: true })
    writeFileSync(join(tmp, 'deploy', 'deploy.sh'), readFileSync(join(REPO_ROOT, 'deploy', 'deploy.sh')), { mode: 0o755 })
    writeFileSync(join(tmp, 'deploy', 'workers.json'), JSON.stringify({ workers: [{ name: 'viz-a', component: 'compa' }, { name: 'viz-off', component: 'compoff', deploy: false }, { name: 'viz-gateway', component: 'deploy/gateway' }] }))
    for (const d of ['compa', 'compoff', 'handed']) mkdirSync(join(tmp, d))
    for (const f of ['engine/wasm/js/viz_engine.wasm', 'engine/wasm-query/js/viz_query.wasm']) {
      mkdirSync(join(tmp, f, '..'), { recursive: true })
      writeFileSync(join(tmp, f), 'wasm')
    }
    mkdirSync(join(tmp, 'bin'))
    const calls = join(tmp, 'calls.log')
    // Whether a credential is in THIS call's environment (dummies; only "yes" or "no" is written).
    const held = 'if [ -n "${CLOUDFLARE_API_TOKEN:-}${CLOUDFLARE_ACCOUNT_ID:-}${SMOKE_KEY:-}${SOME_SERVICE_TOKEN:-}" ]; then held=CREDENTIALS; else held=clean; fi'
    writeFileSync(
      join(tmp, 'bin', 'node'),
      `#!/bin/sh
# deploy.sh's own one-line programs (node -e) run for real; every script it starts is recorded.
case "$1" in -e) exec "${process.execPath}" "$@" ;; esac
${held}
echo "$* [$held]" >> "${calls}"
case "$*" in
  "deploy/app.mjs handover"*) if [ "$FAIL_APP" = 1 ]; then echo "app: npm run build failed" >&2; exit 1; fi; echo '{"build":"abcdef0123456789"}' ;;
  "deploy/app.mjs build"*) if [ "$FAIL_STAGE" = 1 ]; then echo "app: the handed-over app build is refused" >&2; exit 1; fi; echo '{"build":"abcdef0123456789","files":7,"kept":0,"dropped":0,"via":"handover","install":"ci","filesNamed":true}' ;;
  "deploy/release.mjs deploy"*) for t in production stage-trial; do mkdir -p "${join(tmp, 'deploy', 'generated')}/$t"; echo '{}' > "${join(tmp, 'deploy', 'generated')}/$t/release.json"; done ;;
esac
exit 0
`,
      { mode: 0o755 },
    )
    writeFileSync(join(tmp, 'bin', 'npm'), `#!/bin/sh\n${held}\necho "npm $* in $(basename "$PWD") [$held]" >> "${calls}"\nexit 0\n`, { mode: 0o755 })
    const DUMMY = 'DUMMY-not-a-credential-123'
    const run = (args, env = {}, { skipSmoke = true } = {}) => {
      writeFileSync(calls, '')
      const r = spawnSync('bash', [join(tmp, 'deploy', 'deploy.sh'), ...(skipSmoke ? ['--skip-smoke'] : []), ...args], {
        encoding: 'utf8',
        env: { PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, HOME: tmp, TMPDIR: tmp, CLOUDFLARE_API_TOKEN: DUMMY, CLOUDFLARE_ACCOUNT_ID: DUMMY, SMOKE_KEY: DUMMY, SOME_SERVICE_TOKEN: DUMMY, VIZ_RELEASE_SHA: 'rel-1', VIZ_WASM_PREBUILT: '1', VIZ_SKIP_NPM_CI: '1', ...env },
      })
      const lines = readFileSync(calls, 'utf8')
      return { status: r.status, out: r.stdout + r.stderr, lines, all: lines.split('\n').filter(Boolean), calls: lines.split('\n').filter(Boolean).map((l) => l.split(' ').slice(0, 2).join(' ')) }
    }
    const ok = run([])
    assert.equal(ok.status, 0, ok.out)
    assert.deepEqual(ok.calls, ['deploy/app.mjs handover', 'deploy/app.mjs build', 'deploy/resources.mjs ensure', 'deploy/configure.mjs --release', 'deploy/release.mjs deploy'])
    // The build (third-party code) ran without the credentials in its environment; the staging, which reads Cloudflare for the kept files, with them.
    assert.match(ok.lines, /^deploy\/app\.mjs handover --release rel-1 --out (\S+viz-app-handover\.\S+) \[clean\]\ndeploy\/app\.mjs build --release rel-1 --from \1 \[CREDENTIALS\]\n/)
    assert.match(ok.out, /web app: build abcdef012345, 7 files, 0 kept from earlier builds \(built here without credentials in the build's environment\)/)
    assert.deepEqual(readdirSync(tmp).filter((n) => n.startsWith('viz-app-handover.')), [], 'the build it made itself is removed at the end')
    assert.doesNotMatch(ok.out + ok.lines, new RegExp(DUMMY), 'no credential is printed')
    // The build fails: nothing after it runs, and the script fails. The same when the staging refuses the build.
    const failed = run([], { FAIL_APP: '1' })
    assert.equal(failed.status, 1, failed.out)
    assert.deepEqual(failed.calls, ['deploy/app.mjs handover'], 'staging, resources, configure and the release never ran')
    assert.match(failed.out, /exit 1/)
    const refused = run([], { FAIL_STAGE: '1' })
    assert.equal(refused.status, 1, refused.out)
    assert.deepEqual(refused.calls, ['deploy/app.mjs handover', 'deploy/app.mjs build'], 'resources, configure and the release never ran')

    // A build handed over (the workflow): nothing is built here, it is only verified and staged.
    const handed = run([], { VIZ_APP_BUILD: join(tmp, 'handed'), GITHUB_ACTIONS: 'true' })
    assert.equal(handed.status, 0, handed.out)
    assert.deepEqual(handed.calls, ['deploy/app.mjs build', 'deploy/resources.mjs ensure', 'deploy/configure.mjs --release', 'deploy/release.mjs deploy'])
    assert.match(handed.lines, new RegExp(`^deploy/app\\.mjs build --release rel-1 --from ${join(tmp, 'handed')} \\[CREDENTIALS\\]\\n`))
    assert.equal(existsSync(join(tmp, 'handed')), true, 'a build handed over is not this script\'s to remove')
    // Under GitHub Actions the job that holds the token never builds: without a handed-over build it stops.
    const inCi = run([], { GITHUB_ACTIONS: 'true' })
    assert.equal(inCi.status, 1, inCi.out)
    assert.deepEqual(inCi.calls, [], 'nothing ran')
    assert.match(inCi.out, /under GitHub Actions the web app is built by the job that holds no secret \(app-build\) and handed over: VIZ_APP_BUILD is not set/)
    assert.equal(run([], { VIZ_APP_BUILD: join(tmp, 'no-such-dir') }).status, 1)

    // The installs: every deployed component and deploy/, without install scripts, without the credentials.
    const installs = run([], { VIZ_SKIP_NPM_CI: '0' })
    assert.equal(installs.status, 0, installs.out)
    assert.deepEqual(installs.all.filter((l) => l.startsWith('npm ')), ['npm ci --ignore-scripts --no-audit --no-fund --loglevel=error in deploy [clean]', 'npm ci --ignore-scripts --no-audit --no-fund --loglevel=error in compa [clean]'])
    // --install-only: the same and nothing else, with no credential needed; beside one it refuses.
    const only = spawnSync('bash', [join(tmp, 'deploy', 'deploy.sh'), '--install-only'], { encoding: 'utf8', env: { PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, HOME: tmp } })
    writeFileSync(calls, '')
    const again = spawnSync('bash', [join(tmp, 'deploy', 'deploy.sh'), '--install-only'], { encoding: 'utf8', env: { PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, HOME: tmp } })
    assert.deepEqual([only.status, again.status], [0, 0], only.stdout + only.stderr)
    assert.deepEqual(readFileSync(calls, 'utf8').split('\n').filter(Boolean), ['npm ci --ignore-scripts --no-audit --no-fund --loglevel=error in deploy [clean]', 'npm ci --ignore-scripts --no-audit --no-fund --loglevel=error in compa [clean]'])
    writeFileSync(calls, '')
    const beside = spawnSync('bash', [join(tmp, 'deploy', 'deploy.sh'), '--install-only'], { encoding: 'utf8', env: { PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, HOME: tmp, CLOUDFLARE_API_TOKEN: DUMMY } })
    assert.equal(beside.status, 2)
    assert.match(beside.stderr, /--install-only: CLOUDFLARE_API_TOKEN is set, and an install is where it must not be/)
    assert.doesNotMatch(beside.stdout + beside.stderr, new RegExp(DUMMY))
    assert.equal(readFileSync(calls, 'utf8'), '', 'nothing was installed')

    // A stage: built for the stage; without the app only when asked, and configure is told; production never.
    const stage = run(['--stage', 'trial'])
    assert.equal(stage.status, 0, stage.out)
    assert.match(stage.lines, /deploy\/app\.mjs handover --stage trial --release rel-1 --out \S+ \[clean\]\ndeploy\/app\.mjs build --stage trial --release rel-1 --from \S+ \[CREDENTIALS\]\n/)
    assert.doesNotMatch(stage.lines, /--without-app/)
    const without = run(['--stage', 'trial'], { VIZ_WITHOUT_APP: '1' })
    assert.equal(without.status, 0, without.out)
    assert.deepEqual(without.calls, ['deploy/resources.mjs ensure', 'deploy/configure.mjs --stage', 'deploy/release.mjs deploy'])
    assert.match(without.lines, /deploy\/configure\.mjs --stage trial --without-app --release rel-1/)
    const production = run([], { VIZ_WITHOUT_APP: '1' })
    assert.equal(production.status, 1, production.out)
    assert.deepEqual(production.calls, [], 'nothing ran')
    assert.match(production.out, /VIZ_WITHOUT_APP=1 is for a stage only/)
    // m-6: the operator's way to drop a bad build's kept files, said in the summary.
    const noCarry = run([], { VIZ_APP_NO_CARRY: '1' })
    assert.match(noCarry.lines, /deploy\/app\.mjs build --release rel-1 --from \S+ --no-carry \[CREDENTIALS\]\n/)
    assert.match(noCarry.out, /web app: NO file of earlier builds kept, as asked \(VIZ_APP_NO_CARRY=1\)/)
    assert.doesNotMatch(ok.out, /NO file of earlier builds kept/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

const everyWorkflow = () => readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).map((name) => ({ name, yml: readFileSync(join(WORKFLOWS, name), 'utf8') }))
/** What a step runs: its `run: |` block, or its one line. */
const scriptOf = (st) => (/^\s+run: \|\s*$/m.test(st) ? runOf(st) : (/^\s+run: (.+)$/m.exec(st)?.[1] ?? ''))
const withoutComments = (text) => text.replace(/^\s*#.*$/gm, '')

test('every workflow: actions pinned to one commit each, a read-only token left on no disk, a time limit, nothing written into a script, no trigger that gives a fork\'s code this repository\'s rights', () => {
  const pins = {}
  const all = everyWorkflow()
  assert.deepEqual(all.map((w) => w.name).sort(), ['browser-suites.yml', 'browsers.yml', 'ci.yml', 'deploy.yml', 'e2e.yml', 'front-page.yml'], 'a new workflow: read these rules, then add it here')
  for (const { name, yml } of all) {
    const text = withoutComments(yml)
    assert.match(text, /^permissions:\n {2}contents: read\n\n/m, `${name}: the workflow's token reads contents and nothing else`)
    assert.doesNotMatch(text, /: write\b|write-all/, `${name}: nothing is given write access`)
    assert.doesNotMatch(text, /pull_request_target|workflow_run|secrets: inherit/, name)
    for (const m of text.matchAll(/uses: (\S+)(.*)/g)) {
      if (m[1].startsWith('./.github/workflows/')) {
        assert.ok(existsSync(join(REPO_ROOT, m[1])), `${name}: ${m[1]}`)
        continue
      }
      const [, action, sha] = /^([\w-]+\/[\w-]+)@([0-9a-f]{40})$/.exec(m[1]) ?? []
      assert.ok(sha, `${name}: ${m[1]} is not pinned to a commit`)
      assert.match(m[2], /^ # v\d+\.\d+\.\d+$/, `${name}: ${m[1]} does not say which version that is`)
      assert.equal((pins[action] ??= sha), sha, `${action} is pinned to two commits`)
    }
    for (const job of jobsOf(yml)) {
      const where = `${name}, ${job.name}`
      if (/^ {4}uses: /m.test(job.text)) continue // its steps are the called workflow's
      assert.match(job.text, /^ {4}runs-on: ubuntu-24\.04$/m, `${where}: a named runner image, not "latest"`)
      assert.match(job.text, /^ {4}timeout-minutes: \d+$/m, `${where}: no time limit (GitHub's is six hours)`)
      const steps = stepsOf(job.text)
      assert.ok(steps.length > 0, where)
      for (const st of steps) {
        if (/actions\/checkout@/.test(st)) assert.match(st, /persist-credentials: false/, `${where}: a checkout leaves the token on disk, where any later step's packages can read it`)
        // An input, a branch's name or a pull request's title put into a script is run as part of it. An environment variable is not.
        assert.doesNotMatch(scriptOf(st), /\$\{\{/, `${where}, ${nameOf(st)}: an expression inside a script; pass it by \`env\``)
      }
    }
  }
  assert.equal(Object.keys(pins).length, 5, Object.keys(pins).join())
})

test('secrets: two workflows have any; there, a job that holds one is in the production environment, refuses every ref but main first, and gives it to no step that runs a package', () => {
  const holders = {}
  for (const { name, yml } of everyWorkflow()) {
    const jobs = jobsOf(yml)
    assert.doesNotMatch(withoutComments(yml.slice(0, yml.indexOf('\njobs:'))), SECRET, `${name}: a secret above the jobs is in every step`)
    for (const job of jobs) {
      const text = withoutComments(job.text)
      if (!/^ {4}steps:/m.test(text)) {
        assert.doesNotMatch(text, SECRET, `${name}, ${job.name}`)
        continue
      }
      assert.doesNotMatch(settingsOf(text), SECRET, `${name}, ${job.name}: a secret at job level is in every step`)
      const steps = stepsOf(text)
      const holding = steps.filter((st) => SECRET.test(st))
      if (!holding.length) {
        assert.doesNotMatch(settingsOf(text), /^\s*environment:/m, `${name}, ${job.name}: an environment, and no use for its secrets`)
        continue
      }
      ;(holders[name] ??= {})[job.name] = holding.map(nameOf)
      // e2e.yml deploys a stage: it uses the environment's secrets without a deployment to "production" being recorded.
      assert.match(settingsOf(text), name === 'e2e.yml' ? /environment:\n\s+name: production\n\s+deployment: false\n/ : /environment:\n\s+name: production\n(?!\s+deployment:)/, `${name}, ${job.name}`)
      const gate = runOf(steps[0])
      const at = (ref) => spawnSync('bash', ['-c', gate], { env: { PATH: process.env.PATH, GITHUB_REF: ref } }).status
      assert.equal(at('refs/heads/main'), 0, `${name}, ${job.name}: main passes the first step`)
      for (const ref of ['refs/heads/claude/x', 'refs/tags/v1', 'refs/heads/main2', 'refs/pull/1/merge', '']) assert.equal(at(ref), 1, `${name}, ${job.name}: the first step refuses ${ref || 'no ref'}`)
      for (const st of steps) {
        const script = scriptOf(st)
        if (SECRET.test(st)) assert.doesNotMatch(script, RUNS_PACKAGES, `${name}, ${job.name}, ${nameOf(st)}: installs or builds, and has a secret`)
        if (/\bnpm\b/.test(script)) assert.match(script, /npm ci --ignore-scripts /, `${name}, ${job.name}, ${nameOf(st)}`)
      }
    }
  }
  assert.deepEqual(Object.keys(holders), ['deploy.yml', 'e2e.yml'])
  assert.deepEqual(holders['e2e.yml'], {
    check: ['There are suites, and nothing is deployed under the stage\'s name'],
    suites: ['Deploy the stage, two tenants, the webhook receiver'],
    destroy: ['Delete the stage and the receiver, and check that nothing is left'],
  })
})

/** A GitHub expression, evaluated: the ones here use only what means the same in JavaScript. */
function evaluated(expression, context) {
  const e = expression.replace(/^\$\{\{|\}\}$/g, '').trim()
  assert.match(e, /^[\w\s.()!=&|'\-/[\]{}]+$/, e)
  const names = Object.keys(context)
  return Function(...names, `return (${e.replace(/\.([a-z]+-[a-z-]+)/g, "['$1']")})`)(...names.map((n) => context[n]))
}

test('ci.yml: a pull request runs the browser suites its files need, a run by hand all of them, a push and the checks before any deploy none; "CI passed" waits for every other job', () => {
  const yml = readFileSync(join(WORKFLOWS, 'ci.yml'), 'utf8')
  const jobs = jobsOf(yml)
  const which = /WHICH: (\$\{\{.*\}\})/.exec(yml)[1]
  const of = (event_name, inputs = {}) => evaluated(which, { github: { event_name }, inputs })
  assert.equal(of('pull_request'), 'changed')
  assert.equal(of('workflow_dispatch', { browsers: true }), 'all')
  assert.equal(of('workflow_dispatch', { browsers: false }), 'none')
  assert.equal(of('push'), 'none')
  // Called by deploy.yml, started by hand: the event is that run's, and `inputs` are the ones it was called with, none.
  assert.equal(of('workflow_dispatch'), 'none')
  assert.match(yml, /^ {2}workflow_call: \{\}$/m)
  const discover = jobs.find((j) => j.name === 'discover')
  assert.match(discover.text, /fetch-depth: 2/, 'the merge commit and what it was merged into (deploy/ci/browsers.mjs changedFiles)')

  const passed = jobs.find((j) => j.name === 'passed')
  assert.match(passed.text, /^ {4}name: CI passed$/m, 'the name a branch rule requires')
  const needs = /^ {4}needs: \[(.*)\]$/m.exec(passed.text)[1].split(', ')
  assert.deepEqual([...needs].sort(), jobs.map((j) => j.name).filter((n) => n !== 'passed').sort(), 'every other job')
  const runs = (ref) => evaluated(/^ {4}if: (.*)$/m.exec(passed.text)[1], { always: () => true, github: { ref } })
  assert.equal(runs('refs/pull/7/merge'), true)
  assert.equal(runs('refs/heads/main'), false)
  // Each job that may have nothing to do is started by the list passed.mjs judges it by.
  assert.deepEqual(Object.keys(LISTS).sort(), needs.filter((n) => n !== 'discover').sort())
  for (const [name, list] of Object.entries(LISTS)) {
    assert.match(discover.text, new RegExp(`^ {6}${list}: \\$\\{\\{ steps\\.`, 'm'), `discover has no output ${list}`)
    if (name !== 'typescript') assert.match(jobs.find((j) => j.name === name).text, new RegExp(`^ {4}if: needs\\.discover\\.outputs\\.${list} != '\\[\\]'$`, 'm'), name)
  }
})

/** The events that start a workflow. */
const eventsOf = (yml) => [...yml.slice(yml.indexOf('\non:\n'), yml.indexOf('\npermissions:')).matchAll(/^ {2}(\w+):/gm)].map((m) => m[1])

test('a newer push to a branch or a pull request stops the run before it; nothing stops the checks of a deploy, a deploy, the weekly run or one started by hand', () => {
  const of = (file) => {
    const yml = readFileSync(join(WORKFLOWS, file), 'utf8'), [, group, cancel] = /^concurrency:\n(?: +#.*\n)* {2}group: (.*)\n {2}cancel-in-progress: (.*)$/m.exec(yml)
    const name = /^name: (.*)$/m.exec(yml)[1]
    return {
      yml,
      stops: (github) => (cancel === 'false' ? false : evaluated(cancel, { github })),
      // The group's name for a run; `workflow` is the name of the workflow that was started, also in one it calls.
      group: (github) => group.replace(/\$\{\{.*?\}\}/g, (e) => evaluated(e, { github: { workflow: name, ...github } })),
    }
  }
  const [main, branch, pull] = ['refs/heads/main', 'refs/heads/claude/x', 'refs/pull/7/merge']
  const ci = of('ci.yml'), weekly = of('browsers.yml'), deployment = of('deploy.yml')
  assert.equal(ci.stops({ event_name: 'push', ref: branch }), true)
  assert.notEqual(ci.group({ event_name: 'push', ref: branch }), ci.group({ event_name: 'workflow_dispatch', ref: branch }))
  for (const w of [ci, weekly]) {
    assert.equal(w.stops({ event_name: 'pull_request', ref: pull }), true)
    assert.equal(w.stops({ event_name: 'workflow_dispatch', ref: branch }), false)
    assert.notEqual(w.group({ event_name: 'workflow_dispatch', ref: branch }), w.group({ event_name: 'workflow_dispatch', ref: `${branch}y` }))
  }
  assert.notEqual(weekly.group({ event_name: 'schedule', ref: main }), weekly.group({ event_name: 'workflow_dispatch', ref: main }))
  assert.equal(weekly.stops({ event_name: 'schedule', ref: main }), false)
  // Whatever starts a deploy, on main: neither its checks (ci.yml, called) nor the deploy itself is stopped by a later run.
  assert.deepEqual(eventsOf(deployment.yml), ['push', 'workflow_dispatch'])
  for (const event_name of eventsOf(deployment.yml)) for (const w of [ci, deployment]) assert.equal(w.stops({ event_name, ref: main }), false, event_name)
  assert.equal(new Set(['push', 'workflow_dispatch'].map((event_name) => deployment.group({ event_name, ref: main }))).size, 1, 'one deploy at a time')
  // Two pull requests never share a group, also when their branches have the same name (from two forks).
  const of7 = { event_name: 'pull_request', ref: pull, head_ref: 'patch-1' }
  assert.notEqual(ci.group(of7), ci.group({ ...of7, ref: 'refs/pull/8/merge' }))
  assert.equal(ci.group(of7), ci.group({ ...of7 }))
})

test('browser-suites.yml: packages are installed without their install scripts, and a suite is given the engine and the time its entry names', () => {
  const [{ text }] = jobsOf(readFileSync(join(WORKFLOWS, 'browser-suites.yml'), 'utf8'))
  const steps = stepsOf(text)
  const installs = steps.filter((st) => /\bnpm\b/.test(scriptOf(st)))
  assert.equal(installs.length, 1)
  for (const m of scriptOf(installs[0]).matchAll(/\bnpm (.*)/g)) assert.match(m[1], /^ci --ignore-scripts /)
  // Its name says Firefox, WebKit or a time a minute into a year; without these the run is one more in Chromium at the usual time.
  const run = steps.filter((st) => /browsers\.mjs run /.test(scriptOf(st)))
  assert.equal(run.length, 1)
  for (const [name, flag] of [['JOB', ' run "$JOB" '], ['ENGINE', ' --engine "$ENGINE" '], ['NOW', ' --now "$NOW" ']]) {
    assert.match(run[0], new RegExp(`^\\s+${name}: \\$\\{\\{ matrix\\.${name.toLowerCase()} \\}\\}$`, 'm'), name)
    assert.ok(scriptOf(run[0]).includes(flag), flag)
  }
})

test('e2e.yml: by hand only; what it deployed is destroyed after a failure and after a cancel, and a stage it did not make never', () => {
  const yml = readFileSync(join(WORKFLOWS, 'e2e.yml'), 'utf8')
  assert.deepEqual(eventsOf(yml), ['workflow_dispatch'])
  assert.match(yml, /concurrency:\n(\s+#.*\n)*\s+group: e2e-stage\n\s+cancel-in-progress: false/)
  const jobs = Object.fromEntries(jobsOf(yml).map((j) => [j.name, j.text]))
  assert.deepEqual(Object.keys(jobs), ['check', 'build', 'suites', 'destroy'])
  // Everything waits for the look at the name: a run that could not look deploys nothing and deletes nothing.
  const needs = Object.fromEntries(Object.entries(jobs).map(([name, text]) => [name, /^ {4}needs: (.*)$/m.exec(text)?.[1]]))
  assert.deepEqual(needs, { check: undefined, build: 'check', suites: '[check, build]', destroy: '[check, suites]' })
  for (const name of ['build', 'suites']) assert.doesNotMatch(jobs[name], /^ {4}if: /m, `${name} is skipped when what it needs did not succeed: no condition of its own says otherwise`)
  const condition = /^ {4}if: (.*)$/m.exec(jobs.destroy)[1]
  const destroys = (result, { check = 'success', not_ours = '', only_destroy = false } = {}) => evaluated(condition, { always: () => true, inputs: { only_destroy }, needs: { check: { result: check }, suites: { result, outputs: { not_ours } } } })
  for (const result of ['success', 'failure', 'cancelled']) assert.equal(destroys(result), true, result)
  assert.equal(destroys('skipped'), false, 'the build failed: nothing was deployed, and a stage of that name is not this run\'s')
  assert.equal(destroys('failure', { not_ours: 'true' }), false, 'the name was taken meanwhile')
  // The name was taken, could not be looked up, or the run was cancelled before that: GitHub calls `suites` skipped or cancelled.
  for (const check of ['failure', 'cancelled']) for (const result of ['skipped', 'cancelled']) assert.equal(destroys(result, { check }), false, `check: ${check}, suites: ${result}`)
  assert.equal(destroys('skipped', { check: 'skipped', only_destroy: true }), true)
  assert.equal(evaluated(/^ {4}if: (.*)$/m.exec(jobs.check)[1], { inputs: { only_destroy: true } }), false)
  assert.equal(evaluated(/^ {4}if: (.*)$/m.exec(jobs.check)[1], { inputs: { only_destroy: false } }), true)
  assert.match(jobs.suites, /not_ours: \$\{\{ steps\.up\.outputs\.not_ours \}\}/)
  // The results are kept of a run that failed too, and the deletion has the time for a bucket the suites have filled (one object at a time).
  const kept = stepsOf(jobs.suites).filter((st) => /actions\/upload-artifact@/.test(st))
  assert.equal(kept.length, 1)
  assert.match(kept[0], /^\s+if: \$\{\{ always\(\) \}\}$/m)
  assert.ok(Number(/^ {4}timeout-minutes: (\d+)$/m.exec(jobs.destroy)[1]) >= 45)
  // The steps are e2e.sh's, on one stage; what is kept is the results, never the state directory with the keys.
  assert.deepEqual([...yml.matchAll(/run: (deploy\/e2e\.sh .*)$/gm)].map((m) => m[1]), [
    'deploy/e2e.sh check --stage e2e',
    'deploy/e2e.sh up --stage e2e --state "$RUNNER_TEMP/e2e-state"',
    'deploy/e2e.sh suites --state "$RUNNER_TEMP/e2e-state" --out "$RUNNER_TEMP/e2e-results" --only "$ONLY"',
    'deploy/e2e.sh down --stage e2e',
  ])
  assert.deepEqual([...jobs.suites.matchAll(/^\s+path: (.*e2e.*)$/gm)].map((m) => m[1]), ['${{ runner.temp }}/e2e-results'])
})
