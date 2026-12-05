/**
 * control's API keys (control/README.md, "Keys (screen 8)"), as Settings reads and writes them:
 * the list, create, disable and enable, rotate with an overlap, delete with the key's name typed
 * as confirmation. Every route needs the `admin` scope.
 *
 * Through the app's one client (`PromClient.json`): the key in the Authorization header and
 * nowhere else, the page's limit of six requests in flight. A secret control returns (create,
 * rotate) is handed to the caller once and kept nowhere here; `dryRun` is never sent.
 */
import { ControlApiError, PromApiError, type PromClient, type RequestOptions } from './client'

export const KEYS_PATH = '/api/v1/control/keys'
/** The scope every key route needs (control/src/routes.ts). */
export const ADMIN_SCOPE = 'admin'

export interface Actor {
  subject: string
  kind: string
  name: string | null
}
export interface ApiKey {
  id: string
  name: string
  kind: 'key' | 'agent'
  scopes: string[]
  /** `viz_<keyId>`: the public part of the key, what a person recognises it by. */
  prefix: string
  createdAt: number
  createdBy: Actor | null
  expiresAt: number | null
  expired: boolean
  disabled: boolean
  rotatedAt: number | null
  /** Until when the secret before the last rotation still works, or null. */
  previousSecretValidUntil: number | null
  lastUsedAt: number | null
  samples24h: number | null
}
export interface KeyList {
  items: ApiKey[]
  /**
   * Where control's `lastUsedAt` comes from (its `usage`: `{ source, resolution }`), or null when the
   * answer does not say. The source is the data path's report (`Tenant.recordUsage`): use of the
   * control API itself, this page included, is not counted, so a null `lastUsedAt` is "not
   * reported", never "never used" (design review B1).
   */
  usage: { source: string; resolution: string } | null
}
/**
 * Whether control wrote the change to KV for the data path (control's KvState). "refused": KV would never
 * take the record, so control removed it instead and wrote `kv.refused` in the audit log (D88): the key, or
 * its new secret, does not work on the data path, nor here. Null when the answer does not say.
 */
export type KvState = 'published' | 'pending' | 'refused'
const readKv = (v: unknown): KvState | null => (v === 'published' || v === 'pending' || v === 'refused' ? v : null)
export interface Issued {
  key: ApiKey
  /** The whole key, `viz_<keyId>_<secret>`: shown once, never stored. */
  secret: string
  overlapSeconds?: number
  kv?: KvState | null
}
export interface NewKey {
  name: string
  scopes: string[]
  kind: 'key' | 'agent'
  /** Epoch milliseconds, or null for a key that does not expire. */
  expiresAt: number | null
}

const time = (v: unknown): number | null => {
  if (typeof v !== 'string') return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : null
}

/** One key as control's `keyView` writes it, or null when it is not one. */
export function readKey(raw: unknown): ApiKey | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  if (typeof v.id !== 'string' || typeof v.name !== 'string' || !Array.isArray(v.scopes) || typeof v.prefix !== 'string') return null
  const createdAt = time(v.createdAt)
  if (createdAt === null) return null
  const by = v.createdBy && typeof v.createdBy === 'object' ? (v.createdBy as Record<string, unknown>) : null
  return {
    id: v.id,
    name: v.name,
    kind: v.kind === 'agent' ? 'agent' : 'key',
    scopes: v.scopes.filter((s): s is string => typeof s === 'string'),
    prefix: v.prefix,
    createdAt,
    createdBy: by ? { subject: String(by.subject ?? ''), kind: String(by.kind ?? ''), name: typeof by.name === 'string' ? by.name : null } : null,
    expiresAt: time(v.expiresAt),
    expired: v.expired === true,
    disabled: v.disabled === true,
    rotatedAt: time(v.rotatedAt),
    previousSecretValidUntil: time(v.previousSecretValidUntil),
    lastUsedAt: time(v.lastUsedAt),
    samples24h: typeof v.samples24h === 'number' ? v.samples24h : null,
  }
}

/** A refusal as control words it (its problem's `detail` and `fix`), or the transport's. */
function refusal(status: number, statusText: string, body: unknown, retryAfterMs: number | null): PromApiError {
  const p = (body ?? {}) as { code?: unknown; detail?: unknown; fix?: unknown; field?: unknown; error?: unknown }
  if (typeof p.code === 'string' && typeof p.detail === 'string') {
    const e = new ControlApiError(p.code, p.detail, status, typeof p.fix === 'string' ? p.fix : '', retryAfterMs)
    if (typeof p.field === 'string') (e as ControlApiError & { field?: string }).field = p.field
    return e
  }
  // deploy/gateway's own answer when control does not answer (502 unavailable, a Prometheus-style envelope): said from the reader's side.
  if (typeof p.error === 'string') return new PromApiError('unavailable', 'The keys service did not answer.', status, retryAfterMs)
  return new PromApiError('http', `HTTP ${status} ${statusText}`.trim(), status, retryAfterMs)
}

