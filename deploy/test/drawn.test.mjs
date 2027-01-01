// node --test deploy/test/: whether the web app draws anything (lib/drawn.mjs): what counts as drawn, how the build is served to
// the browser, what the browser is given, and what comes of a browser that is not there, hangs or dies. The last test uses the
// Chrome of the machine, where there is one.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { REPO_ROOT } from '../lib/common.mjs'
import { drawnWords, drawsStartPage, startPage } from '../lib/drawn.mjs'
import { readServe } from '../lib/app.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'viz-drawn-test-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const serve = readServe(join(REPO_ROOT, 'app', 'serve.json'))
const page = (root, script = '<script type="module" src="/assets/a.js"></script>') => `<!doctype html><html><head><title>viz</title></head><body><noscript>viz needs JavaScript.</noscript><div id="root">${root}</div>${script}</body></html>`
const PALETTE = '<dialog><label>Command<input role="combobox"></label></dialog>'
const SIGN_IN = `<nav><a href="/explore">Explore</a></nav><main id="main"><div><h1 class="t">No API key &amp; no\n tab</h1><p>Paste a key.</p><form><input type="password"><button>Sign in</button></form></div></main>${PALETTE}`

test('drawn: a heading and something to use in the main part; not a page that is empty, or that says it stopped working', () => {
  assert.deepEqual(startPage(page(SIGN_IN)), { ok: true, said: 'No API key & no tab' })
  assert.deepEqual(startPage(page('<main><h1>A</h1><button>B</button></main>')), { ok: true, said: 'A' })
  assert.deepEqual(startPage(page('')), { ok: false, said: 'nothing: the page is empty' })
  // As app/src/shell/ErrorBoundary.tsx draws it, inside the navigation and beside the palette.
  const stopped = startPage(page(`<nav>Explore</nav><main><div role="alert"><p class="vz-empty-title">This page stopped working</p><p>x is not a function</p><button>Load the page again</button></div></main>${PALETTE}`))
  assert.deepEqual([stopped.ok, /it says "This page stopped working x is not a function Load the page again"$/.test(stopped.said)], [false, true], stopped.said)
  assert.equal(startPage(page(`<main><h1>Only words</h1></main>${PALETTE}`)).ok, false, 'nothing to use in the main part')
  assert.equal(startPage(page(`<main></main>${PALETTE}`)).ok, false, 'the palette is not the page')
  assert.equal(startPage(page('<main><h1> </h1><input></main>')).ok, false)
  assert.equal(startPage('').ok, false)
})

