/* Writes the composed screens of version 10 (compositions/*.html) from src/parts.mjs. Run it after a change; `--check` fails if a file is not what it writes.
   One clock and one incident in all of them, the flows': Wednesday 18 Nov 2026, 15:16 UTC, tenant acme-prod. checkout-api was deployed at 09:41;
   payments-db became slow at 12:58; POST /v2/orders went over 500 ms at 13:02 and the monitor fired at 13:07; nobody has it yet. */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { bar, range, head, statement, panel, chart, number, page, fresh, icon, mark, status, q, code, time, link, out, act, button, menu, segments, reading, missing, found, searchBox, entry as wayIn, wall as onWall, wallNumber, wallChart, esc } from '../../src/parts.mjs'
const here = new URL('.', import.meta.url).pathname, check = process.argv.includes('--check')
const view = (body, attrs = '') => `<main class="vz-view${attrs ? ' ' + attrs : ''}" id="main">\n  ${body}\n</main>`
const pages = {}
const add = (name, title, o) => { fresh(); const { body, ...rest } = o(); pages[name] = page({ title: `${title} · viz`, body, ...rest }) }

// ---- what is said more than once is written once ----
const PURPOSE = 'Is checkout healthy, and if not, is it traffic, errors, latency or a dependency?'
const FIRING = statement(`${mark('critical')}Firing: ${link('checkout p99 latency', 'monitor.html')} is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Nobody has it.`) + ' ' + statement(`${mark('ack')}${link('ingest lag')} is ${q('4 min 10 s')}. Sam has it.`)
/** A query as text: it may break after what opens or parts it, so a name is broken last. */
const broken = (s) => s.replace(/([({[,|])/g, '$1<wbr>')
const fullScreen = `<span class="vz-wide">${act('full-screen', 'Full screen')}</span>`
const dashMenu = (age, note = `Revision 14, changed on 6 Nov by Dana. 11 panels, read again every ${q('30 s')}.`) => menu(act('more', 'More about this dashboard'), 'Checkout overview', [[PURPOSE, 'note'], [`${age}. ${note}`, 'note'], ['-'], ['Read again', '', 'R'], ['Full screen', '', 'F'], ['Show as text'], ['Copy for an agent'], ['Copy link'], ['-'], ['Edit']])
const routes = (cls = '') => `<div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Routes"><thead><tr role="row"><th role="columnheader" class="vz-label">Route</th><th role="columnheader" class="vz-label">State</th><th role="columnheader" class="vz-label vz-right" data-priority="1">p99, ms</th><th role="columnheader" class="vz-label vz-right" data-priority="1">Errors, %</th><th role="columnheader" class="vz-label vz-right">Requests, req/s</th><th role="columnheader" class="vz-label vz-right">p50, ms</th></tr></thead><tbody>${[
  ['POST /v2/orders', 'critical', 'Above 500 ms', '912', '9.8', '212.4', '310'], ['GET /v2/cart/{id}', 'ok', 'Under 500 ms', '315', '0.1', '842.6', '96'], ['GET /v2/products', 'ok', 'Under 500 ms', '117', '&lt; 0.1', '229.0', '22']].map(([r, s, w, p, e, n, m]) => `
        <tr role="row"><td role="cell" data-key>${r}</td><td role="cell">${status(s, w)}</td><td role="cell" class="vz-num vz-right" data-priority="1">${p}</td><td role="cell" class="vz-num vz-right" data-priority="1">${e}</td><td role="cell" class="vz-num vz-right" data-label="Requests, req/s">${n}</td><td role="cell" class="vz-num vz-right" data-label="p50, ms">${m}</td></tr>`).join('')}
      </tbody></table></div>`

// ---- the dashboard ----
const D = {
  requests: number({ title: 'Requests', value: '1,284', unit: 'req/s', spark: 'requests', says: `Mean of the last ${q('5 min')}`, desc: 'All requests to checkout-api. A sudden drop means that traffic does not reach it.', facts: 'No threshold is set.' }),
  errors: number({ title: 'Errors', value: '1.69', unit: '%', spark: 'errors', state: 'warn', says: 'Above 1% since 13:05', desc: 'Server errors as a share of all requests. Client errors are not counted.', facts: `Mean of the last ${q('5 min')}.` }),
  slowest: number({ title: 'Orders, p99', value: '912', unit: 'ms', spark: 'orders', state: 'critical', says: `Above ${q('500 ms')} since 13:02`, desc: 'One POST /v2/orders in a hundred takes longer than this.', facts: `Highest value of the last ${q('6 min')}.` }),
  budget: number({ title: 'Error budget left', value: '61.4', unit: '%', spark: 'budget', state: 'critical', says: `At this rate, gone in ${q('1 d 2 h')}`, desc: 'What is left of the failures that 99.9% over 30 days allows.', facts: `The rate is that of the last ${q('5 min')}.` }),
  latency: (o = {}) => panel({ title: 'Latency by route, p99', unit: 'ms', body: chart(o.chart ?? 'latency', { shade: 'none' }), desc: 'One route above the line means a slow dependency; all of them mean the service itself.', facts: `Each point is the highest of ${q('6 min')}.`, ...o }),
  errorsBy: (o = {}) => panel({ title: 'Errors by route', unit: '% of requests', body: o.body ?? chart('errors'), desc: 'The share of each route\'s requests that failed with a 5xx. Client errors are not counted.', facts: `Each point is the mean of ${q('6 min')}.`, ...o }),
  requestsBy: (o = {}) => panel({ title: 'Requests by route', unit: 'req/s', body: chart('requests'), desc: 'A drop on one route matters more than a peak.', facts: `Each point is the mean of ${q('6 min')}.`, ...o }),
  deps: (o = {}) => panel({ title: 'Dependencies, p99', unit: 'ms', body: o.body ?? chart('deps'), desc: 'What checkout-api waits for. A dependency that rises with orders is where to look.', facts: `Each point is the highest of ${q('6 min')}.`, ...o }),
  cpu: (o = {}) => panel({ title: 'CPU by pod', unit: 'cores', body: chart('cpu'), desc: 'A pod at its limit of 4 cores is slowed down.', facts: `Each point is the highest of ${q('6 min')}.`, ...o }),
  memory: (o = {}) => panel({ title: 'Memory by service', unit: 'MiB', body: chart('memory'), desc: 'Memory in use. A line that only climbs is a leak.', facts: `Each point is the highest of ${q('6 min')}.`, ...o }),
}
const board = (rows, pods = true, o = {}) => `<div class="vz-dashboard vz-stack">
    <div class="vz-grid">${rows}</div>${pods ? `
    <section class="vz-group"><h2 class="vz-group-title">Pods</h2><div class="vz-grid">${D.cpu({ level: 3, ...o.cpu })}${D.memory({ level: 3, ...o.memory })}</div></section>
    <div class="vz-grid">${panel({ title: 'Routes', span: 12, body: routes(), desc: `Every route of checkout-api, the slowest first. They add up to ${q('1,284 req/s')} and 1.69% errors.`, facts: `Over the last ${q('5 min')}.` })}</div>` : ''}
  </div>`
const dashboard = (o = {}) => { const age = o.age ?? 'Updated just now'
  return bar({ at: 'Dashboards', ...o.bar }) + '\n' + view(head({ title: 'Checkout overview', vars: o.vars, line: o.line ?? FIRING, acts: `${reading(age)}${range(o.range)}${fullScreen}${dashMenu(age)}` }) + '\n  ' + (o.board ?? board(D.requests + D.errors + D.slowest + D.budget + D.latency() + D.errorsBy() + D.requestsBy() + D.deps()))) }
add('dashboard', 'Checkout overview', () => ({ charts: true, body: dashboard() }))
add('range', 'Checkout overview, the time range open', () => ({ charts: true, body: dashboard({ range: { open: true } }) }))

// nothing fires: the line says what the view is for. With variables, each is a menu that says its name and its value
const variable = (name, value, options) => menu(button(`<span class="vz-button-name">${name}</span>${value}${icon('chevron-down')}`), name, options.map((o) => [o, 'radio', o === value]), { cls: 'vz-wide' })
add('dashboard-quiet', 'Checkout overview, nothing fires', () => ({ charts: true, body: dashboard({ bar: { firing: 0 }, line: PURPOSE,
  vars: variable('Environment', 'prod', ['prod', 'staging', 'dev']) + variable('Service', 'checkout-api', ['checkout-api', 'cart', 'catalog', 'search']) + menu(button(`prod, checkout-api${icon('chevron-down')}`), 'What the dashboard shows', [['Environment', 'note'], ['prod', 'radio', true], ['staging', 'radio'], ['dev', 'radio'], ['-'], ['Service', 'note'], ['checkout-api', 'radio', true], ['cart', 'radio'], ['catalog', 'radio'], ['search', 'radio']], { cls: 'vz-narrow', end: false }),
  range: { words: '17 Nov 09:16 to 15:16', from: '17 Nov 09:16', to: '17 Nov 15:16', now: false, earlier: '06:16 to 12:16', later: '12:16 to 18:16', back: 'Back to Last 6 h' }, age: 'Read just now',
  board: board([number({ title: 'Requests', value: '1,247', unit: 'req/s', spark: 'requests', says: `Mean of the last ${q('5 min')} of it`, desc: 'All requests to checkout-api.' }), number({ title: 'Errors', value: '0.08', unit: '%', spark: 'errors-calm', state: 'ok', says: 'Under 1%', desc: 'Server errors as a share of all requests.' }), number({ title: 'Orders, p99', value: '318', unit: 'ms', spark: 'orders-calm', state: 'ok', says: `Under ${q('500 ms')}`, desc: 'One POST /v2/orders in a hundred takes longer than this.' }), number({ title: 'Error budget left', value: '84.2', unit: '%', spark: 'budget-calm', state: 'ok', says: 'Lasts at this rate', desc: 'What is left of the failures that 99.9% over 30 days allows.' }),
    D.latency({ chart: 'latency-calm' }), D.memory(), D.requestsBy(), D.cpu()].join(''), false) }) }))

// a panel that failed, one that is old, a number with no answer: each says so in its own row, and the head counts them
add('dashboard-trouble', 'Checkout overview, some panels not answered', () => ({ charts: true, body: dashboard({ age: '8 of 11 panels updated just now',
  board: board([D.requests, D.errors, D.slowest, number({ title: 'Error budget left', value: '61.4', unit: '%', spark: 'budget', state: 'critical', says: `Gone in ${q('1 d 2 h')}, read ${q('5 min')} ago`, desc: 'What is left of the failures that 99.9% over 30 days allows.', facts: 'Read at 15:11. Three attempts since then were not answered.' }),
    D.latency({ chart: 'latency-old', note: ['warn', `Not updated for ${q('5 min')}`], facts: 'Read at 15:11. Three attempts since then were not answered in 10 s. viz tries again every 30 s.' }),
    D.errorsBy({ note: ['critical', 'No answer'], body: missing(`The query was stopped after ${q('10 s')}. A shorter range, or one route instead of all, answers sooner.`, button('Try again', 'data-size="sm"') + button('Open in Explore', 'data-size="sm" data-quiet')) }), D.requestsBy(), D.deps()].join('')) }) }))

// ---- Explore: metrics, logs and traces are three forms of one page: the same range, the same field, the same row of what to do with the answer ----
const MODES = [['Metrics', 'explore.html'], ['Logs', 'explore-logs.html'], ['Traces', 'explore-traces.html']]
const modes = (at) => `<nav class="vz-segmented" aria-label="What to explore">${MODES.map(([m, h]) => `<a href="${h}"${m === at ? ' aria-current="page"' : ''}>${m}</a>`).join('')}</nav>`
const fn = (s) => `<span class="vz-query-word">${s}</span>`, nm = (s) => `<b>${s}</b>`
const field = (query, attrs = '') => `<div class="vz-query" data-wrap data-edit role="textbox" aria-multiline="true" tabindex="0" aria-label="Query"${attrs ? ' ' + attrs : ''}><div>${query}</div></div>`
const explore = ({ mode, step = '', query, run = 'Run query', answer, forms: f = ['Chart', 'Table', 'Text', 'JSON'], at = f[0], adds = true, below, says = '', r = {} }) => bar({ at: 'Explore' }) + '\n' + view(`<h1 class="vz-sr">Explore ${mode.toLowerCase()}</h1>
  <div class="vz-ask"><div class="vz-explore-row">${modes(mode)}<div class="vz-head-acts">${step}${range({ shares: true, ...r })}${button(run, 'data-tone="blue" data-lead')}</div></div>
    <div class="vz-field">${query}${says}</div></div>
  ${answer ? `<div class="vz-answer"><p>${answer}</p>${f.length ? `<span class="vz-wide">${segments('Show as', f, at)}</span>` : ''}${adds ? `${button('Add to dashboard', '', 'vz-wide')}${button('New monitor', '', 'vz-wide')}` : ''}${menu(act('more', 'More about this result'), 'This result', [...f.map((x) => [`Show as ${x === 'JSON' ? x : x.toLowerCase()}`, 'radio', x === at, 'vz-narrow']), ...(adds ? [['Add to dashboard…', '', '', 'vz-narrow'], ['New monitor…', '', '', 'vz-narrow']] : []), ...(f.length || adds ? [['-', '', '', 'vz-narrow']] : []), ['Copy link'], ['Download as CSV'], ['Copy for an agent']])}</div>` : ''}
  ${below}`)
const stepMenu = menu(button(`<span class="vz-button-name">Step</span>${q('6 min')}${icon('chevron-down')}`), 'Step and unit', [['One point for each', 'note'], ['Automatic, 6 min here', 'radio', true], ['1 min', 'radio'], ['15 min', 'radio'], ['1 h', 'radio'], ['-'], ['Unit', 'note'], ['Milliseconds, from the metric', 'radio', true], ['None', 'radio']], { cls: 'vz-wide' })
const P99 = `${fn('histogram_quantile')}(0.99, ${fn('sum by')} (le, route) (${fn('rate')}(${nm('http_request_duration_seconds_bucket')}{service="checkout-api"}[5m])))`
const seriesTable = `<div class="vz-table-wrap"><table class="vz-table" role="table" aria-label="Series"><thead><tr role="row"><th role="columnheader" class="vz-label" aria-sort="none"><button class="vz-sort">Route</button></th><th role="columnheader" class="vz-label vz-right" aria-sort="descending"><button class="vz-sort">Last, ms</button></th><th role="columnheader" class="vz-label vz-right" aria-sort="none"><button class="vz-sort">Max</button></th></tr></thead><tbody>${[['1', 'POST /v2/orders', '912', '926'], ['2', 'GET /v2/cart/{id}', '315', '429'], ['3', 'GET /v2/products', '117', '129']].map(([s, r, l, m]) => `
        <tr role="row"><td role="cell" data-key><span class="vz-series-key"><span class="vz-swatch" data-series="${s}"></span>${r}</span></td><td role="cell" class="vz-num vz-right">${l}</td><td role="cell" class="vz-num vz-right">${m}</td></tr>`).join('')}
      </tbody></table></div>`
add('explore', 'Explore metrics', () => ({ charts: true, body: explore({ mode: 'Metrics', step: stepMenu, query: field(P99), answer: `3 series. Highest: POST /v2/orders, ${q('926 ms')} at 14:46.`,
  below: `<div class="vz-beside">${chart('latency-plain', { plot: 'view', legend: 'none', view: 'explore' })}${seriesTable}</div>` }) }))
// a mistake is said under the field, at the word it is about; the last result stays and says which query it answers
add('explore-error', 'Explore, a query with a mistake', () => ({ charts: true, body: explore({ mode: 'Metrics', step: stepMenu, query: field(P99.replace('quantile</span>', 'quantil</span>').replace('class="vz-query-word">histogram_quantil', 'class="vz-query-error">histogram_quantil'), 'aria-invalid="true" aria-describedby="query-says"'),
  says: `<p class="vz-help" id="query-says" data-error role="alert">There is no function <code class="vz-code">histogram_quantil</code>. Did you mean <button class="vz-link">histogram_quantile</button>?</p>`,
  answer: `<b>The previous query's result.</b> 3 series, read at 15:14.`, below: `<div class="vz-beside">${chart('latency-plain', { plot: 'view', legend: 'none', view: 'explore' })}${seriesTable}</div>` }) }))

const LINES = [['15:16:01.884', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'x2k4p', '9d2e…71aa'], ['15:16:01.402', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'q8m1z', '0b7c…e9f3'],
  ['15:16:00.977', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'x2k4p', '51aa…0c42'], ['15:15:59.630', 'GET /v2/cart/{id} failed, 503: cart did not answer in 2 s', 'r4t6w', 'e81f…3b09'],
  ['15:15:59.211', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'q8m1z', 'c4d2…a817'], ['15:15:58.804', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'r4t6w', '7a90…d15e'],
  ['15:15:58.316', 'payment authorisation for order ord_8f2kq abandoned after 3 attempts: payments-db pool exhausted', 'x2k4p', '2f6b…94c0'], ['15:15:57.958', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'q8m1z', 'd03e…5f7a'],
  ['15:15:57.310', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'r4t6w', '88b1…20cd'], ['15:15:56.771', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'x2k4p', 'f19c…6e02'],
  ['15:15:56.402', 'connection to payments-db closed by the server after 30 s idle in transaction', 'q8m1z', '3c77…b81e'], ['15:15:55.940', 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms', 'r4t6w', 'a60d…4419']]
const logs = `<div class="vz-table-wrap"><table class="vz-table vz-log" data-fold role="table" aria-label="Error lines from checkout-api, newest first"><thead><tr role="row"><th role="columnheader" class="vz-label">Time</th><th role="columnheader" class="vz-label">Message</th><th role="columnheader" class="vz-label">Pod, checkout-api-7d9f…</th><th role="columnheader" class="vz-label">Trace</th></tr></thead><tbody>${LINES.map(([t, m, p, tr]) => `
      <tr role="row"><td role="cell" data-key><time datetime="2026-11-18T${t}">${t}</time></td><td role="cell" class="vz-log-msg"><span class="vz-log-text">${m}</span></td><td role="cell" class="vz-num" data-label="Pod">${p}</td><td role="cell" class="vz-num" data-label="Trace">${link(tr, 'explore-traces.html')}</td></tr>`).join('')}
    </tbody></table></div>`
add('explore-logs', 'Explore logs', () => ({ charts: true, body: explore({ mode: 'Logs', query: field(`{${nm('service')}="checkout-api"} | level = error`), answer: `138,582 lines, ${q('1,300 a minute')} now. They rose at 13:05.`, forms: ['Lines', 'Text', 'JSON'], adds: false, below: `${chart('logs', { plot: 'small', legend: 'none', view: 'logs' })}
  <div class="vz-stack"><div class="vz-log-tail"><p class="vz-table-caption">Newest first. Paused while you read.</p>${button('Show 214 newer lines', 'data-size="sm"')}</div>${logs}<div class="vz-controls">${button('Show the next 50 lines')}</div></div>` }) }))

const SPANS = [[1, 'checkout-api: POST /v2/orders', 0, 1204, 26, false], [2, 'auth: verify session', 4, 18, 18, false], [2, 'cart: load cart', 24, 37, 37, false], [2, 'inventory: reserve items', 63, 118, 118, false], [2, 'payments-db: SELECT payment_intents', 184, 702, 702, true], [2, 'payments-db: UPDATE payment_intents', 888, 255, 255, true], [2, 'orders-db: INSERT orders', 1146, 34, 34, false], [2, 'queue: publish order.created', 1182, 14, 14, false]]
const waterfall = `<div class="vz-table-wrap"><table class="vz-table vz-waterfall" role="treegrid" data-fold="wide" aria-label="Spans of trace 4bf9…4736"><thead><tr role="row"><th role="columnheader" class="vz-label">Span</th><th role="columnheader" class="vz-label vz-right" data-priority="1">Took, ms</th><th role="columnheader" class="vz-waterfall-time"><span class="vz-sr">Time in the trace</span><span class="vz-waterfall-scale" aria-hidden="true"><span>0</span><span>${q('1,204 ms')}</span></span></th></tr></thead><tbody>${SPANS.map(([lv, name, at, took, own, heavy], i) => `
      <tr role="row" aria-level="${lv}"${i === 0 ? ' aria-expanded="true"' : ''}${heavy ? ' data-heavy' : ''}><td role="gridcell" data-key>${i === 0 ? '<button class="vz-tree-toggle" aria-expanded="true" aria-label="Hide the spans inside"></button>' : '<span class="vz-tree-gap"></span>'}<button class="vz-waterfall-span"><span class="vz-waterfall-name">${name}</span></button></td><td role="gridcell" class="vz-num vz-right" data-priority="1">${took.toLocaleString('en-US')}</td><td role="gridcell" class="vz-waterfall-time"><span class="vz-waterfall-bar" style="--at:${(at / 1204).toFixed(4)};--len:${(took / 1204).toFixed(4)}"></span></td></tr>`).join('')}
    </tbody></table></div>`
const SLOW = [['1,204', '15:14:52', '4bf9…4736', '8'], ['1,187', '15:15:08', '9d2e…71aa', '8'], ['1,176', '15:12:40', '0b7c…e9f3', '8'], ['1,162', '15:09:17', '51aa…0c42', '9'], ['1,140', '15:13:33', 'c4d2…a817', '8'], ['1,131', '15:07:58', '7a90…d15e', '8'], ['1,118', '15:11:02', '2f6b…94c0', '8'], ['1,104', '15:15:41', 'd03e…5f7a', '9']]
const slowest = `<div class="vz-table-wrap"><table class="vz-table" role="table" aria-label="Slowest traces"><thead><tr role="row"><th role="columnheader" class="vz-label vz-right">Took, ms</th><th role="columnheader" class="vz-label">Started</th><th role="columnheader" class="vz-label">Trace</th><th role="columnheader" class="vz-label vz-right">Spans</th></tr></thead><tbody>${SLOW.map(([t, s, tr, n], i) => `
      <tr role="row"${i === 0 ? ' aria-current="true"' : ''}><td role="cell" class="vz-num vz-right">${t}</td><td role="cell" class="vz-num">${s}</td><td role="cell" class="vz-num" data-key>${link(tr)}</td><td role="cell" class="vz-num vz-right">${n}</td></tr>`).join('')}
    </tbody></table></div>`
const SLOWER = '0.5' + 's' // half a second, in TraceQL
const traces = (open) => () => ({ charts: true, body: explore({ mode: 'Traces', query: field(`{ ${nm('resource.service.name')} = "checkout-api" &amp;&amp; ${nm('name')} = "POST /v2/orders" &amp;&amp; ${nm('duration')} &gt; ${SLOWER} }`), answer: `3,412 of 17,046 traces. 1 request in 100 is traced.`, forms: ['Traces', 'Text', 'JSON'], adds: false, below: `<div class="vz-list-detail"${open ? ' data-open' : ''}>
    <div class="vz-stack">${chart('durations', { plot: 'small', view: 'durations' })}${slowest}<div class="vz-controls">${button('Show the next 20')}</div></div>
    <section class="vz-stack" aria-label="Trace 4bf9…4736">${button(`${icon('chevron-left')}The 3,412 traces`, 'data-quiet', 'vz-detail-back')}<div class="vz-answer" data-open><p><b>payments-db took ${q('957 ms')} of the ${q('1,204 ms')}</b>, in two calls. Started at 15:14:52, 8 spans.</p>${button('Logs of this trace', 'data-size="sm"')}${menu(`<button class="vz-button" data-icon data-size="sm" data-quiet data-tip aria-label="More about this trace">${icon('more')}</button>`, 'Trace 4bf9…4736', [['Copy the trace id'], ['Copy link'], ['Copy for an agent']])}</div>${waterfall}</section>
  </div>` }) })
add('explore-traces', 'Explore traces', traces(false))
add('explore-trace', 'Explore traces, one open', traces(true))

// an empty Explore shows what there is to draw
const METRICS = [['http_request_duration_seconds', 'Histogram', '1,296', 'orders'], ['http_requests_total', 'Counter', '108', 'requests'], ['checkout_orders_total', 'Counter', '6', 'requests'], ['payments_db_connections_busy', 'Gauge', '3', 'errors'], ['pod_cpu_usage_cores', 'Gauge', '36', 'orders'], ['pod_memory_working_set_bytes', 'Gauge', '36', 'requests'], ['queue_depth', 'Gauge', '4', 'errors'], ['process_open_fds', 'Gauge', '36', 'requests'], ['go_goroutines', 'Gauge', '36', 'orders'], ['cache_hit_ratio', 'Gauge', '3', 'requests'], ['node_load1', 'Gauge', '4', 'requests'], ['up', 'Gauge', '52', 'requests']]
add('explore-empty', 'Explore, nothing asked yet', () => ({ charts: true, body: explore({ mode: 'Metrics', step: stepMenu, query: field('<span class="vz-query-hint">Type a query, or press a metric below. Names and labels complete as you type.</span>'), answer: `214 metrics received in the last ${q('6 h')}, the busiest first.`, forms: [], adds: false,
  below: `<div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Metrics received"><thead><tr role="row"><th role="columnheader" class="vz-label">Metric</th><th role="columnheader" class="vz-label" data-priority="1">Last ${q('6 h')}</th><th role="columnheader" class="vz-label">Type</th><th role="columnheader" class="vz-label vz-right">Series</th></tr></thead><tbody>${METRICS.map(([m, t, s, k]) => `
      <tr role="row"><td role="cell" data-key>${link(m, 'explore.html')}</td><td role="cell" data-priority="1"><svg class="vz-spark" data-spark="${k}" aria-hidden="true"></svg></td><td role="cell">${t}</td><td role="cell" class="vz-num vz-right" data-label="Series">${s}</td></tr>`).join('')}
    </tbody></table></div><div class="vz-controls">${button('Show the next 50')}</div>` }) }))

// ---- a monitor: is it still going on, how bad, who has it; then the cause, what happened, and what it watches ----
const causes = `<section class="vz-section"><h2 class="vz-section-title">Find the cause</h2>
        <ul class="vz-links"><li>${out('Runbook: Checkout latency')}</li><li>${link('Dashboard: Checkout overview', 'dashboard.html')}</li><li>${link('Slowest traces of POST /v2/orders', 'explore-traces.html')}</li><li>${link('Error lines from checkout-api', 'explore-logs.html')}</li><li>${link('This query in Explore', 'explore.html')}</li></ul>
        <div class="vz-claim"><p class="vz-claim-by">incident-agent at 13:09, not verified</p><p class="vz-claim-text">payments-db slowed at 12:58, from ${q('40 ms')} to ${q('610 ms')}, four minutes before this monitor went above its threshold.</p>${link('Read its report')}</div></section>`
const happened = (mine = '') => `<section class="vz-section"><h2 class="vz-section-title">What happened</h2>
        <ol class="vz-timeline">${mine}<li>${time('13:07')}${mark('critical')}<p>Fired at ${q('548 ms')}. payments-oncall was told in Slack.</p></li><li>${time('13:02')}${mark('warn')}<p>Went above ${q('500 ms')}.</p></li><li>${time('09:41')}<span class="vz-mark" data-state="info"></span><p>checkout-api was deployed, revision 4f2a91c.</p></li></ol>
        <p class="vz-secondary">It fired 4 times in 30 days, for ${q('18 min')} the time before.</p></section>`
const watches = `<section class="vz-section"><h2 class="vz-section-title">What it watches</h2>
        <dl class="vz-kv"><dt>Fires when</dt><dd>any route of checkout-api is above ${q('500 ms')} for ${q('5 min')}</dd><dt>Tells</dt><dd>payments-oncall, again every ${q('4 h')}</dd><dt>No data</dt><dd>keeps its last state</dd><dt>Checked</dt><dd>every ${q('1 min')}</dd><dt>Owner</dt><dd>payments, changed on 9 Nov by Dana</dd><dt>Query</dt><dd><code class="vz-code">${broken('histogram_quantile(0.99, sum by (le, route) (rate(http_request_duration_seconds_bucket{service="checkout-api"}[5m])))')}</code></dd></dl></section>`
const bars = `<div class="vz-states" role="img" aria-label="Above the threshold from 13:02, firing from 13:07 until now"><span data-state="warn" style="--at:.6278;--len:.0139"></span><span data-state="critical" style="--at:.6417;--len:.3583"></span></div>`
const monitorMenu = menu(act('more', 'More about this monitor'), 'This monitor', [['Checkout is slower than its objective. Start with the traces of the slowest route.', 'note'], ['-'], ['Check now', '', 'R'], ['Show the graph as text'], ['Copy for an agent'], ['Copy link']])
const monitor = ({ title, state, line, first = '', silence = true, age = `Checked ${q('20 s')} ago`, at = {}, graph, columns = causes + happened() + watches }) => bar({ at: 'Monitors', ...at }) + '\n' + view(`${head({ title, state, line, acts: `<span class="vz-head-age vz-wide">${age}</span>${first}${silence ? menu(button('Silence…'), 'Silence for', [['15 min', 'radio'], ['1 h', 'radio', true], ['4 h', 'radio'], ['-'], [`Nobody is told until 16:16. viz goes on checking.`, 'note'], ['Silence for 1 h']]) : ''}${monitorMenu}` })}
  ${graph ?? panel({ title: 'p99 by route', unit: 'ms', span: 12, body: chart('latency', { plot: 'watch', watch: true, states: bars, shade: 'none', view: 'monitor' }), control: range() })}
  <div class="vz-columns">${columns}</div>`)
const NOW912 = (m) => `${mark(m)}POST /v2/orders is ${q('912 ms')}, above ${q('500 ms')}`
const TAKE = 'data-tone="blue" data-lead'
const FIRED = `Firing for ${q('2 h 9 min')}, since 13:07.`
add('monitor', 'checkout p99 latency', () => ({ charts: true, body: monitor({ title: 'checkout p99 latency', state: NOW912('critical'), first: button('Acknowledge', TAKE), line: `${FIRED} <b>Nobody has it yet.</b> payments-oncall was told at 13:07 and is told again at 17:07.` }) }))
add('monitor-acknowledged', 'checkout p99 latency, acknowledged', () => ({ charts: true, body: monitor({ title: 'checkout p99 latency', at: { nobody: 0 }, state: NOW912('ack'), first: button('Remove acknowledgement', 'data-lead'), line: `${FIRED} <b>You have it since 15:16.</b> Nobody is told again while you do.`, columns: causes + happened(`<li>${time('15:16')}${mark('ack')}<p>You acknowledged it.</p></li>`) + watches }) }))
add('monitor-failed', 'checkout p99 latency, not acknowledged', () => ({ charts: true, body: monitor({ title: 'checkout p99 latency', state: NOW912('critical'), first: button('Acknowledge', TAKE), line: `<span role="alert">${mark('critical')}<b>Not acknowledged:</b> viz did not answer in ${q('10 s')}. Notifications go on.</span>${button('Try again', 'data-size="sm"')}` }) }))
add('monitor-quiet', 'search p99 latency', () => ({ charts: true, body: monitor({ title: 'search p99 latency', silence: false, state: `${mark('ok')}${q('84 ms')}, under ${q('300 ms')}`, line: `Quiet since 8 Nov, when it fired for ${q('18 min')}. When it fires, search-oncall is told in Slack.`,
  graph: panel({ title: 'p99', unit: 'ms', span: 12, body: chart('search', { plot: 'watch', watch: true, states: '<div class="vz-states" role="img" aria-label="Quiet in the whole range"></div>' }), control: range() }),
  columns: `<section class="vz-section"><h2 class="vz-section-title">Look closer</h2><ul class="vz-links"><li>${link('This query in Explore', 'explore.html')}</li><li>${link('Dashboard: search')}</li><li>${out('Runbook: Search latency')}</li></ul></section>
    <section class="vz-section"><h2 class="vz-section-title">What happened</h2><ol class="vz-timeline"><li><time class="vz-qty">8 Nov 09:30</time>${mark('ok')}<p>Quiet again.</p></li><li><time class="vz-qty">8 Nov 09:12</time>${mark('critical')}<p>Fired at ${q('344 ms')}. Ari acknowledged it after ${q('3 min')}.</p></li></ol></section>
    <section class="vz-section"><h2 class="vz-section-title">What it watches</h2><dl class="vz-kv"><dt>Fires when</dt><dd>search is above ${q('300 ms')} for ${q('5 min')}</dd><dt>Tells</dt><dd>search-oncall, again every ${q('4 h')}</dd><dt>No data</dt><dd>keeps its last state</dd><dt>Checked</dt><dd>every ${q('1 min')}</dd><dt>Owner</dt><dd>discovery, changed on 2 Oct by Ari</dd><dt>Query</dt><dd><code class="vz-code">${broken('histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="search"}[5m])))')}</code></dd></dl></section>` }) }))
add('monitor-blind', 'Payments webhook errors', () => ({ body: monitor({ title: 'Payments webhook errors', at: { firing: 2 }, state: `${mark('blind')}Not watching: unknown function <code class="vz-code">rate_over_time</code>`, silence: false, age: `Tried ${q('20 s')} ago`,
  first: `<a class="vz-button" data-tone="blue" data-lead href="explore.html">Open the query in Explore</a>`, line: `<b>Nobody is told whatever the value is</b>, since Ari changed the query on 17 Nov 16:40.`,
  graph: `<section class="vz-section"><h2 class="vz-section-title">The query viz cannot run</h2><div class="vz-query" data-wrap aria-invalid="true"><div>sum(<span class="vz-query-error">rate_over_time</span>(${nm('webhook_errors_total')}{service="payments"}[5m]))</div></div><p class="vz-help" data-error>There is no function <code class="vz-code">rate_over_time</code>. Did you mean <code class="vz-code">rate</code>?</p></section>`,
  columns: `<section class="vz-section"><h2 class="vz-section-title">What happened</h2><ol class="vz-timeline"><li><time class="vz-qty">17 Nov 16:41</time>${mark('blind')}<p>Stopped watching: the query has an unknown function. The owner, payments, was not told.</p></li><li><time class="vz-qty">17 Nov 16:40</time><span class="vz-mark" data-state="info"></span><p>Ari changed the query.</p></li><li><time class="vz-qty">4 Nov 11:20</time>${mark('ok')}<p>Quiet again after ${q('12 min')}.</p></li></ol></section>
    <section class="vz-section"><h2 class="vz-section-title">What it should watch</h2><dl class="vz-kv"><dt>Fires when</dt><dd>errors are above ${q('1 per second')} for ${q('10 min')}</dd><dt>Tells</dt><dd>payments-oncall, again every ${q('4 h')}</dd><dt>Owner</dt><dd>payments</dd></dl></section>` }) }))

// ---- the two lists ----
const FIRST = [
  ['checkout p99 latency', 'critical', `Firing ${q('2 h 9 min')}, nobody has it`, '912 ms', `above 500 ms for 5 min`, 'payments-oncall', 'payments'],
  ['Payments webhook errors', 'blind', 'Not watching: unknown function rate_over_time', '', 'above 1/s for 10 min', 'payments-oncall', 'payments'],
  ['ingest lag', 'ack', `Firing ${q('36 min')}, Sam has it`, '4 min 10 s', 'above 2 min for 10 min', 'platform-oncall', 'platform'],
  ['catalog error rate', 'warn', `Above for ${q('4 min')} of 10`, '1.3%', 'above 1% for 10 min', 'storefront-oncall', 'storefront'],
  ['batch export failures', 'silenced', 'Silenced until 16:00 by Sam', '7/h', 'above 5/h for 1 h', 'platform-oncall', 'platform']]
const QUIET = `api gateway errors|0.4%|above 2% for 5 min|platform-oncall|platform
auth sign-in errors|0.3%|above 2% for 5 min|platform-oncall|platform
backup age, orders-db|9 h 10 min|above 26 h|platform-oncall|platform
backup age, payments-db|9 h 10 min|above 26 h|platform-oncall|platform
cache hit ratio|97.2%|below 85% for 15 min|platform-oncall|platform
cart p99 latency|315 ms|above 600 ms for 5 min|payments-oncall|payments
catalog p99 latency|92 ms|above 400 ms for 5 min|storefront-oncall|storefront
certificate expiry|41 d|below 14 d|platform-oncall|platform
checkout traffic|1,284 req/s|below 200 req/s for 5 min|payments-oncall|payments
DNS failures|0/min|above 10/min for 5 min|platform-oncall|platform
email bounces|0.9%|above 5% for 1 h|storefront-oncall|storefront
inventory p99 latency|118 ms|above 250 ms for 5 min|payments-oncall|payments
log volume|46 GB/d|above 120 GB/d|platform-oncall|platform
nightly invoices|13 h 16 min|above 26 h|payments-oncall|payments
node disk use|61%|above 85% for 15 min|platform-oncall|platform
node load|2.1|above 12 for 15 min|platform-oncall|platform
node memory use|72%|above 92% for 5 min|platform-oncall|platform
orders-db connections|22|above 80 for 5 min|payments-oncall|payments
orders-db replication lag|0.4 s|above 10 s for 5 min|platform-oncall|platform
payment provider latency|210 ms|above 800 ms for 10 min|payments-oncall|payments
pod restarts|0/h|above 3/h|platform-oncall|platform
pods not ready|0|above 0 for 10 min|platform-oncall|platform
queue age, email|3 s|above 5 min for 5 min|storefront-oncall|storefront
queue depth, order.created|14|above 5,000 for 5 min|payments-oncall|payments
recommendations errors|0.1%|above 5% for 10 min|storefront-oncall|storefront
search p99 latency|84 ms|above 300 ms for 5 min|search-oncall|discovery
search reindex|5 h 2 min|above 26 h|search-oncall|discovery
storefront page errors|0.2%|above 1% for 5 min|storefront-oncall|storefront
CDN hit ratio|94.8%|below 80% for 30 min|platform-oncall|platform`.split('\n').map((l) => { const [n, v, t, r, o] = l.split('|'); return [n, 'ok', 'Quiet', v, t, r, o] })
const monitorRow = ([n, s, w, v, t, r, o]) => `
      <tr role="row"><td role="cell" data-key>${link(n, s === 'blind' ? 'monitor-blind.html' : 'monitor.html')}</td><td role="cell">${status(s, w)}</td><td role="cell" class="vz-num vz-right" data-priority="1">${v}</td><td role="cell" data-label="Threshold">${t}</td><td role="cell" data-label="Tells">${r}</td><td role="cell" data-label="Owner">${o}</td></tr>`
const listHead = ({ title, line, field: f, acts = '', more }) => head({ title, line, acts: `${acts}<input class="vz-input vz-wide" type="search" aria-label="${f}" placeholder="${f}">${reading()}${more}` })
add('monitors', 'Monitors', () => ({ body: bar({ at: 'Monitors' }) + '\n' + view(`${listHead({ title: 'Monitors', line: '34 monitors. 2 firing, 1 not watching, 1 about to fire, 1 silenced, 29 quiet.', field: 'Name, owner or who is told', acts: segments('Show', ['All', 'Need attention', 'Silenced'], 'All'), more: menu(act('more', 'More about this list'), 'Monitors', [['Read again', '', 'R'], ['Show as text'], ['Copy for an agent'], ['Copy link']]) })}
  <div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Monitors, what needs attention first"><thead><tr role="row"><th role="columnheader" class="vz-label">Monitor</th><th role="columnheader" class="vz-label">State</th><th role="columnheader" class="vz-label vz-right" data-priority="1">Now</th><th role="columnheader" class="vz-label">Threshold</th><th role="columnheader" class="vz-label">Tells</th><th role="columnheader" class="vz-label">Owner</th></tr></thead><tbody>${[...FIRST, ...QUIET].map(monitorRow).join('')}
    </tbody></table></div>`) }))

const BOARDS = `Ingest pipeline|Does everything we receive get stored, and how late is it?|platform|service|17 Nov by Sam|11
Checkout overview|Is checkout healthy, and if not, is it traffic, errors, latency or a dependency?|payments|service|6 Nov by Dana|11
Storefront overview|Can people browse and buy, by country and device?|storefront|service|2 Nov by Lee|8
Catalog|Are product pages served from the cache, and how fast?|storefront|service|30 Oct by Dana|6
Kubernetes nodes|Which node is full, and what fills it?|platform|hosts|29 Oct by Sam|12
Kubernetes workloads|Which deployment restarts, waits or runs out of memory?|platform|hosts|29 Oct by Sam|9
Payments providers|Is a provider slow or refusing, and how much does it cost us?|payments|business|21 Oct by Dana|7
Orders today|How many orders, of what value, against the same day last week?|payments|business|20 Oct by Kim|6
Postgres|Which database is short of connections, disk or time?|platform|databases|14 Oct by Sam|10
Redis|Is the cache full, and what does it throw out?|platform|databases|14 Oct by Sam|6
Queues|Which queue grows faster than it is read?|platform|service|11 Oct by Lee|5
Search|How fast are results, and how often are there none?|discovery|service|8 Oct by Ari|5
Email|Do order emails leave in time, and how many bounce?|storefront|business|2 Oct by Lee|4
Edge and CDN|What reaches us, from where, and what does the cache keep away?|platform|network|28 Sep by Ari|8
DNS and certificates|Which name or certificate is about to fail?|platform|network|28 Sep by Ari|4
Cost of telemetry|Which service sends the most, and what does it cost?|platform|business|19 Sep by Sam|6
Deployments|What was deployed when, and what changed after it?|platform|service|12 Sep by Kim|5
Feature flags|Who sees which version, and do errors differ?|storefront|business|4 Sep by Lee|4
Fraud checks|How many orders are held, and how long do they wait?|payments|business|30 Aug by Kim|5
Recommendations|Are recommendations shown, and do people press them?|discovery|service|22 Aug by Ari|6
Warehouse sync|Is the stock we show the stock we have?|storefront|business|9 Aug by Lee|4
Mobile app|Which version crashes, and on what?|storefront|service|1 Aug by Lee|7
Synthetic checks|Can a stranger sign in and buy, from five places?|platform|network|24 Jul by Sam|5
On-call week|What fired this week, for how long, and who had it?|platform|service|18 Jul by Kim|6`.split('\n').map((l) => l.split('|'))
add('dashboards', 'Dashboards', () => ({ body: bar({ at: 'Dashboards' }) + '\n' + view(`${listHead({ title: 'Dashboards', line: '24 dashboards, the last changed first.', field: 'Name, purpose or owner', acts: menu(button(`<span class="vz-button-name">Tag</span>all${icon('chevron-down')}`), 'Tag', ['all', 'business', 'databases', 'hosts', 'network', 'service'].map((t) => [t, 'radio', t === 'all']), { end: false }), more: menu(act('more', 'More about this list'), 'Dashboards', [['Read again', '', 'R'], ['Show as text'], ['Copy for an agent'], ['Copy link']]) })}
  <div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Dashboards"><thead><tr role="row"><th role="columnheader" class="vz-label">Dashboard</th><th role="columnheader" class="vz-label">What it answers</th><th role="columnheader" class="vz-label">Owner</th><th role="columnheader" class="vz-label">Tag</th><th role="columnheader" class="vz-label" data-priority="1">Changed</th><th role="columnheader" class="vz-label vz-right">Panels</th></tr></thead><tbody>${BOARDS.map(([n, p, o, t, c, k]) => `
      <tr role="row"><td role="cell" data-key>${link(n, 'dashboard.html')}</td><td role="cell">${p}</td><td role="cell" data-label="Owner">${o}</td><td role="cell" data-label="Tag">${t}</td><td role="cell" data-priority="1">${c.replace(/ by .*/, '<span class="vz-wide">$&</span>')}</td><td role="cell" class="vz-num vz-right" data-label="Panels">${k}</td></tr>`).join('')}
    </tbody></table></div>`) }))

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
  ['Commands', [['', 'Show the last 24 h', ''], ['', 'Full screen', '<kbd class="vz-kbd">F</kbd>'], ['', 'Dark theme', ''], ['', 'Keyboard shortcuts', '<kbd class="vz-kbd">?</kbd>']]]]) }))

