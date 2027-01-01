/* The parts of a view as markup, once: the previews of these components (tools/previews.mjs) and the composed screens of version 10
   (reviews/system-v10/compose.mjs) are written from these functions, so the anatomy that project/views.md describes is the one that is drawn
   and audited. An application writes the same elements in its own way; what it must keep is the classes, the roles, the names and the order. */
import { readFileSync } from 'node:fs'
export const sprite = readFileSync(new URL('icons.svg', import.meta.url), 'utf8').trim()
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const plain = (s) => String(s).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
let n = 0, prefix = 'v'
/** Ids start again: call it before each page, with a prefix where several pages' parts end up in one (the reference). */
export const fresh = (p = 'v') => { n = 0; prefix = p }
export const id = (p) => `${prefix}-${p}-${++n}`

// ---- words, marks, icons ----
export const icon = (name, cls = '') => `<svg class="vz-icon${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`
/** The set, with the name each has as a button. */
export const ICONS = [['chevron-left', 'Earlier: 06:16 to 12:16'], ['chevron-right', 'Later: 12:16 to 18:16'], ['chevron-down', 'Open'], ['clock', 'Time range'], ['refresh', 'Read again'], ['full-screen', 'Full screen'], ['more', 'More'], ['search', 'Search'], ['external', 'Opens another site'], ['plus', 'Add'], ['tick', 'Chosen'], ['close', 'Close'], ['undo', 'Undo'], ['redo', 'Redo'], ['person', 'Your key, settings and help']]
export const mark = (state) => `<span class="vz-mark" data-state="${state}"></span>`
export const status = (state, words) => `<span class="vz-status" data-state="${state}"><span>${words}</span></span>`
export const q = (s) => `<span class="vz-qty">${s}</span>`
export const time = (t) => `<time class="vz-qty">${t}</time>`
export const code = (s) => `<code class="vz-code">${s}</code>`
export const link = (words, href = '#') => `<a class="vz-link" href="${href}">${words}</a>`
/** A link that leaves viz. */
export const out = (words, href = '#') => `<a class="vz-link" href="${href}">${words} ${icon('external')}</a>`

// ---- buttons and menus ----
/** A button that is an icon: its name is what a screen reader says and what its tooltip shows. */
export const act = (name, label, attrs = '') => `<button class="vz-button" data-icon data-tip aria-label="${esc(label)}"${attrs ? ' ' + attrs : ''}>${icon(name)}</button>`
/** `room`: the longest words the button will have ("Remove acknowledgement"), which it keeps free, so nothing beside it moves when its word changes. */
export const keeps = (room) => `data-room="${esc(room)}"`
export const button = (words, attrs = '', cls = '') => `<button class="vz-button${cls ? ' ' + cls : ''}"${attrs ? ' ' + attrs : ''}>${words}</button>`
const row = ([words, kind, extra, cls, says]) => { const c = cls ? ` class="${cls}"` : ''
  if (words === '-') return `<div role="separator"${c}></div>`
  if (kind === 'note') return `<p class="vz-menu-note${cls ? ' ' + cls : ''}">${words}</p>`
  if (kind === 'radio') return `<button${c} role="menuitemradio" tabindex="-1" aria-checked="${extra === true}"${says ? ` data-says="${esc(says[0])}" data-note="${esc(says[1])}"` : ''}>${words}</button>`
  if (kind === 'confirm') return `<div class="vz-controls" role="none"><button class="vz-button" data-tone="yellow" role="menuitem" tabindex="-1">${words}</button></div>`
  return `<button${c} role="menuitem" tabindex="-1">${words}${extra ? ` <kbd class="vz-kbd">${extra}</kbd>` : ''}</button>`
}
export const menuRows = (items) => items.map(row).join('')
/** What opens a menu, and the menu: rows are [words], [words, 'note'], [words, 'radio', chosen], [words, '', shortcut], [words, 'confirm'] or ['-']; a
    fourth value is a class (vz-narrow: only where the view is narrow, because on a wide one the act stands in the open). A menu with a
    'confirm' row stays open while its choice moves: nothing happens until that button is pressed. What the button and the last note say for
    a choice is that choice's fifth value, [the button's words, the note]. */
