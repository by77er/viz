#!/usr/bin/env node
// Mutation check for D83's bootstrap (bootstrap.mjs, lib/owner.mjs, lib/keyfile.mjs) after its review
// (design/reviews/d83-keys.md: M-2, m-2, m-5, m-6, n-1, n-2; d83-keys-r2.md: N-2, N-8): AGENTS.md, "Tests must have teeth".
// Each mutant is one text replacement; `node --test test/owner.test.mjs test/bootstrap.test.mjs`
// must fail with it. The file is restored after every mutant, also on failure.
//
//   node scripts/mutants-bootstrap.mjs [text]   (from deploy/, in a COPY outside any git work tree;
//                                                with text, only the mutants whose name contains it)
//
// The copy needs only deploy/: the tests bring their own fake wrangler, secret API and network.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../lib/common.mjs'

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
  ['the secret not removed when the hand-over throws (no finally; d83-keys-r2 N-2)', 'bootstrap.mjs', '  } finally {\n    // Whatever happened above, the one-time secret goes (N-2).\n', '  } catch (e) {\n    throw e\n  }\n  {\n'],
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
]

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEPLOY_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy deploy/ first (see above).')
  process.exit(2)
} catch {
  // not a work tree: go on
}

const run = () => {
  try {
    execFileSync('node', ['--test', '--test-concurrency=2', 'test/owner.test.mjs', 'test/bootstrap.test.mjs'], { cwd: DEPLOY_DIR, stdio: 'pipe', timeout: 600_000 })
    return { failed: false, detail: '' }
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '')
    // A test file that does not load is reported under its own name: that is no test failing, not a kill.
    const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/^test\/[^ ]+\.test\.mjs$/.test(n))
    // Killed means a test ran and failed; a suite that did not load or finish is reported as such.
    return { failed: names.length > 0, crashed: names.length === 0, detail: names.join(' | ') || out.split('\n').slice(-5).join(' ') }
  }
}

const base = run()
if (base.failed) {
  console.error(`the unmutated tests fail (${base.detail}); fix that first`)
  process.exit(1)
}
const only = process.argv[2]
// `re:<pattern>` chooses the mutants whose name matches a regular expression.
const chosen = MUTANTS.filter(([name]) => !only || (only.startsWith('re:') ? new RegExp(only.slice(3)).test(name) : name.includes(only)))
let killed = 0
for (const [name, file, from, to] of chosen) {
  const path = join(DEPLOY_DIR, file)
  const original = readFileSync(path, 'utf8')
  if (original.split(from).length !== 2) {
    console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
    continue
  }
  writeFileSync(path, original.replace(from, to))
  let r
  try {
    r = run()
  } finally {
    writeFileSync(path, original)
  }
  if (r.failed) killed++
  console.log(`${r.failed ? 'KILLED  ' : r.crashed ? 'NO RUN  ' : 'SURVIVED'}  ${name}${r.detail ? `  ← ${r.detail}` : ''}`)
}
console.log(`${killed} of ${chosen.length} killed`)
process.exit(killed === chosen.length ? 0 : 1)