// ---- before sign-in ----
// The example is the demonstration's incident. On the page itself it is one inline picture, drawn when viz is built, so nothing is loaded for it.
const example = `<div class="vz-stack"><p class="vz-secondary">An example: a deploy at 09:41, a database that slows at 12:58, and the monitor that tells Dana at 13:07.</p>${panel({ title: "A shop's checkout, p99 by route", unit: 'ms', span: 12, body: chart('latency', { plot: 'watch', watch: true, view: 'entry', shade: 'none' }), control: ' ' })}<p>${link('Look around this example')} without a key.</p></div>`
const entry = (o) => wayIn({ title: 'See what your services are doing', lead: 'Metrics, logs and traces on one page, and a monitor that tells you when to look.', example, ...o })
add('entry', 'Sign in', () => ({ charts: true, body: entry() }))
// what the page becomes if the owner says yes to a session that outlives the tab. Not built today
add('entry-stay', 'Sign in, and stay signed in', () => ({ charts: true, body: entry({ stay: true }) }))
add('entry-link', 'Sign in to open a monitor', () => ({ charts: true, body: entry({ title: 'Sign in to open this monitor', lead: 'Somebody sent you a link into a viz. You go straight there with a key of the same tenant.' }) }))
add('entry-refused', 'Sign in, the key was refused', () => ({ charts: true, body: entry({ value: 'viz_xxxxxxxxxxxxxxxxxxxx', refused: 'This key does not work any more. It was deleted or replaced, or it belongs to another viz.' }) }))

