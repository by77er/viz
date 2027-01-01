// node --test deploy/test/: what deploy/ci/component.mjs runs is what CI runs, and what the front page tells a newcomer is there.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { REPO_ROOT } from '../lib/common.mjs'
import { steps } from '../ci/component.mjs'
import { matrix, WASM } from '../ci/matrix.mjs'

const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8')

test('a component is checked with the commands of CI, after everything its tests need', () => {
  const ci = read('.github/workflows/ci.yml')
  const { ts, rust } = matrix()
  assert.ok(ts.length > 15 && rust.length > 5)
  for (const name of new Set([...ts.map((t) => t.dir), ...rust])) {
    const all = steps(name)
    const first = all.findIndex((s) => !s.setup)
    assert.ok(first >= 0 && all.slice(first).every((s) => !s.setup), `${name}: what is needed comes first`)
    for (const s of all) assert.ok(existsSync(join(REPO_ROOT, s.dir)), `${name}: ${s.dir}`)
    const c = ts.find((t) => t.dir === name)
    if (!c) continue
    const [needs, runs] = [true, false].map((setup) => all.filter((s) => s.setup === setup).map((s) => `${s.dir}: ${s.run}`))
    for (const d of [c.dir, ...c.install.split(' ').filter(Boolean)]) assert.ok(needs.includes(`${d}: npm ci --no-audit --no-fund`), `${name}: packages of ${d}`)
    if (c.prepare) assert.ok(needs.includes(`${c.dir}: ${c.prepare}`), `${name}: ${c.prepare}`)
    if (c.commands) assert.ok(runs.includes(`${c.dir}: ${c.commands}`), `${name}: ${c.commands}`)
    assert.equal(runs.some((r) => r.includes('npx tsc --noEmit')), c.tsc, `${name}: the type check`)
  }
  for (const run of ['npm ci --no-audit --no-fund', 'npx tsc --noEmit -p tsconfig.ci.json', 'npx tsc --noEmit;', 'npm test;', 'npx vitest run', 'cargo test -j 2', '"exclude"']) {
    assert.ok(ci.includes(run.replaceAll('"', '')), `CI no longer runs "${run}": change deploy/ci/component.mjs with it`)
  }
})

test('the component whose tests need most, and a name that is none', () => {
  const without = { ...matrix().ts.find((t) => t.dir === 'query') }.exclude
  assert.equal(without, existsSync(join(REPO_ROOT, 'query/test/fixtures/signals/bench-small.json')) ? '' : 'test/signals.bench.ts')
  assert.deepEqual(
    steps('query').filter((s) => !s.run.endsWith('build.sh')).map((s) => `${s.dir}: ${s.run}`),
    [
      'query: npm ci --no-audit --no-fund',
      'edge: npm ci --no-audit --no-fund',
      'query: tools/gen-signal-fixtures.sh',
      without ? `query: echo '{"extends":"./tsconfig.json","exclude":["node_modules","${without}"]}' > tsconfig.ci.json && npx tsc --noEmit -p tsconfig.ci.json` : 'query: npx tsc --noEmit',
      without ? `query: npx vitest run --exclude ${without}` : 'query: npm test',
    ],
  )
  assert.equal(steps('no-such-component'), null)
})

