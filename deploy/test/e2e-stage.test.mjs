// node --test deploy/test/: deploy/e2e.sh, run whole in a tree of its own whose `node` and deploy.sh are stubs that record what they
// were asked and whether the account's credentials were in their environment. What it holds the script to: the stage is destroyed
// whatever happened, a stage it did not make is never touched, the suites get no credential, and what is kept names no address.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { REPO_ROOT } from '../lib/common.mjs'

const DUMMY = 'DUMMY-not-a-credential-123'
const NOTHING = JSON.stringify({ workers: [], r2: [], kv: [], queues: [], domains: [], durableObjectNamespaces: [] })
let tree
const at = (...p) => join(tree, ...p)

before(() => {
  tree = mkdtempSync(join(tmpdir(), 'viz-e2e-sh-'))
  for (const d of ['deploy/lib', 'deploy/generated/stage-try', 'e2e', 'bin', 'tmp']) mkdirSync(at(d), { recursive: true })
  writeFileSync(at('e2e/run.mjs'), '// never run: `node` is a stub\n')
  writeFileSync(at('deploy/e2e.sh'), readFileSync(join(REPO_ROOT, 'deploy/e2e.sh')), { mode: 0o755 })
  writeFileSync(at('deploy/lib/cf.mjs'), "export const workersSubdomain = async () => 'the-account'\n")
  writeFileSync(at('deploy/smoke.mjs'), "export const publicUrl = async (stage) => `https://viz-${stage}-gateway.the-account.workers.dev`\n")
  writeFileSync(at('deploy/generated/stage-try/manifest.json'), JSON.stringify({ workers: [{ canonical: 'viz-a', migrationTag: 'v1' }, { canonical: 'viz-b', migrationTag: 'v2' }, { canonical: 'viz-gateway', migrationTag: null }, { canonical: 'viz-off', migrationTag: 'v9', deploy: false }] }))
  const held = 'if [ -n "${CLOUDFLARE_API_TOKEN:-}${CLOUDFLARE_ACCOUNT_ID:-}" ]; then held=CREDENTIALS; else held=clean; fi'
  // FAIL: the calls that fail, as words of the call; "word:n" fails the first n times.
  const fails = `
for f in $FAIL; do
  word=\${f%%:*}; times=\${f#*:}
  case "$call" in *"$word"*)
    if [ "$times" = "$f" ]; then exit 1; fi
    n=$(grep -c -- "$word" "$CALLS"); if [ "$n" -le "$times" ]; then exit 1; fi ;;
  esac
done`
  writeFileSync(
    at('bin/node'),
    `#!/bin/bash
case "$1" in -e|-p) exec "${process.execPath}" "$@" ;; esac
${held}
call="$*"; echo "$call [$held]" >> "$CALLS"
case "$call" in
  *leftovers*) echo "\${LEFT:-$NOTHING_THERE}" ;;
  # As the real one: Node, which a Ctrl-C ends even where the shell that started it ignores it.
  *sink-down*) "${process.execPath}" -e 'setTimeout(() => {}, 1000 * process.env.DOWN_TAKES)' || exit 130 ;;
  *destroy*) echo "deleted what was there" ;;
  *run.mjs*)
    if [ -n "\${HANG:-}" ]; then sleep 30; fi
    out=""; while [ $# -gt 0 ]; do if [ "$1" = --out ]; then out="$2"; fi; shift; done
    mkdir -p "$out"; if [ -n "\${RESULTS:-}" ]; then echo "$RESULTS" > "$out/results.json"; echo '<x>https://viz-try-gateway.the-account.workers.dev/api and viz-try-sink.the-account.workers.dev</x>' > "$out/junit.xml"; fi ;;
esac${fails}
exit 0
`,
    { mode: 0o755 },
  )
  writeFileSync(at('deploy/deploy.sh'), `#!/bin/bash\n${held}\ncall="deploy.sh $*"; echo "$call acks=$VIZ_ACK_MIGRATIONS expires=$VIZ_STAGE_EXPIRES_AT [$held]" >> "$CALLS"${fails}\nexit 0\n`, { mode: 0o755 })
})
after(() => rmSync(tree, { recursive: true, force: true }))