// ---- nothing yet: each page offers the next thing to press ----
const step = (s) => `<li>${s}</li>`
const command = (words, code) => `<div class="vz-docs-code"><div class="vz-docs-code-head"><span class="vz-label">${words}</span>${button('Copy', 'data-size="sm"')}</div><pre tabindex="0" role="region" aria-label="${words}"><code>${esc(code)}</code></pre></div>`
const CURL = `curl https://viz.example.com/v1/metrics \\
  -H "Authorization: Bearer $VIZ_KEY" \\
  -H "Content-Type: application/json" \\
  -d @first-sample.json`
const nodata = (last) => bar({ at: 'Dashboards', firing: 0 }) + '\n' + view(`${head({ title: 'Nothing has arrived yet', line: 'Send one sample and see it drawn. It takes about five minutes.' })}
  <div class="vz-start"><ol class="vz-steps">${step(`<p>Make a key that may write.</p><div class="vz-controls">${last ? status('ok', 'Made at 15:09: <b>first-sample</b>, write') : button('New key', 'data-tone="blue"')}</div>`)}${step(`<p>Run this. It asks for the key, so the key is in no file and in no history.</p>${command('One sample of demo_temperature', `read -rs VIZ_KEY && export VIZ_KEY\n${CURL}`)}<p class="vz-secondary">Or send from ${link('an OpenTelemetry collector')}, ${link('Prometheus')} or ${link('your own code')}.</p>`)}${step(last ? `<p role="status">${status('ok', `<b>demo_temperature arrived ${q('4 s')} ago.</b>`)}</p><div class="vz-controls"><a class="vz-button" data-tone="blue" href="explore.html">Draw it</a></div>` : `<p role="status">Nothing received yet. Checked ${q('3 s')} ago, again every ${q('5 s')}.</p>`)}</ol></div>`)
