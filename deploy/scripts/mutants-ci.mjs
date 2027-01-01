#!/usr/bin/env node
// Mutation check for what decides which checks a pull request gets and what a workflow may do (D109): deploy/ci/browsers.mjs,
// deploy/ci/passed.mjs, deploy/e2e.sh and the workflow files; and for the check of the mutation harnesses themselves (AGENTS.md,
// "Tests must have teeth"). Each mutant is one text replacement; the test file named beside it must fail with it. The file is
// restored after every mutant, also on failure.
//
//   node deploy/scripts/mutants-ci.mjs [text]    in a COPY of the repository outside any git work tree; with text, only the mutants
//                                                whose name contains it. The copy needs no installed packages
//   node deploy/scripts/mutants-ci.mjs --check   anywhere: changes nothing; fails when a mutant's text is not in its file exactly once
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../lib/common.mjs'

const B = 'deploy/ci/browsers.mjs'
const P = 'deploy/ci/passed.mjs'
const S = 'deploy/e2e.sh'
const CI = '.github/workflows/ci.yml'
const E = '.github/workflows/e2e.yml'
const SUITES = '.github/workflows/browser-suites.yml'
const WEEKLY = '.github/workflows/browsers.yml'
const DEPLOY = '.github/workflows/deploy.yml'
const [browsers, workflow, stage, harnesses] = ['browsers', 'workflow', 'e2e-stage', 'mutants-check'].map((t) => `deploy/test/${t}.test.mjs`)

