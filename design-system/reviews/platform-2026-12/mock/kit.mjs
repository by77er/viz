// Pieces of the mock-ups: the system's own stylesheet and tokens, real numbers from the development mock, and a small SVG chart.
import { readFileSync } from 'node:fs'
const DS = new URL('../../../dist/', import.meta.url).pathname
const b64 = (f) => readFileSync(DS + 'fonts/' + f).toString('base64')
export const css = () => readFileSync(DS + 'viz.css', 'utf8')
  .replace('fonts/SchibstedGrotesk-Variable.woff2', 'data:font/woff2;base64,' + b64('SchibstedGrotesk-Variable.woff2'))
  .replace('fonts/JetBrainsMono-Variable.woff2', 'data:font/woff2;base64,' + b64('JetBrainsMono-Variable.woff2'))

const MOCK = process.env.MOCK ?? 'http://127.0.0.1:19401'
export async function range(expr, t0, t1, step = 30, base = MOCK) {
  const u = new URL(base + '/api/v1/query_range'); for (const [k, v] of Object.entries({ query: expr, start: t0 / 1000, end: t1 / 1000, step })) u.searchParams.set(k, v)
  const r = await fetch(u); const j = await r.json(); if (j.status !== 'success') throw new Error(expr + ' ' + JSON.stringify(j).slice(0, 200))
  return j.data.result.map((s) => ({ labels: s.metric, points: s.values.map(([t, v]) => [t * 1000, Number(v)]) }))
}
export const json = async (p) => (await fetch(MOCK + p)).json()
export const last = (s) => s.points[s.points.length - 1][1]
export const max = (s) => Math.max(...s.points.map((p) => p[1]))
export const min = (s) => Math.min(...s.points.map((p) => p[1]))
export const hhmm = (t) => new Date(t).toISOString().slice(11, 16)
const P2 = (n) => String(n)

