/* The views of the composed screens, as functions: what a dashboard, Explore, a monitor and the lists are made of, from src/parts.mjs. compose.mjs
   writes the pages from them; importing this file writes nothing, so other screens (flows/v10/) start from the same views and stay the same when
   these change. What a flow adds goes in from outside: rows for a menu, acts for a head, a strip for a panel.
   One clock and one incident in all of them, the flows': Wednesday 18 Nov 2026, 15:16 UTC, tenant acme-prod. checkout-api was deployed at 09:41;
   payments-db became slow at 12:58; POST /v2/orders went over 500 ms at 13:02 and the monitor fired at 13:07; nobody has it yet. */
import { bar, range, head, statement, panel, chart, number, icon, mark, status, q, time, link, out, act, button, keeps, menu, segments, reading, aged, code, id } from '../../src/parts.mjs'
export const view = (body, attrs = '') => `<main class="vz-view${attrs ? ' ' + attrs : ''}" id="main">\n  ${body}\n</main>`

// ---- what is said more than once is written once ----
export const PURPOSE = 'Is checkout healthy, and if not, is it traffic, errors, latency or a dependency?'
export const FIRING = statement(`${mark('critical')}Firing: ${link('checkout p99 latency', 'monitor.html')} is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Nobody has it.`) + ' ' + statement(`${mark('ack')}${link('ingest lag')} is ${q('4 min 10 s')}. Sam has it.`)
/** The same when viz cannot be asked: what was true at the last reading, said of that time. */
export const FIRED_THEN = statement(`${mark('critical')}Firing at 15:11: ${link('checkout p99 latency', 'monitor.html')}, ${q('912 ms')}, above ${q('500 ms')}. Nobody had it.`) + ' ' + statement(`${mark('ack')}${link('ingest lag')}, ${q('4 min 10 s')}. Sam had it.`)
/** A query as text: it may break after what opens or parts it, so a name is broken last. */
export const broken = (s) => s.replace(/([({[,|])/g, '$1<wbr>')
export const fullScreen = `<span class="vz-wide">${act('full-screen', 'Full screen')}</span>`
/** A button that says what it sets and to what, and the menu of its values. */
export const variable = (name, value, options, cls = 'vz-wide') => menu(button(`<span class="vz-button-name">${name}</span>${value}${icon('chevron-down')}`), name, options.map((o) => [o, 'radio', o === value]), { cls })

// ---- a dashboard ----
/** `rows`: what a flow adds, before the last group. */
export const dashMenu = (age, note = `Revision 14, changed on 6 Nov by Dana. 11 panels, read again every ${q('30 s')}.`, rows = []) => menu(act('more', 'More about this dashboard'), 'Checkout overview', [[PURPOSE, 'note'], [`${age}. ${note}`, 'note'], ['-'], ['Read again', '', 'R'], ['Full screen', '', 'F'], ['Show as text'], ['Copy for an agent'], ['Copy link'], ...rows, ['-'], ['Edit', '', 'E']])
export const routes = () => `<div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="Routes"><thead><tr role="row"><th role="columnheader" class="vz-label">Route</th><th role="columnheader" class="vz-label">State</th><th role="columnheader" class="vz-label vz-right" data-priority="1">p99, ms</th><th role="columnheader" class="vz-label vz-right" data-priority="1">Errors, %</th><th role="columnheader" class="vz-label vz-right">Requests, req/s</th><th role="columnheader" class="vz-label vz-right">p50, ms</th></tr></thead><tbody>${[
  ['POST /v2/orders', 'critical', 'Above 500 ms', '912', '9.8', '212.4', '310'], ['GET /v2/cart/{id}', 'ok', 'Under 500 ms', '315', '0.1', '842.6', '96'], ['GET /v2/products', 'ok', 'Under 500 ms', '117', '&lt; 0.1', '229.0', '22']].map(([r, s, w, p, e, n, m]) => `
        <tr role="row"><td role="cell" data-key>${r}</td><td role="cell">${status(s, w)}</td><td role="cell" class="vz-num vz-right" data-priority="1">${p}</td><td role="cell" class="vz-num vz-right" data-priority="1">${e}</td><td role="cell" class="vz-num vz-right" data-label="Requests, req/s">${n}</td><td role="cell" class="vz-num vz-right" data-label="p50, ms">${m}</td></tr>`).join('')}
      </tbody></table></div>`
/** The panels, each a function that takes what panel() takes (note, strip, attrs, body, acts …) in the place of its own. `chart`: another drawing;
    `marks: false`: no line for the deploy of 18 November, for a range that does not hold it; `old`: last read at 15:11; `waits`: nothing read yet. */
const highest = `Each point is the highest of ${q('6 min')}.`, mean = `Each point is the mean of ${q('6 min')}.`
const drawn = (name, own) => (o = {}) => panel({ ...own, busy: !!o.waits, body: chart(o.waits ? '' : o.chart ?? name, { shade: 'none', marks: o.marks ?? true, old: o.old }), ...o })
const figure = (own) => (o = {}) => number({ ...own, ...o })
export const D = {
  requests: figure({ title: 'Requests', value: '1,284', unit: 'req/s', spark: 'requests', says: `Mean of the last ${q('5 min')}`, desc: 'All requests to checkout-api. A sudden drop means that traffic does not reach it.', facts: 'No threshold is set.' }),
  errors: figure({ title: 'Errors', value: '1.69', unit: '%', spark: 'errors', state: 'warn', says: 'Above 1% since 13:05', desc: 'Server errors as a share of all requests. Client errors are not counted.', facts: `Mean of the last ${q('5 min')}. The 1% is this panel's own line: no monitor watches it, so nobody is told.` }),
  slowest: figure({ title: 'Orders, p99', value: '912', unit: 'ms', spark: 'orders', state: 'critical', says: `Above ${q('500 ms')} since 13:02`, desc: 'One POST /v2/orders in a hundred takes longer than this.', facts: `Highest value of the last ${q('6 min')}.` }),
  budget: figure({ title: 'Error budget left', value: '61.4', unit: '%', spark: 'budget', state: 'critical', says: `At this rate, gone in ${q('1 d 2 h')}`, desc: 'What is left of the failures that 99.9% over 30 days allows.', facts: `The rate is that of the last ${q('5 min')}.` }),
  latency: drawn('latency', { title: 'Latency by route, p99', unit: 'ms', desc: 'One route above the line means a slow dependency; all of them mean the service itself.', facts: highest }),
  errorsBy: drawn('errors', { title: 'Errors by route', unit: '% of requests', desc: 'The share of each route\'s requests that failed with a 5xx. Client errors are not counted.', facts: mean }),
  requestsBy: drawn('requests', { title: 'Requests by route', unit: 'req/s', desc: 'A drop on one route matters more than a peak.', facts: mean }),
  deps: drawn('deps', { title: 'Dependencies, p99', unit: 'ms', desc: 'What checkout-api waits for. A dependency that rises with orders is where to look.', facts: highest }),
  cpu: drawn('cpu', { title: 'CPU by pod', unit: 'cores', desc: 'A pod at its limit of 4 cores is slowed down.', facts: highest }),
  memory: drawn('memory', { title: 'Memory by service', unit: 'MiB', desc: 'Memory in use. A line that only climbs is a leak.', facts: highest }),
}
/** `pods`: with the group Pods and the table of routes under the charts. */
export const board = (rows, pods = true, o = {}) => `<div class="vz-dashboard vz-stack">
    <div class="vz-grid">${rows}</div>${pods ? `
    <section class="vz-group"><h2 class="vz-group-title">Pods</h2><div class="vz-grid">${D.cpu({ level: 3, ...o.cpu })}${D.memory({ level: 3, ...o.memory })}</div></section>
    <div class="vz-grid">${panel({ title: 'Routes', span: 12, busy: !!o.routes?.waits, body: o.routes?.waits ? `<div style="visibility: hidden" aria-hidden="true">${routes()}</div>` : routes(), desc: `Every route of checkout-api, the slowest first. They add up to ${q('1,284 req/s')} and 1.69% errors.`, facts: `Over the last ${q('5 min')}.` })}</div>` : ''}
  </div>`
/** One panel open alone: the head stays as it is, and in the grid's place stands the one, as large as the window leaves, its series beside it. */
export const alone = (o = {}) => `<div class="vz-dashboard"><div class="vz-grid">${D.latency({ span: 12, body: `<div class="vz-beside">${chart('latency', { plot: 'view', legend: 'none', view: 'alone', shade: 'none' })}${seriesTable}</div>`, aside: button('All 11 panels', 'data-size="sm" data-quiet'), acts: [['Open in Explore'], ['Show as text'], ['Copy link']], ...o })}</div></div>`
/** `acts`: in the place of its own row (while it is changed); `menu`: more rows for its menu; `above`: a banner; `said`: what has become true since the page opened. */
export const dashboard = (o = {}) => { const age = o.age ?? 'Updated just now'
  return bar({ at: 'Dashboards', ...o.bar }) + '\n' + view((o.above ? o.above + '\n  ' : '') + head({ title: o.title ?? 'Checkout overview', vars: o.vars, line: o.line ?? FIRING, said: o.said, acts: o.acts ?? `${reading(age, o.old)}${range(o.range)}${fullScreen}${dashMenu(age, undefined, o.menu)}` }) + '\n  ' + (o.board ?? board(D.requests() + D.errors() + D.slowest() + D.budget() + D.latency() + D.errorsBy() + D.requestsBy() + D.deps()))) }

// ---- Explore: metrics, logs and traces are three forms of one page: the same range, the same field, the same line of what came back ----
const MODES = [['Metrics', 'explore.html'], ['Logs', 'explore-logs.html'], ['Traces', 'explore-traces.html']]
export const modes = (at) => `<nav class="vz-segmented" aria-label="What to explore">${MODES.map(([m, h]) => `<a href="${h}"${m === at ? ' aria-current="page"' : ''}>${m}</a>`).join('')}</nav>`
export const fn = (s) => `<span class="vz-query-word">${s}</span>`, nm = (s) => `<b>${s}</b>`
export const field = (query, attrs = '') => `<div class="vz-query" data-wrap data-edit role="textbox" aria-multiline="true" tabindex="0" aria-label="Query"${attrs ? ' ' + attrs : ''}><div>${query}</div></div>`
/** Three rows: what is looked at and when; the query and what runs it; what came back and what can be done with it. On a phone the third is a
    sentence, and what stood in it is in the menu beside Run query. `says`: what is wrong with the query, under it; `facts`: what the answer took, or what viz itself said, the first line of the menu. `order`: the orders of a list
    whose head folds away, the first chosen. */
export const explore = ({ mode, step = '', order = [], query, run = 'Run query', answer, facts = '', forms: f = ['Chart', 'Table', 'Text', 'JSON'], at = f[0], adds = true, add = `${button('Add to dashboard')}${button('New monitor')}`, below, says = '', r = {} }) => bar({ at: 'Explore' }) + '\n' + view(`<h1 class="vz-sr">Explore ${mode.toLowerCase()}</h1>
  <div class="vz-ask"><div class="vz-explore-row">${modes(mode)}<div class="vz-head-acts">${step}${range({ shares: true, ...r })}</div></div>
    <div class="vz-explore-row"><div class="vz-field">${query}${says}</div><div class="vz-head-acts">${button(run, 'data-tone="blue" data-lead')}${menu(act('more', 'More about this query'), 'This query', [...(facts ? [[facts, 'note'], ['-']] : []), ...f.map((x) => [`Show as ${x === 'JSON' ? x : x.toLowerCase()}`, 'radio', x === at, 'vz-narrow']), ...(f.length ? [['-', '', '', 'vz-narrow']] : []), ...order.map((x, i) => [x, 'radio', i === 0, 'vz-narrow']), ...(order.length ? [['-', '', '', 'vz-narrow']] : []), ...(step ? [['Step and unit…', '', '', 'vz-narrow']] : []), ...(adds ? [['Add to dashboard…', '', '', 'vz-narrow'], ['New monitor…', '', '', 'vz-narrow']] : []), ...(step || adds ? [['-', '', '', 'vz-narrow']] : []), ['Copy link'], ['Copy for an agent']])}</div></div></div>
  ${answer ? `<div class="vz-answer"><p role="status">${answer}</p>${f.length || adds ? `<div class="vz-answer-acts vz-wide">${f.length ? segments('Show as', f, at) : ''}${adds ? add : ''}</div>` : ''}</div>` : ''}
  ${below}`)
export const stepMenu = () => menu(button(`<span class="vz-button-name">Step</span>${q('6 min')}${icon('chevron-down')}`), 'Step and unit', [['One point for each', 'note'], ['Automatic, 6 min here', 'radio', true], ['1 min', 'radio'], ['15 min', 'radio'], ['1 h', 'radio'], ['-'], ['Unit', 'note'], ['Milliseconds, from the metric', 'radio', true], ['None', 'radio']], { cls: 'vz-wide' })
export const P99 = `${fn('histogram_quantile')}(0.99, ${fn('sum by')} (le, route) (${fn('rate')}(${nm('http_request_duration_seconds_bucket')}{service="checkout-api"}[5m])))`
export const seriesTable = `<div class="vz-table-wrap"><table class="vz-table" role="table" aria-label="Series"><thead><tr role="row"><th role="columnheader" class="vz-label" aria-sort="none"><button class="vz-sort">Route</button></th><th role="columnheader" class="vz-label vz-right" aria-sort="descending"><button class="vz-sort"><span ${keeps('15:16, ms')} data-reads="ms">Last, ms</span></button></th><th role="columnheader" class="vz-label vz-right" aria-sort="none"><button class="vz-sort">Max</button></th></tr></thead><tbody>${[['1', 'POST /v2/orders', '912', '926'], ['2', 'GET /v2/cart/{id}', '315', '429'], ['3', 'GET /v2/products', '117', '129']].map(([s, r, l, m]) => `
        <tr role="row"><td role="cell" data-key><span class="vz-series-key"><span class="vz-swatch" data-series="${s}"></span>${r}</span></td><td role="cell" class="vz-num vz-right">${l}</td><td role="cell" class="vz-num vz-right">${m}</td></tr>`).join('')}
      </tbody></table></div>`
export const exploreResult = () => `<div class="vz-beside">${chart('latency-plain', { plot: 'view', legend: 'none', view: 'explore' })}${seriesTable}</div>`

// ---- log lines: each opens in place ----
const POOL = 'POST /v2/orders failed, 503: payments-db pool exhausted, 50 of 50 connections busy, waited 250 ms'
export const LINES = [['15:16:01.884', POOL, 'x2k4p', '9d2e…71aa'], ['15:16:01.402', POOL, 'q8m1z', '0b7c…e9f3'], ['15:16:00.977', POOL, 'x2k4p', '51aa…0c42'], ['15:15:59.630', 'GET /v2/cart/{id} failed, 503: cart did not answer in 2 s', 'r4t6w', 'e81f…3b09'],
  ['15:15:59.211', POOL, 'q8m1z', 'c4d2…a817'], ['15:15:58.804', POOL, 'r4t6w', '7a90…d15e'], ['15:15:58.316', 'payment authorisation for order ord_8f2kq abandoned after 3 attempts: payments-db pool exhausted', 'x2k4p', '2f6b…94c0'], ['15:15:57.958', POOL, 'q8m1z', 'd03e…5f7a'],
  ['15:15:57.310', POOL, 'r4t6w', '88b1…20cd'], ['15:15:56.771', POOL, 'x2k4p', 'f19c…6e02'], ['15:15:56.402', 'connection to payments-db closed by the server after 30 s idle in transaction', 'q8m1z', '3c77…b81e'], ['15:15:55.940', POOL, 'r4t6w', 'a60d…4419'],
  ['15:15:55.482', POOL, 'x2k4p', '5e18…c7d3'], ['15:15:54.907', POOL, 'q8m1z', 'b2f4…08a6']]
/** `open`: the number of the line that is open. Its labels, its trace and Copy stand under it. */
export const logs = (open = -1) => `<div class="vz-table-wrap"><table class="vz-table vz-log" data-fold role="table" aria-label="Error lines from checkout-api, newest first"><thead><tr role="row"><th role="columnheader" class="vz-label" aria-sort="descending"><button class="vz-sort">Time</button></th><th role="columnheader" class="vz-label">Message</th><th role="columnheader" class="vz-label">Pod</th><th role="columnheader" class="vz-label">Trace</th></tr></thead><tbody>${LINES.map(([t, m, p, tr], i) => { const here = i === open, d = here ? id('line') : ''
  return `
      <tr role="row"${here ? ' data-open' : ''}><td role="cell" data-key><button class="vz-log-open" aria-expanded="${here}"${here ? ` aria-controls="${d}"` : ''}><time datetime="2026-11-18T${t}">${t}</time></button></td><td role="cell" class="vz-log-msg"><span class="vz-log-text">${m}</span></td><td role="cell" class="vz-num" data-label="Pod">…${p}</td><td role="cell" class="vz-num" data-label="Trace">${link(tr, 'explore-trace.html')}</td></tr>${here ? `
      <tr role="row" class="vz-log-detail" id="${d}"><td role="cell" colspan="4"><dl class="vz-kv">${[['severity_text', 'ERROR'], ['service_name', 'checkout-api'], ['k8s_pod_name', `checkout-api-7d9f6c5b8-${p}`], ['k8s_node_name', 'eu-west-1a-07'], ['trace_id', link(tr, 'explore-trace.html')]].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl><div class="vz-controls">${button('Copy this line', 'data-size="sm"')}</div></td></tr>` : ''}` }).join('')}
    </tbody></table></div>`

// ---- traces: the slowest, and one open ----
const SPANS = [[1, 'checkout-api: POST /v2/orders', 0, 1204, 26, false], [2, 'auth: verify session', 4, 18, 18, false], [2, 'cart: load cart', 24, 37, 37, false], [2, 'inventory: reserve items', 63, 118, 118, false], [2, 'payments-db: SELECT payment_intents', 184, 702, 702, true], [2, 'payments-db: UPDATE payment_intents', 888, 255, 255, true], [2, 'orders-db: INSERT orders', 1146, 34, 34, false], [2, 'queue: publish order.created', 1182, 14, 14, false]]
export const waterfall = `<div class="vz-table-wrap"><table class="vz-table vz-waterfall" role="treegrid" data-fold="wide" aria-label="Spans of trace 4bf9…4736"><thead><tr role="row"><th role="columnheader" class="vz-label">Span</th><th role="columnheader" class="vz-label vz-right" data-priority="1">Took, ms</th><th role="columnheader" class="vz-waterfall-time"><span class="vz-sr">Time in the trace</span><span class="vz-waterfall-scale" aria-hidden="true"><span>0</span><span>${q('1,204 ms')}</span></span></th></tr></thead><tbody>${SPANS.map(([lv, name, at, took, own, heavy], i) => `
      <tr role="row" aria-level="${lv}"${i === 0 ? ' aria-expanded="true"' : ''}${heavy ? ' data-heavy' : ''}><td role="gridcell" data-key>${i === 0 ? '<button class="vz-tree-toggle" aria-expanded="true" aria-label="Hide the spans inside"></button>' : '<span class="vz-tree-gap"></span>'}<button class="vz-waterfall-span"><span class="vz-waterfall-name">${name}</span></button></td><td role="gridcell" class="vz-num vz-right" data-priority="1">${took.toLocaleString('en-US')}</td><td role="gridcell" class="vz-waterfall-time"><span class="vz-waterfall-bar" style="--at:${(at / 1204).toFixed(4)};--len:${(took / 1204).toFixed(4)}"></span></td></tr>`).join('')}
    </tbody></table></div>`
const SLOW = [['1,204', '15:14:52', '4bf9…4736', '8'], ['1,187', '15:15:08', '9d2e…71aa', '8'], ['1,176', '15:12:40', '0b7c…e9f3', '8'], ['1,162', '15:09:17', '51aa…0c42', '9'], ['1,140', '15:13:33', 'c4d2…a817', '8'], ['1,131', '15:07:58', '7a90…d15e', '8'], ['1,118', '15:11:02', '2f6b…94c0', '8'], ['1,104', '15:15:41', 'd03e…5f7a', '9'], ['1,097', '15:06:26', '88b1…20cd', '8'], ['1,083', '15:10:49', 'f19c…6e02', '8'], ['1,071', '15:08:11', '3c77…b81e', '9'], ['1,066', '15:12:05', 'a60d…4419', '8'], ['1,052', '15:04:37', '5e18…c7d3', '8'], ['1,049', '15:13:58', 'b2f4…08a6', '8']]
export const slowest = `<div class="vz-table-wrap"><table class="vz-table" role="table" aria-label="Slowest traces"><thead><tr role="row"><th role="columnheader" class="vz-label">Trace</th><th role="columnheader" class="vz-label vz-right" aria-sort="descending"><button class="vz-sort">Took, ms</button></th><th role="columnheader" class="vz-label" aria-sort="none"><button class="vz-sort">Started</button></th><th role="columnheader" class="vz-label vz-right">Spans</th></tr></thead><tbody>${SLOW.map(([t, s, tr, n], i) => `
      <tr role="row"${i === 0 ? ' aria-current="true"' : ''}><td role="cell" class="vz-num" data-key>${link(tr, 'explore-trace.html')}</td><td role="cell" class="vz-num vz-right">${t}</td><td role="cell" class="vz-num">${s}</td><td role="cell" class="vz-num vz-right">${n}</td></tr>`).join('')}
    </tbody></table></div>`
export const trace = () => `<section class="vz-stack" aria-label="Trace 4bf9…4736">${button(`${icon('chevron-left')}The 3,412 traces`, 'data-quiet', 'vz-detail-back')}<div class="vz-answer" data-open><p><b>payments-db took ${q('957 ms')} of the ${q('1,204 ms')}</b>, in two calls. Trace ${code('4bf9…4736')} started at 15:14:52 and has 8 spans.</p>${button('Logs of this trace', 'data-size="sm"', 'vz-wide')}${menu(`<button class="vz-button" data-icon data-size="sm" data-quiet data-tip aria-label="More about this trace">${icon('more')}</button>`, 'Trace 4bf9…4736', [['Logs of this trace', '', '', 'vz-narrow'], ['-', '', '', 'vz-narrow'], ['Copy the trace id'], ['Copy link'], ['Copy for an agent']])}</div>${waterfall}</section>`

// ---- a monitor: is it still going on, how bad, who has it; then the cause, what happened, and what it watches ----
export const causes = `<section class="vz-section"><h2 class="vz-section-title">Find the cause</h2>
        <ul class="vz-links"><li>${out('Runbook: Checkout latency')}</li><li>${link('Dashboard: Checkout overview', 'dashboard.html')}</li><li>${link('Slowest traces of POST /v2/orders', 'explore-traces.html')}</li><li>${link('Error lines from checkout-api', 'explore-logs.html')}</li><li>${link('This query in Explore', 'explore.html')}</li></ul>
        <div class="vz-claim"><p class="vz-claim-by">incident-agent at 13:09, not verified</p><p class="vz-claim-text">payments-db slowed at 12:58, from ${q('40 ms')} to ${q('610 ms')}, four minutes before this monitor went above its threshold.</p>${link('Read its report')}</div></section>`
/** `mine`: what happened since, as rows of the timeline, the newest first. */
export const happened = (mine = '') => `<section class="vz-section"><h2 class="vz-section-title">What happened</h2>
        <ol class="vz-timeline">${mine}<li>${time('13:07')}${mark('critical')}<p>Fired at ${q('548 ms')}. payments-oncall was told in Slack.</p></li><li>${time('13:02')}${mark('warn')}<p>Went above ${q('500 ms')}.</p></li><li>${time('09:41')}<span class="vz-mark" data-state="info"></span><p>checkout-api was deployed, revision 4f2a91c.</p></li></ol>
        <p class="vz-secondary">It fired 4 times in 30 days, for ${q('18 min')} the time before.</p></section>`
export const watches = `<section class="vz-section"><h2 class="vz-section-title">What it watches</h2>
        <dl class="vz-kv"><dt>Fires when</dt><dd>any route of checkout-api is above ${q('500 ms')} for ${q('5 min')}</dd><dt>Tells</dt><dd>payments-oncall, again every ${q('4 h')}</dd><dt>No data</dt><dd>keeps its last state</dd><dt>Checked</dt><dd>every ${q('1 min')}</dd><dt>Owner</dt><dd>payments, changed on 9 Nov by Dana</dd><dt>Query</dt><dd><code class="vz-code">${broken('histogram_quantile(0.99, sum by (le, route) (rate(http_request_duration_seconds_bucket{service="checkout-api"}[5m])))')}</code></dd></dl></section>`
export const bars = `<div class="vz-states" role="img" aria-label="Above the threshold from 13:02, firing from 13:07 until now"><span data-state="warn" style="--at:.6278;--len:.0139"></span><span data-state="critical" style="--at:.6417;--len:.3583"></span></div>`
/** `rows`: what a flow adds, before the last group. */
export const monitorMenu = (rows = [], note = 'Checkout is slower than its objective. Start with the traces of the slowest route.') => menu(act('more', 'More about this monitor'), 'This monitor', [[note, 'note'], ['-'], ['Check now', '', 'R'], ['Show the graph as text'], ...rows, ['-'], ['Copy for an agent'], ['Copy link']])
const until = (t) => `Nobody is told until ${t}. viz goes on checking.`
/** `on`: it is silenced already, so the menu can also end that. */
export const silenceMenu = (on = false) => menu(button('Silence…'), 'Silence for', [...(on ? [['Silenced until 16:16.', 'note'], ['End the silence now'], ['-']] : []),
  ...[['15 min', '15:31'], ['1 h', '16:16'], ['4 h', '19:16']].map(([w, t]) => [w, 'radio', w === '1 h', '', [`Silence for ${w}`, until(t)]]), ['-'], [until('16:16'), 'note'], ['Silence for 1 h', 'confirm']])
/** The first act of a monitor and its opposite: the button keeps the room of the longer word, so neither it nor its neighbours move. */
const OPPOSITE = keeps('Remove acknowledgement')
export const acknowledge = () => button('Acknowledge', `data-tone="blue" data-lead ${OPPOSITE}`), acknowledged = () => button('Remove acknowledgement', `data-lead ${OPPOSITE}`)
/** `first`: the act the view is opened for; `silence`: only where there is something to silence, 'on' where it is silenced; `acts`: in the place of the
    whole row; `said`: what has become true since the page opened. */
export const monitor = ({ title, state, line, first = '', silence = true, age = `Checked ${q('20 s')} ago`, at = {}, graph, columns = causes + happened() + watches, acts, menu: rows, note, said }) => bar({ at: 'Monitors', ...at }) + '\n' + view(`${head({ title, state, line, said, acts: acts ?? `${aged(age)}${first}${silence ? silenceMenu(silence === 'on') : ''}${monitorMenu(rows, note)}` })}
  ${graph ?? panel({ title: 'p99 by route', unit: 'ms', span: 12, body: chart('latency', { plot: 'watch', watch: true, states: bars, shade: 'none', view: 'monitor' }), control: range() })}
  <div class="vz-columns">${columns}</div>`)
export const NOW912 = (m) => `${mark(m)}POST /v2/orders is ${q('912 ms')}, above ${q('500 ms')}`
export const FIRED = `Firing for ${q('2 h 9 min')}, since 13:07.`

// ---- the two lists ----
export const listHead = ({ title, line, field: f, also = '', acts = '', more }) => head({ title, line, acts: `${acts}<input class="vz-input vz-wide" type="search" aria-label="${f}${also}" placeholder="${f}">${reading()}${more}` })
export const listMenu = (name, rows = []) => menu(act('more', 'More about this list'), name, [['Read again', '', 'R'], ['Show as text'], ['Copy for an agent'], ['Copy link'], ...rows])
// six columns, or a sentence in one of them: more than fits 640 px, so such a list folds below 1200 px
const LONG = 'data-fit data-fold="wide"'
const table = (label, heads, rows, attrs = 'data-fit data-fold') => `<div class="vz-table-wrap"><table class="vz-table" ${attrs} role="table" aria-label="${label}"><thead><tr role="row">${heads.map(([w, a = '', cls = '']) => `<th role="columnheader" class="vz-label${cls ? ' ' + cls : ''}"${a ? ' ' + a : ''}>${w}</th>`).join('')}</tr></thead><tbody>${rows}
    </tbody></table></div>`
/** What needs somebody comes first: firing and nobody has it, not watching, firing and somebody has it, about to fire, silenced. */
export const FIRST = [
  ['checkout p99 latency', 'critical', `Firing ${q('2 h 9 min')}, nobody has it`, '912 ms', `above 500 ms for 5 min`, 'payments-oncall', 'payments'],
  ['Payments webhook errors', 'blind', 'Not watching: unknown function rate_over_time', '', 'above 1/s for 10 min', 'payments-oncall', 'payments'],
  ['ingest lag', 'ack', `Firing ${q('36 min')}, Sam has it`, '4 min 10 s', 'above 2 min for 10 min', 'platform-oncall', 'platform'],
  ['catalog error rate', 'warn', `Above for ${q('4 min')} of 10`, '1.3%', 'above 1% for 10 min', 'storefront-oncall', 'storefront'],
  ['batch export failures', 'silenced', 'Silenced until 16:00 by Sam', '7/h', 'above 5/h for 1 h', 'platform-oncall', 'platform']]
export const QUIET = `api gateway errors|0.4%|above 2% for 5 min|platform-oncall|platform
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
/** A value with its unit, each row its own unit: not a column of figures to compare, so it stands at the left, where its row is read. */
export const monitorRow = ([n, s, w, v, t, r, o]) => `
      <tr role="row"><td role="cell" data-key>${link(n, s === 'blind' ? 'monitor-blind.html' : s === 'ok' ? 'monitor-quiet.html' : 'monitor.html')}</td><td role="cell" data-line>${status(s, w)}</td><td role="cell" class="vz-num" data-priority="1">${v ? q(v) : ''}</td><td role="cell" data-line data-label="Threshold">${t}</td><td role="cell" data-label="Tells">${r}</td><td role="cell" data-label="Owner">${o}</td></tr>`
export const monitorTable = (rows = [...FIRST, ...QUIET]) => table('Monitors, what needs attention first', [['Monitor'], ['State'], ['Now', 'data-priority="1"'], ['Threshold'], ['Tells'], ['Owner']], rows.map(monitorRow).join(''), LONG)
/** `acts`: more acts for the head's row; `menu`: more rows for its menu. */
export const monitors = (o = {}) => bar({ at: 'Monitors', ...o.bar }) + '\n' + view(`${listHead({ title: 'Monitors', line: o.line ?? '34 monitors. 2 firing, 1 not watching, 1 about to fire, 1 silenced, 29 quiet.', field: 'Name or owner', also: ', or who is told', acts: segments('Show', ['All', 'Need attention', 'Silenced'], 'All'), more: (o.acts ?? '') + listMenu('Monitors', o.menu) })}
  ${o.table ?? monitorTable()}`)

export const BOARDS = `Ingest pipeline|Does everything we receive get stored, and how late is it?|platform|service|17 Nov by Sam|11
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
export const boardRow = ([n, p, o, t, c, k]) => `
      <tr role="row"><td role="cell" data-key>${link(n, 'dashboard.html')}</td><td role="cell" data-line>${p}</td><td role="cell" data-label="Owner">${o}</td><td role="cell" data-label="Tag">${t}</td><td role="cell" data-priority="1">${c.replace(/^(.*?) by (.*)$/, `${q('$1')}<span class="vz-wide"> by $2</span>`)}</td><td role="cell" class="vz-num vz-right" data-label="Panels">${k}</td></tr>`
export const boardTable = (rows = BOARDS) => table('Dashboards', [['Dashboard'], ['What it answers'], ['Owner'], ['Tag'], ['Changed', 'data-priority="1"'], ['Panels', '', 'vz-right']], rows.map(boardRow).join(''), LONG)
export const dashboards = (o = {}) => bar({ at: 'Dashboards', ...o.bar }) + '\n' + view(`${listHead({ title: 'Dashboards', line: o.line ?? '24 dashboards, the last changed first.', field: 'Name, purpose or owner', acts: menu(button(`<span class="vz-button-name">Tag</span>all${icon('chevron-down')}`), 'Tag', ['all', 'business', 'databases', 'hosts', 'network', 'service'].map((t) => [t, 'radio', t === 'all']), { end: false }), more: (o.acts ?? '') + listMenu('Dashboards', o.menu) })}
  ${o.table ?? boardTable()}`)

// ---- settings ----
export const KEYROWS = [['dana-laptop', 'Read, write, admin', '4 Nov by Dana', '4 s ago', true], ['grafana', 'Read', '2 Apr by Dana', '1 min ago'], ['prod collectors', 'Write', '12 Mar by Sam', '4 s ago'], ['staging collectors', 'Write', '18 Nov by Dana', 'Never'], ['incident-agent', 'Read, write', '3 Sep by Kim', '2 h ago']]
export const keyRow = ([n, s, m, u, you]) => `
      <tr role="row"><td role="cell" data-key>${you ? `<span>${n} <span class="vz-secondary">(yours)</span></span>` : n}</td><td role="cell">${s}</td><td role="cell" data-label="Made">${m}</td><td role="cell" data-priority="1">${q(u)}</td><td role="cell" class="vz-row-actions">${menu(`<button class="vz-button" data-icon data-size="sm" data-quiet data-tip aria-label="More about ${n}">${icon('more')}</button>`, n, [['Replace…'], ['Turn off'], ['-'], ['Delete…']])}</td></tr>`
export const keyTable = (rows = KEYROWS) => table('Keys of acme-prod', [['Name'], ['May'], ['Made'], ['Last used', 'data-priority="1"'], ['<span class="vz-sr">Acts</span>']], rows.map(keyRow).join(''))
/** `sections`: more of them, under the keys. */
export const settings = (o = {}) => bar({ at: '', ...o.bar }) + '\n' + view(`${head({ title: 'Settings', line: o.line ?? 'You are signed in to acme-prod with the key dana-laptop, which may read, write and administer.', acts: button('Sign out') })}
  <div class="vz-beside"><div class="vz-stack"><section class="vz-section"><div class="vz-section-head"><h2 class="vz-section-title">Keys</h2><div class="vz-controls">${button('New key', 'data-tone="blue"')}</div></div>
    ${o.keys ?? keyTable()}<p class="vz-secondary">A key is shown once, when it is made. Nobody can read it afterwards, viz included.</p></section>${o.sections ?? ''}</div>
    <div class="vz-stack"><section class="vz-section"><div class="vz-section-head"><h2 class="vz-section-title">Theme</h2></div>${segments('Theme', ['System', 'Light', 'Dark'], 'System')}</section>
    <section class="vz-section"><h2 class="vz-section-title">API</h2><dl class="vz-kv"><dt>Address</dt><dd><code class="vz-code">https://viz.example.com</code></dd><dt>Version</dt><dd>1.18.0</dd></dl><ul class="vz-links"><li>${out('Send data')}</li><li>${out('Connect an agent')}</li></ul></section></div></div>`)

// ---- to start from, where there is nothing yet ----
export const start = (rows) => table('To start from', [['Start from'], ['It shows'], ['Drawn from'], ['<span class="vz-sr">Act</span>', 'data-priority="1"']], rows.map(([n, w, f, a]) => `
      <tr role="row"><td role="cell" data-key>${n}</td><td role="cell">${w}</td><td role="cell">${f}</td><td role="cell" data-priority="1">${a}</td></tr>`).join(''), LONG)