const RESULTS = JSON.stringify({ passed: 2, failed: 0, todo: 1, fixed: 0, skipped: 0, seconds: 3, tests: [{ name: 'A-01 one', outcome: 'passed' }, { name: 'A-02 <b>', outcome: 'todo', note: 'A-F1: wrong at https://viz-try-gateway.the-account.workers.dev' }] })
function environment(extra = {}) {
  const calls = at(`calls-${Math.random().toString(36).slice(2)}`)
  writeFileSync(calls, '')
  return { PATH: `${at('bin')}:${process.env.PATH}`, HOME: tree, TMPDIR: at('tmp'), CALLS: calls, NOTHING_THERE: NOTHING, FAIL: '', DOWN_TAKES: '0', RESULTS, VIZ_E2E_DOWN_PAUSE_S: '0', CLOUDFLARE_API_TOKEN: DUMMY, CLOUDFLARE_ACCOUNT_ID: DUMMY, ...extra }
}
const calls = (env) => readFileSync(env.CALLS, 'utf8').split('\n').filter(Boolean)
const words = (env) => calls(env).map((l) => l.replace(/^deploy\//, '').split(' ').slice(0, l.startsWith('deploy/configure') || l.startsWith('deploy/bootstrap') || l.startsWith('e2e/') || l.startsWith('deploy.sh') ? 1 : 2).join(' '))
function run(args, extra) {
  const env = environment(extra)
  const r = spawnSync('bash', [at('deploy/e2e.sh'), ...args], { env, encoding: 'utf8' })
  return { ...r, env, all: calls(env), words: words(env), text: r.stdout + r.stderr }
}
const ALL = ['resources.mjs leftovers', 'configure.mjs', 'deploy.sh', 'bootstrap.mjs', 'bootstrap.mjs', 'trial/trial2.mjs sink-up', 'e2e/run.mjs', 'trial/trial2.mjs sink-down', 'resources.mjs destroy']

test('all: the stage is made, two tenants and the receiver with it, the suites run without the account\'s credentials, and all of it is destroyed', () => {
  const out = at('out')
  const r = run(['all', '--stage', 'try', '--out', out, '--only', 'a,b'])
  assert.equal(r.status, 0, r.text)
  assert.deepEqual(r.words, ALL)
  for (const l of r.all) assert.match(l, l.startsWith('e2e/run.mjs') ? /\[clean\]$/ : /\[CREDENTIALS\]$/, l)
  // Every class a new stage creates is acknowledged from its own config, none that is not deployed; and it stops by itself.
  const deploy = r.all.find((l) => l.startsWith('deploy.sh'))
  assert.match(deploy, /^deploy\.sh --stage try acks=viz-a@v1 viz-b@v2 expires=(\S+) /)
  const expires = Date.parse(/expires=(\S+)/.exec(deploy)[1]) - Date.now()
  assert.ok(expires > 2.9 * 3600e3 && expires < 3.1 * 3600e3, String(expires))
  // Two tenants, two files; the receiver expires with the stage; the suites are given their address and their files.
  const [one, two] = r.all.filter((l) => l.startsWith('deploy/bootstrap.mjs'))
  assert.match(one, /--stage try --tenant e2e --key-file (\S+)\/owner\.key /)
  assert.match(two, /--stage try --tenant other --key-file (\S+)\/other\.key /)
  const state = /--key-file (\S+)\/owner\.key/.exec(one)[1]
  assert.match(r.all.find((l) => / sink-up /.test(l)), new RegExp(`--stage try --state ${state}/sink --expires ${/expires=(\S+)/.exec(deploy)[1]} `))
  assert.equal(r.all.find((l) => l.startsWith('e2e/run.mjs')).replace(state, 'STATE'), `e2e/run.mjs --url https://viz-try-gateway.the-account.workers.dev --keys STATE --sink ${state}/sink --out ${out} --only a,b [clean]`)
  assert.equal(existsSync(state), false, 'the keys\' directory is removed')
  assert.deepEqual(readdirSync(at('tmp')), [])
  // What is kept has no address of the account in it.
  for (const f of ['junit.xml', 'results.json']) {
    const text = readFileSync(join(out, f), 'utf8')
    assert.doesNotMatch(text, /the-account/, f)
    assert.match(text, /the-stage\.workers\.dev/, f)
  }
  assert.doesNotMatch(r.text, new RegExp(DUMMY))
  assert.match(run(['all', '--stage', 'try', '--out', out]).all.find((l) => l.startsWith('e2e/run.mjs')), /--out \S+ \[clean\]$/, 'every suite when none is named')
})

test('up refuses a directory that still holds a key before anything is deployed (CI-16)', () => {
  for (const name of ['owner.key', 'other.key']) {
    const state = at(`state-${name}`)
    mkdirSync(state)
    writeFileSync(join(state, name), 'viz_x')
    const r = run(['up', '--stage', 'try', '--state', state])
    assert.deepEqual([r.status, r.words], [1, []], r.text)
    assert.match(r.text, new RegExp(`${name} exists; it may hold a key of an earlier stage\\. .* Nothing was deployed\\.`))
    assert.equal(readFileSync(join(state, name), 'utf8'), 'viz_x')
  }
})

test('it is destroyed when a suite fails, when the deploy fails half way, when a tenant cannot be made, and on Ctrl-C; and the run then fails', async () => {
  const out = at('out2')
  const suite = run(['all', '--stage', 'try', '--out', out], { FAIL: 'run.mjs' })
  assert.deepEqual([suite.status, suite.words], [1, ALL])
  const deploy = run(['all', '--stage', 'try', '--out', out], { FAIL: 'deploy.sh' })
  assert.deepEqual([deploy.status, deploy.words], [1, ['resources.mjs leftovers', 'configure.mjs', 'deploy.sh', 'trial/trial2.mjs sink-down', 'resources.mjs destroy']])
  const tenant = run(['all', '--stage', 'try', '--out', out], { FAIL: 'other' })
  assert.deepEqual([tenant.status, tenant.words.slice(-4)], [1, ['bootstrap.mjs', 'bootstrap.mjs', 'trial/trial2.mjs sink-down', 'resources.mjs destroy']])

  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const env = environment({ HANG: '1' })
    // As a terminal does it: the signal goes to the script and to what it is running.
    const p = spawn('bash', [at('deploy/e2e.sh'), 'all', '--stage', 'try', '--out', out], { env, detached: true, stdio: 'ignore' })
    const ended = new Promise((r) => p.on('close', (c) => r(c)))
    for (let i = 0; i < 200 && !calls(env).some((l) => l.startsWith('e2e/run.mjs')); i++) await new Promise((r) => setTimeout(r, 25))
    process.kill(-p.pid, signal)
    assert.equal(await ended, code, signal)
    assert.deepEqual(words(env).slice(-3), ['e2e/run.mjs', 'trial/trial2.mjs sink-down', 'resources.mjs destroy'], signal)
  }
  assert.deepEqual(readdirSync(at('tmp')), [], 'no key is left behind')
})

test('a second Ctrl-C or hang-up does not cut the deletion off, and nobody need read it (a closed terminal; a `| tee` that the same Ctrl-C ended)', async () => {
  for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130]]) {
    const out = at(`out-${signal}`)
    const env = environment({ HANG: '1', DOWN_TAKES: '1' })
    const p = spawn('bash', [at('deploy/e2e.sh'), 'all', '--stage', 'try', '--out', out], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const ended = new Promise((r) => p.on('exit', (c, by) => r(c ?? by)))
    const seen = async (what) => {
      for (let i = 0; i < 400 && p.exitCode === null && p.signalCode === null && !calls(env).some((l) => l.includes(what)); i++) await new Promise((r) => setTimeout(r, 25))
      assert.ok(calls(env).some((l) => l.includes(what)), `${signal}: it did not come to ${what}: ended ${p.exitCode ?? p.signalCode}`)
    }
    await seen('run.mjs')
    for (const s of [p.stdout, p.stderr]) s.destroy()
    process.kill(-p.pid, signal)
    await seen('sink-down')
    process.kill(-p.pid, signal)
    assert.equal(await ended, code)
    assert.deepEqual(words(env).slice(-3), ['e2e/run.mjs', 'trial/trial2.mjs sink-down', 'resources.mjs destroy'], `${signal}: each once, neither cut off`)
    assert.match(readFileSync(join(out, 'destroy.log'), 'utf8'), /deleted what was there/)
  }
  assert.deepEqual(readdirSync(at('tmp')), [], 'no key is left behind')
})

