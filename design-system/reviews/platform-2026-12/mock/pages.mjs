// The five proposals, drawn with the system's tokens and the mock's own data.
import { existsSync, readFileSync } from 'node:fs'
import { range, json, last, max, min, hhmm, chart, spark, icon, doc } from './kit.mjs'
const T0 = Date.UTC(2026, 10, 18, 9, 30), T1 = Date.UTC(2026, 10, 18, 12, 30)
const SLOT = { catalog: 1, auth: 2, orders: 3, checkout: 4 }
const mark = (s) => `<span class="vz-mark" data-state="${s}"></span>`
const status = (s, w) => `<span class="vz-status" data-state="${s}">${w}</span>`
const sw = (n) => `<span class="vz-swatch" data-series="${n}"></span>`
const by = (l) => (rows) => rows.map((s) => ({ ...s, name: s.labels[l], slot: SLOT[s.labels[l]] })).sort((a, b) => a.slot - b.slot)
const n0 = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(0) : v.toFixed(1))

/* The shell. on: the section; firing: a count beside Monitors; phone: one row. */
export const nav = (on, { phone = false, firing = 2, tenant = 'viz-mock' } = {}) => phone
  ? `<nav class="m-nav" style="gap:14px;padding:0 0 0 16px"><span class="m-brand" style="gap:0">${icon.mark}</span>${['Explore', 'Dashboards', 'Monitors'].map((s) => `<span class="a ${s === on ? 'on' : ''}">${s}${s === 'Monitors' && firing ? `<span class="m-count">${mark('critical')}${firing}</span>` : ''}</span>`).join('')}<span class="m-push" style="display:flex;color:var(--ink-secondary)"><span class="m-tap">${icon.search}</span><span class="m-tap">${icon.user}</span></span></nav>`
  : `<nav class="m-nav"><span class="m-brand">${icon.mark}viz</span>${['Explore', 'Dashboards', 'Monitors'].map((s) => `<span class="a ${s === on ? 'on' : ''}">${s}${s === 'Monitors' && firing ? `<span class="m-count">${mark('critical')}${firing}</span>` : ''}</span>`).join('')}<span class="m-search">${icon.search}Search or jump to<span class="vz-kbd">Ctrl K</span></span><span class="a">${tenant}${icon.down}</span></nav>`
const rangeCtl = (label, { live = false, cls = '' } = {}) => `<span class="m-range ${cls}"><span>${icon.left}</span><span>${icon.clock}${label}${icon.down}</span><span class="${live ? 'off' : ''}">${icon.right}</span></span>`
const legend = (rows, fmt = n0, more = 0) => `<div class="m-legend">${rows.map((s) => `<span>${sw(s.slot)}${s.name}<b>${fmt(last(s))}</b></span>`).join('')}${more ? `<span class="m-muted">and ${more} more</span>` : ''}</div>`
const panel = (title, unit, body, { state = '', note = '' } = {}) => `<section class="m-panel"${state ? ` data-state="${state}"` : ''}><div class="m-ph"><b>${title}</b><span class="m-small m-muted">${unit}</span>${note}<span class="m-more">${icon.more}</span></div>${body}</section>`

