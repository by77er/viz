#!/usr/bin/env node
// Mutation check for D83's bootstrap (bootstrap.mjs, lib/owner.mjs, lib/keyfile.mjs) after its review
// (design/reviews/d83-keys.md: M-2, m-2, m-5, m-6, n-1, n-2; d83-keys-r2.md: N-2, N-8): AGENTS.md, "Tests must have teeth".
// Each mutant is one text replacement; `node --test test/owner.test.mjs test/bootstrap.test.mjs` (or the
// files a mutant names: the signals' are test/bootstrap-signals.test.mjs, which runs the script as a process)
// must fail with it. The file is restored after every mutant, also on failure.
//
//   node scripts/mutants-bootstrap.mjs [text]   (from deploy/, in a COPY outside any git work tree;
//                                                with text, only the mutants whose name contains it)
//   node scripts/mutants-bootstrap.mjs --check  (anywhere, also in the work tree: changes nothing; lists
//                                                the mutants whose text is not in their file exactly once)
//
// The copy needs deploy/ (with node_modules linked) and contracts/, whose site.json the tests load through
// lib/app.mjs. The tests bring their own fake wrangler, secret API and network.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../lib/common.mjs'

const TURNS = ['test/bootstrap-turns.test.mjs']
const MUTANTS = [
  // the reviewer's eight (d83-keys, m-6), against the code as it now stands
  ['no retry on 401', 'lib/owner.mjs', 'if (res.status !== 401 || now() > deadline) return', 'if (true) return'],
  ['removedFirst always true', 'lib/owner.mjs', 'removedFirst = removed.status === 200', 'removedFirst = true'],
  ['the delete-failure note carries the owner key', 'lib/owner.mjs', 'could not be removed (${why(removed)})', 'could not be removed (${why(removed)} ${owner})'],
  ['the whoami-failure note dropped', 'lib/owner.mjs', '  if (!scopes) notes.push(', '  if (false) notes.push('],
  ['scopes as asked, not as whoami says', 'lib/owner.mjs', "const scopes = Array.isArray(me.json?.scopes) ? me.json.scopes.filter((x) => typeof x === 'string') : null", 'const scopes = [...OWNER_SCOPES]'],
  ['the first key deleted with itself', 'lib/owner.mjs', 'call(\'DELETE\', `/keys/${encodeURIComponent(firstKeyId)}`, owner,', 'call(\'DELETE\', `/keys/${encodeURIComponent(firstKeyId)}`, firstKey,'],
  ['the "no key id" note dropped', 'lib/owner.mjs', '    notes.push(`the bootstrap answer named no key id', '    void (`the bootstrap answer named no key id'],
  ['the owner made without read', 'lib/owner.mjs', "scopes: [...OWNER_SCOPES], kind: 'key' }", "scopes: ['admin'], kind: 'key' }"],
  // M-2: hand-over order, timeouts, the truth after a lost answer
  ['the owner key handed over only after the delete and whoami', 'lib/owner.mjs', '  await onOwnerKey(owner)\n', ''],
  ['no timeout on control requests', 'lib/owner.mjs', '          signal: AbortSignal.timeout(timeoutMs),\n', ''],
  ['a lost create answer not said to have maybe made a key', 'lib/owner.mjs', '    const maybe = unknownOutcome(created.status)', '    const maybe = false'],
  ['a lost delete answer said to be a refusal', 'lib/owner.mjs', '    if (!removedFirst && unknownOutcome(removed.status))', '    if (false)'],
  ['the tenant from whoami not compared (n-1)', 'lib/owner.mjs', '&& me.json.tenant !== tenant)', '&& false)'],
  ['the first key not handed over until the owner key exists', 'bootstrap.mjs', '    if (provisioned) {\n      if (!keyOut)', '    if (false) {\n      if (!keyOut)'],
  ['the secret not removed when the hand-over throws (no finally; d83-keys-r2 N-2)', 'bootstrap.mjs', '    else failure = e\n  } finally {\n', '    else throw e\n  }\n  {\n'],
  ['what failed hides that the secret is still set', 'bootstrap.mjs', "  if (failure) throw problems.length ? new Error([failure.message, ...problems].join(' Also: '), { cause: failure }) : failure\n", '  if (failure) throw failure\n'],
  ['a secret that is still set is said to be this run\'s, whoever set it', 'bootstrap.mjs', "is still set on ${gateway}. If another bootstrap of ${gateway} is running, it is that run's: leave it. If not, ${byHand", 'is still set on ${gateway}: ${byHand'],
  ['the one-time secret is good for ten hours', 'bootstrap.mjs', 'const WINDOW_MS = 10 * 60_000', 'const WINDOW_MS = 600 * 60_000', ['test/bootstrap.test.mjs']],
  ['the API is not tried when wrangler cannot delete the secret', 'bootstrap.mjs', '    if (!removed) await d.deleteSecret(gateway, SECRET).catch(() => {})\n', '    if (atOnce) await d.deleteSecret(gateway, SECRET).catch(() => {})\n', ['test/bootstrap.test.mjs']],
  ['a second Ctrl-C while the secret is set does not say that it may be', 'bootstrap.mjs', "    stop.secret = { gateway, expiresAt }\n    // A signal lets this finish: what a put cut off half-way had sent might take effect after the deletion below.\n    await d.wrangler(['secret', 'put', SECRET, '--name', gateway], { input: secret, label: 'secret put', quiet: true, ownGroup: true })\n", "    await d.wrangler(['secret', 'put', SECRET, '--name', gateway], { input: secret, label: 'secret put', quiet: true, ownGroup: true })\n    stop.secret = { gateway, expiresAt }\n", ['test/bootstrap-signals.test.mjs']],
  ['a 404 that lasts is said to mean another address only', 'bootstrap.mjs', ", or that another bootstrap of ${gateway}, which ended first, deleted this run's secret (run one at a time)", ''],
  ['a secret left set is not reported', 'bootstrap.mjs', '  if (problems.length) throw new Error(`the keys above were handed over', '  if (false) throw new Error(`the keys above were handed over'],
  ['a 409 after an unanswered attempt says "created nothing"', 'bootstrap.mjs', '      why = unanswered\n', '      why = false\n'],
  ['the sign-in sentence without confirmed scopes (m-5)', 'bootstrap.mjs', "owner.scopes?.includes(SIGN_IN_SCOPE) ? ' It signs in", "[SIGN_IN_SCOPE].includes(SIGN_IN_SCOPE) ? ' It signs in"],
  ['scopes printed as asked when whoami did not answer (m-5)', 'bootstrap.mjs', "owner.scopes === null ? 'scopes not confirmed'", "owner.scopes === null ? 'scopes admin, read, dashboards:read, monitors:read, monitors:ack'"],
  ['the first key printed instead of the owner key', 'bootstrap.mjs', 'it cannot be shown again):`)\n    d.print(key)\n', 'it cannot be shown again):`)\n    d.print(result.body.key)\n'],
  ['the owner key logged', 'bootstrap.mjs', "shown once (store it now; it cannot be shown again):`)", "shown once (store it now; it cannot be shown again): ${key}`)"],
  // d83-keys-r3: N3-3 (the path checked again after the write) and N3-4 (the reviewer's two survivors)
  ['a key said to be in a path that no longer names its file (N3-3)', 'bootstrap.mjs', '  if (!d.keyFiles.names(out.fd, out.path)) {', '  if (false) {'],
  ['partial key left after a failed write (N3-4)', 'lib/keyfile.mjs', '    try {\n      ftruncateSync(fd, 0)\n    } catch {}\n    throw e', '    throw e'],
  ['empty-file removal ignores the inode check (N3-4)', 'lib/keyfile.mjs', "    if (fstatSync(fd).size === 0 && namesFd(fd, path)) unlinkSync(path)", "    if (fstatSync(fd).size === 0) unlinkSync(path)"],
  ['namesFd compares nothing (N3-3, N3-4)', 'lib/keyfile.mjs', '    return now.ino === open.ino && now.dev === open.dev', '    return now.isFile() || open.isFile()'],
  ['no timeout on the bootstrap request', 'bootstrap.mjs', ", signal: AbortSignal.timeout(d.timeoutMs) })\n    let body = null", " })\n    let body = null"],
  // m-2: the key files
  ['an existing --key-file is written over', 'bootstrap.mjs', "  if (keyFile) assertAbsent(keyFile, '--key-file')\n", ''],
  ['an existing --smoke-key-file is written over', 'bootstrap.mjs', "  if (smokeKeyFile) assertAbsent(smokeKeyFile, '--smoke-key-file')\n", ''],
  ['a link is followed (no O_NOFOLLOW, no O_EXCL)', 'lib/keyfile.mjs', 'O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW', 'O_WRONLY | O_CREAT'],
  ['the mode left to the umask and the open', 'lib/keyfile.mjs', ', 0o600)\n  try {\n    fchmodSync(fd, 0o600)', ', 0o644)\n  try {\n    void (fd, 0o600)'],
  // d83-keys-r2, N-2 and N-8: files opened before provisioning; a failed write prints the key
  ['--key-file not created before provisioning (R1, R3)', 'bootstrap.mjs', "  const keyOut = keyFile ? open(keyFile, '--key-file') : null", "  const keyOut = keyFile ? { path: keyFile, fd: -1 } : null"],
  ['--smoke-key-file not created before provisioning', 'bootstrap.mjs', "  const smokeOut = smokeKeyFile ? open(smokeKeyFile, '--smoke-key-file') : null", "  const smokeOut = smokeKeyFile ? { path: smokeKeyFile, fd: -1 } : null"],
  ['a key whose write failed is not printed', 'bootstrap.mjs', 'failed (${e.code ?? e.message}), so it is printed below instead. Store it now; it cannot be shown again.`)\n    d.print(key)\n    return false', 'failed (${e.code ?? e.message}), so it is printed below instead. Store it now; it cannot be shown again.`)\n    return false'],
  ['a failed owner-key replacement escapes as a raw error (N-8)', 'bootstrap.mjs', '      } catch (e) {\n        // N-8', '      } catch (e) {\n        throw e\n        // N-8'],
  ['an empty key file is left behind', 'lib/keyfile.mjs', '    if (fstatSync(fd).size === 0 && namesFd(fd, path)) unlinkSync(path)', '    if (false) unlinkSync(path)'],
  ['assertAbsent ignores a dangling link', 'lib/keyfile.mjs', '    st = lstatSync(path)', '    st = lstatSync(path); if (st.isSymbolicLink()) return'],
  // the wait for the version with this run's secret (a location may answer with the run before's, or with none)
  ["the gateway's 401 ends the run at once", 'bootstrap.mjs', "const otherSecretHere = (r) => r.status === 401 && r.route === 'bootstrap'", 'const otherSecretHere = (r) => r.status === -1'],
  ['a 401 from anything is waited out', 'bootstrap.mjs', "r.status === 401 && r.route === 'bootstrap'", 'r.status === 401'],
  ['a 404 ends the run at once', 'bootstrap.mjs', 'const noSecretHere = (r) => r.status === 404', 'const noSecretHere = (r) => r.status === -1'],
  ['the wait has no bound', 'bootstrap.mjs', '        if (d.now() > deadline) break\n', ''],
  ['a refusal that lasts is not said to be a mismatch', 'bootstrap.mjs', '        why += refused\n', '        why += false\n'],
  ['the answers of the wait are not said', 'bootstrap.mjs', "          why += ` In ${TAKE_UP_MS / 1000} s no answer accepted this run's one-time token (${counts}).`\n", ''],
  ['"nothing was created" after an unanswered attempt', 'bootstrap.mjs', '      else if (unanswered) why +=', '      else if (false) why +='],
  ['why it waits is not logged', 'bootstrap.mjs', 'if (refused++ === 0) d.log(', 'if (refused++ < 0) d.log('],
  ['why it waits is logged at every answer', 'bootstrap.mjs', 'if (refused++ === 0) d.log(', 'if (refused++ >= 0) d.log('],
  ['the one-time token in the log', 'bootstrap.mjs', 'answered 401: most likely', 'answered 401 to ${token}: most likely'],
  // a run stopped by a signal
  ['Ctrl-C is not listened to', 'bootstrap.mjs', "const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']", "const SIGNALS = ['SIGTERM', 'SIGHUP']", ['test/bootstrap-signals.test.mjs']],
  ['SIGTERM is not listened to', 'bootstrap.mjs', "const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']", "const SIGNALS = ['SIGINT', 'SIGHUP']", ['test/bootstrap-signals.test.mjs']],
  ['a closed terminal is not listened to', 'bootstrap.mjs', "const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']", "const SIGNALS = ['SIGINT', 'SIGTERM']", ['test/bootstrap-signals.test.mjs']],
  ['the secret is not deleted at a signal', 'bootstrap.mjs', 'const secretProblem = await removeSecret(d, gateway, expiresAt, cutShort)', 'const secretProblem = cutShort ? null : await removeSecret(d, gateway, expiresAt, cutShort)', ['test/bootstrap-signals.test.mjs']],
  ['it asks once more after a signal', 'bootstrap.mjs', '      while (!stop.signal) {', '      while (!stop.signal || asked === 1) {', ['test/bootstrap-signals.test.mjs']],
  ['a signal does not cut the wait short', 'bootstrap.mjs', '        if (d.now() > deadline) break\n        await Promise.race([d.sleep(ASK_AGAIN_MS), stop.arrived])', '        if (d.now() > deadline) break\n        await d.sleep(ASK_AGAIN_MS)', ['test/bootstrap-signals.test.mjs']],
  ["wrangler's put is in the terminal's reach", 'bootstrap.mjs', "{ input: secret, label: 'secret put', quiet: true, ownGroup: true }", "{ input: secret, label: 'secret put', quiet: true }", ['test/bootstrap-signals.test.mjs']],
  ['wrangler is never in a group of its own', 'lib/wrangler.mjs', '      detached: ownGroup,\n', '', ['test/bootstrap-signals.test.mjs']],
  ['a request under way is abandoned at a signal', 'bootstrap.mjs', 'result = await post(d, `${base}/api/v1/bootstrap`, token)', "result = await Promise.race([post(d, `${base}/api/v1/bootstrap`, token), stop.arrived.then(() => ({ status: 0, body: null, error: 'stopped' }))])", ['test/bootstrap-signals.test.mjs']],
  ['a run stopped with the first key goes on to the owner key', 'bootstrap.mjs', '  if (stop.signal) {\n    const kept', '  if (false) {\n    const kept', ['test/bootstrap-signals.test.mjs']],
  ['the first key of a stopped run is not said', 'bootstrap.mjs', "Keep it (${firstInFile ? `in ${keyFile}` : 'printed above'}): it is", 'It is', ['test/bootstrap-signals.test.mjs']],
  ['a secret left set by a stopped run is not said', 'bootstrap.mjs', "const message = [why, ...problems].join(' Also: ')", 'const message = why', ['test/bootstrap-signals.test.mjs']],
  ['a secret left set by a run stopped with the first key is not said', 'bootstrap.mjs', "[kept, ...problems].join(' Also: ')", 'kept', ['test/bootstrap-signals.test.mjs']],
  ['a stopped run exits 1, not by the signal', 'bootstrap.mjs', '    if (e instanceof Stopped) endBy(e.signal)\n    else process.exit(1)', '    process.exit(1)', ['test/bootstrap-signals.test.mjs']],
  ['a second Ctrl-C is ignored', 'bootstrap.mjs', "if (signal === 'SIGHUP' || d.now() - stop.at < SAME_PRESS_MS) return", 'return', ['test/bootstrap-signals.test.mjs']],
  ['one press that arrives twice ends it at once', 'bootstrap.mjs', "if (signal === 'SIGHUP' || d.now() - stop.at < SAME_PRESS_MS) return", "if (signal === 'SIGHUP') return", ['test/bootstrap-signals.test.mjs']],
  ["a closed terminal's second SIGHUP ends it at once", 'bootstrap.mjs', "if (signal === 'SIGHUP' || d.now()", 'if (d.now()', ['test/bootstrap-signals.test.mjs']],
  ['what a second Ctrl-C may leave is not said', 'bootstrap.mjs', "again: ended at once.${stop.secret ? ", "again: ended at once.${false ? ", ['test/bootstrap-signals.test.mjs']],
  ['a line nobody can read any more ends the run where it stands', 'bootstrap.mjs', "  for (const out of [process.stdout, process.stderr]) out.on('error', () => {})\n", '', ['test/bootstrap-signals.test.mjs']],
  ['it still listens once the secret is gone', 'bootstrap.mjs', '    stop.end() // nothing left', '    // nothing left', [...['test/bootstrap-signals.test.mjs'], ...['test/bootstrap.test.mjs']]],
  ['it listens on after a run that ended early', 'bootstrap.mjs', '    stop.tidy()\n    stop.end()\n', '    stop.tidy()\n', ['test/bootstrap.test.mjs']],
  ['a signal before the secret is set does not stop the run there', 'bootstrap.mjs', '  if (stop.signal) throw new Stopped(stop.signal, `stopped by ${stop.signal}. Nothing was done.`)\n', '', ['test/bootstrap.test.mjs']],
  ['a signal during the deletion hides how the asking ended', 'bootstrap.mjs', '      if (cutShort && (', '      if (stop.signal && (', ['test/bootstrap.test.mjs']],
  ['a put that failed is not said after a signal', 'bootstrap.mjs', '    if (stop.signal) problems.push(e.message)\n    else failure = e\n', '    if (!stop.signal) failure = e\n', ['test/bootstrap.test.mjs']],
  // Beside another run, or what a killed one left (test/bootstrap-turns.test.mjs).
  ['turns: another run\'s secret is replaced without a look', 'bootstrap.mjs', '  await waitForOther(d, gateway, stop)\n', '', TURNS],
  ['turns: it waits and does not say for whom', 'bootstrap.mjs', '      if (until === null) d.log(`bootstrap: another', '      if (false) d.log(`bootstrap: another', TURNS],
  ['turns: it says so again at every look', 'bootstrap.mjs', '      if (until === null) d.log(`bootstrap: another', '      d.log(`bootstrap: another', TURNS],
  ['turns: a secret that a killed run left is waited for for ever', 'bootstrap.mjs', '      if (d.now() >= end) return d.log(', '      if (false) return d.log(', TURNS],
  ['turns: a secret whose token is refused by now is waited for', 'bootstrap.mjs', 'const end = (Number.isFinite(set) ? set : until', 'const end = (false ? set : until', TURNS],
  ['turns: any version\'s time is taken for the secret\'s', 'bootstrap.mjs', ".find((v) => v.annotations?.['workers/triggered_by'] === 'secret')", '.find(() => true)', TURNS],
  ['turns: a secret set while it waited is taken for the first one', 'bootstrap.mjs', '    if (until === null || d.now() >= until) {\n      const set = await secretSetAt(d, gateway)\n', '    if (until !== null && d.now() >= until) return\n    if (until === null) {\n      const set = await secretSetAt(d, gateway)\n', TURNS],
  ['turns: a date Cloudflare never says counts as now each time', 'bootstrap.mjs', ': until === null ? d.now() : -Infinity)', ': d.now())', TURNS],
  ['turns: a signal is not heard while it waits for another run', 'bootstrap.mjs', '  while (!stop.signal && (await d.listSecrets(gateway))', '  while ((await d.listSecrets(gateway))', TURNS],
  ['a second signal leaves the empty key files', 'bootstrap.mjs', '        stop.tidy?.()\n', '', TURNS],
  ['a second signal takes the file with the key in it', 'lib/keyfile.mjs', '    if (fstatSync(fd).size === 0 && namesFd(fd, path)) unlinkSync(path)', '    if (namesFd(fd, path)) unlinkSync(path)', TURNS],
  ['an empty key file is said to hold a key', 'lib/keyfile.mjs', '  if (st.isFile() && st.size === 0) throw', '  if (false) throw', TURNS],
  ['a link or a directory is said to be an empty file', 'lib/keyfile.mjs', '  if (st.isFile() && st.size === 0) throw', '  if (st.size === 0 || !st.isFile()) throw', TURNS],
  ['the smoke key may not read monitors', 'bootstrap.mjs', "scopes: ['write', 'read', 'monitors:read']", "scopes: ['write', 'read']", TURNS],
  ['a request that got no answer before the signal: "nothing was created"', 'bootstrap.mjs', '      if (asked > 0 && unknownStatus(result.status)) why +=', '      if (false) why +=', ['test/bootstrap.test.mjs']],
]

