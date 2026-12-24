/* Writes the screens of the flows (screens/*.html) from the parts of version 10. Run it after a change; `--check` fails if a file is not what it
   writes. One clock and one incident, those of all composed screens: Wednesday 18 Nov 2026, 15:16 UTC, acme-prod, the key dana-laptop. */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import * as P from '../../src/parts.mjs'
import * as V from '../../reviews/system-v10/views.mjs'
import { week, lengths } from './facts.mjs'
const { bar, range, head, panel, fresh, icon, mark, status, q, time, link, act, button, menu, menuForm, segments, esc } = P
const { view, D, fn, nm, field: query } = V
const here = new URL('.', import.meta.url).pathname, check = process.argv.includes('--check')
const pages = {}, all = []
/** A screen: its name, its title, and a function that writes its body. All are written at the end, so the order of what stands here is free. */
const add = (name, title, write) => all.push([name, title, write])
/** The page of the composed screens, with its paths from here, and this directory's data and styles after theirs. */
const SHARED = '../../../reviews/system-v10/compositions/'
const page = (title, body) => P.page({ title: `${title} · viz`, body: body.replace(/href="([a-z0-9-]+)\.html"/g, (whole, name) => (all.some(([n]) => n === name) ? whole : `href="${SHARED}${name}.html"`)), charts: true })
  .replace('Written by reviews/system-v10/compose.mjs', 'Written by flows/v10/compose.mjs')
  .replace('<link rel="stylesheet" href="../stand-in.css">', '<link rel="stylesheet" href="../../../reviews/system-v10/stand-in.css">\n<link rel="stylesheet" href="../screens.css">')
  .replace('<script src="../stand-in.js"></script>', '<script src="../../../reviews/system-v10/stand-in.js"></script><script src="../data.js"></script>')

// ---- fields ----
const input = (value, attrs = '') => `<input class="vz-input" value="${esc(value)}"${attrs ? ' ' + attrs : ''} autocomplete="off">`
const field = (label, control, help = '') => `<label class="vz-field"><span class="vz-label">${label}</span>${control}${help ? `<span class="vz-help">${help}</span>` : ''}</label>`
/** A label over a group: segments, or a sentence. */
const group = (label, control, help = '') => `<div class="vz-field"><span class="vz-label">${label}</span>${control}${help ? `<p class="vz-help">${help}</p>` : ''}</div>`
const text = (value, rows = 2) => `<textarea class="vz-input" rows="${rows}">${esc(value)}</textarea>`
const select = (options, at, attrs = '') => `<select class="vz-select"${attrs ? ' ' + attrs : ''}>${options.map((o) => `<option${o === at ? ' selected' : ''}>${o}</option>`).join('')}</select>`
/** A chart that data.js knows. `past`: what is past the threshold is filled, the highest point is named. */
const chart = (name, { plot = 'frame', legend = 'line', past = false } = {}) => `<div class="vz-chart" data-size="sm" data-flow="${name}" data-view="flows-${name}-${plot}" data-plot="${plot}" data-legend="${legend}"${past ? ' data-past' : ''}></div>`

// ---- the frame: Explore's query and result at the left, what a panel or a monitor adds to them at the right ----
/** What is wrong with a field, or worth knowing about it: a mark and a sentence, and the act that helps at its end. */
const says = (state, words, fix = '') => `<p class="vz-help" data-error>${mark(state)}${words}${fix ? ` ${button(fix, 'data-size="sm"')}` : ''}</p>`
/** The head of what is being changed stays in sight while the page scrolls: what is true now, and Save, are never out of reach. */
const stays = (html) => html.replace('<header class="vz-head">', '<header class="vz-head flows-stays">')
/** One structure for a panel and a monitor, new or changed. Its three pieces have three builders: the head and the left are Explore's, the fields
    of a panel are the dashboards', those of a monitor the monitors'. `changed`: the query in the field is not the one that is drawn, so running it
    comes before saving. `wrong`: what is wrong with the query, under it. */
const frame = ({ title, line, save, to = '', back = 'explore.html', changed = false, query: ask, wrong = '', result, fields, name, when = {} }) => bar({ at: 'Explore' }) + '\n' + view(`${stays(head({ title, line, acts: range({ shares: true, ...when }) + button('Cancel', `data-to="${back}"`) + button(save, `${changed ? '' : 'data-tone="blue" '}data-lead${to ? ` data-to="${to}"` : ''}`) }))}
  <div class="vz-beside"><div class="vz-stack"><div class="vz-explore-row flows-ask"${changed || wrong ? ' data-open' : ''}><div class="vz-field">${ask}${wrong}</div><div class="vz-head-acts">${button('Run query', changed ? 'data-tone="blue"' : '')}</div></div>
    ${result}</div>
    <form class="vz-stack" aria-label="${name}">${fields}</form></div>`)
const STALE = (act) => `The chart shows the query before your last change. Run it to see what you ${act}.`
const detail = (summary, body, open = false) => `<details class="vz-details"${open ? ' open' : ''}><summary>${summary}</summary>${body}</details>`

// ---- a panel ----
const CONNECTIONS = `${fn('max by')} (pod) (${nm('payments_db_connections_busy')}{service="checkout-api"})`
const UNITS = ['Count', 'None', '%', 'ratio, shown as %', 's', 'ms', 'µs', 'bytes', 'bytes/s', 'req/s', 'errors/s', 'cores', '°C', 'USD']
const BUSY = 'payments-db connections busy, by pod'
const marked = (value, unit = '', i = 1, means = 'critical') => `<p class="vz-sentence" role="group" aria-label="Marked value ${i}">${select(['Above', 'Below'], 'Above', 'aria-label="Above or below"')} <span class="vz-qty">${input(value, 'size="4" inputmode="decimal" aria-label="Value"')}${unit ? ` ${unit}` : ''}</span> is ${select(['critical', 'a warning', 'worth knowing'], means, 'aria-label="What it means"')}</p>`
const addValue = `<div class="vz-controls">${button('Add a value', 'type="button" data-size="sm" data-quiet')}</div>`
const lookFields = (o = {}) => `${field('Title', input(o.title ?? BUSY))}
      ${o.answers === '' ? `<label class="vz-field"><span class="vz-label">What it answers</span><textarea class="vz-input" rows="2" aria-invalid="true"></textarea>${says('critical', 'Say what this panel answers. Readers find it in the panel’s menu.')}</label>` : field('What it answers', text(o.answers ?? 'How many of its 50 connections to payments-db does each pod of checkout-api use?'))}
      ${group('Shown as', segments('Shown as', ['Chart', 'Number', 'Table'], 'Chart'))}
      ${o.unit === '' ? `<label class="vz-field"><span class="vz-label">Unit</span>${select(['Choose one', ...UNITS], 'Choose one', 'aria-invalid="true"')}${says('critical', 'Say what is counted. If it has no unit, choose None.')}</label>` : field('Unit', select(UNITS, o.unit ?? 'Count'))}
      ${group('Marked values', o.marks ?? marked('45') + addValue)}
      ${detail('How it is drawn', `<div class="vz-stack">${group('As', segments('As', ['Lines', 'Areas', 'Bars'], 'Lines'))}${field('Names of the series', input(o.legend ?? '{{pod}}', 'data-mono'))}${field('At most', select(['8 series, the rest as one', '20 series'], '8 series, the rest as one'))}</div>`)}`
/** Which dashboard. Where on it is chosen on the dashboard itself, where the panel is seen among the others: the button goes there and takes it along. */
const whereField = () => `<div class="vz-field"><label class="vz-field"><span class="vz-label">Dashboard</span>${select(['Checkout overview', 'Ingest pipeline', 'Payments providers', 'Postgres', 'A new dashboard…'], 'Checkout overview')}</label>
      <div class="vz-controls">${button('Choose its place there', 'type="button" data-size="sm" data-to="panel-new-place.html"')}</div></div>`
const alone = (title, name, unit = '') => panel({ title, unit, span: 12, body: chart(name), control: ' ' })
const panelNew = (o = {}) => frame({ title: 'New panel', name: 'The panel', save: 'Add panel', to: 'panel-added.html', line: 'Goes to Checkout overview, at the end. Nobody else sees it until you add it.',
  query: query(CONNECTIONS), result: alone(BUSY, 'connections'), fields: whereField() + '\n      ' + lookFields(o.look), ...o })
add('panel-new', 'New panel', () => (panelNew()))
add('panel-query-changed', 'New panel, its query changed', () => (panelNew({ changed: true, line: STALE('add'),
  query: query(`${fn('max by')} (pod) (${nm('payments_db_connections_busy')}{service="checkout-api"} / ${nm('payments_db_connections_max')})`) })))
add('panel-refused', 'New panel, not added', () => (panelNew({ line: `${mark('critical')}Not added: 2 things to put right, ${link('What it answers')} and ${link('Unit')}.`,
  look: { answers: '', unit: '' } })))
add('panel-new-dashboard', 'New dashboard from a chart', () => (panelNew({ title: 'New dashboard', save: 'Make dashboard', to: 'dashboard-made.html', line: 'Begins with this panel. Nobody else sees it until you make it.',
  fields: `${field('Dashboard', select(['Checkout overview', 'Ingest pipeline', 'A new dashboard…'], 'A new dashboard…'))}
      ${field('Its name', input('checkout-api and payments-db'))}
      ${field('What it answers', text('Does checkout-api get the connections to payments-db that it needs?'))}
      <h2 class="vz-section-title">The panel</h2>
      ${lookFields()}` })))