test('a stage that is already there is somebody\'s: nothing is deployed into it, nothing of it is deleted, and the workflow is told', () => {
  const LEFT = JSON.stringify({ ...JSON.parse(NOTHING), workers: ['viz-try-gateway'], queues: ['viz-try-flush'] })
  const output = at('github-output')
  writeFileSync(output, '')
  const all = run(['all', '--stage', 'try', '--out', at('out3')], { LEFT, GITHUB_OUTPUT: output })
  assert.equal(all.status, 4, all.text)
  assert.deepEqual(all.words, ['resources.mjs leftovers'])
  assert.match(all.stderr, /::error::The stage "try" is already there: viz-try-gateway viz-try-flush\. .*Nothing was changed/)
  assert.equal(readFileSync(output, 'utf8'), 'not_ours=true\n')
  // When it cannot be told whether it is there, it is not taken either, and not deleted.
  const unknown = run(['all', '--stage', 'try', '--out', at('out3')], { FAIL: 'leftovers' })
  assert.notEqual(unknown.status, 0)
  assert.deepEqual(unknown.words, ['resources.mjs leftovers'])
  const up = run(['up', '--stage', 'try', '--state', at('state3')], { GITHUB_OUTPUT: output })
  assert.equal(up.status, 0, up.text)
  assert.equal(readFileSync(output, 'utf8'), 'not_ours=true\n', 'said only when it is so')
})

