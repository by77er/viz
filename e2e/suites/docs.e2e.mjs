// The public documentation (/docs, /llms.txt, /openapi.json and the files beside them) held against
// the deployment that serves it. A test reads the page as served, then does what it says: runs the
// printed command in a shell, asks for the printed route with the printed scope, sends one item at
// the printed limit and one past it. When a page and the deployment part, one of them is wrong.
//
// What the pages say about one API in depth is tested by that area's suite (CTL, ING, QRY, MCP).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { attrs, cleanup, eventually, hexId, http, lokiPush, mint, ns, ok, onCleanup, otlp, remoteWrite, runId, target } from '../lib/viz.mjs'
import { UNKNOWN_KEY, differences } from '../lib/control.mjs'
import { HERE, amount, ask, codes, file, firstDifference, get, html, idsOf, linksOf, markdown, pages, printed, samples, shell, table, typed, words } from '../lib/docs.mjs'

after(cleanup)

const CONTROL = '/api/v1/control'
const AGENT = '/api/v1/agent'
const owner = target().owner
const DASHBOARD = `docs_${runId}`
const OLD_REVISION = '0123456789abcdef0123456789abcdef'
/** The smallest dashboard with the panel the documentation renames. */
const SPEC = {
  apiVersion: 'viz.dashboard/v1',
  metadata: { id: DASHBOARD, title: `Docs ${runId}`, intent: 'Shows what the documentation says.' },
  queries: { p99: { lang: 'promql', expr: 'vector(1)' } },
  panels: { p_latency: { kind: 'timeseries', title: 'Latency', description: 'One line.', unit: 's', queries: ['p99'] } },
  layout: { kind: 'rows', rows: [{ items: [{ panel: 'p_latency', span: 12 }] }] },
}
let scopes // every scope the Keys page lists
let guide // the key Getting started has the reader make: write and read
let everything // every scope but admin
before(async () => {
  scopes = table(await markdown('/docs/keys-and-scopes'), 'scopes').map(([scope]) => codes(scope)[0])
  ;[guide, everything] = (await Promise.all([mint(['write', 'read'], { name: `docs guide ${runId}` }), mint(scopes.filter((s) => s !== 'admin'), { name: `docs all ${runId}` })])).map((k) => k.key)
  ok(await http('POST', `${CONTROL}/dashboards`, { key: owner, json: { spec: SPEC } }), 201)
  onCleanup('the dashboard', async () => ok(await http('DELETE', `${CONTROL}/dashboards/${DASHBOARD}`, { key: owner, json: {} }), 200, 404))
})
const sample = async (page, title) => {
  const found = samples(await markdown(page)).find((s) => s.title.startsWith(title))
  assert.ok(found, `${page} has a sample called ${title}`)
  return found.code
}
/** Runs jobs, a few at a time, and gives their results in order. */
async function each(items, fn, width = 12) {
  const out = []
  let next = 0
  await Promise.all(Array.from({ length: width }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]) } }))
  return out
}

// ───────────────────────── reading the documentation ─────────────────────────

test('DOC-01 every page has its own title and description, one main heading, and an entry in /llms.txt', async () => {
  const index = (await file('/llms.txt')).text
  const all = await pages()
  assert.ok(all.length >= 13, `${all.length} pages`)
  const seen = new Set()
  for (const page of all) {
    const h = await html(page)
    const [title, description, canonical] = [/<title>([^<]+)</, /<meta name="description" content="([^"]+)"/, /<link rel="canonical" href="([^"]+)"/].map((re) => re.exec(h)?.[1])
    for (const own of [title, description]) assert.ok(own && !seen.has(own) && seen.add(own), `${page}: ${own}`)
    assert.equal(new URL(canonical).pathname, page)
    assert.equal(h.match(/<h1[\s>]/g).length, 1, `${page}: main headings`)
    const [, heading, summary] = /^# (.+)\n\n> (.+)\n/.exec(await markdown(page))
    assert.ok(index.includes(`[${heading}](${HERE}${page}.md): ${summary}`), `${page} in /llms.txt`)
  }
})

test('DOC-02 a page is Markdown at its address plus .md, and at its own address for a client that prefers Markdown', async () => {
  for (const [page, twin] of [['/docs/ingest', '/docs/ingest.md'], ['/docs', '/docs.md'], ['/', '/index.md']]) {
    const { type, text } = await file(twin)
    assert.equal(type, 'text/markdown')
    for (const accept of ['text/markdown', 'text/html;q=0.5, text/markdown;q=0.9', 'text/html,application/xhtml+xml,*/*;q=0.8', 'text/html, text/markdown;q=0.5', '*/*']) {
      const res = ok(await get(page, { accept }), 200)
      const wanted = /^text\/markdown$|=0\.9$/.test(accept)
      assert.equal(res.type, wanted ? 'text/markdown' : 'text/html', `${page} for ${accept}`)
      assert.match(res.header('vary'), /\bAccept\b/i)
      if (wanted) assert.equal(firstDifference(res.text, text), null)
    }
  }
})

test('DOC-03 a page says the same in HTML and in Markdown, word for word', async () => {
  for (const page of await pages()) assert.equal(firstDifference(words.html(await html(page)), words.md(await markdown(page))), null, page)
})

test('DOC-04 every link in the pages, /llms.txt and /index.md leads somewhere, and every anchor exists', async () => {
  const all = await pages()
  const ids = Object.fromEntries(await Promise.all(all.map(async (p) => [p, idsOf(await html(p))])))
  const from = new Map()
  const note = (at, hrefs) => hrefs.forEach((href) => from.set(new URL(href, HERE + at).href, at))
  for (const p of all) note(p, linksOf.html(await html(p)))
  for (const p of [...all.map((p) => `${p}.md`), '/llms.txt', '/index.md']) note(p, linksOf.md((await file(p)).text))
  const ours = [...from].map(([href, at]) => ({ at, ...Object.fromEntries(['origin', 'pathname', 'hash'].map((k) => [k, new URL(href)[k]])) })).filter((l) => l.origin === HERE)
  assert.ok(ours.length > 100, `${ours.length} links`)
  const status = Object.fromEntries(await each([...new Set(ours.map((l) => l.pathname))], async (p) => [p, (await get(p)).status]))
  const bad = ours.filter((l) => status[l.pathname] !== 200 || (l.hash && !ids[l.pathname.replace(/\.md$/, '')]?.includes(l.hash.slice(1))))
  assert.deepEqual(bad.map((l) => `${l.at} -> ${l.pathname}${l.hash} (${status[l.pathname]})`), [])
  for (const p of all) assert.equal(new Set(ids[p]).size, ids[p].length, `${p}: every id once`)
})

test('DOC-05 a wrong address is 404 with a way on: a page for a person, the entry points for a program', async () => {
  const person = await get('/docs/no-such-page', { accept: 'text/html' })
  assert.deepEqual([person.status, person.type], [404, 'text/html'])
  assert.ok(linksOf.html(person.text).includes('/docs'))
  const program = await get('/docs/no-such-page', { accept: 'application/json' })
  assert.equal(program.status, 404)
  assert.ok(program.json.entrypoints.ingest.some((e) => e.startsWith('POST /api/v1/write')))
  const slash = await get('/docs/ingest/')
  assert.deepEqual([slash.status, new URL(slash.header('location'), HERE).pathname], [308, '/docs/ingest'])
  const fresh = await file('/docs/ingest')
  const again = await get('/docs/ingest', { headers: { 'If-None-Match': fresh.header('etag') } })
  assert.deepEqual([again.status, again.text], [304, ''])
  assert.equal((await ask('POST', '/docs/ingest')).status, 405)
})

// ───────────────────────── what agents and crawlers are told ─────────────────────────

test('DOC-10 each file the agents page lists answers with the type it gives, and a page in a browser may read it', async () => {
  const listed = table(await markdown('/docs/agents'), 'files').map(([path, type]) => [/\/[\w./-]+/.exec(path)[0], codes(type)[0]])
  assert.ok(listed.length >= 10)
  for (const [path, type] of listed) {
    const res = await file(path)
    assert.equal(res.type, type, path)
    if (!/robots|sitemap/.test(path)) assert.equal(res.header('access-control-allow-origin'), '*', path) // the two that only crawlers read
  }
})