export function ticks(hi, n = 4) {
  const raw = hi / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw - 1e-12)
  const out = []; for (let v = 0; v < hi + step * 0.999; v += step) out.push(+v.toPrecision(12)); return out
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/* series: [{ points, slot, dash }] ; o: w, h (whole svg), t0, t1, fmt(v) for ticks, unit, threshold:{v,label}, strip:[{from,to,state}], band:[lo[],hi[]], stroke, xEvery (min) */
export function chart(series, o) {
  const L = o.axis ?? 44, R = o.right ?? 8, T = o.top ?? 10, strip = o.strip ? 14 : 0, B = 20 + strip, w = o.w, h = o.h
  const hi = o.max ?? Math.max(...series.map(max), ...(o.others ?? []).map(max), o.threshold ? o.threshold.v * 1.05 : 0, o.band ? Math.max(...o.band.map((b) => b[2])) : 0)
  const tk = ticks(hi, o.yticks ?? 4), top = tk[tk.length - 1]
  const x = (t) => L + ((t - o.t0) / (o.t1 - o.t0)) * (w - L - R), y = (v) => T + (1 - v / top) * (h - T - B)
  const fmt = o.fmt ?? ((v) => String(v))
  let s = `<svg class="m-plot vz-plot" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="height:${h}px;width:${w}px">`
  for (const v of tk) { const yy = Math.round(y(v)) + 0.5; s += `<line class="${v === 0 ? 'vz-baseline' : 'vz-gridline'}" x1="${L}" x2="${w - R}" y1="${yy}" y2="${yy}"/><text x="${L - 8}" y="${yy + 4}" text-anchor="end">${esc(fmt(v))}</text>` }
  const every = (o.xEvery ?? 30) * 60000, xs = [o.t0]; for (let t = Math.ceil((o.t0 + 1) / every) * every; t < o.t1; t += every) xs.push(t); xs.push(o.t1)
  const cw = o.tickW ?? 52; let prev = -99; xs.forEach((t, i) => { const xx = x(t), endx = x(o.t1); if (i && i < xs.length - 1 && (xx - prev < (prev === x(o.t0) ? cw + 14 : cw) || endx - xx < cw + 14)) return; prev = xx; s += `<text x="${xx.toFixed(1)}" y="${h - strip - 5 + (strip ? 0 : 0)}" text-anchor="${i === 0 ? 'start' : i === xs.length - 1 ? 'end' : 'middle'}">${hhmm(t)}</text>` })
  if (o.band) { const up = o.band.map(([t, , b]) => `${x(t).toFixed(1)},${y(b).toFixed(1)}`), dn = o.band.map(([t, a]) => `${x(t).toFixed(1)},${y(a).toFixed(1)}`).reverse(); s += `<polygon class="vz-other-band" points="${up.join(' ')} ${dn.join(' ')}"/>` }
  if (o.shade) for (const r of o.shade) s += `<rect class="vz-span" x="${x(r.from).toFixed(1)}" y="${T}" width="${(x(r.to) - x(r.from)).toFixed(1)}" height="${h - T - B}"/>`
  if (o.breach) { const lim = o.threshold.v, yl = y(lim); for (const g of series) { let run = []; const flush = () => { if (run.length > 1) s += `<polygon class="m-breach" points="${x(run[0][0]).toFixed(1)},${yl.toFixed(1)} ${run.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} ${x(run[run.length - 1][0]).toFixed(1)},${yl.toFixed(1)}"/>`; run = [] }; for (const p of g.points) (p[1] > lim ? run.push(p) : flush()); flush() } }
  if (o.threshold) { const yy = Math.round(y(o.threshold.v)) + 0.5; s += `<line class="vz-threshold" x1="${L}" x2="${w - R}" y1="${yy}" y2="${yy}"/>` }
  const pathOf = (g) => { let d = '', pen = false, pt = null; for (const [t, v] of g.points) { if (!Number.isFinite(v)) { pen = false; continue } if (pt && t - pt > (o.gap ?? 1e12)) pen = false; d += `${pen ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; pt = t } return d }
  if (o.others) for (const g of o.others) s += `<path class="m-other" d="${pathOf(g)}"/>`
  for (const g of [...series].reverse()) {
    let d = '', pen = false, pt = null; for (const [t, v] of g.points) { if (!Number.isFinite(v)) { pen = false; continue } if (pt && t - pt > (o.gap ?? 1e12)) pen = false; d += `${pen ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; pt = t }
    s += `<path class="vz-line" data-series="${g.slot}" d="${d}" style="stroke-width:${g.stroke ?? o.stroke ?? 2}px${o.solid ? ';stroke-dasharray:none' : ''}"/>`
    if (o.dots) { const [t, v] = g.points[g.points.length - 1]; s += `<circle class="vz-dot" data-series="${g.slot}" cx="${x(t).toFixed(1)}" cy="${y(v).toFixed(1)}" r="4"/>` }
  }
  if (o.threshold?.label) { const yy = Math.round(y(o.threshold.v)); s += `<text class="vz-on-plot" x="${(o.threshold.at ? x(o.threshold.at) : L + 6).toFixed(1)}" y="${yy - 5}">${esc(o.threshold.label)}</text>` }
  if (o.strip) s += `<text x="${L - 8}" y="${h - 1}" text-anchor="end">state</text>`
  if (o.strip) for (const r of o.strip) { const x0 = x(Math.max(o.t0, r.from)), x1 = x(Math.min(o.t1, r.to)); s += `<rect class="m-strip" data-state="${r.state}" x="${x0.toFixed(1)}" y="${h - 6}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="4"/>` }
  if (o.marks) for (const m of o.marks) { const xx = x(m.t); s += `<circle class="m-ring" cx="${xx.toFixed(1)}" cy="${y(m.v).toFixed(1)}" r="5"/><text class="vz-on-plot" x="${(xx + (m.dx ?? -10)).toFixed(1)}" y="${(y(m.v) + (m.dy ?? 4)).toFixed(1)}" text-anchor="${m.anchor ?? 'end'}">${esc(m.label)}</text>` }
  return s + '</svg>'
}
/* a neutral sparkline, last point marked */
export function spark(points, w = 120, h = 32, lo0 = false) {
  const vs = points.map((p) => p[1]), hi = Math.max(...vs), lo = lo0 ? 0 : Math.min(...vs), t0 = points[0][0], t1 = points[points.length - 1][0]
  const x = (t) => 1 + ((t - t0) / (t1 - t0)) * (w - 6), y = (v) => 3 + (1 - (v - lo) / (hi - lo || 1)) * (h - 6)
  const d = points.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('')
  const [t, v] = points[points.length - 1]
  return `<svg class="m-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}"/><circle cx="${x(t).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.5"/></svg>`
}
// One icon set: 16 px box, 1.5 px stroke, currentColor.
const I = (d) => `<svg class="m-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
export const icon = {
  mark: `<svg class="m-mark" viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M1 12 L5 5 L8 9 L11 3 L15 12"/></svg>`,
  left: I('<path d="M10 3.5 5.5 8l4.5 4.5"/>'), right: I('<path d="M6 3.5 10.5 8 6 12.5"/>'), down: I('<path d="M4 6.5 8 10.5 12 6.5"/>'),
  search: I('<circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3.3 3.3"/>'), more: I('<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2"/>'),
  refresh: I('<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>'), expand: I('<path d="M9.5 3H13v3.5M6.5 13H3V9.5M13 3 9 7M3 13l4-4"/>'),
  user: I('<circle cx="8" cy="5.5" r="2.5"/><path d="M3.5 13c.6-2.4 2.3-3.6 4.5-3.6s3.9 1.2 4.5 3.6"/>'), clock: I('<circle cx="8" cy="8" r="5.25"/><path d="M8 5v3.2l2 1.3"/>'),
  bell: I('<path d="M4.5 11V7.2a3.5 3.5 0 0 1 7 0V11l1 1.2h-9L4.5 11ZM7 14h2"/>'), out: I('<path d="M6.5 3H3v10h10V9.5M9.5 3H13v3.5M13 3 7.5 8.5"/>'), plus: I('<path d="M8 3.5v9M3.5 8h9"/>'), check: I('<path d="m3.5 8.5 3 3 6-7"/>'),
}
export const mockCss = `
html,body{margin:0;background:var(--ground)} *{box-sizing:border-box}
.m-page{width:var(--mw);height:var(--mh);overflow:hidden;background:var(--ground);color:var(--ink);font:var(--text-ui);position:relative}
.m-nav{height:48px;display:flex;align-items:center;gap:var(--space-6);padding:0 var(--space-6);border-bottom:1px solid var(--rule)}
.m-nav .a{color:var(--ink-secondary);display:inline-flex;align-items:center;gap:6px;white-space:nowrap} .m-nav .a.on{color:var(--ink);font:var(--text-ui-strong)}
.m-brand{display:inline-flex;align-items:center;gap:var(--space-2);font:var(--text-heading);letter-spacing:var(--text-heading-track)} .m-mark{display:block}
.m-count{display:inline-flex;align-items:center;gap:4px;font:var(--text-small);font-weight:600;color:var(--ink)}
.m-count .vz-mark{margin:0} .m-tap{width:44px;height:47px;display:grid;place-items:center}
.m-search{margin-left:auto;width:280px;height:32px;display:flex;align-items:center;gap:8px;padding:0 8px;background:var(--sunken);border:1px solid var(--rule);border-radius:4px;color:var(--ink-muted);font:var(--text-ui)}
.m-search .vz-kbd{margin-left:auto}
.m-btn{height:32px;display:inline-flex;align-items:center;gap:6px;padding:0 12px;border:1px solid var(--rule);border-radius:4px;background:var(--ground);color:var(--ink);font:var(--text-ui);white-space:nowrap}
.m-btn.icon{width:32px;padding:0;justify-content:center} .m-btn.quiet{border-color:transparent;color:var(--ink-secondary);background:transparent} .m-btn.sm{height:24px;padding:0 6px;font:var(--text-small)} .m-btn.sm.icon{width:24px;padding:0}
.m-btn[data-tone]{border-color:transparent;font:var(--text-ui-strong)} .m-btn[data-tone=blue]{background:var(--blue);color:var(--on-blue)} .m-btn[data-tone=green]{background:var(--green);color:var(--on-green)}
.m-range{display:inline-flex;height:32px;border:1px solid var(--rule);border-radius:4px;overflow:hidden} .m-range>*{display:inline-flex;align-items:center;gap:6px;padding:0 8px;border-left:1px solid var(--rule);white-space:nowrap} .m-range>:first-child{border-left:0} .m-range .off{color:var(--ink-disabled)}
.m-seg{display:inline-flex;height:32px;border:1px solid var(--rule);border-radius:4px;overflow:hidden} .m-seg>*{display:inline-flex;align-items:center;padding:0 12px;border-left:1px solid var(--rule);color:var(--ink-secondary)} .m-seg>:first-child{border-left:0} .m-seg .on{background:var(--rule);color:var(--ink);font:var(--text-ui-strong);box-shadow:inset 0 -2px 0 var(--ink)}
.m-row{display:flex;align-items:center;gap:var(--space-2)} .m-push{margin-left:auto}
.m-title{font:var(--text-title);letter-spacing:var(--text-title-track);margin:0} .m-sub{color:var(--ink-secondary);margin:0}
.m-small{font:var(--text-small);color:var(--ink-secondary)} .m-muted{color:var(--ink-muted)} .m-label{font:var(--text-label);color:var(--ink-secondary)}
.m-panel{border-top:1px solid var(--ink);padding-top:10px;min-width:0} .m-panel[data-state=critical]{border-top:4px solid var(--status-critical);padding-top:7px} .m-panel[data-state=warn]{border-top:4px solid var(--status-warn);padding-top:7px}
.m-ph{display:flex;align-items:center;gap:var(--space-2);height:20px} .m-ph b{font:var(--text-ui-strong)} .m-ph .m-more{margin-left:auto;color:var(--ink-muted);display:inline-flex}
.m-legend{position:relative;display:flex;flex-wrap:wrap;gap:4px 16px;font:var(--text-small);color:var(--ink-secondary);padding-left:44px} .m-legend span{display:inline-flex;align-items:center;gap:6px;white-space:nowrap} .m-legend b{font:var(--text-data);color:var(--ink)} .m-legend::before{content:"Last";position:absolute;left:0;top:2px;width:36px;text-align:right;font:var(--text-micro);color:var(--ink-muted)}
.m-firing{display:flex;align-items:center;gap:8px;height:32px;padding:0 12px;background:var(--sunken);border:1px solid var(--rule);border-radius:4px;color:var(--ink-secondary);white-space:nowrap;overflow:hidden} .m-firing b{font:var(--text-ui-strong);color:var(--ink);margin-right:16px} .m-firing u{color:var(--ink);text-underline-offset:3px} .m-firing span.it{margin-right:24px}
.m-plot{display:block;overflow:visible} .m-plot .m-strip{fill:var(--rule)} .m-plot .m-strip[data-state=critical]{fill:var(--status-critical)} .m-plot .m-strip[data-state=warn]{fill:var(--status-warn)} .m-plot .m-strip[data-state=ok]{fill:var(--rule-control)}
.m-plot .m-breach{fill:color-mix(in srgb,var(--status-critical) 18%,transparent)}
.m-plot .m-other{fill:none;stroke:var(--rule-control);stroke-width:1px;stroke-linejoin:round}
.m-plot .m-ring{fill:none;stroke:var(--ink);stroke-width:1.5px}
.m-spark path{fill:none;stroke:var(--ink-muted);stroke-width:1.5px;stroke-linejoin:round} .m-spark circle{fill:var(--ink)}
.m-fig{font:var(--text-display);letter-spacing:var(--text-display-track);white-space:nowrap} .m-fig small{font:var(--text-heading);font-weight:400;color:var(--ink-secondary);letter-spacing:0;margin-left:2px}
.m-stat{display:grid;grid-template-columns:auto 1fr;align-items:end;column-gap:12px;min-width:0}
.m-code{overflow-wrap:anywhere;font:var(--text-code);background:var(--sunken);border:1px solid var(--rule);border-radius:4px;padding:7px 12px;white-space:pre-wrap} .m-code .n{font-weight:500;color:var(--ink)} .m-code .f{color:var(--ink-secondary)} .m-code .p{color:var(--ink-muted)} .m-code .s{color:var(--ink)}
.m-table{width:100%;border-collapse:collapse;font:var(--text-ui)} .m-table th{font:var(--text-label);color:var(--ink-secondary);text-align:right;padding:0 0 6px 12px;border-bottom:1px solid var(--rule)} .m-table td{height:32px;border-bottom:1px solid var(--rule);text-align:right;font:var(--text-data);padding:0 0 0 12px;white-space:nowrap} .m-table :is(th,td):first-child{text-align:left;padding-left:0} .m-table td:first-child{font:var(--text-ui)} .m-table .vz-swatch{margin-right:8px;vertical-align:middle}
`
export const doc = (body, { theme = 'light', w = 1440, h = 900, extra = '' } = {}) => `<!doctype html><html class="vz" data-theme="${theme}" style="color-scheme:${theme}"><head><meta charset="utf-8"><style>${css()}</style><style>${mockCss}${extra}</style></head><body class="vz"><div class="m-page" style="--mw:${w}px;--mh:${h}px">${body}</div></body></html>`
