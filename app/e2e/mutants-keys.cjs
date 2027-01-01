/* eslint-disable */
// Settings, Keys: its safety properties broken one at a time, on a copy of the app OUTSIDE the
// tree (AGENTS.md, "Tests must have teeth": a mutant is never applied in place).
//
//   VIZ_MUTANT_DIR=<scratch dir> VIZ_E2E_APP_PORT=… VIZ_E2E_MOCK_PORT=… node e2e/mutants-keys.cjs [name …]
//   node e2e/mutants-keys.cjs --check   runs nothing: every mutant still applies to the source (deploy/ci/mutants-check.cjs)
//
// The copy is <dir>/app, with ../design-system, ../dashboard, ../ruler, ../deploy and ../contracts linked beside
// it and node_modules linked into it. For each mutant: each of its edits is applied (its text must
// occur once), the checks it names run (`unit:<files>` the unit suite on those files; `e2e:<sections>`
// a build of the copy and those sections of e2e/keys.cjs), and the files are restored. A mutant is
// killed when at least one of its checks fails; the record says which.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CHECK = process.argv.includes('--check')
const DIR = CHECK ? '/' : process.env.VIZ_MUTANT_DIR
if (!DIR) throw new Error('set VIZ_MUTANT_DIR to a scratch directory outside the tree')
const SRC = path.resolve(__dirname, '..')
if (path.resolve(DIR).startsWith(path.resolve(SRC, '..'))) throw new Error('VIZ_MUTANT_DIR is inside the tree')
const APP = path.join(DIR, 'app')
const K = 'src/keys/KeysSection.tsx'

