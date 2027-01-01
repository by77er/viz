// Writes the previews of a view's parts (project/components/<Name>/preview.html) from src/parts.mjs, the markup the composed screens are
// made of too, so a preview cannot show an anatomy that no screen has. The other components' previews are written by hand.
//   node tools/previews.mjs [--root <copy of design-system>] [--check]     --check: fails when a file is not what this writes
// Run by npm run build. Every state a part has stands in its preview once; the page's own width decides which layout it takes, so the narrow
// one is seen at 400 px (tools/audit.mjs, tools/shots.mjs).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { sprite, bar, range, head, statement, panel, number, menuRows, icon, act, button, menu, segments, mark, status, q, code, link, searchBox, found, entry, wall, wallNumber, wallChart, missing, reading, fresh, ICONS } from '../src/parts.mjs'
const args = process.argv.slice(2), root = resolve(args.includes('--root') ? args[args.indexOf('--root') + 1] : new URL('..', import.meta.url).pathname) + '/', check = args.includes('--check')

const PAD = 'body{padding:var(--space-6)}@media (max-width:639px){body{padding:var(--space-4)}}' // token-lint-ignore: a page's own padding; a media query cannot read breakpoint-narrow from a token
const doc = (group, height, body, { pad = true, style = '' } = {}) => `<!-- @dsCard group="${group}" height=${height} -->
<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}${pad ? PAD : ''}${style}</style></head><body class="vz">
<!-- Written by tools/previews.mjs from src/parts.mjs. Do not edit. -->
${/href="#i-/.test(body) ? sprite + '\n' : ''}${body}
</body></html>
`
const view = (...parts) => `<div class="vz-view">${parts.join('\n')}</div>`
/** A plot that stands still, for a preview that is about what is round it: three gridlines, the axis and lines from numbers between 0 and 1. */
const still = (...lines) => `<svg class="vz-plot" viewBox="0 0 600 300" preserveAspectRatio="none" aria-hidden="true">${[1, 100, 200].map((y) => `<line class="vz-gridline" x1="0" x2="600" y1="${y}" y2="${y}"/>`).join('')}<line class="vz-baseline" x1="0" x2="600" y1="299" y2="299"/>${lines.map((v, i) => `<path class="vz-line" data-series="${i + 1}" d="${v.map((p, k) => `${k ? 'L' : 'M'}${Math.round((k / (v.length - 1)) * 600)} ${Math.round(299 - p * 298)}`).join('')}"/>`).join('')}</svg>`
const flat = (at, d, k) => Array.from({ length: 61 }, (_, i) => at + d * Math.sin(i * k) * Math.cos(i * 0.7)), rose = (a, b) => flat(0.33, 0.01, 2.3).map((v, i) => (i < 38 ? v : Math.min(b, a + (i - 38) * 0.05) + 0.02 * Math.sin(i * 1.9)))
const LAT_ROSE = rose(0.38, 0.91), LAT_FLAT = flat(0.33, 0.03, 1.7), ERR_ROSE = rose(0.02, 0.95).map((v, i) => (i < 38 ? 0.01 : v))
const demo = (name, rows, notes = 1) => `<div class="vz-chart" data-demo="${name}" data-view="parts-${name}" style="--legend-rows:${rows};--legend-notes:${notes}"></div>`
const previews = {}
const add = (name, make) => { fresh(name.toLowerCase()); previews[name] = make() }

// the last one has the longest name a tenant may have (64 characters): the name gives way, not what stands beside it
add('Bar', () => doc('Navigation', 380, `<div class="vz-stack">
${[bar({ at: 'Dashboards', skip: false }), bar({ at: 'Monitors', nobody: 0, skip: false }), bar({ at: 'Explore', firing: 0, blind: 1, skip: false }), bar({ at: '', firing: 0, skip: false }), bar({ at: 'Dashboards', tenant: 'northwind-payments-production-eu-central-checkout-and-refunds-01', skip: false })].join('\n')}
<header class="vz-bar"><a class="vz-bar-home" href="#" aria-label="viz, home">${icon('viz', 'vz-logo')}<span>viz</span></a><nav class="vz-bar-nav" aria-label="Sections, before sign-in"><a href="#">Explore</a><a href="#">Dashboards</a><a href="#">Monitors</a></nav></header>
</div>`, { pad: false }))