/** The field control named in a 422 (`name`, `scopes`, `expiresAt`, `confirmName`, `overlapSeconds`), if any. */
export const fieldOf = (e: unknown): string | null => (e instanceof ControlApiError ? ((e as ControlApiError & { field?: string }).field ?? null) : null)

async function call(client: PromClient, method: 'GET' | 'POST' | 'DELETE', path: string, body: unknown, ok: number, opts?: RequestOptions): Promise<Record<string, unknown>> {
  const r = await client.json(method, path, body, opts)
  if (r.status !== ok) throw refusal(r.status, r.statusText, r.body, r.retryAfterMs)
  if (!r.body || typeof r.body !== 'object') throw new PromApiError('parse', 'The answer is not JSON', r.status)
  return r.body as Record<string, unknown>
}

/** Every key of the tenant, in control's order (oldest first), following `next` (200 a page). */
export async function listKeys(client: PromClient, opts?: RequestOptions): Promise<KeyList> {
  const items: ApiKey[] = []
  let cursor: string | null = null
  let usage: KeyList['usage'] = null
  for (let page = 0; page < 20; page++) {
    const v = await call(client, 'GET', `${KEYS_PATH}?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, 200, opts)
    if (!Array.isArray(v.items)) throw new PromApiError('parse', 'The answer is not a list of keys', 200)
    for (const raw of v.items) {
      const k = readKey(raw)
      if (!k) throw new PromApiError('parse', 'The answer is not a list of keys', 200)
      items.push(k)
    }
    const u = v.usage as { source?: unknown; resolution?: unknown } | null | undefined
    if (u && typeof u.source === 'string') usage = { source: u.source, resolution: typeof u.resolution === 'string' ? u.resolution : '' }
    cursor = typeof v.next === 'string' ? v.next : null
    if (!cursor) break
  }
  return { items, usage }
}

function issued(v: Record<string, unknown>): Issued {
  const key = readKey(v.key)
  if (!key || typeof v.secret !== 'string' || !/^viz_[A-Za-z0-9]+_[A-Za-z0-9]+$/.test(v.secret)) throw new PromApiError('parse', 'The answer holds no key', 200)
  return { key, secret: v.secret, ...(typeof v.overlapSeconds === 'number' ? { overlapSeconds: v.overlapSeconds } : {}), kv: readKv(v.kv) }
}

export async function createKey(client: PromClient, k: NewKey, opts?: RequestOptions): Promise<Issued> {
  const body = { name: k.name, scopes: k.scopes, kind: k.kind, ...(k.expiresAt === null ? {} : { expiresAt: new Date(k.expiresAt).toISOString() }) }
  return issued(await call(client, 'POST', KEYS_PATH, body, 201, opts))
}

export async function setKeyDisabled(client: PromClient, id: string, disabled: boolean, opts?: RequestOptions): Promise<{ key: ApiKey; kv: KvState | null }> {
  const v = await call(client, 'POST', `${KEYS_PATH}/${encodeURIComponent(id)}/${disabled ? 'disable' : 'enable'}`, {}, 200, opts)
  const key = readKey(v.key)
  if (!key) throw new PromApiError('parse', 'The answer is not a key', 200)
  return { key, kv: readKv(v.kv) }
}

export async function rotateKey(client: PromClient, id: string, overlapSeconds: number, opts?: RequestOptions): Promise<Issued> {
  return issued(await call(client, 'POST', `${KEYS_PATH}/${encodeURIComponent(id)}/rotate`, { overlapSeconds }, 200, opts))
}

/** Deletes a key. `confirmName` is what the person typed; control refuses it unless it is the key's exact name. */
export async function deleteKey(client: PromClient, id: string, confirmName: string, opts?: RequestOptions): Promise<void> {
  await call(client, 'DELETE', `${KEYS_PATH}/${encodeURIComponent(id)}`, { confirmName }, 200, opts)
}

/**
 * Whether a failed write is known not to have happened: control answered and refused it (4xx). A
 * network error, a timeout, the gateway's 502 or any 5xx says nothing about whether control
 * committed it (review d83-keys, m-1): then the list is read again and the page says what is true.
 */
export function refusedForSure(e: unknown): boolean {
  return e instanceof PromApiError && e.status >= 400 && e.status < 500
}
