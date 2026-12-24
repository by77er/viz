/* eslint-disable */
// Layers (D96): the property broken one way at a time, on a copy of the app and the design system OUTSIDE the tree (AGENTS.md, "Tests
// must have teeth": a mutant is never applied in place).
//
//   VIZ_MUTANT_DIR=<scratch dir> VIZ_E2E_APP_PORT=… VIZ_E2E_MOCK_PORT=… node e2e/mutants-layers.cjs [name …]
//   node e2e/mutants-layers.cjs --check   runs nothing: every mutant still applies to the source (deploy/ci/mutants-check.cjs)
//
// For each mutant, a fresh copy: <dir>/<name>/app and <dir>/<name>/design-system (sources only; node_modules linked), its edits applied
// (each text must occur once), then every check that can see it, in order: the design system's check of its component CSS and tokens
// (`check.mjs --no-render`), the app's token check (`check.mjs --no-render src index.html`), a build of the copy (which generates the
// copy's design-system/dist), and e2e/layers.cjs on that build (VIZ_ONLY: the sections named; both layouts, light theme). A mutant is
// caught when a check fails; the table says which did. The copy is deleted afterwards. First, the same checks on an unedited copy: when
// one fails there, or cannot start, it says nothing about any mutant, and the run ends with 2.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CHECK = process.argv.includes('--check')
const DIR = CHECK ? '/' : process.env.VIZ_MUTANT_DIR
if (!DIR) throw new Error('set VIZ_MUTANT_DIR to a scratch directory outside the tree')
const APP_SRC = path.resolve(__dirname, '..'), DS_SRC = path.resolve(APP_SRC, '../design-system'), TREE = path.resolve(APP_SRC, '..')
if (path.resolve(DIR).startsWith(TREE + path.sep)) throw new Error('VIZ_MUTANT_DIR is inside the tree')
const E = 'src/editor/PromqlEditor.tsx', CSS = '../design-system/src/components.css', TOK = '../design-system/project/tokens.json'
const swap = (a, b) => (s) => { const j = JSON.parse(s), t = (n) => j.layer.tokens.find((x) => x.name === n); [t(a).value, t(b).value] = [t(b).value, t(a).value]; return JSON.stringify(j, null, 2) + '\n' }