test('DOC-11 the pages of the app and of the documentation carry the Link header that is printed, and name their Markdown', async () => {
  const links = samples(await markdown('/docs/agents')).find((s) => s.lang === 'http').code.replace(/^Link: /, '').split(', ')
  assert.equal(links.length, 4)
  for (const [path, twin] of [['/', '/index.md'], ['/explore', null], ['/docs', '/docs.md'], ['/docs/mcp/tools', '/docs/mcp/tools.md']]) {
    const res = ok(await get(path, { accept: 'text/html' }), 200)
    for (const link of [...links, ...(twin ? [`<${twin}>; rel="alternate"; type="text/markdown"`] : [])]) assert.ok(res.header('link').includes(link), `${path}: ${link}`)
  }
  assert.match((await file('/docs/mcp.md')).header('link'), /<[^>]*\/docs\/mcp>; rel="canonical"/)
})

test('DOC-12 the API catalog names a description and a documentation page for every API, and all of them answer', async () => {
  const { linkset } = (await file('/.well-known/api-catalog')).json
  assert.deepEqual(linkset.map((l) => new URL(l.anchor).pathname).sort(), ['/api/v1/agent', '/api/v1/control', '/api/v1/monitors', '/api/v1/query', '/api/v1/write', '/mcp'])
  for (const api of linkset) {
    const hrefs = ['service-desc', 'service-doc', 'describedby'].flatMap((rel) => api[rel] ?? [])
    assert.ok(hrefs.length >= 2, api.anchor)
    for (const { href, type } of hrefs) assert.equal(ok(await get(href.replace(HERE, '')), 200).type, type, href)
  }
})

test('DOC-13 crawlers may read the documentation of production, and nothing of any other deployment', async () => {
  const robots = (await file('/robots.txt')).text
  const production = target().hostname.endsWith('.bitcru.sh')
  if (production) for (const line of ['Allow: /docs', 'Disallow: /api/', 'Content-Signal: search=yes, ai-input=yes, ai-train=no', `Sitemap: ${HERE}/sitemap.xml`]) assert.ok(robots.split('\n').includes(line), line)
  else assert.match(robots, /^User-agent: \*\nDisallow: \/$/m)
  for (const path of ['/docs', '/docs/mcp.md', '/llms.txt']) assert.equal(/noindex/.test((await file(path)).header('x-robots-tag')), !production, path)
})

test('DOC-14 without JavaScript the app names the documentation and the MCP endpoint', async () => {
  const noscript = /<noscript>([\s\S]*?)<\/noscript>/.exec((await get('/', { accept: 'text/html' })).text)[1]
  for (const href of ['/docs', '/docs/mcp', '/mcp', '/llms.txt']) assert.ok(linksOf.html(noscript).includes(href), href)
})

test('DOC-15 an agent that has only /llms.txt and an API key can read a value', async () => {
  const index = (await file('/llms.txt')).text
  // Its one command finds a metric, and the address in it is that of every other tool, as the sentence below it says.
  const [found] = samples(index)
  assert.ok(index.includes(`\`GET ${HERE}/api/v1/agent\` lists the tools`))
  const metric = `e2e_docs_queue_depth_${runId}`
  ok(await remoteWrite(guide, [{ labels: { __name__: metric }, samples: [[Date.now() - 1_000, 7]] }]), 204)
  const ask = (edit) => shell(edit(found.code), { VIZ_KEY: guide })
  await eventually('the metric', async () => JSON.stringify(printed(await ask((s) => s.replace('checkout latency', metric)))).includes(`"${metric}"`), { within: 30_000 })
  const { value } = await eventually('the value', async () => printed(await ask((s) => s.replace('/search_telemetry', '/query').replace(/-d '.*'/, `-d '${JSON.stringify({ expr: metric, instant: true })}'`))).data.items[0], { within: 30_000 })
  assert.equal(value.last ?? value.value, 7)
})

// ───────────────────────── what is printed to be run ─────────────────────────

test('DOC-16 the printed file for Prometheus has it send again all that the page asks a sender to send again', async () => {
  // Prometheus sends again after a 5xx by itself. Another right end: a full buffer is a 503 (ING-F5), and the page says so.
  const full = table(await markdown('/docs/ingest'), 'retries').find(([, why]) => /buffer is full/.test(why))
  if (full?.[0] === '429') assert.match(await sample('/docs/ingest', 'prometheus.yml'), /retry_on_http_429: true/)
})

test('DOC-17 the printed file for the Collector is whole', async () => {
  assert.match(await sample('/docs/ingest', 'OpenTelemetry Collector'), /^receivers:$/m)
})

test('DOC-20 Getting started, as printed: {} answers the first sample, and the query gives 21.5', async () => {
  const [send, query] = samples(await markdown('/docs/getting-started')).filter((s) => s.checked)
  assert.deepEqual(printed(await shell(send.code, { VIZ_KEY: guide })), {})
  const { value } = await eventually('the sample', async () => printed(await shell(query.code, { VIZ_KEY: guide })).data.result[0], { within: 10_000 })
  assert.deepEqual([value.metric, value.value[1]], [{ __name__: 'demo_temperature_celsius', job: 'getting-started' }, '21.5'])
})

test('DOC-21 the lines that read the key into the environment can be pasted together', async () => {
  const [{ code }] = samples(await markdown('/docs/getting-started'))
  const r = await typed([code, 'the-key', 'printenv VIZ_KEY'])
  assert.equal(r.stdout.trim().split('\n').pop(), 'the-key')
})

