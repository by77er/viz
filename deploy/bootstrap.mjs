#!/usr/bin/env node
// Creates the first API key of a tenant on a deployed viz, with no long-lived admin secret.
//
//   node deploy/bootstrap.mjs --tenant <id> [--stage S] [--url https://…]
//                             [--key-file <path>] [--smoke-key-file <path>]
//
// 1. Refuses at once if --key-file or --smoke-key-file names anything that exists (a file from
//    an earlier run may hold its key), and creates both files, empty and 0600, before anything
//    else: a path that cannot be created stops the run before a key exists. A file no key was
//    written to is removed at the end.
// 2. Waits while another bootstrap's one-time secret is set on the gateway and its token can still be used:
//    replacing it would end that run, and the deletion of either would hit the other. It says so.
//    Then generates a one-time token here (32 random bytes). Only its SHA-256 leaves this machine
//    as configuration: the Worker secret VIZ_BOOTSTRAP on the gateway holds
//    {tenant, tokenSha256, expiresAt (10 minutes)}, set with `wrangler secret put` reading
//    stdin (never a command line, never a log).
// 3. POST /api/v1/bootstrap with the token as a bearer credential. The gateway calls control's
//    Tenant.provision for the tenant named in the secret, which refuses a tenant that already
//    has a key. A location takes up the version with the secret some time after it is made: until
//    then the answer is 404 (no secret there), or 401 (it still compares with the secret of a run
//    just before this one). Neither creates anything; both are asked again for up to 90 s. A
//    refusal that outlasts that is reported as one, with what it can mean.
// 4. Hands the first key over at once: written to --key-file (mode 0600), or printed. It has the
//    admin scope only and cannot sign in to the web app, but until the owner key exists it is the
//    tenant's only key, so an interrupted run must not lose it (review d83-keys, M-2). A key whose
//    write fails is printed, with a line saying that this is why (review d83-keys-r2, N-2).
// 5. Deletes the secret and checks that it is gone, whatever happened before (a finally). Ctrl-C,
//    SIGTERM and a closed terminal (SIGHUP) do not skip that: the run asks nothing more, lets a
//    request under way finish and hands over a key that came of it, deletes the secret, says what
//    exists, and only then ends, by that signal. A second signal ends it at once, but for the key files
//    nothing was written to, which it still removes. A secret that could
//    not be deleted is said, with the command that deletes it and when it expires by itself.
// 6. With the first key, makes the key the operator keeps: "owner", with admin, read,
//    dashboards:read, monitors:read and monitors:ack (D83; lib/owner.mjs), and hands it over the
//    moment it exists (--key-file is replaced, or it is printed), before removing the first key.
// 7. With --smoke-key-file it also creates a key named "smoke" with the scopes write, read and
//    monitors:read (for SMOKE_KEY: deploy/smoke.mjs) and
//    writes it there; it is printed only if that write fails.
// Every request has a timeout. Each key is printed to stdout or written to its file, never to the log.
import { randomBytes, createHash } from 'node:crypto'
import { constants } from 'node:os'
import { pathToFileURL } from 'node:url'
import { deleteSecret, listSecrets, listVersions } from './lib/cf.mjs'
import { checkStage, log, parseArgs } from './lib/common.mjs'
import { assertAbsent, closeKeyFd, namesFd, openNewKeyFile, replaceKeyFile, writeKeyFd } from './lib/keyfile.mjs'
import { wrangler } from './lib/wrangler.mjs'
import { makeOwnerKey, REQUEST_TIMEOUT_MS, SIGN_IN_SCOPE } from './lib/owner.mjs'
import { loadManifest } from './release.mjs'
import { publicUrl } from './smoke.mjs'

const SECRET = 'VIZ_BOOTSTRAP'
const WINDOW_MS = 10 * 60_000
/**
 * How long a run waits for the location that answers it to take up the version with its secret. The
 * longest such lag seen is about 34 s (measured on Cloudflare: spikes/s25-ci-stage/README.md); the
 * bound is well above it.
 */
