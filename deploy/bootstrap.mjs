#!/usr/bin/env node
// Creates the first API key of a tenant on a deployed viz, with no long-lived admin secret.
//
//   node deploy/bootstrap.mjs --tenant <id> [--stage S] [--url https://…]
//                             [--key-file <path>] [--smoke-key-file <path>]
//
// 1. Refuses at once if --key-file or --smoke-key-file names anything that exists (a file from
//    an earlier run may hold its key), before anything is created.
// 2. Generates a one-time token here (32 random bytes). Only its SHA-256 leaves this machine
//    as configuration: the Worker secret VIZ_BOOTSTRAP on the gateway holds
//    {tenant, tokenSha256, expiresAt (10 minutes)}, set with `wrangler secret put` reading
//    stdin (never a command line, never a log).
// 3. POST /api/v1/bootstrap with the token as a bearer credential. The gateway calls control's
//    Tenant.provision for the tenant named in the secret, which refuses a tenant that already
//    has a key.
// 4. Hands the first key over at once: written to --key-file (mode 0600), or printed. It has the
//    admin scope only and cannot sign in to the web app, but until the owner key exists it is the
//    tenant's only key, so an interrupted run must not lose it (review d83-keys, M-2).
// 5. Deletes the secret and checks that it is gone (also when provisioning failed).
// 6. With the first key, makes the key the operator keeps: "owner", with admin, read,
//    dashboards:read, monitors:read and monitors:ack (D83; lib/owner.mjs), and hands it over the
//    moment it exists (--key-file is replaced, or it is printed), before removing the first key.
// 7. With --smoke-key-file it also creates a key with the write and read scopes named "smoke"
//    (for SMOKE_KEY) and writes it there; that one is never printed.
// Every request has a timeout. Each key is printed to stdout or written to its file, never to the log.
import { randomBytes, createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { deleteSecret, listSecrets } from './lib/cf.mjs'
import { checkStage, log, parseArgs } from './lib/common.mjs'
import { assertAbsent, replaceKeyFile, writeNewKeyFile } from './lib/keyfile.mjs'
import { wrangler } from './lib/wrangler.mjs'
import { makeOwnerKey, REQUEST_TIMEOUT_MS, SIGN_IN_SCOPE } from './lib/owner.mjs'
import { loadManifest } from './release.mjs'
import { publicUrl } from './smoke.mjs'

const SECRET = 'VIZ_BOOTSTRAP'
const WINDOW_MS = 10 * 60_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** What bootstrap talks to. Tests replace each of them (test/bootstrap.test.mjs). */
export const DEFAULTS = {
  fetchFn: (...a) => globalThis.fetch(...a),
  wrangler,
  listSecrets,
  deleteSecret,
  loadManifest,
  publicUrl,
  log,
  print: (line) => console.log(line),
  sleep,
  now: () => Date.now(),
  randomBytes,
  timeoutMs: REQUEST_TIMEOUT_MS,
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
    return { status: res.status, body }
  } catch (e) {
    return { status: 0, body: null, error: e?.name === 'TimeoutError' ? `no answer in ${d.timeoutMs / 1000} s` : (e.cause?.code ?? e.message) }
  }
}

/** Deletes the one-time secret and checks it is gone. Returns null, or what the operator must do. */
async function removeSecret(d, gateway) {
  try {
    try {
      await d.wrangler(['secret', 'delete', SECRET, '--name', gateway], { input: 'y\n', label: 'secret delete', quiet: true })
    } catch {
      // Fall back to the API; checked below either way.
      await d.deleteSecret(gateway, SECRET).catch(() => {})
    }
    const left = (await d.listSecrets(gateway)).some((s) => s.name === SECRET)
    if (left) return `the secret ${SECRET} is still set on ${gateway}: delete it now with "npx wrangler secret delete ${SECRET} --name ${gateway}"`
    d.log(`bootstrap: secret ${SECRET} deleted from ${gateway}`)
    return null
  } catch (e) {
    return `whether the secret ${SECRET} is gone from ${gateway} could not be checked (${e.message}): check with "npx wrangler secret list --name ${gateway}"`
  }
}

