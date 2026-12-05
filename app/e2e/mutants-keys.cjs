/* eslint-disable */
// Settings, Keys: its safety properties broken one at a time, on a copy of the app OUTSIDE the
// tree (AGENTS.md, "Tests must have teeth": a mutant is never applied in place).
//
//   VIZ_MUTANT_DIR=<scratch dir> VIZ_E2E_APP_PORT=… VIZ_E2E_MOCK_PORT=… node e2e/mutants-keys.cjs [name …]
//
// The copy is <dir>/app, with ../design-system, ../dashboard, ../ruler and ../deploy linked beside
// it and node_modules linked into it. For each mutant: each of its edits is applied (its text must
// occur once), the checks it names run (`unit:<files>` the unit suite on those files; `e2e:<sections>`
// a build of the copy and those sections of e2e/keys.cjs), and the files are restored. A mutant is
// killed when at least one of its checks fails; the record says which.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const DIR = process.env.VIZ_MUTANT_DIR
if (!DIR) throw new Error('set VIZ_MUTANT_DIR to a scratch directory outside the tree')
const SRC = path.resolve(__dirname, '..')
if (path.resolve(DIR).startsWith(path.resolve(SRC, '..'))) throw new Error('VIZ_MUTANT_DIR is inside the tree')
const APP = path.join(DIR, 'app')
const K = 'src/keys/KeysSection.tsx'

const MUTANTS = [
  // The secret never in a URL, storage or the DOM after the dialog closes.
  { name: 'secret-in-storage', property: 'The secret never in storage', edits: [[K, '  const k = issued.key\n', "  const k = issued.key\n  try { sessionStorage.setItem('viz.keys.last', issued.secret) } catch {}\n"]], checks: ['e2e:create'] },
  { name: 'secret-in-url', property: 'The secret never in a URL', edits: [[K, 'disabled={!saved} onClick={onDone}', "disabled={!saved} onClick={() => { history.replaceState(history.state, '', `${location.pathname}?made=${issued.secret}`); onDone() }}"]], checks: ['e2e:create'] },
  { name: 'secret-left-in-dom', property: 'The secret gone from the DOM after the dialog closes', edits: [[K, "setDialog({ kind: 'secret', issued, origin: 'create', ownNow: false })", "setDialog({ kind: 'secret', issued, origin: 'create', ownNow: false })\n            document.body.dataset.made = issued.secret"]], checks: ['e2e:create'] },
  { name: 'secret-unmasked', property: 'The secret opens masked', edits: [['src/keys/model.ts', 'export const masked = (secret: string) => `viz_••••${secret.slice(-4)}`', 'export const masked = (secret: string) => secret']], checks: ['unit:src/keys/model.test.ts', 'e2e:create'] },
  // A delete never sent without the typed name.
  { name: 'delete-unguarded', property: 'A delete never sent without the typed name', edits: [[K, '    if (busy || !matches) return\n', '    if (busy) return\n'], [K, 'form={`${id}-f`} disabled={!matches} aria-busy', 'form={`${id}-f`} aria-busy']], checks: ['e2e:delete'] },
  { name: 'delete-sends-own-name', property: 'A delete never sent without the typed name (control\'s check made moot)', edits: [[K, '    if (busy || !matches) return\n', '    if (busy) return\n'], [K, 'form={`${id}-f`} disabled={!matches} aria-busy', 'form={`${id}-f`} aria-busy'], [K, 'deleteKey(client, k.id, typed)', 'deleteKey(client, k.id, k.name)']], checks: ['e2e:delete'] },
  // No write sent without admin.
  { name: 'manage-without-admin', property: 'No write sent without admin', edits: [[K, '  const manage = mayManage(identity)', '  const manage = identity ? true : mayManage(identity)']], checks: ['e2e:noadmin'] },
  { name: 'admin-not-read', property: 'No write sent without admin', edits: [['src/keys/model.ts', 'return identity ? identity.scopes.includes(ADMIN) : null', 'return identity ? true : null']], checks: ['unit:src/keys/model.test.ts', 'e2e:noadmin'] },
  // A failed write changes nothing on screen.
  { name: 'failed-write-optimistic', property: 'A failed write changes nothing on screen', edits: [[K, ".catch((e: Error) => setFailure({ keyName: k.name, verb: disabled ? 'disable' : 'enable', error: e, retry: () => toggle(k, disabled) }))", ".catch((e: Error) => { queryClient.setQueryData<KeyList>(queryKey, (d) => (d ? { ...d, items: d.items.map((x) => (x.id === k.id ? { ...x, disabled } : x)) } : d)); setFailure({ keyName: k.name, verb: disabled ? 'disable' : 'enable', error: e, retry: () => toggle(k, disabled) }) })"]], checks: ['e2e:failed'] },
  { name: 'refusal-not-in-control-words', property: 'A refused write said in control\'s words', edits: [[K, '      {error.message}\n      {error instanceof ControlApiError && error.fix ? ` ${error.fix}` : \'\'} Nothing was changed.', "      Something went wrong. Nothing was changed."]], checks: ['e2e:refused'] },
  // The last admin key: why, before the press.
  { name: 'last-admin-offered', property: 'The last admin key cannot be removed, said before the press', edits: [['src/keys/model.ts', '  return !all.some((o) => o.id !== k.id && liveAdmin(o, nowMs))', '  return false && !all.some((o) => o.id !== k.id && liveAdmin(o, nowMs))']], checks: ['unit:src/keys/model.test.ts', 'e2e:list'] },
]

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env }, ...opts })