const dashMenu = menu(act('more', 'More about this dashboard'), 'Checkout overview', [['Is checkout healthy, and if not, is it traffic, errors, latency or a dependency?', 'note'], ['-'], ['Read again', '', 'R'], ['Full screen', '', 'F'], ['Show as text'], ['Copy link'], ['-'], ['Edit']])
const dashActs = (age, old) => `${reading(age, old)}${range()}<span class="vz-wide">${act('full-screen', 'Full screen')}</span>${dashMenu}`
const firing = statement(`${mark('critical')}Firing: ${link('checkout p99 latency')} is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Nobody has it.`) + ' ' + statement(`${mark('ack')}${link('ingest lag')} is ${q('4 min 10 s')}. Sam has it.`)
const OPPOSITE = 'data-room="Remove acknowledgement"' // the act keeps the room of the longer of its two words, so the others stay where they are when it is pressed
const monitorMenu = () => menu(act('more', 'More about this monitor'), 'This monitor', [['Check now', '', 'R'], ['Copy link']])
const variable = (name, value, options) => menu(button(`<span class="vz-button-name">${name}</span>${value}${icon('chevron-down')}`), name, options.map((o) => [o, 'radio', o === value]), { cls: 'vz-wide' })
// Explore has no name on the screen: its question stands in the head's place
const ask = (query, says = '') => `<div class="vz-ask"><div class="vz-explore-row"><nav class="vz-segmented" aria-label="What to explore"><a href="#" aria-current="page">Metrics</a><a href="#">Logs</a><a href="#">Traces</a></nav><div class="vz-head-acts">${menu(button(`<span class="vz-button-name">Step</span>${q('6 min')}${icon('chevron-down')}`), 'Step', [['Automatic, 6 min here', 'radio', true], ['1 min', 'radio'], ['1 h', 'radio']], { cls: 'vz-wide' })}${range({ shares: true })}</div></div>
<div class="vz-explore-row"><div class="vz-field"><div class="vz-query" data-wrap data-edit role="textbox" aria-multiline="true" tabindex="0" aria-label="Query"${says ? ' aria-invalid="true"' : ''}><div>${query}</div></div>${says}</div><div class="vz-head-acts">${button('Run query', 'data-tone="blue" data-lead')}${menu(act('more', 'More about this query'), 'This query', [['Show as chart', 'radio', true, 'vz-narrow'], ['Show as table', 'radio', false, 'vz-narrow'], ['-', '', '', 'vz-narrow'], ['Step and unit…', '', '', 'vz-narrow'], ['-', '', '', 'vz-narrow'], ['Copy link'], ['Copy for an agent']])}</div></div></div>`
const answer = (words) => `<div class="vz-answer"><p role="status">${words}</p><span class="vz-wide">${segments('Show as', ['Chart', 'Table', 'Text', 'JSON'], 'Chart')}</span>${button('Add to dashboard', '', 'vz-wide')}</div>`
add('View', () => doc('Navigation', 960, [
  view(head({ title: 'Checkout overview', line: 'Is checkout healthy, and if not, is it traffic, errors, latency or a dependency?', acts: dashActs() })),
  view(head({ title: 'Checkout overview', line: firing, acts: dashActs() })),
  view(head({ title: 'Checkout overview', vars: variable('Environment', 'prod', ['prod', 'staging', 'dev']) + variable('Region', 'eu-west-1', ['all', 'eu-west-1', 'us-east-1']) + menu(button(`prod, eu-west-1${icon('chevron-down')}`), 'What the dashboard shows', [['Environment', 'note'], ['prod', 'radio', true], ['staging', 'radio'], ['dev', 'radio'], ['-'], ['Region', 'note'], ['all', 'radio'], ['eu-west-1', 'radio', true], ['us-east-1', 'radio']], { cls: 'vz-narrow' }), line: 'Is checkout healthy, and if not, is it traffic, errors, latency or a dependency?', acts: dashActs() })),
  view(head({ title: 'Checkout overview', line: `viz did not answer in ${q('10 s')}. What is on screen stays, and it is read again every ${q('30 s')}.`, acts: dashActs(`Not updated for ${q('5 min')}`, true) })),
  view(head({ title: 'Checkout overview', line: `<span role="status">Showing 09:16 to 15:16, the previous range. 7 of 11 panels answered.</span>&ensp;${button('Cancel', 'data-size="sm"')}`, acts: dashActs('') })),
  view(head({ title: 'checkout p99 latency', state: `${mark('critical')}POST /v2/orders is ${q('912 ms')}, above ${q('500 ms')}`, line: `Firing for ${q('2 h 9 min')}, since 13:07. <b>Nobody has it yet.</b> payments-oncall is told again at 17:07.`, acts: `${button('Acknowledge', `data-tone="blue" data-lead ${OPPOSITE}`)}${button('Silence…')}${monitorMenu()}` })),
  view(head({ title: 'checkout p99 latency', state: `${mark('ack')}POST /v2/orders is ${q('912 ms')}, above ${q('500 ms')}`, line: `Firing for ${q('2 h 9 min')}, since 13:07. <b>You have it since 15:16.</b> Nobody is told again while you do.`, acts: `${button('Remove acknowledgement', `data-lead ${OPPOSITE}`)}${button('Silence…')}${monitorMenu()}` })),
  view(head({ title: 'checkout p99 latency', state: `${mark('critical')}POST /v2/orders is ${q('912 ms')}, above ${q('500 ms')}`, line: `<span role="alert">${mark('critical')}<b>Not acknowledged:</b> viz did not answer in ${q('10 s')}. Notifications go on.</span>&ensp;${button('Try again', 'data-size="sm"')}`, acts: `${button('Acknowledge', `data-tone="blue" data-lead ${OPPOSITE}`)}${button('Silence…')}${monitorMenu()}` })),
  view(ask('<span class="vz-query-word">sum by</span> (route) (<span class="vz-query-word">rate</span>(<b>http_requests_total</b>{service="checkout-api"}[5m]))'), answer(`3 series. Highest: GET /v2/cart/{id}, ${q('861 req/s')} at 11:40.`)),
  view(ask('<span class="vz-query-word">sum by</span> (route) (<span class="vz-query-error">rat</span>(<b>http_requests_total</b>{service="checkout-api"}[5m]))', `<p class="vz-help" data-error role="alert">${mark('critical')}There is no function ${code('rat')}.&ensp;${button('Use rate', 'data-size="sm"')}</p>`), answer("<b>The previous query's result.</b> 3 series, read at 15:14.")),
].join('\n'), { pad: false }))

