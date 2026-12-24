// Whether the web app draws anything: its start page, opened in a Chrome the machine has, served as the gateway serves it
// (app/serve.json: its headers and content security policy) to somebody who is not signed in.
//
// A build can be whole, be served byte for byte and still throw before it draws: an empty page, which nothing that only asks for
// files can notice (the smoke test, the content checks). It takes something that runs the page. That is done where the build is
// made (app.mjs), not after the deploy: there no Cloudflare credential is near the page's code, a page that draws nothing is never
// released, and the smoke test shows byte for byte that what is served is what was opened here.
//
// Chrome is not installed for this (GitHub's ubuntu-24.04 runners have one). Where there is none, that is said, in the
// stamp, the release record and the smoke test, and does not stop a deploy: `ok: null`.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'

/** Where a Chrome is looked for. VIZ_CHROME names another one, or is "none". */
export const CHROMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']

const words = (html) =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (e) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&nbsp;': ' ', '&#39;': "'" })[e])
    .replace(/\s+/g, ' ')
    .trim()

/**
 * What a page drew, from its document after it ran: `{ ok, said }`. Drawn means that the page's main part has a heading and
 * something to use (a field or a button), as the form a person signs in with has; the app's own "This page stopped working"
 * has no heading, and a page that threw has nothing.
 */
export function startPage(html) {
  const root = /<div id="root">([\s\S]*)<\/div>/.exec(html)?.[1] ?? ''
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(root)?.[1] ?? ''
  const heading = words(/<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(main)?.[1] ?? '')
  if (heading && /<(input|button)\b/.test(main)) return { ok: true, said: heading.slice(0, 100) }
  const text = words(main || root)
  return { ok: false, said: text ? `a page without a heading and a field or a button in its main part; it says "${text.slice(0, 200)}"` : 'nothing: the page is empty' }
}

/** Serves the build in `dist` on this machine as app/serve.json says; the API answers that a key is needed, as viz does. */
function serveBuild(dist, serve) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    const send = (file, headers) => {
      let body
      try {
        body = readFileSync(join(dist, file))
      } catch {
        return refuse(404)
      }
      const type = serve.contentTypes?.[extname(file)]
      res.writeHead(200, { ...headers, ...(type ? { 'Content-Type': type } : {}) }).end(body)
    }
    const refuse = (status) => res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ status: 'error', errorType: status === 401 ? 'unauthorized' : 'not_found', error: status === 401 ? 'an API key is needed' : 'not found' }))
    if (serve.documents.includes(path)) return send('index.html', serve.headers.document)
    if (path.startsWith(serve.assetsPrefix)) return send(path, serve.headers.asset)
    if (serve.files.includes(path)) return send(path, serve.headers.file)
    refuse(path.startsWith('/api/') ? 401 : 404)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => (server.closeAllConnections?.(), server.close()) }))
  })
}

/** Runs a program to its end, with an environment that holds nothing of ours; `{ code, out }`, or the error that kept it from starting. */
function run(program, args, { home, timeoutMs }) {
  return new Promise((resolve) => {
    // Its own process group: Chrome starts others, and all of them end with it.
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'], detached: true, env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: 'en_US.UTF-8', ...(process.env.DBUS_SESSION_BUS_ADDRESS ? {} : { DBUS_SESSION_BUS_ADDRESS: 'disabled:' }) } })
    let out = ''
    let late = false
    const stop = () => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        // It has ended.
      }
    }
    const timer = setTimeout(() => ((late = true), stop()), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.on('error', (error) => (clearTimeout(timer), resolve({ error })))
    child.on('close', (code) => (clearTimeout(timer), stop(), resolve({ code, out, late })))
  })
}

/**
 * Opens the start page of the build in `dist`: `{ ok, by, said }`. `ok` true: `said` is the page's heading. False: it draws
 * nothing one could use, three times over (`said` is what it draws). Null: nobody looked, and why.
 */
export async function drawsStartPage({ dist, serve, chrome = process.env.VIZ_CHROME, timeoutMs = 60_000, attempts = 3 }) {
  if (chrome === 'none') return { ok: null, by: null, said: 'asked not to (VIZ_CHROME=none)' }
  const home = mkdtempSync(join(tmpdir(), 'viz-chrome-'))
  const at = await serveBuild(dist, serve)
  try {
    let by = null
    let program = null
    for (const p of chrome ? [chrome] : CHROMES) {
      const v = await run(p, ['--version'], { home, timeoutMs })
      if (v.error || v.code !== 0) continue
      program = p
      by = v.out.trim().slice(0, 80)
      break
    }
    if (!program) return { ok: null, by: null, said: chrome ? `${chrome} does not start` : 'this machine has no Chrome (VIZ_CHROME names one)' }
    let last
    for (let i = 0; i < attempts; i++) {
      // The virtual time stands still while something is being loaded, and then runs: enough for the page to settle, whatever the machine's speed.
      const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(home, String(i))}`, '--virtual-time-budget=10000', '--dump-dom', at.url]
      // Chrome refuses its own sandbox to root (a container); everybody else keeps it.
      const r = await run(program, process.getuid?.() === 0 ? ['--no-sandbox', ...args] : args, { home, timeoutMs })
      last = r.error || r.late || !r.out ? { ok: null, by, said: r.late ? `Chrome gave no answer within ${timeoutMs / 1000} s` : `Chrome ended without an answer (${r.error?.code ?? `exit ${r.code}`})` } : { by, ...startPage(r.out) }
      if (last.ok) return last
    }
    return last
  } finally {
    at.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/** The same in words, for the logs of the build, the release and the smoke test. */
export const drawnWords = (d) => (d?.ok ? `its start page draws "${d.said}" (${d.by})` : `nobody looked at what its start page draws: ${d?.said ?? 'the build does not say'}`)