const MUTANTS = [
  // Which suites a pull request gets
  ['a suite is dropped from its job', B, "suite('node e2e/monitors.cjs', 127)", "suite('node e2e/keys.cjs', 88)", browsers],
  ['the design system\'s check loses its rendered part', B, "suite('node tools/check.mjs', 890)", "suite('node tools/check.mjs --no-render', 890)", browsers],
  ['a change to the dashboard model starts no app suite', B, "app: ['app/', 'design-system/', 'dashboard/src/', ", "app: ['app/', 'design-system/', ", browsers],
  ['a file the gateway imports is not among the local stack\'s', B, "'deploy/lib/', 'docs/site.json',", "'deploy/lib/',", browsers],
  ['a change to this tooling starts nothing', B, "'deploy/ci/browsers.mjs', 'deploy/ci/browsers/'],", "'deploy/ci/browsers/'],", browsers],
  ['the whole design system counts as text nobody reads', B, '|^design-system\\/reviews\\/(?!', '|^design-system\\/(?!', browsers],
  ['a directory whose name only begins alike starts the job', B, "p.endsWith('/') ? f.startsWith(p) : f === p", "f.startsWith(p.replace(/\\/$/, ''))", browsers],
  ['the changed files are what main brought', B, "'HEAD^1', 'HEAD'", "'HEAD^2', 'HEAD'", browsers],
  ['the old name of a moved file is not a change', B, "'--name-only', '--no-renames',", "'--name-only', '-M10%',", browsers],
  ['a name with a letter outside ASCII is quoted, and matches no path', B, "['diff', '-z', '--name-only',", "['diff', '--name-only',", browsers],
  ['files that cannot be listed are no files', B, "  if (r.status !== 0) throw new Error(`the files", "  if (r.status !== 0) return []\n  if (false) throw new Error(`the files", browsers],
  ['a push runs every browser suite', B, "  if (which === 'none') return []\n", "  if (which === 'none') return JOBS\n", browsers],
  ['the weekly run leaves WebKit out', B, "...['firefox', 'webkit'].flatMap(", "...['firefox'].flatMap(", browsers],
  ['a branch that merges main runs every engine for what main has run already', WEEKLY, "  pull_request:\n    branches: [main]\n", "  push:\n    branches: ['claude/**']\n", browsers],
  ['a new version of Playwright is tried in Chromium only before it is merged', WEEKLY, "paths: ['deploy/ci/browsers/**', ", 'paths: [', browsers],
  // What a run says
  ['a job passes when one of its commands did', B, 'return rows.every((r) => !r.wrong) ? 0 : 1', 'return rows.some((r) => !r.wrong) ? 0 : 1', browsers],
  ['a suite passes whatever it exited with', B, "  if (code !== 0) return `exit ${code}`\n", '', browsers],
  ['a suite that says FAIL and exits 0 passes', B, "  if (fails.length) return `exit 0, and", "  if (false) return `exit 0, and", browsers],
  ['a suite that made fewer checks than its entry names passes', B, '  if (pass < checks) return `exit 0 after', '  if (false) return `exit 0 after', browsers],
  ['a suite that checked nothing passes', B, '  if (pass < checks) return `exit 0 after', '  if (pass && pass < checks) return `exit 0 after', browsers],
  ['a suite whose entry names no number of checks', B, "suite('node e2e/keys.cjs', 140)", "step('node e2e/keys.cjs')", browsers],
  ['the pages the audit read are not counted', B, ' + pages * configurations\n', '\n', browsers],
  ['the results take the place of somebody\'s files', B, "  if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, OURS))) throw", '  if (false) throw', browsers],
  ['a suite that was killed passed', B, 'done(code ?? `killed: ${signal}`)', 'done(code ?? 0)', browsers],
  ['the first failing suite ends the job', B, "if (code !== 0 && line === 'npm run build') break", 'if (code !== 0) break', browsers],
  ['speeds are judged on a runner', B, "times || env.VIZ_E2E_TIMES === '1' ? '1' : '0'", "'1'", browsers],
  ['the suites run at the runner\'s time', B, "if (now !== 'real' && job.clock !== false) e.VIZ_E2E_NOW = now", 'if (false) e.VIZ_E2E_NOW = now', browsers],
  ['what is not made in another engine is not refused', B, "if (engine !== 'chromium' && job.engines === false) throw", 'if (false) throw', browsers],
  ['the summary leaves out what was not made', B, "${lines('Not made here:', rows.flatMap((r) => r.skips))}", '', browsers],
  // "CI passed"
  ['a job that was skipped passes, whatever it had to do', P, "if (result === 'skipped' && list === '[]') continue", "if (result === 'skipped') continue", browsers],
  ['a cancelled job passes', P, "if (result === 'success') continue", "if (result === 'success' || result === 'cancelled') continue", browsers],
  ['what there was to check is not known, and that passes', P, "if (needs?.discover?.result !== 'success') return [", 'if (false) return [', browsers],
  ['the job says what failed and passes', P, 'process.exitCode = found.length ? 1 : 0', 'process.exitCode = 0', browsers],
  ['"CI passed" does not wait for the browser suites', CI, 'needs: [discover, wasm, rust, typescript, browsers, local-stack]', 'needs: [discover, wasm, rust, typescript, local-stack]', workflow],
  ['"CI passed" is skipped when a job failed', CI, "if: ${{ always() && github.ref != 'refs/heads/main' }}", "if: ${{ github.ref == 'refs/heads/main' }}", workflow],
  ['the browser suites start by another list than the one they are judged by', CI, "if: needs.discover.outputs.browsers != '[]'", "if: needs.discover.outputs.stack != '[]'", workflow],
  ['a deploy started by hand runs every browser suite', CI, "|| inputs.browsers && 'all' ||", "|| github.event_name == 'workflow_dispatch' && 'all' ||", workflow],
  ['a pull request is checked out without what it was merged into', CI, 'fetch-depth: 2', 'fetch-depth: 1', workflow],
  ['the runs in Firefox and WebKit are runs in Chromium', SUITES, ' --engine "$ENGINE"', '', workflow],
  ['the runs at the times that break a test are at the usual time', SUITES, ' --now "$NOW"', '', workflow],
  // What a workflow may do
  ['the browser jobs run the install scripts of what they install', SUITES, 'npm ci --ignore-scripts', 'npm ci', workflow],
  ['an action by its tag', SUITES, 'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0', 'actions/cache@v6 # v6.1.0', workflow],
  ['the token is left on disk beside npm packages', SUITES, '        with:\n          persist-credentials: false\n', '', workflow],
  ['the called workflow can write', SUITES, 'permissions:\n  contents: read\n', 'permissions:\n  contents: write\n', workflow],
  ['an input written into a script', E, '--only "$ONLY"', '--only "${{ inputs.only }}"', workflow],
  ['a job without a time limit', SUITES, '    timeout-minutes: 35\n', '', workflow],
  ['the suites are given the account\'s token', E, '          ONLY: ${{ inputs.only }}\n', '          ONLY: ${{ inputs.only }}\n          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n', workflow],
  ['the installs run beside the token', E, '        run: deploy/deploy.sh --install-only\n', '        env:\n          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n        run: deploy/deploy.sh --install-only\n', workflow],
  ['the end-to-end run deploys from any branch', E, '            echo "::error::This workflow runs from main only, and this run is on ${GITHUB_REF}: it deploys with the account\'s credentials. For a branch, run the same steps by hand: deploy/e2e.sh all --stage <name> (deploy/README.md, End to end)."\n            exit 1\n          fi\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: \'22\'\n          cache: npm\n', '            echo "not main"\n          fi\n', workflow],
  ['a test stage is recorded as a deployment to production', E, "    timeout-minutes: 45\n    environment:\n      name: production\n      deployment: false\n", "    timeout-minutes: 45\n    environment:\n      name: production\n", workflow],
  // The end-to-end stage is always destroyed, and only ours
  ['a stage is made for a directory that still holds a key', S, '    if [ -e "$STATE/$key" ] || [ -L "$STATE/$key" ]; then', '    if false; then', stage],
  ['a failed or cancelled run leaves the stage', E, 'if: ${{ always() && (', 'if: ${{ (needs.suites.result == \'success\') && (', workflow],
  ['a stage somebody else made is destroyed', E, " && needs.suites.outputs.not_ours != 'true'", '', workflow],
  ['a stage is destroyed although this run built nothing', E, "needs.suites.result != 'skipped' && ", '', workflow],
  ['a run that could not look at the name destroys what stands there', E, "needs.check.result == 'success' && ", '', workflow],
  ['the deletion of the stage has five minutes', E, "    timeout-minutes: 45\n", "    timeout-minutes: 5\n", workflow],
  ['the results of a failed end-to-end run are not kept', E, "        if: ${{ always() }}\n        uses: actions/upload-artifact", "        uses: actions/upload-artifact", workflow],
  ['the stage is deployed without a look at the name first', E, '    needs: [check, build]\n', '    needs: build\n', workflow],
  ['the keys are kept with the results', E, 'path: ${{ runner.temp }}/e2e-results', 'path: ${{ runner.temp }}/e2e-*', workflow],
  ['a second run cancels the first, and its teardown', E, 'cancel-in-progress: false', 'cancel-in-progress: true', workflow],
  ['a stage that is there is taken over', S, '  if [ -n "$there" ]; then\n', '  if false; then\n', stage],
  ['the workflow is not told that the stage is somebody\'s', S, 'echo "not_ours=true" >> "$GITHUB_OUTPUT"', ':', stage],
  ['the stage is claimed before it is known to be free', S, '  need STAGE STATE\n  mask\n', '  need STAGE STATE\n  OURS=1\n  mask\n', stage],
  ['the stage is claimed only once it is deployed', S, '  deploy/deploy.sh --stage "$STAGE"\n', '  OURS=0\n  deploy/deploy.sh --stage "$STAGE"\n  OURS=1\n', stage],
  ['nothing is destroyed when a step fails', S, '    trap clean EXIT\n', '', stage],
  ['a stage that could not be destroyed is no failure', S, '> "$OUT/destroy.log" 2>&1 || rc=1', '> "$OUT/destroy.log" 2>&1 || true', stage],
  ['the deletion writes to whoever started the run, who may be gone', S, '--stage "$STAGE" > "$OUT/destroy.log" 2>&1 || rc=1', '--stage "$STAGE" || rc=1', stage],
  ['a second Ctrl-C reaches the deletion, which is Node\'s and ends', S, 'then setsid --wait "$@"; else', 'then "$@"; else', stage],
  ['a stage is deployed with no suites to run on it', S, '  if [ ! -f e2e/run.mjs ]; then\n', '  if false; then\n', stage],
  ['`check` does not look', S, 'check() {\n  need STAGE\n  mask\n  startable\n', 'check() {\n  need STAGE\n  mask\n', stage],
  ['a line nobody can read any more ends the run before it can delete', S, "    trap 'exit 141' PIPE\n", '', stage],
  ['a second hang-up ends the script while it deletes', S, "trap '' HUP INT PIPE TERM", "trap '' INT PIPE TERM", stage],
  ['a second Ctrl-C ends the script while it deletes', S, "trap '' HUP INT PIPE TERM", "trap '' HUP PIPE TERM", stage],
  ['the teardown is tried once', S, 'for try in 1 2 3; do', 'for try in 3; do', stage],
  ['the stage is kept when the receiver cannot be deleted', S, 'sink-down --stage "$STAGE" || bad=1\n', 'sink-down --stage "$STAGE" || return 1\n', stage],
  ['the suites run with the account\'s token', S, 'env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID node e2e/run.mjs', 'node e2e/run.mjs', stage],
  ['the suites\' failure is lost', S, '--only "$ONLY"} || rc=$?\n', '--only "$ONLY"} || true\n', stage],
  ['no results, and a pass', S, '|| { if [ "$rc" -eq 0 ]; then rc=1; fi; }', '|| true', stage],
  ['no test ran, and a pass', S, 'if (r.passed + r.failed + r.todo === 0) {', 'if (false) {', stage],
  ['the results name the account', S, '.replace(/([\\w-]+\\.)+workers\\.dev/g, "the-stage.workers.dev")', '', stage],
  ['the log names the account', S, 'down() {\n  need STAGE\n  mask\n', 'down() {\n  need STAGE\n', stage],
  ['the keys\' directory can be read by others', S, '  chmod 700 "$STATE"\n', '  chmod 755 "$STATE"\n', stage],
  ['the keys are left behind', S, '      rm -rf "$STATE"\n', '', stage],
  ['the stage never expires', S, 'new Date(Date.now() + 3 * 3600e3)', 'new Date(Date.now() + 3000 * 3600e3)', stage],
  ['a migration of a Worker that is not deployed is acknowledged', S, '(w) => w.deploy !== false && w.migrationTag', '(w) => w.migrationTag', stage],

  // Which run stops which
  ['the checks of a deploy are stopped by the next push to main', CI, "(github.event_name == 'push' && github.ref != 'refs/heads/main')", "github.event_name == 'push'", workflow],
  ['a deploy is stopped by the next', DEPLOY, 'cancel-in-progress: false', 'cancel-in-progress: true', workflow],
  ['a newer push to a branch leaves the older run going', CI, " || (github.event_name == 'push' && github.ref != 'refs/heads/main')", '', workflow],
  ['two pull requests whose branches have the same name stop each other', CI, '-${{ github.event_name }}-${{ github.ref }}', '-${{ github.event_name }}-${{ github.head_ref || github.ref }}', workflow],
  ['a run started by hand, for one engine, stops the weekly one', WEEKLY, "cancel-in-progress: ${{ github.event_name == 'pull_request' }}", 'cancel-in-progress: true', workflow],

  // The mutation harnesses
  ['a harness goes on to its mutants though its tests cannot start', 'janitor/scripts/mutants.mjs', "  if (out === null) continue\n", '  continue\n', harnesses],
  ['a harness that counts only failing tests as kills has no first run', 'mcp/scripts/mutants.mjs', 'if (!unmutated?.success) {', 'if (false) {', harnesses],
]