add('empty-nodata', 'Nothing has arrived yet', () => ({ body: nodata(false) }))
add('empty-nodata-arrived', 'The first sample', () => ({ body: nodata(true) }))
const start = (rows) => `<div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="To start from"><thead><tr role="row"><th role="columnheader" class="vz-label">Start from</th><th role="columnheader" class="vz-label">It shows</th><th role="columnheader" class="vz-label">Drawn from</th><th role="columnheader" class="vz-label" data-priority="1"><span class="vz-sr">Act</span></th></tr></thead><tbody>${rows.map(([n, w, f, a]) => `
      <tr role="row"><td role="cell" data-key>${n}</td><td role="cell">${w}</td><td role="cell">${f}</td><td role="cell" data-priority="1">${a}</td></tr>`).join('')}
    </tbody></table></div>`
add('empty-dashboards', 'Dashboards, none yet', () => ({ body: bar({ at: 'Dashboards', firing: 0 }) + '\n' + view(`${head({ title: 'No dashboards yet', line: 'Each of these is drawn from what you already send. Change it afterwards.', acts: `<a class="vz-button" href="#">Connect an agent</a>` })}
  ${start([['Service', 'Requests, errors and duration, by route', `<code class="vz-code">http_request_duration_seconds</code>, 3 services`, button('Use', 'data-tone="blue" aria-label="Use Service"')], ['Hosts', 'CPU, memory, disk and network, by node', `<code class="vz-code">node_cpu_seconds_total</code>, 4 nodes`, button('Use', 'aria-label="Use Hosts"')], ['Blank', 'What you add to it', 'Nothing yet', button('Use', 'aria-label="Use Blank"')]])}
  <p class="vz-secondary">Or ${link('draw a query in Explore', 'explore-empty.html')} and press Add to dashboard under it.</p>`) }))
