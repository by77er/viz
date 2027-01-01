/* Writes the composed screens of version 10 (compositions/*.html) from views.mjs and src/parts.mjs. Run it after a change; `--check` fails if a file
   is not what it writes. The clock, the tenant and the incident are those of views.mjs. */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { bar, head, statement, panel, chart, page, fresh, icon, mark, status, q, code, time, link, out, button, menu, range, missing, found, searchBox, entry as wayIn, wall as onWall, wallNumber, wallChart, esc } from '../../src/parts.mjs'
import { view, PURPOSE, broken, variable, D, board, alone, dashboard, nm, field, explore, stepMenu, P99, exploreResult, logs, slowest, trace, causes, happened, watches, monitor, NOW912, acknowledge, acknowledged, FIRED, FIRED_THEN, FIRING, monitors, dashboards, settings, start } from './views.mjs'
const here = new URL('.', import.meta.url).pathname, check = process.argv.includes('--check')
const pages = {}
const add = (name, title, o) => { fresh(); const { body, ...rest } = o(); pages[name] = page({ title: `${title} · viz`, body, ...rest }) }

// ---- the dashboard ----
add('dashboard', 'Checkout overview', () => ({ charts: true, body: dashboard() }))
add('range', 'Checkout overview, the time range open', () => ({ after: 'dashboard', charts: true, body: dashboard({ range: { open: true } }) }))

// one panel, opened from its menu: large, with its figures, and on a phone with the two buttons that zoom
add('dashboard-panel', 'Latency by route, p99', () => ({ charts: true, body: dashboard({ board: alone() }) }))

// nothing fires: the line says what the view is for. With variables, each is a menu that says its name and its value; on a phone one button holds them
const past = { marks: false }
add('dashboard-quiet', 'Checkout overview, nothing fires', () => ({ charts: true, body: dashboard({ bar: { firing: 0 }, line: PURPOSE,
  vars: variable('Environment', 'prod', ['prod', 'staging', 'dev']) + variable('Region', 'eu-west-1', ['all', 'eu-west-1', 'us-east-1']) + menu(button(`prod, eu-west-1${icon('chevron-down')}`), 'What the dashboard shows', [['Environment', 'note'], ['prod', 'radio', true], ['staging', 'radio'], ['dev', 'radio'], ['-'], ['Region', 'note'], ['all', 'radio'], ['eu-west-1', 'radio', true], ['us-east-1', 'radio']], { cls: 'vz-narrow' }),
  range: { words: '17 Nov 09:16 to 15:16', from: '17 Nov 09:16', to: '17 Nov 15:16', now: false, earlier: '06:16 to 12:16', later: '12:16 to 18:16', back: 'Back to Last 6 h' }, age: 'Read just now',
  board: board([D.requests({ value: '1,247', says: 'Mean of 15:11 to 15:16' }), D.errors({ value: '0.08', spark: 'errors-calm', state: 'ok', says: 'Under 1%' }), D.slowest({ value: '318', spark: 'orders-calm', state: 'ok', says: `Under ${q('500 ms')}` }), D.budget({ value: '84.2', spark: 'budget-calm', state: 'ok', says: 'Lasts at this rate' }),
    D.latency({ chart: 'latency-calm', ...past }), D.memory(past), D.requestsBy(past), D.cpu(past)].join(''), false) }) }))

// a panel that failed, one that is old, a number with an old answer: each says so in its own row, and the head counts them
add('dashboard-trouble', 'Checkout overview, some panels not answered', () => ({ after: 'dashboard', charts: true, body: dashboard({ age: '8 of 11 panels updated just now', said: 'Latency by route and Error budget left are not up to date.',
  board: board([D.requests(), D.errors(), D.slowest(), D.budget({ says: `Gone in ${q('1 d 2 h')}, read ${q('5 min')} ago`, facts: 'Read at 15:11. Three attempts since then were not answered.' }),
    D.latency({ old: true, note: ['warn', `Not updated for ${q('5 min')}`], facts: `Read at 15:11. Three attempts since then were not answered in ${q('10 s')}. viz tries again every ${q('30 s')}.` }),
    D.errorsBy({ note: ['critical', 'No answer'], facts: `viz said: ${code('timeout: the query ran for more than 10 s')}`, body: missing(`The query was stopped after ${q('10 s')}. A shorter range, or one route instead of all, answers sooner.`, button('Try again', 'data-size="sm"') + button('Open in Explore', 'data-size="sm" data-quiet')) }), D.requestsBy(), D.deps()].join('')) }) }))

