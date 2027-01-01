// The examples in the docs are checked, not run (docs/README.md, "How the examples are checked"): every curl command's URL is a
// path viz answers, every JSON body is one that /openapi.json describes, and each is put through the code that would receive it: OTLP
// and Loki JSON through edge's own decoders (nothing refused), a tool call's arguments through mcp's checkArgs against the tool's live
// input schema, a monitor through the schema backtest_monitor holds it to, a dashboard and the changes to it through dashboard/'s own
// checks and patches, and every PromQL through mcp's parser. The two webhook receivers are the exception: they are run, and sent what
// the ruler's own code signs. Nothing is sent to a running viz: what these catch is a wrong path, a malformed body or an argument the
// schema refuses, not a wrong answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT, loadFacts, liveMcp } from '../lib/sources.mjs'
import { frontMatter, parse } from '../lib/markdown.mjs'

const HERE = new URL('..', import.meta.url).pathname
const pages = [
  ...readdirSync(join(HERE, 'pages')).filter((f) => f.endsWith('.md')).map((f) => ({ file: f, ...frontMatter(readFileSync(join(HERE, 'pages', f), 'utf8')) })),
  ...['first-call.md', 'home.md'].map((file) => ({ file, body: readFileSync(join(HERE, file), 'utf8') })), // /index.md and the top of /llms.txt
]
const facts = await loadFacts()
const live = await liveMcp()
const { checkArgs } = await import(join(ROOT, 'mcp/src/args.ts'))
const { parsePromQL } = await import(join(ROOT, 'mcp/src/promql.ts'))
const { Collector } = await import(join(ROOT, 'edge/src/batch.ts'))
const { decodeOtlpJson } = await import(join(ROOT, 'edge/src/otlp.ts'))
const { LogCollector, decodeLokiJson } = await import(join(ROOT, 'edge/src/logs.ts'))
const { DEFAULT_LIMITS } = await import(join(ROOT, 'edge/src/limits.ts'))
const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
const examples = JSON.parse(readFileSync(join(HERE, 'examples', 'tools.json'), 'utf8')).tools
const NOW = Math.floor(Date.now() / 1000)

/** Shell as the examples write it, made literal: the times, also between the quotes of a body, and line continuations. */
const literal = (cmd) => cmd.replace(/\\\n\s*/g, ' ').replace(/('"|)\$\(\( \$\(date \+%s\) - (\d+) \)\)("'|)/g, (_, a, ago) => String(NOW - Number(ago))).replace(/('"|)\$\(date \+%s\)("'|)/g, String(NOW))

