import { columnsOf, type SchemaSpec } from '../../contracts/schema'

/**
 * The `Tenant` object's storage, versioned (contracts/COMPATIBILITY.md §2).
 *
 * Append a migration to change it; never edit one that has been released. Version 1 is the
 * schema exactly as the pre-versioning code created it (`test/fixtures/storage-v0.json` holds
 * that code's `sqlite_master`), written with IF NOT EXISTS so it also adopts such storage.
 * `test/golden/schema/v<N>.json` pins the result of every version; `test/compat.test.ts`
 * fails if the SQL of a released version changes.
 */
const V1 = `
CREATE TABLE IF NOT EXISTS tenant_meta (tenant TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (tenant, k));
CREATE TABLE IF NOT EXISTS keys (
  tenant TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, scopes TEXT NOT NULL,
  key_id TEXT NOT NULL, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, expires_at INTEGER,
  disabled INTEGER NOT NULL DEFAULT 0, rotated_at INTEGER, last_used_at INTEGER,
  PRIMARY KEY (tenant, id));
CREATE UNIQUE INDEX IF NOT EXISTS keys_name ON keys (tenant, name);
CREATE TABLE IF NOT EXISTS key_secrets (
  tenant TEXT NOT NULL, key_id TEXT NOT NULL, key TEXT NOT NULL, secret_sha256 TEXT NOT NULL, valid_until INTEGER,
  PRIMARY KEY (tenant, key_id));
CREATE TABLE IF NOT EXISTS key_usage (
  tenant TEXT NOT NULL, key TEXT NOT NULL, hour INTEGER NOT NULL, samples INTEGER NOT NULL,
  PRIMARY KEY (tenant, key, hour));
CREATE TABLE IF NOT EXISTS dashboards (
  tenant TEXT NOT NULL, id TEXT NOT NULL, head INTEGER NOT NULL, revision TEXT NOT NULL,
  title TEXT NOT NULL, intent TEXT NOT NULL, tags TEXT NOT NULL, owner TEXT, panel_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL, created_by TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
  deleted_at INTEGER, deleted_by TEXT, purge_at INTEGER,
  PRIMARY KEY (tenant, id));
CREATE TABLE IF NOT EXISTS revisions (
  tenant TEXT NOT NULL, dashboard TEXT NOT NULL, number INTEGER NOT NULL, revision TEXT NOT NULL,
  spec TEXT NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, message TEXT NOT NULL,
  kind TEXT NOT NULL, summary TEXT NOT NULL, proposal TEXT, proposed_by TEXT, reverted_to INTEGER,
  PRIMARY KEY (tenant, dashboard, number));
CREATE TABLE IF NOT EXISTS proposals (
  tenant TEXT NOT NULL, id TEXT NOT NULL, dashboard TEXT NOT NULL, base_revision TEXT NOT NULL, base_number INTEGER NOT NULL,
  message TEXT NOT NULL, changes TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, by TEXT NOT NULL,
  editors TEXT NOT NULL, expires_at INTEGER NOT NULL, resolved_at INTEGER, resolved_by TEXT, reason TEXT,
  applied_number INTEGER, applied_changes TEXT, bytes INTEGER NOT NULL,
  PRIMARY KEY (tenant, id));
CREATE INDEX IF NOT EXISTS proposals_open ON proposals (tenant, status, expires_at);
CREATE TABLE IF NOT EXISTS settings (
  tenant TEXT NOT NULL, section TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL,
  updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
  PRIMARY KEY (tenant, section));
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL, id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL,
  subject TEXT NOT NULL, kind TEXT NOT NULL, name TEXT, action TEXT NOT NULL,
  target_type TEXT NOT NULL, target_id TEXT NOT NULL, before TEXT, after TEXT);
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL, kv_key TEXT NOT NULL, value TEXT, expiration INTEGER,
  created_at INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
`