// the first read: the panels' names, and the room each will take. What has answered stands; the line counts, and says it in words that can be stopped
const waits = { waits: true }
add('dashboard-loading', 'Checkout overview, while it is read', () => ({ after: 'dashboard', charts: true, body: dashboard({ age: '', said: 'Reading 11 panels.', line: `Reading 11 panels. 4 have answered.&ensp;${button('Cancel', 'data-size="sm"')}`,
  board: board(D.requests() + D.errors() + D.slowest() + D.budget() + [D.latency, D.errorsBy, D.requestsBy, D.deps].map((d) => d(waits)).join(''), true, { cpu: waits, memory: waits, routes: waits }) }) }))

// the machine in front of the person has no connection: said once, over the view. Everything on it is equally old, the head says how old, and what fired
// at the last reading is said of that time, as on the wall: somebody may have it since
add('dashboard-offline', 'Checkout overview, no connection', () => ({ charts: true, body: dashboard({ age: `Not updated for ${q('5 min')}`, old: true, line: FIRED_THEN,
  above: `<div class="vz-banner" role="status">${mark('warn')}<p><b>No connection since 15:11.</b> What is on screen stays, and viz tries again by itself.</p>${button('Try now', 'data-size="sm"')}</div>`,
  board: board(D.requests() + D.errors() + D.slowest() + D.budget() + [D.latency, D.errorsBy, D.requestsBy, D.deps].map((d) => d({ old: true })).join(''), true, { cpu: { old: true }, memory: { old: true } }) }) }))

// ---- Explore ----
add('explore', 'Explore metrics', () => ({ charts: true, body: explore({ mode: 'Metrics', step: stepMenu(), query: field(P99), answer: `3 series. Highest: POST /v2/orders, ${q('926 ms')} at 14:46.`, facts: `61 points for each series, read in ${q('0.4 s')}.`, below: exploreResult() }) }))
// a mistake is said under the field, at the word it is about, and what was probably meant is one press; the last result stays and says which query it answers
add('explore-error', 'Explore, a query with a mistake', () => ({ after: 'explore', charts: true, body: explore({ mode: 'Metrics', step: stepMenu(), query: field(P99.replace('quantile</span>', 'quantil</span>').replace('class="vz-query-word">histogram_quantil', 'class="vz-query-error">histogram_quantil'), 'aria-invalid="true" aria-describedby="query-says"'),
  says: `<p class="vz-help" id="query-says" data-error role="alert">${mark('critical')}There is no function ${code('histogram_quantil')}.&ensp;${button('Use histogram_quantile', 'data-size="sm"')}</p>`,
  facts: `viz said: ${code('1:1: unknown function "histogram_quantil"')}`, answer: `<b>The previous query's result.</b> 3 series, read at 15:14.`, below: exploreResult() }) }))
const exploreLogs = (open) => () => ({ charts: true, body: explore({ mode: 'Logs', order: ['Newest first', 'Oldest first'], query: field(`{${nm('service_name')}="checkout-api"} | ${nm('severity_text')}="ERROR"`), answer: `138,582 lines, ${q('1,300 a minute')} now. They rose at 13:05.`, forms: ['Lines', 'Text', 'JSON'], adds: false, below: `${panel({ title: 'Lines', unit: 'per minute', span: 12, body: chart('logs', { plot: 'small', legend: 'none', view: 'logs' }), control: ' ' })}
  <div class="vz-stack"><div class="vz-log-tail"><p class="vz-table-caption">Paused while you read.</p>${button('Show 214 newer lines', 'data-size="sm"')}</div>${logs(open)}<div class="vz-controls">${button('Show the next 50 lines')}</div></div>` }) })