const MUTANTS = [
  { name: 'tooltip-layer-dropped', what: "the editor's tooltips lose their layer (CodeMirror's own z-index 500 again)", edits: [[E, "    zIndex: 'var(--layer-popover)',\n", '']], only: 'metric,scrim,notice,palette' },
  { name: 'tooltip-absolute', what: "the editor's tooltips placed inside the editor again (position: 'absolute', as on main)", edits: [[E, "tooltips({ parent: document.body, position: 'fixed', tooltipSpace: tooltipRoom })", "tooltips({ position: 'absolute', tooltipSpace: tooltipRoom })"]], only: 'metric,label,function,lint,bottom' },
  { name: 'tooltip-fixed-in-editor', what: "the editor's tooltips fixed but left inside the editor (no parent: CodeMirror's default)", edits: [[E, "tooltips({ parent: document.body, position: 'fixed', tooltipSpace: tooltipRoom })", "tooltips({ position: 'fixed', tooltipSpace: tooltipRoom })"]], only: 'metric,contained' },
  { name: 'tooltip-clips-details', what: "the tooltip box clips again (overflow: 'hidden'), cutting the function details beside the list", edits: [[E, "    boxShadow: 'var(--shadow-overlay)',\n  },", "    boxShadow: 'var(--shadow-overlay)',\n    overflow: 'hidden',\n  },"]], only: 'function' },
  { name: 'swap-popover-overlay', what: 'layer-popover and layer-overlay swapped in tokens.json (the list and menus over a scrim)', edits: [[TOK, swap('layer-popover', 'layer-overlay')]], only: 'scrim,pairs' },
  { name: 'swap-popover-notice', what: 'layer-popover and layer-notice swapped in tokens.json (a floating notice over the list and menus)', edits: [[TOK, swap('layer-popover', 'layer-notice')]], only: 'notice,monitor,pairs' },
  { name: 'literal-menu', what: 'a literal z-index back on the menu (z-index: 6, as on main)', edits: [[CSS, '.vz-menu-anchor > .vz-menu { position: absolute; left: 0; top: calc(100% + var(--space-1)); z-index: var(--layer-popover); }', '.vz-menu-anchor > .vz-menu { position: absolute; left: 0; top: calc(100% + var(--space-1)); z-index: 6; }']], only: 'monitor,pairs' },
  { name: 'coarse-rows-dropped', what: 'the suggestion rows keep the fine row height (32 px) with a coarse pointer', edits: [[E, "    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { lineHeight: 'var(--control-touch)' },\n", '']], only: 'rows' },
  { name: 'details-over-options', what: "the details placed by CodeMirror's default again: at 400 px over the options below the selected one", edits: [[E, ', positionInfo: placeDetails }', ' }']], only: 'function' },
  { name: 'list-on-line', what: "the list anchored on the editor's line again, over the well's lower edge and focus ring", edits: [[E, "tv.dom.classList.contains('cm-tooltip-autocomplete')) tv.getCoords", "tv.dom.classList.contains('cm-tooltip-none')) tv.getCoords"]], only: 'metric,bottom' },
  { name: 'error-on-line', what: "the error's tooltip anchored on the line again (CodeMirror's hover anchor), over the well and its ring", edits: [[E, "else if (tv.dom.classList.contains('cm-tooltip-hover')) Object", "else if (tv.dom.classList.contains('cm-tooltip-none')) Object"]], only: 'lint' },
  { name: 'error-wide', what: "the error's tooltip no longer capped to the well's width (it may reach Run query beside the well)", edits: [[E, "dom.style.maxWidth = `${Math.min(wellOf(view).box.width, room.right - room.left)}px`", "dom.style.maxWidth = ''"]], only: 'lint' },
  { name: 'room-is-window', what: "the tooltips placed in CodeMirror's default room again (the whole window, no page gutter)", edits: [[E, ", tooltipSpace: tooltipRoom })", ' })']], only: 'function,value,bottom' },
  { name: 'list-not-shortened', what: 'the list keeps all its rows in a short window, leaving its details no room', edits: [[E, 'if (parseFloat(getComputedStyle(ul).maxHeight) > cap && cap > 0)', 'if (cap < 0 && cap > 0)']], only: 'cramped' },
  { name: 'layout-viewport', what: 'the room taken from the layout viewport, not the visual one (a keyboard covers the list)', edits: [[E, 'vv = win.visualViewport', 'vv = null as VisualViewport | null']], only: 'keyboard' },
  { name: 'literal-editor', what: "a literal z-index in the editor's theme (zIndex: 500)", edits: [[E, "    zIndex: 'var(--layer-popover)',\n", '    zIndex: 500,\n']], only: 'scrim' },
]
if (CHECK) require('../../deploy/ci/mutants-check.cjs')(APP_SRC, MUTANTS)

const want = process.argv.slice(2)
const list = MUTANTS.filter((m) => !want.length || want.includes(m.name))
const copy = (from, to, skip) => fs.cpSync(from, to, { recursive: true, filter: (src) => !skip.some((s) => src === path.join(from, s) || src.startsWith(path.join(from, s) + path.sep)) })
const run = (cmd, args, cwd, env = {}) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 << 20, timeout: 1200000 }); return { status: r.status, out: (r.stdout || '') + (r.stderr || '') } }
const firstFail = (out) => (out.split('\n').find((l) => /^(FAIL|LITERAL)/.test(l)) || out.split('\n').find((l) => /error/i.test(l)) || '').trim().slice(0, 220)