/**
 * Version 2: a proposal may create a dashboard. Such a proposal is a row of `proposals`
 * with `base_number` 0, `base_revision` '', `changes` '[]', `dashboard` = the new id, and
 * the whole proposed spec in the new nullable column `spec` (NULL on every other row).
 *
 * Additive (`readableFrom: 1`, COMPATIBILITY.md §2.3): release 1 never reads or writes the
 * column, and every path of release 1 that meets such a row fails closed rather than acting
 * on it: list and decline treat it as a proposal with no changes; get, apply and edit answer
 * 404 (no dashboard of that id, or no revision 0 when one has appeared); expiry closes it.
 * An edit by release 1 (possible only once a dashboard of that id exists) rewrites the row
 * as an ordinary proposal with `base_number` ≥ 1, which this code then reads as one: a row
 * is a creation only while `base_number` is 0 AND `spec` is set. README, "Versioned storage".
 */
const V2 = 'ALTER TABLE proposals ADD COLUMN spec TEXT'

/**
 * Version 3: OAuth for agents (contracts/oauth.ts, decision D44). Four new tables; no existing
 * table, column or row changes.
 *
 *   oauth_clients  registrations a person of this tenant has approved (the client id is public)
 *   oauth_grants   what a person approved; `key` is the agent key the grant acts with downstream
 *   oauth_codes    authorization codes, by the SHA-256 of the code; the grant key's secret sealed under it
 *   oauth_tokens   access and refresh tokens, by the SHA-256 of the token; the same secret sealed under each
 *
 * Additive (`readableFrom: 1`, COMPATIBILITY.md §2.3): an older release never reads these tables.
 * Rolled back to one, OAuth stops (it has no token endpoint and no introspection, so the agent
 * surface refuses every OAuth token); each grant's key stays an ordinary agent key that expires
 * with the grant and that a person can see, disable or delete; nothing it acts on is misread.
 */
const V3 = `
CREATE TABLE IF NOT EXISTS oauth_clients (
  tenant TEXT NOT NULL, id TEXT NOT NULL, client_id TEXT NOT NULL, name TEXT NOT NULL, redirect_uris TEXT NOT NULL,
  registered_at INTEGER NOT NULL, bound_at INTEGER NOT NULL, bound_by TEXT NOT NULL, last_used_at INTEGER NOT NULL,
  PRIMARY KEY (tenant, id));
CREATE UNIQUE INDEX IF NOT EXISTS oauth_clients_client_id ON oauth_clients (tenant, client_id);
CREATE TABLE IF NOT EXISTS oauth_grants (
  tenant TEXT NOT NULL, id TEXT NOT NULL, client TEXT NOT NULL, scopes TEXT NOT NULL, resource TEXT NOT NULL, key TEXT,
  created_at INTEGER NOT NULL, created_by TEXT NOT NULL, expires_at INTEGER NOT NULL, last_used_at INTEGER,
  revoked_at INTEGER, revoked_by TEXT, revoke_reason TEXT,
  PRIMARY KEY (tenant, id));
CREATE INDEX IF NOT EXISTS oauth_grants_open ON oauth_grants (tenant, revoked_at, expires_at);
CREATE TABLE IF NOT EXISTS oauth_codes (
  tenant TEXT NOT NULL, hash TEXT NOT NULL, grant_id TEXT NOT NULL, challenge TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER, sealed TEXT NOT NULL,
  PRIMARY KEY (tenant, hash));
CREATE TABLE IF NOT EXISTS oauth_tokens (
  tenant TEXT NOT NULL, hash TEXT NOT NULL, kind TEXT NOT NULL, grant_id TEXT NOT NULL, scopes TEXT NOT NULL,
  issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, rotated_at INTEGER, sealed TEXT NOT NULL,
  PRIMARY KEY (tenant, hash));
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens (tenant, grant_id, kind);
`