add('explore-logs', 'Explore logs', exploreLogs(-1))
add('explore-log', 'Explore logs, a line open', exploreLogs(1))
const SLOWER = '0.5' + 's' // half a second, in TraceQL
const traces = (open) => () => ({ charts: true, body: explore({ mode: 'Traces', query: field(`{ ${nm('resource.service.name')} = "checkout-api" &amp;&amp; ${nm('name')} = "POST /v2/orders" &amp;&amp; ${nm('duration')} &gt; ${SLOWER} }`), answer: `3,412 of 45,870 traces, nearly all since 13:02. 1 request in 100 is traced.`, forms: ['Traces', 'Text', 'JSON'], adds: false, below: `<div class="vz-list-detail"${open ? ' data-open' : ''}>
    <div class="vz-stack">${panel({ title: 'How long these 3,412 took', unit: 'ms', span: 12, body: chart('durations', { plot: 'small', view: 'durations' }), control: ' ' })}${slowest}<div class="vz-controls">${button('Show the next 20')}</div></div>
    ${trace()}
  </div>` }) })
add('explore-traces', 'Explore traces', traces(false))
add('explore-trace', 'Explore traces, one open', traces(true))
// an empty Explore shows what there is to draw
const METRICS = [['http_request_duration_seconds', 'Histogram', '1,296', 'orders'], ['http_requests_total', 'Counter', '108', 'requests'], ['checkout_orders_total', 'Counter', '6', 'requests'], ['payments_db_connections_busy', 'Gauge', '3', 'errors'], ['pod_cpu_usage_cores', 'Gauge', '36', 'orders'], ['pod_memory_working_set_bytes', 'Gauge', '36', 'requests'], ['queue_depth', 'Gauge', '4', 'errors'], ['process_open_fds', 'Gauge', '36', 'requests'], ['go_goroutines', 'Gauge', '36', 'orders'], ['cache_hit_ratio', 'Gauge', '3', 'requests'], ['node_load1', 'Gauge', '4', 'requests'], ['up', 'Gauge', '52', 'requests']]
add('explore-empty', 'Explore, nothing asked yet', () => ({ charts: true, body: explore({ mode: 'Metrics', step: stepMenu(), query: field('<span class="vz-query-hint">Type a query, or press a metric below. Names and labels complete as you type.</span>'), answer: `214 metrics received in the last ${q('6 h')}, the busiest first.`, forms: [], adds: false,
  below: `<div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Metrics received"><thead><tr role="row"><th role="columnheader" class="vz-label">Metric</th><th role="columnheader" class="vz-label" data-priority="1">Last ${q('6 h')}</th><th role="columnheader" class="vz-label">Type</th><th role="columnheader" class="vz-label vz-right">Series</th></tr></thead><tbody>${METRICS.map(([m, t, s, k]) => `
      <tr role="row"><td role="cell" data-key>${link(m.replaceAll('_', '_<wbr>'), 'explore.html')}</td><td role="cell" data-priority="1"><svg class="vz-spark" data-spark="${k}" aria-hidden="true"></svg></td><td role="cell">${t}</td><td role="cell" class="vz-num vz-right" data-label="Series">${s}</td></tr>`).join('')}
    </tbody></table></div><div class="vz-controls">${button('Show the next 50')}</div>` }) }))