/** What each check says of a copy with these edits: { check: 'pass' | 'FAIL …' }. `sections`: the VIZ_ONLY of each run of e2e/layers.cjs. */
function measure(name, edits, sections) {
  const root = fs.mkdtempSync(path.join(path.resolve(DIR), `layers-${name}-`)), app = path.join(root, 'app'), ds = path.join(root, 'design-system')
  try {
    copy(APP_SRC, app, ['node_modules', 'dist', 'screenshots', 'reviews', 'e2e/measurements', 'real/.wrangler'])
    copy(DS_SRC, ds, ['node_modules', 'dist', 'reviews', 'flows', 'proposals'])
    fs.symlinkSync(path.join(APP_SRC, 'node_modules'), path.join(app, 'node_modules'))
    fs.symlinkSync(path.join(DS_SRC, 'node_modules'), path.join(ds, 'node_modules'))
    // The app imports its siblings' sources (dashboard, ruler's openapi.json); they are read, never mutated, so they are linked.
    for (const d of fs.readdirSync(TREE, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.') && !['app', 'design-system'].includes(d.name)) fs.symlinkSync(path.join(TREE, d.name), path.join(root, d.name))
    for (const [file, from, to] of edits) {
      const f = path.join(app, file), s = fs.readFileSync(f, 'utf8')
      if (typeof from === 'function') { fs.writeFileSync(f, from(s)); continue }
      if (s.split(from).length !== 2) throw new Error(`${name}: the edit's text does not occur once in ${file}`)
      fs.writeFileSync(f, s.replace(from, () => to))
    }
    const got = {}
    const ds1 = run(process.execPath, ['tools/check.mjs', '--no-render'], ds); got['design-system check'] = ds1.status === 0 ? 'pass' : `FAIL: ${firstFail(ds1.out)}`
    const tok = run(process.execPath, ['../design-system/tools/check.mjs', '--no-render', 'src', 'index.html'], app); got['app token check'] = tok.status === 0 ? 'pass' : `FAIL: ${firstFail(tok.out)}`
    const b = run('npm', ['run', 'build'], app, { CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' })
    // A copy that does not build says nothing about the mutant: the run stops rather than count it as caught.
    if (b.status !== 0) throw new Error(`${name}: the copy does not build: ${firstFail(b.out)}`)
    for (const only of sections) {
      const e = run(process.execPath, ['e2e/layers.cjs'], app, { VIZ_ONLY: only, VIZ_THEMES: 'light', VIZ_LAYOUTS: 'desk,phone' })
      const fails = e.out.split('\n').filter((l) => l.startsWith('FAIL'))
      got[`e2e layers (${only})`] = e.status === 0 ? 'pass' : `FAIL ${fails.length}: ${(fails[0] || firstFail(e.out)).slice(0, 220)}`
    }
    return got
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

let first
try { first = measure('unmutated', [], [...new Set(list.map((m) => m.only))]) } catch (e) { first = { copy: `FAIL: ${e.message}` } }
const failing = Object.entries(first).filter(([, v]) => v.startsWith('FAIL'))
if (failing.length) {
  console.error(`the unmutated tests fail:\n${failing.map(([k, v]) => `    ${k}: ${v}`).join('\n')}`)
  process.exit(2)
}
const rows = []
for (const m of list) {
  const got = measure(m.name, m.edits, [m.only])
  const caught = Object.values(got).some((v) => v.startsWith('FAIL'))
  rows.push({ ...m, got, caught })
  console.log(`${m.name}: ${caught ? 'caught' : 'SURVIVED'}\n${Object.entries(got).map(([k, v]) => `    ${k}: ${v}`).join('\n')}`)
}
console.log('\n| Mutant | What was broken | Design-system check | App token check | e2e/layers.cjs | Caught |\n|---|---|---|---|---|---|')
for (const r of rows) { const e2e = Object.entries(r.got).find(([k]) => k.startsWith('e2e')); console.log(`| ${r.name} | ${r.what} | ${r.got['design-system check'].startsWith('FAIL') ? 'fails' : 'passes'} | ${r.got['app token check'].startsWith('FAIL') ? 'fails' : 'passes'} | ${e2e ? (e2e[1].startsWith('FAIL') ? `fails: ${e2e[1].replace(/^FAIL \d+: (FAIL\s+)?/, '').replace(/\|/g, '\\|').slice(0, 160)}` : 'passes') : '-'} | ${r.caught ? 'yes' : '**no**'} |`) }
process.exit(rows.length && rows.every((r) => r.caught) ? 0 : 1)