add('Range', () => doc('Inputs', 560, `<div class="vz-stack">
<div class="vz-controls">${range()}${range({ words: '17 Nov 09:16 to 15:16', from: '17 Nov 09:16', to: '17 Nov 15:16', now: false, earlier: '06:16 to 12:16', later: '12:16 to 18:16' })}${range({ words: '17 Nov 21:00 to 18 Nov 03:00', from: '17 Nov 21:00', to: '18 Nov 03:00', now: false, earlier: '18:00 to 00:00', later: '00:00 to 06:00' })}</div>
<div class="vz-controls" data-top>${[{}, { words: '18 Nov 13:02 to 13:20', from: '18 Nov 13:02', to: '18 Nov 13:20', now: false, back: 'Back to Last 6 h', reads: '18 min' }, { words: '18 Nov 15:16 to 09:16', from: '18 Nov 15:16', to: '18 Nov 09:16', now: false, error: 'To is before From. Set From earlier, or To later.' }].map((o) => range({ ...o, only: true })).join('')}</div>
</div>`, { style: '.vz-stack{container-type:inline-size}[data-top]{align-items:flex-start;gap:var(--space-6)}' }))

add('Icon', () => doc('Actions', 210, `<div class="vz-stack">
<div class="vz-controls">${ICONS.map(([n, name]) => act(n, name)).join('')}</div>
<div class="vz-controls">${ICONS.map(([n, name]) => act(n, name, 'data-size="sm" data-quiet')).join('')}</div>
<div class="vz-controls">${act('chevron-right', 'Later: this range ends now', 'disabled')}${button(`${icon('clock')}Last 6 h${icon('chevron-down')}`)}${button(`${icon('plus')}New key`, 'data-tone="blue"')}<a class="vz-link" href="#">Runbook: Checkout latency ${icon('external')}</a><span class="vz-tooltip" role="tooltip">Earlier: 06:16 to 12:16</span></div>
</div>`))

