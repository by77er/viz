/* eslint-disable */
// Teeth for e2e/spacing.cjs: the page layout rule broken one way at a time, each on a fresh copy of app/ and design-system/ outside the
// tree (AGENTS.md: never in place), built there and measured by the copy's own e2e/spacing.cjs, which must fail; the control, a harmless
// edit, must pass. An unedited copy is measured before any of them: when that fails, or cannot start, the run ends with 2.
//
//   VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-spacing.cjs [--only M1,M2]
//   node e2e/mutants-spacing.cjs --check   runs nothing: every mutant still applies to the source (deploy/ci/mutants-check.cjs)
//
// Each copy links node_modules, dashboard/ and contracts/ from this checkout (read, never written) and is deleted afterwards.
const path = require('node:path')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')

const APP = path.resolve(__dirname, '..')
const TREE = path.resolve(APP, '..')
const base = path.resolve(process.env.VIZ_MUTANT_DIR || require('node:os').tmpdir())
if (base === TREE || base.startsWith(TREE + path.sep)) throw new Error(`refusing to mutate inside the tree (${base})`)
const onlyArg = process.argv.indexOf('--only')
const only = onlyArg > 0 ? process.argv[onlyArg + 1].split(',') : null

const CSS = 'design-system/src/components.css'
const MON = 'app/src/monitors/MonitorsListPage.tsx'
const DASH = 'app/src/dashboards/DashboardsListPage.tsx'
const WAITING_SUB = '<p className="vz-page-sub" data-lines="2" data-waiting="" data-testid="monitors-sub" />'
const MUTANTS = [
  { id: 'M0', what: 'control: a comment changed', file: CSS, from: '/* Page: gutter, header, sections, the two-column split. */', to: '/* Page: gutter, header, sections, the two-column split (control). */', expect: 'pass' },
  { id: 'M1', what: 'the Monitors list writes a space into its sub-line when it has nothing to say (the bug the owner saw)', file: MON, from: `${WAITING_SUB}\n          ) : null}`, to: `${WAITING_SUB}\n          ) : (\n            <p className="vz-page-sub">{' '}</p>\n          )}` },
  { id: 'M2', what: 'an empty head line that is not marked waiting is drawn (the :empty:not([data-waiting]) rule removed)', file: CSS, from: '.vz-page-head :is(.vz-page-state, .vz-page-sub):empty:not([data-waiting]) { display: none; }', to: '' },
  { id: 'M3', what: 'a head line waiting for its words collapses (the [data-waiting] min-height rule removed)', file: CSS, from: '.vz-page-head :is(.vz-page-state, .vz-page-sub)[data-waiting] { min-height: 1lh; }', to: '' },
  { id: 'M4', what: 'the narrow gutter keeps space-6 at the sides', file: CSS, from: '@media (max-width: 639px) { .vz-page { padding: var(--space-4); } }', to: '@media (max-width: 639px) { .vz-page { padding: var(--space-4) var(--space-6); } }' },
  { id: 'M5', what: 'one page writes a margin of its own above a region', file: 'app/src/app.css', from: 'body { margin: 0; }', to: 'body { margin: 0; }\n[data-testid=dashboards-region] { margin-top: var(--space-1); }' },
  { id: 'M6', what: 'regions space-8 apart instead of space-6, on every page alike', file: CSS, from: '.vz-page { display: flex; flex-direction: column; gap: var(--space-6);', to: '.vz-page { display: flex; flex-direction: column; gap: var(--space-8);' },
  { id: 'M7', what: 'review M1: the Monitors list draws no sub-line while it loads (as before the review)', file: MON, from: ') : !data && !error ? (', to: ') : false ? (' },
  { id: 'M8', what: 'review M1/m1: data-lines="2" reserves nothing beyond one line', file: CSS, from: '.vz-page-head :is(.vz-page-state, .vz-page-sub)[data-lines="2"] { min-height: calc(2 * 1lh); }', to: '' },
  { id: 'M9', what: 'review m1/n1: a monitor opened by address has a blank title while it loads (a no-break space)', file: 'app/src/monitors/MonitorPage.tsx', from: "            {monitor?.name ?? 'Monitor'}\n", to: "            {monitor?.name ?? '\u00a0'}\n" },
  { id: 'M10', what: 'review m1: the monitor page reserves no row for its actions while it loads', file: 'app/src/monitors/MonitorPage.tsx', from: '{!monitor && (', to: '{false && (' },
  { id: 'M11', what: 'review m1: below breakpoint-narrow a head with a sub-line lets its actions sit beside it (the narrow head rule removed)', file: CSS, from: '@media (max-width: 639px) { .vz-page-head > :first-child:has(> :is(.vz-page-state, .vz-page-sub)) { flex-basis: 100%; } }', to: '' },
  { id: 'M12', what: 'review m1: a dashboard opened by address keeps one line for its intent while it loads', file: 'app/src/dashboards/DashboardsPage.tsx', from: '<p className="vz-page-sub" data-lines="2" data-waiting=', to: '<p className="vz-page-sub" data-waiting=' },
  { id: 'M13', what: 'review m2: the Tag select is drawn only once there are tags to choose from', file: DASH, from: '<label className="vz-field">\n            <span className="vz-label">Tag</span>', to: '{tags.length > 1 && <label className="vz-field">\n            <span className="vz-label">Tag</span>', and: ['            </select>\n          </label>', '            </select>\n          </label>}'] },
  { id: 'M14', what: 'review m2/m3: the search field keeps its own width (size 28), so Search and Tag take two rows at 400 px', file: CSS, from: '.vz-filters > .vz-field:first-child:has(> .vz-input) { flex: 1 1 0; min-width: 0; max-width: var(--overlay-min); }', to: '' },
  { id: 'M15', what: 'review m3: the Monitors list hides its filters in an error (the Dashboards list keeps them)', file: MON, from: '{!forbidden && !firstRun && (', to: '{!forbidden && !firstRun && !error && (' },
  { id: 'M16', what: 'review m3: the Dashboards list has no count and freshness line', file: DASH, from: 'data && all.data && all.data.total > 0 ? (', to: 'false ? (' },
  { id: 'M17', what: 'review m3: the filters row reserves no height of its own (its min-height removed)', file: CSS, from: '.vz-filters { align-items: flex-end; min-height: calc(var(--text-label-lh) + var(--space-1) + var(--control-md)); }', to: '.vz-filters { align-items: flex-end; }' },
  { id: 'M18', what: 'the top bar scrolls at 400 px again (its wrap below breakpoint-narrow removed; from the demo stage)', file: CSS, from: 'row-gap: 0; flex-wrap: wrap; height: auto; }', to: '}' },
  { id: 'M19', what: 'review m3: with a finger the filters row reserves no control-touch height of its own (its coarse min-height removed)', file: CSS, from: '  .vz-filters { min-height: calc(var(--text-label-lh) + var(--space-1) + var(--control-touch)); }', to: '' },
  { id: 'M20', what: 'second review N1: while a monitor loads its row of actions holds Refresh (as in the first round)', file: 'app/src/monitors/MonitorPage.tsx', from: '<div className="vz-controls" data-waiting="" />', to: '<div className="vz-controls"><button className="vz-button" data-testid="refresh">Refresh</button></div>' },
  { id: 'M21', what: 'second review N2: the Monitors count line is longer than 320 px holds ("7 monitors in this tenant, of which 2 firing.")', file: MON, from: "{data.total === 1 ? 'monitor' : 'monitors'},{' '}", to: "{data.total === 1 ? 'monitor' : 'monitors'} in this tenant, of which{' '}" },
  { id: 'M22', what: 'second review N3: the Dashboards sub-line is one line ("4 dashboards. Read just now."), its second reserved line empty', file: DASH, from: "{all.data.total === 1 ? 'dashboard' : 'dashboards'}.<br />", to: "{all.data.total === 1 ? 'dashboard' : 'dashboards'}.{' '}" },
  { id: 'M23', what: 'second review N5: below 640 px the top bar keeps the order of its markup (the name, the sections, the tenant and Settings wrap where they fall)', file: CSS, from: '  .vz-nav > :is(.vz-nav-name, .vz-nav-end, .vz-nav-end ~ *) { order: 2; }\n', to: '' },
  { id: 'M24', what: 'second review, at 320 px: a select in a filters row is as wide as its longest option', file: CSS, from: '.vz-filters > .vz-field > .vz-select { width: calc(var(--overlay-min) / 2); }', to: '.vz-filters > .vz-field > .vz-select { }' },
]
if (process.argv.includes('--check')) require('../../deploy/ci/mutants-check.cjs')(TREE, MUTANTS.map((m) => ({ name: m.id, edits: [[m.file, m.from, m.to], ...(m.and ? [[m.file, ...m.and]] : [])] })))

