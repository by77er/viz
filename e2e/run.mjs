#!/usr/bin/env node
// Runs the end-to-end suites against one deployed viz and says what passed.
//
//   node e2e/run.mjs --stage <name> --keys <dir> [--only ingest,query] [--name <pattern>] [--out <dir>]
//   node e2e/run.mjs --url https://… --keys <dir> …
//
// <dir> holds `owner.key` (deploy/bootstrap.mjs --key-file) and, for the isolation tests,
// `other.key`: a second tenant's owner key. `--sink <dir>` is the state directory of
// `deploy/trial/trial2.mjs sink-up`, for the webhook tests. With --stage the URL is read from the
// deployment (needs the Cloudflare variables in this process only; the tests never get them).
// Writes <out>/junit.xml and <out>/results.json. Exit 0 when every test passed except the ones
// marked `todo` (known defects), and no test marked `todo` passes (its marker is then stale). Key-shaped text is taken out of everything printed or written.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { redact } from './lib/viz.mjs'
import { summarise } from './lib/results.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const { values: a } = parseArgs({
  options: {
    stage: { type: 'string' }, url: { type: 'string' }, keys: { type: 'string' }, sink: { type: 'string' },
    only: { type: 'string' }, name: { type: 'string' }, out: { type: 'string' }, concurrency: { type: 'string', default: '2' },
  },
})
if (!a.keys || (!a.stage && !a.url)) {
  console.error('usage: node e2e/run.mjs (--stage <name> | --url <origin>) --keys <dir> [--sink <dir>] [--only a,b] [--name <pattern>] [--out <dir>]')
  process.exit(2)
}
const all = readdirSync(join(HERE, 'suites')).filter((f) => f.endsWith('.e2e.mjs')).sort()
const wanted = a.only?.split(',').map((s) => s.trim()).filter(Boolean)
const unknown = wanted?.filter((w) => !all.includes(`${w}.e2e.mjs`)) ?? []
if (unknown.length) {
  console.error(`no such suite: ${unknown.join(', ')}. There are: ${all.map((f) => f.replace('.e2e.mjs', '')).join(', ')}`)
  process.exit(2)
}
const files = all.filter((f) => !wanted || wanted.includes(f.replace('.e2e.mjs', '')))
const url = a.url ?? (await (await import('../deploy/smoke.mjs')).publicUrl(a.stage))
const out = resolve(a.out ?? join(HERE, 'results', a.stage ?? new URL(url).hostname))
mkdirSync(out, { recursive: true })

const env = { ...process.env, VIZ_E2E_URL: url, VIZ_E2E_KEY_FILE: resolve(a.keys, 'owner.key') }
if (existsSync(resolve(a.keys, 'other.key'))) env.VIZ_E2E_OTHER_KEY_FILE = resolve(a.keys, 'other.key')
if (a.sink) env.VIZ_E2E_SINK_DIR = resolve(a.sink)
for (const k of Object.keys(env)) if (/^CLOUDFLARE_|TOKEN|SECRET/.test(k)) delete env[k]

const junit = join(out, 'junit.xml')
const started = Date.now()
const child = spawn(
  process.execPath,
  [
    '--test', `--test-concurrency=${a.concurrency}`, '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=junit', `--test-reporter-destination=${junit}`, ...(a.name ? [`--test-name-pattern=${a.name}`] : []),
    ...files.map((f) => join(HERE, 'suites', f)),
  ],
  { env, stdio: ['ignore', 'pipe', 'pipe'] },
)
// Whole lines, so that a key split over two chunks is still recognised.
const lines = (from, to) => {
  let rest = ''
  from.setEncoding('utf8')
  from.on('data', (d) => {
    const parts = (rest + d).split('\n')
    rest = parts.pop()
    for (const l of parts) to.write(redact(l) + '\n')
  })
  from.on('end', () => rest && to.write(redact(rest) + '\n'))
}
lines(child.stdout, process.stdout)
lines(child.stderr, process.stderr)
const code = await new Promise((r) => child.on('close', r))
const xml = redact(readFileSync(junit, 'utf8'))
writeFileSync(junit, xml)
const results = summarise(xml)
writeFileSync(join(out, 'results.json'), JSON.stringify({ target: a.stage ?? 'url', startedAt: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), ...results }, null, 2) + '\n')
console.log(`\n${results.passed} passed, ${results.failed} failed, ${results.todo} known defects (todo), ${results.skipped} skipped; ${out}/results.json`)
for (const t of results.tests.filter((t) => t.outcome === 'fixed')) console.log(`FIXED: ${t.name} passes, so its todo (${t.note}) is stale: remove it`)
process.exit(code || (results.fixed ? 1 : 0))