add('empty-monitors', 'Monitors, none yet', () => ({ body: bar({ at: 'Monitors', firing: 0 }) + '\n' + view(`${head({ title: 'No monitors yet', line: 'A monitor compares a query with a threshold, and tells somebody when it is past it.', acts: `<a class="vz-button" href="#">Connect an agent</a>` })}
  ${start([['Errors of a service', 'Fires when more than 1% of requests fail for 5 min', `<code class="vz-code">http_requests_total</code>, 3 services`, button('Use', 'data-tone="blue" aria-label="Use Errors of a service"')], ['Latency of a service', 'Fires when p99 is above a threshold for 5 min', `<code class="vz-code">http_request_duration_seconds</code>, 3 services`, button('Use', 'aria-label="Use Latency of a service"')], ['A disk that fills', 'Fires when a disk is full within 24 h at its present rate', `<code class="vz-code">node_filesystem_avail_bytes</code>, 4 nodes`, button('Use', 'aria-label="Use A disk that fills"')]])}
  <p class="vz-secondary">Or ${link('draw a query in Explore', 'explore-empty.html')} and press New monitor under it.</p>`) }))

// ---- settings and keys ----
const KEYROWS = [['dana-laptop', 'Read, write, admin', '4 Nov by Dana', '4 s ago', true], ['grafana', 'Read', '2 Apr by Dana', '1 min ago'], ['prod collectors', 'Write', '12 Mar by Sam', '4 s ago'], ['staging collectors', 'Write', '18 Nov by Dana', 'Never'], ['incident-agent', 'Read, write', '3 Sep by Kim', '2 h ago']]
add('settings', 'Settings', () => ({ body: bar({ at: '' }) + '\n' + view(`${head({ title: 'Settings', line: `You are signed in to acme-prod with the key dana-laptop, which may read, write and administer.`, acts: button('Sign out') })}
  <div class="vz-beside"><section class="vz-section"><div class="vz-section-head"><h2 class="vz-section-title">Keys</h2><div class="vz-controls">${button('New key', 'data-tone="blue"')}</div></div>
    <div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Keys of acme-prod"><thead><tr role="row"><th role="columnheader" class="vz-label">Name</th><th role="columnheader" class="vz-label">May</th><th role="columnheader" class="vz-label">Made</th><th role="columnheader" class="vz-label" data-priority="1">Last used</th><th role="columnheader" class="vz-label"><span class="vz-sr">Acts</span></th></tr></thead><tbody>${KEYROWS.map(([n, s, m, u, you]) => `
      <tr role="row"><td role="cell" data-key>${n}${you ? ' <span class="vz-secondary">(yours)</span>' : ''}</td><td role="cell">${s}</td><td role="cell" data-label="Made">${m}</td><td role="cell" data-priority="1">${u}</td><td role="cell" class="vz-row-actions">${menu(`<button class="vz-button" data-icon data-size="sm" data-quiet data-tip aria-label="More about ${n}">${icon('more')}</button>`, n, [['Replace…'], ['Turn off'], ['-'], ['Delete…']])}</td></tr>`).join('')}
    </tbody></table></div><p class="vz-secondary">A key is shown once, when it is made. Nobody can read it afterwards, viz included.</p></section>
    <div class="vz-stack"><section class="vz-section"><h2 class="vz-section-title">Theme</h2>${segments('Theme', ['System', 'Light', 'Dark'], 'System')}</section>
    <section class="vz-section"><h2 class="vz-section-title">API</h2><dl class="vz-kv"><dt>Address</dt><dd><code class="vz-code">https://viz.example.com</code></dd><dt>Version</dt><dd>1.18.0</dd></dl><ul class="vz-links"><li>${out('Send data')}</li><li>${out('Connect an agent')}</li></ul></section></div></div>`) }))