/* 1. The dashboard */
export async function dashboard({ theme = 'light', phone = false } = {}) {
  const rate = '[5m]'
  const [req, err, p95, pods] = await Promise.all([
    range(`sum(rate(http_requests_total${rate}))`, T0, T1, 60), range(`sum(rate(http_requests_total{status="500"}${rate})) / sum(rate(http_requests_total${rate}))`, T0, T1, 60),
    range(`histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket${rate})))`, T0, T1, 60), range('sum(up)', T0, T1, 60)])
  const [rs, es, ps, rr] = await Promise.all([
    range(`sum by (service) (rate(http_requests_total${rate}))`, T0, T1), range(`sum by (service) (rate(http_requests_total{status="500"}${rate}))`, T0, T1),
    range(`histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket${rate})))`, T0, T1), range(`sum by (service, route, status) (rate(http_requests_total${rate}))`, T0, T1)])
  const S = by('service'), big = rr.sort((a, b) => last(b) - last(a)), top = big.slice(0, 8).map((s, i) => ({ ...s, slot: i + 1, name: s.labels.route })), rest = big.slice(8)
  const band = rest.length ? rest[0].points.map(([t], i) => [t, Math.min(...rest.map((s) => s.points[i]?.[1] ?? 0)), Math.max(...rest.map((s) => s.points[i]?.[1] ?? 0))]) : null
  const fig = (label, v, unit, okWords, pts, w = 136) => `<section class="m-panel"><div class="m-ph"><b>${label}</b><span class="m-more">${icon.more}</span></div><div class="m-stat"><div class="m-fig">${v}${unit ? `<small>${unit}</small>` : ''}</div>${phone ? '' : `<div style="padding-bottom:8px;text-align:right">${spark(pts, w, 32)}</div>`}</div><div class="m-small" style="color:var(--ink)">${status('ok', okWords)}</div></section>`
  const figs = [
    fig('Requests', last(req[0]).toFixed(0), 'req/s', 'Above 100', req[0].points), fig('Error ratio', (last(err[0]) * 100).toFixed(2), '%', 'Under 2%', err[0].points),
    fig('p95 latency', (last(p95[0]) * 1000).toFixed(0), 'ms', 'Under 1 s', p95[0].points), fig('Pods up', last(pods[0]).toFixed(0), 'of 12', 'All up', pods[0].points)]
  const cw = phone ? 368 : 684, ch = phone ? 176 : 204, o = { w: cw, h: ch, t0: T0, t1: T1, xEvery: phone ? 60 : 30 }
  const charts = [
    panel('Requests by service', 'req/s', chart(S(rs), { ...o, fmt: (v) => v.toFixed(0) }) + legend(S(rs))),
    panel('Errors by service', 'req/s', chart(S(es), { ...o, fmt: (v) => String(v) }) + legend(S(es), (v) => v.toFixed(1))),
    panel('p95 latency by service', 'ms', chart(S(ps).map((s) => ({ ...s, points: s.points.map(([t, v]) => [t, v * 1000]) })), { ...o, fmt: (v) => v.toLocaleString('en') }) + legend(S(ps), (v) => (v * 1000).toFixed(0))),
    panel('Requests by route and status', 'req/s', chart(top.slice(0, 4), { ...o, others: big.slice(4), stroke: 1.5, fmt: (v) => v.toFixed(0) }) + legend(top.slice(0, 4), n0, big.length - 4))]
  const label = (t) => `<h2 class="m-label" style="margin:0 0 6px">${t}</h2>`
  if (phone) return doc(`${nav('Dashboards', { phone: true })}<div style="padding:12px 16px"><h1 class="m-title" style="font:var(--text-heading)">Services overview</h1>
    <div class="m-firing" style="height:44px;margin-top:10px">${mark('critical')}<b style="margin-right:4px">2 firing</b><u>Checkout 5xx ratio</u> and 1 more<span class="m-push" style="display:flex">${icon.right}</span></div>
    <div class="m-row" style="margin:8px 0 14px"><span class="m-range" style="height:44px;flex:1"><span style="width:44px;justify-content:center">${icon.left}</span><span style="flex:1;justify-content:center">${icon.clock}18 Nov, 09:30 to 12:30${icon.down}</span><span style="width:44px;justify-content:center">${icon.right}</span></span><span class="m-btn icon" style="height:44px;width:44px">${icon.more}</span></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px 16px">${figs.join('')}</div><div style="display:grid;gap:18px;margin-top:18px">${charts.join('')}</div></div>`, { theme, w: 400, h: 800, extra: '.m-legend{gap:2px 14px}' })
  return doc(`${nav('Dashboards')}<div style="padding:16px 24px">
    <div class="m-row"><div><h1 class="m-title">Services overview</h1><p class="m-sub">On-call view of the four API services. Answers: is anything unhealthy, and is it traffic, errors, latency or a pod?</p></div><span class="m-push m-small m-muted">Updated just now</span><span class="m-btn icon">${icon.refresh}</span>${rangeCtl('18 Nov, 09:30 to 12:30')}<span class="m-btn icon">${icon.expand}</span><span class="m-btn icon">${icon.more}</span></div>
    <div class="m-firing" style="margin-top:12px">${mark('critical')}<b>2 firing</b><span class="it"><u>Checkout 5xx ratio</u> 6.7%, limit 2%, for 4 min</span><span class="it"><u>Ingest batches stalled</u> no data for 31 min</span></div>
    <div style="margin-top:14px">${label('Health')}<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:24px">${figs.join('')}</div></div>
    <div style="margin-top:18px">${label('Traffic')}<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px">${charts.slice(0, 2).join('')}</div></div>
    <div style="margin-top:18px">${label('Latency and routes')}<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px">${charts.slice(2).join('')}</div></div></div>`, { theme })
}