test('DOC-22 every printed command that uses $VIZ_KEY works with the key Getting started has the reader make, or the text above it names a scope that will do', async () => {
  const refused = []
  for (const page of await pages()) {
    const md = await markdown(page)
    for (const s of samples(md).filter((s) => s.checked && s.code.includes('$VIZ_KEY'))) {
      const { statuses: got, stdout } = await shell(s.code, { VIZ_KEY: guide })
      const above = md.slice(0, md.indexOf(s.code)).split(/\n#{2,4} /).pop()
      if (got.some((x) => x === 401 || x === 403) && !scopes.some((x) => stdout.includes(x) && above.includes(`\`${x}\``))) refused.push(`${page}: ${s.title}`)
    }
  }
  assert.deepEqual(refused, [])
})

test('DOC-23 the range query and the plan answer as printed', async () => {
  const range = printed(await shell(await sample('/docs/query', 'A range query'), { VIZ_KEY: guide }))
  assert.deepEqual([range.status, range.data.resultType], ['success', 'matrix'])
  const plan = printed(await shell(await sample('/docs/query', 'Plan a query'), { VIZ_KEY: guide }))
  assert.equal(plan.status, 'success')
  assert.ok('execution' in plan.data)
})

/** A printed command with the key of a reader who has every scope but `admin`, under a name of this run. */
const asPrinted = async (page, title, edit = (s) => s, vars = {}) => printed(await shell(edit(await sample(page, title)), { VIZ_KEY: everything, ...vars }))

test('DOC-24 the commands for a dashboard work one after the other: made, listed, changed, and a proposal that waits for a person', async () => {
  const id = `demo_room_${runId}`
  // A revision is a hash of the dashboard, and this one has another id: the one of the last answer stands in place of the printed one.
  const run = (title, revision) => asPrinted('/docs/dashboards', title, (s) => s.replaceAll('demo_room', id).replace(/("baseRevision": ")[0-9a-f]{32}/, `$1${revision}`))
  const made = await run('Make a dashboard')
  onCleanup(`the dashboard ${id}`, async () => ok(await http('DELETE', `${CONTROL}/dashboards/${id}`, { key: owner, json: {} }), 200, 404))
  assert.deepEqual([made.number, made.lint], [1, []], JSON.stringify(made).slice(0, 300))
  assert.ok((await run('List dashboards')).items.some((d) => d.id === id))
  const lower = await run('Lower the threshold', made.revision)
  assert.deepEqual([lower.outcome, lower.number], ['applied', 2], JSON.stringify(lower).slice(0, 300))
  const wider = await run('Propose to show six hours', lower.revision)
  assert.deepEqual([wider.outcome, /^p_/.test(wider.proposal?.id)], ['proposed', true], JSON.stringify(wider).slice(0, 300))
  const { revision, spec } = ok(await http('GET', `${CONTROL}/dashboards/${id}`, { key: owner }), 200).json
  assert.deepEqual([revision, spec.panels.now.thresholds[0].above, spec.time.from], [lower.revision, 24, 'now-1h'], 'the proposal changed nothing yet')
})

test('DOC-24b the commands for monitors: one is made, tried on the past, and the dry runs save nothing', async () => {
  const [{ code: send }] = samples(await markdown('/docs/getting-started')).filter((s) => s.checked)
  assert.deepEqual(printed(await shell(send, { VIZ_KEY: guide })), {}, 'the temperature that the page watches')
  const run = (title, edit) => asPrinted('/docs/monitors', title, edit)
  const name = `Room too warm ${runId}`
  const made = await run('Make a monitor', (s) => s.replace('Room too warm', name))
  onCleanup('the monitor', async () => ok(await http('DELETE', `/api/v1/monitors/${made.id}`, { key: everything }), 200, 204, 404))
  assert.match(made.id, /^mon_/)
  const slow = await run('Say when checkout is slow', (s) => s.replace('Checkout is slow', `Checkout is slow ${runId}`))
  onCleanup('the second monitor', async () => ok(await http('DELETE', `/api/v1/monitors/${slow.id}`, { key: everything }), 200, 204, 404))
  assert.match(slow.id, /^mon_/)
  const { value: past } = await eventually('the backtest to see the sample', async () => {
    const answer = await run('When would it have fired in the last hour?')
    return answer.summary.firingCount > 0 && answer
  }, { within: 30_000, every: 3_000 })
  assert.deepEqual([past.intervals.at(-1).state, past.intervals.at(-1).labels.job, typeof past.resolution.note], ['firing', 'getting-started', 'string'])
  const slo = await run('Watch an SLO (dry run)', (s) => s.replace('Checkout answers', `Checkout answers ${runId}`))
  const rules = `groups:\n  - name: docs_${runId}\n    rules:\n      - {alert: Docs${runId}, expr: vector(1) > 2}\n`
  const file = await run('Import the file rules.yml (dry run)', (s) => `printf '%s' '${rules}' > rules.yml\n${s}`)
  assert.deepEqual([slo.dryRun, file.dryRun], [true, true], JSON.stringify([slo, file]).slice(0, 400))
  const saved = (await http('GET', '/api/v1/monitors?filter=all', { key: everything })).text
  assert.deepEqual([name, `Checkout answers ${runId}`, `Docs${runId}`].map((n) => saved.includes(n)), [true, false, false])
})

test('DOC-24c the commands for notifications are taken as they are printed, and as dry runs they change no setting', async () => {
  const settings = async () => [ok(await http('GET', '/api/v1/monitors/notifier', { key: everything }), 200, 404).text, ok(await http('GET', `${CONTROL}/settings/notifications`, { key: owner }), 200).json.version]
  const before = await settings()
  const slack = await asPrinted('/docs/notifications', 'Every alert to a Slack channel (dry run)')
  const two = await asPrinted('/docs/notifications', 'Alerts that page go to a second receiver (dry run)')
  const one = await asPrinted('/docs/notifications', 'Every alert to one address (dry run)', (s) => s, { VIZ_ADMIN_KEY: owner })
  assert.deepEqual([slack.dryRun, slack.receivers.includes('slack'), two.dryRun, two.receivers.includes('on-call'), one.dryRun, one.outcome], [true, true, true, true, true, 'applied'], JSON.stringify([slack, two, one]).slice(0, 500))
  assert.deepEqual(await settings(), before)
})

test('DOC-24d the command for a shorter retention is refused as it is printed, with the list of what it would delete; confirmed, its dry run changes nothing', async () => {
  const stored = async () => ok(await http('GET', `${CONTROL}/settings/retention`, { key: owner }), 200).json
  const before = await stored()
  assert.ok(before.effective.log_days > 14, `this tenant keeps logs for ${before.effective.log_days} days: the command shortens nothing`)
  const run = (edit) => asPrinted('/docs/control', 'Keep logs for 14 days (dry run)', edit, { VIZ_ADMIN_KEY: owner })
  const refused = await run()
  assert.equal(refused.code, 'confirmation-required', JSON.stringify(refused).slice(0, 300))
  assert.ok(refused.shortened.includes('log_days') && refused.detail.includes('14'), refused.detail)
  const taken = await run((s) => s.replace('"dryRun": true', '"confirmShorter": true, "dryRun": true'))
  assert.deepEqual([taken.dryRun, taken.outcome, taken.value.log_days], [true, 'applied', 14], JSON.stringify(taken).slice(0, 300))
  assert.equal((await stored()).version, before.version)
})

test('DOC-25 the command that makes an agent key makes one, and shows it once', async () => {
  const name = `claude-readonly ${runId}`
  const made = printed(await shell((await sample('/docs/keys-and-scopes', 'Make an agent key')).replace('claude-readonly', name), { VIZ_ADMIN_KEY: owner }))
  onCleanup('the printed agent key', async () => ok(await http('DELETE', `${CONTROL}/keys/${made.key.id}`, { key: owner, query: { confirmName: name } }), 200))
  assert.deepEqual([made.key.kind, made.key.scopes], ['agent', ['read', 'dashboards:read', 'monitors:read']])
  assert.match(made.secret, /^viz_/)
  assert.ok(!('secret' in ok(await http('GET', `${CONTROL}/keys/${made.key.id}`, { key: owner }), 200).json))
})

test('DOC-26 a printed command that only tries a change says so in its title', async () => {
  const silent = []
  for (const page of await pages()) for (const s of samples(await markdown(page)).filter((s) => s.checked && /dryRun/.test(s.code) && !/dry run/i.test(s.title))) silent.push(`${page}: ${s.title}`)
  assert.deepEqual(silent, [])
})

test('DOC-27 the commands of the MCP and agents pages answer as printed', async () => {
  const discovery = await shell(await sample('/docs/mcp', 'See the discovery'))
  assert.match(discovery.stdout, /^www-authenticate: Bearer realm="viz", resource_metadata="https:\/\/viz\.example\/\.well-known\/oauth-protected-resource\/mcp", scope="read dashboards:read monitors:read"/im)
  assert.ok(discovery.stdout.includes(`"${HERE}/mcp"`) && discovery.stdout.includes(`"${HERE}/oauth/authorize"`))
  const found = printed(await shell(await sample('/docs/mcp', 'Call a tool over HTTP'), { VIZ_AGENT_KEY: guide }))
  assert.deepEqual([found.tool, found.ok, typeof found.text], ['search_telemetry', true, 'string'])
  const markdownOfApp = await shell(samples(await markdown('/docs/agents')).find((s) => s.checked).code)
  assert.equal(firstDifference(markdownOfApp.stdout.trim(), (await file('/index.md')).text.trim()), null)
})

test('DOC-28 the configuration files are well formed and name this deployment', async () => {
  const config = samples(await markdown('/docs/mcp')).filter((s) => s.lang === 'json').map((s) => JSON.parse(s.code))
  assert.equal(config.length, 5)
  for (const c of config) assert.equal((c.mcpServers ?? c.servers).viz.url, `${HERE}/mcp`)
  // A sample that only adds a processor or a batch size to a Collector's file has no address in it.
  const senders = samples(await markdown('/docs/ingest')).filter((s) => (s.lang === 'yaml' || s.lang === 'alloy') && /(?:url|endpoint)\s*[:=]/.test(s.code)).map((s) => [s.title, /(?:url|endpoint)\s*[:=]\s*"?([^"\s{]+)/.exec(s.code)[1]])
  assert.deepEqual(senders.map(([, url]) => url.replace(HERE, '')), ['/api/v1/write', '/api/v1/write', '', '', '/loki/api/v1/push', '/loki/api/v1/push'])
})

test('DOC-29 the printed TraceQL and LogQL are taken', async () => {
  const [traceql, logql] = ['traceql', 'logql'].map((lang) => async () => samples(await markdown('/docs/query')).find((s) => s.lang === lang).code)
  // The last minute only: a search over an hour in which another suite sent many spans is refused (QRY-F2), and that is not the page's fault.
  const now = Math.floor(Date.now() / 1000)
  ok(await http('GET', '/api/search', { key: guide, query: { q: await traceql(), start: now - 60, end: now } }), 200)
  const line = 'payment provider timed out'
  const record = { timeUnixNano: ns(Date.now() - 2_000), severityNumber: 17, severityText: `ERROR-${runId}`, body: { stringValue: line } }
  ok(await otlp(guide, 'logs', { resourceLogs: [{ resource: { attributes: attrs({ 'service.name': 'checkout' }) }, scopeLogs: [{ logRecords: [record] }] }] }), 200)
  const { value } = await eventually('the line in the printed query', async () => ok(await http('GET', '/loki/api/v1/query', { key: guide, query: { query: await logql() } }), 200).json.data.result.find((r) => r.metric.severity_text === `ERROR-${runId}`), { within: 30_000 })
  assert.equal(value.value[1], '1')
})

// ───────────────────────── tables ─────────────────────────

/** Every route of the Reference's tables: `{ method, path, scopes }`, of which any one scope is enough; null where no key is needed. */
const listedRoutes = async () => {
  const md = await markdown('/docs/reference')
  // "any", "any; each tool has its own", "the tool's" and "the prompt's": every key gets as far as the tool, whose scopes come after that.
  const some = (cell) => (/^any\b|^the (tool|prompt)'s$/.test(cell) ? scopes : cell === 'no key' ? null : codes(cell))
  return ['ingest', 'metrics', 'logs', 'traces', 'control', 'monitors', 'agent', 'mcp'].flatMap((id) =>
    table(md, id).flatMap(([path, methods, , need]) => methods.split(', ').map((method) => ({ method, path: codes(path)[0], scopes: some(need) }))),
  )
}
/** Asks for a listed route with ids nothing has, as a dry run where it would write. */
const knock = ({ method, path }, key) =>
  http(method, path.replace('{id}', 'mon_0123456789abcdef').replace('{number}', '999999').replace(/\{\w+\}/g, `nope_${runId}`), {
    key,
    ...(path.endsWith('/resources/read') ? { query: { uri: 'viz://catalog/panels' } } : {}),
    ...(method === 'GET' ? {} : { json: { dryRun: true }, query: path.startsWith('/api/v1/monitors') ? { dryRun: 'true' } : {} }),
  })

test('DOC-30 each scope opens exactly the routes the Reference lists for it', async () => {
  const keys = Object.fromEntries(await Promise.all(scopes.map(async (s) => [s, (await mint([s], { name: `docs only ${s} ${runId}` })).key])))
  const routes = (await listedRoutes()).filter((r) => r.scopes)
  assert.ok(routes.length >= 100, `${routes.length} routes`)
  const wrong = await each(routes.flatMap((r) => scopes.map((s) => [r, s])), async ([r, s]) => {
    const { status } = await knock(r, keys[s])
    if (status === 404 && !r.path.includes('{')) return null // there is no such path: DOC-31
    const opens = status !== 401 && status !== 403
    return opens === r.scopes.includes(s) ? null : `${r.method} ${r.path} with ${s}: ${status}`
  })
  assert.deepEqual(wrong.filter(Boolean), [])
})

test('DOC-31 every path the Reference lists exists', async () => {
  // With an id that nothing has, 404 is the right answer; then only the gateway's own 404 says that the path is unknown.
  const missing = await each(await listedRoutes(), async (r) => {
    const res = await knock(r, everything)
    return res.headers.get('x-viz-route') === 'gateway' || (res.status === 404 && !r.path.includes('{')) ? `${r.method} ${r.path}` : null
  })
  assert.deepEqual(missing.filter(Boolean), [])
})

test('DOC-32 the limits of one item printed on Send data hold: stored at the value, refused past it', async () => {
  const row = Object.fromEntries(table(await markdown('/docs/ingest'), 'limits').map(([, value, field = '']) => [codes(field)[0], value]))
  const now = Date.now()
  const x = (n) => 'x'.repeat(n)
  const many = (n) => attrs(Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'v'])))
  const nested = (n) => (n ? { arrayValue: { values: [nested(n - 1)] } } : { stringValue: 'v' })
  const whole = (res) => !ok(res, 200, 400).json.partialSuccess && res.status === 200
  const sampleOf = async (labels, t = now) => (await remoteWrite(guide, [{ labels: { __name__: 'e2e_docs_limit', run: runId, ...labels }, samples: [[t, 1]] }])).status === 204
  const spanOf = async (more, t = now) => {
    const span = { traceId: hexId(16), spanId: hexId(8), name: 'limit', kind: 1, startTimeUnixNano: ns(t), endTimeUnixNano: ns(t + 1), ...more }
    return whole(await otlp(guide, 'traces', { resourceSpans: [{ resource: { attributes: attrs({ 'service.name': `docs-${runId}` }) }, scopeSpans: [{ spans: [span] }] }] }))
  }
  const recordOf = async (more, t = now) => {
    const record = { timeUnixNano: ns(t), body: { stringValue: 'limit' }, ...more }
    return whole(await otlp(guide, 'logs', { resourceLogs: [{ resource: { attributes: attrs({ 'service.name': `docs-${runId}` }) }, scopeLogs: [{ logRecords: [record] }] }] }))
  }
  const attribute = (key, value = { stringValue: 'v' }) => ({ attributes: [{ key, value }] })
  const MINUTE = 60_000 // the clocks and the way there: a time is tried a minute inside and a minute outside
  const tried = [
    ['maxLabelsPerSeries', (n) => sampleOf(Object.fromEntries(Array.from({ length: n - 2 }, (_, i) => [`l${i}`, 'v'])))], // and __name__ and run
    ['maxLabelNameBytes', (n) => sampleOf({ [x(n)]: 'v' })],
    ['maxLabelValueBytes', (n) => sampleOf({ v: x(n) })],
    ['acceptBackMs', (n) => sampleOf({ at: 'back' }, now - n), MINUTE],
    ['acceptAheadMs', (n) => sampleOf({ at: 'ahead' }, now + n), MINUTE],
    ['spanAcceptBackMs', (n) => spanOf({}, now - n), MINUTE],
    ['spanAcceptAheadMs', (n) => spanOf({}, now + n), MINUTE],
    ['logAcceptBackMs', (n) => recordOf({}, now - n), MINUTE],
    ['logAcceptAheadMs', (n) => recordOf({}, now + n), MINUTE],
    ['maxAttrs', (n) => spanOf({ attributes: many(n) })],
    ['maxAttrs', (n) => recordOf({ attributes: many(n) })],
    ['maxKeyBytes', (n) => spanOf(attribute(x(n)))],
    ['maxKeyBytes', (n) => recordOf(attribute(x(n)))],
    ['maxValueBytes', (n) => spanOf(attribute('k', { stringValue: x(n) }))], // of a log record: ING-42
    ['maxDepth', (n) => spanOf(attribute('k', nested(n)))],
    ['maxDepth', (n) => recordOf(attribute('k', nested(n)))],
  ]
  const wrong = await each(tried, async ([field, stored, slack = 0]) => {
    const limit = amount(row[field])
    const [at, past] = await Promise.all([stored(limit - slack), stored(limit + (slack || 1))])
    return at && !past ? null : `${field} ${limit}: ${at ? 'stored' : 'refused'} at it, ${past ? 'stored' : 'refused'} past it`
  })
  assert.deepEqual(wrong.filter(Boolean), [])
})

test('DOC-33 a limit that a refusal names is on the page of the limits', async () => {
  const rows = table(await markdown('/docs/ingest'), 'limits').map(([what, value]) => `${what}: ${value}`)
  const at = ns(Date.now())
  const push = (stream, line) => lokiPush(guide, [{ stream, values: [[at, line]] }])
  const span = (more) => otlp(guide, 'traces', { resourceSpans: [{ resource: {}, scopeSpans: [{ spans: [{ traceId: hexId(16), spanId: hexId(8), name: 'limit', kind: 1, startTimeUnixNano: at, endTimeUnixNano: at, ...more }] }] }] })
  const met = [
    [await push({ run: runId }, 'x'.repeat(257 * 1024)), /log line over 256 KiB/, /line.*256 KiB/i],
    [await push(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`l${i}`, 'v'])), 'x'), /stream with more than 32 labels/, /stream.*32/i],
    [await span({ events: Array.from({ length: 129 }, () => ({ name: 'e', timeUnixNano: at })) }), /more than 128 events/, /events.*128/i],
    [await span({ attributes: attrs(Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, 'v'.repeat(60 * 1024)]))) }), /span over 256 KiB/, /span.*256 KiB/i],
    [await span({ name: 'n'.repeat(9_000) }), /span name.* over 8,192 bytes/, /name.*8 KiB/i],
  ]
  for (const [res, said] of met) assert.match(res.text, said)
  assert.deepEqual(met.filter(([, , row]) => !rows.some((r) => row.test(r))).map(([, said]) => String(said)), [])
})