// ---- a monitor ----
const slow = { title: 'checkout p99 latency' }
add('monitor', 'checkout p99 latency', () => ({ charts: true, body: monitor({ ...slow, state: NOW912('critical'), first: acknowledge(), line: `${FIRED} <b>Nobody has it yet.</b> payments-oncall was told at 13:07 and is told again at 17:07.` }) }))
add('monitor-acknowledged', 'checkout p99 latency, acknowledged', () => ({ after: 'monitor', charts: true, body: monitor({ ...slow, at: { nobody: 0 }, state: NOW912('ack'), first: acknowledged(), said: 'You have it since 15:16. Nobody is told again while you do.', line: `${FIRED} <b>You have it since 15:16.</b> Nobody is told again while you do.`, columns: causes + happened(`<li>${time('15:16')}${mark('ack')}<p>You acknowledged it.</p></li>`) + watches }) }))
add('monitor-silenced', 'checkout p99 latency, silenced', () => ({ after: 'monitor', charts: true, body: monitor({ ...slow, state: NOW912('silenced'), first: acknowledge(), silence: 'on', said: 'Silenced until 16:16. Nobody is told until then.', line: `${FIRED} Nobody has it yet. <b>You silenced it until 16:16:</b> nobody is told until then.&ensp;${button('Undo', 'data-size="sm"')}`, columns: causes + happened(`<li>${time('15:16')}${mark('silenced')}<p>You silenced it until 16:16.</p></li>`) + watches }) }))
// what did not happen is said beside what is still true, not in its place
add('monitor-failed', 'checkout p99 latency, not acknowledged', () => ({ after: 'monitor', charts: true, body: monitor({ ...slow, state: NOW912('critical'), first: acknowledge(), line: statement(`${FIRED} <b>Nobody has it yet.</b>`) + ' ' + statement(`<span role="alert">${mark('critical')}<b>Not acknowledged:</b> viz did not answer in ${q('10 s')}. Notifications go on.</span>&ensp;${button('Try again', 'data-size="sm"')}`) }) }))
add('monitor-quiet', 'search p99 latency', () => ({ charts: true, body: monitor({ title: 'search p99 latency', note: 'Results come later than people wait for them. Start with the index that was built last.', silence: false, state: `${mark('ok')}${q('84 ms')}, under ${q('300 ms')}`, line: `Quiet since 8 Nov, when it fired for ${q('18 min')}. When it fires, search-oncall is told in Slack.`,
  graph: panel({ title: 'p99', unit: 'ms', span: 12, body: chart('search', { plot: 'watch', watch: true, states: '<div class="vz-states" role="img" aria-label="Quiet in the whole range"></div>' }), control: range() }),
  columns: `<section class="vz-section"><h2 class="vz-section-title">Look closer</h2><ul class="vz-links"><li>${link('This query in Explore', 'explore.html')}</li><li>${link('Dashboard: Search')}</li><li>${out('Runbook: Search latency')}</li></ul></section>
    <section class="vz-section"><h2 class="vz-section-title">What happened</h2><ol class="vz-timeline"><li><time class="vz-qty">8 Nov 09:30</time>${mark('ok')}<p>Quiet again.</p></li><li><time class="vz-qty">8 Nov 09:12</time>${mark('critical')}<p>Fired at ${q('344 ms')}. Ari acknowledged it after ${q('3 min')}.</p></li></ol></section>
    <section class="vz-section"><h2 class="vz-section-title">What it watches</h2><dl class="vz-kv"><dt>Fires when</dt><dd>search is above ${q('300 ms')} for ${q('5 min')}</dd><dt>Tells</dt><dd>search-oncall, again every ${q('4 h')}</dd><dt>No data</dt><dd>keeps its last state</dd><dt>Checked</dt><dd>every ${q('1 min')}</dd><dt>Owner</dt><dd>discovery, changed on 2 Oct by Ari</dd><dt>Query</dt><dd>${code(broken('histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="search"}[5m])))'))}</dd></dl></section>` }) }))