const MUTANTS = [
  // The secret never in a URL, storage or the DOM after the dialog closes.
  { name: 'secret-in-storage', property: 'The secret never in storage', edits: [[K, '  const k = issued.key\n', "  const k = issued.key\n  try { sessionStorage.setItem('viz.keys.last', issued.secret) } catch {}\n"]], checks: ['e2e:create'] },
  { name: 'secret-in-url', property: 'The secret never in a URL', edits: [[K, 'aria-busy={finishing || undefined} onClick={() => finish(false)} data-testid="secret-done"', "aria-busy={finishing || undefined} onClick={() => { history.replaceState(history.state, '', `${location.pathname}?made=${issued.secret}`); finish(false) }} data-testid=\"secret-done\""]], checks: ['e2e:create'] },
  { name: 'secret-left-in-dom', property: 'The secret gone from the DOM after the dialog closes', edits: [[K, "setDialog({ kind: 'secret', issued, origin: 'create', own: false })", "setDialog({ kind: 'secret', issued, origin: 'create', own: false })\n            document.body.dataset.made = issued.secret"]], checks: ['e2e:create'] },
  { name: 'secret-unmasked', property: 'The secret opens masked', edits: [['src/keys/model.ts', 'export const masked = (secret: string) => `viz_••••${secret.slice(-4)}`', 'export const masked = (secret: string) => secret']], checks: ['unit:src/keys/model.test.ts', 'e2e:create'] },
  // The secret dialog cannot be lost (review d83-keys M-1, design review M2).
  { name: 'secret-not-reopened', property: 'The secret dialog survives a second Escape', edits: [[K, 'if (state.current.locked || !state.current.onDismiss) d.showModal()', 'if (false) d.showModal()']], checks: ['e2e:escape'] },
  { name: 'escape-not-refused-at-key', property: 'Escape is refused at the key, so the browser never closes the dialog', edits: [[K, "if (e.key === 'Escape' && state.current.locked) e.preventDefault()", 'void e']], checks: ['e2e:escape'] },
  { name: 'secret-escape-closes', property: 'The secret dialog survives Escape', edits: [[K, "if (e.key === 'Escape' && state.current.locked) e.preventDefault()", 'void e'], [K, '        e.preventDefault()\n        if (!state.current.locked)', '        if (!state.current.locked)'], [K, 'if (state.current.locked || !state.current.onDismiss) d.showModal()', 'if (false) d.showModal()']], checks: ['e2e:escape'] },
  { name: 'back-not-blocked', property: 'Back and reload do not lose the secret', edits: [[K, "    disabled: !holdsSecret,", '    disabled: true,']], checks: ['e2e:leave'] },
  { name: 'unsaved-not-kept', property: 'A reload leaves the row saying its secret was not confirmed saved', edits: [[K, '      writeUnsaved(next)\n      return next', '      return next']], checks: ['e2e:leave'] },
  { name: 'own-rotation-keeps-old', property: 'Rotating this tab\'s key switches the tab to the new secret (m-7)', edits: [[K, 'if ((dialog.own || useInTab) && !refusedKv) {\n              // Sign-in reads', 'if (useInTab && !refusedKv) {\n              // Sign-in reads']], checks: ['e2e:own'] },
  { name: 'own-delete-stays-signed-in', property: 'Deleting this tab\'s own key signs the tab out (m-7)', edits: [[K, "            if (thisTab(k)) {\n              setDialog(null)\n              signOut('left')\n              return\n            }\n", '']], checks: ['e2e:owndel'] },
  { name: 'own-disable-stays-signed-in', property: 'Disabling this tab\'s own key signs the tab out (m-7)', edits: [[K, "            setDialog(null)\n            signOut('refused')\n", '            setDialog(null)\n']], checks: ['e2e:ownoff'] },
  // A delete never sent without the typed name.
  { name: 'delete-unguarded', property: 'A delete never sent without the typed name', edits: [[K, '    if (busy || !matches) return\n', '    if (busy) return\n'], [K, 'form={`${id}-f`} disabled={!matches} aria-busy', 'form={`${id}-f`} aria-busy']], checks: ['e2e:delete'] },
  { name: 'delete-sends-own-name', property: 'A delete never sent without the typed name (control\'s check made moot)', edits: [[K, '    if (busy || !matches) return\n', '    if (busy) return\n'], [K, 'form={`${id}-f`} disabled={!matches} aria-busy', 'form={`${id}-f`} aria-busy'], [K, 'deleteKey(client, k.id, typed)', 'deleteKey(client, k.id, k.name)']], checks: ['e2e:delete'] },
  // No write sent without admin.
  { name: 'manage-without-admin', property: 'No write sent without admin', edits: [[K, '  const manage = mayManage(identity)', '  const manage = identity ? true : mayManage(identity)']], checks: ['e2e:noadmin'] },
  { name: 'admin-not-read', property: 'No write sent without admin', edits: [['src/keys/model.ts', 'return identity ? identity.scopes.includes(ADMIN) : null', 'return identity ? true : null']], checks: ['unit:src/keys/model.test.ts', 'e2e:noadmin'] },
  // What a failed or unanswered write says is what is true (review d83-keys m-1; design review M5, M7).
  { name: 'refused-said-done', property: 'A refused write is said refused, not done', edits: [[K, "tone: 'failed', text: `Could not ${verb} “${k.name}”: ${ensure(said(e))} Nothing was changed.`", "tone: 'done', text: `${disabled ? 'Disabled' : 'Enabled'}.`"]], checks: ['e2e:failed'] },
  { name: 'lost-said-unchanged', property: '"Nothing was changed" never said when the write may have committed', edits: [['src/api/keys.ts', 'return e instanceof PromApiError && e.status >= 400 && e.status < 500', 'return true']], checks: ['unit:src/api/keys.test.ts', 'e2e:lost'] },
  { name: 'no-reread-after-failure', property: 'A failed write reads the list again, so the row and the note agree', edits: [[K, '        const now2 = await fresh()\n', '        const now2 = list.data\n']], checks: ['e2e:failed,refused'] },
  { name: 'refusal-not-in-control-words', property: 'A refused write said in control\'s words', edits: [[K, 'const refusalText = (e: Error) => `${ensure(said(e))} Nothing was changed.`', "const refusalText = (e: Error) => (void e, 'Something went wrong. Nothing was changed.')"]], checks: ['e2e:refused'] },
  // The last admin key (D84): why, before the press; no rotation that could lock the tenant out.
  { name: 'last-admin-offered', property: 'The last admin key cannot be removed, said before the press', edits: [['src/keys/model.ts', '  return lastAdminRule(k, all, nowMs, unsaved) !== null', '  return false && lastAdminRule(k, all, nowMs, unsaved) !== null']], checks: ['unit:src/keys/model.test.ts', 'e2e:list'] },
  { name: 'brief-admin-counts', property: 'An admin key ending within the hour does not count (D84)', edits: [['src/keys/model.ts', '(k.expiresAt === null || k.expiresAt > nowMs + ADMIN_MARGIN_MS)', '(k.expiresAt === null || k.expiresAt > nowMs)']], checks: ['unit:src/keys/model.test.ts'] },
  { name: 'last-admin-end-now', property: 'No "end it now" for the last admin key or this tab\'s key (D84)', edits: [['src/keys/model.ts', 'return guarded ? OVERLAP.filter((x) => x.seconds >= LAST_ADMIN_MIN_OVERLAP_S) : OVERLAP', 'return (void guarded, OVERLAP)']], checks: ['unit:src/keys/model.test.ts', 'e2e:rotate,own'] },
  { name: 'default-end-now', property: 'A rotation defaults to a day of overlap (D84)', edits: [['src/keys/model.ts', "export const DEFAULT_OVERLAP = '24h'", "export const DEFAULT_OVERLAP = 'now'"]], checks: ['unit:src/keys/model.test.ts', 'e2e:rotate'] },
  // Last use only when known (design review B1); focus after row actions (B2).
  { name: 'used-never', property: 'Last data use never says "Never"', edits: [['src/keys/model.ts', "ago(k.lastUsedAt, nowMs, zone) : 'Unknown'", "ago(k.lastUsedAt, nowMs, zone) : 'Never'"]], checks: ['unit:src/keys/model.test.ts', 'e2e:list'] },
  { name: 'focus-lost-after-toggle', property: 'Focus moves to the outcome of Disable or Enable', edits: [[K, "        else setNote(doneNote(''))\n        focusWhenDrawn('[data-testid=key-note-action]')\n", "        else setNote(doneNote(''))\n"]], checks: ['e2e:keyboard'] },
  { name: 'focus-lost-after-delete', property: 'Focus moves to a neighbouring row after a delete', edits: [[K, "focusWhenDrawn(next ? actionsOf(next.id) : '[data-testid=new-key]')", 'void next']], checks: ['e2e:delete,keyboard'] },
  // Round 2 of both reviews (design review r2: B2, R2-M1, m-r2-3; d83-keys-r2: N-1, N-4).
  { name: 'unkeyed-row-pairs', property: 'Focus survives deleting a middle row (rows keyed per key, design r2 B2)', edits: [[K, '<Fragment key={k.id}>', '<Fragment>'], [K, '                    return (\n', '                    return [\n'], [K, '                      </Fragment>\n                    )\n', '                      </Fragment>,\n                    ][0]\n']], checks: ['e2e:delete'] },
  { name: 'secret-delete-one-press', property: '"Delete this key" in the secret dialog is confirmed in place (design r2 R2-M1)', edits: [[K, "  const [discard, setDiscard] = useState<{ busy: boolean; error: string | null; confirming: boolean }>({ busy: false, error: null, confirming: false })", "  const [discard, setDiscard] = useState<{ busy: boolean; error: string | null; confirming: boolean }>({ busy: false, error: null, confirming: true })"]], checks: ['e2e:create'] },
  { name: 'secret-keep-loses-focus', property: 'After Keep it, focus is back on "Delete this key…" (design r3 R3-B1)', edits: [[K, '    requestAnimationFrame(() => askRef.current?.focus())\n', '    void askRef\n']], checks: ['e2e:create'] },
  { name: 'secret-escape-not-keep', property: 'Escape while asking is Keep it (design r3 R3-B1)', edits: [[K, "if (e.key !== 'Escape' || discard.busy) return", "if (e.key !== 'Escape' || discard.busy || true) return"]], checks: ['e2e:create'] },
  { name: 'floor-silent', property: 'A tenant whose admin keys all expire is warned (r3 N3-2)', edits: [[K, '  const floor = noStandingAdminWords(keys, now, unsaved)\n', '  const floor = (void noStandingAdminWords, null)\n']], checks: ['e2e:floor'] },
  { name: 'floor-counts-disabled', property: 'A disabled admin key without an expiry does not silence the warning (r3 N3-2)', edits: [['src/keys/model.ts', '  if (counted.some(standingAdmin)) return null\n', "  if (counted.some((k) => k.scopes.includes(ADMIN) && k.expiresAt === null)) return null\n"]], checks: ['unit:src/keys/model.test.ts'] },
  { name: 'expiring-admin-counts', property: 'An admin key that expires never stands in for the last one with no expiry (N-1)', edits: [['src/keys/model.ts', "const standingAdmin = (k: ApiKey) => k.scopes.includes(ADMIN) && !k.disabled && !k.expired && k.expiresAt === null", "const standingAdmin = (k: ApiKey) => k.scopes.includes(ADMIN) && !k.disabled && !k.expired"]], checks: ['unit:src/keys/model.test.ts'] },
  { name: 'unsaved-admin-counts', property: 'An admin key whose secret never reached the page does not count (N-4)', edits: [['src/keys/model.ts', '  const others = all.filter((o) => o.id !== k.id && !unsaved.includes(o.id))', '  const others = all.filter((o) => o.id !== k.id)']], checks: ['unit:src/keys/model.test.ts', 'e2e:lost'] },
  { name: 'unsaved-not-passed', property: 'The page passes its unsaved keys to the rule (N-4)', edits: [[K, '                    const last = isLastAdmin(k, keys, now, unsaved)\n', '                    const last = isLastAdmin(k, keys, now)\n'], [K, "why={last ? lastAdminWords(k, keys, now, unsaved) : ''}", "why={last ? lastAdminWords(k, keys, now) : ''}"]], checks: ['e2e:lost'] },
  { name: 'refusal-retry-offered', property: 'A refusal a retry would repeat offers Cancel alone (design r2 m-r2-3)', edits: [[K, "const lastingRefusal = (e: Error) => e instanceof PromApiError && e.errorType === 'last-admin-key'", "const lastingRefusal = (e: Error) => false && e instanceof PromApiError"]], checks: ['e2e:refused'] },
  { name: 'reread-said-certain', property: 'A list read again is said as of its time, not as certain (N-5)', edits: [[K, 'const at = () => when(clockNow(), clockNow())', "const at = () => 'some point'"]], checks: ['e2e:failed'] },
  { name: 'kv-refused-unsaid', property: 'A new key whose record control could not publish (kv "refused", D88) is said not to work in the secret dialog (review d83-keys-r4, N4-1)', edits: [[K, '<p>{kvRefusedWords(origin, k.name, null, clockNow())}</p>', '<p></p>']], checks: ['e2e:kvrefused'] },
  // Design review r5, M5-1: a create KV refused asks nothing about saving, and leaves its failure on the row.
  { name: 'kv-refused-create-asks-save', property: 'A create whose record was refused does not ask the person to save a key that cannot be used; Delete is its main action and Close needs no tick (design review r5, M5-1)', edits: [[K, "  const dead = origin === 'create' && issued.kv === 'refused'\n", '  const dead = false\n']], checks: ['e2e:kvrefused'] },
  { name: 'kv-refused-create-row-silent', property: 'However a refused create\'s dialog is closed, its row says the key cannot be used, with Delete… (design review r5, M5-1)', edits: [[K, "            if (dialog.origin === 'create' && refusedKv) {\n", "            if (false) {\n"]], checks: ['e2e:kvrefused'] },
  { name: 'kv-refused-enable-said-done', property: 'An enable whose record control could not publish is not said done (review d83-keys-r4, N4-1)', edits: [[K, "if (kv === 'refused' && !disabled) setNote(", "if (false) setNote("]], checks: ['e2e:kvrefused'] },
  { name: 'rest-rows-never-drawn', property: 'The rows past the first frame are drawn in the next one, so the final list is whole (design review r4, R4-B1)', edits: [[K, '    const r = requestAnimationFrame(() => setDrawn(Number.POSITIVE_INFINITY))\n', '    const r = 0\n']], checks: ['e2e:list'] },
  { name: 'first-rows-ignore-window', property: 'The first frame holds the rows the window shows, not a fixed eight (round 6)', edits: [[K, '    firstCount.current = box ? rowsInWindow(box.top, window.innerHeight, box.width) : FIRST_ROWS\n', '    firstCount.current = box ? FIRST_ROWS : FIRST_ROWS\n']], checks: ['e2e:firstframe'] },
  { name: 'first-rows-folded-as-wide', property: 'Folded rows are counted at their own least height, so a phone\'s first frame does not hold three times the rows it shows (round 6)', edits: [['src/keys/model.ts', 'const least = regionWidth < FOLDS_BELOW ? ROW_LEAST.folded : ROW_LEAST.wide', 'const least = ROW_LEAST.wide']], checks: ['unit:src/keys/model.test.ts', 'e2e:firstframe'] },
  // D122 and the platform review.
  { name: 'lost-list-claimed', property: 'Code defect 2: after a lost create, a list that could not be read is not said to have been', edits: [[K, 'return l ? `${lost(e)} The list read again at ${at()} has no key named', 'return true ? `${lost(e)} The list read again at ${at()} has no key named']], checks: ['e2e:lost'] },
  { name: 'refusal-under-form', property: 'Code defect 11: a refused create is said where the person looks', edits: [[K, '        {problem && problem.field !== \'name\' && problem.field !== \'scopes\' && <Refusal text={problem.text} testid="create-refused" />}\n', ''], [K, '.</>}\n          </span>\n        </div>\n      </form>\n', '.</>}\n          </span>\n        </div>\n        {problem && problem.field !== \'name\' && problem.field !== \'scopes\' && <Refusal text={problem.text} testid="create-refused" />}\n      </form>\n']], checks: ['e2e:validate'] },
  { name: 'uses-claimed', property: 'APP-F23: no column for the last use while nothing records it', edits: [[K, 'const usesRecorded = keys.some((k) => k.lastUsedAt !== null)', 'const usesRecorded = true']], checks: ['e2e:list'] },
  { name: 'list-not-read-again', property: 'The list of keys is read again by itself', edits: [[K, 'every: READ_EVERY_MS', 'every: null']], checks: ['e2e:again'] },
]