/** app/ and design-system/ without what is large and not needed to build and measure. */
function copy(dir) {
  const skip = { app: ['node_modules', 'dist', 'screenshots', 'reviews', 'real', path.join('e2e', 'measurements')], 'design-system': ['node_modules', 'dist', 'reviews', 'flows', 'proposals'] }
  for (const part of ['app', 'design-system']) {
    fs.cpSync(path.join(TREE, part), path.join(dir, part), { recursive: true, filter: (src) => !skip[part].some((s) => src === path.join(TREE, part, s)) })
    fs.symlinkSync(path.join(TREE, part, 'node_modules'), path.join(dir, part, 'node_modules'))
  }
  for (const part of ['dashboard', 'contracts']) fs.symlinkSync(path.join(TREE, part), path.join(dir, part))
}

/** Builds a copy with these edits ([[file, from, to], …]) and measures it: whether e2e/spacing.cjs passes, and what it printed. */
function measure(id, edits) {
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, `viz-spacing-${id}-`))
  try {
    copy(dir)
    for (const [name, from, to] of edits) {
      const file = path.join(dir, name), text = fs.readFileSync(file, 'utf8')
      if (text.split(from).length !== 2) throw new Error(`${id}: the edit does not apply exactly once`)
      fs.writeFileSync(file, text.replace(from, () => to))
    }
    const run = (cmd, args, cwd, env = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 << 20 })
    let r = run(process.execPath, ['tools/build.mjs'], path.join(dir, 'design-system'))
    if (r.status !== 0) throw new Error(`${id}: the design system did not build: ${r.stderr.slice(-400)}`)
    r = run(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], path.join(dir, 'app'))
    if (r.status !== 0) throw new Error(`${id}: the app did not build: ${(r.stdout + r.stderr).slice(-400)}`)
    r = run(process.execPath, ['e2e/spacing.cjs', path.join(dir, 'app')], path.join(dir, 'app'), { VIZ_SPACING_PORT: process.env.VIZ_SPACING_PORT || '19030' })
    const out = r.stdout + r.stderr
    const caught = [...new Set(out.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => l.match(/^FAIL\s+(\[\w+\])/)?.[1]).filter(Boolean))]
    const first = out.split('\n').find((l) => l.startsWith('FAIL')) || out.split('\n').find((l) => /^\w*Error\b/.test(l)) || out.trim().split('\n').pop()
    return { got: r.status === 0 ? 'pass' : 'fail', caught: caught.join(' '), failures: (out.match(/^FAIL/gm) || []).length, first: first.slice(0, 220) }
  } catch (e) {
    return { got: 'error', caught: '', failures: 0, first: String(e.message).slice(0, 600) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const unmutated = measure('unmutated', [])
if (unmutated.got !== 'pass') {
  console.error(`the unmutated tests fail (${unmutated.failures} failure(s) ${unmutated.caught}):\n${unmutated.first}`)
  process.exit(2)
}
const rows = []
for (const m of MUTANTS) {
  if (only && !only.includes(m.id)) continue
  const expect = m.expect || 'fail'
  const r = measure(m.id, [[m.file, m.from, m.to], ...(m.and ? [[m.file, ...m.and]] : [])])
  rows.push({ id: m.id, what: m.what, expect, ok: r.got === expect, ...r })
  const last = rows[rows.length - 1]
  console.log(`${last.ok ? 'OK  ' : 'BAD '} ${last.id} ${last.got} (expected ${last.expect}) ${last.caught} ${last.failures ? `${last.failures} failure(s)` : ''}\n     ${last.what}\n     ${last.first}`)
}
const bad = rows.filter((r) => !r.ok)
console.log(`\n${rows.length - bad.length} of ${rows.length} as expected`)
process.exit(bad.length || !rows.length ? 1 : 0)