add('monitor-blind', 'Payments webhook errors', () => ({ body: monitor({ title: 'Payments webhook errors', note: 'Calls from payment providers that we could not process. Start with the provider that sent them.', state: `${mark('blind')}Not watching: unknown function rate_over_time`, silence: false, age: `Tried ${q('20 s')} ago`,
  first: `<a class="vz-button" data-tone="blue" data-lead href="explore.html">Open the query in Explore</a>`, line: `<b>Nobody is told whatever the value is</b>, since Ari changed the query on 17 Nov 16:40.`,
  graph: `<section class="vz-section"><h2 class="vz-section-title">The query viz cannot run</h2><div class="vz-query" data-wrap aria-invalid="true"><div>sum(<span class="vz-query-error">rate_over_time</span>(${nm('webhook_errors_total')}{service="payments"}[5m]))</div></div><p class="vz-help" data-error>${mark('critical')}There is no function ${code('rate_over_time')}. Did you mean ${code('rate')}?</p></section>`,
  columns: `<section class="vz-section"><h2 class="vz-section-title">What happened</h2><ol class="vz-timeline"><li><time class="vz-qty">17 Nov 16:41</time>${mark('blind')}<p>Stopped watching: the query has an unknown function. The owner, payments, was not told.</p></li><li><time class="vz-qty">17 Nov 16:40</time><span class="vz-mark" data-state="info"></span><p>Ari changed the query.</p></li><li><time class="vz-qty">4 Nov 11:20</time>${mark('ok')}<p>Quiet again after ${q('12 min')}.</p></li></ol></section>
    <section class="vz-section"><h2 class="vz-section-title">What it should watch</h2><dl class="vz-kv"><dt>Fires when</dt><dd>errors are above ${q('1 per second')} for ${q('10 min')}</dd><dt>Tells</dt><dd>payments-oncall, again every ${q('4 h')}</dd><dt>Owner</dt><dd>payments</dd></dl></section>` }) }))

// ---- the two lists ----
add('monitors', 'Monitors', () => ({ body: monitors() }))
add('dashboards', 'Dashboards', () => ({ body: dashboards() }))

// ---- search: finds what exists before it runs commands ----
const hit = (name, part) => name.replace(part, `<b>${part}</b>`)
const search = (typed, groups) => searchBox({ typed, body: groups.map((g) => found(...g)).join('') })
add('search', 'Search for check', () => ({ charts: true, body: dashboard() + '\n' + search('check', [
  ['Monitors', [[mark('critical'), hit('checkout p99 latency', 'check'), `${q('912 ms')}, above ${q('500 ms')}, nobody has it`, true], [mark('ok'), hit('checkout traffic', 'check'), `${q('1,284 req/s')}, quiet`]]],
  ['Dashboards', [['', hit('Checkout overview', 'Check'), 'payments']]],
  ['Metrics and labels', [['', hit('checkout_orders_total', 'check'), 'Counter, 6 series'], ['', hit('checkout_payment_attempts_total', 'check'), 'Counter, 12 series'], ['', hit('service="checkout-api"', 'check'), '214 series']]],
  ['Commands', [['', 'Search logs for “check”', 'in the last 6 h'], ['', 'Search traces for “check”', 'in the last 6 h']]]]) }))
add('search-start', 'Search', () => ({ charts: true, body: dashboard() + '\n' + search('', [
  ['Need attention', [[mark('critical'), 'checkout p99 latency', `${q('912 ms')}, above ${q('500 ms')}, nobody has it`, true], [mark('blind'), 'Payments webhook errors', 'not watching'], [mark('ack'), 'ingest lag', `${q('4 min 10 s')}, Sam has it`]]],
  ['Opened last', [[icon('clock'), 'Ingest pipeline', 'dashboard, platform'], [icon('clock'), 'sum by (route) (rate(http_requests_total[5m]))', 'query']]],
  ['Commands', [['', 'Show the last 24 h', ''], ['', 'Full screen', '<kbd class="vz-kbd">F</kbd>', false, 'vz-wide'], ['', 'Theme…', ''], ['', 'Keyboard shortcuts', '<kbd class="vz-kbd">?</kbd>', false, 'vz-wide']]]]) }))
add('search-nothing', 'Search for chekout', () => ({ charts: true, body: dashboard() + '\n' + searchBox({ typed: 'chekout', body: '<p class="vz-search-none" role="status">Nothing is called “chekout”. Looked in 34 monitors, 24 dashboards and 214 metrics.</p>' + found('Commands', [['', 'Search logs for “chekout”', 'in the last 6 h', true], ['', 'Search traces for “chekout”', 'in the last 6 h']]) }) }))