/** One curl command: its method, URL and body (the text after -d, or the name of the file it sends), from the command line as written. */
export function parseCurl(cmd) {
  const text = literal(cmd)
  const url = /curl\s[^\n]*?((?:https:\/\/viz\.bitcru\.sh)[^\s'"]*|"https:\/\/viz\.bitcru\.sh[^"]*")/.exec(text)
  if (!url) throw new Error(`no viz URL in: ${cmd}`)
  const u = new URL(url[1].replace(/"/g, ''))
  const x = /-X\s+([A-Z]+)/.exec(text)
  const d = /\s-d\s+'((?:[^']|'"[^"]*"')*)'/.exec(text)
  const form = [...text.matchAll(/--data-urlencode\s+(?:'([^']*)'|"([^"]*)")/g)].map((m) => m[1] ?? m[2])
  const file = /\s--data-binary\s+@(\S+)/.exec(text)?.[1] ?? null
  const method = x ? x[1] : /\s-G\b/.test(text) ? 'GET' : d || form.length || file ? 'POST' : 'GET'
  return { method, path: u.pathname, search: u.searchParams, body: d ? d[1] : null, form, file }
}

const curls = pages.flatMap((p) => parse(p.body).filter((b) => b.type === 'code' && b.attrs.check === 'curl').map((b) => ({ file: p.file, text: b.text })))

const marked = (check) => pages.flatMap((p) => parse(p.body).filter((b) => b.type === 'code' && b.attrs.check === check))

test('there are curl examples to check, and each one is marked', () => {
  assert.ok(curls.length >= 12, `only ${curls.length}`)
  for (const p of pages) for (const b of parse(p.body)) if (b.type === 'code' && /^curl\s/m.test(b.text) && b.attrs.check !== 'curl') assert.fail(`${p.file}: a curl example without check=curl`)
})

test('every example says above it what it is, or what opens it', () => {
  // Without either, a page has the language's name there, which its Markdown does not say (DOC-03 of the end-to-end tests).
  for (const p of pages) for (const b of parse(p.body)) if (b.type === 'code') assert.ok(b.attrs.title || b.attrs.fold, `${p.file}: an example without a title: ${b.text.slice(0, 60)}`)
})

test('every curl example calls a path viz answers, with a body that parses', () => {
  for (const c of curls) {
    for (const cmd of c.text.split(/\n(?=curl )/)) {
      const r = parseCurl(cmd)
      const routed = facts.gateway.routeOf(r.path) !== null || site.files[r.path] !== undefined || r.path === '/'
      assert.ok(routed, `${c.file}: ${r.method} ${r.path} is not a path viz answers`)
      if (r.body !== null) JSON.parse(r.body)
    }
  }
})

const { operationOf, schemaErrors, undescribed } = await import(join(ROOT, 'e2e/lib/contract.mjs'))

test('every printed body is one that /openapi.json describes', () => {
  const document = JSON.parse(site.files['/openapi.json'].text)
  let held = 0
  for (const c of curls) {
    for (const r of c.text.split(/\n(?=curl )/).map(parseCurl)) {
      const schema = operationOf(document, r.method, r.path)?.op.requestBody?.content['application/json']?.schema
      if (r.body === null || !schema || r.path === '/mcp') continue // the one to /mcp asks for its 401, whatever the body
      const body = JSON.parse(r.body)
      assert.deepEqual([...schemaErrors(document, schema, body), ...undescribed(document, schema, body)], [], `${c.file}: ${r.method} ${r.path}`)
      held++
    }
  }
  assert.ok(held >= 10, `only ${held}`)
})

test('the dashboard on the page is whole, and each change starts from the revision that the one before it left', async () => {
  const { applyPatch, lint, revisionOf, validate } = await import(join(ROOT, 'dashboard/src/index.ts'))
  const page = pages.find((p) => p.file === '50-dashboards.md')
  const [made, ...changes] = curls.filter((c) => c.file === page.file).map((c) => parseCurl(c.text)).filter((r) => r.body).map((r) => ({ ...r, body: JSON.parse(r.body) }))
  assert.deepEqual([made.method, made.path], ['POST', '/api/v1/control/dashboards'])
  let { spec } = made.body
  assert.deepEqual([validate(spec).errors, lint(spec)], [[], []])
  assert.ok(page.body.includes(`](/dashboards?id=${spec.metadata.id})`), 'the page links to it in the app')
  assert.ok(changes.length >= 2, `only ${changes.length} changes`)
  for (const { method, path, body } of changes) {
    assert.deepEqual([method, path], ['PATCH', `/api/v1/control/dashboards/${spec.metadata.id}`])
    // A revision is a hash of the content, so the printed one is right for everybody who did what stands above it.
    assert.equal(body.baseRevision, revisionOf(spec), body.message)
    const changed = applyPatch(spec, body.ops, { baseRevision: body.baseRevision })
    assert.ok(changed.ok, JSON.stringify(changed))
    assert.deepEqual(lint(changed.spec), [])
    spec = changed.spec
  }
})

/** The scopes of which a request needs one: the route's own, as the service that answers it has them. Null where any key will do. */
function scopesOf({ method, path }) {
  const like = (template) => new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(path)
  const control = facts.control.routes.find((r) => r.method === method && like(r.path))
  if (control) return control.scopes
  const monitors = facts.ruler.routes.find((r) => r.method === method && like(r.path))
  if (monitors) return [monitors.scope]
  if (path.startsWith(`${facts.gateway.agentRoot}/tools/`)) return facts.mcp.tools.find((t) => path.endsWith(`/${t.name}`)).scopes
  const backend = facts.gateway.routeOf(path)
  const scope = { ingest: facts.gateway.ingestScope, query: facts.gateway.queryScope }[backend]
  if (!scope) throw new Error(`no scope is known for ${method} ${path} (${backend})`)
  return [scope]
}

test('a command that the key of Getting started may not run says above it which scope it needs', () => {
  const guide = pages.find((p) => p.file.startsWith('10-')).body
  const held = facts.control.scopes.filter((s) => s !== 'admin' && guide.slice(guide.indexOf('{#get-a-key}'), guide.indexOf('```')).includes(`\`${s}\``))
  assert.deepEqual(held.sort(), ['read', 'write'], 'the scopes the guide has the reader give the key')
  let others = 0
  for (const p of pages) {
    for (const [block, cmd] of p.body.matchAll(/^```sh [^\n]*check=curl\n([\s\S]*?)^```$/gm)) {
      if (!cmd.includes('$VIZ_KEY')) continue
      const need = scopesOf(parseCurl(cmd))
      if (need === null || need.some((s) => held.includes(s))) continue
      others++
      const above = p.body.slice(0, p.body.indexOf(block)).split(/^#{2,4} /m).pop()
      assert.ok(need.some((s) => s !== 'admin' && above.includes(`\`${s}\``)), `${p.file}: nothing above "${block.split('\n')[0]}" names one of ${need.join(', ')}`)
      // Whether the first key of a tenant will do: somebody who has it would make another for nothing.
      assert.match(above, need.includes('admin') ? / or `admin`/ : /`admin` is not enough/, `${p.file}: above "${block.split('\n')[0]}"`)
    }
  }
  assert.ok(others >= 3, `only ${others}`)
})

test('where an example asks for the metric that Python names differently, the section says what Python needs', () => {
  let asked = 0
  for (const p of pages) {
    for (const section of p.body.split(/^(?=#{2,4} )/m)) {
      const blocks = [...section.matchAll(/^```(?:sh|promql) [^\n]*\n([\s\S]*?)^```$/gm)].filter(([, text]) => text.includes('http_server_request_duration_seconds'))
      if (!blocks.length) continue
      asked += blocks.length
      // Without it the query finds nothing and the monitor never fires, however slow the service is.
      assert.match(section, /Python/, `${p.file}: "${section.split('\n')[0]}"`)
      assert.match(section, /OTEL_SEMCONV_STABILITY_OPT_IN=http|\]\(\/docs\/from-an-application#start\)/, `${p.file}: "${section.split('\n')[0]}"`)
    }
  }
  assert.ok(asked >= 4, `only ${asked}`)
})

test('the line that reads the key is one line, so that what is pasted after it is not taken for the key', () => {
  const guide = pages.find((p) => p.file.startsWith('10-')).body
  const [, first] = /^```sh [^\n]*\n([\s\S]*?)^```$/m.exec(guide)
  assert.match(first, /\bread -rs VIZ_KEY; export VIZ_KEY\b/)
  assert.equal(first.trimEnd().split('\n').length, 1)
  assert.ok(!first.includes('#'), 'zsh takes # for a word unless it was told otherwise')
})

const { compileConfig, effectiveConfig, matchRoutes } = await import(join(ROOT, 'ruler/src/amconfig.ts'))
const notifierConfig = (body) => {
  const compiled = compileConfig(body, null)
  assert.ok(compiled.ok, JSON.stringify(compiled.errors))
  return compiled.config
}

test('the settings on the page send the watchdog to its receiver, and the other alerts to the webhook', () => {
  const shown = marked('watchdog-route')
  assert.equal(shown.length, 1)
  const { root } = notifierConfig(JSON.parse(shown[0].text))
  const to = (alertname) => matchRoutes(root, { alertname }).map((r) => [r.receiver, r.watchdog])
  assert.deepEqual([to('DeadMansSwitch'), to('A')], [[['heartbeat', true]], [['viz:default', false]]])
})

const alerting = pages.find((p) => p.file === '54-notifications.md').body

test('the times on the page are those of a tenant that has set only its webhook', () => {
  const { root } = effectiveConfig(null, { url: 'https://hooks.example.com/x', sendResolved: true, secret: null, format: 'json' })
  for (const [field, words, ms] of [['group_wait', '30 seconds', root.groupWaitMs], ['group_interval', 'five minutes', root.groupIntervalMs], ['repeat_interval', 'four hours', root.repeatIntervalMs]]) {
    const line = alerting.split('\n').find((l) => l.startsWith('- ') && l.includes(`(\`${field}\`)`))
    assert.ok(line?.includes(words), `${field}: ${line}`)
    assert.equal(ms, { '30 seconds': 30_000, 'five minutes': 300_000, 'four hours': 14_400_000 }[words], field)
  }
})

test('the severities on the page are those that an SLO and an anomaly monitor can have', () => {
  for (const [kind, file] of [['An SLO monitor', 'slo.ts'], ['An anomaly monitor', 'anomaly.ts']]) {
    const [, known] = /^const SEVERITIES: \w+\[\] = \[(.*)\]$/m.exec(readFileSync(join(ROOT, 'ruler/src', file), 'utf8'))
    const line = alerting.split('\n').find((l) => l.startsWith(`- ${kind} `))
    assert.deepEqual([...line.matchAll(/`([a-z]+)`/g)].map((m) => m[1]), [...known.matchAll(/'([a-z]+)'/g)].map((m) => m[1]), kind)
  }
})

test('bodies go through the code that would receive them', () => {
  let checked = 0
  for (const c of curls) {
    const r = parseCurl(c.text)
    if (r.path === '/v1/metrics') {
      const col = new Collector(DEFAULT_LIMITS, Date.now(), r.body.length)
      decodeOtlpJson(new TextEncoder().encode(r.body), col)
      assert.equal(col.rejectedTotal, 0, `${c.file}: edge refuses part of the OTLP example`)
      assert.ok(col.received > 0, `${c.file}: the OTLP example holds no point`)
      checked++
    } else if (r.path === '/loki/api/v1/push') {
      const col = new LogCollector(DEFAULT_LIMITS, Date.now())
      decodeLokiJson(new TextEncoder().encode(r.body), col)
      assert.equal(col.rejectedTotal, 0, `${c.file}: edge refuses part of the Loki example`)
      checked++
    } else if (r.path.startsWith('/api/v1/agent/tools/')) {
      const name = r.path.split('/').pop()
      const tool = live.tools.find((t) => t.name === name)
      assert.ok(tool, `${c.file}: no tool ${name}`)
      assert.deepEqual(checkArgs(tool.inputSchema, JSON.parse(r.body)), [], `${c.file}: ${name}`)
      checked++
    } else if (r.path === '/api/v1/monitors' || r.path === '/api/v1/monitors/backtest') {
      const schema = live.tools.find((t) => t.name === 'backtest_monitor').inputSchema.properties.monitor
      const sent = JSON.parse(r.body)
      const monitor = r.path.endsWith('/backtest') ? sent.monitor : sent
      assert.deepEqual(checkArgs(schema, monitor), [], `${c.file}: the monitor`)
      const { bad, total } = monitor.slo?.sli ?? {}
      for (const q of monitor.slo ? [bad, total] : [monitor.query]) parsePromQL(q.replaceAll('$window', '5m'))
      checked++
    } else if (r.path === '/api/v1/monitors/notifier') {
      const { root } = notifierConfig(JSON.parse(r.body))
      // As the page says: every alert to Slack; in the other example those that page to the second receiver, and the rest to the webhook.
      const to = ['page', 'ticket'].map((severity) => matchRoutes(root, { alertname: 'A', severity }).map((x) => x.receiver))
      assert.deepEqual(to, r.body.includes('slack_configs') ? [['slack'], ['slack']] : [['on-call'], ['viz:default']])
      checked++
    } else if (r.path === '/api/v1/control/settings/retention') {
      const body = JSON.parse(r.body)
      for (const k of Object.keys(body.value)) assert.ok(facts.settings.retentionKeys.includes(k), `${c.file}: retention has no ${k}`)
      // viz asks before it deletes what it kept longer. A command to copy must not have the answer in it, nor make the change.
      assert.deepEqual([body.confirmShorter, body.dryRun], [undefined, true], c.file)
      checked++
    } else if (r.path === '/api/v1/control/keys' && r.method === 'POST') {
      const body = JSON.parse(r.body)
      for (const s of body.scopes) assert.ok(facts.control.scopes.includes(s), `${c.file}: no scope ${s}`)
      checked++
    }
    // /api/v1/plan takes the other two languages as well, when lang names one.
    const lang = r.form.find((f) => f.startsWith('lang='))?.slice(5) ?? (/loki/.test(r.path) ? 'logql' : 'promql')
    assert.ok(['promql', 'traceql', 'logql'].includes(lang), `${c.file}: no language ${lang}`)
    for (const f of r.form) if (f.startsWith('query=') && lang === 'promql') parsePromQL(f.slice(6))
  }
  assert.ok(checked >= 6, `only ${checked} bodies checked`)
})

test('the configuration files on Send data are whole: Prometheus sends again after a 429, and each part a pipeline of the Collector names is there', () => {
  const files = parse(pages.find((p) => p.file === '30-ingest.md').body).filter((b) => b.type === 'code' && b.lang === 'yaml').map((b) => b.text)
  const one = (what) => {
    const found = files.filter((t) => what.test(t))
    assert.equal(found.length, 1, String(what))
    return found[0]
  }
  // Without it Prometheus drops what is answered 429 (edge/README.md, "What senders do with each status").
  assert.match(one(/^remote_write:/m), /^ {4}queue_config:\n {6}retry_on_http_429: true$/m)
  const collector = one(/^receivers:/m)
  const named = [...collector.matchAll(/^ {6}(receivers|processors|exporters): \[(.+)\]$/gm)].flatMap(([, kind, list]) => list.split(', ').map((name) => [kind, name]))
  assert.ok(named.length >= 6, `${named.length} parts in the pipelines`)
  for (const [kind, name] of named) {
    const defined = new RegExp(`^${kind}:\\n((?: .*\\n|\\n)*)`, 'm').exec(collector)?.[1] ?? ''
    assert.match(defined, new RegExp(`^ {2}${name}:`, 'm'), `a pipeline names ${name}, which is not under ${kind}`)
  }
})

test('every example names a tool the server has, and is valid for its input schema', () => {
  const names = live.tools.map((t) => t.name)
  for (const name of Object.keys(examples)) assert.ok(names.includes(name), `docs/examples/tools.json has an example for ${name}, which the server does not have`)
  for (const t of live.tools.filter((x) => examples[x.name])) {
    assert.deepEqual(checkArgs(t.inputSchema, examples[t.name].arguments), [], t.name)
    for (const v of [examples[t.name].arguments.expr, examples[t.name].arguments.monitor?.query]) if (v) parsePromQL(v)
  }
})

// A tool added to the server is documented from its schema as soon as the docs are regenerated; its example is work still to do,
// reported here (not hidden, and not a failure that would block regeneration).
const withoutExample = live.tools.map((t) => t.name).filter((name) => !examples[name])
test('every tool has an example', { todo: withoutExample.length ? `no example yet for ${withoutExample.join(', ')}` : false }, () => {
  assert.deepEqual(withoutExample, [])
})

test('the notification on the page has the fields of one that viz sends', async () => {
  const { jsonPayload } = await import(join(ROOT, 'ruler/src/payload.ts'))
  const shape = (v) => (Array.isArray(v) ? v.map(shape) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /abels|annotations/.test(k) ? 'labels' : shape(x)])) : v === null ? 'null' : typeof v)
  const shown = marked('notification')
  assert.equal(shown.length, 1)
  const alert = { fingerprint: 'f', labels: { alertname: 'A' }, annotations: {}, status: 'firing', startsAt: 0, endsAt: null, value: 1 }
  const sent = JSON.parse(JSON.stringify(jsonPayload({ groupKey: 'g', receiver: 'r', groupLabels: {}, externalUrl: '' }, [alert], 'k')))
  assert.deepEqual(shape(JSON.parse(shown[0].text)), shape(sent))
})

test('the receivers on the page run, take what viz signs once, and refuse everything else', async () => {
  const { signatureHeader } = await import(join(ROOT, 'ruler/src/signature.ts'))
  const { jsonPayload, webhookPayload } = await import(join(ROOT, 'ruler/src/payload.ts'))
  const secret = 'the secret of this test, 0123456789'
  const alert = { fingerprint: 'f', labels: { alertname: 'Zu viel «heiß»' }, annotations: {}, status: 'firing', startsAt: 0, endsAt: null, value: 1 }
  const group = { groupKey: 'g', receiver: 'r', groupLabels: {}, externalUrl: '' }
  const programs = marked('receiver')
  assert.deepEqual(programs.map((b) => b.attrs.title), ['receiver.mjs', 'receiver.py'])
  for (const program of programs) {
    const dir = mkdtempSync(join(tmpdir(), 'viz-receiver-'))
    writeFileSync(join(dir, program.attrs.title), program.text)
    const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)) }) })
    const run = spawn(program.lang === 'python' ? 'python3' : process.execPath, [program.attrs.title], { cwd: dir, env: { PATH: process.env.PATH, WEBHOOK_SECRET: secret, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] })
    let said = ''
    run.stdout.setEncoding('utf8').on('data', (text) => (said += text))
    const until = async (what) => { for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(what(), `${program.attrs.title} said: ${said}`) }
    try {
      await until(() => said.includes('listening'))
      await new Promise((r) => setTimeout(r, 100))
      const post = async (body, headers) => (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })).status
      const now = Date.now()
      const one = JSON.stringify(jsonPayload(group, [alert], 'key-1'))
      const two = JSON.stringify(webhookPayload(group, [{ ...alert, status: 'resolved', endsAt: 1 }]))
      const signed = async (key, body, at = now, by = secret) => ({ 'Idempotency-Key': key, 'X-Viz-Signature': await signatureHeader(by, at, key, body) })
      assert.equal(await post(one, await signed('key-1', one)), 204)
      assert.equal(await post(one, await signed('key-1', one, now - 60_000)), 204, 'a copy, signed when it was sent')
      assert.equal(await post(two, await signed('key-2', two)), 204)
      const refused = {
        'no signature': [one, { 'Idempotency-Key': 'key-3' }],
        'another secret': [one, await signed('key-3', one, now, 'another')],
        'another body': [two, await signed('key-3', one)],
        'another key': [one, { ...(await signed('key-1', one)), 'Idempotency-Key': 'key-3' }],
        'an old one': [one, await signed('key-3', one, now - 6 * 60_000)],
        'one of the future': [one, await signed('key-3', one, now + 6 * 60_000)],
        'half a signature': [one, { 'Idempotency-Key': 'key-3', 'X-Viz-Signature': (await signed('key-3', one))['X-Viz-Signature'].slice(0, -2) }],
      }
      for (const [what, [body, headers]] of Object.entries(refused)) assert.equal(await post(body, headers), 401, `${program.attrs.title}: ${what}`)
      await until(() => said.split('\n').length > 3)
      assert.deepEqual(said.trim().split('\n'), ['listening', 'firing Zu viel «heiß»', 'resolved Zu viel «heiß»'])
    } finally {
      run.kill()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('every PromQL and JSON block parses', () => {
  let n = 0
  for (const p of pages) {
    for (const b of parse(p.body)) {
      if (b.type !== 'code') continue
      if (b.lang === 'promql') (parsePromQL(b.text), n++)
      if (b.lang === 'json' && !b.text.includes('{{')) (JSON.parse(b.text), n++)
    }
  }
  assert.ok(n >= 3, `only ${n}`)
})