export const menu = (opener, name, items, { end = true, open = false, cls = '' } = {}) => {
  const i = id('menu')
  return `<span class="vz-menu-anchor${cls ? ' ' + cls : ''}">${opener.replace('<button ', `<button aria-haspopup="menu" aria-expanded="${open}" aria-controls="${i}" `)}<div class="vz-menu" role="menu" id="${i}" aria-label="${esc(plain(name))}"${end ? ' data-align="end"' : ''}${open ? ' data-open' : ''}>${menuRows(items)}</div></span>`
}
/** A small form that opens from its button: a menu's box and place, the role of a dialog. */
export const menuForm = (opener, name, body, { end = true, open = false, cls = '' } = {}) => {
  const i = id('form')
  return `<span class="vz-menu-anchor${cls ? ' ' + cls : ''}">${opener.replace('<button ', `<button aria-haspopup="dialog" aria-expanded="${open}" aria-controls="${i}" `)}<div class="vz-menu vz-menu-form" role="dialog" id="${i}" aria-label="${esc(plain(name))}"${end ? ' data-align="end"' : ''}${open ? ' data-open' : ''}>${body}</div></span>`
}
/** One of a few, all in sight: one Tab stop, arrows move. */
export const segments = (name, list, at) => `<div class="vz-segmented" role="radiogroup" aria-label="${name}">${list.map((f) => `<button role="radio" aria-checked="${f === at}" tabindex="${f === at ? 0 : -1}">${f}</button>`).join('')}</div>`

// ---- the bar ----
export function bar({ at = '', firing = 2, nobody = 1, blind = 0, tenant = 'acme-prod', open = false, skip = true } = {}) {
  const here = (x) => (x === at ? ' aria-current="page"' : '')
  const count = firing ? `<span class="vz-bar-count">${mark(nobody ? 'critical' : 'ack')}${firing}</span>` : blind ? `<span class="vz-bar-count">${mark('blind')}${blind}</span>` : ''
  const says = firing ? `Monitors: ${firing} firing, ${nobody ? `${nobody} that nobody has` : 'somebody has each of them'}` : blind ? `Monitors: ${blind} not watching` : ''
  return `${skip ? '<a class="vz-button vz-skip" href="#main">Skip to content</a>\n' : ''}<header class="vz-bar">
  <a class="vz-bar-home" href="dashboards.html" aria-label="viz, home">${icon('viz', 'vz-logo')}<span>viz</span></a>
  <nav class="vz-bar-nav" aria-label="Sections"><a href="explore.html"${here('Explore')}>Explore</a><a href="dashboards.html"${here('Dashboards')}>Dashboards</a><a href="monitors.html"${here('Monitors')}${says ? ` aria-label="${says}"` : ''}>Monitors${count}</a></nav>
  <div class="vz-bar-end">
    <button class="vz-bar-search" aria-haspopup="dialog" data-tip aria-label="Search">${icon('search')}<span>Search</span><kbd class="vz-kbd">Ctrl K</kbd></button>
    ${menu(`<button class="vz-button" data-quiet data-tip aria-label="${tenant}: your key, settings and help"><span class="vz-bar-wide">${tenant}</span>${icon('chevron-down', 'vz-bar-wide')}${icon('person', 'vz-bar-narrow')}</button>`, tenant, [
      [`You are in ${tenant}, with the key dana-laptop. It may read, write and administer.`, 'note'], ['-'], ['Settings'], ['Keys'], ['Help'], ['Documentation'], ['-'], ['System theme', 'radio', true], ['Light theme', 'radio'], ['Dark theme', 'radio'], ['-'], ['Sign out']], { open })}
  </div>
</header>`
}