// ---- before sign-in ----
// The example is the demonstration's incident. On the page itself it is one inline picture, drawn when viz is built, so nothing is loaded for it.
const example = () => `<div class="vz-stack"><p class="vz-secondary">An example: a deploy at 09:41, a database that slows at 12:58, and the monitor that tells Dana at 13:07.</p>${panel({ title: "A shop's checkout, p99 by route", unit: 'ms', span: 12, body: chart('latency', { plot: 'watch', watch: true, view: 'entry', shade: 'none' }), control: ' ' })}<p>${link('Look around this example')} without a key.</p></div>`
const entry = (o) => wayIn({ title: 'See what your services are doing', lead: 'Metrics, logs and traces on one page, and a monitor that tells you when to look.', example: example(), ...o })
add('entry', 'Sign in', () => ({ charts: true, body: entry() }))
// what the page becomes if the owner says yes to a session that outlives the tab. Not built today
add('entry-stay', 'Sign in, and stay signed in', () => ({ charts: true, body: entry({ stay: true }) }))
add('entry-link', 'Sign in to open a monitor', () => ({ charts: true, body: entry({ title: 'Sign in to open this monitor', lead: 'Somebody sent you a link into a viz. You go straight there with a key of the same tenant.' }) }))
add('entry-refused', 'Sign in, the key was refused', () => ({ after: 'entry', charts: true, body: entry({ value: 'viz_xxxxxxxxxxxxxxxxxxxx', refused: 'This key does not work any more. It was deleted or replaced, or it belongs to another viz.' }) }))

// ---- nothing yet: each page offers the next thing to press ----
const step = (s) => `<li>${s}</li>`
const command = (words, text) => `<div class="vz-docs-code"><div class="vz-docs-code-head"><span class="vz-label">${words}</span>${button('Copy', 'data-size="sm"')}</div><pre tabindex="0" role="region" aria-label="${words}"><code>${esc(text)}</code></pre></div>`
// one command, whole as it is copied: it asks for the key first, so nothing of it is read as the key, and the sample carries the present second
const FIRST_SAMPLE = `printf 'Your key: ' && read -rs VIZ_KEY && curl -sS https://viz.example.com/v1/metrics \\
  -H "Authorization: Bearer $VIZ_KEY" -H "Content-Type: application/json" \\
  -d '{"resourceMetrics": [{
    "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "getting-started"}}]},
    "scopeMetrics": [{"metrics": [{"name": "demo_temperature", "unit": "Cel",
      "gauge": {"dataPoints": [{"asDouble": 21.5, "timeUnixNano": "'"$(date +%s)"'000000000"}]}}]}]}]}'`
const nodata = (last) => bar({ at: 'Dashboards', firing: 0 }) + '\n' + view(`${head(last ? { title: 'Your first sample is here', line: 'Draw it below. Then send from your own services: a dashboard and a monitor start from what arrives.', said: 'demo_temperature_celsius arrived.' } : { title: 'Nothing has arrived yet', line: 'Send one sample and see it drawn. It takes about five minutes.' })}
  <div class="vz-start"><ol class="vz-steps">${step(`<p>Make a key that may write.</p><div class="vz-controls">${last ? status('ok', 'Made at 15:09: <b>first-sample</b>, write') : button('New key', 'data-tone="blue"')}</div>`)}${step(`<p>Run this. It asks for the key, so the key is in no file and in no history.</p>${command('One sample of demo_temperature', FIRST_SAMPLE)}<p class="vz-secondary">Or send from ${link('an OpenTelemetry collector')}, ${link('Prometheus')} or ${link('your own code')}.</p>`)}${step(last ? `<p>${status('ok', `<b>demo_temperature_celsius arrived ${q('4 s')} ago.</b>`)}</p><p class="vz-secondary">You sent ${code('demo_temperature')} in ${code('Cel')}: the unit becomes the end of its name.</p><div class="vz-controls"><a class="vz-button" data-tone="blue" href="explore.html">Draw it</a></div>` : `<p role="status">Nothing received yet. Checked ${q('3 s')} ago, again every ${q('5 s')}.</p>`)}</ol></div>`)