// The next three have two right ends: the deployment does what the page says, or the page stops saying it.
const says = async (page, sentence) => (await markdown(page)).includes(sentence)

test('DOC-34 a setting that is left out of a PUT returns to its default, as the page says', async () => {
  const answers = await each(['general', 'retention', 'limits'], async (section) => [section, (await http('PUT', `${CONTROL}/settings/${section}`, { key: owner, json: { value: {}, confirmShorter: true, dryRun: true } })).status])
  assert.equal(answers[0][1], 200)
  if (await says('/docs/control', 'a field left out returns to its default')) assert.deepEqual(answers, [['general', 200], ['retention', 200], ['limits', 200]])
})

test('DOC-35 a request never names the tenant: a tenant header is ignored, as the page says, and viz\'s own APIs refuse a parameter', async () => {
  const query = { tenant: 'someone-else' }
  assert.deepEqual([(await http('GET', `${CONTROL}/whoami`, { key: owner, query })).status, (await http('GET', AGENT, { key: everything, query })).status], [400, 400])
  const sentence = "If a tool sends a tenant header, such as Loki's `X-Scope-OrgID`, viz ignores it."
  assert.ok(await says('/docs', sentence), 'the page says it in other words now: hold those here')
  const headers = { 'X-Scope-OrgID': 'someone-else' }
  const mine = ok(await http('GET', `${CONTROL}/whoami`, { key: owner }), 200).json.tenant
  assert.equal(ok(await http('GET', `${CONTROL}/whoami`, { key: owner, headers }), 200).json.tenant, mine)
  for (const [path, query_] of [['/api/v1/query', { query: '1' }], ['/loki/api/v1/labels'], ['/api/search', { limit: 1 }], ['/api/v1/monitors'], [AGENT]]) {
    const [without, with_] = [await http('GET', path, { key: everything, query: query_ }), await http('GET', path, { key: everything, query: query_, headers })]
    assert.deepEqual([path, without.status, with_.status], [path, 200, 200])
  }
})