/* 2. Explore */
export async function explore({ theme = 'light', phone = false } = {}) {
  const rs = by('service')(await range('sum by (service) (rate(http_requests_total[5m]))', T0, T1, 15))
  const code = `<span class="f">sum by</span> <span class="p">(</span>service<span class="p">) (</span><span class="f">rate</span><span class="p">(</span><span class="n">http_requests_total</span><span class="p">[</span>5m<span class="p">]))</span>`
  const peak = rs[0].points.reduce((a, p) => (p[1] > a[1] ? p : a))
  if (phone) return doc(`${nav('Explore', { phone: true })}<div style="padding:12px 16px"><span class="m-seg" style="height:44px;display:flex;margin-bottom:8px">${['Metrics', 'Logs', 'Traces'].map((s, i) => `<span class="${i ? '' : 'on'}" style="flex:1;justify-content:center">${s}</span>`).join('')}</span><div class="m-code" style="font-size:15px;line-height:24px">${code}</div>
    <div class="m-row" style="margin-top:8px"><span class="m-range" style="height:44px;flex:1"><span style="flex:1;justify-content:center;padding:0 6px">${icon.clock}18 Nov, 09:30 to 12:30${icon.down}</span></span><span class="m-btn icon" style="height:44px;width:44px">${icon.more}</span><span class="m-btn" data-tone="blue" style="height:44px">Run</span></div>
    <div class="m-panel" style="margin-top:14px"><div class="m-ph"><b>4 series</b><span class="m-small m-muted">requests per second, every 15 s</span></div>${chart(rs, { w: 368, h: 300, t0: T0, t1: T1, xEvery: 60, fmt: (v) => v.toFixed(0) })}
    <table class="m-table" style="margin-top:8px"><thead><tr><th>Series</th><th>Last</th></tr></thead><tbody>${rs.map((s) => `<tr><td style="height:44px">${sw(s.slot)}${s.name}</td><td style="height:44px">${last(s).toFixed(0)}</td></tr>`).join('')}</tbody></table></div></div>`, { theme, w: 400, h: 800 })
  return doc(`${nav('Explore')}<div style="padding:16px 24px">
    <div class="m-row"><span class="m-seg"><span class="on">Metrics</span><span>Logs</span><span>Traces</span></span><span class="m-push"></span>${rangeCtl('18 Nov, 09:30 to 12:30')}<span class="m-btn">Step 15 s, unit /s${icon.down}</span><span class="m-btn" data-tone="blue">Run query</span></div>
    <div class="m-code" style="margin-top:8px">${code}</div>
    <div class="m-row" style="margin-top:16px"><b style="font:var(--text-ui-strong)">4 series</b><span class="m-small">requests per second. Highest: catalog, ${last(rs[0]).toFixed(0)} at 12:30, ${peak[1].toFixed(0)} at ${hhmm(peak[0])}.</span><span class="m-push m-btn quiet">Add to dashboard</span><span class="m-btn quiet">New monitor</span><span class="m-btn icon quiet">${icon.more}</span><span class="m-seg"><span class="on">Chart</span><span>Table</span><span>Text</span><span>JSON</span></span></div>
    <div style="display:grid;grid-template-columns:1fr 312px;gap:24px;margin-top:10px">${chart(rs, { w: 1056, h: 664, t0: T0, t1: T1, fmt: (v) => v.toFixed(0), xEvery: 15, yticks: 6 })}
    <div><table class="m-table"><thead><tr><th>Series</th><th>Last</th><th>Min</th><th>Max</th></tr></thead><tbody>${rs.map((s) => `<tr><td>${sw(s.slot)}${s.name}</td><td>${last(s).toFixed(0)}</td><td>${min(s).toFixed(0)}</td><td>${max(s).toFixed(0)}</td></tr>`).join('')}</tbody></table></div></div></div>`, { theme })
}