add('panel-edit', 'Edit Latency by route, p99', () => (frame({ title: 'Edit Latency by route, p99', name: 'The panel', save: 'Save', to: 'dashboard-saved.html', back: 'dashboard.html',
  line: `In Checkout overview, drawn for prod and eu-west-1. Critical above ${q('450 ms')}, it was ${q('500 ms')}.`, query: query(V.P99.replace('{service="checkout-api"}[5m]', '{service="checkout-api", env="$env", region="$region"}[$__rate]')), result: alone('Latency by route, p99', 'latency-450', 'ms'),
  fields: lookFields({ legend: '{{route}}', title: 'Latency by route, p99', answers: 'How long 99 of 100 requests take on each route. The objective is 500 ms.', unit: 'ms', marks: marked('450', 'ms') + addValue }) })))

// ---- a monitor ----
const CART = `100 * ${fn('sum')}(${fn('rate')}(${nm('http_requests_total')}{service="cart", code=~"5.."}[5m])) / ${fn('sum')}(${fn('rate')}(${nm('http_requests_total')}{service="cart"}[5m]))`
const WEEK = { words: 'Last 7 d', from: '11 Nov 15:16', to: '18 Nov 15:16', earlier: '4 Nov 15:16 to 11 Nov 15:16', reads: '7 d' }
const KINDS = ['is above', 'is below', 'is unlike the last day', 'is unlike the same time yesterday', 'is unlike the same time last week', 'has jumped', 'fails too often']
const WHOM = ['payments-oncall', 'platform-oncall', 'storefront-oncall', 'search-oncall', 'whoever “Who is told” says', 'Add a receiver…']
const took = (min) => q(min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`), two = (n) => n.toFixed(2)
/** What it would have done, in one sentence: the answer that the frame is for. */
const would = (name) => { const { fired } = week(name), l = lengths(fired); return `In the last 7 days this would ${!l.times ? 'not have fired' : l.times === 1 ? `have fired once, for ${took(fired[0])}` : l.times === 2 ? `have fired twice, for ${took(fired[0])} and for ${took(fired[1])}` : `have fired ${l.times} times, the longest for ${took(l.longest)}`}.` }
/** The sentence that is the monitor. Each part in a field; the words between them make it readable aloud. */
const sentence = ({ who = 'payments-oncall', what = 'cart error ratio', each = '', verb = 'is above', number: n = '1', unit = '%', long = '10 min', rest } = {}) => `<p class="vz-sentence" role="group" aria-label="When it fires, and who is told">Tell ${select(WHOM, who, 'aria-label="Who is told"')} when <b>${what}</b>${each} ${select(KINDS, verb, 'aria-label="When"')}${rest ?? ` <span class="vz-qty">${input(n, `size="4" inputmode="decimal" aria-label="Threshold, ${unit}"`)} ${unit}</span> for ${input(long, 'size="7" aria-label="For how long"')}`}</p>`
const testRow = (answer = '') => `<div class="vz-controls">${button('Send a test', 'type="button" data-size="sm"')}${answer ? `<span role="status">${answer}</span>` : ''}</div>`
const URGENCY = (at = 'Urgent') => group('Urgency', segments('Urgency', ['Urgent', 'Can wait', 'For the record'], at))
const CHECKED = (labels = 'service=cart') => detail('How it is checked', `<div class="vz-stack">${field('Checked every', input('1 min', 'size="7"'))}${field('Goes on firing for', input('0 min', 'size="7"'), 'After it is over, so that one that comes and goes is told once.')}${field('Owner', input('payments'))}${field('Labels', input(labels, 'data-mono'))}</div>`)
const gaps = (name = 'week-1') => { const g = week(name).gaps; return g.length ? `${g.length === 1 ? '1 gap' : `${g.length} gaps`} in the last ${q('7 d')}, the longest ${took(Math.max(...g))}.` : `No gaps in the last ${q('7 d')}.` }
const COST = `<p class="vz-help">Each check reads the last ${q('10 min')}, the cheapest kind.</p>`
const monitorFields = (o = {}) => `<div class="vz-field">${sentence(o)}${o.note ?? `<p class="vz-help">For 99% of the week it was at most ${two(week('week-1').at99)}%.</p>`}</div>
      ${testRow(o.test)}
      ${o.name ?? field('Name', input(o.what ?? 'cart error ratio'))}
      ${field('What to say', text(o.say ?? 'More than 1% of the requests to cart fail. Look at what was deployed last, then at the payment provider.', 3))}
      ${o.runbook ?? field('Runbook', input('', 'type="url" placeholder="https://"'))}
      ${o.urgency ?? URGENCY()}
      ${field('When no data arrives', select(['Say nothing', 'Keep the last state', 'Tell after 10 min'], 'Keep the last state'), gaps(o.of))}
      ${CHECKED(o.labels)}
      ${COST}`
const watched = (title, unit, name) => panel({ title, unit, span: 12, body: chart(name, { legend: 'none', past: true }), control: ' ' })
const monitorNew = (o = {}) => frame({ title: 'New monitor', name: 'The monitor', save: 'Save', to: 'monitor-saved.html', when: WEEK,
  line: would('week-1'), query: query(CART), result: watched('cart error ratio', `%, highest of ${q('5 min')}`, 'week-1'), fields: monitorFields(o.fields), ...o, ...(o.fields ? { fields: monitorFields(o.fields) } : {}) })
add('monitor-new', 'New monitor', () => (monitorNew()))
add('monitor-never', 'New monitor that would never have fired', () => (monitorNew({ line: would('week-2'), result: watched('cart error ratio', `%, highest of ${q('5 min')}`, 'week-2'), fields: { number: '2', say: 'More than 2% of the requests to cart fail. Look at what was deployed last, then at the payment provider.' } })))
add('monitor-often', 'New monitor that would have fired often', () => (monitorNew({ line: `${would('week-0.4')} A higher number, or longer than ${q('10 min')}, is calmer.`, result: watched('cart error ratio', `%, highest of ${q('5 min')}`, 'week-0.4'), fields: { number: '0.4', say: 'More than 0.4% of the requests to cart fail. Look at what was deployed last, then at the payment provider.' } })))
add('monitor-unlike', 'New monitor that learns what is usual', () => (monitorNew({ line: `${would('week-unlike')} It has to see a day before it can watch.`, result: watched('cart error ratio', `%, highest of ${q('5 min')}`, 'week-unlike'),
  fields: { verb: 'is unlike the last day', rest: '', urgency: URGENCY('Can wait'), say: 'cart fails more than it did in the last day. Look at what was deployed last, then at the payment provider.', note: `<p class="vz-help">For what nobody can name a number for. What stays wrong becomes usual, and then it stops firing. In viz’s test on servers it was wrong about 12 times a day for each machine, a fixed number 1.5 times.</p>` } })))
add('monitor-share', 'New monitor for a promise', () => (monitorNew({ line: `${would('week-share')} ${two(week('week-share').mean)}% of the requests failed; 0.5% may.`, result: watched('cart error ratio', `%, highest of ${q('5 min')}`, 'week-share'),
  fields: { what: 'cart', verb: 'fails too often', rest: `: of all requests at most <span class="vz-qty">${input('0.5', 'size="4" inputmode="decimal" aria-label="Share that may fail, %"')} %</span> may fail in ${input('30 days', 'size="7" aria-label="In how long"')}`, name: field('Name', input('cart fails too often')), urgency: '', say: 'cart fails more requests than it promises. Look at what was deployed last, then at the payment provider.',
    note: `<p class="vz-help">Urgent when 2% of what may fail in the 30 days fails in ${q('1 h')}, or 5% in ${q('6 h')}. It can wait when it is 10% in a day or in three.</p>` } })))
add('monitor-refused', 'New monitor, not saved', () => (monitorNew({ line: `${mark('critical')}Not saved: 2 things to put right, ${link('Name')} and ${link('Runbook')}.`,
  fields: { name: `<label class="vz-field"><span class="vz-label">Name</span>${input('cart error ratio', 'aria-invalid="true"')}${says('critical', 'Sam’s monitor has this name. People speak about monitors by their names.')}</label>`, runbook: `<label class="vz-field"><span class="vz-label">Runbook</span>${input('wiki/cart-errors', 'type="url" aria-invalid="true"')}${says('critical', 'Write the whole address, with https://.')}</label>` } })))
add('monitor-edit', 'Edit checkout p99 latency', () => (monitorNew({ title: 'Edit checkout p99 latency', back: 'monitor.html', line: `${mark('warn')}It fires now, and this ends it: payments-oncall is told that it is over. ${would('orders-1000')}`,
  query: query(V.P99), result: watched('checkout p99 latency, by route', `ms, highest of ${q('5 min')}`, 'orders-1000'),
  fields: { of: 'orders-1000', labels: 'service=checkout-api', what: 'checkout p99 latency', each: ' of any route', number: '1000', unit: 'ms', long: '5 min', note: `<p class="vz-help">For 99% of the week it was at most ${q(`${week('orders-1000').at99} ms`)}.</p>`, say: 'Checkout is slower than its objective. Start with the traces of the slowest route.', runbook: field('Runbook', input('https://runbooks.example.com/checkout-latency', 'type="url"')) } })))

// ---- what the views of one thing share ----
const undo = (attrs = '') => button('Undo', `data-size="sm"${attrs ? ' ' + attrs : ''}`)
const small = (words, attrs = '') => button(words, `data-size="sm"${attrs ? ' ' + attrs : ''}`)
const section = (title, body, acts = '', note = '') => `<section class="vz-section"><div class="vz-section-head"><h2 class="vz-section-title">${title}</h2>${acts ? `<div class="vz-controls">${acts}</div>` : ''}</div>${note ? `<p class="vz-secondary">${note}</p>` : ''}${body}</section>`
const more = (name, items, open = false) => menu(`<button class="vz-button" data-icon data-size="sm" data-quiet data-tip aria-label="More about ${esc(name)}">${icon('more')}</button>`, name, items, { open })
/** A column: { h, key, keep, num, right, label, acts }. keep: the one fact that a phone shows beside the name. */
const table = (name, cols, rows) => `<div class="vz-table-wrap"><table class="vz-table" data-fit data-fold role="table" aria-label="${esc(name)}"><thead><tr role="row">${cols.map((c) => `<th role="columnheader" class="vz-label${c.num || c.right ? ' vz-right' : ''}"${c.keep ? ' data-priority="1"' : ''}>${c.h || '<span class="vz-sr">Acts</span>'}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `
      <tr role="row"${r.attrs ? ' ' + r.attrs : ''}>${(r.cells ?? r).map((x, i) => { const c = cols[i]; return `<td role="cell"${c.key ? ' data-key' : ''}${c.acts ? ' class="vz-row-actions"' : c.num ? ' class="vz-num vz-right"' : c.right ? ' class="vz-right"' : ''}${c.keep ? ' data-priority="1"' : ''}${c.label ? ` data-label="${c.label}"` : ''}>${x}</td>` }).join('')}</tr>${r.under ? `<tr role="row" class="vz-log-detail"><td role="cell" colspan="${cols.length}">${r.under}</td></tr>` : ''}`).join('')}
    </tbody></table></div>`
/** Views side by side, as Explore's three: their names stand in the place of a title. */
const views = (name, list, at) => `<nav class="vz-segmented" aria-label="${name}">${list.map(([w, to]) => `<a href="${to}"${w === at ? ' aria-current="page"' : ''}>${w}</a>`).join('')}</nav>`
const side = ({ list, name, at, line, acts = '', body, top = 'Monitors' }) => bar({ at: top }) + '\n' + view(`<h1 class="vz-sr">${at}</h1>
  <div class="vz-explore-row">${views(name, list, at)}${acts ? `<div class="vz-head-acts">${acts}</div>` : ''}</div>
  <p class="vz-head-line">${line}</p>
  ${body}`)
const MONITORS = [['Monitors', 'monitors.html'], ['Silences', 'silences.html'], ['Who is told', 'told.html']]
const SETTINGS = [['Keys', 'settings-keys.html'], ['Agents', 'settings-agents.html'], ['Data', 'settings-data.html'], ['Limits', 'settings-limits.html'], ['Audit log', 'settings-audit.html']]

// ---- who is told ----
const RECEIVERS = [['payments-oncall', 'Slack, #payments-oncall', '13:07, arrived', '9'], ['platform-oncall', 'Slack, #platform-oncall', '14:40, arrived', '17'], ['storefront-oncall', 'Slack, #storefront', '12 Nov 22:41, arrived', '6'], ['search-oncall', 'hooks.example.com, signed', '8 Nov 09:12, arrived', '2']]
const receivers = (rows = RECEIVERS) => table('Receivers', [{ h: 'Receiver', key: 1 }, { h: 'Where' }, { h: 'Told last', keep: 1 }, { h: 'Monitors', num: 1, label: 'Monitors' }, { acts: 1 }], rows.map(([n, w, t, m]) => [n, w, t, link(m, 'monitors.html'), more(n, [['Send a test'], ['Change…'], ['-'], ['Remove…']])]))
const LINES = [['Owned by payments', 'payments-oncall', '9'], ['Owned by storefront', 'storefront-oncall', '6'], ['Owned by discovery', 'search-oncall', '2'], ['All others', 'platform-oncall', '17']]
/** `open`: the row that is being changed, and its form, which stands under it as a log line's labels do. */
const lines = (rows = LINES, open = {}) => table('Which alerts go where, in this order', [{ h: 'Alerts', key: 1 }, { h: 'Tell', keep: 1 }, { h: 'Again', label: 'again' }, { h: 'Monitors', num: 1, label: 'Monitors' }, { acts: 1 }], rows.map(([a, t, m, how = `every ${q('4 h')}`], i) => ({ attrs: open[i] ? 'aria-current="true"' : '', cells: [a, t, how, link(m, 'monitors.html'), more(a, a === 'All others' ? [['Change…']] : [['Change…'], ['Move up'], ['Move down'], ['-'], ['Remove']])], under: open[i] })))
const told = (o = {}) => side({ list: MONITORS, name: 'Monitors', at: 'Who is told', line: o.line ?? `34 monitors tell 4 receivers. Everything sent in the last ${q('24 h')} arrived.`, acts: (o.acts ?? '') + menu(act('more', 'More about who is told'), 'Who is told', [['Edit as text'], ['Copy for an agent'], ['Copy link']]),
  body: o.body ?? `${section('Receivers', (o.form ?? '') + receivers(o.receivers), o.form ? button('Cancel', 'data-to="told.html"') : button('Add a receiver', 'data-to="told-receiver.html"'))}
  ${section('Which alerts go where', o.lines ?? lines(), button('Add a line'), 'The first line that fits counts. A monitor that names its receiver itself goes past them; none does.')}` })
add('told', 'Who is told', () => (told()))
add('told-failed', 'Who is told, a message did not arrive', () => (told({ line: `${mark('critical')}<b>payments-oncall was not told about checkout p99 latency.</b> Slack answered 404, “channel_not_found”, last at 15:14. viz tries again at 15:19 and as long as the alert fires.${small('Change its address')}`,
  receivers: [['payments-oncall', 'Slack, #payments-oncall', status('critical', 'Nothing arrived since 15 Nov'), '9'], ...RECEIVERS.slice(1)] })))
const receiverForm = (o = {}) => `<div class="vz-stack">
      <div class="vz-grid"><div class="vz-field" data-span="3"><span class="vz-label">It is</span>${segments('It is', ['Slack', 'Webhook'], 'Slack')}</div>
      <label class="vz-field" data-span="3"><span class="vz-label">Name</span>${input(o.name ?? 'payments-leads')}</label>
      <label class="vz-field" data-span="6"><span class="vz-label">Address, from Slack’s “Incoming webhooks”</span>${input(o.address ?? 'https://hooks.slack.com/services/…', 'data-mono spellcheck="false"')}<span class="vz-help">${o.help ?? 'Whoever has this address can write into the channel, so viz shows only its beginning from now on.'}</span></label></div>
      <div class="vz-controls">${button('Save', 'data-tone="blue"')}${button('Send a test')}${o.answer ? `<p role="status">${o.answer}</p>` : ''}</div></div>`
add('told-receiver', 'Who is told, a new receiver', () => (told({ form: receiverForm({ answer: status('ok', `Slack took it in ${q('240 ms')}. Look for “A test from viz” in the channel.`) }) })))
add('told-changed', 'Who is told, not saved', () => (told({ line: `Not saved. With this, checkout traffic and nightly invoices tell platform-oncall instead of payments-oncall.`, acts: button('Discard', 'data-to="told.html"') + button('Save', 'data-tone="blue" data-lead'),
  lines: lines([['Owned by payments, urgent', 'payments-oncall', '7, were 9'], ...LINES.slice(1, 3), ['All others', 'platform-oncall', '19, were 17']], { 0: `<p class="vz-sentence" role="group" aria-label="Line 1">Alerts whose ${select(['owner', 'service', 'another label…'], 'owner', 'aria-label="Label"')} is ${input('payments', 'size="16" aria-label="Its value, or several with commas between them"')} and that are ${select(['urgent', 'of any urgency', 'not urgent'], 'urgent', 'aria-label="Urgency"')} tell ${select(['payments-oncall', 'platform-oncall', 'storefront-oncall', 'search-oncall'], 'payments-oncall', 'aria-label="Whom"')}, again every ${input('4 h', 'size="5" aria-label="Again every"')}</p>` }) })))
add('told-empty', 'Who is told, nobody yet', () => (told({ line: `<b>Nobody is told when something fires.</b> Add a Slack channel or an address, and send it a test. Everything tells it until you say otherwise.`, body: section('The first receiver', receiverForm({ name: 'oncall' })) })))

// ---- silences ----
const SILENCED = [{ h: 'Silenced', key: 1 }, { h: 'Until', keep: 1 }, { h: 'By, and why' }, { h: 'Holds back now', label: 'Holds back' }, { acts: 1 }]
const silences = (o = {}) => side({ list: MONITORS, name: 'Monitors', at: 'Silences', line: o.line ?? '1 silence holds back 1 alert. 1 more is planned.', acts: (o.acts ?? menuForm(button('New silence'), 'New silence', silenceForm(), { open: o.open })) + menu(act('more', 'More about silences'), 'Silences', [['Copy for an agent'], ['Copy link']]), body: o.body ?? `${table('Silences', SILENCED, [
    ['batch export failures', `16:00, in ${q('44 min')}`, 'Sam: “The export runs late today.”', '1 alert', small('End now', 'aria-label="End now: batch export failures"') + ' ' + small('Longer…', 'aria-label="Longer: batch export failures"')],
    ['everything of discovery', '23:30, from 22:00', 'Ari: “Reindex, change 4412.”', 'Not yet', small('Take back', 'aria-label="Take back: everything of discovery"') + ' ' + small('Longer…', 'aria-label="Longer: everything of discovery"')]])}
  ${section('Ended today', table('Silences that ended today', [{ h: 'Silenced', key: 1 }, { h: 'From, until', keep: 1 }, { h: 'By, and why' }, { h: 'Held back', label: 'Held back' }], [['auth sign-in errors', '10:40 to 11:20', 'Kim, who ended it: “Testing the new sign-in.”', '1 alert']]))}` })
const choice = (words, chosen) => `<button class="vz-choice" type="button" role="radio" tabindex="${chosen ? 0 : -1}" aria-checked="${!!chosen}">${words}</button>`
const choices = (name, list, at) => `<div class="vz-field"><span class="vz-label">${name}</span><div role="radiogroup" aria-label="${name}">${list.map((w) => choice(w, w === at)).join('')}</div></div>`
const silenceForm = () => `${field('What', select(['everything of storefront (6 monitors)', 'catalog error rate', 'everything of payments (9 monitors)', 'All 34 monitors'], 'everything of storefront (6 monitors)'))}
    <div class="vz-range"><label class="vz-field"><span class="vz-label">From</span>${input('21:00', 'data-mono')}</label><label class="vz-field"><span class="vz-label">Until</span>${input('21:45', 'data-mono')}</label></div>
    ${field('Why', input('Move to the new CDN, change 4415'))}
    <p class="vz-help">Nobody is told about these 6 monitors from 21:00 to 21:45, for ${q('45 min')}. viz goes on checking them.</p>
    <div class="vz-controls">${button('Silence from 21:00 to 21:45', 'data-tone="yellow"')}</div>`
add('silences', 'Silences', () => (silences()))
add('silence-new', 'Silences, a new one', () => (silences({ open: true })))
add('silences-empty', 'Silences, none', () => (silences({ line: 'Nothing is silenced. Everything that fires is told.', body: `<p class="vz-secondary">To be left alone with one alert, open its monitor and press Silence. For planned work, make a silence here.</p>` })))

// ---- an agent's proposal ----
const pair = (now, then, words = ['Now', 'As proposed']) => `<div class="vz-compare"><figure><figcaption>${words[0]}</figcaption>${now}</figure><figure><figcaption>${words[1]}</figcaption>${then}</figure></div>`
const absent = (words) => `<p class="vz-secondary">${words}</p>`
const bare = (title, unit, name, note = null, o = {}) => panel({ title, unit, span: 12, level: 3, note, body: chart(name, { plot: 'panel', ...o }), control: ' ' })
const change = ({ sign, words, why, body, checked = true, instead = '', warn = '' }) => `<li class="vz-change">${instead ? `<p>${instead} <b><span class="vz-change-sign" aria-hidden="true">${sign}</span> ${words}</b></p>` : `<label class="vz-check"><input type="checkbox"${checked ? ' checked' : ''}><span><span class="vz-change-sign" aria-hidden="true">${sign}</span> ${words}</span></label>`}
    <p class="vz-change-why">Why: ${why}</p>${warn ? `<p class="vz-help" data-error>${mark('warn')}${warn}</p>` : ''}
    ${body}</li>`
const MESSAGE = 'payments-db slowed at 12:58 today, and this dashboard did not say for which statement. These three changes would have.'
const threeChanges = (o = {}) => `<ul class="vz-changes">
  ${change({ sign: '~', words: 'Change Dependencies, p99', why: `payments-db went from ${q('40 ms')} to ${q('610 ms')}, and nothing on the panel marks that as too much.`, body: pair(bare('Dependencies, p99', 'ms', 'deps'), bare('Dependencies, p99', 'ms', 'deps-500', ['', 'Changed'])), ...o[0] })}
  ${change({ sign: '+', words: 'Add payments-db statements, p99, after Dependencies, p99', why: `a database is slow for one statement or for all, and that decides whom to call.`, body: pair(absent('Nothing stands there. Dependencies, p99 is the last panel before Pods.'), bare('payments-db statements, p99', 'ms', 'statements', ['', 'New'])), ...o[1] })}
  ${change({ sign: '−', words: 'Remove Memory by service', why: `it has not changed by more than 3% in ${q('30 d')}.`, body: pair(bare('Memory by service', 'MiB', 'memory', ['', 'Would be removed']), absent('Nothing. CPU by pod stands alone in Pods.')), ...o[2] })}
</ul>`
const declineForm = `${choices('Why not', ['Not needed', 'Already done', 'It is wrong', 'Another reason'], '')}
    ${field('In your words', input(''))}
    <p class="vz-help">incident-agent can read your reason. It cannot open this proposal again; it can make another.</p>
    <div class="vz-controls">${button('Decline 3 changes')}</div>`
const proposal = (o = {}) => bar({ at: 'Dashboards' }) + '\n' + view(`${head({ title: o.title ?? '3 changes to Checkout overview', line: o.line ?? `Proposed by incident-agent at 13:16, not verified. It closes by itself on 18 Dec.`, acts: o.acts ?? menuForm(button('Decline…'), 'Decline 3 changes', declineForm, { open: o.declining }) + button(o.apply ?? 'Apply 3 changes', 'data-tone="blue" data-lead data-to="proposal-decided.html"') })}
  <p class="vz-agent">${o.message ?? MESSAGE}</p>
  ${o.body ?? threeChanges(o.changes)}`)
add('proposal', 'A proposal for Checkout overview', () => (proposal()))
add('proposal-part', 'A proposal, two of three changes', () => (proposal({ apply: 'Apply 2 changes', line: 'Proposed by incident-agent at 13:16, not verified. Applying makes revision 15 and closes the proposal; the change you leave out is dropped.', changes: { 2: { checked: false } } })))
add('proposal-decline', 'A proposal, declining it', () => (proposal({ declining: true })))
add('proposal-moved', 'A proposal that does not fit any more', () => (proposal({ apply: 'Apply 2 changes', changes: { 0: { checked: false, warn: 'Sam changed this panel at 14:50, after this was proposed. It does not fit any more; the other two do.' } } })))
add('proposal-decided', 'A proposal, decided', () => (proposal({ acts: button('Open the dashboard', 'data-to="dashboard-saved.html"'), line: 'You applied 2 of 3 changes at 15:16, as revision 15. Proposed by incident-agent at 13:16.',
  changes: { 0: { instead: status('ack', 'Applied') }, 1: { instead: status('ack', 'Applied') }, 2: { instead: status('unknown', 'Left out') } } })))

// ---- the history of a dashboard ----
const REVISIONS = [['14', '6 Nov 11:32', 'Dana', 'The objective drawn at 500 ms'], ['13', '4 Nov 16:05', 'Dana', 'Error budget left added'], ['12', '29 Oct 10:12', 'Sam', 'Pods in a section of their own'], ['11', '21 Oct 09:40', 'Dana', 'Dependencies, p99 added, as incident-agent proposed'], ['10', '2 Oct 15:21', 'Kim', 'Memory by service added'], ['9', '18 Sep 08:55', 'Dana', 'Errors as a share, not a count'], ['8', '3 Sep 13:30', 'Sam', 'Routes, the slowest first'], ['7', '20 Aug 17:02', 'Dana', 'Revision 5 put back'], ['6', '20 Aug 16:48', 'Kim', 'Latency as p95'], ['5', '9 Jul 10:15', 'Dana', 'CPU by pod added'], ['4', '9 Jul 10:02', 'Dana', 'Requests by route added'], ['3', '14 May 14:40', 'Dana', 'Errors by route added'], ['2', '12 Mar 09:31', 'Dana', 'Its purpose said more clearly'], ['1', '12 Mar 09:12', 'Dana', 'Made']]
const history = (at, detail, open = false) => bar({ at: 'Dashboards' }) + '\n' + view(`${head({ title: 'History of Checkout overview', line: '14 revisions. The newest is what everybody sees.', acts: button('Open the dashboard', 'data-to="dashboard.html"') })}
  <div class="vz-list-detail"${open ? ' data-open' : ''}>${table('Revisions, the newest first', [{ h: 'Revision', key: 1 }, { h: 'What changed' }, { h: 'When', keep: 1 }, { h: 'Who', label: 'by' }], REVISIONS.map(([n, w, who, why]) => ({ attrs: n === at ? 'aria-current="true"' : '', cells: [link(n, n === '12' ? 'history-older.html' : 'history.html'), why, w, who] })))}
    <section class="vz-stack" aria-label="Revision ${at}">${button(`${icon('chevron-left')}The 14 revisions`, 'data-quiet', 'vz-detail-back')}${detail}</section></div>`)
add('history', 'History of Checkout overview', () => (history('14', `${section('Revision 14', `<ul class="vz-changes"><li class="vz-change"><p><b><span class="vz-change-sign" aria-hidden="true">~</span> Changed Latency by route, p99:</b> critical above ${q('500 ms')} is drawn. Nothing was before.</p>
      ${pair(bare('Latency by route, p99', 'ms', 'latency-plain'), bare('Latency by route, p99', 'ms', 'latency-500'), ['Revision 13', 'Revision 14'])}</li></ul>`, '', '6 Nov 11:32 by Dana: “The objective drawn at 500 ms”. Both are drawn with the data of now.')}`)))
add('history-older', 'History of Checkout overview, revision 12', () => (history('12', `${section('Revision 12', `<p>Putting it back makes revision 15 with what 12 had. What came after it goes: <b>Error budget left</b>, and the line at ${q('500 ms')} on <b>Latency by route, p99</b>. Revisions 13 and 14 stay in this list.</p>
      <div class="vz-controls">${button('Put back revision 12', 'data-tone="blue" data-to="dashboard-put-back.html"')}${button('See it whole')}</div>
      <ul class="vz-changes"><li class="vz-change"><p><b><span class="vz-change-sign" aria-hidden="true">~</span> Moved CPU by pod and Memory by service</b> into a section of their own, Pods.</p>
      <div class="vz-diff"><div><span class="vz-label">Revision 11</span><span>Dependencies, p99, CPU by pod, Memory by service, Routes</span></div><div><span class="vz-label">Revision 12</span><span>Dependencies, p99, <ins>Pods: CPU by pod, Memory by service</ins>, Routes</span></div></div></li></ul>`, '', '29 Oct 10:12 by Sam: “Pods in a section of their own”.')}`, true)))

// ---- settings ----
const settings = (at, line, body, acts = '') => side({ top: '', list: SETTINGS, name: 'Settings', at, line, body, acts })
const APPS = [['Claude Code', 'claude.ai', 'reads metrics, logs and traces; reads dashboards; proposes changes', '4 Nov by Dana', `${q('2 h')} ago`, '2 Feb'], ['Runbook helper', 'agents.example.com', 'reads metrics, logs and traces; reads monitors', '3 Sep by Kim', `${q('4 s')} ago`, `2 Dec, in ${q('14 d')}`], ['Release helper', '', 'reads metrics, logs and traces', '18 Nov by Dana', 'Never', '16 Feb']]
const apps = (rows = APPS) => table('Connected applications', [{ h: 'Application', key: 1 }, { h: 'Published at' }, { h: 'May' }, { h: 'Approved', label: 'Approved' }, { h: 'Last used', keep: 1 }, { h: 'Ends', label: 'Ends' }, { acts: 1 }], rows.map(([n, at, may, by, used, ends]) => [`“${n}”`, at || '<span class="vz-secondary">nowhere</span>', may, by, used, ends, more(n, [['Turn off'], ['-'], ['End…']])]))
/** What follows from a value that was changed and is not saved: a sentence, the button that does it, the way back. Every part of the settings has it. */
const follows = (words, acts) => `<p class="vz-help" data-error>${mark('warn')}${words}</p><div class="vz-controls">${acts}</div>`
const UNSAVED = 'Settings of acme-prod. One change is not saved.'
const AGENTS = (once = false) => `<p class="vz-sentence" role="group" aria-label="What an agent changes">What an agent changes on a dashboard ${select(['waits until somebody applies it', 'is made at once'], once ? 'is made at once' : 'waits until somebody applies it', 'aria-label="What an agent changes"')}. A proposal that nobody decides closes after <span class="vz-qty">${input('30', 'size="4" inputmode="numeric" aria-label="Days"')} days</span>.</p>${once ? follows('Everybody sees such a change at once, before anybody has looked at it. It can be put back from the history of the dashboard. 2 may make one: the key incident-agent and “Claude Code”.', button('Save', 'data-to="settings-agents.html"') + button('Keep it as it is', 'data-to="settings-agents.html"')) : ''}`
const connect = `<div class="vz-docs-code"><div class="vz-docs-code-head"><span class="vz-label">Address for an application</span>${small('Copy')}</div><pre tabindex="0" role="region" aria-label="Address for an application"><code>https://viz.example.com/mcp</code></pre></div>`
const agents = (o = {}) => settings('Agents', o.line ?? (o.once ? UNSAVED : 'Settings of acme-prod. 3 of at most 50 applications are connected.'), `${section('What agents may change', AGENTS(o.once))}
  ${section('Connected applications', o.apps ?? apps(), o.apps ? '' : menuForm(button('Connect one'), 'Connect an application', `<p>Give it this address. It sends you to a page of your viz, where you choose what it may do.</p>${connect}<p class="vz-help">${link('Steps for each application')}</p>`), o.apps ? '' : 'A name is what the application calls itself. viz has checked only the address it is published at. Each connection ends by itself after 90 days.')}${o.after ?? ''}`)
add('settings-agents', 'Settings, agents', () => (agents()))
add('settings-agents-changed', 'Settings, agents may change at once', () => (agents({ once: true })))
add('applications-empty', 'Settings, no application connected', () => (agents({ line: 'Settings of acme-prod. No application is connected.', apps: `<p>An AI agent, on its own or in your editor, can read this viz and propose changes to dashboards. Give it this address. It sends you to a page of your viz, where you choose what it may do.</p>
    ${connect}<p>${link('Steps for each application')}</p>` })))
const dialog = (title, body, actions) => `<div class="vz-scrim"><div class="vz-dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><h2 class="vz-dialog-title" id="dialog-title">${title}</h2>${body}<div class="vz-dialog-actions">${button('Cancel', 'data-quiet')}${actions}</div></div></div>`
add('application-end', 'Settings, ending a connection', () => (agents() + dialog('End the connection of “Claude Code”?', `<p class="vz-dialog-text">It stops at once, and this cannot be undone. To come back, the application has to ask again and somebody has to approve it.</p>`, button('End connection', 'data-tone="red"'))))
const settingsBody = () => V.settings().match(/<div class="vz-beside">[\s\S]*(?=\n<\/main>)/)[0]
add('settings-keys', 'Settings, keys', () => settings('Keys', 'You are signed in to acme-prod with the key dana-laptop, which may read, write and administer.', settingsBody().replace(/<div class="vz-section-head"><h2 class="vz-section-title">Keys<\/h2>.*?<\/div><\/div>/, ''), button('Sign out') + button('New key', 'data-tone="blue"')))
add('settings-own-key', 'Settings, with a key that may only read', () => bar({ at: '' }) + '\n' + view(`${head({ title: 'Settings', line: `You are signed in to acme-prod with the key grafana, which may read. It may not see the keys, the applications or the limits of acme-prod.${small('Use another key')}`, acts: button('Sign out') })}
  ${settingsBody().match(/<div class="vz-stack"><section class="vz-section"><h2 class="vz-section-title">Theme[\s\S]*?<\/section><\/div>/)[0]}`))
// how long things are kept
const KEPT = [['Metrics', '30', '19 Oct'], ['Logs', '14', '4 Nov'], ['Traces', '7', '11 Nov']]
const kept = (o = {}) => table('How long things are kept', [{ h: 'What', key: 1 }, { h: 'Kept for', keep: 1 }, { h: 'The oldest', label: 'The oldest are from' }, { h: 'Last changed', label: 'Last changed' }], KEPT.map(([w, d, old], i) => ({ attrs: o.shorter && i === 0 ? 'aria-current="true"' : '', cells: [w, `<span class="vz-qty">${input(o.shorter && i === 0 ? '14' : d, `size="5" inputmode="numeric" aria-label="${w}: days"`)} days</span>`, old, '12 Mar by Dana'],
  under: o.shorter && i === 0 ? follows(`Deletes metrics from before 4 Nov, usually within minutes. Nobody can bring them back. ${link('Error budget left', 'dashboard.html')} on Checkout overview looks back 30 days and would see 14.`, button('Delete 16 days of metrics…', 'data-tone="red" data-to="settings-data-confirm.html"') + button('Keep 30 days', 'data-to="settings-data.html"')) : '' })))
const data = (o = {}) => settings('Data', o.shorter ? UNSAVED : 'Settings of acme-prod. What is older than this is deleted by itself.', section('How long things are kept', kept(o)))
add('settings-data', 'Settings, data', () => (data()))
add('settings-data-shorter', 'Settings, data, kept for less', () => (data({ shorter: true })))
add('settings-data-confirm', 'Settings, data, before deleting', () => (data({ shorter: true }) + dialog('Delete 16 days of metrics?', `<p class="vz-dialog-text">Metrics from before 4 Nov are deleted, usually within minutes. Nobody can bring them back, whoever runs your viz included.</p><label class="vz-field"><span class="vz-label">Type the word metrics to confirm</span><input class="vz-input" autocomplete="off"></label>`, button('Delete 16 days of metrics', 'data-tone="red" disabled'))))
// limits
const cap = (value, unit, name, size = 10) => `<span class="vz-qty">${input(value, `size="${size}" inputmode="numeric" aria-label="${name}"`)} ${unit}</span>`
const limits = (o = {}) => settings('Limits', o.lower ? UNSAVED : 'Settings of acme-prod. Nothing is near its limit.', section('What may arrive', table('What may arrive', [{ h: 'What', key: 1 }, { h: 'At most', keep: 1 }, { h: 'Now', label: 'Now' }, { h: 'Past it' }], [
  { attrs: o.lower ? 'aria-current="true"' : '', cells: ['Series of metrics', cap(o.lower ? '200,000' : '1,000,000', 'in an hour', 'Series in an hour'), `214,300, ${o.lower ? 107 : 21}%`, 'new series are refused; those that are known go on'], under: o.lower ? follows('More than that are known now. Every new series would be refused at once.', button('Save', 'data-to="settings-limits.html"') + button('Keep 1,000,000', 'data-to="settings-limits.html"')) : '' },
  ['Logs', cap('10', 'MB/s', 'Logs, megabytes a second', 5), '0.6 MB/s, 6%', 'refused for now; a collector sends them again later'], ['Traces', cap('5', 'MB/s', 'Traces, megabytes a second', 5), '0.2 MB/s, 4%', 'refused for now; a collector sends them again later']])) + `
  ` + section('What one question may read', table('What one question may read', [{ h: 'About', key: 1 }, { h: 'At most', keep: 1 }, { h: 'Past it' }], [['Traces', cap('2,000,000', 'spans', 'Spans'), 'it stops, and says how far it came'], ['Logs', cap('5,000,000', 'lines', 'Lines'), 'it stops, and says how far it came']]), '', 'Whoever runs your viz sets how high these may go.'))
add('settings-limits', 'Settings, limits', () => limits())
add('settings-limits-changed', 'Settings, a lower limit', () => limits({ lower: true }))
// the audit log: one sentence for each thing that was done
const DAYS = [['Today', [['14:52', 'Dana made the key staging collectors. It may send data.', 'What it may'], ['13:16', 'incident-agent proposed 3 changes to Checkout overview.', 'The proposal', 'proposal.html'], ['11:04', 'Dana connected “Release helper”. It may read metrics, logs and traces.', '']]], ['17 Nov', [['10:05', 'Sam changed Ingest pipeline, revision 22: “Lag by shard added”.', 'What changed'], ['09:48', 'Kim declined a proposal by incident-agent for Queues: “Not needed”.', 'The proposal']]], ['6 Nov', [['11:32', 'Dana changed Checkout overview, revision 14: “The objective drawn at 500 ms”.', 'What changed', 'history.html']]], ['4 Nov', [['16:05', 'Dana changed Checkout overview, revision 13: “Error budget left added”.', 'What changed'], ['14:31', 'Dana connected “Claude Code”. It may read metrics, logs, traces and dashboards, and propose changes.', ''], ['09:15', 'Dana made the key dana-laptop. It may read, write and administer.', '']]], ['30 Oct', [['18:20', 'viz removed Old checkout for good, 30 days after Kim deleted it.', '']]]]
const pick = (name, value, list) => menu(button(`<span class="vz-button-name">${name}</span>${value}${icon('chevron-down')}`), name, list.map((w) => [w, 'radio', w === value]))
add('settings-audit', 'Settings, audit log', () => (settings('Audit log', 'Settings of acme-prod. Changes to monitors, receivers and silences are not in this list yet.', `<div class="vz-stack">${DAYS.map(([d, rows]) => `<section class="vz-group"><h2 class="vz-group-title">${d}</h2><ol class="vz-timeline">${rows.map(([t, s, l, to]) => `<li>${time(t)}<span></span><p>${s}</p>${l ? link(l, to) : ''}</li>`).join('')}</ol></section>`).join('')}</div>
  <div class="vz-controls">${button('Show earlier')}</div>`, pick('Who', 'anybody', ['anybody', 'Dana', 'Sam', 'Kim', 'Lee', 'Ari', 'agents', 'viz itself']) + pick('What', 'everything', ['everything', 'dashboards', 'proposals', 'keys', 'applications', 'settings']))))

// ---- a dashboard ----
const PROPOSES = P.statement(`${icon('agent')} incident-agent proposes 3 changes. ${link('Look at them', 'proposal.html')}`)
/** The menu of a dashboard, with its last group whole: Edit, History, Delete. */
const dashMenu = (note) => V.dashMenu('Updated just now', note).replace(/(>Edit <kbd class="vz-kbd">E<\/kbd><\/button>)/, `$1${P.menuRows([['History'], ['Delete']])}`)
const rest = (o = {}) => `${P.reading()}${range()}${V.fullScreen}${dashMenu(o.note)}`
const REVISION15 = `Revision 15, changed at 15:16 by you. 11 panels, read again every ${q('30 s')}.`
const EIGHT = (o = {}) => D.requests() + D.errors() + D.slowest() + D.budget() + D.latency(o.latency) + D.errorsBy(o.errorsBy) + D.requestsBy(o.requestsBy) + D.deps(o.deps)
const NOW450 = { body: chart('latency-450', { plot: 'panel' }) }
const board = (o = {}) => V.dashboard({ line: o.line, acts: o.acts ?? rest(o), board: o.board ?? V.board(EIGHT(o)), title: o.title, vars: o.vars })
add('dashboard', 'Checkout overview', () => board({ line: `${V.FIRING} ${PROPOSES}` }))
/** A panel's menu, with what it can become. */
const PANELACTS = [['Open in Explore'], ['Open alone'], ['Show as a table'], ['Show as text'], ['Copy link'], ['-'], ['Edit'], ['New monitor']]
add('panel-menu', 'Checkout overview, a panel’s menu', () => board({ line: V.FIRING, latency: { open: true, acts: PANELACTS } }))
add('dashboard-menu', 'Checkout overview, its menu', () => board({ line: V.FIRING, acts: rest().replace(/aria-expanded="false"( aria-controls="v-menu-\d+" class="vz-button" data-icon data-tip aria-label="More about this dashboard")/, 'aria-expanded="true"$1').replace(/(<div class="vz-menu" role="menu" id="v-menu-\d+" aria-label="Checkout overview" data-align="end")/, '$1 data-open') }))
add('dashboard-saved', 'Checkout overview, just saved', () => board({ line: `${P.statement(`Saved as revision 15 at 15:16.${undo('data-to="dashboard.html"')}`)} ${V.FIRING}`, note: REVISION15, latency: NOW450 }))
add('dashboard-put-back', 'Checkout overview, an older revision put back', () => board({ line: `${P.statement(`Revision 12 is back, as revision 15.${undo('data-to="dashboard.html"')}`)} ${V.FIRING}`, note: REVISION15, latency: { body: chart('latency-plain', { plot: 'panel' }) } }))

// while it is changed: a strip over each panel, and in the head what will be saved
const quiet = (words, to = '') => button(words, `data-size="sm" data-quiet${to ? ` data-to="${to}"` : ''}`)
const widths = (at) => menu(button(`${at}${icon('chevron-down')}`, 'data-size="sm" data-quiet'), 'Width', ['Quarter', 'Third', 'Half', 'Full'].map((w) => [w, 'radio', w === at]), { end: false })
const strip = (at = 'Half') => `${quiet('Move', 'dashboard-moving.html')}${widths(at)}${quiet('Edit', 'panel-edit.html')}${quiet('Remove')}`
const CHANGES = [['~', 'Latency by route, p99', `critical above ${q('450 ms')}, was ${q('500 ms')}`], ['+', BUSY, 'after Dependencies, p99'], ['−', 'Memory by service', 'removed']]
const changesForm = (n = 3) => `<ul class="vz-changes">${(n === 1 ? [CHANGES[1]] : CHANGES).map(([sign, t, w]) => `<li class="vz-change"><p><b><span class="vz-change-sign" aria-hidden="true">${sign}</span> ${t}</b>, ${w}.</p><div class="vz-controls">${button('Take back', `data-size="sm" aria-label="Take back: ${t}"`)}</div></li>`).join('')}</ul>
      ${field('Why, for those who read the history', input('', 'placeholder="These changes in words"'))}`
/** Its row while it is changed. What leaves it first when there is less room: the variables become one button, Discard and Redo and Undo go into the
    menu, then the range. What will be saved, the menu and Save stay at every width. */
const editing = (o = {}) => `${menuForm(button(`${o.n === 1 ? '1 change' : `${o.n ?? 3} changes`}${icon('chevron-down')}`), 'What will be saved', changesForm(o.n), { open: o.open })}<span class="vz-wide">${act('undo', 'Undo')}</span><span class="vz-wide">${act('redo', 'Redo', 'disabled')}</span><span class="vz-wide">${range({ shares: true })}</span><span class="vz-wide flows-roomy">${button('Discard', 'data-to="dashboard.html"')}</span>${button(o.save ?? 'Save', `data-tone="blue" data-lead data-to="${o.to ?? 'dashboard-saved.html'}"`)}${o.about ? menuForm(act('more', 'More about this dashboard'), 'About this dashboard', about(), { open: true }) : menu(act('more', 'More about this dashboard'), 'Checkout overview', [['Undo', '', 'Ctrl Z', 'vz-narrow'], ['Redo', '', 'Ctrl Shift Z', 'vz-narrow'], ['Time range…', '', '', 'vz-narrow'], ['Discard', '', '', 'flows-tight'], ['-', '', '', 'flows-tight'], ['About this dashboard…'], ['Add a variable…'], ['Edit as text'], ['-'], ['Copy for an agent'], ['Delete']], { open: o.menu })}`
const changedBoard = (o = {}) => `<div class="vz-dashboard vz-stack">
    <div class="vz-grid">${[D.requests, D.errors, D.slowest, D.budget].map((f) => f({ strip: strip('Quarter') })).join('')}${D.latency({ ...NOW450, note: ['', 'Changed'], strip: strip(), ...o.latency })}${D.errorsBy({ strip: strip(), ...o.errorsBy })}${D.requestsBy({ strip: strip(), ...o.requestsBy })}${D.deps({ strip: strip(), ...o.deps })}${panel({ title: BUSY, span: 6, note: ['', 'New'], strip: strip(), body: chart('connections', { plot: 'panel' }) })}</div>
    <div class="vz-controls">${button('Add a panel', 'data-to="panel-new-blank.html"')}${button('Add a section')}</div>
    <section class="vz-group"><h2 class="vz-group-title">Pods</h2><div class="vz-grid">${D.cpu({ level: 3, strip: strip() })}</div><div class="vz-controls">${button('Add a panel to Pods')}</div></section>
    <div class="vz-grid">${panel({ title: 'Routes', span: 12, body: V.routes(), strip: strip('Full') })}</div></div>`
const NOBODY = 'Nobody else sees what you change until you save it.'
const changing = (o = {}) => stays(V.dashboard({ line: o.line ?? NOBODY, acts: editing(o), board: o.board ?? changedBoard(o), vars: o.vars, title: o.title }))
/** A new panel goes to the end; here it is moved, and saved with the dashboard. */
const placed = () => `<div class="vz-dashboard vz-stack">
    <div class="vz-grid">${[D.requests, D.errors, D.slowest, D.budget].map((f) => f({ strip: strip('Quarter') })).join('')}${D.latency({ strip: strip() })}${D.errorsBy({ strip: strip() })}${D.requestsBy({ strip: strip() })}${D.deps({ strip: strip() })}</div>
    <div class="vz-controls">${button('Add a panel', 'data-to="panel-new-blank.html"')}${button('Add a section')}</div>
    <section class="vz-group"><h2 class="vz-group-title">Pods</h2><div class="vz-grid">${D.cpu({ level: 3, strip: strip() })}${D.memory({ level: 3, strip: strip() })}</div><div class="vz-controls">${button('Add a panel to Pods')}</div></section>
    <div class="vz-grid">${panel({ title: 'Routes', span: 12, body: V.routes(), strip: strip('Full') })}${panel({ title: BUSY, span: 6, note: ['', 'New'], strip: strip(), body: chart('connections', { plot: 'panel' }), attrs: 'data-here' })}</div></div>`
add('panel-new-place', 'Checkout overview, choosing the place of a new panel', () => changing({ n: 1, board: placed() }))
add('dashboard-edit', 'Checkout overview, being changed', () => changing())
add('dashboard-moving', 'Checkout overview, a panel is moved', () => changing({ line: 'Moving Errors by route: after Requests by route, 7 of 11. Enter puts it down, Esc puts it back.', errorsBy: { attrs: 'data-moving' }, requestsBy: { attrs: 'data-drop="after"' } }))
add('dashboard-changes', 'Checkout overview, what will be saved', () => changing({ open: true }))
add('dashboard-newer', 'Checkout overview, changed by somebody else too', () => changing({ line: `Sam saved revision 15 at 15:12: “Queue depth added”. It does not touch your 3 changes. ${link('What Sam changed', 'history.html')}` }))
add('dashboard-not-saved', 'Checkout overview, not saved', () => changing({ line: `${mark('critical')}Not saved: viz did not answer in ${q('10 s')}. Your 3 changes are kept in this browser.${small('Try again')}` }))
add('dashboard-may-propose', 'Checkout overview, with a key that may propose', () => changing({ line: `Your key may propose changes. Somebody who may change dashboards decides. ${link('Use another key')}`, save: 'Propose', to: 'proposal.html' }))
// what a dashboard is called, what it is for, and what it opens on
const about = () => `${field('Name', input('Checkout overview'))}
      ${field('What it answers', text(V.PURPOSE, 3))}
      ${field('Tags', input('service'))}
      <div class="vz-range">${field('Opens on', select(['Last 1 h', 'Last 6 h', 'Last 24 h'], 'Last 6 h'))}${field('Read again', select(['every 30 s', 'every 1 min', 'every 5 min', 'when asked'], 'every 30 s'))}</div>
      <div class="vz-controls">${button('Keep')}</div>
      ${field('Owner', select(['payments', 'platform', 'storefront', 'discovery'], 'payments'), 'Changes at once, for everybody, and is not part of a revision.')}`
add('dashboard-about', 'Checkout overview, what it is for', () => changing({ about: true }))
// a variable: while a dashboard is changed its button opens what it is, not its values
const variable = () => `<div class="vz-range">${field('Name', input('Service'))}${field('In queries', input('$service', 'data-mono'))}</div>
      ${field('Offers', select(['the values of a label', 'a list that you write', 'anything typed', 'a length of time'], 'the values of a label'))}
      <div class="vz-range">${field('Label', input('service', 'data-mono'))}${field('In', input('http_requests_total', 'data-mono'))}</div>
      <p class="vz-help">3 now: checkout-api, cart, catalog.</p>
      ${field('Starts at', select(['checkout-api', 'cart', 'catalog'], 'checkout-api'))}
      <label class="vz-check"><input type="checkbox">Several at once</label>
      <p class="vz-help">8 of 8 panels ask for it, so it cannot be removed.</p>
      <div class="vz-controls">${button('Keep')}</div>`
const serviceBoard = (o = {}) => { const s = o.strip ? { strip: strip() } : {}, n = o.strip ? { strip: strip('Quarter') } : {}
  return `<div class="vz-dashboard vz-stack"><div class="vz-grid">${D.requests(n)}${D.errors(n)}${D.slowest({ title: 'Slowest route, p99', ...n })}${panel({ title: 'Services', span: 3, body: `<p class="vz-number"><span class="vz-stat-value">3</span></p><p class="vz-number-state">checkout-api is the busiest</p>`, ...n })}${D.requestsBy(s)}${D.errorsBy({ note: null, ...s })}${D.latency({ body: chart('latency-plain', { plot: 'panel' }), ...s })}${D.deps({ title: 'What it waits for, p99', ...s })}</div></div>` }
const SERVICE = (open = false) => menuForm(button(`<span class="vz-button-name">Service</span>checkout-api${icon('chevron-down')}`), 'The variable Service', variable(), { open })
add('dashboard-variable', 'Service overview, its variable', () => changing({ title: 'Service overview', vars: SERVICE(true), n: 1, board: serviceBoard({ strip: true }) }))
add('template-service', 'Service overview, not saved yet', () => V.dashboard({ title: 'Service overview', vars: SERVICE(), line: 'Drawn from what you send. Nobody else sees it until you save it.', board: serviceBoard(), acts: `${range()}${button('Discard', 'data-to="dashboards.html"', 'vz-wide')}${button('Save', 'data-tone="blue" data-lead data-to="dashboard-made.html"')}${menu(act('more', 'More about this dashboard'), 'Service overview', [['Discard', '', '', 'vz-narrow'], ['Change it first', '', 'E'], ['Edit as text'], ['Copy for an agent']])}` }))
add('dashboard-made', 'A dashboard, just made', () => V.dashboard({ title: 'Service overview', vars: V.variable('Service', 'checkout-api', ['checkout-api', 'cart', 'catalog'], ''), line: `${P.statement(`Made at 15:16.${undo('data-to="dashboards.html"')}`)} ${V.FIRING}`, board: serviceBoard(), acts: rest({ note: `Revision 1, made at 15:16 by you. 8 panels, read again every ${q('30 s')}.` }) }))
// both changed the same panel
add('dashboard-compare', 'Checkout overview, both changed one panel', () => bar({ at: 'Dashboards' }) + '\n' + view(`${head({ title: 'Checkout overview', line: 'Sam saved revision 15 at 15:12. You both changed Latency by route, p99. Choose which one stays.', acts: button('Back to the dashboard', 'data-to="dashboard-edit.html"') + button('Save', 'data-lead') })}
  <div class="vz-compare"><figure><figcaption>Sam’s: critical above ${q('600 ms')}. It was ${q('500 ms')}.</figcaption>${bare('Latency by route, p99', 'ms', 'latency-600')}<div class="vz-controls">${button('Take Sam’s')}</div></figure><figure><figcaption>Yours: critical above ${q('450 ms')}.</figcaption>${bare('Latency by route, p99', 'ms', 'latency-450')}<div class="vz-controls">${button('Take yours')}</div></figure></div>
  ${section('Taken from both', `<ul class="vz-changes">${[['+', 'Queue depth', 'after Errors by route', 'Sam'], ['+', BUSY, 'after Dependencies, p99', 'You'], ['−', 'Memory by service', 'removed', 'You']].map(([sign, t, w, who]) => `<li class="vz-change"><p><b><span class="vz-change-sign" aria-hidden="true">${sign}</span> ${t}</b>, ${w}. ${who}.</p></li>`).join('')}</ul>`)}`))

// ---- nothing yet: the shared empty lists, leading on; and a frame before anything is asked ----
const use = (what, to, first) => button('Use', `${first ? 'data-tone="blue" ' : ''}aria-label="Use ${what}" data-to="${to}"`)
const none = (at, title, line, rows, or) => bar({ at, firing: 0 }) + '\n' + view(`${head({ title, line, acts: button('Connect an agent', 'data-to="applications-empty.html"') })}
  ${V.start(rows)}
  <p class="vz-secondary">Or ${link('draw a query in Explore', 'explore.html')} and press ${or} beside it.</p>`)
add('dashboards-empty', 'Dashboards, none yet', () => none('Dashboards', 'No dashboards yet', 'Each of these is drawn from what you already send. Change it afterwards.', [['Service', 'Requests, errors and duration, by route', `${P.code('http_request_duration_seconds')}, 3 services`, use('Service', 'template-service.html', true)], ['Hosts', 'CPU, memory, disk and network, by node', `${P.code('node_cpu_seconds_total')}, 4 nodes`, use('Hosts', 'template-service.html')], ['Blank', 'What you add to it', 'Nothing yet', use('Blank', 'panel-new-blank.html')]], 'Add to dashboard'))
add('monitors-empty', 'Monitors, none yet', () => none('Monitors', 'No monitors yet', 'A monitor compares a query with a threshold, and tells somebody when it is past it.', [['Errors of a service', 'Fires when more than 1% of requests fail for 5 min', `${P.code('http_requests_total')}, 3 services`, use('Errors of a service', 'monitor-new.html', true)], ['Latency of a service', 'Fires when p99 is above a threshold for 5 min', `${P.code('http_request_duration_seconds')}, 3 services`, use('Latency of a service', 'monitor-new.html')], ['A disk that fills', 'Fires when a disk is full within 24 h at its present rate', `${P.code('node_filesystem_avail_bytes')}, 4 nodes`, use('A disk that fills', 'monitor-new.html')]], 'New monitor'))
const METRICS = [['http_request_duration_seconds', 'Histogram', '1,296', 'orders'], ['http_requests_total', 'Counter', '108', 'requests'], ['checkout_orders_total', 'Counter', '6', 'requests'], ['payments_db_connections_busy', 'Gauge', '3', 'errors'], ['pod_cpu_usage_cores', 'Gauge', '36', 'orders'], ['pod_memory_working_set_bytes', 'Gauge', '36', 'requests'], ['queue_depth', 'Gauge', '4', 'errors'], ['process_open_fds', 'Gauge', '36', 'requests'], ['go_goroutines', 'Gauge', '36', 'orders'], ['cache_hit_ratio', 'Gauge', '3', 'requests'], ['node_load1', 'Gauge', '4', 'requests'], ['up', 'Gauge', '52', 'requests']]
add('panel-new-blank', 'New panel, nothing asked yet', () => bar({ at: 'Explore' }) + '\n' + view(`${stays(head({ title: 'New panel', line: 'Goes to Checkout overview, at the end. Begin with what it should show.', acts: range({ shares: true }) + button('Cancel', 'data-to="dashboard-edit.html"') }))}
  <div class="vz-explore-row flows-ask" data-open><div class="vz-field">${query('<span class="vz-query-hint">Type a query, or press a metric below. Names and labels complete as you type.</span>')}</div><div class="vz-head-acts">${button('Run query', 'data-tone="blue"')}</div></div>
  ${table('Metrics received', [{ h: 'Metric', key: 1 }, { h: `Last ${q('6 h')}`, keep: 1 }, { h: 'Type' }, { h: 'Series', num: 1, label: 'Series' }], METRICS.map(([m, t, n, k]) => [link(m, 'panel-new.html'), `<svg class="vz-spark" data-spark="${k}" aria-hidden="true"></svg>`, t, n]))}
  <div class="vz-controls">${button('Show the next 50')}</div>`))

// ---- a chart that was added, seen from Explore ----
const podTable = `<div class="vz-table-wrap"><table class="vz-table" role="table" aria-label="Series"><thead><tr role="row"><th role="columnheader" class="vz-label" aria-sort="none"><button class="vz-sort">Pod</button></th><th role="columnheader" class="vz-label vz-right" aria-sort="descending"><button class="vz-sort">Last</button></th><th role="columnheader" class="vz-label vz-right" aria-sort="none"><button class="vz-sort">Max</button></th></tr></thead><tbody>${['x2k4p', 'q8m1z', 'r4t6w'].map((p, i) => `
        <tr role="row"><td role="cell" data-key><span class="vz-series-key"><span class="vz-swatch" data-series="${i + 1}"></span>…${p}</span></td><td role="cell" class="vz-num vz-right">50</td><td role="cell" class="vz-num vz-right">50</td></tr>`).join('')}
      </tbody></table></div>`
const explored = (answer) => V.explore({ mode: 'Metrics', step: V.stepMenu(), query: query(CONNECTIONS), answer, add: `${button('Add to dashboard', 'data-to="panel-new.html"', 'vz-wide')}${button('New monitor', 'data-to="monitor-new.html"', 'vz-wide')}`,
  below: `<div class="vz-beside">${chart('connections-plain', { plot: 'view', legend: 'none' })}${podTable}</div>` })
add('explore', 'Explore metrics', () => explored(`3 series. Highest: checkout-api-7d9f8c6b5-x2k4p, 50 at 13:04.`))
add('panel-added', 'Explore metrics, a panel was added', () => explored(`Added to Checkout overview, at the end. ${link('Open it', 'dashboard-saved.html')}${undo()}`))

// ---- monitors ----
const checked = `<span class="vz-head-age vz-wide">Checked ${q('20 s')} ago</span>`
const monitorMenu = (note) => V.monitorMenu([['-'], ['Edit', '', 'E'], ['Make one like this'], ['Delete…']], note)
const silenceFor = (o = {}) => `${choices('What', ['This monitor, all 3 routes', 'Only POST /v2/orders', 'All of payments, 9 monitors'], 'This monitor, all 3 routes')}
      ${choices('For', ['15 min', '1 h', '4 h', 'Until a time…'], '1 h')}
      ${field('Why', input(o.why ?? ''))}
      <p class="vz-help">Nobody is told until 16:16. viz goes on checking.</p>
      <div class="vz-controls">${button('Silence for 1 h', 'data-tone="yellow" data-to="silenced.html"')}</div>`
const ORDERS = { title: 'checkout p99 latency' }
const taking = (silence) => `${checked}${button('Acknowledge', V.TAKE)}${silence}${monitorMenu()}`
const UNTOLD = `${V.FIRED} <b>Nobody has it yet.</b> payments-oncall was told at 13:07 and is told again at 17:07.`
add('monitor', 'checkout p99 latency', () => V.monitor({ ...ORDERS, state: V.NOW912('critical'), line: UNTOLD, acts: taking(menuForm(button('Silence…'), 'Silence', silenceFor())) }))
add('silence', 'checkout p99 latency, silencing it', () => V.monitor({ ...ORDERS, state: V.NOW912('critical'), line: UNTOLD, acts: taking(menuForm(button('Silence…'), 'Silence', silenceFor({ why: 'Sam is rolling back 4f2a91c' }), { open: true })) }))
add('silenced', 'checkout p99 latency, silenced', () => V.monitor({ ...ORDERS, state: V.NOW912('silenced'), line: `Silenced by you until 16:16, “Sam is rolling back 4f2a91c”.${undo('data-to="monitor.html"')} ${V.FIRED} <b>Nobody has it yet.</b>`, acts: taking(button('End silence', 'data-to="monitor.html"')) }))
const CARTSAYS = 'More than 1% of the requests to cart fail. Look at what was deployed last, then at the payment provider.'
const cartMonitor = (o) => V.monitor({ title: 'cart error ratio', state: `${mark('ok')}cart is at 0.40%, under 1%`, ...o, acts: `${o.age ? `<span class="vz-head-age vz-wide">${o.age}</span>` : checked}${monitorMenu(CARTSAYS)}`,
  graph: panel({ title: 'cart error ratio', unit: `%, highest of ${q('5 min')}`, span: 12, body: chart('week-1', { plot: 'watch', legend: 'none', past: true }), control: range(WEEK) }),
  columns: `${section('Look closer', `<ul class="vz-links"><li>${link('This query in Explore', 'explore.html')}</li><li>${link('Error lines from cart', 'explore-logs.html')}</li></ul>`)}${section('What happened', `<ol class="vz-timeline"><li>${time('15:16')}<span></span><p>Made by you.</p></li></ol><p class="vz-secondary">The bands in the graph are when it would have fired.</p>`)}${section('What it watches', `<dl class="vz-kv"><dt>Fires when</dt><dd>cart error ratio is above 1% for ${q('10 min')}</dd><dt>Tells</dt><dd>payments-oncall, again every ${q('4 h')}</dd><dt>No data</dt><dd>keeps its last state</dd><dt>Checked</dt><dd>every ${q('1 min')}</dd><dt>Owner</dt><dd>payments, made at 15:16 by Dana</dd></dl>`)}` })
add('monitor-saved', 'cart error ratio, just saved', () => cartMonitor({ age: 'Not checked yet', line: `Saved at 15:16.${undo('data-to="monitor-new.html"')} It is checked for the first time in less than a minute. When it fires, payments-oncall is told in Slack.` }))
add('monitor-delete', 'cart error ratio, before deleting', () => cartMonitor({ line: 'Quiet since it was made on 9 Nov. When it fires, payments-oncall is told in Slack.' }) + dialog('Delete cart error ratio?', `<p class="vz-dialog-text">Nobody is told about it any more, and what happened to it is deleted with it. This cannot be undone.</p><label class="vz-field"><span class="vz-label">Type its name to confirm: cart error ratio</span><input class="vz-input" autocomplete="off"></label>`, button('Silence it instead', 'data-to="silence.html"') + button('Delete monitor', 'data-tone="red" disabled')))
// the first of the three views of the monitors
add('monitors', 'Monitors', () => side({ list: MONITORS, name: 'Monitors', at: 'Monitors', line: '34 monitors. 2 firing, 1 not watching, 1 about to fire, 1 silenced, 29 quiet.', body: V.monitorTable(),
  acts: `${segments('Show', ['All', 'Need attention'], 'All')}<input class="vz-input vz-wide" type="search" aria-label="Name, owner or who is told" placeholder="Name, owner or who is told">${P.reading()}${button('New monitor', 'data-to="explore.html"')}${V.listMenu('Monitors')}` }))

// ---- the dashboards ----
const starts = menu(button(`New dashboard${icon('chevron-down')}`), 'New dashboard', [['Service: requests, errors, duration'], ['Hosts: CPU, memory, disk, network'], ['Blank']])
const TAGS = menu(button(`<span class="vz-button-name">Tag</span>all${icon('chevron-down')}`), 'Tag', ['all', 'business', 'databases', 'hosts', 'network', 'service'].map((t) => [t, 'radio', t === 'all']), { end: false, cls: 'vz-wide' })
const boards = (o = {}) => bar({ at: 'Dashboards' }) + '\n' + view(`${head({ title: o.title ?? 'Dashboards', line: o.line ?? `24 dashboards, the last changed first. ${link('1 has a proposal', 'proposal.html')}`, acts: o.acts ?? `${TAGS}<input class="vz-input vz-wide" type="search" aria-label="Name, purpose or owner" placeholder="Name, purpose or owner">${P.reading()}${starts}${V.listMenu('Dashboards', [['-'], ['Deleted dashboards']])}` })}
  ${o.table ?? V.boardTable()}`)
add('dashboards', 'Dashboards', () => boards())
add('dashboard-deleted', 'Dashboards, one just deleted', () => boards({ line: `Checkout overview was deleted. It can be brought back until 18 Dec.${undo('data-to="dashboard.html"')}`, table: V.boardTable(V.BOARDS.filter(([n]) => n !== 'Checkout overview')) }))
const restore = (n) => small('Restore', `aria-label="Restore ${n}" data-to="dashboard.html"`)
add('dashboards-deleted', 'Deleted dashboards', () => boards({ title: 'Deleted dashboards', line: '2 can be brought back, as they were and with their history, until they are gone for good.', acts: button('The 23 dashboards', 'data-to="dashboards.html"'), table: table('Deleted dashboards', [{ h: 'Dashboard', key: 1 }, { h: 'What it answers' }, { h: 'Deleted', label: 'Deleted' }, { h: 'Gone for good', keep: 1 }, { acts: 1 }], [['Checkout overview', V.PURPOSE, '15:16 by you', '18 Dec', restore('Checkout overview')], ['Holiday traffic 2025', 'Do we hold in the last week of November?', '4 Nov by Kim', '4 Dec', restore('Holiday traffic 2025')]]) }))
add('dashboard-gone', 'A deleted dashboard', () => bar({ at: 'Dashboards' }) + '\n' + view(`${head({ title: 'Checkout overview', line: 'Sam deleted this dashboard today at 15:12. It can be brought back until 18 Dec, as it was and with its history.' })}
  <div class="vz-controls">${button('Restore', 'data-tone="blue" data-to="dashboard.html"')}${button('The other 23 dashboards', 'data-to="dashboards.html"')}</div>`))

// ---- write ----
for (const [name, title, write] of all) { fresh(); pages[name] = page(title, write()) }
let stale = []
mkdirSync(here + 'screens', { recursive: true })
for (const [name, html] of Object.entries(pages)) { const f = `${here}screens/${name}.html`, was = existsSync(f) ? readFileSync(f, 'utf8') : null; if (was === html) continue; if (check) stale.push(name); else writeFileSync(f, html) }
const left = readdirSync(here + 'screens').filter((f) => f.endsWith('.html') && !pages[f.slice(0, -5)])
if (left.length) console.error(`screens nobody writes any more: ${left.join(', ')}`)
if (stale.length || (check && left.length)) { console.error(`screens not as compose.mjs writes them: ${stale.join(', ')}. Run node flows/v10/compose.mjs`); process.exit(1) }
console.log(`${Object.keys(pages).length} screens ${check ? 'are as compose.mjs writes them' : 'written'}`)