// ---- the range control ----
const PRESETS = ['Last 15 min', 'Last 1 h', 'Last 3 h', 'Last 6 h', 'Last 24 h', 'Last 7 d', 'Last 30 d']
/** `now`: the range ends now and moves with it. `error`: what is wrong with a typed time. `back`: the range before, one press away. `shares`: it
    stands in a row with another act, so on a phone its arrows are in its panel; a range of two typed times, whose words are long, has them
    there too. `only`: the panel alone, as a preview shows it. */
export function range({ words = 'Last 6 h', from = '18 Nov 09:16', to = '18 Nov 15:16', now = true, earlier = '06:16 to 12:16', later = '', open = false, error = '', back = '', reads = '6 h', shares = false, only = false } = {}) {
  const i = id('range'), name = now ? `${words}, ${from.slice(7)} to ${to.slice(7)}` : words, day = (x) => x.slice(0, 6)
  const sheet = `<div class="vz-menu vz-menu-form" role="dialog" aria-label="Time range" id="${i}"${only ? '' : ' data-align="end"'}${open ? ' data-open' : ''}>
        ${back ? `<button class="vz-choice">${icon('clock')}${back}</button>` : ''}${only ? '' : `<div class="vz-range-moves"><button class="vz-choice">${icon('chevron-left')}Earlier: ${earlier}</button>${later ? `<button class="vz-choice">${icon('chevron-right')}Later: ${later}</button>` : ''}</div>`}<div class="vz-range-presets" role="radiogroup" aria-label="The last">${PRESETS.map((p) => `<button class="vz-choice" role="radio" tabindex="${(now ? p === words : p === PRESETS[0]) ? 0 : -1}" aria-checked="${p === words}">${p}</button>`).join('')}</div>
        <form class="vz-range-typed"><label class="vz-field"><span class="vz-label">From</span><input class="vz-input" data-mono value="${from}" autocomplete="off"${error ? ` aria-invalid="true" aria-describedby="${i}-says"` : ''}></label><label class="vz-field"><span class="vz-label">To</span><input class="vz-input" data-mono value="${to}" autocomplete="off"></label>
          <p class="vz-help" id="${i}-says" role="status"${error ? ' data-error' : ''}>${error ? `${mark('critical')}${error}` : `Reads as ${from} to ${day(from) === day(to) ? to.slice(7) : to}, ${reads}, in UTC. “2 h ago” and “yesterday 9:00” work too.`}</p><button class="vz-button" type="submit">Show this range</button></form>
      </div>`
  if (only) return sheet
  return `<div class="vz-range-control" role="group" aria-label="Time range"${shares || !now ? ' data-arrows="wide"' : ''}>
    <span class="vz-menu-anchor"><button class="vz-button" aria-haspopup="dialog" aria-expanded="${open}" aria-controls="${i}" aria-label="${name}. Change the time range">${icon('clock')}<span class="vz-range-words">${words}</span>${icon('chevron-down')}</button>
      ${sheet}</span>
    ${act('chevron-left', `Earlier: ${earlier}`)}
    ${act('chevron-right', later ? `Later: ${later}` : 'Later: this range ends now', later ? '' : 'disabled')}
  </div>`
}

// ---- the head of a view ----
/** The name, and what it is shown for (a dashboard's variables); for a thing that has one its state; the line that says what is true; the acts. In
    this order for a reader: the acts stand at the name's right. Last, out of sight, the view's live region: empty when the view opens. `said`:
    what has become true since, in words without the figures that run, so a reader hears it once and not with every reading. */
export const head = ({ title, vars = '', state = '', line = '', acts = '', said = '' }) => `<header class="vz-head">
    <h1 class="vz-head-title">${title}</h1>${vars ? `\n    <div class="vz-head-vars">${vars}</div>` : ''}${state ? `\n    <p class="vz-head-state">${state}</p>` : ''}${line ? `\n    <p class="vz-head-line">${line}</p>` : ''}${acts ? `\n    <div class="vz-head-acts">${acts}</div>` : ''}
    <p class="vz-sr" role="status">${said}</p>
  </header>`
/** One of several things that are true, each a sentence with its mark. */
export const statement = (words) => `<span class="vz-statement">${words}</span>`
/** How old what is on screen is, and the act that reads it again. `old`: it could not be read again; that is said at every width. Nothing read yet
    is '': the room stands empty. */