/* 3. The way in */
export async function signin({ theme = 'light' } = {}) {
  const rs = by('service')(await range('histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))', T0, T1))
  const ms = rs.map((s) => ({ ...s, points: s.points.map(([t, v]) => [t, v * 1000]) })), chk = ms.find((s) => s.name === 'checkout'), pk = chk.points.reduce((a, p) => (p[1] > a[1] ? p : a))
  return doc(`<div style="display:grid;grid-template-columns:560px 1fr;height:900px"><div style="padding:24px 24px 24px 72px;display:flex;flex-direction:column">
    <span class="m-brand" style="margin-top:8px">${icon.mark}viz</span>
    <div style="margin-top:136px;max-width:400px"><h1 style="margin:0;font:var(--text-display);letter-spacing:var(--text-display-track)">See what your services are doing</h1>
    <p style="margin:12px 0 28px;font:var(--text-body);color:var(--ink-secondary)">Metrics, dashboards and monitors that people and agents read in the same words.</p>
    <label class="m-label" style="display:block;margin-bottom:4px">API key</label><div class="vz-input" style="height:40px;display:flex;align-items:center;color:var(--ink-muted);font:var(--text-data)">viz_<span class="m-push" style="font:var(--text-small);color:var(--ink-secondary)">Show</span></div>
    <div class="m-row" style="margin:10px 0 16px"><span style="width:16px;height:16px;border-radius:2px;background:var(--ink);color:var(--ground);display:grid;place-items:center">${icon.check.replace('width="16" height="16"', 'width="12" height="12"')}</span>Stay signed in on this device for 30 days</div>
    <span class="m-btn" data-tone="blue" style="height:40px;width:100%;justify-content:center">Sign in</span>
    <p class="m-small" style="margin:16px 0 0">No key? Whoever runs viz for you makes one in Settings, API keys.</p></div>
    <div class="m-row" style="margin-top:auto;gap:24px;color:var(--ink-secondary)"><span class="vz-link">Getting started</span><span class="vz-link">Connect an agent</span><span class="vz-link">Documentation</span></div></div>
    <div style="background:var(--sunken);border-left:1px solid var(--rule);padding:200px 56px 0;display:flex;flex-direction:column"><div style="background:var(--ground);padding:20px 24px 24px;border:1px solid var(--rule);border-radius:8px">
    <div class="m-ph" style="height:auto"><b>p95 latency by service</b><span class="m-small m-muted">ms, 18 Nov</span><span class="m-small m-muted m-push">Example data</span></div>
    ${chart(ms, { w: 716, h: 300, t0: T0, t1: T1, fmt: (v) => v.toLocaleString('en'), marks: [{ t: pk[0], v: pk[1], label: `checkout slowed to ${(pk[1] / 1000).toFixed(1)} s at ${hhmm(pk[0])}`, anchor: 'start', dx: 12, dy: 2 }] })}${legend(ms, (v) => v.toFixed(0))}</div>
    <p class="m-small" style="margin:14px 0 0">This is an example shop. <span class="vz-link" style="color:var(--ink)">Look around it without a key</span></p></div></div>`, { theme })
}