// ---- an address that is no page: written by the gateway for anybody, so it needs no script, no sign-in and no name of a tenant ----
add('not-found', 'No page at this address', () => ({ body: `<header class="vz-bar"><a class="vz-bar-home" href="/" aria-label="viz, home">${icon('viz', 'vz-logo')}<span>viz</span></a>
  <nav class="vz-bar-nav" aria-label="Sections"><a href="/explore">Explore</a><a href="/dashboards">Dashboards</a><a href="/monitors">Monitors</a></nav></header>
${view(head({ title: 'No page at this address', line: 'It may have moved, or the link may be cut short. If somebody sent it to you, ask for the whole link.' }) + `
  <div class="vz-controls"><a class="vz-button" data-tone="blue" href="/">Open viz</a><a class="vz-button" href="/docs/">Read the documentation</a></div>`)}` }))

// ---- the wall ----
const wall = (o) => onWall({ title: 'Checkout overview', time: '15:16', foot: [`acme-prod, Wed 18 Nov, UTC. The last ${q('6 h')}.`, `Updated ${q('12 s')} ago. Page 1 of 3.`], ...o })
const LAT = [['1', 'POST /v2/orders', '912'], ['2', 'GET /v2/cart/{id}', '315'], ['3', 'GET /v2/products', '117']], ERR = [['1', 'POST /v2/orders', '9.8'], ['2', 'GET /v2/cart/{id}', '0.1'], ['3', 'GET /v2/products', '&lt; 0.1']]
add('wall', 'Checkout overview, on a wall', () => ({ charts: true, body: wall({ state: 'critical', band: `<p>${mark('critical')}Firing: <b>checkout p99 latency</b> is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Nobody has it.</p><p>${mark('ack')}ingest lag: Sam has it.</p>`,
  numbers: wallNumber('Requests', '1,284', 'req/s', '', 'Mean of 5 min') + wallNumber('Errors', '1.69', '%', 'warn', 'Above 1%') + wallNumber('Orders, p99', '912', 'ms', 'critical', 'Above 500 ms') + wallNumber('Error budget left', '61.4', '%', 'critical', 'Gone in 1 d 2 h'), charts: wallChart('Latency by route, p99', 'ms', 'latency', LAT) + wallChart('Errors by route', '% of requests', 'errors', ERR) }) }))