// VIZ_LOCK: a lock file taken for each check and released between them (a shared machine: AGENTS.md).
const LOCK = process.env.VIZ_LOCK
const sh = (cmd, args, opts = {}) =>
  LOCK
    ? spawnSync('flock', ['-w', '3600', LOCK, cmd, ...args], { cwd: APP, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env }, ...opts })
    : spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env }, ...opts })
let runs = 0

function copy() {
  fs.rmSync(APP, { recursive: true, force: true })
  fs.mkdirSync(APP, { recursive: true })
  for (const entry of fs.readdirSync(SRC)) {
    if (['node_modules', 'dist', 'screenshots', 'reviews', '.vitest-cache-wt'].includes(entry) || entry.startsWith('.vitest')) continue
    fs.cpSync(path.join(SRC, entry), path.join(APP, entry), { recursive: true, filter: (p) => !p.includes(`${path.sep}measurements${path.sep}`) && !p.includes(`${path.sep}.wrangler`) })
  }
  fs.symlinkSync(fs.realpathSync(path.join(SRC, 'node_modules')), path.join(APP, 'node_modules'))
  for (const sib of ['design-system', 'dashboard', 'ruler', 'deploy', 'contracts']) {
    const at = path.join(DIR, sib)
    if (!fs.existsSync(at)) fs.symlinkSync(path.resolve(SRC, '..', sib), at)
  }
}

