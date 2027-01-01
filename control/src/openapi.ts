/**
 * The OpenAPI 3.1 description of the control API, written by hand next to the handlers.
 * `npm run gen:openapi` writes it to `openapi.json`; `test/openapi.test.ts` fails if that
 * file is out of date, if a route in `routes.ts` is not described here, if something
 * described here is not a route, or if the scopes or path parameters disagree.
 *
 * Only erasable TypeScript, here and in what it imports, so Node runs this file directly.
 */
import { dashboardSchema } from '../../dashboard/src/schema.ts'

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Schema = { [k: string]: Json }

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` })
const str = (description?: string): Schema => (description ? { type: 'string', description } : { type: 'string' })
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: 'null' }] })
const arr = (items: Schema): Schema => ({ type: 'array', items })
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, ...(required.length ? { required } : {}) })
const TRIED: Schema = { type: 'boolean', description: 'True, and then the first field, in the answer to a dry run: nothing was changed. False or left out otherwise.' }
const NOT_CHECKED: Schema = { type: 'integer', description: 'PromQL queries of the change that the query service could not be asked about: there were more than 30, the query service was not reached, or the key may not read. Left out when there are none. Not counted: LogQL and TraceQL, a query that cannot be filled in with the defaults of its variables, and the second use of a fragment. A query that cannot be read is a warning in lint (query-invalid, query-unsupported) and refuses nothing.' }
const time = (description?: string): Schema => ({ type: 'string', format: 'date-time', ...(description ? { description } : {}) })
const dryRun: Schema = { type: 'boolean', description: 'Run everything, report exactly what would happen, change nothing. The answer is that of the change itself, with "dryRun": true first; what it would have made has no id and no secret there.' }

/** What the answer to a change says of its way to the data path. */
const KV: Record<string, Schema> = { dryRun: TRIED, kv: ref('KvState'), note: str('With "kv": "pending": what that means for the next requests, in words.') }

/** An object with these fields and no others: a field the service refuses is not in the document either. */
const only = (properties: Record<string, Schema>, description: string, required: string[] = []): Schema => ({ ...obj(properties, required), additionalProperties: false, description })
const whole = (minimum: number, maximum: number, description?: string): Schema => ({ type: 'integer', minimum, maximum, ...(description ? { description } : {}) })
const DAYS = (of: string): Schema => whole(1, 3650, `Days ${of} are kept; 30 when it is left out.`)
const STORED_ONLY = 'Stored, and applied by nothing yet.'

/** The schema of viz.dashboard/v1 (dashboard/src/schema.ts), its definitions as components called Spec…. */
const specSchemas: Record<string, Schema> = (() => {
  const { $schema: _s, $id: _i, $defs, ...root } = JSON.parse(JSON.stringify(dashboardSchema).replace(/#\/\$defs\//g, '#/components/schemas/Spec')) as { $defs: Record<string, Schema> } & Schema
  return { DashboardSpec: root, ...Object.fromEntries(Object.entries($defs).map(([name, schema]) => [`Spec${name}`, schema])) }
})()
const spec = (description: string): Schema => ({ ...ref('DashboardSpec'), description })
const settingValue: Schema[] = ['GeneralSettings', 'RetentionSettings', 'LimitSettings', 'PoolSettings', 'NotificationSettings'].map(ref)

const schemas: Record<string, Schema> = {
  ...specSchemas,
  GeneralSettings: only({ agentsMayApply: { type: 'boolean', description: 'Whether an agent may apply changes to dashboards; false when it is left out.' }, proposalTtlDays: whole(1, 90, 'Days a proposal stays open; 30 when it is left out.') }, 'The value of the section general.'),
  RetentionSettings: only(
    {
      metric_samples_days: DAYS('metrics'),
      log_days: DAYS('logs'),
      trace_days: DAYS('traces'),
      metric_5m_days: { ...whole(1, 3650), deprecated: true, description: 'Refused, since viz makes no rollups, unless it is what an older release stored.' },
      metric_1h_days: { ...whole(1, 3650), deprecated: true, description: 'As metric_5m_days.' },
    },
    'The value of the section retention.',
  ),
  LimitSettings: only(
    {
      active_series: whole(1, 1_000_000_000, 'Series that may be written to at a time; 1,000,000 when it is left out.'),
      samples_per_second: whole(1, 100_000_000, STORED_ONLY),
      query_max_series: whole(1, 100_000_000, STORED_ONLY),
      query_max_samples: whole(1, 100_000_000_000, STORED_ONLY),
      query_timeout_seconds: whole(1, 600, STORED_ONLY),
      query_max_range_days: whole(1, 3650, STORED_ONLY),
      query_concurrency: whole(1, 1000, STORED_ONLY),
      trace_ingest_bytes_per_second: whole(1024, 10_000_000_000, 'Bytes of spans a second; more is refused with 429. Not limited when it is left out, unless the deployment has a ceiling.'),
      log_ingest_bytes_per_second: whole(1024, 10_000_000_000, 'Bytes of logs a second; as for spans.'),
      trace_query_max_spans: whole(1, 100_000_000, 'Spans one trace query may read. Only lowers the limit of the deployment.'),
      trace_query_max_bytes: whole(1, 1_099_511_627_776, 'Bytes one trace query may read. Only lowers the limit of the deployment.'),
      log_query_max_rows: whole(1, 100_000_000, 'Rows one log query may read. Only lowers the limit of the deployment.'),
      log_query_max_bytes: whole(1, 1_099_511_627_776, 'Bytes one log query may read. Only lowers the limit of the deployment.'),
    },
    'The value of the section limits.',
  ),
  PoolSettings: only({ pool: str('The pool of the tenant alone, tenant/<id> with _ written -, or the shared pool.'), slots: whole(1, 1024), spread: whole(1, 64), epoch: { type: 'integer', description: 'Set by viz. It may be sent as it was read.' } }, 'The value of the section pool.', ['pool', 'slots', 'spread']),
  NotificationSettings: only(
    {
      email: { ...arr(str()), maxItems: 20, description: 'Stored, and sent nothing yet.' },
      webhookUrl: nullable(str('https, and a public host.')),
      webhookFormat: { enum: ['alertmanager', 'json'] },
      sendResolved: { type: 'boolean', description: 'True when it is left out.' },
      webhookSecret: { ...nullable({ type: 'string', maxLength: 512 }), writeOnly: true, description: '16 to 512 characters. Never returned. Null or an empty string removes it; left out, it is kept while webhookUrl stays the same.' },
      webhookSecretSetAt: { description: 'Set by viz: when the secret was set, a number of Unix milliseconds; null when there is none. Whatever is sent here is not used.' },
    },
    'The value of the section notifications.',
  ),
  Problem: {
    ...obj(
      {
        type: str(),
        title: str(),
        status: { type: 'integer' },
        code: str('Stable machine-readable code, e.g. stale-revision, needs-rebase, self-apply, missing-scope.'),
        detail: str('What went wrong, in a sentence.'),
        fix: str('What the caller should do next.'),
      },
      ['type', 'title', 'status', 'code', 'detail', 'fix'],
    ),
    description: 'RFC 9457 problem details. Some codes add fields: stale-revision adds currentRevision, currentNumber, changedUnderneath (null when the base is not a revision of the dashboard), revisionsSince; invalid-dashboard adds errors; needs-rebase adds review; proposal-closed adds proposalStatus and appliedNumber.',
    additionalProperties: true,
  },
  Actor: obj({ subject: str('e.g. key:k_…'), kind: { enum: ['user', 'agent', 'key', 'system'] }, name: nullable(str()) }, ['subject', 'kind', 'name']),
  Identity: obj(
    {
      tenant: str(),
      subject: str(),
      kind: { enum: ['user', 'agent', 'key'] },
      name: nullable(str()),
      scopes: arr(ref('Scope')),
      mayApply: { type: 'boolean', description: 'Whether this caller\'s direct dashboard writes (create, patch, revert, delete, restore, owner, and applying a proposal) take effect, rather than being refused or turned into a proposal. False without dashboards:apply (or admin), and for an agent while the tenant\'s agentsMayApply is false.' },
    },
    ['tenant', 'subject', 'kind', 'scopes', 'mayApply'],
  ),
  Scope: {
    enum: ['admin', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'write', 'read', 'monitors:read', 'monitors:write', 'monitors:ack'],
    description: 'admin and dashboards:* are checked by this API; write and read by ingest and the query service; monitors:* by the ruler. Each service checks its own scopes; any scope reaches GET /whoami here.',
  },
  Key: obj(
    {
      id: nullable(str('Null only where a dry run shows the key it would make.')),
      name: str(),
      kind: { enum: ['key', 'agent'] },
      scopes: arr(ref('Scope')),
      prefix: nullable(str('viz_<keyId>: the public part of the key. The secret is never returned after creation. Null only where a dry run shows a key it would make or rotate.')),
      createdAt: time(),
      createdBy: ref('Actor'),
      expiresAt: nullable(time()),
      expired: { type: 'boolean' },
      disabled: { type: 'boolean' },
      rotatedAt: nullable(time()),
      previousSecretValidUntil: nullable(time('Set while a rotated-out secret is still inside its overlap.')),
      lastUsedAt: nullable(time('Null until the data path reports usage for this key.')),
      samples24h: nullable({ type: 'integer', description: 'Samples written with this key in the last 24 h, to the hour. Null until usage is reported.' }),
    },
    ['id', 'name', 'kind', 'scopes', 'prefix', 'createdAt', 'createdBy', 'disabled', 'lastUsedAt', 'samples24h'],
  ),
  KeyWithSecret: obj(
    {
      key: { ...ref('Key'), description: 'In a dry run nothing was made: the id of a new key and the prefix of a new secret are null.' },
      secret: nullable(str('The full key, viz_<keyId>_<secret>. Shown in this response only; null in a dry run.')),
      shownOnce: { type: 'boolean', description: 'True with a secret, which is never shown again; false in a dry run.' },
      overlapSeconds: { type: 'integer', description: 'Of a rotation: for how long the old secret still works.' },
      ...KV,
    },
    ['key', 'secret'],
  ),
  KvState: { enum: ['published', 'pending', 'refused'], description: 'Whether the change has been written to KV, where the services that take data and answer queries read it. "published": it has, or a newer change to the same key or setting has. "pending": KV has not taken it within 3 s; the change is made, and the write is tried again by itself, after a second and then with growing pauses of at most a minute; until then those services go by what KV had before, so they may refuse a new key now and then, and "note" says so. "refused": a write this call queued breaks one of KV\'s limits (a key over 512 bytes, a value over 25 MiB, an expiration past 2^31 - 1 s) and was set aside; for a key\'s record, the record is removed instead, so the key, or its new secret, does not work on the data path or on this API. Each such write is in the audit log as "kv.refused". A retention change also asks for the tenant\'s maintenance run; that request is sent apart from KV and tried again on its own, and this field does not reflect it.' },
  Dashboard: obj(
    {
      id: str(),
      name: str('The dashboard title.'),
      intent: str('What it answers.'),
      tags: arr(str()),
      owner: nullable(str()),
      panels: { type: 'integer' },
      revision: str('Content hash of the current spec; use it as baseRevision or If-Match.'),
      number: { type: 'integer', description: 'Revision number, counting from 1.' },
      createdAt: time(),
      createdBy: ref('Actor'),
      lastChangedAt: time(),
      lastChangedBy: ref('Actor'),
      state: nullable({ type: 'object', description: 'From thresholds evaluated on data. Null unless the deployment wires the state hook.' }),
      deletedAt: time('Of a deleted one only.'),
      deletedBy: ref('Actor'),
      restorableUntil: time(),
    },
    ['id', 'name', 'intent', 'tags', 'owner', 'panels', 'revision', 'number', 'lastChangedAt', 'lastChangedBy', 'state'],
  ),
  Issue: obj({ path: str('JSON Pointer'), code: str(), message: str(), suggestion: str() }, ['path', 'code', 'message']),
  PatchOp: { type: 'object', description: 'One RFC 6902 operation.', properties: { op: { enum: ['add', 'remove', 'replace', 'move', 'copy', 'test'] }, path: str(), from: str(), value: {} }, required: ['op', 'path'] },
  Change: obj({ name: str('Unique within the proposal; a reviewer accepts changes by name.'), reason: str('Why; shown next to the diff.'), ops: arr(ref('PatchOp')) }, ['name', 'reason', 'ops']),
  WriteResult: obj(
    {
      outcome: { enum: ['applied', 'unchanged'], description: 'Not in the answer to POST /dashboards, which always creates.' },
      dashboard: ref('Dashboard'),
      number: { type: 'integer' },
      revision: str(),
      previousRevision: str(),
      summary: arr(str('One line per change, in words.')),
      lint: arr(ref('Issue')),
      queriesNotChecked: NOT_CHECKED,
      dryRun: TRIED,
      permitted: { type: 'boolean', description: 'False in a dry run of a creation that this caller may not make. Left out otherwise.' },
      revertedTo: { type: 'integer', description: 'Of a revert: the number of the revision whose content is current again.' },
      proposal: { ...ref('Proposal'), description: 'Of an application: the proposal, now closed.' },
      appliedChanges: { ...arr(str()), description: 'Of an application: the names of the changes that were applied. Empty for a proposal of kind create.' },
      skippedChanges: { ...arr(str()), description: 'Of an application: the names of the changes that were left out.' },
    },
    ['summary'],
  ),
  Revision: obj(
    {
      number: { type: 'integer' },
      revision: str(),
      at: time(),
      by: ref('Actor'),
      message: str(),
      kind: { enum: ['create', 'patch', 'revert', 'apply'] },
      summary: arr(str()),
      proposal: nullable(str()),
      proposedBy: nullable(ref('Actor')),
      revertedTo: nullable({ type: 'integer' }),
      bytes: { type: 'integer' },
      current: { type: 'boolean', description: 'Only on GET of one revision: whether it is the current one.' },
      spec: spec('Only on GET of one revision.'),
    },
    ['number', 'revision', 'at', 'by', 'message', 'kind', 'summary'],
  ),
  Proposal: obj(
    {
      id: nullable(str('Null only where a dry run shows the proposal it would store.')),
      kind: { enum: ['patch', 'create'], description: 'patch: named changes to an existing dashboard. create: a whole new dashboard, applied whole; baseRevision is "" and baseNumber 0, changes is empty.' },
      dashboard: str('The dashboard changed, or for kind create the id of the dashboard it creates.'),
      status: { enum: ['open', 'applied', 'declined', 'expired'] },
      message: str(),
      by: ref('Actor'),
      editedBy: arr(ref('Actor')),
      createdAt: time(),
      expiresAt: time(),
      baseRevision: str(),
      baseNumber: { type: 'integer' },
      changes: arr(obj({ name: str(), reason: str(), ops: { anyOf: [arr(ref('PatchOp')), { type: 'integer', description: 'In a list, and once the proposal is closed or applied: how many there are.' }] } }, ['name', 'reason', 'ops'])),
      resolvedAt: nullable(time()),
      resolvedBy: nullable(ref('Actor')),
      declineReason: nullable(str()),
      appliedNumber: nullable({ type: 'integer' }),
      appliedChanges: nullable(arr(str())),
      spec: spec('Kind create, when one proposal is shown: the proposed dashboard.'),
    },
    ['id', 'kind', 'dashboard', 'status', 'message', 'by', 'createdAt', 'expiresAt', 'baseRevision', 'baseNumber', 'changes'],
  ),
  Review: obj(
    {
      kind: { enum: ['create'], description: 'Present for a proposal that creates a dashboard.' },
      current: nullable(obj({ revision: str(), number: { type: 'integer' } })),
      exists: { type: 'boolean', description: 'Kind create: a dashboard (live or deleted) holds the id now, so it cannot be applied.' },
      moved: { type: 'boolean', description: 'The dashboard has changed since the proposal\'s base revision.' },
      needsRebase: { type: 'boolean', description: 'It moved and the changes no longer fit: an op fails, the result is invalid, or a change touches something edited since.' },
      reasons: arr(str()),
      changes: arr(obj({ name: str(), applies: { type: 'boolean' }, error: str(), conflicts: arr(str()), summary: arr(str()) })),
      summary: arr(str('The diff against the CURRENT revision, in words.')),
      result: nullable(obj({ revision: str(), number: { type: 'integer' }, lint: arr(ref('Issue')), queriesNotChecked: NOT_CHECKED })),
      errors: arr(ref('Issue')),
    },
    ['current', 'moved', 'needsRebase', 'summary'],
  ),
  ProposalResult: obj({ outcome: { enum: ['proposed', 'edited', 'unchanged'] }, proposal: ref('Proposal'), review: ref('Review'), dryRun: TRIED }, ['outcome', 'proposal', 'review']),
  Setting: obj(
    {
      section: { enum: ['general', 'retention', 'limits', 'pool', 'notifications'] },
      version: { type: 'integer', description: '0 when never set.' },
      value: { anyOf: [...settingValue, { type: 'null' }], description: 'What was set, in the form of its section. Null when nothing was.' },
      effective: { anyOf: [...settingValue, { type: 'null' }], description: 'What applies: the value, with the default of each field it leaves out, and without the fields named in notApplied. Null for a pool that was not set: the shared one applies.' },
      notApplied: { ...arr(str()), description: 'Fields of the value that are stored and that nothing applies yet. Left out when there are none.' },
      limitCeilingsError: str('Section limits: the ceilings of the deployment cannot be read, for this reason, so effective does not have them.'),
      updatedAt: nullable(time()),
      updatedBy: nullable(ref('Actor')),
      publishedTo: nullable(str('The KV key the data path reads, if any.')),
    },
    ['section', 'version', 'value', 'effective'],
  ),
  OAuthScope: { enum: ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read'], description: 'The scopes an OAuth grant may hold: those the agent surface checks. Never admin, write, monitors:write or monitors:ack.' },
  OAuthGrant: obj(
    {
      id: str(),
      status: { enum: ['live', 'suspended', 'revoked', 'expired'], description: 'suspended: its key is disabled, so the resource refuses its tokens until the key is enabled again.' },
      client: obj({ name: str('The application\'s own name for itself; not verified.'), redirectUris: arr(str()), registeredAt: time(), documentUrl: nullable(str('Where the application publishes its description, for one that is known by a URL.')) }, ['name', 'redirectUris', 'registeredAt']),
      scopes: arr(ref('OAuthScope')),
      resource: str('The audience: the resource its tokens are for (the MCP endpoint).'),
      approvedBy: ref('Actor'),
      createdAt: time(),
      expiresAt: time('The grant ends then, whatever happens.'),
      lastUsedAt: nullable(time('Last code exchange or refresh.')),
      key: nullable(obj({ id: str(), name: str('oauth:<grantId>') }, ['id', 'name'])),
      revokedAt: nullable(time()),
      revokedBy: nullable(ref('Actor')),
      revokeReason: nullable(str('person, client, code-reuse, refresh-reuse, wrong-client, not-exchanged, replaced, idle, approver-gone or expired.')),
      refreshesLastDay: { type: 'integer', description: 'Refresh tokens issued for the grant in the last 24 hours (the code exchange\'s included); 0 once it has ended. About 24 for a client refreshing hourly; up to 8,640 for one rotating as fast as it may, which is how a stock of refresh tokens is collected. The revocation\'s audit entry keeps the last count.' },
    },
    ['id', 'status', 'client', 'scopes', 'resource', 'approvedBy', 'createdAt', 'expiresAt', 'lastUsedAt', 'key', 'revokedAt', 'revokeReason', 'refreshesLastDay'],
  ),
  AuditEntry: obj(
    {
      id: str(),
      at: time(),
      by: ref('Actor'),
      action: str('e.g. key.create, dashboard.patch, proposal.apply, settings.retention'),
      target: obj({ type: str(), id: str() }),
      before: nullable({}),
      after: nullable({}),
    },
    ['id', 'at', 'by', 'action', 'target'],
  ),
}

interface OpDoc {
  summary: string
  description?: string
  scopes: string[]
  /** What it takes in the query, besides a write's `dryRun`: a description, with the values when there is a list of them. */
  query?: Record<string, string | { description: string; enum: string[] }>
  ifMatch?: boolean
  body?: Schema
  ok: [status: number, description: string, schema: Schema]
  /** Its other answers that are not errors. */
  also?: [status: number, description: string, schema: Schema][]
  errors?: number[]
}

const ANY = ['admin', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'write', 'read', 'monitors:read', 'monitors:write', 'monitors:ack']
const ADMIN = ['admin']
const D_READ = ['admin', 'dashboards:read', 'dashboards:write', 'dashboards:apply']
const D_WRITE = ['admin', 'dashboards:write', 'dashboards:apply']
const D_APPLY = ['admin', 'dashboards:apply']
const page = (item: Schema, extra: Record<string, Schema> = {}): Schema => obj({ items: arr(item), next: nullable(str('Opaque cursor for the next page; null on the last.')), ...extra }, ['items', 'next'])
const PAGING = { limit: '1 to 200, default 50.', cursor: 'The "next" of the previous page.' }
const TARGET_TYPES = ['key', 'dashboard', 'proposal', 'setting', 'tenant', 'oauth-grant', 'oauth-client', 'outbox']
const DRY_RUN_QUERY = { description: 'The same as "dryRun" in the body: true reports exactly what would happen and changes nothing. Any other spelling or value is refused with 422.', enum: ['true', 'false'] }

/** An application's other connection, in the answer to an approval (contracts/oauth.ts, `OAuthEarlierConnection`). */
const EARLIER = obj({ grant: str('The id of its grant.'), approvedAt: time(), lastUsedAt: nullable(time('When it last got a token, which an application in use does about once an hour.')) }, ['grant', 'approvedAt', 'lastUsedAt'])

const operations: Record<string, OpDoc> = {
  'GET /whoami': { summary: 'Say who the credential is', description: 'Tenant, subject, kind, name, scopes, and mayApply: whether direct dashboard writes by this caller take effect.', scopes: ANY, ok: [200, 'The caller', ref('Identity')] },

  'GET /keys': { summary: 'List API keys', description: 'Never includes a secret. lastUsedAt and samples24h are null until the data path reports usage.', scopes: ADMIN, query: PAGING, ok: [200, 'Keys, oldest first', page(ref('Key'), { usage: { anyOf: [obj({ source: str(), resolution: str() }), { type: 'null' }], description: 'Where lastUsedAt and samples24h come from. Null while nothing has reported use for any key: null in both then says nothing about whether a key is used.' } })] },
  'POST /keys': {
    summary: 'Create an API key',
    description: 'The full key is in this response and nowhere else, ever. Only the SHA-256 of its secret is stored.',
    scopes: ADMIN,
    body: obj({ name: str(), scopes: arr(ref('Scope')), kind: { enum: ['key', 'agent'], description: 'agent: changes made with this key are shown as made by an agent, and it cannot apply its own proposals.' }, expiresAt: time('When the key stops working: at least 5 minutes from now, and at most 3650 days (about 10 years) from now and no later than a week before 2038-01-19T03:14:07Z, the last time KV can give a record. Leave it out for a key that does not expire. A later time is refused (422).'), dryRun }, ['name', 'scopes']),
    ok: [201, 'Created', ref('KeyWithSecret')],
    errors: [409, 422],
  },
  'GET /keys/{key}': { summary: 'Read one API key', scopes: ADMIN, ok: [200, 'The key', obj({ key: ref('Key') })], errors: [404] },
  'POST /keys/{key}/disable': { summary: 'Disable a key', description: 'Takes effect on this API at once; in the services that take data and answer queries within 60 s. Refused (409 last-admin-key) for the tenant\'s last standing admin key (enabled, admin, no expiry), or, when it has none, its last usable admin key (another enabled admin key must last at least another hour).', scopes: ADMIN, body: obj({ dryRun }), ok: [200, 'Disabled', obj({ key: ref('Key'), ...KV })], errors: [404, 409] },
  'POST /keys/{key}/enable': { summary: 'Enable a key', scopes: ADMIN, body: obj({ dryRun }), ok: [200, 'Enabled', obj({ key: ref('Key'), ...KV })], errors: [404] },
  'POST /keys/{key}/rotate': {
    summary: 'Rotate a key\'s secret',
    description: 'Returns a new full key once. The old secret stays valid for overlapSeconds (0, the default, ends it now). Refused (409 key-expired) for an expired key. For the tenant\'s last standing admin key (enabled, admin, no expiry), or, when it has none, its last usable admin key (another enabled admin key must last at least another hour), the overlap must be at least 3600 (409 last-admin-key, with field overlapSeconds). A rotation keeps the key\'s expiry.',
    scopes: ADMIN,
    body: obj({ overlapSeconds: { type: 'integer', description: '0, or 60 to 604800; at least 3600 for the key the last-admin rule protects.' }, dryRun }),
    ok: [200, 'Rotated', ref('KeyWithSecret')],
    errors: [404, 409, 422],
  },
  'DELETE /keys/{key}': {
    summary: 'Delete a key',
    description: 'Needs the key\'s exact name repeated as confirmation, in the body or as ?confirmName=. Refused (409 last-admin-key) for the tenant\'s last standing admin key (enabled, admin, no expiry), or, when it has none, its last usable admin key (another enabled admin key must last at least another hour), as disable is.',
    scopes: ADMIN,
    query: { confirmName: 'The key\'s exact name.' },
    body: obj({ confirmName: str(), dryRun }),
    ok: [200, 'Deleted', obj({ deleted: str(), ...KV })],
    errors: [404, 409, 422],
  },

  'GET /dashboards': {
    summary: 'List or search dashboards',
    scopes: D_READ,
    query: { q: 'Matches name, id, intent, owner and tags.', tag: 'Exact tag.', owner: 'Exact owner.', deleted: { description: 'true: only deleted dashboards that can still be restored.', enum: ['true', 'false'] }, ...PAGING },
    ok: [200, 'Dashboards, by id', page(ref('Dashboard'), { total: { type: 'integer' } })],
  },
  'POST /dashboards': {
    summary: 'Create a dashboard',
    description: 'The spec is validated and linted. Validation errors refuse the write; lint warnings are returned. Writing needs the right to apply; a dry run needs only dashboards:write.',
    scopes: D_WRITE,
    body: obj({ spec: ref('DashboardSpec'), owner: str(), message: str(), dryRun }, ['spec']),
    ok: [201, 'Created', ref('WriteResult')],
    errors: [403, 409, 413, 422],
  },
  'GET /dashboards/{dashboard}': {
    summary: 'Read a dashboard',
    description: 'The ETag is the revision.',
    scopes: D_READ,
    query: { view: { description: 'spec is the default.', enum: ['spec', 'outline', 'resolved'] }, revision: 'A revision number; default the current one.', 'var.{name}': 'With view=resolved: a value for variable {name}; repeat for several.' },
    ok: [200, 'The dashboard', obj({ dashboard: ref('Dashboard'), number: { type: 'integer' }, revision: str(), current: { type: 'boolean' }, view: { enum: ['spec', 'outline', 'resolved'] }, spec: spec('With view=spec.'), outline: { type: 'object', additionalProperties: true, description: 'With view=outline: title, intent, variables, and the panels in short.' }, resolved: { type: 'object', additionalProperties: true, description: 'With view=resolved: fragments expanded and variables filled in, as the app draws it.' } })],
    errors: [404],
  },
  'PATCH /dashboards/{dashboard}': {
    summary: 'Patch a dashboard, or propose the patch',
    description: 'RFC 6902 ops against baseRevision (or If-Match). A stale base is 409 stale-revision with the current revision and what changed underneath. A caller who may not apply directly (no dashboards:apply, or an agent while agentsMayApply is false), or who sends "propose": true, gets a proposal instead: 202.',
    scopes: D_WRITE,
    ifMatch: true,
    body: obj({ ops: arr(ref('PatchOp')), baseRevision: str(), message: str(), propose: { type: 'boolean' }, dryRun }, ['ops']),
    ok: [200, 'Applied, or unchanged', ref('WriteResult')],
    also: [[202, 'It became a proposal', ref('ProposalResult')]],
    errors: [404, 409, 413, 422, 428],
  },
  'DELETE /dashboards/{dashboard}': { summary: 'Delete a dashboard', description: 'It can be restored for 30 days, or for less in a tenant that deletes more than 2,000 or 64 MiB of dashboards.', scopes: D_APPLY, ifMatch: true, body: obj({ baseRevision: str(), dryRun }), ok: [200, 'Deleted', obj({ deleted: str(), restorableUntil: time(), dryRun: TRIED })], errors: [403, 404, 409] },
  'POST /dashboards/{dashboard}/restore': { summary: 'Restore a deleted dashboard', scopes: D_APPLY, body: obj({ dryRun }), ok: [200, 'Restored', obj({ dashboard: ref('Dashboard'), dryRun: TRIED })], errors: [403, 404, 409] },
  'PUT /dashboards/{dashboard}/owner': { summary: 'Set a dashboard\'s owner', scopes: D_APPLY, body: obj({ owner: nullable(str()), dryRun }, ['owner']), ok: [200, 'Set (or unchanged)', obj({ outcome: { enum: ['applied', 'unchanged'] }, dashboard: ref('Dashboard'), dryRun: TRIED })], errors: [403, 404, 409] },
  'GET /dashboards/{dashboard}/revisions': { summary: 'List a dashboard\'s revisions', scopes: D_READ, query: PAGING, ok: [200, 'Revisions, newest first', page(ref('Revision'), { current: { type: 'integer' } })], errors: [404] },
  'GET /dashboards/{dashboard}/revisions/{number}': { summary: 'Read one revision, with its spec', scopes: D_READ, ok: [200, 'The revision', ref('Revision')], errors: [404] },
  'POST /dashboards/{dashboard}/revisions/{number}/revert': {
    summary: 'Revert to a revision',
    description: 'Creates a new revision whose content is that of {number}; history is never rewritten.',
    scopes: D_APPLY,
    ifMatch: true,
    body: obj({ baseRevision: str(), message: str(), dryRun }),
    ok: [200, 'Reverted (or unchanged)', ref('WriteResult')],
    errors: [403, 404, 409, 422, 428],
  },
  'POST /dashboards/{dashboard}/proposals': {
    summary: 'Propose a change',
    description: 'Named changes, each a group of ops with a reason, against baseRevision. Nothing changes until it is applied.',
    scopes: D_WRITE,
    ifMatch: true,
    body: obj({ message: str(), baseRevision: str(), changes: arr(ref('Change')), ops: arr(ref('PatchOp')), reason: str(), dryRun }, ['message']),
    ok: [202, 'Stored', ref('ProposalResult')],
    errors: [404, 409, 413, 422, 428],
  },

  'GET /proposals': { summary: 'List proposals', scopes: D_READ, query: { status: { description: 'open is the default.', enum: ['open', 'applied', 'declined', 'expired', 'all'] }, dashboard: 'Only this dashboard (or, for kind create, the id it would create).', ...PAGING }, ok: [200, 'Proposals, newest first', page(ref('Proposal'))] },
  'POST /proposals': {
    summary: 'Propose a new dashboard',
    description: 'A whole viz.dashboard/v1 spec for a person to review and apply. It is validated (422 invalid-dashboard with each error) and its id must be free (409 dashboard-exists or dashboard-deleted). Nothing is created until it is applied, which needs the right to create dashboards directly (see whoami mayApply). The same caller sending the same spec again while its proposal is open gets that proposal back: 200, outcome "unchanged", nothing written.',
    scopes: D_WRITE,
    body: obj({ spec: ref('DashboardSpec'), message: str('Why, for the reviewer.'), dryRun }, ['spec', 'message']),
    ok: [202, 'Stored', ref('ProposalResult')],
    also: [[200, 'Unchanged: this caller has the same proposal open already', ref('ProposalResult')]],
    errors: [409, 413, 422],
  },
  'GET /proposals/{proposal}': {
    summary: 'Read one proposal, reviewed against the current revision',
    description: 'For an open proposal, "review" is recomputed against the dashboard as it is now.',
    scopes: D_READ,
    ok: [200, 'The proposal', obj({ proposal: ref('Proposal'), review: nullable(ref('Review')), dashboard: ref('Dashboard') }, ['proposal', 'review'])],
    errors: [404],
  },
  'PUT /proposals/{proposal}': {
    summary: 'Edit an open proposal',
    description: 'Replaces its changes with ones that apply to the current revision, which also rebases it; for a proposal of kind create, replaces its spec (same id). The proposer, or anyone who may apply.',
    scopes: D_WRITE,
    body: obj({ message: str(), changes: arr(ref('Change')), ops: arr(ref('PatchOp')), reason: str(), spec: spec('Kind create only: the whole new spec.'), dryRun }),
    ok: [200, 'Edited', ref('ProposalResult')],
    errors: [403, 404, 409, 422],
  },
  'POST /proposals/{proposal}/apply': {
    summary: 'Apply a proposal, whole or in part',
    description: 'Creates a normal revision attributed to the caller, with the proposer recorded. "changes" selects a subset by name. Refused with 409 needs-rebase when the dashboard moved and the changes no longer fit, and with 403 for an agent unless agentsMayApply is true: self-apply for a proposal it wrote or edited, agents-may-not-apply for any other. A proposal of kind create is applied whole (no "changes", no base revision) and makes revision 1 of the new dashboard; 409 dashboard-exists when the id was taken meanwhile. An agent is refused with 403 agents-may-not-apply for its own too. Applying twice is 409 proposal-closed, with appliedNumber.',
    scopes: D_APPLY,
    ifMatch: true,
    body: obj({ changes: arr(str()), message: str(), baseRevision: str('The revision the reviewer looked at; refused if it is no longer current.'), dryRun }),
    ok: [200, 'Applied', ref('WriteResult')],
    errors: [403, 404, 409, 422],
  },
  'POST /proposals/{proposal}/decline': { summary: 'Decline a proposal', description: 'With a reason. The proposer may withdraw their own.', scopes: D_WRITE, body: obj({ reason: str(), dryRun }, ['reason']), ok: [200, 'Declined', obj({ outcome: { enum: ['declined'] }, proposal: ref('Proposal'), dryRun: TRIED })], errors: [403, 404, 409, 422] },

  'GET /settings': { summary: 'Read all settings sections', scopes: ADMIN, ok: [200, 'Sections', obj({ items: arr(ref('Setting')) })] },
  'GET /settings/{section}': { summary: 'Read one settings section', scopes: ADMIN, ok: [200, 'The section', ref('Setting')], errors: [404] },
  'PUT /settings/{section}': {
    summary: 'Replace a settings section',
    description: 'Read the section, change "value", send it back: the value alone, or the whole document as it was read. general: {agentsMayApply, proposalTtlDays}. The value replaces the stored one, and a field left out returns to its default. retention: {metric_samples_days, log_days, trace_days}, each 30 days unless it is set; any change that shortens what is kept needs confirmShorter, including a field left out whose default is shorter. metric_5m_days and metric_1h_days are refused, since viz makes no rollups; one that was stored before is taken as it is stored, and dropped when it is left out. limits: {active_series, samples_per_second, query_max_series, query_max_samples, query_timeout_seconds, query_max_range_days, query_concurrency, trace_ingest_bytes_per_second, log_ingest_bytes_per_second, trace_query_max_spans, trace_query_max_bytes, log_query_max_rows, log_query_max_bytes}; samples_per_second and the five that start with query_ are stored, and nothing applies them yet (notApplied names them, effective leaves them out); the two ingest rates (bytes a second of span or log batches, at least 1024, refused with 429 past them) are not limited when left out, unless the deployment has a ceiling for them, which then applies (edge caps every tenant at it where it reads the rate, and it is stored); the four trace and log query limits only lower the deployment limits. pool: {pool, slots, spread}; the pool is the dedicated pool of the tenant, tenant/<id> with _ written -, or the shared pool, and must be one the data path accepts (no _, at most 120 characters, not ending in /traces or /logs); only a first map or a larger spread is accepted, and the epoch goes up with it (it may be sent as it was read, no other). notifications: {email, webhookUrl, webhookFormat (alertmanager|json), sendResolved, webhookSecret (write-only: never returned; null removes it; left out it is kept while webhookUrl is unchanged)}; the response shows webhookSecretSetAt instead of the secret (viz sets it; another value than the current one is not used, which the answer says under "ignored"). The ruler notifier sends to webhookUrl as its receiver viz:default ; email is stored, not acted on.',
    scopes: ADMIN,
    body: obj(
      {
        value: { anyOf: [...settingValue, { type: 'null' }], description: 'What to store, in the form of the section. Null is taken only where nothing was ever set, which is how such a section reads.' },
        version: { type: 'integer', description: 'If sent, the write is refused unless this is the current version.' },
        confirmShorter: { type: 'boolean' },
        dryRun,
        ...Object.fromEntries(['section', 'effective', 'notApplied', 'updatedAt', 'updatedBy', 'publishedTo', 'limitCeilingsError'].map((k) => [k, { description: 'Set by viz: as it was read, or left out.' }])),
      },
      ['value'],
    ),
    ok: [
      200,
      'Applied (or unchanged)',
      {
        allOf: [
          ref('Setting'),
          obj({ outcome: str(), ...KV, ignored: { ...arr(obj({ field: str(), reason: str() }, ['field', 'reason'])), description: 'Fields of the value that viz sets and that were sent as something else than they are. They were not used.' } }),
        ],
      },
    ],
    errors: [404, 409, 422],
  },

  'GET /audit': {
    summary: 'Query the audit log',
    description: 'Every mutation, once: who, when, what, before and after. Also each KV write set aside because it breaks a KV limit (action kv.refused, by system, target outbox <seq>, with the limit). Append-only; there is no route that changes it.',
    scopes: ADMIN,
    query: { action: 'Exact action.', targetType: { description: 'What the entry is about.', enum: TARGET_TYPES }, targetId: 'Exact id. The id of a dashboard also finds the entries of the proposals for it.', subject: 'Exact subject.', kind: { description: 'Who did it.', enum: ['user', 'agent', 'key', 'system'] }, since: 'RFC 3339, inclusive.', until: 'RFC 3339, exclusive.', ...PAGING },
    ok: [200, 'Entries, newest first', page(ref('AuditEntry'))],
  },
  'GET /audit/{entry}': { summary: 'Read one audit entry', scopes: ADMIN, ok: [200, 'The entry', ref('AuditEntry')], errors: [404] },

  'POST /oauth/approve': {
    summary: 'Approve an application\'s OAuth request (the consent step)',
    description:
      'An application (an MCP client) opens /oauth/authorize in a browser, and a person approves there, on a page that sends this request for them. Without a browser: asked by any other client, /oauth/authorize answers plain text that says what the application asks for and a "request" handle to approve here. It takes a key of kind "key" holding admin (an agent key is refused with 403 approver-not-a-person). The grant holds the scopes asked for (or the subset in "scopes") that the approving key itself holds; admin counts for the dashboards scopes. The answer\'s "redirect" is the application\'s callback with the code, state and iss: open it in the browser that started the connection, within codeExpiresAt. dryRun: true shows exactly what would be granted and issues no code. A request is approved once: approving it again before the application used the code ends the first grant and makes another; after that it is 409 already-approved. An application that signs in again keeps the grant it had: "earlier" lists its other connections that the same key approved, and "ends" takes the ones to end with this approval. Bounds per tenant: 50 clients, 50 live grants, 20 approvals an hour (429), and a key per grant counts against the key cap.',
    scopes: ADMIN,
    body: obj({ request: str('The handle from /oauth/authorize.'), scopes: arr(ref('OAuthScope')), ends: arr(str('A "grant" out of "earlier" in the answer to a dry run.')), dryRun }, ['request']),
    ok: [
      201,
      'Approved. The redirect is shown in this response only; null in a dry run.',
      obj(
        { outcome: str(), grant: ref('OAuthGrant'), withheld: arr(ref('OAuthScope')), earlier: arr(EARLIER), ended: arr(EARLIER), agentsMayApply: { type: 'boolean', description: 'Whether the tenant lets applications change dashboards by themselves now. False: dashboards:apply is granted and does nothing until the setting is on.' }, returnsTo: obj({ host: str(), uri: str() }), publishedOn: nullable(obj({ host: str(), uri: str('The client id URL its metadata document was read at.'), readAt: time() })), warnings: arr(str()), redirect: nullable(str('The callback with code, state and iss.')), codeExpiresAt: time(), shownOnce: { type: 'boolean' }, ...KV },
        ['outcome', 'grant', 'withheld', 'earlier', 'ended', 'agentsMayApply', 'returnsTo', 'publishedOn', 'warnings', 'redirect'],
      ),
    ],
    errors: [403, 409, 422, 429],
  },
  'GET /oauth/grants': { summary: 'List OAuth grants', description: 'What applications may act on this tenant, with which scopes, approved by whom. No credential is ever returned.', scopes: ADMIN, query: { status: { description: 'live is the default, and includes suspended ones.', enum: ['live', 'all'] }, ...PAGING }, ok: [200, 'Grants, oldest first', page(ref('OAuthGrant'))] },
  'GET /oauth/grants/{grant}': { summary: 'Read one OAuth grant', scopes: ADMIN, ok: [200, 'The grant', obj({ grant: ref('OAuthGrant') }, ['grant'])], errors: [404] },
  'POST /oauth/grants/{grant}/revoke': {
    summary: 'Revoke an OAuth grant',
    description: 'Ends it now: its tokens and code are deleted and its key removed (from KV too). The resource refuses its tokens from the next request. Revoking an ended grant changes nothing (outcome "unchanged").',
    scopes: ADMIN,
    body: obj({ dryRun }),
    ok: [200, 'Revoked, or unchanged', obj({ outcome: str(), grant: ref('OAuthGrant'), ...KV }, ['outcome', 'grant'])],
    errors: [404],
  },
}

/** The group of an operation, by the first part of its path. A path that is in none fails the build of the document. */
const TAGS: Record<string, { name: string; description: string }> = {
  whoami: { name: 'keys', description: 'API keys, and who the credential is' },
  keys: { name: 'keys', description: 'API keys, and who the credential is' },
  dashboards: { name: 'dashboards', description: 'Dashboards and their revisions' },
  proposals: { name: 'proposals', description: 'Changes that wait for a person' },
  settings: { name: 'settings', description: 'What the tenant has chosen' },
  audit: { name: 'audit', description: 'Who changed what, and when' },
  oauth: { name: 'connections', description: 'Applications that a person has let in over OAuth' },
}
const tagOf = (path: string): string => {
  const tag = TAGS[path.split('/')[1]!]
  if (!tag) throw new Error(`no group for ${path}`)
  return tag.name
}

const problem = (description: string): Json => ({ description, content: { 'application/problem+json': { schema: ref('Problem') } } })
const ERRORS: Record<number, string> = {
  400: 'Malformed request (bad JSON, cursor, limit, time, If-Match), a query parameter the operation does not take, a value it cannot have or one sent twice that has one value, or a tenant was named in the request',
  401: 'Missing, unknown, disabled or expired credential',
  403: 'The credential lacks the scope, or the action is not allowed for this identity',
  404: 'No such resource in the caller\'s tenant',
  409: 'Conflict: stale revision or version, needs rebase, closed proposal, or a limit reached',
  413: 'Too large: the request body (1 MiB), a dashboard or a proposal',
  415: 'The body is not sent as application/json',
  422: 'Not valid: the body, the dashboard, the setting, or the way a dry run is asked for',
  428: 'baseRevision or If-Match is required',
  429: 'Too many approvals in the last hour; retry after Retry-After seconds',
  500: 'Something went wrong in viz (code internal), or the deployment is misconfigured. Nothing was changed',
  503: 'The tenant is held by a newer release during a deployment or rollback (code schema-too-new); nothing was changed. Retry after Retry-After seconds',
}

export function buildOpenApi(): Json {
  const paths: Record<string, Record<string, Json>> = {}
  for (const [key, doc] of Object.entries(operations)) {
    const [method, path] = key.split(' ') as [string, string]
    const parameters: Json[] = []
    for (const m of path.matchAll(/\{([a-z]+)\}/g)) parameters.push({ name: m[1]!, in: 'path', required: true, schema: { type: 'string' } })
    for (const [name, p] of Object.entries({ ...doc.query, ...(method === 'GET' ? {} : { dryRun: DRY_RUN_QUERY }) })) {
      const { description, ...values } = typeof p === 'string' ? { description: p } : p
      parameters.push({ name, in: 'query', required: false, description, schema: { type: 'string', ...values } })
    }
    if (doc.ifMatch) parameters.push({ name: 'If-Match', in: 'header', required: false, description: 'The revision (ETag) this write is based on; an alternative to baseRevision.', schema: { type: 'string' } })
    const responses: Record<string, Json> = { [String(doc.ok[0])]: { description: doc.ok[1], content: { 'application/json': { schema: doc.ok[2] } } } }
    for (const [status, description, schema] of doc.also ?? []) responses[String(status)] = { description, content: { 'application/json': { schema } } }
    for (const status of [...new Set([400, 401, 403, 500, 503, ...(method === 'GET' ? [] : [413, 415, 422]), ...(doc.errors ?? [])])].sort()) responses[String(status)] = problem(ERRORS[status]!)
    ;(paths[`/api/v1/control${path}`] ??= {})[method.toLowerCase()] = {
      operationId: key.replace(/[^A-Za-z0-9]+/g, '_').replace(/_$/, ''),
      summary: doc.summary,
      tags: [tagOf(path)],
      ...(doc.description ? { description: doc.description } : {}),
      security: [{ apiKey: doc.scopes }],
      'x-scopes': doc.scopes,
      ...(parameters.length ? { parameters } : {}),
      ...(doc.body ? { requestBody: { required: (doc.body.required as Json[] | undefined)?.length ? true : false, content: { 'application/json': { schema: doc.body } } } } : {}),
      responses,
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'viz tenant control plane',
      version: '1.0.0',
      description:
        'Keys, dashboards and their revisions, proposed changes, settings and the audit log of one tenant. The tenant is always the one the credential belongs to: no path, query or body takes a tenant, and a request that names one is refused. Errors are problem details with a "code" and a "fix". Every write accepts "dryRun": true in the body or ?dryRun=true in the query, and refuses any other spelling of it. Lists page with an opaque "next" cursor.',
    },
    servers: [{ url: 'https://viz.bitcru.sh' }],
    tags: [...new Map(Object.values(TAGS).map((t) => [t.name, t])).values()],
    paths,
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Authorization: Bearer viz_<keyId>_<secret>. The scopes listed per operation are alternatives: any one is enough.' } },
      schemas,
    },
  }
}