export const reading = (age = 'Updated just now', old = false) => `${aged(age, old)}<span class="vz-wide">${act('refresh', 'Read again')}</span>`
/** An age runs, and its words grow: "Updated just now", "Updated 59 min ago", "8 of 11 panels updated just now". It has the room of an hour's age from the
    first read on and breaks inside it, so the acts beside it stand still. */
export const aged = (words, old = false) => { const runs = /^(Updated|Checked|Tried|Read) /.exec(plain(words))?.[1] ?? 'Updated'
  return `<span class="vz-head-age${old ? '' : ' vz-wide'}" ${keeps(`${runs} 59 min ago`)}>${old ? status('warn', words) : words ? `<span>${words}</span>` : ''}</span>` }

// ---- panels ----
/** note: what differs from the view, [state, words]; desc and facts: what its menu says; acts: what its menu does; control: what stands in the menu's
    place; busy: it waits for its first answer; aside: an act beside the menu (the way back from a panel that is open alone); strip: what can be done with it while its dashboard is changed; attrs: data-moving, data-drop. */
export function panel({ title, unit = '', span = 6, body = '', note = null, desc = '', facts = '', acts = [], level = 2, open = false, control = '', aside = '', strip = '', attrs = '', busy = false }) {
  const items = [...(desc ? [[desc, 'note']] : []), ...(facts ? [[facts, 'note']] : []), ...(desc || facts ? [['-']] : []), ...(acts.length ? acts : [['Open in Explore'], ['Open alone'], ['Show as a table'], ['Show as text'], ['New monitor…'], ['Copy link']])]
  const right = control || menu(`<button class="vz-button" data-icon data-size="sm" data-quiet data-tip aria-label="More about ${esc(plain(title))}">${icon('more')}</button>`, title, items, { open })
  return `<section class="vz-panel" data-span="${span}" aria-label="${esc(plain(title))}"${busy ? ' aria-busy="true"' : ''}${attrs ? ' ' + attrs : ''}>
      ${strip ? `<div class="vz-panel-strip" role="group" aria-label="Change ${esc(plain(title))}">${strip}</div>\n      ` : ''}<div class="vz-panel-row"><h${level} class="vz-panel-title">${title}${unit ? ` <span class="vz-panel-unit">${unit}</span>` : ''}</h${level}><div class="vz-panel-acts">${note ? (note[0] ? status(note[0], note[1]) : `<span role="status">${note[1]}</span>`) : ''}${aside}${right}</div></div>
      ${body}
    </section>`
}
/** In a plot's place, at its height: what happened, and the act that helps. */
export const missing = (words, buttons = button('Try again', 'data-size="sm"'), alert = true) => `<div class="vz-panel-missing"${alert ? ' role="alert"' : ''}><p>${words}</p>${buttons ? `<div class="vz-controls">${buttons}</div>` : ''}</div>`
/** The figure that is the answer: its unit, its line (a path drawn in 136 by 32, or a name that the composed screens' script draws), and one line
    that says its state, and since when or how old it is. Its title is one line, so its menu begins with the whole name. The rest is panel()'s.
    Without a value it waits for its first answer, in the room it will take. */
export const number = ({ title, value, unit = '', spark = '', line = '', state = '', says = '', span = 3, desc = '', ...rest }) => panel({ title, span, desc: `<b>${title}.</b> ${desc}`, busy: value === '', ...rest, body: value === '' ? '<p class="vz-number"><span class="vz-stat-value">&nbsp;</span></p>\n      <p class="vz-number-state">&nbsp;</p>' : `<p class="vz-number"><span class="vz-stat-value">${value}${unit ? `<span class="vz-stat-unit">${unit === '%' ? '' : '&nbsp;'}${unit}</span>` : ''}</span>${spark ? `<svg class="vz-spark" data-spark="${spark}" aria-hidden="true"></svg>` : line ? `<svg class="vz-spark" viewBox="0 0 136 32" preserveAspectRatio="xMaxYMid meet" aria-hidden="true"><path d="${line}"/></svg>` : ''}</p>
      <p class="vz-number-state">${state ? status(state, says) : says}</p>` })