const chartRow = (o) => panel({ title: 'Latency by route, p99', unit: 'ms', desc: 'One route above the line means a slow dependency; all of them mean the service itself.', facts: 'Each point is the highest of 6 min.', ...o })
add('Panel', () => doc('Data', 1500, `<div class="vz-dashboard"><div class="vz-grid">
${chartRow({ body: demo('s3', 3) })}
${chartRow({ title: 'Requests by service', unit: 'req/s', note: ['warn', `Not updated for ${q('5 min')}`], facts: 'Read at 15:11. Three attempts since then were not answered.', body: demo('s8', 8) })}
${chartRow({ title: 'Errors by route', unit: '% of requests', note: ['critical', 'No answer'], body: missing(`The query was stopped after ${q('10 s')}. A shorter range, or one route instead of all, answers sooner.`, button('Try again', 'data-size="sm"') + button('Open in Explore', 'data-size="sm" data-quiet')) })}
${chartRow({ title: 'Dependencies, p99', note: ['', 'Previous range'], body: missing('Nothing arrived in this range. It was last received on 17 Nov 23:40.', button('Show the last 24 h', 'data-size="sm"')) })}
<section class="vz-panel"><div class="vz-panel-row"><h3 class="vz-panel-title">Routes</h3><span class="vz-panel-unit">slowest first</span></div>
  <div class="vz-panel-body"><div class="vz-progress"><div class="vz-progress-track" role="progressbar" aria-label="Query" aria-valuemin="0" aria-valuemax="6" aria-valuenow="4" aria-valuetext="4 of 6 shards"><div class="vz-progress-bar" data-fraction="0.667"></div></div><div class="vz-progress-text"><span role="status">Read 4 of 6 shards</span><span class="vz-qty" data-running aria-hidden="true">2.2 s</span><button class="vz-progress-action">Cancel</button></div></div>
    <p class="vz-table-caption">3 of 41 routes, slowest first</p>
    <div class="vz-table-wrap"><table class="vz-table" data-fit><thead><tr><th class="vz-label">Route</th><th class="vz-label vz-right">Requests, req/s</th><th class="vz-label vz-right">p99, ms</th></tr></thead><tbody>
      <tr><td data-key>POST /v2/orders</td><td class="vz-num vz-right">212.4</td><td class="vz-num vz-right">912</td></tr>
      <tr><td data-key>GET /v2/cart/{id}</td><td class="vz-num vz-right">842.6</td><td class="vz-num vz-right">315</td></tr>
      <tr><td data-key>GET /v2/products</td><td class="vz-num vz-right">229.0</td><td class="vz-num vz-right">117</td></tr>
    </tbody></table></div></div></section>
<section class="vz-panel"><div class="vz-panel-row"><h3 class="vz-panel-title">A panel's menu, open</h3></div><div class="vz-controls"><div class="vz-menu" role="menu" aria-label="Latency by route, p99">${menuRows([['One route above the line means a slow dependency; all of them mean the service itself.', 'note'], [`Each point is the highest of ${q('6 min')}.`, 'note'], ['-'], ['Open in Explore'], ['Open alone'], ['Show as a table'], ['Show as text'], ['Copy link']])}</div></div></section>
</div>
<section class="vz-group"><h2 class="vz-group-title">Pods</h2><div class="vz-grid">${panel({ title: 'CPU by pod', unit: 'cores', level: 3, body: missing('Nobody has sent this metric yet.', button('Show how', 'data-size="sm"')) })}${panel({ title: 'Memory by service', unit: 'MiB', level: 3, body: demo('bytes', 3, 0) })}</div></section></div>
<script>
/* A measured bar is a fraction set by script from the real numerator and denominator; no preview writes its length. */
document.querySelectorAll(".vz-progress-bar[data-fraction]").forEach((b) => { b.style.transform = "scaleX(" + b.dataset.fraction + ")" })
</script>`))

add('Stat', () => doc('Data', 260, `<div class="vz-dashboard"><div class="vz-grid">
${number({ title: 'Orders, p99', value: '912', unit: 'ms', line: 'M1 26 13 25 25 26 37 24 49 25 61 24 73 21 78 12 88 8 100 6 112 5 124 5 131 4', state: 'critical', says: `Above ${q('500 ms')} since 13:02`, desc: 'One POST /v2/orders in a hundred takes longer than this.' })}
${number({ title: 'Errors', value: '0.08', unit: '%', line: 'M1 18 13 20 25 17 37 19 49 18 61 20 73 17 88 19 100 18 112 19 124 17 131 18', state: 'ok', says: 'Under 1%', desc: 'Server errors as a share of all requests.' })}
${number({ title: 'Requests', value: '1,284', unit: 'req/s', says: `Mean of the last ${q('5 min')}`, desc: 'All requests to checkout-api.' })}
${number({ title: 'Error budget left', value: '61.4', unit: '%', state: 'critical', says: `Gone in ${q('1 d 2 h')}, read ${q('5 min')} ago`, desc: 'What is left of the failures that 99.9% over 30 days allows.' })}
${number({ title: 'Checkout traffic', value: '–', state: 'unknown', says: 'No answer since 15:11', desc: 'All requests to checkout-api.' })}
${number({ title: 'Orders today', value: '18,402', says: 'Since 00:00, UTC', desc: 'Orders placed today.' })}
</div></div>`))