export const TAKE_UP_MS = 90_000
const ASK_AGAIN_MS = 3_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** What a terminal (Ctrl-C, or closing it) or a supervisor stops a run with. Left alone, each ends Node there and then, `finally` or not. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
/** Signals closer together than this are one press of Ctrl-C, not two. */
const SAME_PRESS_MS = 1_000

/** A run stopped by a signal, after it took back what it had set. The process is still to end by `signal`. */
export class Stopped extends Error {
  constructor(signal, message) {
    super(message)
    this.signal = signal
  }
}

/** Ends this process as `signal` ends one, so that a shell or a script that runs it knows and stops too. */
function endBy(signal) {
  process.removeAllListeners(signal)
  process.exitCode = 128 + constants.signals[signal] // where the signal's own action does not end it (process 1 of a container)
  process.kill(process.pid, signal)
}

/** What bootstrap talks to. Tests replace each of them (test/bootstrap.test.mjs). */
export const DEFAULTS = {
  fetchFn: (...a) => globalThis.fetch(...a),
  wrangler,
  listSecrets,
  listVersions,
  deleteSecret,
  loadManifest,
  publicUrl,
  log,
  print: (line) => console.log(line),
  sleep,
  now: () => Date.now(),
  randomBytes,
  timeoutMs: REQUEST_TIMEOUT_MS,
  keyFiles: { open: openNewKeyFile, write: writeKeyFd, replace: replaceKeyFile, close: closeKeyFd, names: namesFd },
  signals: process,
  endBy,
}

async function post(d, url, token) {
  try {
    const res = await d.fetchFn(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'viz-bootstrap/1' }, signal: AbortSignal.timeout(d.timeoutMs) })
    let body = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    return { status: res.status, body, route: res.headers.get('x-viz-route') }
  } catch (e) {
    return { status: 0, body: null, error: e?.name === 'TimeoutError' ? `no answer in ${d.timeoutMs / 1000} s` : (e.cause?.code ?? e.message) }
  }
}

/**
 * The two answers of a location that does not have this run's secret yet, neither of which creates
 * anything: 404, no secret there; and the gateway's own 401, another secret there than the one this
 * run's token matches. A 401 from anything else (a proxy, a login page in front) is no such answer.
 */
const noSecretHere = (r) => r.status === 404
const otherSecretHere = (r) => r.status === 401 && r.route === 'bootstrap'

/** How to delete the one-time secret by hand, and what holds if nobody does. */
const byHand = (gateway, expiresAt) => `delete it with "npx wrangler secret delete ${SECRET} --name ${gateway}"; the gateway refuses its token from ${new Date(expiresAt).toISOString().slice(11, 19)} UTC on in any case`

/**
 * Deletes the one-time secret and checks it is gone. Returns null, or what the operator must do.
 * `atOnce`: a signal is waiting, so through the API, which is some seconds sooner than wrangler.
 */
async function removeSecret(d, gateway, expiresAt, atOnce) {
  try {
    const removed = !atOnce && (await d.wrangler(['secret', 'delete', SECRET, '--name', gateway], { input: 'y\n', label: 'secret delete', quiet: true, ownGroup: true }).then(() => true, () => false))
    // Checked below either way.
    if (!removed) await d.deleteSecret(gateway, SECRET).catch(() => {})
    const left = (await d.listSecrets(gateway)).some((s) => s.name === SECRET)
    // This run cannot tell its own secret from that of another run, which `delete it` would break.
    if (left) return `the secret ${SECRET} is still set on ${gateway}. If another bootstrap of ${gateway} is running, it is that run's: leave it. If not, ${byHand(gateway, expiresAt)}`
    d.log(`bootstrap: secret ${SECRET} deleted from ${gateway}`)
    return null
  } catch (e) {
    return `whether the secret ${SECRET} is gone from ${gateway} could not be checked (${e.message}): look with "npx wrangler secret list --name ${gateway}" and, if it is there, ${byHand(gateway, expiresAt)}`
  }
}

