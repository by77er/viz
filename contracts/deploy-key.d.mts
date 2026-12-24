export declare const DEPLOY_TENANT: 'smoke'
export declare const DEPLOY_SERVICE: 'viz-deploy'
export declare const DEPLOY_KEY_SCOPES: readonly ['write', 'read', 'monitors:read', 'monitors:write']
export declare const DEPLOY_KEY_TTL_S: number
export declare const DEPLOY_KEY_MAX_MS: number
export declare const DEPLOY_KEY_VERSION: 1
/** What control's Tenant object is given of a deploy's key, and checks again itself. */
export interface DeployKey {
  /** Lowercase hex SHA-256 of the secret part of the key. */
  secretSha256: string
  /** When the key ends (Unix ms). */
  endsAt: number
}
/** The KV record of a deploy's key: edge's `KeyRecord` and the mark. */
export interface DeployKeyRecord {
  tenant: 'smoke'
  secretSha256: string
  scopes: string[]
  disabled: false
  deploy: { v: 1; endsAt: number }
}
export declare function deployKeyRecord(secretSha256: string, endsAt: number): DeployKeyRecord
export declare function deployKeyOf(value: unknown, now: number): DeployKey | null