export async function bootstrap({ tenant, stage, url, keyFile, smokeKeyFile }, deps = {}) {
  const d = { ...DEFAULTS, ...deps }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenant ?? '')) throw new Error('--tenant must match [A-Za-z0-9_-]{1,64}')
  // Before anything exists: a path that is taken would make a key undeliverable later.
  if (keyFile) assertAbsent(keyFile, '--key-file')
  if (smokeKeyFile) assertAbsent(smokeKeyFile, '--smoke-key-file')
  const manifest = d.loadManifest(stage)
  const gateway = manifest.workers.find((w) => w.public).name
  const base = url ?? (await d.publicUrl(stage))
  const token = d.randomBytes(32).toString('base64url')
  const secret = JSON.stringify({ tenant, tokenSha256: createHash('sha256').update(token).digest('hex'), expiresAt: d.now() + WINDOW_MS })

  d.log(`bootstrap: setting the one-time secret on ${gateway} (valid 10 minutes)`)
  await d.wrangler(['secret', 'put', SECRET, '--name', gateway], { input: secret, label: 'secret put', quiet: true })
  let result
  let unanswered = 0
  try {
    // The new version (with the secret) takes a moment to reach every location; until then
    // the endpoint is the ordinary 404.
    const deadline = d.now() + 90_000
    for (;;) {
      result = await post(d, `${base}/api/v1/bootstrap`, token)
      if (result.status === 0) unanswered++
      if (result.status !== 404 && result.status !== 0) break
      if (d.now() > deadline) break
      await d.sleep(3000)
    }
  } catch (e) {
    result = { status: 0, body: null, error: e.message }
  }
  const provisioned = result.status === 201 && typeof result.body?.key === 'string'
  const problems = []

  // The first key, handed over before anything else can fail or be interrupted.
  if (provisioned) {
    if (keyFile) {
      writeNewKeyFile(keyFile, result.body.key + '\n')
      d.log(`bootstrap: the first key for ${tenant} (admin only) written to ${keyFile} (mode 0600); it is replaced by the owner key next`)
    } else {
      d.log(`bootstrap: the first key for ${tenant} (admin only; it cannot sign in to the web app). Keep it until the owner key is printed below; it is then removed.`)
      d.print(result.body.key)
    }
  }
  const secretProblem = await removeSecret(d, gateway)
  if (secretProblem) problems.push(secretProblem)

  if (!provisioned) {
    let why
    if (result.status === 409) {
      why = unanswered
        ? `tenant ${tenant} already has keys. An earlier attempt of this run got no answer (${unanswered} time${unanswered === 1 ? '' : 's'}) and may have provisioned it; that key never reached this machine.`
        : `tenant ${tenant} already has keys: this run created nothing.`
      why += ' If an earlier run was interrupted, its key is in the --key-file it was given, or was printed to its terminal. bootstrap never creates keys for a tenant that has some; create further keys with an admin key in Settings, Keys. If nobody holds an admin key, there is no way back in viz (deploy/README.md, "Known risks").'
    } else {
      why = `bootstrap failed: ${result.status} ${JSON.stringify(result.body ?? result.error ?? '')}`
      if (unknownStatus(result.status)) why += '. The request may have provisioned the tenant without its key reaching this machine; a rerun answers 409 if it did.'
    }
    throw new Error([why, ...problems].join('; '))
  }

  // D83: the first key has the admin scope only and cannot sign in to the web app. Make the
  // owner key with it, hand it over at once, and remove the first key.
  const handOver = async (key) => {
    if (keyFile) {
      replaceKeyFile(keyFile, key + '\n')
      d.log(`bootstrap: the owner key for ${tenant} written to ${keyFile} (mode 0600), replacing the first key`)
    } else {
      d.log(`bootstrap: the owner key for ${tenant}, shown once (store it now; it cannot be shown again):`)
      d.print(key)
    }
  }
  const owner = await makeOwnerKey({ base, firstKey: result.body.key, firstKeyId: result.body.keyId, tenant, onOwnerKey: handOver, fetchFn: d.fetchFn, sleep: d.sleep, now: d.now, timeoutMs: d.timeoutMs })
  for (const note of owner.notes) d.log(`bootstrap: ${note}`)
  const isOwner = owner.key !== result.body.key
  if (!isOwner) {
    d.log(`bootstrap: the key to keep is the first key${keyFile ? `, in ${keyFile}` : ', printed above'} (admin only).`)
  } else {
    const scopes = owner.scopes === null ? 'scopes not confirmed' : `scopes ${owner.scopes.join(', ')}`
    const use = owner.scopes?.includes(SIGN_IN_SCOPE) ? ' It signs in to the web app, where Settings manages the tenant\'s keys.' : ''
    d.log(`bootstrap: the key to keep is the owner key for ${tenant}${keyFile ? `, in ${keyFile}` : ', printed above'} (${scopes}).${use}${!keyFile && owner.removedFirst ? ' The first key printed before it no longer works.' : ''}`)
  }

  if (smokeKeyFile) {
    // A key that can write and read: what the deploy's smoke test uses as SMOKE_KEY.
    let res = null
    let body = null
    const deadline = d.now() + 90_000
    for (;;) {
      try {
        res = await d.fetchFn(`${base}/api/v1/control/keys`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'smoke', scopes: ['write', 'read'], kind: 'key' }),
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
      writeNewKeyFile(smokeKeyFile, body.secret + '\n')
      d.log(`bootstrap: key "smoke" (write, read) written to ${smokeKeyFile} (mode 0600)`)
    }
  }
  if (problems.length) throw new Error(`the keys above were handed over, but: ${problems.join('; ')}`)
  return { tenant, keyId: owner.keyId, scopes: owner.scopes, removedFirst: owner.removedFirst, owner: isOwner }
}

const unknownStatus = (status) => status === 0 || status >= 500

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2), { options: ['tenant', 'stage', 'url', 'key-file', 'smoke-key-file'] })
    checkStage(args.stage)
    await bootstrap({ tenant: args.tenant, stage: args.stage, url: args.url, keyFile: args['key-file'], smokeKeyFile: args['smoke-key-file'] })
  } catch (e) {
    log(`bootstrap: ${e.message}`)
    process.exit(1)
  }
}