/**
 * Listens for the signals that stop a run, from before there is anything to take back until it is taken back (`end`).
 * The first one sets `signal` and settles `arrived`; the run then winds up by itself. A second one ends the process at
 * once: a person who will not wait. What only looks like a second is let pass: one Ctrl-C arrives twice under npm (from the
 * terminal and from npm), and so can the SIGHUP of a closed terminal (from the kernel and from the shell).
 * `secret`: where the one-time secret may be set by now, for what either says.
 */
function listen(d) {
  const stop = { signal: null, at: 0, secret: null }
  stop.arrived = new Promise((settle) => {
    const heard = (signal) => {
      if (stop.signal) {
        if (signal === 'SIGHUP' || d.now() - stop.at < SAME_PRESS_MS) return
        stop.end()
        stop.tidy?.()
        d.log(`bootstrap: ${signal} again: ended at once.${stop.secret ? ` The secret ${SECRET} may still be set on ${stop.secret.gateway}: ${byHand(stop.secret.gateway, stop.secret.expiresAt)}.` : ''}`)
        d.endBy(signal)
        return
      }
      stop.signal = signal
      stop.at = d.now()
      d.log(`bootstrap: ${signal}: stopping.${stop.secret ? ` The one-time secret is deleted from ${stop.secret.gateway} first, which takes some seconds; a second Ctrl-C ends this at once and leaves it set.` : ''}`)
      settle()
    }
    const handlers = SIGNALS.map((signal) => [signal, () => heard(signal)])
    stop.end = () => handlers.forEach(([signal, f]) => d.signals.off(signal, f))
    handlers.forEach(([signal, f]) => d.signals.on(signal, f))
  })
  return stop
}

/** When the newest version was made that a change of a secret made: the gateway has no other secret than this one. NaN where Cloudflare does not say. */
const secretSetAt = async (d, gateway) => Date.parse((await d.listVersions(gateway)).find((v) => v.annotations?.['workers/triggered_by'] === 'secret')?.metadata?.created_on ?? '')

/**
 * Waits while another run's one-time secret is set on the gateway: that run deletes it when it ends. One that was killed
 * leaves it, and then this waits until its token is refused in any case, WINDOW_MS after it was set.
 */
async function waitForOther(d, gateway, stop) {
  let until = null
  while (!stop.signal && (await d.listSecrets(gateway)).some((s) => s.name === SECRET)) {
    if (until === null || d.now() >= until) {
      const set = await secretSetAt(d, gateway)
      // A date Cloudflare does not say counts as now, once.
      const end = (Number.isFinite(set) ? set : until === null ? d.now() : -Infinity) + WINDOW_MS
      if (d.now() >= end) return d.log(`bootstrap: ${gateway} has a one-time secret that an earlier run left. Its token is refused by now, and this run replaces it.`)
      if (until === null) d.log(`bootstrap: another bootstrap has its one-time secret on ${gateway}: it is still running, or it was killed. Waiting until that secret is gone, at most until ${new Date(end).toISOString().slice(11, 19)} UTC, when its token is refused. If you know that the other run was killed, delete its secret, and this run goes on: npx wrangler secret delete ${SECRET} --name ${gateway}`)
      until = end
    }
    await Promise.race([d.sleep(ASK_AGAIN_MS), stop.arrived])
  }
}

export async function bootstrap({ tenant, stage, url, keyFile, smokeKeyFile }, deps = {}) {
  const d = { ...DEFAULTS, ...deps }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenant ?? '')) throw new Error('--tenant must match [A-Za-z0-9_-]{1,64}')
  // Before anything exists: a path that is taken would make a key undeliverable later.
  if (keyFile) assertAbsent(keyFile, '--key-file')
  if (smokeKeyFile) assertAbsent(smokeKeyFile, '--smoke-key-file')
  const stop = listen(d)
  // ...and so would one that cannot be created: create both now, and write through them later (N-2).
  const files = []
  stop.tidy = () => files.splice(0).forEach((f) => d.keyFiles.close(f.fd, f.path))
  const open = (path, flag) => {
    try {
      const f = { path, fd: d.keyFiles.open(path) }
      files.push(f)
      return f
    } catch (e) {
      throw new Error(`${flag} ${path} cannot be created (${e.code ?? e.message}). Nothing was done.`)
    }
  }
  try {
    const keyOut = keyFile ? open(keyFile, '--key-file') : null
    const smokeOut = smokeKeyFile ? open(smokeKeyFile, '--smoke-key-file') : null
    return await run(d, { tenant, stage, url, keyFile, keyOut, smokeOut }, stop)
  } finally {
    stop.tidy()
    stop.end()
  }
}