// --check: which mutants no longer apply to the source. Changes nothing, so it may run in the work tree.
if (process.argv[2] === '--check') {
  const stale = MUTANTS.filter(([, file, from]) => readFileSync(join(DEPLOY_DIR, file), 'utf8').split(from).length !== 2)
  for (const [name, file] of stale) console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
  console.log(`${MUTANTS.length - stale.length} of ${MUTANTS.length} mutants apply`)
  process.exit(stale.length ? 1 : 0)
}

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEPLOY_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy deploy/ first (see above).')
  process.exit(2)
} catch {
  // not a work tree: go on
}

const TESTS = ['test/owner.test.mjs', 'test/bootstrap.test.mjs']
// A mutant may name the test files that hold its property (a fifth element); only those run for it.
const run = (tests = TESTS) => {
  try {
    execFileSync('node', ['--test', '--test-concurrency=2', ...tests], { cwd: DEPLOY_DIR, stdio: 'pipe', timeout: 600_000 })
    return { failed: false, detail: '' }
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '')
    // A test file that does not load is reported under its own name: that is no test failing, not a kill.
    const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/^test\/[^ ]+\.test\.mjs$/.test(n))
    // Killed means a test ran and failed; a suite that did not load or finish is reported as such.
    return { failed: names.length > 0, crashed: names.length === 0, detail: names.join(' | ') || out.split('\n').slice(-5).join(' ') }
  }
}