/* 4. The shell: search that finds things */
export async function shell({ theme = 'light' } = {}) {
  const row = (m, name, right, on) => `<div style="display:flex;align-items:center;gap:8px;height:32px;padding:0 12px;${on ? 'background:var(--rule);' : ''}border-radius:2px"><span style="width:16px;display:inline-flex;justify-content:center;color:var(--ink-muted)">${m}</span><span style="${on ? 'font:var(--text-ui-strong)' : ''}">${name}</span><span class="m-push m-small m-muted">${right}</span></div>`
  const g = (t) => `<div class="m-label" style="padding:10px 12px 4px">${t}</div>`
  const hl = (s) => s.replace(/checkout/i, (m) => `<span style="font-weight:600">${m}</span>`)
  const spk = async (e) => spark((await range(e, T0, T1, 120))[0].points, 64, 20)
  return { rows: `${g('Monitors')}${row(mark('critical'), hl('Checkout 5xx ratio'), '6.7%, limit 2%. Firing 4 min', true)}${row(mark('warn'), hl('Checkout p95 latency'), '1.9 s, limit 250 ms. Pending')}${row(mark('ok'), hl('Checkout pod memory'), 'OK')}${g('Dashboards')}${row(icon.expand && '', hl('Checkout path'), '4 panels, by Dana')}${g('Metrics and labels')}${row('', 'http_requests_total where service is ' + hl('checkout'), 'Open in Explore')}${row('', 'http_request_duration_seconds where service is ' + hl('checkout'), 'Open in Explore')}` }
}
export async function palette({ theme = 'light', w = 1440, h = 560 } = {}) {
  const { rows } = await shell()
  const behind = existsSync('out/now-monitors.png') ? `<div style="height:${h - 48}px;overflow:hidden"><img style="width:1440px;margin-top:-48px;display:block" src="data:image/png;base64,${readFileSync('out/now-monitors.png').toString('base64')}"></div>` : ''
  return doc(`${nav('Monitors')}${behind}<div style="position:absolute;inset:0;background:var(--scrim)"></div><div style="position:absolute;left:50%;top:72px;width:640px;margin-left:-320px;background:var(--raised);border-radius:8px;box-shadow:var(--shadow-overlay);padding:8px">
    <div style="display:flex;align-items:center;gap:8px;height:40px;padding:0 12px;border-bottom:1px solid var(--rule);margin:-8px -8px 0;font:var(--text-body)">${icon.search}checkout<span style="width:1px;height:18px;background:var(--ink);margin-left:-7px"></span><span class="m-push m-small m-muted">Esc closes</span></div>${rows}</div>`, { theme, w, h })
}
export const bar = ({ theme = 'light', phone = false, on = 'Explore' } = {}) => doc(nav(on, { phone }), { theme, w: phone ? 400 : 1440, h: 49 })