/**
 * Version 4: what the queue to KV needs to try each name on its own (src/outbox.ts, D114 d), and what
 * the alarm needs to find its next deadline without reading a table.
 *
 *   outbox.tries      how often in a row KV has refused this name
 *   outbox.retry_at   when the next try is due (Unix ms)
 *   outbox_name       the waiting record of one name
 *   outbox_due        the queue's next deadline
 *   dashboards_purge  the next deleted dashboard to go for good
 *
 * Additive (`readableFrom: 1`, COMPATIBILITY.md §2.3): an older release writes the queue in order of
 * `seq` and reads neither column; the rows it queues have `retry_at` 0, which this code takes as due,
 * and it may queue several rows of one name, of which this code writes the newest and removes the rest.
 */
const V4 = `
ALTER TABLE outbox ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS outbox_name ON outbox (tenant, kv_key);
CREATE INDEX IF NOT EXISTS outbox_due ON outbox (tenant, retry_at);
CREATE INDEX IF NOT EXISTS dashboards_purge ON dashboards (tenant, purge_at) WHERE purge_at IS NOT NULL;
`

/**
 * Version 5: what keeps a tenant's dashboards and proposals within their caps without reading them all
 * (src/kept.ts, D114 e).
 *
 *   dashboards.bytes    the size of its revisions, kept by the two triggers
 *   revisions_stood     when each revision became the current one, and its size, without its spec
 *   proposals_of        the proposals of a dashboard, the open ones by themselves
 *   proposals.proposer  the subject of `by`
 *   proposals_open_by   the open proposals of each proposer, and their size
 *   proposals_closed    the closed ones in the order they were closed, and their size
 *
 * Additive (`readableFrom: 1`, COMPATIBILITY.md §2.3): an older release names the columns it reads and
 * writes, and the triggers and the generated column hold whichever release writes.
 */
const V5 = `
CREATE INDEX IF NOT EXISTS revisions_stood ON revisions (tenant, dashboard, number, at, bytes);
ALTER TABLE dashboards ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
UPDATE dashboards SET bytes = COALESCE((SELECT SUM(r.bytes) FROM revisions r WHERE r.tenant = dashboards.tenant AND r.dashboard = dashboards.id), 0);
CREATE TRIGGER IF NOT EXISTS revisions_added AFTER INSERT ON revisions BEGIN UPDATE dashboards SET bytes = bytes + NEW.bytes WHERE tenant = NEW.tenant AND id = NEW.dashboard; END;
CREATE TRIGGER IF NOT EXISTS revisions_removed AFTER DELETE ON revisions BEGIN UPDATE dashboards SET bytes = bytes - OLD.bytes WHERE tenant = OLD.tenant AND id = OLD.dashboard; END;
CREATE INDEX IF NOT EXISTS proposals_of ON proposals (tenant, dashboard, status);
ALTER TABLE proposals ADD COLUMN proposer TEXT GENERATED ALWAYS AS (json_extract(by, '$.subject')) VIRTUAL;
CREATE INDEX IF NOT EXISTS proposals_open_by ON proposals (tenant, proposer, bytes) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS proposals_closed ON proposals (tenant, resolved_at, id, bytes) WHERE status <> 'open';
`

/**
 * Version 6: each OAuth grant records the wording of the scopes a person approved it under (contracts/oauth.ts
 * `OAUTH_WORDS_VERSION`, decision D107). Every grant from before was approved under wording 1.
 *
 * Additive (`readableFrom: 1`, COMPATIBILITY.md §2.3): an older release never reads the column, and the
 * grants it makes get the default, which is the wording it shows.
 */
const V6 = 'ALTER TABLE oauth_grants ADD COLUMN words_version INTEGER NOT NULL DEFAULT 1'

