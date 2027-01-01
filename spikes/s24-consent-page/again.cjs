/* eslint-disable */
// What the first stage stopped at: the same request of Claude Code opened again and again. Each opening asks control for the request's facts as
// the page does; control reads the published description at claude.ai, or its own copy of it. How long each takes, and what it answers.
//
//   node spikes/s24-consent-page/again.cjs --url-file <file> [--runs 40] [--pause 250]
const fs = require('node:fs')
const path = require('node:path')
const { Application } = require(path.resolve(__dirname, '../../app/e2e/connect-client.cjs'))
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? fallback : process.argv[i + 1] }
const BASE = fs.readFileSync(arg('url-file'), 'utf8').trim().replace(/\/$/, '')
const RUNS = Number(arg('runs', 40)), PAUSE = Number(arg('pause', 250))

async function main() {
  const app = new Application('Claude Code', { redirect: 'http://localhost:8871/callback', document: 'https://claude.ai/oauth/claude-code-client-metadata' })
  const address = await app.start(`${BASE}/mcp`)
  const took = [], answers = {}
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now()
    const r = await fetch(address, { headers: { Accept: 'application/vnd.viz.oauth-request+json' }, signal: AbortSignal.timeout(60_000) })
    const body = await r.json()
    took.push(performance.now() - t)
    const what = `${r.status} ${body.client?.name ?? body.error ?? '?'}`
    answers[what] = (answers[what] ?? 0) + 1
    await new Promise((done) => setTimeout(done, PAUSE))
  }
  const s = [...took].sort((a, b) => a - b), at = (p) => Math.round(s[Math.ceil(p * s.length) - 1])
  console.log(`${RUNS} openings, ${PAUSE} ms apart: first ${Math.round(took[0])} ms, median ${at(0.5)}, p95 ${at(0.95)}, slowest ${at(1)}; answers ${JSON.stringify(answers)}`)
}
main().catch((e) => { console.error(String(e?.stack ?? e).split(BASE).join('<stage>')); process.exit(1) })