add('empty-nodata', 'Nothing has arrived yet', () => ({ body: nodata(false) }))
add('empty-nodata-arrived', 'The first sample', () => ({ body: nodata(true) }))
const use = (what, first) => button('Use', `${first ? 'data-tone="blue" ' : ''}data-size="sm" aria-label="Use ${what}"`)
add('empty-dashboards', 'Dashboards, none yet', () => ({ body: bar({ at: 'Dashboards', firing: 0 }) + '\n' + view(`${head({ title: 'No dashboards yet', line: 'Each of these is drawn from what you already send. Change it afterwards.', acts: `<a class="vz-button" href="#">Connect an agent</a>` })}
  ${start([['Service', 'Requests, errors and duration, by route', `${code('http_request_duration_seconds')}, 3 services`, use('Service', true)], ['Hosts', 'CPU, memory, disk and network, by node', `${code('node_cpu_seconds_total')}, 4 nodes`, use('Hosts')], ['Blank', 'What you add to it', 'Nothing yet', use('Blank')]])}
  <p class="vz-secondary">Or ${link('draw a query in Explore', 'explore-empty.html')} and press Add to dashboard there.</p>`) }))
add('empty-monitors', 'Monitors, none yet', () => ({ body: bar({ at: 'Monitors', firing: 0 }) + '\n' + view(`${head({ title: 'No monitors yet', line: 'A monitor compares a query with a threshold, and tells somebody when it is past it.', acts: `<a class="vz-button" href="#">Connect an agent</a>` })}
  ${start([['Errors of a service', 'Fires when more than 1% of requests fail for 5 min', `${code('http_requests_total')}, 3 services`, use('Errors of a service', true)], ['Latency of a service', 'Fires when p99 is above a threshold for 5 min', `${code('http_request_duration_seconds')}, 3 services`, use('Latency of a service')], ['A disk that fills', 'Fires when a disk is full within 24 h at its present rate', `${code('node_filesystem_avail_bytes')}, 4 nodes`, use('A disk that fills')]])}
  <p class="vz-secondary">Or ${link('draw a query in Explore', 'explore-empty.html')} and press New monitor there.</p>`) }))

// ---- settings and keys ----
add('settings', 'Settings', () => ({ body: settings() }))

// ---- an address that is no page: written by the gateway for anybody, so it needs no script, no sign-in and no name of a tenant ----
add('not-found', 'No page at this address', () => ({ body: `<header class="vz-bar"><a class="vz-bar-home" href="/" aria-label="viz, home">${icon('viz', 'vz-logo')}<span>viz</span></a>
  <nav class="vz-bar-nav" aria-label="Sections"><a href="/explore">Explore</a><a href="/dashboards">Dashboards</a><a href="/monitors">Monitors</a></nav></header>
${view(head({ title: 'No page at this address', line: 'It may have moved, or the link may be cut short. If somebody sent it to you, ask for the whole link.' }) + `
  <div class="vz-controls"><a class="vz-button" data-tone="blue" href="/">Open viz</a><a class="vz-button" href="/docs/">Read the documentation</a></div>`)}` }))

