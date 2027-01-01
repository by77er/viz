// Component CSS read as CSS: the properties earlier reviews found broken, and their fixes, stated as requirements on the parsed rules, so
// removing a fix fails the check (presence), and the rules that confine colour, shape and motion hold everywhere (structure).
// rules: [{ sel: [selector], decls: [[prop, value, node, important]], cond: [at-rule prelude], line }], from lib/lint.mjs.
import { csstree } from './lint.mjs'
const N = (s) => String(s).replace(/\s+/g, '').toLowerCase()
export function structure(rules, { fail, tokens }) {
  let checked = 0
  const R = rules.map((r) => ({ ...r, nsel: r.sel.map(N), nd: r.decls.map(([p, v, , imp]) => [p, N(v), imp]), ncond: r.cond.map(N) }))
  const decl = (r, p) => r.nd.filter(([q]) => q === p).map(([, v]) => v)
  const has = (selFn, p, valFn, condFn = () => true) => R.some((r) => condFn(r.ncond) && r.nsel.some(selFn) && decl(r, p).some(valFn))
  const need = (ok, msg) => { checked++; if (!ok) fail(msg) }
  const coarse = (c) => c.some((x) => x.includes('(pointer:coarse)')), fine = (c) => !coarse(c)
  const eq = (s) => (x) => x === N(s), inc = (s) => (x) => x.includes(N(s)), val = (s) => (v) => v === N(s), vinc = (s) => (v) => v.includes(N(s))

  // ---- confinement: colour belongs to action buttons, status marks, chart series and the focus ring ----
  // v10: what is past a threshold is washed inside a plot, and the wall's band is filled, each with a colour nothing else has
  const fam = (t) => (t === 'critical-wash' ? 'wash' : /^(critical-fill|on-critical)$/.test(t) ? 'band' : /^(warn-fill|on-warn)$/.test(t) ? 'unknown' : /^(blue|red|green|yellow)(-hover|-pressed|-edge)?$|^on-(blue|red|green|yellow)$/.test(t) ? 'action' : /^status-/.test(t) ? 'status' : /^series(-\d|-other)?$/.test(t) ? 'series' : t === 'focus' ? 'focus' : null)
  for (const r of R) for (const [p, v] of r.nd) for (const m of v.matchAll(/var\(--([a-z0-9-]+)/g)) { const t = m[1], f = fam(t); if (!f) continue
    for (const s of r.nsel) { checked++
      const ok = f === 'action' ? s.includes(`[data-tone="${t.replace(/^on-/, '').replace(/-(hover|pressed|edge)$/, '')}"]`)
        : f === 'status' ? /\.vz-(status|mark)\[data-state=|\[aria-invalid="true"\]/.test(s)
        : f === 'series' ? /\[data-series|\.vz-swatch|\.vz-plot/.test(s)
        : f === 'wash' ? /^\.vz-plot/.test(s)
        : f === 'band' ? s.startsWith('.vz-wall-band[data-state="critical"]')
        : f === 'unknown' ? s.startsWith('.vz-wall-band[data-state="warn"]')
        : /:focus(-visible|-within)?/.test(s)
      if (!ok) fail(`${s} uses --${t} (${p}, line ${r.line}): ${f === 'action' ? 'an action colour belongs to its own toned button only ([data-tone="…"]), never to selection, state or decoration' : f === 'status' ? 'a status colour belongs to a status mark (or an invalid field) only' : f === 'series' ? 'a series colour belongs to a chart and its legend only' : f === 'wash' ? 'critical-wash marks what is past a threshold inside a plot, and nothing else' : f === 'band' ? 'the filled band belongs to the wall screen while something fires that nobody has, and to nothing else' : f === 'unknown' ? 'the yellow band belongs to the wall screen while viz does not answer, and to nothing else' : 'the focus colour belongs to the focus ring only'}`) } }
  // nothing is fully rounded, nothing glows, one shadow (lint.mjs reads each value; here, where they may appear)
  for (const r of R) for (const [p, v] of r.nd) if (p === 'box-shadow' && v.includes('var(--shadow-overlay)')) for (const s of r.nsel) { checked++; if (!/\.vz-(menu|dialog|notice|tooltip|search)/.test(s)) fail(`${s} has shadow-overlay (line ${r.line}): the one shadow means "this floats", for overlays only`) }

  // ---- motion: a press is never eased; nothing appears on hover ----
  const transitioned = R.filter((r) => r.nd.some(([p, v]) => /^transition(-property)?$/.test(p) && v !== 'none')).flatMap((r) => r.nsel.map((s) => s.replace(/\[[^\]]*\]|:[a-z-]+(\([^)]*\))?/g, '')))
  for (const r of R) for (const s of r.nsel) if (/:active|\[data-pressed\]|\[aria-busy="true"\]/.test(s)) {
    for (const [p, v] of r.nd) if (/^transition(-duration)?$/.test(p) && !/^(0s|none|0ms)$/.test(v)) { checked++; fail(`${s} sets ${p}: ${v} (line ${r.line}): a press is painted in the next frame, never eased`) }
    const base = s.replace(/\[[^\]]*\]|:[a-z-]+(\([^)]*\))?/g, ''), coveredBy = s.replace(/\[data-tone="[^"]*"\]|\[data-quiet\]/g, '')
    if (transitioned.includes(base)) { checked++; if (!R.some((q) => q.nsel.some((x) => x === coveredBy || x === s) && q.nd.some(([p, v]) => /^transition(-duration)?$/.test(p) && /^(0s|none|0ms)$/.test(v)))) fail(`${s} (line ${r.line}) changes a control that has a transition, and no press rule for it sets transition-duration: 0s: the press would ease in`) } }
  // no colour is ever eased (Motion: animate opacity and position only): a change of theme moves every colour at once, and an eased colour
  // would start a transition on every control and show the old theme after the change is drawn (v8: the theme change's trace)
  // v9 (the v8 review's V2b and V3): every property that carries a colour, the logical longhands and shorthands included (border-block-end-color,
  // border-inline-start, accent-color …), however it is spelled (escapes decoded, a vendor prefix dropped); a property list taken from a custom
  // property (transition-property: var(--p)) cannot be read, so it fails whatever it holds; and a duration with no property list in its rule
  // eases the initial list, all. tools/audit.mjs reads the same as computed, at rest, hovered and across a change of theme.
  const COLOUR = /^(all|.*color|background|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?|outline|fill|stroke|box-shadow|text-shadow|text-decoration|text-emphasis|column-rule|-webkit-text-stroke)$/
  const ident = (x) => { try { return csstree.ident.decode(x).toLowerCase().replace(/^-(webkit|moz|ms|o)-(?!text-stroke)/, '') } catch { return x.toLowerCase() } }
  for (const r of R) for (const [p0, v] of r.decls) { const p = p0.replace(/^-(webkit|moz|ms|o)-/, ''); if (!/^transition(-property|-duration)?$/.test(p) || String(v).trim() === 'none') continue
    if (p === 'transition-duration') { if (String(v).split(',').every((d) => /^\s*0(s|ms)?\s*$/.test(d)) || r.decls.some(([q]) => /^(-webkit-)?transition(-property)?$/.test(q))) continue
      for (const s of r.nsel) { checked++; fail(`${s} sets transition-duration: ${v} (line ${r.line}) with no transition-property in its rule: it eases every property (the initial list is all), colours included`) } continue }
    for (const s of r.nsel) { checked++
      const props = String(v).split(',').map((x) => x.trim().split(/\s+/)[0]), unread = /var\(/.test(p === 'transition' ? props.join(' ') : String(v))
      if (unread || props.some((x) => COLOUR.test(ident(x)) || (p === 'transition' && /^\d/.test(x)))) fail(`${s} transitions ${v} (line ${r.line}): no colour is eased; a hover, like a press and a change of theme, is drawn in the next frame${unread ? ' (a property list taken from a custom property cannot be read, so it is not allowed)' : ''}`) } }
  // every :active has a [data-pressed] twin (a finger's press, painted from pointerdown by viz-press.js), with the same declarations
  for (const r of R) for (const s of r.nsel) if (s.includes(':active')) { checked++; const twin = s.replace(/:active/g, '[data-pressed]'); if (!R.some((q) => q.nsel.includes(twin) && N(JSON.stringify(q.nd)) === N(JSON.stringify(r.nd)))) fail(`${s} (line ${r.line}) has no [data-pressed] twin with the same declarations: a finger's press would not paint until the release`) }

  // ---- presence: the fixes of v4, v5 and v6 ----
  need(has(eq('.vz :focus-visible'), 'outline', val('var(--stroke) solid var(--focus)')) && has(eq('.vz :focus-visible'), 'outline-offset', val('var(--stroke)')), 'the focus ring is gone: .vz :focus-visible must draw outline: var(--stroke) solid var(--focus), offset by var(--stroke), on every focusable element')
  for (const r of R) for (const s of r.nsel) if (s.includes(':focus-visible') && decl(r, 'outline').some((v) => /^(0|none)/.test(v))) { const subject = s.replace(/:focus-visible/, ''); checked++
    if (R.filter((q) => q.nsel.some((x) => x.includes(`:has(${subject.split(/[\s>]/).pop()}:focus-visible)`)) && q.nd.some(([p, v]) => p === 'box-shadow' && v.includes('var(--focus)'))).length < 3) fail(`${s} removes the outline (line ${r.line}) and nothing draws its ring instead (three cell rules with box-shadow in --focus, :has(…:focus-visible))`) }
  for (const btn of ['.vz-series', '.vz-waterfall-span']) need(R.filter((r) => r.nsel.some((x) => x.includes(N(`:has(${btn}:focus-visible)`)) && /td(:first-child|:last-child)?$/.test(x)) && r.nd.some(([p, v]) => p === 'box-shadow' && v.includes('var(--focus)'))).length >= 3, `the row of ${btn} has no focus ring drawn by its cells (td, first and last cell, box-shadow in focus): a keyboard user cannot see which row is focused`)
  // coarse pointer: every control a 44 px hit area
  const touch = [['.vz-button::after', 'height'], ['.vz-segmented button::after', 'height'], ['.vz-segmented a::after', 'height'], ['.vz-choice', 'height'], ['.vz-search-list [role="option"]', 'min-height'], ['.vz-bar-search::after', 'height'], ['.vz-bar a', 'min-width'], ['.vz-tabs button::after', 'height'], ['.vz-nav a::after', 'height'], ['.vz-progress-action::after', 'height'], ['.vz-check', 'min-height'], ['.vz-done', 'min-height'], ['.vz-sort', 'min-height'], ['.vz-menu [role^="menuitem"]:where(:not(.vz-button))', 'height'], ['.vz-details > summary', 'min-height'], ['.vz-input', 'height'], ['.vz-select', 'height'], ['.vz-query', 'min-height'], ['.vz-tree-toggle', 'height'], ['.vz-table[data-fold] tbody tr', 'min-height']]
  for (const [s, p] of touch) need(has(eq(s), p, vinc('var(--control-touch)'), coarse), `with a coarse pointer, ${s} has no ${p} of control-touch: its hit area is under 44 px`)
  need(has(inc('.vz-button::after'), 'width', val('max(100%, var(--control-touch))'), coarse), 'with a coarse pointer, a button\'s hit area is not at least control-touch wide')
  need(has(inc('.vz-table tr:has(a, button, input, select) td'), 'height', vinc('var(--control-touch)'), coarse), 'with a coarse pointer, table rows that hold a control are not control-touch tall: targets in neighbouring rows overlap')
  need(has(inc(':is(.vz-links, .vz-timeline) > li > .vz-link'), 'min-height', val('var(--control-touch)'), coarse) && R.some((r) => coarse(r.ncond) && r.nsel.some((x) => x.includes(N('.vz-link:not(:is(p, li, .vz-help, .vz-secondary, .vz-text, .vz-page-sub) .vz-link')))), 'with a coarse pointer, a link inside running text (p, li, a help line, prose) must keep its line and a standalone link (a list of links, a timeline line) must be control-touch tall (v5 review, m1)')
  // the chart's reserved height, from the same custom properties the coarse block sets (v4 review, B2)
  const reserve = R.find((r) => r.nsel.includes('.vz-chart') && decl(r, 'min-height').length)
  need(!!reserve && ['var(--chart-plot)', 'var(--strip)', 'var(--chart-foot)', 'var(--legend-head)', 'var(--legend-row)', 'var(--legend-rows', 'var(--legend-notes'].every((x) => decl(reserve, 'min-height')[0].includes(N(x))), 'the chart reserves its height without reading --chart-plot, --strip, --chart-foot, --legend-head, --legend-row, --legend-rows and --legend-notes: on a phone it would reserve the wrong height (v4 B2)')
  need(!R.some((r) => r.nsel.some((x) => x.includes('[style*='))), 'a rule is keyed on an inline style attribute ([style*=…]): the reservation must hold when the custom properties come from a stylesheet (v5 review, m7)')
  for (const p of ['--chart-foot', '--legend-head', '--legend-row']) need(has(eq('.vz-chart'), p, vinc('var(--control-touch)'), coarse), `the coarse-pointer block does not set ${p} on .vz-chart from control-touch: the reserved height would ignore the touch-size legend (v4 B2, v5 X27)`)
  need(has(eq('.vz'), '--strip', val('var(--control-touch)'), coarse), 'the coarse-pointer block does not make the strip control-touch tall')
  need(has(eq('.vz-plot'), 'height', (v) => v.includes('var(--chart-plot)') && v.includes('var(--strip)')), 'the plot\'s height does not come from --chart-plot and --strip')
  need(has(eq('.vz-plot'), 'touch-action', val('pan-y')), 'the plot lost touch-action: pan-y: a finger dragging for the crosshair would scroll the page')
  // the second channel: dashed slots, in lines and swatches; emphasis from the legend
  for (const i of [5, 6, 7, 8]) { need(R.some((r) => r.nsel.includes(`[data-series="${i}"]`) && r.nd.some(([p]) => p === '--pattern')), `[data-series="${i}"] has no --pattern: slots 5 to 8 must be dashed, the second channel beside colour`)
    need(R.some((r) => r.nsel.includes(`.vz-swatch[data-series="${i}"]`) && decl(r, 'border-inline').some((v) => v.includes('solid') && v.includes('var(--series)')) && decl(r, 'background').includes('transparent')), `.vz-swatch[data-series="${i}"] is not drawn dashed (two dashes and a gap: transparent fill, border-inline in the series colour)`) }
  need(has(eq('.vz-plot .vz-line[data-series]'), 'stroke-dasharray', vinc('var(--pattern')), '.vz-plot .vz-line[data-series] does not draw --pattern: dashed slots would be drawn solid')
  need(has(eq('.vz-plot[data-emph] .vz-series-g:not([data-emph-on]) .vz-line'), 'stroke', val('var(--series-other)')) && has(eq('.vz-plot[data-emph] .vz-series-g:not([data-emph-on]) .vz-line'), 'stroke-width', val('var(--hairline)')), 'emphasis from the legend is gone: the lines that step back must be series-other hairlines')
  // v8: a chart off screen is skipped (content-visibility: auto), so a change of theme restyles what is on screen; it keeps its reserved
  // height while skipped and draws its rings and hit areas inside its clip margin (the ring and hit-area guards in tools/audit.mjs)
  need(R.some((r) => r.nsel.includes('.vz-chart') && r.ncond.length === 0 && decl(r, 'content-visibility').includes('auto') && decl(r, 'overflow-clip-margin').length), '.vz-chart is not content-visibility: auto with an overflow-clip-margin: a change of theme restyles every chart on the page, on screen or not (the theme budget row)')
  // and no later or narrower rule undoes it for some charts (v9; the v8 review's V4: .vz-panel .vz-chart { content-visibility: visible }); what
  // each chart computes is read as rendered by tools/audit.mjs (skip) and tools/check.mjs
  for (const r of R) for (const s of r.nsel) if (/\.vz-chart(\[[^\]]*\]|:[\w-]+(\([^)]*\))?)*$/.test(s.split(/[\s>+~]+/).pop())) for (const v of decl(r, 'content-visibility')) { checked++; if (v !== 'auto') fail(`${s} sets content-visibility: ${v} (line ${r.line}): a chart is skipped off screen (auto), or a change of theme restyles it there`) }
  need(R.some((r) => r.ncond.some((c) => c.includes('prefers-reduced-motion:reduce')) && r.nsel.includes(N('.vz *')) && r.nd.some(([p, v, imp]) => p === 'transition' && v === 'none' && imp)), 'the reduced-motion block is gone: .vz * { transition: none !important } under prefers-reduced-motion: reduce')
  // the swatch's ground ring; the crosshair dot's ground edge
  { const RING = N('0 0 0 var(--stroke) var(--ground)'), OFF = N('inset 0 0 0 var(--hairline) var(--series-other)'); let base = false
    for (const r of R) for (const s of r.nsel) if (/\.vz-swatch(\[[^\]]*\])*$/.test(s)) for (const v of decl(r, 'box-shadow')) { checked++; if (s === '.vz-swatch' && v === RING) base = true; else if (v !== RING && !((s.includes('[data-off]') || s.includes('[data-error]')) && v === OFF)) fail(`${s} sets box-shadow: ${v} (line ${r.line}): the swatch must keep its ground ring; a pressed row puts series below 3:1 without it`) }
    need(base, '.vz-swatch has lost its ground ring') }
  need(has(eq('.vz-plot .vz-dot[data-series]'), 'stroke', val('var(--ground)')), '.vz-plot .vz-dot[data-series] has lost its ground edge')
  for (const r of R) for (const s of r.nsel) { const last = s.split(/[\s>+~]+/).pop(); if (/^(svg)?\.vz-(plot|chart)(\[[^\]]*\]|:[\w-]+(\([^)]*\))?)*$/.test(last)) for (const [p, v] of r.nd) if (/^(background|background-color|fill)$/.test(p)) { checked++
    if (v === 'var(--ground)' && r.ncond.some((c) => c.includes('(forced-colors:active)'))) continue // the page's ground is the system's then, and the lines keep the one their colours were chosen for
    fail(`${s} sets ${p} (line ${r.line}): a chart has no fill of its own`) } }
  { const forced = (c) => c.some((x) => x.includes('(forced-colors:active)')); for (const part of ['.vz-plot', '.vz-swatch']) need(has(inc(part), 'forced-color-adjust', val('none'), forced), `in forced colours ${part} does not keep its colours: a line and the key of its name no longer have the same one (R16)`)
    for (const part of ['.vz-mark', '.vz-status::before', '.vz-states']) need(has(inc(part), 'forced-color-adjust', val('none'), forced), `in forced colours ${part} does not keep its colours: a mark that is a fill is not drawn`) }
  need(has(eq('.vz-chart[data-error] .vz-legend-table .vz-swatch'), 'background', val('transparent')), 'after an error the legend\'s swatches claim colours for lines that are not drawn (v5 review, m3)')
  // narrow and zoom: tables (v5 review, B2)
  need(has(eq('.vz-table-wrap'), 'position', val('relative')), '.vz-table-wrap is not positioned: something absolutely placed inside a table (a visually hidden head) escapes its scroll and widens the page (v5 review, B2.1)')
  need(has(inc('.vz-table-wrap'), 'border-right', vinc('var(--stroke)')) && R.some((r) => r.nsel.some((x) => x.includes('.vz-table-wrap')) && decl(r, 'animation-timeline').some((v) => v.includes('scroll('))), 'the table wrap\'s scroll edge is not its own border on a scroll timeline: the cells\' fill would cover it (v5 review, m14)')
  // v10: breakpoint-bar is the bar's alone, and the one value a fitted list keeps on a phone stands at the row's right edge, as wide as it is
  for (const r of R) if (r.ncond.some((x) => x.includes('max-width:379px'))) for (const s of r.nsel) { checked++; if (!s.startsWith('.vz-bar')) fail(`${s} changes at breakpoint-bar (line ${r.line}): that width is where the bar's words are left out; a page changes at breakpoint-narrow and breakpoint-wide`) }
  need(R.some((r) => r.ncond.some((x) => x.includes('max-width:639px')) && r.nsel.some((x) => x.startsWith('.vz-table[data-fit][data-fold]') && x.endsWith('[data-priority="1"]')) && decl(r, 'flex-basis').includes('auto') && decl(r, 'text-align').includes('right')), "in a folded list that is as wide as its content (data-fit) the one value it keeps is not at the row's right edge: the values of a phone's list stand in no line")
  for (const f of ['[data-fold]', '[data-fold="wide"]']) {
    const inFold = (c) => c.some((x) => x.includes('max-width:' + (f === '[data-fold]' ? '639px' : '1199px')))
    need(has(eq(`.vz-table${f} [data-priority="1"] .vz-status`), 'white-space', val('normal'), inFold), `in a folded table (${f}) a state in a kept column does not wrap: "Burning budget" is cut (v5 review, B2.2)`)
    need(has(eq(`.vz-table${f} [data-priority="1"]`), 'min-width', val('min-content'), inFold), `in a folded table (${f}) a kept column can be narrower than its longest phrase`)
    need(has(eq(`.vz-table${f} td.vz-row-actions:not([data-key])`), 'order', val('1'), inFold) && has(eq(`.vz-table${f} td.vz-row-actions:not([data-key])`), 'margin-left', val('auto'), inFold) && has(eq(`.vz-table${f} td.vz-row-actions:not([data-key])`), 'width', val('auto'), inFold), `in a folded table (${f}) the row's menu does not end the line of the kept columns, at the row's right edge: after the folded cells it makes the row a line taller, and with no place it lands off screen (v5 review, B2.2)`)
    need(has(eq(`.vz-table${f} td[data-key]`), 'min-width', val('var(--key-min)'), inFold), `in a folded table (${f}) the key has no minimum (key-min): the kept columns and the actions squeeze it (v6 review, B1)`)
    need(has(eq(`.vz-table${f} td[data-key] > *`), 'min-width', val('0'), inFold), `in a folded table (${f}) the key's link cannot shrink with its cell: a cut name is drawn over the figures beside it instead of being cut (v6 review, B1)`)
  }
  need(has(eq('.vz-table td .vz-cut'), 'max-width', (v) => v.startsWith('min(100%,')), 'a vz-cut in a cell is capped at half the measure but not at its cell: in a narrow cell it is drawn past its edge (v6 review, B1)')
  need(R.some((r) => r.ncond.some((c) => c.includes('max-width:639px')) && r.nsel.some((x) => x.includes(N(':has(th[data-priority="1"] ~ th[data-priority="1"])'))) && r.nd.some(([p, v]) => p === 'flex-basis' && v === '100%')), 'below breakpoint-narrow a folded table with two kept columns does not give the key its own line (v6 review, B1)')
  // the two fold forms are one pattern: every folding rule below breakpoint-narrow has its twin below breakpoint-wide, except the rules
  // for a key with its own line (two kept columns; v7) and for a state or a sentence with one (td[data-line]; v10), which apply to both
  // forms below breakpoint-narrow and only there: between the two widths a row still holds them beside each other
  { const narrow = R.filter((r) => r.ncond.some((c) => c.includes('max-width:639px')) && r.nsel.some((x) => x.includes('[data-fold]')) && !r.nsel.every((x) => x.includes(N(':has(th[data-priority="1"] ~ th[data-priority="1"])')) || x.endsWith('td[data-line]'))), wide = R.filter((r) => r.ncond.some((c) => c.includes('max-width:1199px')) && r.nsel.some((x) => x.includes('[data-fold="wide"]')))
    const key = (r, swap) => JSON.stringify([r.nsel.map((x) => (swap ? x.replace(/\[data-fold\]/g, '[data-fold="wide"]') : x)), r.nd])
    const W = new Set(wide.map((r) => key(r))); for (const r of narrow) { checked++; if (!W.has(key(r, true))) fail(`the folding rule "${r.sel.join(', ').slice(0, 90)}" (line ${r.line}) has no twin for data-fold="wide": the two fold forms have drifted`) } }
  need(!has(eq('.vz-table-caption'), 'display', (v) => /flex|grid/.test(v)), 'the table caption is a flex or grid row: the spaces round a vz-qty in it collapse (flows G17)')
  need(has(eq('.vz-status::before'), 'align-self', val('flex-start')) && has(eq('.vz-status::before'), 'margin-top', vinc('1lh')), 'a status mark is not centred on its first line: a status that wraps leaves its mark between lines')
  need(has(eq('.vz-status'), 'align-items', val('baseline')), 'the words of a state are not on the baseline: beside a name or a figure in the same row they stand 1 to 2 px low (v10)')
  need(has(eq('.vz-link .vz-cut > *'), 'text-decoration', val('inherit')), 'a link holding a vz-cut loses its underline (v5 review, m2)')
  return checked
}