/** A chart of the composed screens: reviews/system-v10/stand-in.js draws it. `old`: it was last read at 15:11, and its lines end there. Without a name
    it waits for its first answer: the room it will take, and nothing in it. */
export const chart = (name, { plot = 'panel', legend = 'line', watch = false, states = '', view = name, scale = '', shade = '', marks = true, old = false } = {}) => `<div class="vz-chart" data-size="sm"${name ? ` data-chart="${name}" data-view="v10-${view}"` : ''} data-plot="${plot}" data-legend="${legend}"${watch ? ' data-watch' : ''}${scale ? ` data-scale="${scale}"` : ''}${shade ? ` data-shade="${shade}"` : ''}${marks ? '' : ' data-marks="none"'}${old ? ' data-old' : ''}>${states}</div>`

// ---- search ----
/** One thing found: its mark or icon, its name with what matched in strong, and the reason to choose it. */
export const option = (lead, name, why = '', chosen = false, cls = '') => `<div role="option" id="${id('option')}"${cls ? ` class="${cls}"` : ''} aria-selected="${chosen}">${lead || '<span class="vz-search-gap"></span>'}<span class="vz-search-name">${name}</span>${why ? `<span class="vz-search-why">${why}</span>` : ''}</div>`
export const found = (group, list) => `<div role="group" aria-label="${group}"><p class="vz-search-group" aria-hidden="true">${group}</p>${list.map((o) => option(...o)).join('')}</div>`
const KEYS = '<kbd class="vz-kbd">↑</kbd> <kbd class="vz-kbd">↓</kbd> choose <kbd class="vz-kbd">Enter</kbd> open <kbd class="vz-kbd">Esc</kbd> close'
/** `dialog: false`: the same box in the page, as a preview shows it. */
export function searchBox({ typed = '', body, foot = KEYS, dialog = true }) {
  const list = id('found'), first = /id="([^"]+)" aria-selected="true"/.exec(body)?.[1]
  return `<${dialog ? 'dialog class="vz-search" data-open-modal' : 'div class="vz-search" role="group"'} aria-label="Search">
    <div class="vz-search-head">${icon('search')}<input class="vz-input" type="search" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="${list}"${first ? ` aria-activedescendant="${first}"` : ''} aria-label="Search" placeholder="Monitors, dashboards, metrics" value="${esc(typed)}"${dialog ? ' autofocus' : ''} autocomplete="off" spellcheck="false">${dialog ? '<button class="vz-button vz-search-close" data-quiet>Cancel</button>' : ''}</div>
    <div class="vz-search-list" id="${list}" role="listbox" aria-label="Found">${body}</div>
    <p class="vz-search-foot">${foot}</p>
  </${dialog ? 'dialog' : 'div'}>`
}

// ---- before sign-in ----
/** `stay`: the tick, which waits for the owner's yes to a session that outlives the tab: what is built today is the page without it. `only`: the
    way in alone, without the example. */