test('DOC-36 every answer of the query API that the page says tells what it read does so', async () => {
  const { key: blind } = await mint(['write'], { name: `docs blind ${runId}` })
  const without = []
  for (const [what, key, query] of [['200', guide, '1'], ['400', guide, 'sum('], ['422', guide, 'info(up)'], ['403', blind, '1'], ['401', undefined, '1']]) {
    const res = ok(await http('GET', '/api/v1/query', { key, query: { query } }), Number(what))
    if (!res.headers.has('x-viz-files-read')) without.push(what)
  }
  const every = await says('/docs/query', 'Every answer, errors included, carries headers named')
  assert.deepEqual(without.filter((what) => every || !['401', '403'].includes(what)), [])
})

test('DOC-37 the MCP server offers as many tools, resources and prompts as its page says, and holds to the printed bounds', async () => {
  const md = await markdown('/docs/mcp')
  const count = { one: 1, two: 2, three: 3, four: 4, five: 5 }
  const said = /It offers (\w+) tools, (\w+) resources, (\w+) resource template and (\w+) prompts/.exec(md).slice(1).map((n) => count[n] ?? Number(n))
  const index = ok(await http('GET', AGENT, { key: everything }), 200).json
  assert.deepEqual([index.tools, index.resources, index.resourceTemplates, index.prompts].map((l) => l.length), said)
  // The section has the limits and, under them, the error codes, whose third column says in words what to do.
  const limit = Object.fromEntries(table(md, 'limits').filter(([, , field]) => /^`\w+`$/.test(field ?? '')).map(([, value, field]) => [codes(field)[0], amount(value)]))
  const points = (n) => ask('POST', `${AGENT}/tools/query`, { key: everything, json: { expr: 'vector(1)', from: 1_700_000_000, to: 1_700_000_000 + (n - 1) * 10, step: 10 } })
  assert.equal((await points(limit.maxPoints)).json.ok, true)
  const past = await points(limit.maxPoints + 1)
  assert.equal(past.json.ok, false)
  assert.match(past.text, /11,?000/)
})

test('DOC-38 what the page says of a request refused in part is what happens', async () => {
  const stream = { service_name: `docs-part-${runId}` }
  const at = Date.now() - 1_000
  ok(await lokiPush(guide, [{ stream, values: [[ns(at), 'good'], [ns(at + 1), 'x'.repeat(257 * 1024)]] }]), 400)
  const { value } = await eventually('the good line', async () => ok(await http('GET', '/loki/api/v1/query_range', { key: guide, query: { query: `{service_name="${stream.service_name}"}` } }), 200).json.data.result[0], { within: 30_000 })
  assert.deepEqual(value.values.map(([, line]) => line), ['good'])
  assert.ok(!(await markdown('/docs/ingest')).includes('A refused request stores nothing'), 'the page says that nothing was stored')
})