/** A checkout with this command in it and the given files (an object is written as JSON); `use` gets its path and a way to run the command there. */
function checkout(files, use) {
  const root = mkdtempSync(join(tmpdir(), 'viz-component-'))
  try {
    for (const f of ['deploy/ci/component.mjs', 'deploy/ci/front-page.mjs', 'deploy/ci/matrix.mjs', 'deploy/lib/common.mjs']) {
      mkdirSync(dirname(join(root, f)), { recursive: true })
      copyFileSync(join(REPO_ROOT, f), join(root, f))
    }
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, f)), { recursive: true })
      writeFileSync(join(root, f), typeof text === 'string' ? text : JSON.stringify(text))
    }
    use(root, (...args) => spawnSync(process.execPath, [join(root, 'deploy/ci/component.mjs'), ...args], { encoding: 'utf8' }), () => spawnSync(process.execPath, [join(root, 'deploy/ci/front-page.mjs')], { encoding: 'utf8' }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('an engine that is not there is built before anything else, and one that is there is left alone', () => {
  checkout({ 'shard/package.json': {}, 'shard/package-lock.json': {}, 'engine/wasm/build.sh': '', 'engine/wasm/js/viz_engine.wasm': '', 'engine/wasm-query/build.sh': '' }, (root) => {
    assert.deepEqual(steps('shard', root).map((s) => s.run), ['engine/wasm-query/build.sh', 'npm ci --no-audit --no-fund', 'npx tsc --noEmit', 'npm test'])
  })
})

test('the command runs what it says, stops at the first failure, and ends with its status', () => {
  const lock = { name: 'x', lockfileVersion: 3, requires: true, packages: { '': { name: 'x' } } }
  const leaves = (file) => `require('fs').writeFileSync('${file}', '')`
  const files = { 'design-system/package.json': { name: 'x', scripts: { postinstall: 'node installed.js', test: 'node test.js' } }, 'design-system/package-lock.json': lock, 'design-system/installed.js': leaves('installed'), 'design-system/test.js': `${leaves('tested')}\nprocess.exit(3)`, 'design-system/tools/check.mjs': `import('fs').then((fs) => fs.writeFileSync('checked', ''))` }
  checkout(files, (root, run) => {
    const there = (f) => existsSync(join(root, 'design-system', f))
    const printed = run('design-system', '--print')
    assert.deepEqual([printed.status, printed.stdout.split('\n')], [0, ['cd design-system && npm ci --no-audit --no-fund', 'cd design-system && npm test', 'cd design-system && node tools/check.mjs --no-render', '']])
    assert.ok(!there('installed') && !there('tested'), '--print runs nothing')
    assert.equal(run('design-system', '--setup').status, 0)
    assert.ok(there('installed') && !there('tested'), '--setup stops before the tests')
    assert.equal(run('design-system/').status, 3)
    assert.ok(there('tested') && !there('checked'), 'what fails ends the run')
    writeFileSync(join(root, 'design-system/test.js'), '')
    assert.equal(run('design-system').status, 0)
    assert.ok(there('checked'))
    assert.equal(run('no-such-component').status, 2)
    assert.match(run().stdout, /^Components: design-system\nRust: \n$/)
  })
})

/** A port that was free a moment ago. */
const freePort = () => new Promise((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => done(port))
  })
})

test('the front page is tried as it is printed: in its order, with what it promises asked for, and nothing left running', async () => {
  const port = await freePort()
  const app = `http://127.0.0.1:${port}`
  const page = (build = 'node did.js built') => ['# viz', '## Run it on your machine', 'Needs nothing.', '```sh', '# First.', build, 'node did.js packages', '', `# A key, and the app on ${app}.`, `node -p 'require("./app/real/.wrangler/keys.json").admin'`, '(node app.js vite preview)', '', 'node app/real/stack.mjs stop', '```', '```sh', 'node did.js another-block', '```', ''].join('\n')
  // What is served: the dashboards and half hours that there are, to whoever has the key. An app that nobody ends says so after five seconds.
  const serve = (boards, halfHours) => `require('http').createServer((q, s) => {
    if (q.url === '/') return s.end('<title>viz</title>')
    if (q.headers.authorization !== 'Bearer a-key') { s.statusCode = 401; return s.end('{}') }
    const range = /^\\/api\\/v1\\/query_range\\?query=count\\(up\\)&start=(\\d+)&end=(\\d+)&step=1800$/.exec(q.url)
    s.end(JSON.stringify(range ? { data: { result: [{ values: Array(Math.min(${halfHours}, (range[2] - range[1]) / 1800 + 1)).fill([0, '1']) }] } } : { items: Array(${boards}).fill({}) }))
  }).listen(${port}, '127.0.0.1'); setTimeout(() => { require('fs').appendFileSync('did', 'left-running '); process.exit() }, 5000)`
  const files = { 'README.md': page(), 'did.js': "require('fs').appendFileSync('did', process.argv[2] + ' ')", 'app/real/.wrangler/keys.json': { admin: 'a-key' }, 'app/real/stack.mjs': "import fs from 'node:fs'; fs.appendFileSync('did', process.argv[2] + ' ')", 'app.js': serve(4, 12) }
  let tried
  checkout(files, (root, _, front) => {
    tried = (more = {}) => {
      for (const [f, text] of Object.entries({ ...files, ...more, did: '' })) writeFileSync(join(root, f), typeof text === 'string' ? text : JSON.stringify(text))
      const r = front()
      return { ...r, did: readFileSync(join(root, 'did'), 'utf8').trim() }
    }
    const good = tried()
    assert.deepEqual([good.status, good.did, good.stderr], [0, 'built packages stop', ''])
    assert.match(good.stdout, new RegExp(`the app is at ${app}, with four dashboards and six hours of data`))
    assert.doesNotMatch(good.stdout, /a-key/, 'a key is not printed')
    for (const [what, more, why] of [
      ['a command that fails', { 'README.md': page('node did.js built && exit 3') }, /built && exit 3\n {2}it ended with 3/],
      ['an app that does not start', { 'app.js': '' }, new RegExp(`the app is not at ${app}`)],
      ['an app at another address', { 'app.js': `${serve(4, 12)}; setTimeout(() => process.exit(), 1500)`.replace(`listen(${port}`, 'listen(0') }, new RegExp(`the app is not at ${app}`)],
      ['a dashboard too few', { 'app.js': serve(3, 12) }, /four dashboards, and there are 3/],
      ['a day without data', { 'app.js': serve(4, 1) }, /1 of twelve half hours/],
      ['a key that does not work', { 'app/real/.wrangler/keys.json': { admin: 'another' } }, /answers 401/],
      ['a page without the address', { 'README.md': page().replace(`on ${app}`, 'here') }, /names no address/],
    ]) {
      const r = tried(more)
      assert.equal(r.status, 1, what)
      assert.match(r.stderr, why, what)
      const did = { 'a command that fails': 'built stop', 'a page without the address': '' }[what] ?? 'built packages stop'
      assert.equal(r.did, did, `${what}: nothing more is run, and what was started is ended`)
    }
  })
  await assert.rejects(fetch(app), 'the app was ended with the run')
  assert.match(read('.github/workflows/front-page.yml'), /^ +- run: node deploy\/ci\/front-page\.mjs$/m)
})

