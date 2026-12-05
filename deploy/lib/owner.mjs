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
// asked again until the deadline. Every request has its own timeout. Nothing here prints or logs
// a key: the owner key goes to `onOwnerKey` the moment control returns it, before the delete and
// whoami, so an interrupted run still leaves it with the operator (review d83-keys, M-2).

/** The owner's scopes: manage the tenant (admin), and read what the web app shows. */
export const OWNER_SCOPES = Object.freeze(['admin', 'read', 'dashboards:read', 'monitors:read', 'monitors:ack'])
export const OWNER_NAME = 'owner'
/** The name control's `provision` gives the first key (control/src/tenant.ts), which bootstrap's gateway route passes. */
export const FIRST_KEY_NAME = 'first admin key'
/** The scope the web app signs in with (app/src/shell/session.tsx, READ_SCOPE). */
export const SIGN_IN_SCOPE = 'read'
/** How long one request may take before it is given up as unanswered. */
export const REQUEST_TIMEOUT_MS = 15_000

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
/** An answer that says nothing about whether the request took effect: none, or the gateway's or a proxy's 5xx. */
export const unknownOutcome = (status) => status === 0 || status >= 500

/**
 * Makes the owner key from the first key and removes the first key.
 * Returns `{ key, scopes, keyId, removedFirst, notes }`: `key` is the one to hand over (the owner
 * key, or the first key when the owner key could not be made), `scopes` what whoami says it holds
 * (null when whoami did not answer: not confirmed), `notes` what went wrong, in words for the
 * operator (never containing a key).
 */
export async function makeOwnerKey({ base, firstKey, firstKeyId, tenant = null, onOwnerKey = async () => {}, fetchFn = globalThis.fetch, sleep = wait, deadlineMs = 90_000, retryMs = 5_000, timeoutMs = REQUEST_TIMEOUT_MS, now = Date.now }) {
  const notes = []
  const call = async (method, path, key, body) => {
    const deadline = now() + deadlineMs
    for (;;) {
      let res
      let json = null
      try {
        res = await fetchFn(`${base}/api/v1/control${path}`, {
          method,
          headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'viz-bootstrap/1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        })
        try {
          json = await res.json()
        } catch {
          json = null
        }
      } catch (e) {
        // Never throws: a failure here must not lose the first key, which exists only in this process.
        const code = e?.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000} s` : `no answer (${e?.cause?.code ?? e?.message ?? e})`
        return { status: 0, json: { detail: code } }
      }
      if (res.status !== 401 || now() > deadline) return { status: res.status, json }
      await sleep(retryMs)
    }
  }
  const why = (r) => `HTTP ${r.status}${r.json?.code ? ` ${r.json.code}` : ''}${r.json?.detail ? `: ${r.json.detail}` : ''}`

  const created = await call('POST', '/keys', firstKey, { name: OWNER_NAME, scopes: [...OWNER_SCOPES], kind: 'key' })
  if (created.status !== 201 || typeof created.json?.secret !== 'string') {
    const maybe = unknownOutcome(created.status)
      ? ` The request may still have made a key named "${OWNER_NAME}" whose secret nobody received: if the key list shows one, delete it with this key (DELETE /api/v1/control/keys/<id> with {"confirmName": "${OWNER_NAME}"}) and make another.`
      : ''
    notes.push(`the owner key could not be made (${why(created)}); this is the first key, which has the admin scope only and cannot sign in to the web app.${maybe}`)
    return { key: firstKey, scopes: ['admin'], keyId: firstKeyId ?? null, removedFirst: false, notes }
  }
  const owner = created.json.secret
  const ownerId = created.json.key?.id ?? null
  // Handed over before anything else is asked: from here the operator holds a key that can sign in.
  await onOwnerKey(owner)

  let removedFirst = false
  if (firstKeyId) {
    const removed = await call('DELETE', `/keys/${encodeURIComponent(firstKeyId)}`, owner, { confirmName: FIRST_KEY_NAME })
    removedFirst = removed.status === 200
    if (!removedFirst && unknownOutcome(removed.status)) notes.push(`removing the first key ("${FIRST_KEY_NAME}") got no clear answer (${why(removed)}); it may or may not be gone: if Settings, Keys still lists it, delete it there`)
    else if (!removedFirst) notes.push(`the first key ("${FIRST_KEY_NAME}") could not be removed (${why(removed)}); delete it in Settings, Keys`)
  } else {
    notes.push(`the bootstrap answer named no key id, so the first key ("${FIRST_KEY_NAME}") was left; delete it in Settings, Keys`)
  }

  const me = await call('GET', '/whoami', owner)
  const scopes = Array.isArray(me.json?.scopes) ? me.json.scopes.filter((x) => typeof x === 'string') : null
  if (!scopes) notes.push(`whoami did not answer for the owner key (${why(me)}), so its scopes are not confirmed; it was asked for ${OWNER_SCOPES.join(', ')}`)
  else if (!scopes.includes(SIGN_IN_SCOPE)) notes.push(`the owner key lacks the ${SIGN_IN_SCOPE} scope (it has ${scopes.join(', ')}), so it cannot sign in to the web app`)
  if (scopes && tenant && typeof me.json?.tenant === 'string' && me.json.tenant !== tenant) notes.push(`whoami says the owner key belongs to tenant ${me.json.tenant}, not ${tenant}: check --url`)
  return { key: owner, scopes, keyId: ownerId, removedFirst, notes }
}