/* 5. The monitor, at the moment it matters */
export async function monitor({ theme = 'light', phone = false } = {}) {
  const base = (process.env.NIGHT_MOCK ?? 'http://127.0.0.1:19407'), list = await (await fetch(base + '/api/v1/monitors')).json(), now = list.nowMs
  const full = await (await fetch(base + '/api/v1/monitors/mon_a5ddb2fb094988ad')).json(), m = full.monitor, t1 = now, t0 = now - 3 * 3600e3
  const word = { pending: ['warn', 'Went above 2%'], firing: ['critical', 'Firing'], resolved: ['ok', 'Resolved'], notified: ['info', 'Told checkout-oncall'] }
  const hist = full.history.entries.filter((e) => word[e.kind] && !(e.kind === 'notified' && e.status === 'resolved')).reverse().slice(0, 4).map((e) => [hhmm(e.at), word[e.kind][0], word[e.kind][1] + (e.value != null && e.kind === 'firing' ? `, at ${(e.value * 100).toFixed(1)}%` : '')])
  const s = (await range(m.query, t0, t1, 30))[0], pts = s.points.map(([t, v]) => [t, v * 100]), v = m.value * 100, pk = pts.reduce((a, p) => (p[1] > a[1] ? p : a))
  const ends = full.history.entries.filter((e) => e.kind === 'resolved' && e.at > t0 && e.at < m.activeAt).map((e) => e.at), past = ends.length ? Math.max(...ends) : t0
  const strip = [{ from: t0, to: m.activeAt, state: 'none' }, ...(ends.length ? [{ from: t0, to: past, state: 'critical' }] : []), { from: m.activeAt, to: m.firingSince, state: 'warn' }, { from: m.firingSince, to: t1, state: 'critical' }]
  const o = { t0, t1, threshold: { v: 2, label: 'limit 2%', at: t0 + (t1 - t0) * (phone ? 0.42 : 0.35) }, breach: true, strip, fmt: (x) => String(x), yticks: phone ? 2 : 5 }
  const g = [{ points: pts, slot: 1 }], mins = Math.round((now - m.firingSince) / 60000)
  if (phone) return doc(`${nav('Monitors', { phone: true })}<div style="padding:12px 16px 0"><h1 class="m-title">Checkout 5xx ratio</h1>
    <p style="margin:6px 0 0;font:var(--text-heading);letter-spacing:var(--text-heading-track)"><span class="vz-mark" data-state="critical" style="--mark-size:12px;margin-right:8px"></span>${v.toFixed(1)}% now, limit 2%</p>
    <p class="m-sub" style="margin-top:2px">Firing since ${hhmm(m.firingSince)}, ${mins} min. Nobody has it yet.<br>checkout-oncall was told in Slack at ${hhmm(m.firingSince)}.</p>
    <div class="m-row" style="margin:12px 0 14px"><span class="m-btn" data-tone="green" style="height:44px;flex:1;justify-content:center">Acknowledge</span><span class="m-btn" style="height:44px">Silence…</span><span class="m-btn icon" style="height:44px;width:44px">${icon.more}</span></div>
    <div class="m-panel"><div class="m-ph" style="height:24px"><b>Checkout requests answered with a 500</b><span class="m-small m-muted">%</span></div>${chart(g, { ...o, w: 368, h: 226, xEvery: 60 })}
    <div class="m-row" style="margin-top:8px;justify-content:space-between"><span class="m-range" style="height:44px;width:100%"><span style="width:44px;justify-content:center">${icon.left}</span><span style="flex:1;justify-content:center">${icon.clock}Last 3 h${icon.down}</span><span class="off" style="width:44px;justify-content:center">${icon.right}</span></span></div></div>
    <div style="margin-top:12px">${[['Open the runbook', icon.out], ['Break down by route', icon.right], ['What it watches, and its history', icon.down]].map(([w, i]) => `<div style="display:flex;align-items:center;height:44px;border-top:1px solid var(--rule)">${w}<span class="m-push" style="color:var(--ink-muted);display:inline-flex">${i}</span></div>`).join('')}</div></div>`, { theme, w: 400, h: 800 })
  const kv = (rows) => rows.map(([k, w]) => `<div style="display:grid;grid-template-columns:92px 1fr;gap:12px;padding:5px 0"><span class="m-sub">${k}</span><span>${w}</span></div>`).join('')
  return doc(`${nav('Monitors')}<div style="padding:16px 24px">
    <div class="m-row" style="align-items:flex-start"><div><h1 class="m-title">Checkout 5xx ratio</h1><p style="margin:6px 0 0;font:var(--text-heading);letter-spacing:var(--text-heading-track)"><span class="vz-mark" data-state="critical" style="--mark-size:12px;margin-right:8px"></span>${v.toFixed(1)}% now, limit 2%</p><p class="m-sub" style="margin-top:4px">Firing since ${hhmm(m.firingSince)}, ${mins} min. Nobody has it yet. checkout-oncall was told in Slack at ${hhmm(m.firingSince)}, and will be again at ${hhmm(m.firingSince + 4 * 3600e3)}.</p></div>
    <span class="m-push m-btn" data-tone="green">Acknowledge</span><span class="m-btn">Silence…</span><span class="m-btn icon">${icon.more}</span></div>
    <section class="m-panel" style="margin-top:18px"><div class="m-ph" style="height:32px"><b>Checkout requests answered with a 500</b><span class="m-small m-muted">%, over 5 min</span><span class="m-push"></span>${rangeCtl('Last 3 h', { live: true })}</div>${chart(g, { ...o, w: 1392, h: 380, xEvery: 15, marks: [{ t: pk[0], v: pk[1], label: `${pk[1].toFixed(1)}% at ${hhmm(pk[0])}` }] })}</section>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:20px">
    <section class="m-panel"><div class="m-ph" style="margin-bottom:6px"><b>Find the cause</b></div>${[['Open the runbook', icon.out], ['Break down by route', icon.right], ['Open in Explore', icon.right]].map(([w, i]) => `<div style="display:flex;align-items:center;height:32px;border-bottom:1px solid var(--rule)">${w}<span class="m-push" style="color:var(--ink-muted);display:inline-flex">${i}</span></div>`).join('')}</section>
    <section class="m-panel"><div class="m-ph" style="margin-bottom:6px"><b>What it watches</b></div><div class="m-code" style="font-size:12px;line-height:18px">${m.query.replaceAll('"', '&quot;')}</div>${kv([['Fires', 'above 2% for 5 min, checked every 1 min'], ['Tells', 'checkout-oncall, Slack #checkout-oncall']])}</section>
    <section class="m-panel"><div class="m-ph" style="margin-bottom:6px"><b>What happened</b></div>${hist.map(([t, st, w]) => `<div style="display:flex;align-items:center;gap:10px;height:32px;border-bottom:1px solid var(--rule)"><span class="m-small" style="font:var(--text-data)">${t}</span>${mark(st)}<span>${w}</span></div>`).join('')}</section></div></div>`, { theme })
}