const PAGES = ['README.md', 'STATUS.md']
const shell = (text) => [...text.matchAll(/^```sh\n(.*?)^```/gms)].map((m) => m[1]).join('\n')

test('the front page leads to things that are there', () => {
  for (const page of PAGES) {
    const links = [...read(page).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^https?:/.test(l))
    assert.ok(links.length > 3, page)
    for (const l of links) assert.ok(existsSync(join(REPO_ROOT, l.split('#')[0])), `${page} links to ${l}`)
  }
  const run = shell(read('README.md'))
  const scripts = [...run.matchAll(/\bnode ((?!-)\S+)/g)].map((m) => m[1])
  assert.ok(scripts.length >= 3)
  for (const s of scripts) assert.ok(existsSync(join(REPO_ROOT, s)), `README.md runs ${s}`)
  for (const [, dir, script] of run.matchAll(/\(cd (\S+) && \.\/(\S+)\)/g)) assert.ok(existsSync(join(REPO_ROOT, dir, script)), `README.md runs ${dir}/${script}`)
  for (const [, dir, script] of run.matchAll(/npm --prefix (\S+) run (\S+)/g)) assert.ok(JSON.parse(read(`${dir}/package.json`)).scripts[script], `README.md runs "${script}" in ${dir}/`)
  assert.match(run, /--until-now/)
  for (const f of ['app/real/stack.mjs', 'app/real/seed.ts']) assert.match(read(f), /includes\('--until-now'\)/, f)
})

/** The directories under `path` in the checkout's commit. A copy that mutants are applied to is no git checkout: there every directory counts. */
function directories(path = '.') {
  const git = spawnSync('git', ['ls-tree', '-d', '--name-only', `HEAD:${path === '.' ? '' : path}`], { cwd: REPO_ROOT, encoding: 'utf8' })
  const all = git.status === 0 ? git.stdout.trim().split('\n') : readdirSync(join(REPO_ROOT, path), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  return all.filter((d) => !d.startsWith('.')).toSorted()
}

test('the list of experiments has each one, and none that is gone', () => {
  const rows = [...read('spikes/README.md').matchAll(/^\| \[S(\d+)\]\(([a-z0-9-]+)\/\) \|/gm)]
  for (const [, number, dir] of rows) assert.ok(dir.startsWith(`s${number}-`), `S${number} leads to ${dir}`)
  assert.deepEqual(rows.map((m) => m[2]).toSorted(), directories('spikes'))
})

test('its map has every directory of the repository, and none that is gone', () => {
  const rows = [...read('README.md').matchAll(/^\| \[?`([a-z0-9-]+)\/`/gm)].map((m) => m[1])
  assert.deepEqual(rows.toSorted(), directories())
})