// ---- the wall ----
const wall = (o) => onWall({ title: 'Checkout overview', time: '15:16', foot: [`acme-prod, Wed 18 Nov, UTC. The last ${q('6 h')}.`, `Updated ${q('12 s')} ago. Page 1 of 3.`], ...o })
const LAT = [['1', 'POST /v2/orders', '912'], ['2', 'GET /v2/cart/{id}', '315'], ['3', 'GET /v2/products', '117']], ERR = [['1', 'POST /v2/orders', '9.8'], ['2', 'GET /v2/cart/{id}', '0.1'], ['3', 'GET /v2/products', '&lt; 0.1']]
// a figure's line says its state. On an old wall it says when it was read, without a mark: nobody knows its state now
const figures = (list, old) => list.map(([title, value, unit, state, says]) => wallNumber(title, value, unit, old ? '' : state, old ? 'Read at 15:11' : says)).join('')
const ON = { numbers: [['Requests', '1,284', 'req/s', '', 'Mean of 5 min'], ['Errors', '1.69', '%', 'warn', 'Above 1%'], ['Orders, p99', '912', 'ms', 'critical', 'Above 500 ms'], ['Error budget left', '61.4', '%', 'critical', 'Gone in 1 d 2 h']], charts: [['Latency by route, p99', 'ms', 'latency', LAT], ['Errors by route', '% of requests', 'errors', ERR]] }
const CALM = { numbers: [['Requests', '1,247', 'req/s', '', 'Mean of 5 min'], ['Errors', '0.08', '%', 'ok', 'Under 1%'], ['Orders, p99', '318', 'ms', 'ok', 'Under 500 ms'], ['Error budget left', '84.2', '%', 'ok', 'Enough for 30 days']], charts: [['Latency by route, p99', 'ms', 'latency-calm', [['1', 'POST /v2/orders', '318'], ...LAT.slice(1)]], ['Requests by route', 'req/s', 'requests', [['2', 'GET /v2/cart/{id}', '843'], ['3', 'GET /v2/products', '229'], ['1', 'POST /v2/orders', '212']]]] }
const shows = ({ numbers, charts }, o) => ({ charts: true, body: wall({ ...o, numbers: figures(numbers, o.old), charts: charts.map((c) => wallChart(...c, o.old)).join('') }) })
const OLD = { old: true, foot: [`acme-prod, Wed 18 Nov, UTC. The last ${q('6 h')}.`, 'Read at 15:11. Page 1 of 3.'] }
add('wall', 'Checkout overview, on a wall', () => shows(ON, { state: 'critical', said: 'Firing: checkout p99 latency. Nobody has it.', band: `<p>${mark('critical')}Firing: <b>checkout p99 latency</b> is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Nobody has it.</p><p>${mark('ack')}ingest lag: Sam has it.</p>` }))
add('wall-quiet', 'Checkout overview, on a wall, nothing fires', () => shows(CALM, { band: `<p>${mark('ok')}Nothing fires. 34 monitors checked in the last minute.</p>` }))
// what is not known is not called quiet, in words or in colour: the band says how old the wall is and what was true then, and the lines end there
add('wall-old', 'Checkout overview, on a wall, not updated', () => shows(CALM, { ...OLD, state: 'warn', said: 'viz does not answer since 15:11.', band: `<p>${mark('warn')}<b>Not updated for ${q('5 min')}:</b> viz does not answer. Nothing fired at 15:11.</p>` }))
// and while something fires that nobody has, that stays the first thing said
add('wall-old-firing', 'Checkout overview, on a wall, not updated while something fires', () => shows(ON, { ...OLD, state: 'critical', said: 'viz does not answer since 15:11.', band: `<p>${mark('critical')}Firing at 15:11: <b>checkout p99 latency</b>, ${q('912 ms')}, above ${q('500 ms')}. Nobody had it.</p><p>${mark('warn')}Not updated for ${q('5 min')}</p>` }))

const stale = []
mkdirSync(here + 'compositions', { recursive: true })
for (const [name, html] of Object.entries(pages)) { const f = `${here}compositions/${name}.html`, was = existsSync(f) ? readFileSync(f, 'utf8') : null; if (was === html) continue; if (check) stale.push(name); else writeFileSync(f, html) }
if (stale.length) { console.error(`compositions not as compose.mjs writes them: ${stale.join(', ')}. Run node reviews/system-v10/compose.mjs`); process.exit(1) }
console.log(`${Object.keys(pages).length} composed screens ${check ? 'are as compose.mjs writes them' : 'written'}`)