// what stands on a dashboard, and in a list, while somebody changes it
const strip = (width) => `${button('Move', 'data-size="sm" data-quiet')}${menu(button(`${width}${icon('chevron-down')}`, 'data-size="sm" data-quiet'), 'Width', ['Quarter', 'Third', 'Half', 'Full'].map((w) => [w, 'radio', w === width]), { end: false })}${button('Edit', 'data-size="sm" data-quiet')}${button('Remove', 'data-size="sm" data-quiet')}`
const drawn = (...lines) => `<div style="--chart-plot:var(--plot-sm)">${still(...lines)}</div>` // a plot alone: it has no legend whose room a chart would keep
add('Arrange', () => doc('Data', 900, view(`${head({ title: 'Checkout overview', line: 'Nobody else sees what you change until you save it.', acts: `<span class="vz-wide">${button('3 changes')}</span><span class="vz-wide">${act('undo', 'Undo: Error budget left removed')}</span><span class="vz-wide">${act('redo', 'Redo: nothing to redo', 'disabled')}</span><span class="vz-wide">${button('Discard')}</span>${button('Save', 'data-tone="blue" data-lead')}` })}
<div class="vz-dashboard vz-stack"><div class="vz-grid">
${panel({ title: 'Latency by route, p99', unit: 'ms', note: ['', 'Changed'], strip: strip('Half'), body: drawn(LAT_ROSE, LAT_FLAT) })}
${panel({ title: 'Errors by route', unit: '% of requests', strip: strip('Half'), attrs: 'data-moving', body: drawn(ERR_ROSE) })}
${panel({ title: 'Queue depth', note: ['', 'New'], strip: strip('Half'), attrs: 'data-drop="after"', body: drawn(LAT_FLAT) })}
${panel({ title: 'Dependencies, p99', unit: 'ms', strip: strip('Half'), body: drawn(LAT_ROSE) })}
</div>
<div class="vz-table-wrap"><table class="vz-table" data-fit role="table" aria-label="Who is told"><thead><tr role="row"><th role="columnheader" class="vz-label">When a monitor of</th><th role="columnheader" class="vz-label">Tell</th></tr></thead><tbody>
  <tr role="row"><td role="cell" data-key>payments</td><td role="cell">payments-oncall</td></tr>
  <tr role="row" data-drop="after"><td role="cell" data-key>platform</td><td role="cell">platform-oncall</td></tr>
  <tr role="row" data-moving><td role="cell" data-key>storefront</td><td role="cell">storefront-oncall</td></tr>
</tbody></table></div></div>`), { pad: false }))

const rows = found, box = (typed, body) => searchBox({ typed, body, dialog: false })
add('Search', () => doc('Overlays', 720, `<div class="vz-dashboard"><div class="vz-grid">
<div data-span="6">${box('', rows('Need attention', [[mark('critical'), 'checkout p99 latency', `${q('912 ms')}, above ${q('500 ms')}, nobody has it`, true], [mark('blind'), 'Payments webhook errors', 'not watching'], [mark('ack'), 'ingest lag', 'Sam has it']]) + rows('Commands', [['', 'Show the last 24 h', ''], ['', 'Full screen', '<kbd class="vz-kbd">F</kbd>']]))}</div>
<div data-span="6">${box('check', rows('Monitors', [[mark('critical'), '<b>check</b>out p99 latency', `${q('912 ms')}, above ${q('500 ms')}, nobody has it`, true], [mark('ok'), '<b>check</b>out traffic', `${q('1,284 req/s')}, quiet`]]) + rows('Dashboards', [['', '<b>Check</b>out overview', 'payments']]) + rows('Metrics and labels', [['', '<b>check</b>out_orders_total', 'Counter, 6 series']]))}</div>
<div data-span="6">${box('chekout', '<p class="vz-search-none">Nothing is called “chekout”. Looked in 34 monitors, 24 dashboards and 214 metrics.</p>' + rows('Commands', [['', 'Search logs for “chekout”', 'in the last 6 h', true], ['', 'Search traces for “chekout”', 'in the last 6 h']]))}</div>
<div data-span="6">${box('queue', rows('Monitors', [[mark('ok'), '<b>queue</b> age, email', `${q('3 s')}, quiet`, true], [mark('ok'), '<b>queue</b> depth, order.created', '14, quiet']]) + '<p class="vz-search-none" role="status">Still looking in the metrics.</p>')}</div>
</div></div>`))

