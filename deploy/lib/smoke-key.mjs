// The key a deploy makes to check what it deployed (contracts/deploy-key.mjs; design/DECISIONS.md D120).
//
// The key exists in this process's memory and nowhere else. What goes to Cloudflare is the SHA-256 of its secret half, as an
// ordinary key record of the tenant `smoke` in the deployment's own KV namespace, with an end 15 minutes away: KV drops it
// then, and control stops taking the key at that moment. The smoke test deletes the record as soon as it is done. If it is
// killed first there is nothing to clean up: the record outlives, for some minutes, a secret that nobody has any more.
//
// Two deploys at once make two keys, and neither knows of the other's.
import { createHash, randomBytes } from 'node:crypto'
import { DEPLOY_KEY_TTL_S, deployKeyRecord } from '../../contracts/deploy-key.mjs'
import { cf, cfList } from './cf.mjs'
import { stagedName } from './common.mjs'

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** `n` letters and digits from the system's random source, each of the 62 as likely as any other. */
export function base62(n, random = randomBytes) {
  let out = ''
  // 248 is the last multiple of 62 a byte holds: a byte above it would make the first eight characters likelier.
  while (out.length < n) for (const b of random(n)) if (b < 248 && out.length < n) out += BASE62[b % 62]
  return out
}

const valuePath = (namespace, key) => `/storage/kv/namespaces/${namespace}/values/${encodeURIComponent(key)}`

/** The three calls to Cloudflare this needs. */
export const KV = {
  /** The id of the namespace with exactly this title, or null. */
  namespace: async (title) => (await cfList('/storage/kv/namespaces')).find((n) => n.title === title)?.id ?? null,
  put: (namespace, key, text, ttlS) => cf('PUT', `${valuePath(namespace, key)}?expiration_ttl=${ttlS}`, text, { text: 'text/plain' }),
  remove: (namespace, key) => cf('DELETE', valuePath(namespace, key), undefined, { okStatuses: [404] }),
}

/** The title of a deployment's KV namespace (deploy/workers.json `resources.kv`). */
export const configNamespace = (plan, stage) => stagedName(plan.resources.kv.CONFIG, stage ?? undefined)

/**
 * Makes the key: `{ key, keyId, endsAt, end }`. `end()` deletes its record, and says in words when it could not (the record
 * then ends by itself). Throws when the record could not be written: there is no key then.
 */
export async function makeSmokeKey(plan, stage, api = KV, now = Date.now()) {
  const title = configNamespace(plan, stage)
  const namespace = await api.namespace(title)
  if (namespace === null) throw new Error(`there is no KV namespace ${title}`)
  // The shape of every viz key (control/src/schema.ts), so whatever takes keys out of logs knows it.
  const keyId = base62(16)
  const secret = base62(40)
  const endsAt = now + DEPLOY_KEY_TTL_S * 1000
  const record = deployKeyRecord(createHash('sha256').update(secret).digest('hex'), endsAt)
  await api.put(namespace, `key:${keyId}`, JSON.stringify(record), DEPLOY_KEY_TTL_S)
  const end = async () => {
    try {
      await api.remove(namespace, `key:${keyId}`)
      return null
    } catch (e) {
      return `its record could not be deleted (${e.message}); it ends by itself at ${new Date(endsAt).toISOString()}`
    }
  }
  return { key: `viz_${keyId}_${secret}`, keyId, endsAt, end }
}
