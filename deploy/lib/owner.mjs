// The owner key (D83): the key bootstrap hands the operator can sign in to the web app.
//
// control's `Tenant.provision` makes a tenant's first key with the `admin` scope only, and the
// gateway's bootstrap route reports exactly that. The web app signs in only with a key that has
// `read` (the query API checks it literally; `admin` is not `read`), so that key cannot open the
// app (spikes/s16-app-stage, finding S16-1). Neither the gateway nor `provision` is changed here:
// the gateway's code is part of the serving fingerprint the stage vouched for
// (deploy/records/app-stage-evidence.json). Instead, with the first key, bootstrap makes the key
// the operator keeps, then removes the first one, which nobody has seen:
//
//   1. POST /api/v1/control/keys  {name: "owner", scopes: OWNER_SCOPES, kind: "key"}  (first key)
//   2. DELETE /api/v1/control/keys/<first key's id>  {confirmName: "first admin key"}  (owner key)
//   3. GET /api/v1/control/whoami  (owner key): the scopes as the API holds them
//
// control authenticates through KV, which can lag a key's creation by a few seconds: a 401 is
// asked again until the deadline. Nothing here prints or logs a key.

/** The owner's scopes: manage the tenant (admin), and read what the web app shows. */
export const OWNER_SCOPES = Object.freeze(['admin', 'read', 'dashboards:read', 'monitors:read', 'monitors:ack'])
export const OWNER_NAME = 'owner'
/** The name control's `provision` gives the first key (control/src/tenant.ts), which bootstrap's gateway route passes. */
export const FIRST_KEY_NAME = 'first admin key'
/** The scope the web app signs in with (app/src/shell/session.tsx, READ_SCOPE). */
export const SIGN_IN_SCOPE = 'read'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Makes the owner key from the first key and removes the first key.
 * Returns `{ key, scopes, keyId, removedFirst, notes }`: `key` is the one to hand over (the owner
 * key, or the first key when the owner key could not be made), `scopes` what whoami says it holds,
 * `notes` what went wrong, in words for the operator (never containing a key).
 */
export async function makeOwnerKey({ base, firstKey, firstKeyId, fetchFn = globalThis.fetch, sleep = wait, deadlineMs = 90_000, retryMs = 5_000, now = Date.now }) {
  const notes = []
  const call = async (method, path, key, body) => {
    const deadline = now() + deadlineMs
    for (;;) {
      let res
      try {
        res = await fetchFn(`${base}/api/v1/control${path}`, {
          method,
          headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'viz-bootstrap/1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch (e) {
        // Never throws: a failure here must not lose the first key, which exists only in this process.
        return { status: 0, json: { detail: `no answer (${e?.cause?.code ?? e?.message ?? e})` } }
      }
      let json = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      if (res.status !== 401 || now() > deadline) return { status: res.status, json }
      await sleep(retryMs)
    }
  }
  const why = (r) => `HTTP ${r.status}${r.json?.code ? ` ${r.json.code}` : ''}${r.json?.detail ? `: ${r.json.detail}` : ''}`

  const created = await call('POST', '/keys', firstKey, { name: OWNER_NAME, scopes: [...OWNER_SCOPES], kind: 'key' })
  if (created.status !== 201 || typeof created.json?.secret !== 'string') {
    notes.push(`the owner key could not be made (${why(created)}); this is the first key, which has the admin scope only and cannot sign in to the web app`)
    return { key: firstKey, scopes: ['admin'], keyId: firstKeyId, removedFirst: false, notes }
  }
  const owner = created.json.secret
  const ownerId = created.json.key?.id ?? null

  let removedFirst = false
  if (firstKeyId) {
    const removed = await call('DELETE', `/keys/${encodeURIComponent(firstKeyId)}`, owner, { confirmName: FIRST_KEY_NAME })
    removedFirst = removed.status === 200
    if (!removedFirst) notes.push(`the first key ("${FIRST_KEY_NAME}", never shown) could not be removed (${why(removed)}); delete it in Settings, Keys`)
  } else {
    notes.push(`the bootstrap answer named no key id, so the first key ("${FIRST_KEY_NAME}", never shown) was left; delete it in Settings, Keys`)
  }

  const me = await call('GET', '/whoami', owner)
  const scopes = Array.isArray(me.json?.scopes) ? me.json.scopes : null
  if (!scopes) notes.push(`whoami did not answer for the owner key (${why(me)}); its scopes were asked as ${OWNER_SCOPES.join(', ')}`)
  else if (!scopes.includes(SIGN_IN_SCOPE)) notes.push(`the owner key lacks the ${SIGN_IN_SCOPE} scope (it has ${scopes.join(', ')}), so it cannot sign in to the web app`)
  return { key: owner, scopes: scopes ?? [...OWNER_SCOPES], keyId: ownerId, removedFirst, notes }
}
