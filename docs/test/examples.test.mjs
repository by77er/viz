// The examples in the docs are checked, not run (docs/README.md, "How the examples are checked"): every curl command's URL is a
// path viz answers, every JSON body parses, and each body is put through the code that would receive it: OTLP and Loki JSON
// through edge's own decoders (nothing refused), a tool call's arguments through mcp's checkArgs against the tool's live input
// schema, a monitor through the schema backtest_monitor holds it to, and every PromQL through mcp's parser. Nothing is sent to a
// running viz: what these catch is a wrong path, a malformed body or an argument the schema refuses, not a wrong answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, loadFacts, liveMcp } from '../lib/sources.mjs'
import { frontMatter, parse } from '../lib/markdown.mjs'

const HERE = new URL('..', import.meta.url).pathname
const pages = readdirSync(join(HERE, 'pages')).filter((f) => f.endsWith('.md')).map((f) => ({ file: f, ...frontMatter(readFileSync(join(HERE, 'pages', f), 'utf8')) }))
const facts = await loadFacts()
const live = await liveMcp()
const { checkArgs } = await import(join(ROOT, 'mcp/src/args.ts'))
const { parsePromQL } = await import(join(ROOT, 'mcp/src/promql.ts'))
const { Collector } = await import(join(ROOT, 'edge/src/batch.ts'))
const { decodeOtlpJson } = await import(join(ROOT, 'edge/src/otlp.ts'))
const { LogCollector, decodeLogsJson, decodeLokiJson } = await import(join(ROOT, 'edge/src/logs.ts'))
const { DEFAULT_LIMITS } = await import(join(ROOT, 'edge/src/limits.ts'))
const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
const examples = JSON.parse(readFileSync(join(HERE, 'examples', 'tools.json'), 'utf8')).tools
const NOW = Math.floor(Date.now() / 1000)

/** Shell as the examples write it, made literal: the date substitutions, line continuations and the key variables. */
const literal = (cmd) => cmd.replace(/\\\n\s*/g, ' ').replace(/'"\$\(date \+%s\)"'/g, String(NOW)).replace(/\$\(\( \$\(date \+%s\) - \d+ \)\)/g, String(NOW - 3600)).replace(/\$\(date \+%s\)/g, String(NOW))