add('Entry', () => doc('Pages', 620, `<div class="vz-dashboard"><div class="vz-grid">
<div data-span="6">${entry({ title: 'See what your services are doing', lead: 'Metrics, logs and traces on one page, and a monitor that tells you when to look.', only: true })}</div>
<div data-span="6">${entry({ title: 'Sign in to open this monitor', lead: 'Somebody sent you a link into a viz. You go straight there with a key of the same tenant.', value: 'viz_xxxxxxxxxxxxxxxxxxxx', refused: 'This key does not work any more. It was deleted or replaced, or it belongs to another viz.', only: true })}</div>
</div></div>`))

const LATENCY = still(LAT_ROSE, LAT_FLAT, flat(0.12, 0.008, 2.9)), ERRORS = still(ERR_ROSE, flat(0.012, 0.003, 1.3), flat(0.006, 0.002, 2.1))
const LAT = [['1', 'POST /v2/orders', '912'], ['2', 'GET /v2/cart/{id}', '315'], ['3', 'GET /v2/products', '117']]
add('Wall', () => doc('Pages', 1500, `<div class="vz-stack">
<div class="vz-wall-frame">${wall({ tag: 'div', title: 'Checkout overview', time: '15:16', state: 'critical', band: `<p>${mark('critical')}Firing: <b>checkout p99 latency</b> is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Nobody has it.</p><p>${mark('ack')}ingest lag: Sam has it.</p>`, numbers: wallNumber('Requests', '1,284', 'req/s', '', 'Mean of 5 min') + wallNumber('Errors', '1.69', '%', 'warn', 'Above 1%') + wallNumber('Orders, p99', '912', 'ms', 'critical', 'Above 500 ms') + wallNumber('Error budget left', '61.4', '%', 'critical', 'Gone in 1 d 2 h'), charts: wallChart('Latency by route, p99', 'ms', LATENCY, LAT) + wallChart('Errors by route', '% of requests', ERRORS, [['1', 'POST /v2/orders', '9.8'], ['2', 'GET /v2/cart/{id}', '0.1'], ['3', 'GET /v2/products', '&lt; 0.1']]), foot: ['acme-prod, Wed 18 Nov, UTC. The last 6 h.', 'Updated 12 s ago. Page 1 of 3.'] })}</div>
<div class="vz-wall-frame">${wall({ tag: 'div', title: 'Checkout overview', time: '15:16', band: `<p>${mark('ack')}checkout p99 latency is ${q('912 ms')}, above ${q('500 ms')} since 13:02. Dana has it since 13:11.</p>`, numbers: wallNumber('Requests', '1,284', 'req/s', '', 'Mean of 5 min') + wallNumber('Errors', '1.69', '%', 'warn', 'Above 1%') + wallNumber('Orders, p99', '912', 'ms', 'critical', 'Above 500 ms') + wallNumber('Error budget left', '61.4', '%', 'critical', 'Gone in 1 d 2 h'), charts: wallChart('Latency by route, p99', 'ms', LATENCY, LAT) + wallChart('Errors by route', '% of requests', ERRORS, [['1', 'POST /v2/orders', '9.8'], ['2', 'GET /v2/cart/{id}', '0.1'], ['3', 'GET /v2/products', '&lt; 0.1']]), foot: ['acme-prod, Wed 18 Nov, UTC. The last 6 h.', 'Not updated for 5 min. Trying again.'] })}</div>
</div>`))

const stale = []
for (const [name, html] of Object.entries(previews)) { const dir = `${root}project/components/${name}/`, f = dir + 'preview.html', was = existsSync(f) ? readFileSync(f, 'utf8') : null; if (was === html) continue
  if (check) stale.push(name); else { mkdirSync(dir, { recursive: true }); writeFileSync(f, html) } }
if (stale.length) { console.error(`previews not as tools/previews.mjs writes them: ${stale.join(', ')}. Run npm run build`); process.exit(1) }
console.log(`${Object.keys(previews).length} previews of a view's parts ${check ? 'are as tools/previews.mjs writes them' : 'written'}`)