/**
 * Writes `key` to the open file `out`, or prints it when there is no file, the write fails, or
 * `out.path` no longer names the file written. Returns true when the key is in the file at that path.
 */
function deliver(d, out, key, what) {
  if (!out) {
    d.print(key)
    return false
  }
  try {
    d.keyFiles.write(out.fd, key + '\n')
  } catch (e) {
    d.log(`bootstrap: writing ${what} to ${out.path} failed (${e.code ?? e.message}), so it is printed below instead. Store it now; it cannot be shown again.`)
    d.print(key)
    return false
  }
  // The file was opened before provisioning; something may have moved or replaced it since. Never
  // say a key is in a path that no longer names the file it went to (review d83-keys-r3, N3-3).
  if (!d.keyFiles.names(out.fd, out.path)) {
    d.log(`bootstrap: ${out.path} was moved, removed or replaced while bootstrap ran, so ${what} is printed below instead. Store it now; it cannot be shown again.`)
    d.print(key)
    return false
  }
  return true
}

async function run(d, { tenant, stage, url, keyFile, keyOut, smokeOut }, stop) {
  const manifest = d.loadManifest(stage)
  const gateway = manifest.workers.find((w) => w.public).name
  const base = url ?? (await d.publicUrl(stage))
  await waitForOther(d, gateway, stop)
  if (stop.signal) throw new Stopped(stop.signal, `stopped by ${stop.signal}. Nothing was done.`)
  const token = d.randomBytes(32).toString('base64url')
  const expiresAt = d.now() + WINDOW_MS
  const secret = JSON.stringify({ tenant, tokenSha256: createHash('sha256').update(token).digest('hex'), expiresAt })

  let result = { status: 0, body: null, error: 'not sent' }
  let asked = 0
  let unanswered = 0
  let absent = 0
  let refused = 0
  let provisioned = false
  let firstInFile = false
  let cutShort = false
  let failure = null
  const problems = []
  try {
    d.log(`bootstrap: setting the one-time secret on ${gateway} (valid 10 minutes)`)
    stop.secret = { gateway, expiresAt }
    // A signal lets this finish: what a put cut off half-way had sent might take effect after the deletion below.
    await d.wrangler(['secret', 'put', SECRET, '--name', gateway], { input: secret, label: 'secret put', quiet: true, ownGroup: true })
    try {
      const deadline = d.now() + TAKE_UP_MS
      while (!stop.signal) {
        asked++
        // This too: its answer may hold the tenant's only key.
        result = await post(d, `${base}/api/v1/bootstrap`, token)
        if (result.status === 0) unanswered++
        else if (noSecretHere(result)) absent++
        else if (otherSecretHere(result)) {
          if (refused++ === 0) d.log(`bootstrap: ${base} answered 401: most likely it still holds an earlier run's one-time secret (a new version can take half a minute or more to reach every location). Asking again for up to ${TAKE_UP_MS / 1000} s.`)
        } else break
        if (d.now() > deadline) break
        await Promise.race([d.sleep(ASK_AGAIN_MS), stop.arrived])
      }
    } catch (e) {
      result = { status: 0, body: null, error: e.message }
    }
    provisioned = result.status === 201 && typeof result.body?.key === 'string'

    // The first key, handed over before anything else can fail or be interrupted.
    if (provisioned) {
      if (!keyOut) d.log(`bootstrap: the first key for ${tenant} (admin only; it cannot sign in to the web app). Keep it until the owner key is printed below; it is then removed.`)
      firstInFile = deliver(d, keyOut, result.body.key, 'the first key')
      if (firstInFile) d.log(`bootstrap: the first key for ${tenant} (admin only) written to ${keyFile} (mode 0600); it is replaced by the owner key next`)
    }
  } catch (e) {
    // Said below, once the secret is gone: with what exists, or with what could not be deleted.
    if (stop.signal) problems.push(e.message)
    else failure = e
  } finally {
    // Whatever happened above, the one-time secret goes (N-2).
    cutShort = stop.signal !== null // a signal during the deletion cuts nothing short
    const secretProblem = await removeSecret(d, gateway, expiresAt, cutShort)
    if (secretProblem) problems.push(secretProblem)
    stop.end() // nothing left to take back: from here a signal ends the run as it ends any program
  }
  if (failure) throw problems.length ? new Error([failure.message, ...problems].join(' Also: '), { cause: failure }) : failure

  if (!provisioned) {
    const refusedHere = noSecretHere(result) || otherSecretHere(result)
    let why
    if (result.status === 409) {
      why = unanswered
        ? `tenant ${tenant} already has keys. An earlier attempt of this run got no answer (${times(unanswered)}) and may have provisioned it; that key never reached this machine.`
        : `tenant ${tenant} already has keys: this run created nothing.`
      why += ' If an earlier run was interrupted, its key is in the --key-file it was given, or was printed to its terminal. bootstrap never creates keys for a tenant that has some; create further keys with an admin key in Settings, Keys. If that file is empty or nobody holds an admin key, there is no way back in viz: use another tenant id (deploy/README.md, "Known risks").'
    } else {
      if (cutShort && (asked === 0 || refusedHere || result.status === 0)) why = `stopped by ${stop.signal} before ${tenant} had a key.`
      else {
        why = `bootstrap failed: ${result.status} ${JSON.stringify(result.body ?? result.error ?? '')}.`
        // The wait ran out: say what was answered meanwhile, and what that can mean.
        if (refusedHere) {
          const counts = [refused && `401 ${times(refused)}`, absent && `404 ${times(absent)}`].filter(Boolean).join(', ')
          why += ` In ${TAKE_UP_MS / 1000} s no answer accepted this run's one-time token (${counts}).`
          why += refused
            ? ` A 401 that lasts is a real mismatch: another bootstrap of ${gateway} replaced this run's secret (run one at a time), ${base} does not lead to ${gateway}, or something in between changes the Authorization header.`
            : ` A 404 that lasts means that ${base} does not lead to ${gateway}, or that another bootstrap of ${gateway}, which ended first, deleted this run's secret (run one at a time).`
        }
      }
      if (asked > 0 && unknownStatus(result.status)) why += ' The request may have provisioned the tenant without its key reaching this machine; a rerun answers 409 if it did.'
      else if (unanswered) why += ` An earlier attempt got no answer (${times(unanswered)}) and may have provisioned the tenant without its key reaching this machine; a rerun answers 409 if it did.`
      else if (asked === 0 || refusedHere) why += ' Nothing was created: run it again.'
    }
    const message = [why, ...problems].join(' Also: ')
    throw stop.signal ? new Stopped(stop.signal, message) : new Error(message)
  }
  if (stop.signal) {
    const kept = `stopped by ${stop.signal} after the first key for ${tenant} was made. Keep it (${firstInFile ? `in ${keyFile}` : 'printed above'}): it is the tenant's only key, and bootstrap run again answers 409. It has the admin scope only: it cannot sign in to the web app, and it makes the key that can (deploy/README.md, "Bootstrap").`
    throw new Stopped(stop.signal, [kept, ...problems].join(' Also: '))
  }

  // D83: the first key has the admin scope only and cannot sign in to the web app. Make the
  // owner key with it, hand it over at once, and remove the first key.
  let ownerInFile = false
  const handOver = async (key) => {
    if (firstInFile) {
      try {
        d.keyFiles.replace(keyFile, key + '\n')
        ownerInFile = true
        d.log(`bootstrap: the owner key for ${tenant} written to ${keyFile} (mode 0600), replacing the first key`)
        return
      } catch (e) {
        // N-8: the owner key exists now; say so, and hand it over here.
        d.log(`bootstrap: the owner key for ${tenant} exists, but writing it to ${keyFile} failed (${e.code ?? e.message}), so it is printed below instead. Store it now; it cannot be shown again. ${keyFile} still holds the first key, which stops working when it is removed next.`)
        d.print(key)
        return
      }
    }
    d.log(`bootstrap: the owner key for ${tenant}, shown once (store it now; it cannot be shown again):`)
    d.print(key)
  }
  const owner = await makeOwnerKey({ base, firstKey: result.body.key, firstKeyId: result.body.keyId, tenant, onOwnerKey: handOver, fetchFn: d.fetchFn, sleep: d.sleep, now: d.now, timeoutMs: d.timeoutMs })
  for (const note of owner.notes) d.log(`bootstrap: ${note}`)
  const isOwner = owner.key !== result.body.key
  if (!isOwner) {
    d.log(`bootstrap: the key to keep is the first key${firstInFile ? `, in ${keyFile}` : ', printed above'} (admin only).`)
  } else {
    const scopes = owner.scopes === null ? 'scopes not confirmed' : `scopes ${owner.scopes.join(', ')}`
    const use = owner.scopes?.includes(SIGN_IN_SCOPE) ? ' It signs in to the web app, where Settings manages the tenant\'s keys.' : ''
    d.log(`bootstrap: the key to keep is the owner key for ${tenant}${ownerInFile ? `, in ${keyFile}` : ', printed above'} (${scopes}).${use}${!firstInFile && owner.removedFirst ? ' The first key printed before it no longer works.' : ''}`)
  }

  if (smokeOut) {
    // A key that can write and read, monitors too: what the deploy's smoke test uses as SMOKE_KEY.
    let res = null
    let body = null
    const deadline = d.now() + 90_000
    for (;;) {
      try {
        res = await d.fetchFn(`${base}/api/v1/control/keys`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'smoke', scopes: ['write', 'read', 'monitors:read'], kind: 'key' }),
          signal: AbortSignal.timeout(d.timeoutMs),
        })
        body = await res.json().catch(() => null)
      } catch (e) {
        res = { status: 0 }
        body = { code: e?.name === 'TimeoutError' ? 'no answer' : (e.cause?.code ?? e.message) }
      }
      // control authenticates through KV, which can lag the key's creation for a few seconds.
      if (res.status !== 401 || d.now() > deadline) break
      await d.sleep(5000)
    }
    if (res.status !== 201 || !body?.secret) {
      problems.push(`creating the smoke key failed: ${res.status} ${body?.code ?? ''}${unknownStatus(res.status) ? '. It may have been created without its secret reaching this machine: delete any key named "smoke" in Settings, Keys and run the smoke key step again' : ''}`)
    } else {
      if (deliver(d, smokeOut, body.secret, 'the key "smoke"')) d.log(`bootstrap: key "smoke" (write, read, monitors:read) written to ${smokeOut.path} (mode 0600)`)
    }
  }
  if (problems.length) throw new Error(`the keys above were handed over, but: ${problems.join('; ')}`)
  return { tenant, keyId: owner.keyId, scopes: owner.scopes, removedFirst: owner.removedFirst, owner: isOwner }
}

const unknownStatus = (status) => status === 0 || status >= 500
const times = (n) => `${n} time${n === 1 ? '' : 's'}`

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Where nobody reads any more (a closed terminal, a pipe that ended), a line that cannot be written is an error that would
  // end the process on the spot, with the secret still set.
  for (const out of [process.stdout, process.stderr]) out.on('error', () => {})
  try {
    const args = parseArgs(process.argv.slice(2), { options: ['tenant', 'stage', 'url', 'key-file', 'smoke-key-file'] })
    checkStage(args.stage)
    await bootstrap({ tenant: args.tenant, stage: args.stage, url: args.url, keyFile: args['key-file'], smokeKeyFile: args['smoke-key-file'] })
  } catch (e) {
    log(`bootstrap: ${e.message}`)
    if (e instanceof Stopped) endBy(e.signal)
    else process.exit(1)
  }
}