export const TENANT_SCHEMA: SchemaSpec = {
  component: 'control.Tenant',
  migrations: [
    { version: 1, name: 'the schema as it stood when versioning began', readableFrom: 1, up: (sql) => void sql.exec(V1) },
    {
      version: 2,
      name: 'proposals.spec: proposals that create a dashboard',
      readableFrom: 1,
      up: (sql) => {
        if (!columnsOf(sql, 'proposals').has('spec')) sql.exec(V2)
      },
    },
    { version: 3, name: 'oauth: clients, grants, codes and tokens for agents', readableFrom: 1, up: (sql) => void sql.exec(V3) },
    { version: 4, name: 'outbox: a next try for every name; an index for every deadline', readableFrom: 1, up: (sql) => void sql.exec(V4) },
    { version: 5, name: 'dashboards and proposals: their sizes, kept as they change', readableFrom: 1, up: (sql) => void sql.exec(V5) },
    {
      version: 6,
      name: 'oauth_grants.words_version: the wording a grant was approved under',
      readableFrom: 1,
      up: (sql) => {
        if (!columnsOf(sql, 'oauth_grants').has('words_version')) sql.exec(V6)
      },
    },
  ],
}

/**
 * Versions of everything this component writes that another release reads
 * (contracts/COMPATIBILITY.md §3). Bump one only together with a new fixture in
 * `test/golden/`; `test/golden.test.ts` fails if an encoding changes while its number stays.
 * The KV records are read by edge, shard routing, janitor and query, which do not check a
 * version yet; until they do, these records may only gain optional fields.
 */
export const FORMATS = {
  /** `key:<keyId>` → `{ tenant, secretSha256, scopes, disabled, expiresAt? }` (edge's `KeyRecord`). */
  'kv.key': 1,
  /** `retention:<tenant>`, `limits:<tenant>`: the setting's value as stored. */
  'kv.settings': 1,
  /** `pool:<tenant>` → `{ pool, slots, spread, epoch }` (shard's `PoolMap`). */
  'kv.pool': 1,
  /** The API key a person is given: `viz_<keyId 16>_<secret 40>`, base62. */
  'credential.api-key': 1,
  /** List cursors handed to clients (`next`): base64url of a JSON array. */
  'cursor.list': 1,
  /** A dashboard revision id (`revisionOf`, the ETag): content hash of the canonical spec. */
  'id.revision': 1,
  /** `Tenant.notificationTarget` result (contracts/control.ts), read by the ruler's notifier: `v` 1. */
  'rpc.notification-target': 1,
  /** `Tenant.serviceKey` result (contracts/control.ts), read by the ruler: `v` 1. */
  'rpc.service-key': 1,
  /** OAuth codes, access and refresh tokens handed to clients: `<vzc1|vza1|vzr1>.<tenant>.<43 base62>` (contracts/oauth.ts). */
  'credential.oauth': 1,
  /** A client id from registration: `vzk1.<base64url JSON registration>.<base64url HMAC-SHA-256>` (contracts/oauth.ts). */
  'id.oauth-client': 1,
  /**
   * The authorization request handle a person approves: base64url of `{ v: 1, client_id, redirect_uri, scope, code_challenge, state, resource, client_doc?, words? }`.
   * `client_doc` (D99) is optional and additive: a release from before it ignores the field, and then
   * refuses a client id URL as an unknown client rather than approving it unread. `words` (D107), the wording the
   * person was shown, is optional and additive too: absent, it is 1, and a release from before it records none.
   */
  'oauth.request': 1,
  /** The snapshot of a client metadata document the authorization page read (D99): `vzd1.<base64url JSON ClientDocument>.<base64url HMAC-SHA-256>` (contracts/oauth.ts). */
  'id.oauth-client-document': 1,
  /** The grant key's secret sealed under a credential, as stored: `s1.<base64url(iv ‖ AES-256-GCM ciphertext and tag)>`. */
  'oauth.sealed': 1,
  /** `Tenant.oauthToken`, `oauthRevoke`, `introspectAccessToken` results (contracts/oauth.ts): `v` 1. */
  'rpc.oauth': 1,
  /** `oauth-dead:<tenant>:<SHA-256 hex of the credential>` → `{ v: 1, reason }`, expiring with the credential: the list of dead OAuth credentials (src/deadlist.ts, D70). Written and read by this Worker only; the key's presence is what it says. */
  'kv.oauth-dead': 1,
} as const
