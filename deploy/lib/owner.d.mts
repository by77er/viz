// Types of lib/owner.mjs, for the gateway's tests (gateway/test/owner.test.ts), which run it against control's real Tenant.
export declare const OWNER_SCOPES: readonly string[]
export declare const OWNER_NAME: string
export declare const FIRST_KEY_NAME: string
export declare const SIGN_IN_SCOPE: string
export declare function makeOwnerKey(opts: {
  base: string
  firstKey: string
  firstKeyId?: string | null
  fetchFn?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  deadlineMs?: number
  retryMs?: number
  now?: () => number
}): Promise<{ key: string; scopes: string[]; keyId: string | null; removedFirst: boolean; notes: string[] }>
