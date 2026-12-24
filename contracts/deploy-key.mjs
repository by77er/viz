// The key a deploy makes to check what it deployed (design/DECISIONS.md D120), and what control makes of it.
//
// The smoke test (deploy/smoke.mjs) draws a key in memory and writes its record to KV with the deploy's own
// Cloudflare credentials: an ordinary `key:<keyId>` record (edge/src/auth.ts `KeyRecord`), so the write path, the query
// service and the ruler take it like any other, plus the field `deploy`, which says that a deploy made it and when it
// ends. Readers of version 1 of the record ignore a field they do not know (contracts/COMPATIBILITY.md §3.1).
//
// control's Tenant object is the authority on its tenant's keys and has never heard of this one. It takes it on
// (`adoptDeployKey`) under the terms below and no others: this one tenant, these scopes whatever the record says,
// until the record's end, and never for more than DEPLOY_KEY_MAX_MS. A record that does not fit is not a deploy's key.
//
// Plain JavaScript with deploy-key.d.mts, so that deploy's Node scripts and the TypeScript Workers share it.

/** The tenant that belongs to the deploy: it holds what smoke tests write, and nothing else. */
export const DEPLOY_TENANT = 'smoke'

/** control lists an adopted key as `service:viz-deploy/<keyId>`, made by `system:viz-deploy`. */
export const DEPLOY_SERVICE = 'viz-deploy'

/** What such a key may do: write and read data, read rules and keep one of its own. In control these open `whoami` only. */
export const DEPLOY_KEY_SCOPES = Object.freeze(['write', 'read', 'monitors:read', 'monitors:write'])

/** How long the smoke test asks for. The record ends by itself then, if the smoke test did not live to delete it. */
export const DEPLOY_KEY_TTL_S = 900

/** The furthest end control accepts: the time above, and room for clocks that disagree. */
export const DEPLOY_KEY_MAX_MS = 3_600_000

/** The version of the `deploy` field. */
export const DEPLOY_KEY_VERSION = 1

const HEX64 = /^[0-9a-f]{64}$/

/**
 * The KV record of a deploy's key. `secretSha256`: lowercase hex SHA-256 of the part of the key after `viz_<keyId>_`.
 * @param {string} secretSha256
 * @param {number} endsAt Unix ms
 */
export const deployKeyRecord = (secretSha256, endsAt) => ({
  tenant: DEPLOY_TENANT,
  secretSha256,
  scopes: [...DEPLOY_KEY_SCOPES],
  disabled: false,
  deploy: { v: DEPLOY_KEY_VERSION, endsAt },
})

/**
 * `{ secretSha256, endsAt }` when `value` (the record as KV holds it: text, or the parsed object) is a deploy's key that
 * is good now, else null: another tenant, a disabled key, no mark, a version this code does not know, an end that has
 * passed or is further away than DEPLOY_KEY_MAX_MS.
 * @param {unknown} value
 * @param {number} now Unix ms
 * @returns {{ secretSha256: string, endsAt: number } | null}
 */
export function deployKeyOf(value, now) {
  let record = value
  if (typeof value === 'string') {
    try {
      record = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (record === null || typeof record !== 'object') return null
  const { tenant, secretSha256, disabled, deploy } = /** @type {Record<string, any>} */ (record)
  if (tenant !== DEPLOY_TENANT || disabled === true || typeof secretSha256 !== 'string' || !HEX64.test(secretSha256)) return null
  if (deploy === null || typeof deploy !== 'object' || deploy.v !== DEPLOY_KEY_VERSION) return null
  const { endsAt } = deploy
  if (!Number.isSafeInteger(endsAt) || endsAt <= now || endsAt > now + DEPLOY_KEY_MAX_MS) return null
  return { secretSha256, endsAt }
}