test('DOC-39 the page says how an OpenTelemetry metric is renamed, so that its sender can find it', async () => {
  const resource = { attributes: attrs({ 'service.name': 'pay', 'service.namespace': `docs-${runId}`, 'cloud.region': 'eu' }) }
  const metric = { name: 'e2e.docs.load', unit: '1', gauge: { dataPoints: [{ asDouble: 0.5, timeUnixNano: ns(Date.now()) }] } }
  ok(await otlp(guide, 'metrics', { resourceMetrics: [{ resource, scopeMetrics: [{ metrics: [metric] }] }] }), 200)
  const { value } = await eventually('the metric', async () => ok(await http('GET', '/api/v1/query', { key: guide, query: { query: `{job="docs-${runId}/pay"}` } }), 200).json.data.result[0], { within: 30_000 })
  assert.deepEqual(value.metric, { __name__: 'e2e_docs_load_ratio', job: `docs-${runId}/pay`, cloud_region: 'eu' })
  const page = await markdown('/docs/ingest')
  assert.deepEqual(['underscore', '_ratio', 'service.namespace'].filter((told) => !page.includes(told)), [], 'not on the page')
  // The query it gives to someone who does not see a metric.
  const names = /`(count by \(__name__\) [^`]+)`/.exec(page)[1].replace('checkout', `docs-${runId}/pay`)
  assert.deepEqual(ok(await http('GET', '/api/v1/query', { key: guide, query: { query: names } }), 200).json.data.result.map((s) => s.metric.__name__), ['e2e_docs_load_ratio'])
})

/** The query that a page prints under this title, for one service in place of "checkout". */
const queryOf = async (page, title, service) => samples(await markdown(page)).find((s) => s.title === title).code.replaceAll('checkout', service)

test('DOC-39b an OpenTelemetry log record is found with the queries the pages print', async () => {
  const service = `docs-${runId}`
  const resource = { attributes: attrs({ 'service.name': service, 'service.namespace': 'shop', 'host.name': 'h1' }) }
  const record = { timeUnixNano: ns(Date.now()), severityNumber: 17, severityText: 'ERROR', body: { stringValue: 'payment timed out' }, attributes: attrs({ 'http.route': '/pay' }) }
  ok(await otlp(guide, 'logs', { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [record] }] }] }), 200)
  const errors = await queryOf('/docs/ingest', 'Errors of a service', service)
  const { value: streams } = await eventually('the record', async () => {
    const { result } = ok(await http('GET', '/loki/api/v1/query_range', { key: guide, query: { query: errors, start: ns(Date.now() - 300_000), end: ns(Date.now() + 1_000) } }), 200).json.data
    return result.length ? result : null
  }, { within: 30_000 })
  assert.deepEqual(streams.flatMap((s) => s.values.map((v) => v[1])), ['payment timed out'])
  assert.equal(streams[0].stream.service_namespace, 'shop')
  const byLevel = await queryOf('/docs/query', 'LogQL', service)
  assert.deepEqual(ok(await http('GET', '/loki/api/v1/query', { key: guide, query: { query: byLevel } }), 200).json.data.result.map((s) => s.metric), [{ severity_text: 'ERROR' }])
})

test('DOC-39c the printed queries for latency and errors answer what an SDK sends by default', async () => {
  const service = `docs-sdk-${runId}`, now = Date.now()
  const point = (ago, n, code) => ({
    attributes: attrs({ 'http.route': '/pay', 'http.response.status_code': code }), startTimeUnixNano: ns(now - 300_000), timeUnixNano: ns(now - ago),
    count: String(n), sum: n * 0.2, bucketCounts: [String(n / 2), String(n / 2), '0'], explicitBounds: [0.1, 0.5],
  })
  const metric = { name: 'http.server.request.duration', unit: 's', histogram: { aggregationTemporality: 2, dataPoints: [point(90_000, 100, 200), point(2_000, 200, 200), point(90_000, 10, 503), point(2_000, 40, 503)] } }
  ok(await otlp(guide, 'metrics', { resourceMetrics: [{ resource: { attributes: attrs({ 'service.name': service }) }, scopeMetrics: [{ metrics: [metric] }] }] }), 200)
  for (const title of ['95 of 100 requests are faster than this, by route', 'Errors a second by route']) {
    const query = await queryOf('/docs/from-an-application', title, service)
    const { value } = await eventually(title, async () => ok(await http('GET', '/api/v1/query', { key: guide, query: { query } }), 200).json.data.result[0], { within: 30_000 })
    assert.deepEqual(value.metric, { http_route: '/pay' }, title)
    assert.ok(Number(value.value[1]) > 0, `${title}: ${value.value[1]}`)
  }
})

// ───────────────────────── errors ─────────────────────────

/** `{ code: [statuses] }` of the tables of a section, of the errors page if no other is named. */
const statuses = async (id, page = '/docs/errors-and-limits') => Object.fromEntries(table(await markdown(page), id).map(([code, status]) => [codes(code)[0], (status.match(/\b\d{3}\b/g) ?? []).map(Number)]))

test('DOC-40 each control plane code that can be brought about has the printed status, and says what to change', async () => {
  const at = `${CONTROL}/dashboards/${DASHBOARD}`
  const { revision } = ok(await http('GET', at, { key: owner }), 200).json
  const ops = [{ op: 'replace', path: '/panels/p_latency/title', value: 'Other' }]
  const agent = (await mint(['dashboards:write', 'dashboards:apply'], { kind: 'agent', name: `docs agent ${runId}` })).key
  const proposal = async () => ok(await http('POST', `${at}/proposals`, { key: agent, json: { baseRevision: revision, message: 'm', changes: [{ name: 'a', reason: 'b', ops }] } }), 201, 202).json.proposal.id
  const [open, closed] = [await proposal(), await proposal()]
  ok(await http('POST', `${CONTROL}/proposals/${closed}/decline`, { key: agent, json: { reason: 'x' } }), 200)
  onCleanup('the open proposal', () => http('POST', `${CONTROL}/proposals/${open}/decline`, { key: agent, json: { reason: 'done' } }))
  const JSON_TYPE = { 'Content-Type': 'application/json' }
  const o = { key: owner }
  const brought = [
    ['unauthenticated', 'GET', '/keys', {}],
    ['missing-scope', 'GET', '/keys', { key: guide }],
    ['not-found', 'GET', '/keys/k_nope', o],
    ['method-not-allowed', 'PUT', '/keys', { ...o, json: {} }],
    ['tenant-not-accepted', 'GET', '/keys', { ...o, query: { tenant: 'x' } }],
    ['bad-json', 'POST', '/keys', { ...o, body: '{', headers: JSON_TYPE }],
    ['not-json', 'POST', '/keys', { ...o, body: '{}', headers: { 'Content-Type': 'text/plain' } }],
    ['body-too-large', 'POST', '/dashboards', { ...o, json: { spec: 'x'.repeat(5e6) } }],
    ['invalid', 'POST', '/keys', { ...o, json: { name: 'x', scopes: ['nope'], dryRun: true } }],
    ['name-taken', 'POST', '/keys', { ...o, json: { name: `docs guide ${runId}`, scopes: ['read'], dryRun: true } }],
    ['bad-cursor', 'GET', '/audit', { ...o, query: { cursor: 'nope' } }],
    ['bad-limit', 'GET', '/audit', { ...o, query: { limit: 0 } }],
    ['bad-time', 'GET', '/audit', { ...o, query: { since: 'nope' } }],
    ['bad-status', 'GET', '/proposals', { ...o, query: { status: 'nope' } }],
    ['bad-view', 'GET', `/dashboards/${DASHBOARD}`, { ...o, query: { view: 'nope' } }],
    ['confirmation-required', 'PUT', '/settings/retention', { ...o, json: { value: { metric_samples_days: 1 }, dryRun: true } }],
    ['stale-version', 'PUT', '/settings/general', { ...o, json: { value: {}, version: 999_999, dryRun: true } }],
    ['base-required', 'PATCH', `/dashboards/${DASHBOARD}`, { ...o, json: { ops, dryRun: true } }],
    ['bad-if-match', 'PATCH', `/dashboards/${DASHBOARD}`, { ...o, json: { ops, dryRun: true }, headers: { 'If-Match': '*' } }],
    ['base-mismatch', 'PATCH', `/dashboards/${DASHBOARD}`, { ...o, json: { ops, baseRevision: revision, dryRun: true }, headers: { 'If-Match': `"${OLD_REVISION}"` } }],
    ['stale-revision', 'PATCH', `/dashboards/${DASHBOARD}`, { ...o, json: { ops, baseRevision: OLD_REVISION, dryRun: true } }],
    ['dashboard-exists', 'POST', '/dashboards', { ...o, json: { spec: SPEC, dryRun: true } }],
    ['invalid-dashboard', 'POST', '/dashboards', { ...o, json: { spec: {}, dryRun: true } }],
    ['not-deleted', 'POST', `/dashboards/${DASHBOARD}/restore`, { ...o, json: {} }],
    ['self-apply', 'POST', `/proposals/${open}/apply`, { key: agent, json: { dryRun: true } }],
  ]
  const listed = await statuses('control-codes')
  for (const [code, method, path, options] of brought) {
    const res = await http(method, CONTROL + path, options)
    assert.equal(res.json?.code, code, `${method} ${path}: ${res.text.slice(0, 200)}`)
    assert.ok(listed[code].includes(res.status), `${code}: ${res.status}, printed ${listed[code]}`)
    assert.match(res.headers.get('content-type'), /^application\/problem\+json/)
    for (const member of ['type', 'title', 'status', 'detail', 'fix']) assert.ok(res.json[member], `${code} has ${member}`)
    assert.equal(res.json.status, res.status, code)
  }
  const late = await http('POST', `${CONTROL}/proposals/${closed}/apply`, { ...o, json: {} }) // its `status`: CTL-58
  assert.deepEqual([late.json.code, listed['proposal-closed'].includes(late.status)], ['proposal-closed', true])
})

test('DOC-41 each agent API code that can be brought about has the printed status and a fix', async () => {
  const call = (tool, options) => ['POST', `${AGENT}/tools/${tool}`, options]
  const k = { key: everything }
  const brought = [
    ['unauthenticated', 'GET', AGENT, {}],
    ['missing-scope', ...call('list_monitors', { key: guide, json: {} })],
    ['tenant-not-accepted', 'GET', AGENT, { ...k, query: { tenant: 'x' } }],
    ['method-not-allowed', 'GET', `${AGENT}/tools/query`, k],
    ['bad-json', ...call('query', { ...k, body: '{', headers: { 'Content-Type': 'application/json' } })],
    ['not-json', ...call('query', { ...k, body: '{}', headers: { 'Content-Type': 'text/plain' } })],
    ['invalid-arguments', ...call('query', { ...k, json: { expr: 1 } })],
    ['unknown-tool', ...call('nope', { ...k, json: {} })],
    ['unknown-metric', ...call('describe_metric', { ...k, json: { name: `nope_${runId}` } })],
    ['not-found', ...call('get_dashboard', { ...k, json: { id: `nope_${runId}` } })],
    ['unknown-panel', ...call('read_dashboard', { ...k, json: { id: DASHBOARD, panels: ['nope'] } })],
    ['invalid-dashboard', ...call('propose_dashboard_change', { ...k, json: { spec: {}, message: 'm' } })],
    ['not-available-yet', ...call('search_telemetry', { ...k, json: { q: 'x', signal: 'logs' } })],
  ]
  const listed = await statuses('mcp-codes')
  for (const [code, method, path, options] of brought) {
    const res = await http(method, path, options)
    const error = res.json?.error ?? res.json
    assert.equal(error?.code, code, `${method} ${path}: ${res.text.slice(0, 200)}`)
    assert.ok(listed[code]?.includes(res.status), `${code}: ${res.status}, printed ${listed[code]}`)
    assert.ok(error.fix, code)
  }
})

test('DOC-42 each query error type that can be brought about has the printed status', async () => {
  const { key: blind } = await mint(['write'], { name: `docs no read ${runId}` })
  const listed = await statuses('query-codes')
  for (const [type, method, options] of [
    ['bad_data', 'GET', { key: guide, query: { query: 'sum(' } }],
    ['unsupported', 'GET', { key: guide, query: { query: 'info(up)' } }],
    ['timeout', 'GET', { key: guide, query: { query: 'up', timeout: '1ms' } }],
    ['forbidden', 'GET', { key: blind, query: { query: '1' } }],
    ['unauthorized', 'GET', { query: { query: '1' } }],
    ['method_not_allowed', 'DELETE', { key: guide }],
  ]) {
    const res = await http(method, '/api/v1/query', options)
    assert.deepEqual([res.json.status, res.json.errorType], ['error', type], res.text.slice(0, 200))
    assert.ok(listed[type].includes(res.status), `${type}: ${res.status}, printed ${listed[type]}`)
  }
})

test('DOC-43 each API answers an error in the form the errors page gives it', async () => {
  const problem = (r) => assert.deepEqual(['type', 'title', 'status', 'code', 'detail', 'fix'].filter((m) => !(m in r.json)), [])
  const text = (r) => assert.deepEqual([r.type, r.json], ['text/plain', null])
  const forms = {
    '`/api/v1/control/…`, `/api/v1/agent/…`': [['GET', `${CONTROL}/keys`, {}, problem], ['GET', AGENT, {}, problem]],
    '`/api/v1/monitors/…`': [['GET', '/api/v1/monitors', { key: guide }, (r) => assert.deepEqual([typeof r.json.error.code, typeof r.json.error.message], ['string', 'string'])]],
    '`/api/v1/query` and the rest of the Prometheus API': [['GET', '/api/v1/query', { key: guide }, (r) => assert.deepEqual([r.json.status, typeof r.json.errorType, typeof r.json.error], ['error', 'string', 'string'])]],
    '`/loki/…`, `/api/search…`, `/api/traces/…`, `/api/v1/write`': [['GET', '/loki/api/v1/query_range', { key: guide, query: { query: '{' } }, text], ['GET', '/api/search', { key: guide, query: { q: '{' } }, text], ['GET', '/api/traces/x', { key: guide }, text], ['POST', '/api/v1/write', { key: guide, body: 'x' }, text], ['POST', '/loki/api/v1/push', { key: guide, body: 'x', headers: { 'Content-Type': 'application/json' } }, text]],
    '`/v1/metrics`, `/v1/logs`, `/v1/traces`': [['POST', '/v1/metrics', { key: guide, body: '{', headers: { 'Content-Type': 'application/json' } }, (r) => assert.equal(typeof r.json.message, 'string')]],
    '`/mcp`': [['POST', '/mcp', { key: everything, body: '{}', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }, (r) => assert.deepEqual([r.json.jsonrpc, typeof r.json.error.message], ['2.0', 'string'])]],
    'Any other': [['GET', '/no/such/path', {}, (r) => assert.ok(r.status === 404 && r.json.entrypoints)]],
  }
  assert.deepEqual(table(await markdown('/docs/errors-and-limits'), 'shape').map(([api]) => api), Object.keys(forms), 'the APIs on the page')
  for (const [api, asked] of Object.entries(forms)) for (const [method, path, options, form] of asked) {
    const res = await ask(method, path, options)
    assert.ok(res.status >= 400, `${api}: ${res.status}`)
    try { form(res) } catch (e) { throw new Error(`${api}: ${e.message}`) }
  }
})

test('DOC-44 the errors page has the form and the codes of the monitors API too', async () => {
  const res = ok(await http('GET', '/api/v1/monitors', { key: guide }), 403)
  const page = await markdown('/docs/errors-and-limits')
  assert.ok(table(page, 'shape').some(([api]) => /monitors/i.test(api)), 'the form')
  assert.ok(page.includes(`| \`${res.json.error?.code ?? res.json.code}\` |`), 'the code')
})

