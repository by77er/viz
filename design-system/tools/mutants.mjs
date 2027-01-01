// Teeth for the checks: break each property in a copy of the system and confirm the check that guards it fails; confirm the harmless edits pass.
//   node tools/mutants.mjs [workDir] [--only R1,X5,…] [--json out.json]
//   node tools/mutants.mjs --check   runs nothing: every mutant's edit still applies to the source (deploy/ci/mutants-check.cjs)
// workDir defaults to $VIZ_MUTANT_DIR, else the system temp directory; it must be outside the tree, which is never edited (AGENTS.md: mutants
// are applied to a copy in a scratch area; one reached a pull request when applied in place). Each mutant gets a fresh copy of tools/, src/,
// project/, fixtures/, the composed screens of the last two versions (those tools/audit.mjs reads) and what draws them, with node_modules
// linked, and the copy is deleted afterwards. A page that a script writes is written again in the copy, so a mutant of the script or of
// src/parts.mjs shows in it.
// The corpus and what each mutant expects: tools/mutants-corpus.mjs. Prints one row per mutant and exits non-zero if any is not as expected.
// First, every command the chosen mutants use must pass on an unchanged copy: one that fails anyway, or cannot start, would catch every mutant.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir, loadavg, cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { corpus } from './mutants-corpus.mjs'
export { corpus }
const root = resolve(new URL('..', import.meta.url).pathname)
const composed = () => readdirSync(join(root, 'reviews')).filter((d) => /^system-v\d+$/.test(d) && existsSync(join(root, 'reviews', d, 'compositions'))).sort((a, b) => +b.slice(8) - +a.slice(8)).slice(0, 2)
const COMPOSER = ['compositions', 'compose.mjs', 'views.mjs', 'stand-in.css', 'stand-in.js'], WRITES = ['tools/build.mjs', 'tools/previews.mjs', 'tools/reference.mjs', 'reviews/system-v10/compose.mjs']