export function entry({ title, lead, refused = '', value = '', stay = false, example = '', only = false }) {
  const key = id('key'), tag = only ? 'div' : 'main'
  const main = `<${tag} class="vz-entry-main"${only ? '' : ' id="main"'}>
  <span class="vz-entry-home">${icon('viz', 'vz-logo')}viz</span>
  <h1 class="vz-entry-title">${title}</h1>
  <p>${lead}</p>
  <form class="vz-stack"><div class="vz-field"><label class="vz-label" for="${key}">Your key</label><div class="vz-input-group"><input class="vz-input" id="${key}" type="password" data-mono value="${value}" autocomplete="current-password" spellcheck="false"${refused ? ` aria-invalid="true" aria-describedby="${key}-says"` : ''}><button class="vz-button" type="button" data-size="sm" data-quiet aria-pressed="false" aria-label="Show the key">Show</button></div></div>
    ${stay ? `<label class="vz-check"><input type="checkbox"><span>Stay signed in on this device for ${q('30 d')}</span></label>\n    ` : ''}<button class="vz-button" data-tone="blue" type="submit">Sign in</button>${refused ? `<p class="vz-help" id="${key}-says" data-error role="alert">${mark('critical')}${refused}</p>` : ''}</form>
  <p class="vz-secondary">No key? An administrator of your viz makes one in Settings. It needs the scope ${code('read')}.</p>${example ? `\n  <p class="vz-entry-try">${link('Look around an example')} without a key.</p>` : ''}
  <nav class="vz-entry-foot" aria-label="Documentation">${link('Getting started')}${link('Connect an agent')}${link('Documentation')}</nav>
</${tag}>`
  return only ? main : `<div class="vz-entry">${main}${example ? `\n<section class="vz-entry-example" aria-label="An example">${example}</section>` : ''}</div>`
}

// ---- the wall ----
export const wallNumber = (title, value, unit, state, says) => `<section class="vz-wall-panel"><h2>${title}</h2><p class="vz-wall-figure">${value}<span>${unit}</span></p><p>${state ? status(state, says) : says}</p></section>`
/** `name`: a chart of the composed screens, or a plot's own markup. */
export const wallChart = (title, unit, name, names, old = false) => `<section class="vz-wall-panel"><h2>${title} <span>${unit}</span></h2><div class="vz-wall-chart">${name.startsWith('<') ? name : name ? chart(name, { plot: 'fill', legend: 'none', view: `wall-${name}`, scale: '1.5', shade: 'none', old }) : '<div></div>'}<ul class="vz-wall-names">${names.map(([s, w, v]) => `<li><span class="vz-swatch" data-series="${s}"></span><span>${w}</span><span>${v}</span></li>`).join('')}</ul></div></section>`
/** `state`: 'critical' while something fires that nobody has, 'warn' while viz does not answer and nothing that nobody has fired when it last did.
    `old`: what is on it was read before viz stopped answering. `said`: what has become true, for a reader, without the figures that run.
    `tag`: 'main' on a page of its own, 'div' where a wall is shown as a picture (vz-wall-frame). */
export const wall = ({ title, time: t, band, state = '', old = false, said = '', numbers, charts, foot: [left, right], tag = 'main' }) => `<${tag} class="vz-wall"${old ? ' data-old' : ''}${tag === 'main' ? ' id="main"' : ''}><header class="vz-wall-head"><h1 class="vz-wall-title">${title}</h1><p class="vz-wall-clock">${time(t)}</p></header>
  <p class="vz-sr" role="status">${said}</p><div class="vz-wall-band"${state ? ` data-state="${state}"` : ''}>${band}</div>
  <div class="vz-wall-numbers">${numbers}</div><div class="vz-wall-charts">${charts}</div>
  <p class="vz-wall-foot"><span>${left}</span><span>${right}</span></p></${tag}>`

// ---- a page of the composed screens ----
/** after: the screen this one comes after, by what a person did or by itself. The acts of both stand in the same places (tools/audit.mjs, still). */
export const page = ({ title, body, charts = false, after = '' }) => `<!doctype html>
<html lang="en"${after ? ` data-after="${after}"` : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<!-- Written by reviews/system-v10/compose.mjs. Do not edit: change the script and run it. -->
<link rel="preload" as="font" type="font/woff2" crossorigin href="../../../dist/fonts/SchibstedGrotesk-Variable.woff2">
<link rel="stylesheet" href="../../../dist/viz.css">${charts ? '\n<link rel="stylesheet" href="../stand-in.css">' : ''}
<script src="../../../dist/viz-press.js" defer></script>
<style>html{background:var(--ground)}body{margin:0}</style></head>
<body class="vz">
${sprite}
${body}
${charts ? '<script src="../../../dist/viz-chart.js"></script><script src="../../../flows/fixture.js"></script><script src="../stand-in.js"></script>' : ''}<script src="../../../src/parts-demo.js"></script>
</body></html>
`