test('DOC-45 the address an error gives as its type leads to a page about it', async () => {
  const { json } = await ask('GET', `${CONTROL}/keys`)
  let to = new URL(json.type)
  let res = await get(to.pathname, { accept: 'text/html' })
  if (res.header('location')) {
    to = new URL(res.header('location'), HERE)
    res = await get(to.pathname, { accept: 'text/html' })
  }
  assert.equal(res.status, 200)
  assert.ok(res.text.includes(json.code), json.code)
  assert.ok(!to.hash || idsOf(res.text).includes(to.hash.slice(1)), `the page has the place ${to.hash}`)
})

test('DOC-46 the words of the errors a sender or a reader meets first are in the documentation', async () => {
  const everyPage = (await Promise.all((await pages()).map(markdown))).join('\n')
  const at = Date.now()
  const { key: reader } = await mint(['read'], { name: `docs reader ${runId}` })
  const met = {
    'accept window': await remoteWrite(guide, [{ labels: { __name__: 'e2e_docs_old', run: runId }, samples: [[at - 2 * 3_600_000, 1]] }]),
    'lacks the': await remoteWrite(reader, [{ labels: { __name__: 'e2e_docs_old', run: runId }, samples: [[at, 1]] }]),
    'invalid API key': await http('GET', '/api/v1/query', { key: `viz_${'a'.repeat(16)}_${'b'.repeat(40)}`, query: { query: '1' } }),
    'maximum resolution': await http('GET', '/api/v1/query_range', { key: guide, query: { query: '1', start: 0, end: 86_400, step: 1 } }),
    'without labels': await lokiPush(guide, [{ stream: {}, values: [[ns(at), 'x']] }]),
  }
  for (const [said, res] of Object.entries(met)) assert.ok(res.text.includes(said), `${res.status} ${res.text.slice(0, 160)}`)
  assert.deepEqual(Object.keys(met).filter((said) => !everyPage.includes(said)), [])
})

test('DOC-47 the MCP page lists every code a tool answers with', async () => {
  const gone = `docs_gone_${runId}`
  ok(await http('POST', `${CONTROL}/dashboards`, { key: owner, json: { spec: { ...SPEC, metadata: { ...SPEC.metadata, id: gone } } } }), 201)
  ok(await http('DELETE', `${CONTROL}/dashboards/${gone}`, { key: owner, json: {} }), 200)
  const { revision } = ok(await http('GET', `${CONTROL}/dashboards/${DASHBOARD}`, { key: owner }), 200).json
  const change = (base_revision, value) => ({ id: DASHBOARD, base_revision, message: 'm', ops: [{ op: 'replace', path: '/panels/p_latency/title', value }] })
  const listed = await statuses('limits', '/docs/mcp')
  const missing = []
  for (const [tool, json] of [
    ['propose_dashboard_change', change(OLD_REVISION, 'Other')], // the dashboard has moved on
    ['propose_dashboard_change', change(revision, SPEC.panels.p_latency.title)], // changes nothing
    ['get_dashboard', { id: gone }],
  ]) {
    const { status, json: { error } } = await http('POST', `${AGENT}/tools/${tool}`, { key: everything, json })
    if (!listed[error.code]?.includes(status)) missing.push(`${error.code} ${status}`)
  }
  assert.deepEqual(missing, [])
})

// ───────────────────────── OpenAPI ─────────────────────────

const at = (doc, x) => (x?.$ref ? x.$ref.slice(2).split('/').reduce((o, k) => o?.[k.replaceAll('~1', '/').replaceAll('~0', '~')], doc) : x)
const operations = async () => Object.entries((await file('/openapi.json')).json.paths).flatMap(([path, item]) => Object.entries(item).filter(([m]) => /^(get|post|put|patch|delete)$/.test(m)).map(([m, op]) => ({ method: m.toUpperCase(), path, op, item })))

test('DOC-50 /openapi.json is OpenAPI 3.1 whose references resolve and whose operations are told apart', async () => {
  const doc = (await file('/openapi.json')).json
  assert.match(doc.openapi, /^3\.1\./)
  const lost = [...JSON.stringify(doc).matchAll(/"\$ref":"(#\/[^"]+)"/g)].map((m) => m[1]).filter((ref) => at(doc, { $ref: ref }) === undefined)
  assert.deepEqual(lost, [])
  const all = await operations()
  assert.ok(all.length >= 100, `${all.length} operations`)
  const ids = all.map(({ op }) => op.operationId).filter(Boolean)
  assert.equal(new Set(ids).size, ids.length, 'every operationId once')
  for (const { method, path, op, item } of all) {
    const declared = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => at(doc, p)).filter((p) => p.in === 'path').map((p) => p.name).sort()
    assert.deepEqual(declared, [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), `${method} ${path}`)
    assert.ok(Object.keys(op.responses).some((s) => /^2/.test(s)), `${method} ${path}`)
  }
})

test('DOC-51 the Reference and /openapi.json list the same routes', async () => {
  const listed = [...(await listedRoutes()).map((r) => `${r.method} ${r.path}`), 'GET /healthz'].sort()
  const described = (await operations()).map((o) => `${o.method} ${o.path}`).sort()
  assert.deepEqual({ page: listed.filter((r) => !described.includes(r)), document: described.filter((r) => !listed.includes(r)) }, { page: [], document: [] })
  assert.equal(listed.length, described.length, 'each once')
})

test('DOC-52 every operation has a name for a generated client, a group, and no reference to viz’s own records', async () => {
  const all = await operations()
  const text = (await file('/openapi.json')).text
  assert.deepEqual({ unnamed: all.filter(({ op }) => !op.operationId).length, ungrouped: all.filter(({ op }) => !op.tags?.length).length, internal: (text.match(/\bD\d{2,3}\b|README|DESIGN\.md|DECISIONS/g) ?? []).length }, { unnamed: 0, ungrouped: 0, internal: 0 })
})