export function runMutant(m, base = process.env.VIZ_MUTANT_DIR ?? tmpdir()) {
  base = resolve(base)
  if (base === root || base.startsWith(root + '/')) throw new Error(`refusing to mutate inside the tree (${base})`)
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, `viz-mutant-${m.id}-`))
  try {
    for (const p of ['tools', 'src', 'project', 'fixtures', 'package.json']) cpSync(join(root, p), join(dir, p), { recursive: true })
    for (const rev of composed()) for (const p of COMPOSER) if (existsSync(join(root, 'reviews', rev, p))) cpSync(join(root, 'reviews', rev, p), join(dir, 'reviews', rev, p), { recursive: true })
    cpSync(join(root, 'flows/fixture.js'), join(dir, 'flows/fixture.js'))
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
    const f = join(dir, m.edit.file), apply = () => writeFileSync(f, m.edit.edit(readFileSync(f, 'utf8')))
    if (!m.after) apply()
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT // a test runner's child would report to it instead of running (npm test runs this)
    const run = m.run ?? 'check', node = (args) => spawnSync('node', args, { encoding: 'utf8', cwd: dir, env, maxBuffer: 64 << 20 })
    let r
    // a change to the chart's source is built, as its author would: the Chart preview holds the script the build makes of it
    if (run === 'check') { if (m.edit.file.startsWith('src/chart') || m.after) node(['tools/build.mjs']); if (m.after) apply(); r = node(['tools/check.mjs', ...(m.args ?? []), ...(m.render ? [] : ['--no-render'])]) }
    else if (run === 'chart') r = node(['--test', '--test-concurrency=1', 'tools/test/chart-rules.test.mjs', 'tools/test/chart-figures.test.mjs', 'tools/test/chart-module.test.mjs'])
    else if (run === 'page') { env.VIZ_SLOW = '1'; r = node(['--test', 'tools/test/chart-page.test.mjs']) }
    else if (run === 'built') { for (const s of WRITES) node([s]); r = node(['--test', 'tools/test/built.test.mjs']) }
    else if (run === 'audit') { for (const s of WRITES) node([s]); if (m.after) apply(); r = node(['tools/audit.mjs', m.whole ? '--no-reload' : '--quick', ...(m.args ?? [])]) } // whole: at every width, for what the quick audit's five do not show
    const out = (r.stdout ?? '') + (r.stderr ?? ''), got = r.status === 0 ? 'pass' : 'fail', expect = m.expect ?? 'fail'
    const missing = got === 'fail' ? (m.all ?? []).filter((re) => !re.test(out)) : []
    const ok = got === expect && missing.length === 0
    const first = out.split('\n').find((l) => (['chart', 'page', 'built'].includes(run) ? /^not ok|^\s+P\d|error:/.test(l) : /^(FAIL|LITERAL)|^\s{4}\w/.test(l))) ?? ''
    return { id: m.id, what: m.what, run, expect, got, ok, missing: missing.map(String), first: first.trim(), error: out.split('\n').find((l) => /Error/.test(l))?.trim() ?? '', said: (/^\s+error: [^]{0,900}/m.exec(out)?.[0] ?? '').split('\n').slice(0, 6).join('\n') }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const twice = corpus.map((m) => m.id).filter((id, i, all) => all.indexOf(id) !== i)
  if (twice.length) { console.error(`two mutants have one id: ${twice.join(', ')} (--only would run both)`); process.exit(1) }
  if (process.argv.includes('--check')) (await import('../../deploy/ci/mutants-check.cjs')).default(root, corpus.map((m) => ({ name: m.id, edits: [[m.edit.file, m.edit.edit]] })))
  const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
  const base = args.find((a, i) => !a.startsWith('--') && !['--only', '--json'].includes(args[i - 1])), only = opt('--only')?.split(',')
  const list = corpus.filter((m) => !only || only.includes(m.id)), rows = [], load = loadavg().map((x) => x.toFixed(2)).join(' ')
  for (const c of new Set(list.map(({ run, args, render, whole }) => JSON.stringify({ run, args, render, whole })))) {
    const r = runMutant({ ...JSON.parse(c), id: 'unmutated', what: 'nothing', expect: 'pass', edit: { file: 'package.json', edit: (s) => s } }, base)
    if (!r.ok) { console.error(`the unmutated tests fail (${[r.run, ...(JSON.parse(c).args ?? [])].join(' ')}):\n${[r.error, r.first, r.said].filter(Boolean).join('\n')}`); process.exit(2) }
  }
  for (const m of list) { const { error, said, ...r } = runMutant(m, base); rows.push(r); process.stdout.write(`\r${rows.length}/${list.length} ${m.id}${r.ok ? '' : ' NOT AS EXPECTED'}        `) }
  const esc = (s) => String(s).replace(/\|/g, '\\|').slice(0, 150)
  console.log(`\n\nload average ${load} on ${cpus().length} cores\n\n| Mutant | What was broken | Run | Expected | Result | First line the check printed |\n|---|---|---|---|---|---|`)
  for (const r of rows) console.log(`| ${r.id} | ${esc(r.what)} | ${r.run} | ${r.expect === 'fail' ? 'caught' : 'passes'} | ${r.ok ? (r.expect === 'fail' ? 'caught' : 'passes') : '**' + (r.expect === 'fail' ? (r.got === 'pass' ? 'SURVIVED' : 'CAUGHT, but not every literal: ' + r.missing.join(' ')) : 'REFUSED') + '**'} | ${esc(r.first)} |`)
  const bad = rows.filter((r) => !r.ok), groups = {}; for (const r of rows) { const g = r.id.replace(/\d.*$/, ''); (groups[g] ??= [0, 0])[1]++; if (r.ok) groups[g][0]++ }
  console.log('\n' + Object.entries(groups).map(([g, [ok, n]]) => `${g}: ${ok} of ${n} as expected`).join('; '))
  console.log(bad.length ? `${bad.length} mutant(s) not as expected: ${bad.map((r) => r.id).join(', ')}` : 'Every mutant caught; every harmless edit passes.')
  if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify({ at: new Date().toISOString(), load, cores: cpus().length, rows }, null, 1))
  process.exit(bad.length ? 1 : 0)
}