/* 6. The same dashboard on a wall, at the frozen night: full screen, no controls, the firing monitors first */
export async function wall({ theme = 'dark' } = {}) {
  const base = (process.env.NIGHT_MOCK ?? 'http://127.0.0.1:19407'), now = Date.UTC(2026, 11, 24, 3, 51), t0 = now - 3 * 3600e3, R = (e) => range(e, t0, now, 60, base)
  const [req, err, p95, pods, rs, es, ps, rr] = await Promise.all(['sum(rate(http_requests_total[5m]))', 'sum(rate(http_requests_total{status="500"}[5m])) / sum(rate(http_requests_total[5m]))', 'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))', 'sum(up)',
    'sum by (service) (rate(http_requests_total[5m]))', 'sum by (service) (rate(http_requests_total{status="500"}[5m]))', 'histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))', 'sum by (service, route, status) (rate(http_requests_total[5m]))'].map(R))
  const S = by('service'), fig = (label, v, unit, words) => `<div class="w-fig"><div class="w-l">${label}</div><div class="w-n">${v}<small>${unit}</small></div><div class="w-s">${status('ok', words)}</div></div>`
  const top = rr.sort((a, b) => last(b) - last(a)).slice(0, 4).map((s, i) => ({ ...s, slot: i + 1, name: s.labels.route }))
  const others = rr.slice(4)
  const c = (title, unit, rows, k, fmt, vfmt, more = 0) => {
    const sc = rows.map((s) => ({ ...s, points: s.points.map(([t, v]) => [t, v * k]) })), names = [...sc].sort((a, b) => last(b) - last(a))
    return `<div class="w-panel"><div class="w-l"><b>${title}</b> ${unit}</div><div style="display:grid;grid-template-columns:700px 180px;gap:24px">${chart(sc, { w: 700, h: 262, t0, t1: now, axis: 72, right: 8, top: 14, stroke: 3, xEvery: 60, fmt, others: more ? others : undefined })}<div class="w-names"><i>Last</i>${names.map((s) => `<span>${sw(s.slot)}${s.name}<b>${vfmt(last(s))}</b></span>`).join('')}${more ? `<span>and ${more} more</span>` : ''}</div></div></div>`
  }
  const n1 = (v) => (v < 10 ? v.toFixed(1) : v.toFixed(0))
  return doc(`<div style="padding:24px 40px;display:grid;gap:22px"><div style="display:flex;align-items:baseline;gap:24px"><span class="w-t">Services overview</span><span class="w-m">Last 3 h, updated 10 s ago</span><span class="w-t m-push">03:51 <span class="w-m">UTC</span></span></div>
    <div class="w-alert"><b>2 firing</b><span>Checkout 5xx ratio is 6.7%, limit 2%, for 4 min</span><span>Ingest batches stalled, no data for 31 min</span></div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:32px">${fig('Requests', last(req[0]).toFixed(0), 'req/s', 'Above 100')}${fig('Error ratio', (last(err[0]) * 100).toFixed(2), '%', 'Under 2%')}${fig('p95 latency', (last(p95[0]) * 1000).toFixed(0), 'ms', 'Under 1 s')}${fig('Pods up', last(pods[0]).toFixed(0), 'of 12', 'All up')}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px 32px">${c('Requests by service', 'req/s', S(rs), 1, (v) => v.toFixed(0), (v) => v.toFixed(0))}${c('Errors by service', 'req/s', S(es), 1, (v) => String(v), n1)}${c('p95 latency by service', 'ms', S(ps), 1000, (v) => v.toLocaleString('en'), (v) => Math.round(v).toLocaleString('en'))}${c('Requests by route and status', 'req/s', top, 1, (v) => v.toFixed(0), (v) => v.toFixed(0), rr.length - 4)}</div></div>`, { theme, w: 1920, h: 1080, extra: `
    .w-t{font:var(--text-display);letter-spacing:var(--text-display-track)} .w-m{font-size:24px;line-height:32px;color:var(--ink-secondary);letter-spacing:0}
    .w-alert{display:flex;align-items:center;gap:48px;height:72px;padding:0 24px;border-radius:4px;background:var(--red);color:#fff;font-size:28px;line-height:34px} .w-alert b{font-weight:600}
    .w-l{font-size:22px;line-height:28px;color:var(--ink-secondary)} .w-l b{font-weight:600;color:var(--ink)}
    .w-fig{border-top:1px solid var(--ink);padding-top:10px} .w-n{font-size:104px;line-height:104px;letter-spacing:-.03em} .w-n small{font-size:36px;letter-spacing:0;color:var(--ink-secondary);margin-left:8px}
    .w-s{font-size:22px;line-height:28px} .w-s .vz-mark{--mark-size:16px}
    .w-panel{border-top:1px solid var(--ink);padding-top:10px} .w-panel .vz-plot text{font-size:17px} .w-names{display:flex;flex-direction:column;gap:6px;font-size:20px;line-height:28px;color:var(--ink-secondary);padding-top:8px} .w-names i{font-style:normal;font-size:17px;line-height:22px;text-align:right;color:var(--ink-muted)} .w-names span{display:flex;align-items:center;gap:8px} .w-names b{margin-left:auto;font-weight:500;color:var(--ink)} .w-names .vz-swatch{width:16px;height:5px}` })
}


/* 7. One panel of twelve pods, as proposed: four coloured, the rest in one thin grey */
export async function pods({ theme = 'light' } = {}) {
  const all = (await range('pod_cpu_usage_cores', T0, T1, 30)).sort((a, b) => max(b) - max(a)), four = all.slice(0, 4).map((s, i) => ({ ...s, slot: i + 1, name: s.labels.pod }))
  return doc(`<div style="padding:12px"><section class="m-panel"><div class="m-ph"><b>CPU by pod</b><span class="m-small m-muted">cores</span><span class="m-more">${icon.more}</span></div>${chart(four, { w: 696, h: 204, t0: T0, t1: T1, stroke: 1.5, others: all.slice(4), fmt: (v) => String(v) })}${legend(four, (v) => v.toFixed(2), all.length - 4)}</section></div>`, { theme, w: 720, h: 316 })
}