add('wall-quiet', 'Checkout overview, on a wall, nothing fires', () => ({ charts: true, body: wall({ band: `<p>${mark('ok')}Nothing fires. 34 monitors checked in the last minute.</p>`,
  numbers: wallNumber('Requests', '1,247', 'req/s', '', 'Mean of 5 min') + wallNumber('Errors', '0.08', '%', 'ok', 'Under 1%') + wallNumber('Orders, p99', '318', 'ms', 'ok', 'Under 500 ms') + wallNumber('Error budget left', '84.2', '%', 'ok', 'Enough for 30 days'), charts: wallChart('Latency by route, p99', 'ms', 'latency-calm', [['1', 'POST /v2/orders', '318'], ...LAT.slice(1)]) + wallChart('Requests by route', 'req/s', 'requests', [['1', 'GET /v2/cart/{id}', '843'], ['2', 'GET /v2/products', '229'], ['3', 'POST /v2/orders', '212']]) }) }))

let stale = []
mkdirSync(here + 'compositions', { recursive: true })
for (const [name, html] of Object.entries(pages)) { const f = `${here}compositions/${name}.html`, was = existsSync(f) ? readFileSync(f, 'utf8') : null; if (was === html) continue; if (check) stale.push(name); else writeFileSync(f, html) }
if (stale.length) { console.error(`compositions not as compose.mjs writes them: ${stale.join(', ')}. Run node reviews/system-v10/compose.mjs`); process.exit(1) }
console.log(`${Object.keys(pages).length} composed screens ${check ? 'are as compose.mjs writes them' : 'written'}`)