const only = process.argv[2]
// `re:<pattern>` chooses the mutants whose name matches a regular expression.
const chosen = MUTANTS.filter(([name]) => !only || (only.startsWith('re:') ? new RegExp(only.slice(3)).test(name) : name.includes(only)))
const base = run([...new Set(chosen.flatMap(([, , , , tests]) => tests ?? TESTS))])
if (base.failed || base.crashed) {
  console.error(`the unmutated tests fail (${base.detail}); fix that first`)
  process.exit(2)
}
let killed = 0
for (const [name, file, from, to, tests] of chosen) {
  const path = join(DEPLOY_DIR, file)
  const original = readFileSync(path, 'utf8')
  if (original.split(from).length !== 2) {
    console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
    continue
  }
  writeFileSync(path, original.replace(from, () => to)) // literal: a $& in a replacement is text, not the match
  let r
  try {
    r = run(tests)
  } finally {
    writeFileSync(path, original)
  }
  if (r.failed) killed++
  console.log(`${r.failed ? 'KILLED  ' : r.crashed ? 'NO RUN  ' : 'SURVIVED'}  ${name}${r.detail ? `  ← ${r.detail}` : ''}`)
}
console.log(`${killed} of ${chosen.length} killed`)
process.exit(killed === chosen.length ? 0 : 1)