if (process.argv[2] === '--check') (await import('../ci/mutants-check.cjs')).default(REPO_ROOT, MUTANTS.map(([name, ...edit]) => ({ name, edits: [edit] })))

if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: REPO_ROOT }).status === 0) {
  console.error('Refusing to mutate sources inside a git work tree. Copy the repository first (see above).')
  process.exit(2)
}
const run = (test) => {
  const r = spawnSync(process.execPath, ['--test', join(REPO_ROOT, test)], { cwd: join(REPO_ROOT, 'deploy'), encoding: 'utf8', timeout: 600_000 })
  // A test file that does not load is reported under its own name: that is no test failing, not a kill.
  const names = [...r.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/\.test\.mjs$/.test(n))
  return { ok: r.status === 0, names, tail: r.stdout.split('\n').slice(-5).join(' ') }
}
const only = process.argv[2]
const chosen = MUTANTS.filter(([name]) => !only || name.includes(only))
for (const t of new Set(chosen.map((m) => m[4]))) {
  const base = run(t)
  if (!base.ok) {
    console.error(`the unmutated tests fail (${t}: ${base.names.join(' | ') || base.tail}); fix that first`)
    process.exit(2)
  }
}
let killed = 0
for (const [name, file, from, to, test] of chosen) {
  const path = join(REPO_ROOT, file)
  const original = readFileSync(path, 'utf8')
  if (original.split(from).length !== 2) {
    console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
    continue
  }
  writeFileSync(path, original.replace(from, () => to))
  let r
  try {
    r = run(test)
  } finally {
    writeFileSync(path, original)
  }
  if (r.names.length) killed++
  console.log(`${r.names.length ? 'KILLED  ' : r.ok ? 'SURVIVED' : 'NO RUN  '}  ${name}${r.names.length ? `  ← ${r.names.join(' | ')}` : r.ok ? '' : `  ← ${r.tail}`}`)
}
console.log(`${killed} of ${chosen.length} killed`)
process.exit(killed === chosen.length ? 0 : 1)