function copy() {
  fs.rmSync(APP, { recursive: true, force: true })
  fs.mkdirSync(APP, { recursive: true })
  for (const entry of fs.readdirSync(SRC)) {
    if (['node_modules', 'dist', 'screenshots', 'reviews', '.vitest-cache-wt'].includes(entry) || entry.startsWith('.vitest')) continue
    fs.cpSync(path.join(SRC, entry), path.join(APP, entry), { recursive: true, filter: (p) => !p.includes(`${path.sep}measurements${path.sep}`) && !p.includes(`${path.sep}.wrangler`) })
  }
  fs.symlinkSync(fs.realpathSync(path.join(SRC, 'node_modules')), path.join(APP, 'node_modules'))
  for (const sib of ['design-system', 'dashboard', 'ruler', 'deploy']) {
    const at = path.join(DIR, sib)
    if (!fs.existsSync(at)) fs.symlinkSync(path.resolve(SRC, '..', sib), at)
  }
}

function runChecks(checks) {
  const out = []
  let built = false
  for (const c of checks) {
    const [kind, what] = c.split(':')
    if (kind === 'unit') {
      const r = sh('npx', ['vitest', 'run', '--maxWorkers=2', '--fsModuleCachePath', path.join(DIR, 'vitest-cache'), ...what.split(',')])
      const failedTests = [...(r.stdout + r.stderr).matchAll(/(?:×|FAIL)\s+([^\n]+)/g)].map((m) => m[1].trim()).slice(0, 3)
      out.push({ check: c, failed: r.status !== 0, detail: failedTests.join(' | ') || (r.status !== 0 ? (r.stdout + r.stderr).slice(-300) : '') })
    } else if (kind === 'e2e') {
      if (!built) {
        const b = sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'])
        if (b.status !== 0) { out.push({ check: 'build', failed: true, detail: (b.stdout + b.stderr).slice(-300) }); return out }
        built = true
      }
      const r = sh(process.execPath, ['e2e/keys.cjs'], { env: { ...process.env, VIZ_ONLY: what } })
      const fails = (r.stdout.match(/^FAIL .*/gm) || []).map((l) => l.slice(0, 160))
      out.push({ check: c, failed: r.status !== 0, detail: fails.join(' | ') || (r.status !== 0 ? (r.stdout + r.stderr).slice(-300) : '') })
    }
  }
  return out
}

function main() {
  copy()
  const pick = process.argv.slice(2)
  const lines = [`mutants of Settings, Keys, ${new Date().toISOString()}, on a copy at ${APP}`]
  let killed = 0
  const list = MUTANTS.filter((m) => pick.length === 0 || pick.includes(m.name))
  for (const m of list) {
    const originals = new Map()
    let applied = true
    for (const [rel, from, to] of m.edits) {
      const file = path.join(APP, rel)
      if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'))
      const cur = fs.readFileSync(file, 'utf8')
      const n = cur.split(from).length - 1
      if (n !== 1) { applied = false; lines.push(`${m.name}: NOT APPLIED (an edit's text occurs ${n} times in ${rel})`); break }
      fs.writeFileSync(file, cur.replace(from, to))
    }
    let res = []
    try {
      if (applied) res = runChecks(m.checks)
    } finally {
      for (const [file, text] of originals) fs.writeFileSync(file, text)
    }
    if (!applied) { console.log(lines.at(-1)); continue }
    const by = res.filter((r) => r.failed)
    if (by.length) killed++
    lines.push(`${m.name} [${m.property}]: ${by.length ? 'KILLED' : 'SURVIVED'} by ${by.map((r) => r.check).join(', ') || 'nothing'}; ${res.map((r) => `${r.check} ${r.failed ? 'failed' : 'passed'}${r.detail ? ` (${r.detail})` : ''}`).join('; ')}`)
    console.log(lines.at(-1))
  }
  lines.push(`${killed} of ${list.length} killed`)
  console.log(lines.at(-1))
  fs.mkdirSync(path.join(SRC, 'e2e/measurements'), { recursive: true })
  fs.writeFileSync(path.join(SRC, 'e2e/measurements/mutants-keys.txt'), lines.join('\n') + '\n')
}

main()