let built = false // whether dist/ is of the copy as it is now
function runChecks(checks) {
  const out = []
  for (const c of checks) {
    const [kind, what] = c.split(':')
    if (kind === 'unit') {
      const r = sh('npx', ['vitest', 'run', '--maxWorkers=2', '--fsModuleCachePath', path.join(DIR, `vitest-cache-${process.pid}-${++runs}`), ...what.split(',')])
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

/** Every check the chosen mutants name must pass on the copy as it is: one that fails anyway, or cannot start, would "kill" every mutant. */
function unmutated(list) {
  for (const check of new Set(list.flatMap((m) => m.checks))) {
    const failed = runChecks([check]).filter((r) => r.failed)
    if (failed.length === 0) continue
    console.error(`the unmutated tests fail (${check}):\n${failed.map((r) => `${r.check}: ${r.detail}`).join('\n')}`)
    process.exit(2)
  }
}

function main() {
  copy()
  const pick = process.argv.slice(2)
  const lines = [`mutants of Settings, Keys, ${new Date().toISOString()}, on a copy at ${APP}`]
  let killed = 0
  const list = MUTANTS.filter((m) => pick.length === 0 || pick.includes(m.name))
  unmutated(list)
  for (const m of list) {
    built = false
    const originals = new Map()
    let applied = true
    for (const [rel, from, to] of m.edits) {
      const file = path.join(APP, rel)
      if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'))
      const cur = fs.readFileSync(file, 'utf8')
      const n = cur.split(from).length - 1
      if (n !== 1) { applied = false; lines.push(`${m.name}: NOT APPLIED (an edit's text occurs ${n} times in ${rel})`); break }
      fs.writeFileSync(file, cur.replace(from, () => to))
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
  process.exitCode = list.length > 0 && killed === list.length ? 0 : 1
}

if (CHECK) require('../../deploy/ci/mutants-check.cjs')(SRC, MUTANTS)
main()