/** One curl command: its method, URL and body (the text after -d), from the command line as written. */
export function parseCurl(cmd) {
  const text = literal(cmd)
  const url = /curl\s[^\n]*?((?:https:\/\/viz\.bitcru\.sh)[^\s'"]*|"https:\/\/viz\.bitcru\.sh[^"]*")/.exec(text)
  if (!url) throw new Error(`no viz URL in: ${cmd}`)
  const u = new URL(url[1].replace(/"/g, ''))
  const x = /-X\s+([A-Z]+)/.exec(text)
  const d = /\s-d\s+'((?:[^']|'"[^"]*"')*)'/.exec(text)
  const form = [...text.matchAll(/--data-urlencode\s+(?:'([^']*)'|"([^"]*)")/g)].map((m) => m[1] ?? m[2])
  const method = x ? x[1] : d || form.length ? 'POST' : 'GET'
  return { method, path: u.pathname, search: u.searchParams, body: d ? d[1] : null, form }
}

const curls = pages.flatMap((p) => parse(p.body).filter((b) => b.type === 'code' && b.attrs.check === 'curl').map((b) => ({ file: p.file, text: b.text })))

test('there are curl examples to check, and each one is marked', () => {
  assert.ok(curls.length >= 12, `only ${curls.length}`)
  for (const p of pages) for (const b of parse(p.body)) if (b.type === 'code' && /^curl\s/m.test(b.text) && b.attrs.check !== 'curl') assert.fail(`${p.file}: a curl example without check=curl`)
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
    } else if (r.path === '/api/v1/monitors') {
      const schema = live.tools.find((t) => t.name === 'backtest_monitor').inputSchema.properties.monitor
      assert.deepEqual(checkArgs(schema, JSON.parse(r.body)), [], `${c.file}: the monitor`)
      parsePromQL(JSON.parse(r.body).query)
      checked++
    } else if (r.path === '/api/v1/control/settings/retention') {
      const body = JSON.parse(r.body)
      for (const k of Object.keys(body.value)) assert.ok(facts.settings.retentionKeys.includes(k), `${c.file}: retention has no ${k}`)
      checked++
    } else if (r.path === '/api/v1/control/keys' && r.method === 'POST') {
      const body = JSON.parse(r.body)
      for (const s of body.scopes) assert.ok(facts.control.scopes.includes(s), `${c.file}: no scope ${s}`)
      checked++
    }
    for (const f of r.form) if (f.startsWith('query=') && !/loki/.test(r.path)) parsePromQL(f.slice(6))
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
  const collector = one(/^exporters:/m)
  const named = [...collector.matchAll(/^ {6}(receivers|processors|exporters): \[(.+)\]$/gm)].flatMap(([, kind, list]) => list.split(', ').map((name) => [kind, name]))
  assert.ok(named.length >= 6, `${named.length} parts in the pipelines`)
  for (const [kind, name] of named) {
    const defined = new RegExp(`^${kind}:\\n((?: .*\\n|\\n)*)`, 'm').exec(collector)?.[1] ?? ''
    assert.match(defined, new RegExp(`^ {2}${name}:`, 'm'), `a pipeline names ${name}, which is not under ${kind}`)
  }
})

test('the tables of names on Send data say what edge makes of each, and where it puts it', () => {
  const md = site.files['/docs/ingest.md'].text
  const [head, ...rows] = md.slice(md.indexOf('{#names}')).split(/\n## /)[0].split('\n').filter((l) => l.startsWith('|') && !/^\|[-|]+\|$/.test(l)).map((l) => l.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|')))
  assert.deepEqual(head, ['What you set', 'In metrics', 'In logs', 'In traces'])
  const attributes = (o) => Object.entries(o).map(([key, stringValue]) => ({ key, value: { stringValue } }))
  const at = { timeUnixNano: `${NOW}000000000` }
  // How a label, or an entry of metadata, lies in a batch (contracts/BATCH.md): the length of the name, the name, and the same of the value.
  const pair = (name, value) => Buffer.concat([name, value].flatMap((t) => [Buffer.of(Buffer.byteLength(t) & 255, Buffer.byteLength(t) >> 8), Buffer.from(t)]))
  const holds = (bytes, cell) => {
    const [, name, value] = /(\w+)="([^"]*)"/.exec(cell)
    return Buffer.from(bytes).includes(pair(name, value))
  }
  const metric = (resource, point, kind, name, unit) => {
    const c = new Collector(DEFAULT_LIMITS, Date.now())
    const data = { dataPoints: [{ asDouble: 1, ...at, attributes: attributes(point) }], ...(kind === 'gauge' ? {} : { aggregationTemporality: 2, isMonotonic: kind === 'counter' }) }
    decodeOtlpJson(Buffer.from(JSON.stringify({ resourceMetrics: [{ resource: { attributes: attributes(resource) }, scopeMetrics: [{ metrics: [{ name, unit, [kind === 'gauge' ? 'gauge' : 'sum']: data }] }] }] })), c)
    assert.equal(c.nSeries, 1)
    return c.entry(0)
  }
  // Each row adds its attribute to those of the rows above it, as a sender would.
  const sent = { resource: {}, span: {} }
  let checked = 0
  for (const [what, metrics, logs, traces] of rows.filter((r) => r.length === 4)) {
    const [, of, key, value] = /^`\{ (resource|span)\.(\S+) = "([^"]+)" \}`$/.exec(traces) ?? []
    if (of) sent[of][key] = value
    const c = new LogCollector(DEFAULT_LIMITS, Date.now())
    decodeLogsJson(Buffer.from(JSON.stringify({ resourceLogs: [{ resource: { attributes: attributes(sent.resource) }, scopeLogs: [{ logRecords: [{ ...at, body: { stringValue: 'x' }, attributes: attributes(sent.span) }] }] }] })), c)
    c.seal()
    const [batch] = c.build([0], 1 << 20).get(0)
    if (!of) continue
    assert.ok(holds(metric(sent.resource, sent.span, 'gauge', 'm', ''), metrics), `metrics: ${what}: ${metrics}`)
    assert.equal(holds(c.streamBytes[0], logs), logs.startsWith('`{'), `a label exactly when it stands in braces: ${what}: ${logs}`)
    assert.ok(holds(batch.bytes, logs), `logs: ${what}: ${logs}`)
    checked++
  }
  const kinds = { Gauge: 'gauge', Counter: 'counter', 'Up-down counter': 'updown' }
  for (const [sentAs, unit, name] of rows.filter((r) => r.length === 3 && r[0] !== 'Metric')) {
    const [, kind, otel] = /^(\D+) `([^`]+)`$/.exec(sentAs)
    assert.ok(holds(metric({}, {}, kinds[kind], otel, unit.replaceAll('`', '')), `__name__="${name.replaceAll('`', '')}"`), sentAs)
    checked++
  }
  assert.ok(checked >= 8, `only ${checked}`)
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