test('without suites in the checkout nothing is deployed, and it says why; `check` looks at that and at the name, and changes nothing', () => {
  const output = at('github-output-check')
  writeFileSync(output, '')
  const free = run(['check', '--stage', 'try'], { GITHUB_OUTPUT: output })
  assert.deepEqual([free.status, free.words], [0, ['resources.mjs leftovers']], free.text)
  const taken = run(['check', '--stage', 'try'], { LEFT: JSON.stringify({ ...JSON.parse(NOTHING), workers: ['viz-try-gateway'] }) })
  assert.deepEqual([taken.status, taken.words], [4, ['resources.mjs leftovers']])
  const unknown = run(['check', '--stage', 'try'], { FAIL: 'leftovers' })
  assert.notEqual(unknown.status, 0, 'Cloudflare could not be asked')
  assert.equal(run(['check']).status, 2)
  rmSync(at('e2e/run.mjs'))
  try {
    for (const args of [['all', '--out', at('out7')], ['up', '--state', at('state7')], ['check']]) {
      const r = run([...args, '--stage', 'try'])
      assert.deepEqual([r.status, r.words], [1, []], args[0])
      assert.match(r.stderr, /::error::e2e\/run\.mjs is not in this checkout: .* Nothing was deployed\./)
    }
  } finally {
    writeFileSync(at('e2e/run.mjs'), '')
  }
})

test('down asks again, both parts each time, and fails when something is still there', () => {
  const again = run(['down', '--stage', 'try'], { FAIL: 'destroy:1' })
  assert.deepEqual([again.status, again.words], [0, ['trial/trial2.mjs sink-down', 'resources.mjs destroy', 'trial/trial2.mjs sink-down', 'resources.mjs destroy']])
  // The receiver's deletion failing does not keep the stage from being deleted.
  const sink = run(['down', '--stage', 'try'], { FAIL: 'sink-down' })
  assert.deepEqual([sink.status, sink.words.filter((w) => /destroy/.test(w)).length], [1, 3])
  assert.match(sink.stderr, /::error::The stage "try" is not gone/)
  const all = run(['all', '--stage', 'try', '--out', at('out4')], { FAIL: 'destroy' })
  assert.equal(all.status, 1, 'the suites passed; the stage is still there')
  assert.equal(run(['down']).status, 2)
  assert.deepEqual(run(['down']).words, [], 'no stage named: nothing is deleted')
})

test('a run that left no results, or in which no test ran, is a failure whatever it exited with; the summary names what failed and what is known', () => {
  const out = at('out5')
  assert.equal(run(['all', '--stage', 'try', '--out', out], { RESULTS: '' }).status, 1)
  assert.equal(run(['all', '--stage', 'try', '--out', out], { RESULTS: JSON.stringify({ passed: 0, failed: 0, todo: 0, skipped: 4, seconds: 1, tests: [] }) }).status, 1)
  const summary = at('summary.md')
  writeFileSync(summary, '')
  const state = at('state5')
  const env = { GITHUB_STEP_SUMMARY: summary, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' }
  assert.equal(run(['up', '--stage', 'try', '--state', state]).status, 0)
  assert.equal(statSync(state).mode & 0o777, 0o700)
  assert.equal(statSync(join(state, 'url')).mode & 0o777, 0o600)
  const r = run(['suites', '--state', state, '--out', out], { ...env, FAIL: 'run.mjs', RESULTS: JSON.stringify({ passed: 1, failed: 1, todo: 1, skipped: 0, seconds: 3, tests: [{ name: 'A-01 <one>', outcome: 'failed', note: 'got 3\nnot 4' }, { name: 'A-02 two', outcome: 'todo', note: 'A-F1' }] }) })
  assert.equal(r.status, 1)
  assert.match(readFileSync(summary, 'utf8'), /### End to end: 1 passed, 1 failed, 1 known defects, 0 skipped, in 3 s\n\nFailed:\n\n- A-01 &lt;one&gt;: got 3\n\nKnown defects:\n\n- A-02 two: A-F1\n/)
})

test('in the workflow, whose logs anyone can read, the account\'s workers.dev name is masked before anything else is printed', () => {
  for (const args of [['check', '--stage', 'try'], ['up', '--stage', 'try', '--state', at('state6')], ['down', '--stage', 'try']]) {
    const r = run(args, { GITHUB_ACTIONS: 'true' })
    assert.equal(r.status, 0, r.text)
    assert.equal(r.stdout.split('\n')[0], '::add-mask::the-account')
    assert.doesNotMatch(run(args).text, /add-mask/)
  }
})