/** A program that stands in for Chrome: `--version` says who it is, anything else runs `body` with `url` and `fetch`. */
let n = 0
function chrome(body) {
  const file = join(tmp, `chrome-${n++}`)
  writeFileSync(file, `#!${process.execPath}\nif (process.argv[2] === '--version') console.log('Pretend Chrome 1.2 ')\nelse (async (url, args, fs) => { ${body} })(process.argv.at(-1), process.argv.slice(2), require('node:fs'))\n`)
  chmodSync(file, 0o755)
  return file
}
function build(files) {
  const dist = mkdtempSync(join(tmp, 'dist-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dist, path, '..'), { recursive: true })
    writeFileSync(join(dist, path), text)
  }
  return dist
}
const DIST = build({ 'index.html': page(''), 'assets/a.js': 'draw()', 'favicon.svg': '<svg/>' })
const look = (body, o = {}) => drawsStartPage({ dist: DIST, serve, chrome: chrome(body), ...o })

test('the page is served as app/serve.json says, the API asks for a key, and the browser gets no credential of ours', async () => {
  const seen = join(tmp, 'seen.json')
  const held = { CLOUDFLARE_API_TOKEN: 'dummy-token', SMOKE_KEY: 'dummy-key', GITHUB_TOKEN: 'dummy-gh' }
  Object.assign(process.env, held)
  let r
  try {
    r = await look(`
      const get = async (p) => { const a = await fetch(new URL(p, url)); return [a.status, a.headers.get('content-type'), a.headers.get('content-security-policy'), await a.text()] }
      const out = { env: process.env, args, uid: process.getuid?.() }
      for (const p of ['/', '/explore', '/assets/a.js', '/favicon.svg', '/api/v1/control/whoami', '/nothing', '/index.html', '/assets/none.js']) out[p] = await get(p)
      fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(out))
      console.log(${JSON.stringify(page(SIGN_IN))})`)
  } finally {
    for (const k of Object.keys(held)) delete process.env[k]
  }
  assert.deepEqual(r, { by: 'Pretend Chrome 1.2', ok: true, said: 'No API key & no tab' })
  const s = JSON.parse(readFileSync(seen, 'utf8'))
  const csp = Object.entries(serve.headers.document).find(([k]) => k.toLowerCase() === 'content-security-policy')[1]
  assert.deepEqual(s['/'], [200, 'text/html; charset=utf-8', csp, page('')])
  assert.deepEqual(s['/explore'], s['/'])
  assert.deepEqual(s['/assets/a.js'], [200, 'text/javascript; charset=utf-8', null, 'draw()'])
  assert.deepEqual(s['/favicon.svg'].slice(0, 2), [200, 'image/svg+xml'])
  assert.deepEqual([s['/api/v1/control/whoami'][0], JSON.parse(s['/api/v1/control/whoami'][3]).errorType], [401, 'unauthorized'])
  assert.deepEqual([s['/nothing'][0], s['/index.html'][0], s['/assets/none.js'][0]], [404, 404, 404])
  assert.ok(!JSON.stringify(s.env).includes('dummy-'), JSON.stringify(Object.keys(s.env)))
  // Chrome's own sandbox stays, but for root, whom Chrome refuses it.
  assert.equal(s.args.includes('--no-sandbox'), s.uid === 0)
  assert.ok(!existsSync(s.env.HOME), 'the browser\'s profile is gone')
})

test('a page that draws nothing is asked for three times; one that draws at the second is drawn', async () => {
  const count = join(tmp, 'count')
  const times = `fs.appendFileSync(${JSON.stringify(count)}, 'x'); const n = fs.readFileSync(${JSON.stringify(count)}, 'utf8').length;`
  const asked = () => (existsSync(count) ? readFileSync(count, 'utf8').length : 0)
  assert.deepEqual(await look(`${times} console.log(${JSON.stringify(page(''))})`), { by: 'Pretend Chrome 1.2', ok: false, said: 'nothing: the page is empty' })
  assert.equal(asked(), 3)
  rmSync(count)
  assert.equal((await look(`${times} console.log(n === 1 ? ${JSON.stringify(page(''))} : ${JSON.stringify(page(SIGN_IN))})`)).ok, true)
  assert.equal(asked(), 2)
})

test('no browser, or one that hangs or dies, is nobody having looked: never a page that draws nothing', async () => {
  assert.deepEqual(await drawsStartPage({ dist: DIST, serve, chrome: 'none' }), { ok: null, by: null, said: 'asked not to (VIZ_CHROME=none)' })
  const missing = await drawsStartPage({ dist: DIST, serve, chrome: join(tmp, 'no-such-browser') })
  assert.deepEqual([missing.ok, /does not start$/.test(missing.said)], [null, true])
  const died = await look('process.exit(3)')
  assert.deepEqual(died, { ok: null, by: 'Pretend Chrome 1.2', said: 'Chrome ended without an answer (exit 3)' })
  // It hangs, and so does a program it started: both are ended.
  const pids = join(tmp, 'pids')
  const since = Date.now()
  const hung = await look(`const c = require('node:child_process').spawn('sleep', ['600']); fs.writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid); await new Promise((r) => setTimeout(r, 600_000))`, { timeoutMs: 1500, attempts: 1 })
  assert.deepEqual(hung, { ok: null, by: 'Pretend Chrome 1.2', said: 'Chrome gave no answer within 1.5 s' })
  assert.ok(Date.now() - since < 20_000, `it was waited for ${Date.now() - since} ms`)
  await new Promise((r) => setTimeout(r, 200))
  for (const pid of readFileSync(pids, 'utf8').split(' ').map(Number)) {
    // Ended, or a zombie nobody has waited for.
    const stat = existsSync(`/proc/${pid}/stat`) ? readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)[0] : 'gone'
    assert.ok(process.platform !== 'linux' || ['gone', 'Z', 'X'].includes(stat), `${pid} is ${stat}`)
  }
  assert.equal(readdirSync(tmpdir()).filter((f) => f.startsWith('viz-chrome-')).length, 0, 'nothing is left in the temporary directory')
  assert.match(drawnWords(died), /^nobody looked at what its start page draws: Chrome ended/)
  assert.match(drawnWords(null), /^nobody looked .*the build does not say$/)
  assert.equal(drawnWords({ ok: true, by: 'Chrome 1', said: 'Sign in' }), 'its start page draws "Sign in" (Chrome 1)')
})

test('in the machine\'s own Chrome: a page that its script draws is drawn, one that throws first is not, nor one the content security policy stops', async (t) => {
  const draw = `document.getElementById('root').innerHTML = ${JSON.stringify(SIGN_IN)}`
  const good = await drawsStartPage({ dist: build({ 'index.html': page(''), 'assets/a.js': `fetch('/api/v1/control/whoami').then((r) => { if (r.status === 401) ${draw} })` }), serve, chrome: undefined })
  if (good.by === null) {
    // GitHub's runners have one; a machine without says so in every build it makes.
    assert.ok(!process.env.GITHUB_ACTIONS, good.said)
    return t.skip(good.said)
  }
  assert.deepEqual([good.ok, good.said], [true, 'No API key & no tab'], JSON.stringify(good))
  const one = { serve, chrome: undefined, attempts: 1 }
  assert.deepEqual((await drawsStartPage({ ...one, dist: build({ 'index.html': page(''), 'assets/a.js': `throw new Error('x'); ${draw}` }) })).ok, false)
  assert.deepEqual((await drawsStartPage({ ...one, dist: build({ 'index.html': page('', `<script>${draw}</script>`) }) })).ok, false, 'an inline script does not run under app/serve.json\'s policy')
})