test('DOC-53 the APIs without a suite for it answer as /openapi.json describes: data in, monitors, agent, MCP, the sign-in and health', async () => {
  // The query APIs: QRY-43. The control plane: CTL-07.
  const key = everything
  const now = Date.now()
  const body = { resourceLogs: [{ resource: { attributes: attrs({ 'service.name': 'docs' }) }, scopeLogs: [{ logRecords: [{ timeUnixNano: ns(now), body: { stringValue: 'described' } }, { timeUnixNano: ns(now - 30 * 86_400_000), body: { stringValue: 'too old' } }] }] }] }
  const rpc = (method, params) => ({ key, headers: { Accept: 'application/json, text/event-stream' }, json: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })
  const text = { 'Content-Type': 'text/plain' }
  const asked = [
    ['POST', '/v1/logs', 200, { key: guide, json: body }], // one record is refused: a partial success
    ['POST', '/v1/logs', 400, { key: guide, body: '{', headers: { 'Content-Type': 'application/json' } }],
    ['POST', '/v1/metrics', 415, { key: guide, body: 'x', headers: text }],
    ['POST', '/loki/api/v1/push', 204, { key: guide, json: { streams: [{ stream: { app: 'docs' }, values: [[ns(now), 'described']] }] } }],
    ['POST', '/loki/api/v1/push', 401, { key: UNKNOWN_KEY, json: { streams: [] } }],
    ['GET', '/api/v1/rules', 200, { key }],
    ['GET', '/api/v1/alerts', 200, { key }],
    ['GET', '/api/v1/alerts', 403, { key: guide }],
    ['GET', '/api/v1/monitors', 200, { key }],
    ['GET', '/api/v1/monitors/detectors', 200, { key }],
    ['GET', '/api/v1/monitors/groups', 200, { key }],
    ['GET', '/api/v1/monitors/notifier', 200, { key }],
    ['GET', '/api/v1/monitors/silences', 200, { key }],
    ['GET', `/api/v1/monitors/nope_${runId}`, 404, { key }],
    ['GET', AGENT, 200, { key }],
    ['GET', AGENT, 401, {}],
    ['GET', `${AGENT}/tools`, 200, { key }],
    ['GET', `${AGENT}/resources`, 200, { key }],
    ['GET', `${AGENT}/resources/read`, 200, { key, query: { uri: 'viz://catalog/panels' } }],
    ['GET', `${AGENT}/prompts`, 200, { key }],
    ['POST', `${AGENT}/prompts/investigate-service`, 200, { key, json: { service: 'checkout' } }],
    ['POST', `${AGENT}/tools/query`, 200, { key, json: { expr: 'vector(1)' } }],
    ['POST', `${AGENT}/tools/query`, 400, { key, json: { expr: 'sum(' } }],
    ['POST', `${AGENT}/tools/query`, 403, { key: (await mint(['write'], { name: `docs write ${runId}` })).key, json: { expr: '1' } }],
    ['POST', `${AGENT}/tools/nope`, 404, { key, json: {} }],
    ['POST', '/mcp', 200, rpc('ping')],
    ['POST', '/mcp', 200, rpc('tools/list')],
    ['POST', '/mcp', 401, { ...rpc('ping'), key: undefined }],
    ['GET', '/.well-known/oauth-protected-resource/mcp', 200, {}],
    ['GET', '/.well-known/oauth-authorization-server', 200, {}],
    ['POST', '/oauth/register', 400, { json: { redirect_uris: [] } }],
    ['GET', '/oauth/authorize', 400, {}],
    ['POST', '/oauth/token', 401, { body: 'grant_type=refresh_token&client_id=nope', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
    ['GET', '/healthz', 200, {}],
  ]
  assert.deepEqual((await each(asked, ([method, path, want, opts]) => differences(method, path, want, opts))).flat(), [])
})

test('DOC-54 the schema of a dashboard is found at the address that is its id', async () => {
  const { json } = ok(await http('POST', `${AGENT}/tools/get_schema`, { key: everything, json: {} }), 200)
  const id = /https:\/\/[^"\\\s]+\/schema\/dashboard[^"\\\s]*/.exec(JSON.stringify(json))[0]
  assert.equal(new URL(id).hostname, 'viz.bitcru.sh') // the same on every deployment: it is a name
  const { type, json: schema } = ok(await get(new URL(id).pathname), 200)
  assert.equal(type, 'application/schema+json')
  assert.equal(schema.$id.replace(HERE, 'https://viz.bitcru.sh'), id)
  assert.ok(schema.$defs || schema.properties, 'the schema itself')
})

// ───────────────────────── the tool catalog ─────────────────────────

/** The part of the catalog page about one tool. */
const entry = (md, name) => md.slice(md.indexOf(`{#${name}}`)).split(/\n### /)[0]

test('DOC-60 every example of the tool catalog is taken as printed', async () => {
  const md = await markdown('/docs/mcp/tools')
  const { tools } = (await file('/docs/mcp/tools.json')).json
  // An example names a metric, a dashboard and a monitor that a tenant may not have, or not any more: then the refusal is about those.
  const about = ['unknown-metric', 'not-found', 'dashboard-deleted', 'stale-revision', 'not-available-yet']
  const answers = await each(tools, async ({ name }) => {
    const args = JSON.parse(samples(entry(md, name)).find((s) => s.title === 'Arguments').code)
    const { json } = await http('POST', `${AGENT}/tools/${name}`, { key: everything, json: args })
    return [name, json.ok === true ? 'ok' : json.error?.code ?? json.code]
  }, 4)
  assert.deepEqual(answers.filter(([, a]) => a !== 'ok' && !about.includes(a)), [])
  for (const name of ['search_telemetry', 'query', 'search_dashboards', 'get_schema', 'list_monitors', 'backtest_monitor']) assert.equal(Object.fromEntries(answers)[name], 'ok', name)
})

test('DOC-61 the tool catalog has every tool with the scopes, the description and the schema of tools.json', async () => {
  const md = await markdown('/docs/mcp/tools')
  const { tools } = (await file('/docs/mcp/tools.json')).json
  const needs = Object.fromEntries(table(md.replace(/^(# .*)$/m, '$1 {#index}'), 'index').map(([tool, , need]) => [/\[`?(\w+)`?\]/.exec(tool)[1], codes(need).sort()]))
  assert.deepEqual(Object.keys(needs).sort(), tools.map((t) => t.name).sort())
  for (const t of tools) {
    const part = entry(md, t.name)
    assert.deepEqual(needs[t.name], [...t.scopes].sort(), t.name)
    assert.deepEqual(JSON.parse(samples(part).find((s) => s.lang === 'json' && s.title !== 'Arguments').code), t.inputSchema, t.name)
    assert.ok(words.md(part).includes(words.md(t.description).slice(0, 60)), `${t.name}: its description`)
  }
})

// ───────────────────────── up to date ─────────────────────────

/** What the pages may call missing, and how to see whether it is. */
const missing = {
  'client documents by URL': async () => (await file('/.well-known/oauth-authorization-server')).json.client_id_metadata_document_supported !== true,
  'a sign-in page': async () => (await get('/oauth/authorize', { accept: 'text/html' })).type !== 'text/html',
  'OTLP histograms': async () => {
    const t = ns(Date.now())
    const point = { startTimeUnixNano: t, timeUnixNano: t, count: '1', sum: 0.1, bucketCounts: ['1', '0'], explicitBounds: [1] }
    const payload = { resourceMetrics: [{ resource: {}, scopeMetrics: [{ metrics: [{ name: `e2e_docs_histogram_${runId}`, histogram: { aggregationTemporality: 2, dataPoints: [point] } }] }] }] }
    return Boolean(ok(await otlp(guide, 'metrics', payload), 200).json.partialSuccess)
  },
}

test('DOC-70 what the changes page lists as "being added" is not there yet', async () => {
  const coming = (await markdown('/docs/changelog')).split('{#coming}')[1]
  const says = { 'client documents by URL': /Client ID Metadata Documents/, 'a sign-in page': /sign-in page/i, 'OTLP histograms': /OTLP histograms/ }
  for (const [what, words_] of Object.entries(says)) if (words_.test(coming)) assert.ok(await missing[what](), `${what}: listed as being added, and it is there`)
})

test('DOC-71 what the other pages say viz cannot do yet, it cannot', async () => {
  const mcp = await markdown('/docs/mcp')
  const ingest = await markdown('/docs/ingest')
  if (/no sign-in page yet/.test(mcp)) assert.ok(await missing['a sign-in page'](), 'docs/mcp says there is no sign-in page, and there is')
  if (/Histograms[^.]*not stored yet/.test(ingest)) assert.ok(await missing['OTLP histograms'](), 'docs/ingest says histograms are not stored, and they are')
})

test('DOC-72 the documentation says how the receiver of a webhook checks that it came from viz', async () => {
  const everyPage = (await Promise.all((await pages()).map(markdown))).join('\n')
  assert.deepEqual(['X-Viz-Signature', 'HMAC'].filter((told) => !everyPage.includes(told)), [], 'on no page')
})
