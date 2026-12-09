/* eslint-disable */
// Teeth for e2e/spacing.cjs: the page layout rule broken one way at a time, each on a fresh copy of app/ and design-system/ outside the
// tree (AGENTS.md: never in place), built there and measured by the copy's own e2e/spacing.cjs, which must fail; the control, a harmless
// edit, must pass.
//
//   VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-spacing.cjs [--only M1,M2]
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
const MUTANTS = [
  { id: 'M0', what: 'control: a comment changed', file: CSS, from: '/* Page: gutter, header, sections, the two-column split. */', to: '/* Page: gutter, header, sections, the two-column split (control). */', expect: 'pass' },
  { id: 'M1', what: 'the Monitors list writes a space into its sub-line when it has nothing to say (the bug the owner saw)', file: 'app/src/monitors/MonitorsListPage.tsx', from: "            ) : null}\n          </p>", to: "            ) : (\n              ' '\n            )}\n          </p>" },
  { id: 'M2', what: 'an empty head line is drawn (the :empty rule removed)', file: CSS, from: '.vz-page-head :is(.vz-page-state, .vz-page-sub):empty { display: none; }', to: '' },
  { id: 'M3', what: 'a head line waiting for its words collapses (the min-height rule removed)', file: CSS, from: '.vz-page-head :is(.vz-page-title, .vz-page-state, .vz-page-sub) { min-height: 1lh; }', to: '' },
  { id: 'M4', what: 'the narrow gutter keeps space-6 at the sides', file: CSS, from: '@media (max-width: 639px) { .vz-page { padding: var(--space-4); } }', to: '@media (max-width: 639px) { .vz-page { padding: var(--space-4) var(--space-6); } }' },
  { id: 'M5', what: 'one page writes a margin of its own above a region', file: 'app/src/app.css', from: 'body { margin: 0; }', to: 'body { margin: 0; }\n[data-testid=dashboards-region] { margin-top: var(--space-1); }' },
  { id: 'M6', what: 'regions space-8 apart instead of space-6, on every page alike', file: CSS, from: '.vz-page { display: flex; flex-direction: column; gap: var(--space-6);', to: '.vz-page { display: flex; flex-direction: column; gap: var(--space-8);' },
]

/** app/ and design-system/ without what is large and not needed to build and measure. */
function copy(dir) {
  const skip = { app: ['node_modules', 'dist', 'screenshots', 'reviews', 'real', path.join('e2e', 'measurements')], 'design-system': ['node_modules', 'dist', 'reviews', 'flows', 'proposals'] }
  for (const part of ['app', 'design-system']) {
    fs.cpSync(path.join(TREE, part), path.join(dir, part), { recursive: true, filter: (src) => !skip[part].some((s) => src === path.join(TREE, part, s)) })
    fs.symlinkSync(path.join(TREE, part, 'node_modules'), path.join(dir, part, 'node_modules'))
  }
  for (const part of ['dashboard', 'contracts']) fs.symlinkSync(path.join(TREE, part), path.join(dir, part))
}

const rows = []
for (const m of MUTANTS) {
  if (only && !only.includes(m.id)) continue
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, `viz-spacing-${m.id}-`))
  try {
    copy(dir)
    const file = path.join(dir, m.file)
    const text = fs.readFileSync(file, 'utf8')
    if (text.split(m.from).length !== 2) throw new Error(`${m.id}: the edit does not apply exactly once`)
    fs.writeFileSync(file, text.replace(m.from, m.to))
    const run = (cmd, args, cwd, env = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 << 20 })
    let r = run(process.execPath, ['tools/build.mjs'], path.join(dir, 'design-system'))
    if (r.status !== 0) throw new Error(`${m.id}: the design system did not build: ${r.stderr.slice(-400)}`)
    r = run(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], path.join(dir, 'app'))
    if (r.status !== 0) throw new Error(`${m.id}: the app did not build: ${(r.stdout + r.stderr).slice(-400)}`)
    r = run(process.execPath, ['e2e/spacing.cjs', path.join(dir, 'app')], path.join(dir, 'app'), { VIZ_SPACING_PORT: process.env.VIZ_SPACING_PORT || '18970' })
    const out = r.stdout + r.stderr
    const got = r.status === 0 ? 'pass' : 'fail'
    const caught = [...new Set(out.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => l.match(/^FAIL\s+(\[\w+\])/)?.[1]).filter(Boolean))]
    const first = out.split('\n').find((l) => l.startsWith('FAIL')) || out.trim().split('\n').pop()
    rows.push({ id: m.id, what: m.what, expect: m.expect || 'fail', got, ok: got === (m.expect || 'fail'), caught: caught.join(' '), failures: (out.match(/^FAIL/gm) || []).length, first: first.slice(0, 220) })
  } catch (e) {
    rows.push({ id: m.id, what: m.what, expect: m.expect || 'fail', got: 'error', ok: false, caught: '', failures: 0, first: String(e.message).slice(0, 220) })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const last = rows[rows.length - 1]
  console.log(`${last.ok ? 'OK  ' : 'BAD '} ${last.id} ${last.got} (expected ${last.expect}) ${last.caught} ${last.failures ? `${last.failures} failure(s)` : ''}\n     ${last.what}\n     ${last.first}`)
}
const bad = rows.filter((r) => !r.ok)
console.log(`\n${rows.length - bad.length} of ${rows.length} as expected`)
process.exit(bad.length ? 1 : 0)
