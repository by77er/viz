// Mutation check: break one behaviour at a time, run the suite, expect it to FAIL, restore.
//   node scripts/mutants.mjs [substring of a mutant's name]
//   MUTANT_TESTS='test/keys.test.ts' MUTANT_TIMEOUT_S=120 node scripts/mutants.mjs D88
// Each mutant runs with a module cache of its own (AGENTS.md: a shared cache can serve the previous
// mutant's code). A run that outlives MUTANT_TIMEOUT_S (default 900) is "killed (timeout)": the
// mutant made the suite hang, as mutation tools count it (review d83-keys-r4). A suite that crashes
// without a result is still "NO RESULT" and counts as not killed.
// A mutant is [name, [[file, from, to], ...]]; every replacement must apply or the mutant counts as not killed.
//
// It edits the sources in place (here and in ../contracts), so run it from control/ in a COPY
// of the repository outside any git work tree (AGENTS.md: a mutant caught in a commit ships).
// The copy needs control/ (with node_modules), contracts/, edge/src, shard/src, ruler/src,
// mcp/src and dashboard/{src,examples,schema,package.json}, and janitor/src, compact/src and
// flush/src (test/settings.test.ts reads retention with the janitor's own parser). It refuses to
// run in a work tree.
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

try {
  execSync('git rev-parse --is-inside-work-tree', { stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see the header of this file).')
  process.exit(2)
} catch {
  // Not a work tree (or no git): a copy. Go on.
}

const INVOKE_TENANT_CHECK = "if (this.tenant === '' || id.tenant !== this.tenant) throw new Problem(401, 'unauthenticated', 'The credential is not usable.', 'Use a key of a provisioned tenant.')"
const FROM_QUERY = [
  ['src/index.ts', "    if (url.searchParams.has('tenant')) throw tenantNotAccepted('query string')\n", ''],
  ['src/index.ts', 'env.TENANT.get(env.TENANT.idFromName(identity.tenant))', "env.TENANT.get(env.TENANT.idFromName(url.searchParams.get('tenant') ?? identity.tenant))"],
]

const mutants = [
  // ---- the ten the task names ----
  ['tenant taken from a request parameter (?tenant=)', FROM_QUERY],
  ['tenant taken from a request parameter, and the Tenant object trusting what it is told', [
    ...FROM_QUERY,
    ['src/index.ts', 'await rpc.invoke(identity, match.route.op as OpName, input)', "await rpc.invoke({ ...identity, tenant: url.searchParams.get('tenant') ?? identity.tenant }, match.route.op as OpName, input)"],
    ['src/tenant.ts', INVOKE_TENANT_CHECK, ''],
    // (Since the review of D44 the object checks every identity's key; trusting what it is told is now this.)
    ['src/tenant.ts', '      const live = await this.resolveKey(id.tenant, id.keyId)\n', "      const live = { subject: id.subject, kind: id.kind as 'key', name: id.name ?? '', scopes: id.scopes }\n"],
  ]],
  ['secret stored in clear', [['src/ops-keys.ts', 't.tenant, keyId, id, sha256Hex(secret))', 't.tenant, keyId, id, secret)']]],
  ['list returning the stored secret material', [['src/ops-keys.ts', '    prefix: `viz_${row.key_id}`,', "    prefix: `viz_${row.key_id}`,\n    secretSha256: t.one<{ s: string }>('SELECT secret_sha256 AS s FROM key_secrets WHERE tenant = ? AND key_id = ?', t.tenant, row.key_id)?.s ?? null,"]]],
  ['base-revision check skipped on patch', [['src/ops-dashboards.ts',
    "  if (base !== dash.revision) throw staleProblem(t, dash, base)\n  const before = specAt(t, dash.id, dash.head)\n  const r = applyPatch(before, ops, { baseRevision: base })",
    "  const before = specAt(t, dash.id, dash.head)\n  const r = applyPatch(before, ops, { baseRevision: dash.revision })"]]],
  ['apply without the apply scope', [['src/routes.ts', "'proposals.apply', D_APPLY)", "'proposals.apply', D_WRITE)"]]],
  ['agent self-apply allowed', [['src/ops-proposals.ts', "if (c.id.kind === 'agent' && own && !general(t).agentsMayApply) {", 'if (false) {']]],
  ['proposal applied against a moved dashboard without the rebase check', [['src/ops-proposals.ts', 'if (ev.needsRebase) {', 'if (false) {']]],
  ['mutation not atomic with its audit row: a failure part-way, then a retry, leaves a change with no entry', [
    ['src/tenant.ts', 'const result = this.ctx.storage.transactionSync(() => {\n        const audits', 'const result = (() => {\n        const audits'],
    ['src/tenant.ts', "        return r\n      })\n      return { result, committed: true, queued }", "        return r\n      })()\n      return { result, committed: true, queued }"],
  ]],
  ['KV written before the transaction commits', [['src/tenant.ts',
    "    this.run('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)'",
    "    if (value !== null) void this.kv.put(kvKey, JSON.stringify(value)).catch(() => {})\n    this.run('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)'"]]],
  ['soft-deleted dashboard still listed', [['src/ops-dashboards.ts', "'deleted_at IS NOT NULL' : 'deleted_at IS NULL'", "'deleted_at IS NOT NULL' : '1 = 1'"]]],
  // ---- further ones ----
  ['dry run commits', [['src/tenant.ts', '        if (c.dryRun) throw new Rollback(r)\n', '']]],
  ['a mutation without an audit row (owner change), structural guard removed', [
    ['src/tenant.ts', "        if (written !== 1) throw new Error(`${written} audit rows for one mutation`)\n", ''],
    ['src/ops-dashboards.ts', "  t.audit(c.actor, c.now, 'dashboard.owner', 'dashboard', dash.id, { owner: dash.owner }, { owner })\n", ''],
  ]],
  ['disabled key still accepted by the Tenant object', [['src/tenant.ts', 'WHERE s.tenant = ? AND s.key_id = ? AND k.disabled = 0', 'WHERE s.tenant = ? AND s.key_id = ?']]],
  ['disabled key published to KV as enabled', [['src/ops-keys.ts', 'scopes: JSON.parse(row.scopes) as string[], disabled: row.disabled === 1 }', 'scopes: JSON.parse(row.scopes) as string[], disabled: false }']]],
  ['old secret kept in KV after a rotation without overlap', [['src/ops-keys.ts', "t.all<{ key_id: string }>('SELECT key_id FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)) t.publish(`key:${s.key_id}`, null, c.now)\n    t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)\n    bumpRevocation", "[] as { key_id: string }[]) t.publish(`key:${s.key_id}`, null, c.now)\n    t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)\n    bumpRevocation"]]],
  ['revocation generation not bumped on disable', [['src/ops-keys.ts', '    if (disabled) bumpRevocation(t, c.now)\n', '']]],
  ['key deleted without its name as confirmation', [['src/ops-keys.ts', 'if (confirm !== row.name) {', 'if (false) {']]],
  ['last admin key may be disabled or deleted', [['src/ops-keys.ts', "  if (standingAdmin(row) && otherStandingAdmins(t, row) === 0) return 'standing'\n", '  return null\n']]],
  ['usage accepted for another tenant', [['src/tenant.ts', "if (this.tenant === '' || tenant !== this.tenant) return { accepted: 0, unknown: batch.length }", '']]],
  ['rebase check ignores edits made underneath (only failing ops count)', [['src/ops-proposals.ts', 'const conflicts = [...new Set(underneath.filter((u) => mine.some((m) => overlaps(m, u.prefix))).map((u) => u.path))]', 'const conflicts: string[] = []']]],
  ['expired proposal can still be applied', [['src/ops-proposals.ts', "(row.status === 'open' && row.expires_at <= now ? 'expired' : row.status)", '(now > 0 ? row.status : row.status)']]],
  ['partial apply applies every change', [['src/ops-proposals.ts', 'chosen = all.filter((ch) => (b.changes as string[]).includes(ch.name))', 'chosen = all']]],
  ['proposer not recorded on the applied revision', [['src/ops-proposals.ts', "{ kind: 'apply', message, proposal: row.id, proposedBy: by }", "{ kind: 'apply', message, proposal: row.id }"]]],
  ['an agent with the apply scope may write directly', [['src/ops-dashboards.ts', "return c.id.kind !== 'agent' || general(t).agentsMayApply", 'return true']]],
  ['If-Match ignored', [['src/ops-dashboards.ts', 'const fromHeader = c.input.ifMatch', 'const fromHeader = undefined as string | undefined']]],
  ['revision cap not enforced', [['src/ops-dashboards.ts', 'if (number > t.caps.maxRevisionsPerDashboard) {', 'if (false) {']]],
  ['tenant byte cap not enforced', [['src/ops-dashboards.ts', 'if (used + adding > t.caps.maxTenantBytes) {', 'if (false) {']]],
  ['pool epoch not bumped when spread grows', [['src/ops-settings.ts', 'epoch: spread === before.spread ? before.epoch : before.epoch + 1', 'epoch: before.epoch']]],
  ['pool slot-count change not refused', [['src/ops-settings.ts', "  if (slots !== before.slots) throw unsupported('the number of slots')\n", '']]],
  ['shortening retention needs no confirmation', [['src/ops-settings.ts', 'if (shorter.length && !confirmShorter) {', 'if (false) {']]],
  ['a statement that does not name the tenant', [['src/ops-audit.ts', "FROM audit WHERE tenant = ? AND id = ?`, t.tenant, c.input.params.entry!)", "FROM audit WHERE id = ?`, c.input.params.entry!)"]]],
  ['alarm left set when there is nothing to do', [['src/tenant.ts', ': this.ctx.storage.deleteAlarm()', ': Promise.resolve()']]],
  ['CORS answers any origin', [['src/index.ts', 'if (!origin || !allowed.includes(origin)) return', 'if (!origin) return']]],
  ['a route without documentation', [['src/openapi.ts', "  'GET /audit/{entry}': { summary: 'One audit entry', scopes: ADMIN, ok: [200, 'The entry', ref('AuditEntry')], errors: [404] },\n", '']]],
  // ---- versioned storage and formats (contracts/COMPATIBILITY.md); the runner is shared, so its mutants run here ----
  ['versioned: runner: storage a newer release wrote is opened although it is not readable (refusal removed)', [['../contracts/schema.ts', '    if (row.compat > known) {', '    if (false) {']]],
  ['versioned: runner: newer storage that IS readable is refused (compat ignored)', [['../contracts/schema.ts', '    if (row.compat > known) {', '    if (row.version > known) {']]],
  ['versioned: runner: opening newer, readable storage lowers its version', [['../contracts/schema.ts', "    // Newer, but declared readable by this code: open it as it is. Never lower the version.\n    return { status: 'ok', component: spec.component, version: row.version, compat: row.compat, known, migrated: [], adopted: false }\n", '']]],
  ['versioned: runner: migrations not in one transaction (a failing step leaves half a migration)', [
    ['../contracts/schema.ts', '  storage.transactionSync(() => {\n    sql.exec(\n      `CREATE TABLE IF NOT EXISTS ${SCHEMA_TABLE}', '  ;(() => {\n    sql.exec(\n      `CREATE TABLE IF NOT EXISTS ${SCHEMA_TABLE}'],
    ['../contracts/schema.ts', '      now,\n    )\n  })\n  return {', '      now,\n    )\n  })()\n  return {'],
  ]],
  ['versioned: runner: the new version is not recorded (every open migrates again)', [['../contracts/schema.ts', '      spec.component,\n      known,\n      compat,', '      spec.component,\n      Math.max(1, from),\n      compat,']]],
  ['versioned: Tenant serves storage a newer release wrote (its refusal ignored)', [['src/tenant.ts', '  refusal(): SchemaTooNew | null {\n    return refusalOf(this.schema)', '  refusal(): SchemaTooNew | null {\n    return null']]],
  ['versioned: a refusing Tenant lets its alarm lapse (the newer release would lose its deadlines)', [['src/tenant.ts', '      await this.ctx.storage.setAlarm(Date.now() + refused.retryAfterMs)\n      return\n    }\n    if (this.tenant', '      return\n    }\n    if (this.tenant']]],
  ['versioned: a released migration edited in place (version 1 no longer creates the append-only trigger)', [['src/schema.ts', "CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;\n", '']]],
  ['versioned: the KV key record edge reads changes shape without a format version', [['src/ops-keys.ts', 'const record = { tenant: t.tenant, secretSha256: s.secret_sha256,', 'const record = { v: 1, tenant: t.tenant, secretSha256: s.secret_sha256,']]],
  ['versioned: the list cursor encoding changes without a format version', [['src/util.ts', "return btoa(JSON.stringify(position)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')", "return btoa(JSON.stringify(position)).replace(/\\+/g, '-').replace(/\\//g, '_')"]]],
  // ---- scopes for other services, whoami, proposals that create a dashboard, schema version 2 ----
  ['creation: an agent may apply a proposal that creates a dashboard', [['src/ops-proposals.ts', "  if (!mayApply(t, c)) {\n    throw new Problem(403, 'agents-may-not-apply', 'An agent may not apply a proposal that creates", "  if (false) {\n    throw new Problem(403, 'agents-may-not-apply', 'An agent may not apply a proposal that creates"]]],
  ['creation: the proposed spec is not validated', [['src/ops-proposals.ts', 'return proposeCreation(t, c, mustValidate(b.spec), message)', 'return proposeCreation(t, c, b.spec as Dashboard, message)']]],
  ['creation: the stored spec is not validated again when applied', [['src/ops-proposals.ts', 'const spec = mustValidate(JSON.parse(row.spec))', 'const spec = JSON.parse(row.spec) as Dashboard']]],
  ['creation: a retry stores a second proposal (idempotency removed)', [['src/ops-proposals.ts', 'if (same && isCreation(same)) throw new NoChange(', 'if (false) throw new NoChange(']]],
  ['creation: an id held by a live dashboard is not checked', [['src/ops-dashboards.ts', "  if (holder === 'live') {", '  if (false) {']]],
  ['creation: a row an older release rewrote into a change is still read as a creation', [['src/ops-proposals.ts', '=> row.base_number === 0 && row.spec !== null', '=> row.spec !== null']]],
  ['creation: purging a dashboard deletes an open proposal to create one under its id', [['src/ops-dashboards.ts', " AND NOT (base_number = 0 AND spec IS NOT NULL AND status = 'open')\"", '"']]],
  ['scopes: control cannot issue the ruler\'s scopes', [['src/routes.ts', ", 'monitors:read', 'monitors:write', 'monitors:ack'] as const", '] as const']]],
  ['scopes: a monitors scope opens the dashboards API', [['src/routes.ts', "const D_READ: readonly Scope[] = ['admin', 'dashboards:read', 'dashboards:write', 'dashboards:apply']", "const D_READ: readonly Scope[] = ['admin', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read']"]]],
  ['whoami: mayApply ignores the tenant setting (agents with the scope always may)', [['src/tenant.ts', 'mayApply: mayApply(t, c) } })', "mayApply: c.id.scopes.includes('dashboards:apply') || c.id.scopes.includes('admin') } })"]]],
  ['versioned: migration 2 declared forward-only (readableFrom 2)', [['src/schema.ts', "      readableFrom: 1,\n      up: (sql) => {\n        if (!columnsOf", "      readableFrom: 2,\n      up: (sql) => {\n        if (!columnsOf"]]],
  ['versioned: released migration 2 edited in place (the column is not added)', [['src/schema.ts', "if (!columnsOf(sql, 'proposals').has('spec')) sql.exec(V2)", 'void columnsOf']]],
  ['health: /healthz is not served (or needs a credential)', [['src/index.ts', "      if (pathname === '/healthz') return health(req, env)\n", '']]],
  // 59–65: the service surface (contracts/control.ts) and the notification settings it serves.
  ['service: notificationTarget answers for any tenant (the tenant check dropped)', [['src/tenant.ts', "    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }\n    return notificationTarget(this)", "    if (this.tenant === '') return { v: 1, status: 'not_provisioned' }\n    return notificationTarget(this)"]]],
  ['service: serviceKey issues for any tenant (the tenant check dropped)', [['src/tenant.ts', "    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }\n    if (!Object.hasOwn(SERVICE_KEYS, service))", "    if (this.tenant === '') return { v: 1, status: 'not_provisioned' }\n    if (!Object.hasOwn(SERVICE_KEYS, service))"]]],
  ['service: the webhook secret is stored in the settings value (so reads and the audit log carry it)', [['src/ops-settings.ts', 'return { value: { email: email as string[], webhookUrl, webhookFormat: format, sendResolved: o.sendResolved !== false, webhookSecretSetAt: setAt }, secret }', 'return { value: { email: email as string[], webhookUrl, webhookFormat: format, sendResolved: o.sendResolved !== false, webhookSecretSetAt: setAt, ...(typeof secret === \'string\' ? { webhookSecret: secret } : {}) } as NotificationsValue, secret }']]],
  ['service: a webhook secret follows the webhook to a new URL', [['src/ops-settings.ts', '} else if (webhookUrl !== null && webhookUrl === before.webhookUrl && before.webhookSecretSetAt !== null) {', '} else if (webhookUrl !== null && before.webhookSecretSetAt !== null) {']]],
  ['service: a service key a person disabled is replaced (access the tenant withdrew comes back)', [['src/ops-keys.ts', "  if (row && row.disabled === 1) return { v: 1, status: 'disabled', name }\n", '']]],
  ['service: a rotation keeps the previous secret live', [['src/ops-keys.ts', "  t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)\n  bumpRevocation(t, now)\n  const { keyId, secret } = mint()", "  bumpRevocation(t, now)\n  const { keyId, secret } = mint()"]]],
  ['service: a person may create a key under the reserved service: prefix', [['src/ops-keys.ts', '  if (name.startsWith(SERVICE_KEY_PREFIX)) {', '  if (name.startsWith(SERVICE_KEY_PREFIX) && false) {']]],
  // 66–90: OAuth for agents (D44, contracts/oauth.ts)
  ['oauth: a grant holds scopes its approver\'s key does not', [['src/ops-oauth.ts', 'const granted = wanted.filter((s) => mine.has(s))', 'const granted = wanted']]],
  ['oauth: admin stands for every grantable scope', [['src/oauth.ts', '  if (out.has(\'admin\')) for (const s of ADMIN_IMPLIES) out.add(s)', '  if (out.has(\'admin\')) for (const s of OAUTH_SCOPES) out.add(s)']]],
  ['oauth: an agent key may approve', [['src/ops-oauth.ts', "  if (c.id.kind === 'agent') throw new Problem(403, 'approver-not-a-person',", "  if (false) throw new Problem(403, 'approver-not-a-person',"]]],
  ['oauth: approving needs only dashboards:write, not admin', [['src/routes.ts', "r('POST', '/oauth/approve', 'oauth.approve', ADMIN)", "r('POST', '/oauth/approve', 'oauth.approve', D_WRITE)"]]],
  ['oauth: the PKCE verifier is not checked at the token endpoint', [['src/ops-oauth.ts', '    if (!pkceMatches(req.code_verifier!, row.challenge))', '    if (false)']]],
  ['oauth: plain PKCE (or none) accepted at /oauth/authorize', [['src/oauth-http.ts', "  if (q.get('code_challenge_method') !== 'S256') return back(", "  if (false) return back("]]],
  ['oauth: a used code is accepted again', [['src/ops-oauth.ts', '    if (row.used_at !== null) {\n      // A code used twice', '    if (false) {\n      // A code used twice']]],
  ['oauth: code reuse refused but what it issued not revoked', [['src/ops-oauth.ts', "      if (g) revokeGrant(t, g, SYSTEM, now, 'code-reuse')\n", '']]],
  ['oauth: refresh tokens not rotated (a used one stays valid)', [['src/ops-oauth.ts', "    t.run('UPDATE oauth_tokens SET rotated_at = ? WHERE tenant = ? AND hash = ?', now, t.tenant, hash)\n", '']]],
  ['oauth: refresh token reuse refused but the grant not revoked', [['src/ops-oauth.ts', "      if (g) revokeGrant(t, g, SYSTEM, now, 'refresh-reuse')\n", '']]],
  ['oauth: redirect URI matched as a prefix at /oauth/authorize (open redirect)', [['src/oauth-http.ts', '!redirectUriMatches(reg.uris, redirectUri)) {', '!reg.uris.some((u) => redirectUri.startsWith(u))) {']]],
  ['oauth: redirect URI not checked at the token endpoint', [['src/ops-oauth.ts', "    if (req.redirect_uri !== row.redirect_uri) return", '    if (false) return']]],
  ['oauth: an error is redirected to the client\'s callback automatically (302)', [['src/oauth-http.ts', "  if ('code' in v) return refusal(v, form, head)\n", "  if ('code' in v) return v.tell ? Response.redirect(v.tell.link, 302) : refusal(v, form, head)\n"]]],
  ['oauth: the client id\'s signature is not checked (tampered or forged registrations accepted)', [['src/oauth.ts', "  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), mac, utf8(m[1]!))", '  const ok = mac.length === 32']]],
  ['oauth: an unapproved registration never expires', [['src/ops-oauth.ts', '    if (!byDocument && c.now - reg.iat * 1000 > OAUTH_LIFETIMES.unboundRegistrationSeconds * 1000) {', '    if (false) {']]],
  ['oauth: an expired access token is accepted', [['src/ops-oauth.ts', "  if (row.expires_at <= now) return inactive('expired')", '']]],
  ['oauth: the audience is not checked (a token for another resource is accepted)', [['src/ops-oauth.ts', "  if (!sameResource(resource, g.resource) || !grantServed(t.oauth, g)) return inactive('audience')", '']]],
  ['oauth: revoking a grant leaves its tokens', [['src/ops-oauth.ts', "  t.run('DELETE FROM oauth_tokens WHERE tenant = ? AND grant_id = ?', t.tenant, g.id)\n", '']]],
  ['oauth: revoking a grant leaves its key (live in KV for the data path)', [['src/ops-oauth.ts', '  if (keyOf(t, g)) dropKey(t, g.key!, now)\n', '']]],
  ['oauth: a suspended grant (its key disabled) still works at the resource', [['src/ops-oauth.ts', "  if (k.disabled === 1 || a === 'disabled') return inactive('suspended')", "  if (a === 'disabled') return inactive('suspended')"]]],
  ['oauth: introspection answers for another tenant\'s object (tenant check dropped)', [['src/tenant.ts', "    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }\n    const kind = typeof token === 'string' ? parseCredential(token) : null", "    if (this.tenant === '') return { v: 1, status: 'not_provisioned' }\n    const kind = typeof token === 'string' ? parseCredential(token) : null"]]],
  ['oauth: the token endpoint takes the tenant from a form field', [['src/oauth-http.ts', 'const r = await tenantStub(env, cred.tenant).oauthToken(cred.tenant, request)', 'const r = await tenantStub(env, form.tenant ?? cred.tenant).oauthToken(form.tenant ?? cred.tenant, request)']]],
  ['oauth: a code is stored in clear, not hashed', [['src/ops-oauth.ts', '    t.tenant, hashCredential(p.code!), p.grantId, req.code_challenge,', '    t.tenant, p.code!, p.grantId, req.code_challenge,'], ['src/ops-oauth.ts', "  const hash = hashCredential(req.code)\n  const gone = 'The authorization code", "  const hash = req.code\n  const gone = 'The authorization code"]]],
  ['oauth: an error body repeats the presented code', [['src/ops-oauth.ts', "  const gone = 'The authorization code is unknown, expired or already used.'", "  const gone = `The authorization code ${req.code} is unknown, expired or already used.`"]]],
  ['oauth: a code nobody exchanged leaves its grant (and key) live', [['src/ops-oauth.ts', "  for (const g of open('id IN (SELECT grant_id FROM oauth_codes WHERE tenant = ? AND used_at IS NULL AND expires_at <= ?)', t.tenant, now)) revokeGrant(t, g, SYSTEM, now, 'not-exchanged')\n", '']]],
  ['oauth: a grant\'s key can be rotated through the keys API (its sealed copies go stale)', [['src/ops-keys.ts', "  guardGrantKey(row, 'rotated')\n", '']]],
  ['oauth: introspection ignores the approver\'s key (a grant outlives it, or works while it is disabled)', [['src/ops-oauth.ts', '  const a = approver(t, cur, now)', "  const a = 'live' as 'live' | 'disabled' | 'gone'"]]],
  ['oauth: a credential naming an unprovisioned tenant creates storage for it (the object migrates on construction)', [['src/tenant.ts', '      if (empty) {\n        this.unopened = true', '      if (false) {\n        this.unopened = true']]],
  // ---- D66: a pool map's pool never ends in a derived pool's suffix ----
  // (Since review M-5 the gate is edge's own `validBasePool`, shared in shard/src/pool.ts; 94 removes it here, 95-97 break the shared rule.)
  ['pool: a pool ending in /traces or /logs is published (tenants "traces" and "logs" get a map edge refuses)', [['src/ops-settings.ts', '  if (!validBasePool(pool as unknown)) {', '  if (false) {']]],
  ['pool: only /traces is refused, /logs is published', [['../shard/src/pool.ts', '!DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))', "!pool.endsWith('/traces')"]]],
  ['pool: any pool containing a derived signal\'s name is refused (too broad)', [['../shard/src/pool.ts', '!DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))', '!DERIVED_SIGNALS.some((s) => pool.includes(s))']]],
  ['pool: the suffix is compared without case (too broad)', [['../shard/src/pool.ts', '!DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))', '!DERIVED_SIGNALS.some((s) => pool.toLowerCase().endsWith(`/${s}`))']]],
  // ---- the review of D44 (design/reviews/d44-d52-d53-d60.md): each undoes one fix ----
  ['review M-1: OAuthIntrospection answers any caller (props.caller not checked)', [['src/introspection.ts', "  if (typeof caller !== 'string' || !OAUTH_INTROSPECTION_CALLERS.includes(caller)) return { v: 1, status: 'unauthorized' }", '']]],
  ['review M-1: invoke accepts an identity without a key, as the caller states it', [['src/tenant.ts',
    "      if (typeof id.keyId !== 'string') throw new Problem(401, 'unauthenticated', 'Only an API key is accepted here.', 'Send \"Authorization: Bearer viz_<keyId>_<secret>\".')\n      // The key must still be live here, whatever KV or a cache said a moment ago.\n      const live = await this.resolveKey(id.tenant, id.keyId)\n      if (!live) throw new Problem(401, 'unauthenticated', 'The API key is disabled, expired or deleted.', 'Use a key that is enabled and not expired.')\n      if ('status' in live) throw schemaProblem(live)\n      const identity: Identity = { ...id, ...live }",
    "      let identity: Identity = id\n      if (id.keyId !== undefined) {\n        const live = await this.resolveKey(id.tenant, id.keyId)\n        if (!live) throw new Problem(401, 'unauthenticated', 'The API key is disabled, expired or deleted.', 'Use a key that is enabled and not expired.')\n        if ('status' in live) throw schemaProblem(live)\n        identity = { ...id, ...live }\n      }"]]],
  ['review M-1: a grant whose approver is not a key counts as live (approver check fails open)', [['src/ops-oauth.ts', "  if (id === null) return 'gone'", "  if (id === null) return 'live'"]]],
  ['review M-1: approve accepts an approver that is not a key', [['src/ops-oauth.ts', "  if (!c.id.subject.startsWith('key:')) throw new Problem(403, 'approver-not-a-key',", "  if (false) throw new Problem(403, 'approver-not-a-key',"]]],
  ['review M-2: the token endpoint asks the object without checking the tag', [['src/oauth-http.ts', "  if (!(await credentialTagValid(oauthConfig(env).clientKey, presented))) return refusedHere(req, env, unknownGrant())\n", '']]],
  ['review M-2: revocation asks the object without checking the tag', [['src/oauth-http.ts', " || !(await credentialTagValid(oauthConfig(env).clientKey, form.token))) return refusedHere(req, env, json(200, null))", ') return refusedHere(req, env, json(200, null))']]],
  ['review M-2: OAuthIntrospection asks the object without checking the tag', [['src/introspection.ts', '  if (!(await credentialTagValid(oauthConfig(env).clientKey, token))) return unknown\n', '']]],
  ['review M-2: any credential of the right shape passes the tag check', [['src/oauth.ts', '  return sameString(await tagOf(secret, credential.slice(0, cut)), credential.slice(cut))', '  return cut > 0']]],
  ['review M-2: the token endpoint re-arms the alarm after a request that wrote nothing', [['src/tenant.ts', '    if (this.rowsWritten !== before) await this.settle()\n    return out', '    await this.settle()\n    return out']]],
  ['review M-2: revocation re-arms the alarm after a request that wrote nothing', [['src/tenant.ts', "    if (this.rowsWritten !== before) await this.settle()\n    // Whether the token is dead now", "    await this.settle()\n    // Whether the token is dead now"]]],
  ['review M-2: a request that wrote something does not re-arm the alarm or publish', [['src/tenant.ts', '    if (this.rowsWritten !== before) await this.settle()\n    return out', '    return out']]],
  ['review m-1: an approver key\'s expiry is no alarm deadline', [['src/ops-oauth.ts', '    if (expires !== null) out.push(expires)\n', '']]],
  ['review m-2: a body without Content-Length is read whole before its size is checked', [['src/oauth-http.ts', '    if (size > max) {\n      await reader.cancel().catch(() => {})\n      return null\n    }\n    parts.push(value)', '    parts.push(value)'], ['src/oauth-http.ts', '  const out = new Uint8Array(size)\n', '  if (size > max) return null\n  const out = new Uint8Array(size)\n']]],
  ['review m-3: a redirect URI may carry non-ASCII (bidirectional, invisible) characters', [['src/oauth.ts', "  if (/[^\\x20-\\x7e]/.test(u)) return 'must be ASCII", "  if (false) return 'must be ASCII"]]],
  ['review m-5: the approval warns to approve only what one started for loopback redirects only', [['src/ops-oauth.ts', "  const warnings = ['Approve only if you started this yourself, just now. Anyone can make an authorization link and send it to you.']", "  const warnings = isLoopback(req.redirect_uri) ? ['Approve only if you started this yourself, just now. Anyone can make an authorization link and send it to you.'] : []"]]],
  ['review m-5: the authorize page warns for loopback redirects only', [['src/oauth-http.ts', "    RULE,\n    v.returnsTo.loopback ?", "    ...(v.returnsTo.loopback ? [RULE] : []),\n    v.returnsTo.loopback ?"]]],
  // ---- rate limits in front of OAuth (D70): src/ratelimit.ts, src/oauth-http.ts, src/introspection.ts, the per-grant refresh limit in src/ops-oauth.ts ----
  // ---- D70 (as rewritten after its review, design/reviews/d70-rate-limits.md, from here to the per-grant ones); the review's further ones are at the end ----
  ["rate limit (D70): registration and the authorization page do not ask the source limit", [["src/oauth-http.ts", "    if (SOURCE_FIRST[path]?.includes(req.method)) {\n", "    if (false) {\n"]]],
  ["rate limit (D70): registration reads its body before the source limit", [["src/oauth-http.ts", "    // Registration and the authorization page, first thing: the client's network (D70). Before the\n", "    if (path === '/oauth/register' && req.method === 'POST') await req.clone().arrayBuffer()\n"]]],
  ["rate limit (D70): an IPv6 source is counted by its whole address, not its /64", [["src/ratelimit.ts", "`s:v6:${hex(g.slice(0, 4))}::/64`", "`s:v6:${hex(g)}::/64`"]]],
  ["rate limit (D70): the source is taken from X-Forwarded-For, a header the client writes", [["src/ratelimit.ts", "req.headers.get('CF-Connecting-IP')", "req.headers.get('X-Forwarded-For')"]]],
  ["rate limit (D70): the token endpoint counts a credential before its tag is checked (a made-up one spends the tenant's fuse)", [["src/oauth-http.ts", "  if (!(await credentialTagValid(oauthConfig(env).clientKey, presented))) return refusedHere(req, env, unknownGrant())\n", "  if (await limitCredential(env, cred.tenant, presented)) return unknownGrant()\n  if (!(await credentialTagValid(oauthConfig(env).clientKey, presented))) return refusedHere(req, env, unknownGrant())\n"]]],
  ["rate limit (D70) B-1: the narrow key at the token endpoint is the presented client_id again", [["src/oauth-http.ts", "  const limited = await limitCredential(env, cred.tenant, presented, cred.kind === 'refresh'", "  const limited = await limitCredential(env, cred.tenant, form.client_id, cred.kind === 'refresh'"]]],
  ["rate limit (D70) B-1: the tenant fuse is asked before the credential (one credential spends it)", [["src/ratelimit.ts", "[['OAUTH_RL_CREDENTIAL', `k:${digest(credential)}`], ['OAUTH_RL_TENANT', `t:${tenant}`]]", "[['OAUTH_RL_TENANT', `t:${tenant}`], ['OAUTH_RL_CREDENTIAL', `k:${digest(credential)}`]]"]]],
  ["rate limit (D70): the token endpoint and revocation have no per-tenant fuse", [["src/ratelimit.ts", "[['OAUTH_RL_CREDENTIAL', `k:${digest(credential)}`], ['OAUTH_RL_TENANT', `t:${tenant}`]]", "[['OAUTH_RL_CREDENTIAL', `k:${digest(credential)}`]]"]]],
  ["rate limit (D70) B-1: revocation has no per-token key (each request a fresh one)", [["src/oauth-http.ts", "  const limited = await limitCredential(env, cred.tenant, presented, async () => (await listedDead(env, presented)) !== null)\n  if (limited === LISTED) return json(200, null)", "  const limited = await limitCredential(env, cred.tenant, crypto.randomUUID(), async () => (await listedDead(env, presented)) !== null)\n  if (limited === LISTED) return json(200, null)"]]],
  ["rate limit (D70): introspection has no per-token limit", [["src/ratelimit.ts", "[['OAUTH_RL_BEARER', `b:${digest(token)}`], ['OAUTH_RL_BEARER_TENANT', `bt:${tenant}`]]", "[['OAUTH_RL_BEARER_TENANT', `bt:${tenant}`]]"]]],
  ["rate limit (D70): introspection has no per-tenant fuse", [["src/ratelimit.ts", "[['OAUTH_RL_BEARER', `b:${digest(token)}`], ['OAUTH_RL_BEARER_TENANT', `bt:${tenant}`]]", "[['OAUTH_RL_BEARER', `b:${digest(token)}`]]"]]],
  ["rate limit (D70): introspection counts a token before its tag is checked (a made-up one spends the tenant's fuse)", [["src/introspection.ts", "  if (!(await credentialTagValid(oauthConfig(env).clientKey, token))) return unknown\n", "  if (await limitBearer(env, cred.tenant, token as string)) return unknown\n  if (!(await credentialTagValid(oauthConfig(env).clientKey, token))) return unknown\n"]]],
  ["rate limit (D70): a bearer over its limit is told its token is inactive (the client discards it)", [["src/introspection.ts", "  if (limited) return limited\n", "  if (limited) return unknown\n"]]],
  ["rate limit (D70): a limiter that fails, fails closed", [["src/ratelimit.ts", "    return 'unchecked'\n  } finally {", "    return 'refused'\n  } finally {"]]],
  ["rate limit (D70): an absent limiter fails closed", [["src/ratelimit.ts", "  if (binding === null) return 'unchecked'\n", "  if (binding === null) return 'refused'\n"]]],
  ["rate limit (D70): a limiter call has no time limit (a hung limiter hangs every OAuth request)", [["src/ratelimit.ts", "export const CHECK_BUDGET_MS = 100\n", "export const CHECK_BUDGET_MS = 1_000_000\n"]]],
  ["rate limit (D70): the refusal carries no Retry-After", [["src/oauth-http.ts", "`${why} ${outcome} Retry after ${retryAfterS} s.`, { 'Retry-After': String(retryAfterS) })", "`${why} ${outcome} Retry after ${retryAfterS} s.`)"]]],
  ["rate limit (D70): the refusal uses an error code clients do not know (rate_limited)", [["src/oauth-http.ts", "oauthError(429, 'too_many_requests',", "oauthError(429, 'rate_limited',"]]],
  ["rate limit (D70): refreshes per grant are not limited in the object", [["src/ops-oauth.ts", "    if (recent.n >= REFRESHES_PER_WINDOW) return", "    if (false) return"]]],
  ["rate limit (D70): the per-grant limit is checked after the presented token is spent", [["src/ops-oauth.ts", "    const recent = t.one<{ n: number; first: number | null }>(\n      \"SELECT COUNT(*) AS n, MIN(issued_at) AS first FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?\",\n      t.tenant, g.id, now - REFRESH_WINDOW_MS,\n    )!\n    if (recent.n >= REFRESHES_PER_WINDOW) return { error: { v: 1, status: 'rate_limited', retryAfterMs: Math.max(1, recent.first! + REFRESH_WINDOW_MS - now) } }\n    t.run('UPDATE oauth_tokens SET rotated_at = ? WHERE tenant = ? AND hash = ?', now, t.tenant, hash)\n", "    t.run('UPDATE oauth_tokens SET rotated_at = ? WHERE tenant = ? AND hash = ?', now, t.tenant, hash)\n    const recent = t.one<{ n: number; first: number | null }>(\n      \"SELECT COUNT(*) AS n, MIN(issued_at) AS first FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?\",\n      t.tenant, g.id, now - REFRESH_WINDOW_MS,\n    )!\n    if (recent.n >= REFRESHES_PER_WINDOW) return { error: { v: 1, status: 'rate_limited', retryAfterMs: Math.max(1, recent.first! + REFRESH_WINDOW_MS - now) } }\n"]]],
  ["rate limit (D70): the per-grant limit is checked before reuse detection (a rotated token at the limit no longer ends the grant)", [["src/ops-oauth.ts", "    if (row.rotated_at !== null) {\n      // Reuse of a rotated refresh token", "    if (t.one<{ n: number }>(\"SELECT COUNT(*) AS n FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?\", t.tenant, row.grant_id, now - REFRESH_WINDOW_MS)!.n >= REFRESHES_PER_WINDOW) return { error: { v: 1, status: 'rate_limited', retryAfterMs: 1000 } }\n    if (row.rotated_at !== null) {\n      // Reuse of a rotated refresh token"]]],
  ["rate limit (D70): the per-grant limit counts every grant of the tenant (one loop refuses the others)", [["src/ops-oauth.ts", "WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?\",\n      t.tenant, g.id, now - REFRESH_WINDOW_MS,", "WHERE tenant = ? AND kind = 'refresh' AND issued_at > ?\",\n      t.tenant, now - REFRESH_WINDOW_MS,"]]],
  // ---- the review of spans and logs (design/reviews/signals-end-to-end.md): B-1 retention, M-5 pools; each undoes or narrows one fix ----
  ['signals review B-1: shortening is judged only on the fields both values name (the fix undone)', [['src/ops-settings.ts', '  const shorter = RETENTION_KEYS.filter((k) => {\n    const was = keptDays(before, k)\n    const now = keptDays(out, k)\n    return was !== null && (now === null || now < was)\n  })', '  const shorter = RETENTION_KEYS.filter((k) => before[k] !== undefined && out[k] !== undefined && out[k]! < before[k]!)']]],
  ['signals review B-1: a field left out counts as unchanged (a PUT that drops trace_days or log_days passes)', [['src/ops-settings.ts', '    const now = keptDays(out, k)\n', '    const now = out[k] ?? was\n']]],
  ['signals review B-1: a signal set for the first time is not compared with its default', [['src/ops-settings.ts', '    const was = keptDays(before, k)\n', '    const was = before[k] ?? null\n']]],
  ["signals review B-1: control's signal default is 29 days, the janitor's 30 (they drift: shortenings pass)", [['src/ops-settings.ts', 'log_days: 30, trace_days: 30 }', 'log_days: 29, trace_days: 29 }']]],
  ["signals review B-1: control's signal default is 31 days, the janitor's 30 (they drift: lengthenings refused)", [['src/ops-settings.ts', 'log_days: 30, trace_days: 30 }', 'log_days: 31, trace_days: 31 }']]],
  ['signals review B-1: a rollup tier that was set and is left out passes', [['src/ops-settings.ts', '    return was !== null && (now === null || now < was)', '    return was !== null && now !== null && now < was']]],
  ['signals review M-5: the dedicated pool is tenant/<id> verbatim, with its "_" (edge refuses it)', [['src/ops-settings.ts', '  const own = dedicatedPool(t.tenant, 1, 0).pool\n', '  const own = `tenant/${t.tenant}`\n']]],
  ['signals review M-5: only the derived suffixes are checked, not POOL_NAME (D66 as first built)', [['src/ops-settings.ts', '  if (!validBasePool(pool as unknown)) {', '  if (DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))) {']]],
  ['signals review M-5: the shared base-pool rule drops POOL_NAME (a pool with "_" passes control and edge alike)', [['../shard/src/pool.ts', 'validPoolName(pool) && !DERIVED_SIGNALS', "typeof pool === 'string' && pool !== '' && !DERIVED_SIGNALS"]]],
  ['signals review M-5: dedicatedPool keeps "_" (the dedicated pool control offers breaks POOL_NAME)', [['../shard/src/pool.ts', "  pool: `tenant/${tenant.replaceAll('_', '-')}`,", '  pool: `tenant/${tenant}`,']]],
  // ---- the review of D70 (design/reviews/d70-rate-limits.md): B-1, M-1, M-2, m-1, m-3, m-6; each undoes one fix ----
  ["rate limit (D70) m-6: no /48 key (one host's routed /48 is 65,536 budgets)", [["src/ratelimit.ts", ", ['OAUTH_RL_SOURCE_48', `s48:v6:${hex(g.slice(0, 3))}::/48`]]", "]"]]],
  ["rate limit (D70) M-1: the token endpoint counts every request's network again, genuine credentials included", [["src/oauth-http.ts", "{ '/oauth/register': ['POST'], '/oauth/authorize': ['GET', 'HEAD'] }", "{ '/oauth/register': ['POST'], '/oauth/authorize': ['GET', 'HEAD'], '/oauth/token': ['POST'] }"]]],
  ["rate limit (D70) M-1: revocation counts genuine tokens by network", [["src/oauth-http.ts", "{ '/oauth/register': ['POST'], '/oauth/authorize': ['GET', 'HEAD'] }", "{ '/oauth/register': ['POST'], '/oauth/authorize': ['GET', 'HEAD'], '/oauth/revoke': ['POST'] }"]]],
  ["rate limit (D70) M-1: the Workers address is counted (anyone on Workers refuses every Worker-hosted client)", [["src/ratelimit.ts", "  if (g.every((x, i) => x === WORKERS_EGRESS_GROUPS[i])) return []\n", ""]]],
  ["rate limit (D70) M-1: a request the token endpoint refuses by itself is not counted by network", [["src/oauth-http.ts", "  return limited ? tooMany(limited.why, limited.retryAfterS, 'Nothing was changed.') : answer", "  return limited && false ? tooMany(limited.why, limited.retryAfterS, 'Nothing was changed.') : answer"]]],
  ["rate limit (D70) m-3: a CORS preflight of the authorization page is counted", [["src/oauth-http.ts", "'/oauth/authorize': ['GET', 'HEAD'] }", "'/oauth/authorize': ['GET', 'HEAD', 'OPTIONS'] }"]]],
  ["rate limit (D70) B-1: the bearer fuse is asked before the token", [["src/ratelimit.ts", "[['OAUTH_RL_BEARER', `b:${digest(token)}`], ['OAUTH_RL_BEARER_TENANT', `bt:${tenant}`]]", "[['OAUTH_RL_BEARER_TENANT', `bt:${tenant}`], ['OAUTH_RL_BEARER', `b:${digest(token)}`]]"]]],
  ["rate limit (D70) B-1: an expired code or refresh token is not refused at the token endpoint", [["src/oauth-http.ts", "  if (credentialExpired(presented)) return unknownGrant()\n", ""]]],
  ["rate limit (D70) B-1: an expired token is not refused at revocation", [["src/oauth-http.ts", "  if (credentialExpired(form.token)) return json(200, null)\n", ""]]],
  ["rate limit (D70) B-1: an expired access token is not refused at introspection", [["src/introspection.ts", "  if (credentialExpired(token as string)) return expired\n", ""]]],
  ["rate limit (D70) B-1: credentials are minted without an expiry (layout 1)", [["src/oauth.ts", "${CREDENTIAL_LAYOUT.marker}${expiryChars(expiresAtMs)}${randomId(CREDENTIAL_LAYOUT.randomChars)}", "${randomId(CREDENTIAL_TAG.randomChars)}"]]],
  ["rate limit (D70) B-1: the expiry is rounded down (the Worker could refuse a live credential early)", [["src/oauth.ts", "Math.ceil((expiresAtMs - expiryEpochMs) / expiryUnitMs)", "Math.floor((expiresAtMs - expiryEpochMs) / expiryUnitMs)"]]],
  ["rate limit (D70) B-1: no grace for a Worker clock ahead of the object's", [["src/oauth.ts", "export const EXPIRY_GRACE_MS = 60_000\n", "export const EXPIRY_GRACE_MS = 0\n"]]],
  ["rate limit (D70) B-1: an access token carries its issue time as its expiry (refused a minute after issue)", [["src/ops-oauth.ts", "await mintCredential('access', t.tenant, clientKey, now + OAUTH_LIFETIMES.accessSeconds * 1000)", "await mintCredential('access', t.tenant, clientKey, now)"]]],
  ["rate limit (D70) m-1: each check gets the whole budget, not its share (a request's waits add up; round 2 m-1: a slow check is not the one blamed)", [["src/ratelimit.ts", "  const shareMs = CHECK_BUDGET_MS / checks.length\n", "  const shareMs = CHECK_BUDGET_MS\n"]]],
  ["rate limit (D70) m-1: a failed binding is not skipped (every request waits for it)", [["src/ratelimit.ts", "    skipUntil.set(name, Date.now() + SKIP_AFTER_FAILURE_MS)\n", ""]]],
  ["rate limit (D70) m-1: the budget is 1 s, as before the review", [["src/ratelimit.ts", "export const CHECK_BUDGET_MS = 100\n", "export const CHECK_BUDGET_MS = 1_000\n"]]],
  ["rate limit (D70) M-2: an absent limiter is logged on every request", [["src/ratelimit.ts", "  if (logged.has(what)) return\n", ""]]],
  ["rate limit (D70) M-2: an absent limiter is not logged", [["src/ratelimit.ts", "  logOnce(`${name}:absent`, ", "  void (`${name}:absent`, "]]],
  ["rate limit (D70) M-2: /healthz does not report the limiters", [["src/index.ts", "...LIMITERS.map((n) => `${n}: ${limits[n]}`), ", ""]]],
  // ---- the second review of D70 (design/reviews/d70-rate-limits-r2.md): the cascade, the share, m-2, and the list of dead credentials ----
  ["rate limit (D70) R2-M1: a wider key is asked after a narrower one was skipped (the fuse alone counts a dead credential again)", [["src/ratelimit.ts", "    if (verdict === 'unchecked') return null\n", ""]]],
  ["rate limit (D70) R2 m-2: an expired refresh token or code is counted against its network again", [["src/oauth-http.ts", "  if (credentialExpired(presented)) return unknownGrant()\n", "  if (credentialExpired(presented)) return refusedHere(req, env, unknownGrant())\n"]]],
  ["rate limit (D70) R2 m-2: an expired token at revocation is counted against its network again", [["src/oauth-http.ts", "  if (credentialExpired(form.token)) return json(200, null)\n", "  if (credentialExpired(form.token)) return refusedHere(req, env, json(200, null))\n"]]],
  ["rate limit (D70) R2-M2: the token endpoint does not consult the list of dead credentials", [["src/oauth-http.ts", "cred.kind === 'refresh' ? async () => (await listedDead(env, presented)) !== null : undefined)", "undefined)"]]],
  ["rate limit (D70) R2-M2: revocation does not consult the list", [["src/oauth-http.ts", "  const limited = await limitCredential(env, cred.tenant, presented, async () => (await listedDead(env, presented)) !== null)\n  if (limited === LISTED) return json(200, null)", "  const limited = await limitCredential(env, cred.tenant, presented)\n  if (limited === LISTED) return json(200, null)"]]],
  ["rate limit (D70) R2-M2: introspection does not consult the list", [["src/introspection.ts", "  const limited = await limitBearer(env, cred.tenant, token as string, async () => (listed = await listedDead(env, token as string)) !== null)", "  const limited = await limitBearer(env, cred.tenant, token as string)"]]],
  ["rate limit (D70) R2-M2: the token endpoint does not list a refresh token its object calls dead", [["src/oauth-http.ts", "    if (r.error === 'invalid_grant' && cred.kind === 'refresh') await recordDead(env, presented, 'revoked', later)\n", ""]]],
  ["rate limit (D70) R2-M2: revocation ignores the object's dead (a farmed stock replayed at /oauth/revoke is never listed)", [["src/oauth-http.ts", "  if (r.status === 'ok' && r.dead === true) await recordDead(env, form.token, 'revoked', later)\n", ""]]],
  ["rate limit (D70) R2-M2: introspection does not list a token its object calls dead", [["src/introspection.ts", "  if (out.status === 'inactive' && DEAD_INACTIVE_REASONS.includes(out.reason)) await recordDead(env, token as string, out.reason as DeadReason, later)\n", ""]]],
  ["rate limit (D70) R2-M2: introspection lists a suspended or wrong-audience token (it would not come back)", [["src/introspection.ts", "out.status === 'inactive' && DEAD_INACTIVE_REASONS.includes(out.reason)", "out.status === 'inactive'"]]],
  ["rate limit (D70) R2-M2: the token endpoint lists a refresh token on any error (one refused for its scope or resource would never work again)", [["src/oauth-http.ts", "    if (r.error === 'invalid_grant' && cred.kind === 'refresh') await recordDead", "    if (cred.kind === 'refresh') await recordDead"]]],
  ["rate limit (D70) R2-M2: the object calls a live token dead when another client revokes it", [["src/ops-oauth.ts", "    return g.revoked_at !== null || g.expires_at <= now || (row.rotated_at === null && row.expires_at <= now)\n", "    return true\n"]]],
  ["rate limit (D70) R2-M2: the object never says a revoked token is dead", [["src/tenant.ts", "    return dead === undefined ? { v: 1, status: 'ok' } : { v: 1, status: 'ok', dead }", "    return { v: 1, status: 'ok' }"]]],
  ["rate limit (D70) R2-M2: a listed credential's KV record never expires", [["src/deadlist.ts", "JSON.stringify({ v: 1, reason }), { expiration })", "JSON.stringify({ v: 1, reason }))"]]],
  ["rate limit (D70) R2-M2: the list forgets a credential before the Worker's expiry check refuses it (no grace)", [["src/deadlist.ts", "  const until = at + EXPIRY_GRACE_MS\n", "  const until = at\n"]]],
  ["rate limit (D70) R2-M2: a credential with less than KV's 60 s left is written anyway", [["src/deadlist.ts", "expiration - now / 1000 < KV_MIN_TTL_S", "false"]]],
  ["rate limit (D70) R2-M2: no once-per-isolate guard on writes (concurrent replays write each)", [["src/deadlist.ts", "  if (until <= now || dead.has(key)) return\n", "  if (until <= now) return\n"]]],
  ["rate limit (D70) R2-M2: the isolate ignores what it already knows is dead (every replay reads KV)", [["src/deadlist.ts", "  const known = dead.get(key)\n", "  const known = undefined as { until: number; reason: DeadReason } | undefined\n"]]],
  ["rate limit (D70) R2-M2: a credential KV did not list is read again on every request", [["src/deadlist.ts", "  if ((notListed.get(key) ?? 0) > now) return null\n", ""]]],
  ["rate limit (D70) R2-M2: the isolate's memory of credentials is unbounded", [["src/deadlist.ts", "  if (m.size > ISOLATE_ENTRIES) m.delete(m.keys().next().value!)\n", ""]]],
  ["rate limit (D70) R2-M2: a failed KV read fails closed (every credential refused as listed)", [["src/deadlist.ts", "    return null\n  } finally {", "    return 'revoked'\n  } finally {"]]],
  ["rate limit (D70) R2-M2: a KV read has no time limit (a hung KV hangs every token request and /mcp call)", [["src/deadlist.ts", "export const DEAD_READ_MS = 100\n", "export const DEAD_READ_MS = 1_000_000\n"]]],
  ["rate limit (D70) R2-M2: a failed KV read is not skipped (every request waits for KV again)", [["src/deadlist.ts", "    skipReadsUntil = Date.now() + SKIP_READS_AFTER_FAILURE_MS\n", ""]]],
  ["rate limit (D70) R2-M2: the grant view's refresh count counts every grant of the tenant (farming cannot be told apart)", [["src/ops-oauth.ts", "\"SELECT COUNT(*) AS n FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?\",\n      t.tenant, g.id, now - OAUTH_LIFETIMES.rotatedRefreshKeepSeconds * 1000,", "\"SELECT COUNT(*) AS n FROM oauth_tokens WHERE tenant = ? AND kind = 'refresh' AND issued_at > ?\",\n      t.tenant, now - OAUTH_LIFETIMES.rotatedRefreshKeepSeconds * 1000,"]]],
  // ---- the third look at D70 (design/reviews/d70-rate-limits-r3.md) ----
  ["rate limit (D70) R3-B1: a rotated refresh token revoked by another client counts as dead again (the owner's copy is refused in the Worker; reuse detection never ends the thief's grant)", [["src/ops-oauth.ts", "    return g.revoked_at !== null || g.expires_at <= now || (row.rotated_at === null && row.expires_at <= now)\n", "    return row.expires_at <= now || g.revoked_at !== null || g.expires_at <= now || (row.kind === 'refresh' && row.rotated_at !== null)\n"]]],
  ["rate limit (D70) R3-B1: a rotated refresh row past its own expiry, revoked by another client, counts as dead (inside the Worker's grace it still reaches reuse detection)", [["src/ops-oauth.ts", "(row.rotated_at === null && row.expires_at <= now)", "row.expires_at <= now"]]],
  ["rate limit (D70) R3 m-1: the list is read before the per-credential limit (cycling dead credentials forces a KV read per request; a listed token answers unlike a live one)", [["src/ratelimit.ts", "  for (const [i, [name, key]] of checks.entries()) {\n    const verdict = await check(env, name, key, shareMs)\n    if (verdict === 'refused') return name\n    if (i === 0 && listed !== undefined && (await listed())) return 'listed'\n", "  if (listed !== undefined && (await listed())) return 'listed'\n  for (const [, [name, key]] of checks.entries()) {\n    const verdict = await check(env, name, key, shareMs)\n    if (verdict === 'refused') return name\n"]]],
  ["rate limit (D70) R3 m-1: the list is read after the tenant fuse (a listed credential spends its tenant's fuse)", [["src/ratelimit.ts", "    if (i === 0 && listed !== undefined && (await listed())) return 'listed'\n    if (verdict === 'unchecked') return null\n  }\n  return null", "    if (verdict === 'unchecked') return null\n    if (i === checks.length - 1 && listed !== undefined && (await listed())) return 'listed'\n  }\n  return null"]]],
  ["rate limit (D70) R3 m-1: the list is not consulted while the narrow limiter is down", [["src/ratelimit.ts", "    if (i === 0 && listed !== undefined && (await listed())) return 'listed'\n    if (verdict === 'unchecked') return null\n", "    if (verdict === 'unchecked') return null\n    if (i === 0 && listed !== undefined && (await listed())) return 'listed'\n"]]],
  ["rate limit (D70) R3 m-2: one slow KV read switches the list off for the whole isolate again", [["src/deadlist.ts", "      remember(notListed, key, now + NOT_LISTED_MS)\n      logOnce('slow',", "      skipReadsUntil = Date.now() + SKIP_READS_AFTER_FAILURE_MS\n      logOnce('slow',"]]],
  // ---- D88, round 5 (design/reviews/d83-keys-r4.md): run with MUTANT_TESTS=test/keys.test.ts ----
  ['D88 r5: no expiry cap on create', [['src/ops-keys.ts', '  if (expiresAt > maxExpiryMs(now)) {', '  if (false) {']]],
  ['D88 r5: the cap ignores 2038 (3650 days only)', [['src/ops-keys.ts', 'Math.min(now + MAX_EXPIRY_DAYS * 86_400_000, (KV_MAX_EXPIRATION_S - MAX_OVERLAP_S) * 1000)', 'now + MAX_EXPIRY_DAYS * 86_400_000']]],
  ['D88 r5: no clamp of a record expiration to KV\'s limit', [['src/ops-keys.ts', 'Math.min(Math.ceil(end / 1000), KV_MAX_EXPIRATION_S)', 'Math.ceil(end / 1000)']]],
  ['D88 r5: no limit check before the put (a refusal is only a retry)', [['src/tenant.ts', '      const broken = kvLimitBroken(row)\n', '      const broken = null as string | null\n']]],
  ['D88 r5: a write KV threw on is set aside (a transient failure loses the write)', [['src/tenant.ts', '      } catch {\n        return false // whatever KV threw', '      } catch (e) {\n        if (this.setAside(row, String(e))) continue\n        return false // whatever KV threw']]],
  ['D88 r6: a revocation generation KV cannot take is never set aside (it blocks the outbox; review d83-keys-r5 N5-1)', [['src/tenant.ts', '    const now = Date.now()\n    const keyFits', "    if (row.kv_key.startsWith('revocation:')) return false\n    const now = Date.now()\n    const keyFits"]]],
  ['D88 r5: a key record set aside is dropped, not deleted (the old record stays live)', [['src/tenant.ts', "    const toDelete = row.kv_key.startsWith('key:') && row.value !== null && keyFits\n", '    const toDelete = false && keyFits\n']]],
  ['D88 r5: a set-aside is not audited', [['src/tenant.ts', "      this.audit(SYSTEM, now, 'kv.refused', 'outbox', String(row.seq), null, {", "      void (SYSTEM, now, 'kv.refused', 'outbox', String(row.seq), null, {"]]],
  ['D88 r5: kv state hides a refusal', [['src/tenant.ts', "      const kv = this.refusedOf(queued) > 0 ? 'refused' : published ? 'published' : 'pending'", "      const kv = published ? 'published' : 'pending'"]]],
  ['D88 r5: a failed delete is retried at once, for ever (the hanging mutant of round 4)', [['src/tenant.ts', '      } catch {\n        return false // whatever KV threw', '      } catch {\n        if (row.value === null) continue\n        return false // whatever KV threw']]],
  ['D88 r5: a set-aside leaves the row in place (the per-drain bound stops it)', [['src/tenant.ts', '    const now = Date.now()\n    const keyFits', '    if (row.seq > 0) return true\n    const now = Date.now()\n    const keyFits']]],
  ['D88 r5: no per-drain bound, and a set-aside leaves the row in place (expected: killed (timeout))', [
    ['src/tenant.ts', '    const now = Date.now()\n    const keyFits', '    if (row.seq > 0) return true\n    const now = Date.now()\n    const keyFits'],
    ['src/tenant.ts', 'if (asideThisDrain.has(row.seq) || !this.setAside(row, broken))', 'if (!this.setAside(row, broken))'],
  ]],
  // ---- the round-5 review's survivors (design/reviews/d83-keys-r5.md, N5-2 and N5-4) ----
  ['D88 RV5-1: a key of exactly 512 bytes counts as over the limit', [['src/tenant.ts', 'if (bytes(row.kv_key) > KV_LIMITS.keyBytes)', 'if (bytes(row.kv_key) >= KV_LIMITS.keyBytes)']]],
  ['D88 RV5-2: no value-size check', [['src/tenant.ts', "  if (row.value !== null && bytes(row.value) > KV_LIMITS.valueBytes) return `value of ${bytes(row.value)} bytes, over KV's ${KV_LIMITS.valueBytes}`\n", '']]],
  ['D88 RV5-5: create checks now + 3650 days, not the 2038 bound', [['src/ops-keys.ts', '  if (expiresAt > maxExpiryMs(now)) {', '  if (expiresAt > now + MAX_EXPIRY_DAYS * 86_400_000) {']]],
  // ---- D89 (design/reviews/d89-retention*.md), R1 to R7 as control/README.md lists them, written down here when
  // the keys branch merged D89 (they had been applied by hand): run with MUTANT_TESTS='test/retention-apply.test.ts test/settings.test.ts' ----
  ['D89 R1: the send back inside the drain, after the KV write (a failing queue holds the outbox)', [
    ['src/tenant.ts', "      this.ctx.storage.transactionSync(() => {\n        if (row.kv_key === `retention:${this.tenant}`) this.oweMaintenance(row.value)\n", "      if (row.kv_key === `retention:${this.tenant}` && this.maint) {\n        try {\n          await this.maint.send({ v: MAINTENANCE_REQUEST_VERSION, tenant: this.tenant }, { delaySeconds: RETENTION_APPLY_DELAY_S })\n        } catch {\n          return false\n        }\n      }\n      this.ctx.storage.transactionSync(() => {\n"],
  ]],
  ['D89 R2: the published retention row owes nothing', [['src/tenant.ts', "        if (row.kv_key === `retention:${this.tenant}`) this.oweMaintenance(row.value)\n", '']]],
  ['D89 R3: a failed send deletes the owed row', [['src/tenant.ts', "      } catch {\n        return\n      }\n    }\n    // Only what was sent", "      } catch {\n        // ignored\n      }\n    }\n    // Only what was sent"]]],
  ['D89 R4: the alarm ignores an owed request', [['src/tenant.ts', "    if (o !== null || this.one('SELECT 1 AS x FROM tenant_meta WHERE tenant = ? AND k = ?', t, MAINT_OWED)) deadlines", '    if (o !== null) deadlines']]],
  ['D89 R5: the record published without its revision', [['src/ops-settings.ts', '{ ...(value as Record<string, number>), revision: version + 1 }', '{ ...(value as Record<string, number>) }']]],
  ['D89 R6: the request sent without retentionRevision', [['src/tenant.ts', ', ...(revision > 0 ? { retentionRevision: revision } : {}) }', ' }']]],
  ['D89 R7: the owed revision is the latest, not the highest (expected to survive: equivalent while the outbox drains in order)', [['src/tenant.ts', 'String(Math.max(before, revision))', 'String(revision)']]],
  // ---- D107: the approval page: the forms of /oauth/authorize, and one approval per request (test/authorize-forms.test.ts, test/approve-once.test.ts) ----
  ['D107: the door opens an address the query names (open redirect)', [['src/oauth-http.ts', "location.replace('${OAUTH_APPROVAL_PATH}'+location.search)`", "location.replace(new URLSearchParams(location.search).get('next')||'${OAUTH_APPROVAL_PATH}'+location.search)`"]]],
  ['D107: the door\'s policy allows any inline script', [['src/oauth-http.ts', "script-src 'sha256-${DOOR_SCRIPT_SHA256}'", "script-src 'unsafe-inline'"]]],
  ['D107: the door writes the query into the page as it came', [['src/oauth-http.ts', "${q.toString().replace(/&/g, '&amp;')}", '${decodeURIComponent(url.search)}']]],
  ['D107: the door may be framed', [['src/oauth-http.ts', "form-action 'none'; frame-ancestors 'none'`,\n", "form-action 'none'`,\n"], ['src/oauth-http.ts', "  'X-Frame-Options': 'DENY',\n", '']]],
  ['D107: the page\'s address is told to where it leads (no referrer policy)', [['src/oauth-http.ts', "  'Referrer-Policy': 'no-referrer',\n", '']]],
  ['D107: a page or its facts may be kept', [['src/oauth-http.ts', "  ...NO_STORE,\n  Vary: 'Accept',\n", "  Vary: 'Accept',\n"]]],
  ['D107: another site may read the facts', [['src/oauth-http.ts', "  Vary: 'Accept',\n", "  Vary: 'Accept',\n  'Access-Control-Allow-Origin': '*',\n"]]],
  ['D107: a client that names no HTML is given the door', [['src/oauth-http.ts', "  return (q['text/html'] ?? 0) > 0 && q['text/html']! >= (q['text/plain'] ?? 0) ? 'html' : 'text'", "  return (q['text/html'] ?? q['*/*'] ?? 0) > 0 ? 'html' : 'text'"]]],
  ['D107: opening the door spends the network\'s allowance', [['src/oauth-http.ts', "      if (form === 'html') return door(", "      if (form === 'html' && ((await limitSource(env, req, 'authorize')) || true)) return door("]]],
  ['D107: the facts are not counted against the network', [['src/oauth-http.ts', "      if (form === 'html') return door(", "      if (form === 'json') return await authorize(req, env, cfg, form)\n      if (form === 'html') return door("]]],
  ['D107: a refused address is offered as the way back', [['src/oauth-http.ts', "    return cannotReturn('redirect-uri-unregistered', ", "    if (redirectUri) return toClient(redirectUri, null, cfg.issuer, 'invalid_request', 'redirect_uri is not registered.')\n    return cannotReturn('redirect-uri-unregistered', "]]],
  ['D107: a decline without the application\'s state', [['src/oauth-http.ts', "error_description: 'The person declined the connection.', state, iss: cfg.issuer })", "error_description: 'The person declined the connection.', state: null, iss: cfg.issuer })"]]],
  ['D107: an address of another host is not said to be one', [['src/oauth-http.ts', 'otherHost: !loopback && docHost !== null && new URL(redirectUri).hostname !== docHost }', 'otherHost: false }']]],
  ['D107: a request whose code was used is approved again', [['src/ops-oauth.ts', '  if (earlier && earlier.used_at !== null) {\n', '  if (false) {\n'], ['src/ops-oauth.ts', '  const replaced = earlier ? loadGrant(t, earlier.grant_id) : undefined\n', '  const replaced = undefined as GrantRow | undefined\n']]],
  ['D107: approving again leaves the first grant live', [['src/ops-oauth.ts', "  if (replaced) endGrant(t, replaced, c.actor, c.now, 'replaced')\n", '']]],
  ['D107: a grant that gave way keeps its key', [['src/ops-oauth.ts', '  if (keyOf(t, g)) dropKey(t, g.key!, now)\n', '']]],
  ['D107: the grant that gave way is not in the audit entry', [['src/ops-oauth.ts', '    ...(replaced ? { replacedGrant:', '    ...(false && replaced ? { replacedGrant:']]],
  // An application's earlier connections, and ending them with an approval (test/earlier-connections.test.ts).
  ['D107: earlier connections: any grant named in "ends" is ended', [['src/ops-oauth.ts', "    const g = shown.find((x) => x.id === id)\n", "    const g = loadGrant(t, id)\n"]]],
  ['D107: earlier connections: another approver\'s are listed', [['src/ops-oauth.ts', "    .filter((g) => `key:${approverKeyId(g)}` === by.subject)\n", '']]],
  ['D107: earlier connections: another application\'s are listed', [['src/ops-oauth.ts', 'WHERE g.tenant = ? AND g.client = ? AND g.revoked_at IS NULL AND g.expires_at > ?\n', 'WHERE g.tenant = ? AND (g.client = ? OR TRUE) AND g.revoked_at IS NULL AND g.expires_at > ?\n']]],
  ['D107: earlier connections: one still being made is listed', [['src/ops-oauth.ts', '         AND NOT EXISTS (SELECT 1 FROM oauth_codes o WHERE o.tenant = g.tenant AND o.grant_id = g.id AND o.used_at IS NULL)\n', '']]],
  ['D107: earlier connections: one that ended since fails the approval', [['src/ops-oauth.ts', "    if (was && client && was.client === client.id && (was.revoked_at !== null || was.expires_at <= now)) return []\n", '']]],
  ['D107: earlier connections: ended only after the bounds are counted', [['src/ops-oauth.ts', "  for (const g of ended) endGrant(t, g, c.actor, c.now, 'person')\n", ''], ['src/ops-oauth.ts', "  if (!client) {\n    // The client that gives way at the bound", "  for (const g of ended) endGrant(t, g, c.actor, c.now, 'person')\n  if (!client) {\n    // The client that gives way at the bound"]]],
  ['D107: earlier connections: said to have ended, and live', [['src/ops-oauth.ts', "  for (const g of ended) endGrant(t, g, c.actor, c.now, 'person')\n", '']]],
  ['D107: earlier connections: the ended ones are not in the audit entry', [['src/ops-oauth.ts', '    ...(ended.length ? { endedGrants:', '    ...(false && ended.length ? { endedGrants:']]],
  // The name an application gives itself, without the characters that show as nothing (contracts/text.ts).
  ['D107: names: only controls, zero-width characters and direction marks are taken out', [['../contracts/text.ts', String.raw`[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u{FFF9}-\u{FFFB}]`, String.raw`[\p{Cc}\p{Cs}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]`]]],
  ['D107: names: what shows as nothing stays in a name', [['src/oauth.ts', "    .replace(INVISIBLE, ' ')\n", '']]],
  ['D107: names: a name of blanks is a name', [['src/oauth.ts', "one || 'unnamed application'", 'one']]],
  ['D107: names: one that an earlier release signed is shown as it signed it', [['src/oauth.ts', 'name: displayName(r.name)', 'name: r.name']]],
  ['D107: names: one in an earlier copy of a description is shown as it was signed', [['src/cimd.ts', 'name: displayName(d.name)', 'name: d.name']]],
  ['D107: names: one that an earlier release stored is shown as it stored it', [['src/ops-oauth.ts', 'c && { ...c, name: displayName(c.name) }', 'c']]],
  ['D107: names: half a character stays in a name', [['../contracts/text.ts', String.raw`\p{Cc}\p{Cs}`, String.raw`\p{Cc}`]]],
  ['D107: names: a name is cut inside a letter', [['src/oauth.ts', "  for (const { segment, index } of LETTERS.segment(one)) {\n    taken += [...segment].length\n    if (taken > OAUTH_LIMITS.clientNameLength) return `${one.slice(0, index).trimEnd()}…`\n  }\n", "  if ([...one].length > OAUTH_LIMITS.clientNameLength) return `${[...one].slice(0, OAUTH_LIMITS.clientNameLength).join('')}…`\n"]]],
  ['D107: names: any number of marks stand on one letter', [['src/oauth.ts', "    .replace(TOO_MANY_MARKS, '$1')\n", '']]],
  ['D107: names: a mark before the first letter is drawn over what is before the name', [['src/oauth.ts', String.raw`    .replace(/^[\s\p{M}]+/u, '')`, "    .replace(/^\\s+/u, '')"]]],
  // What a request says is not said again by viz (test/authorize-forms.test.ts, "what a request says is not said again by viz").
  ['D107: repeats: whatever is asked for as a scope is named', [['src/oauth.ts', 'unknown.find((w) => SCOPE_SHAPED.test(w)) ?? null', 'unknown[0] ?? null']]],
  ['D107: repeats: a parameter sent twice is named, whatever it is called', [['src/oauth-http.ts', "${FORM_PARAMS.has(k) ? `The parameter ${k}` : 'A parameter'}", 'The parameter ${k}']]],
  ['D107: repeats: an address that is refused as a client id is said', [['src/oauth-http.ts', 'The application is identified by an address that viz does not accept: the client id ${problem}.', 'The application is identified by ${clientId}, but the client id ${problem}.']]],
  ['D107: repeats: the approval\'s answer puts the name into a sentence', [['src/ops-oauth.ts', `warnings.push("The application's name is the one it gives itself. viz has not checked it.")`, 'warnings.push(`The application\'s name ("${client.name}") is the one it gives itself. viz has not checked it.`)']]],
  // Who asks, and what it is counted as (the same file, "who asks, and what it is counted as").
  ['D107: counts: every use spends one count', [['src/ratelimit.ts', '`${use}.${sentBy(req)}|${key}`', '`${sentBy(req)}|${key}`']]],
  ['D107: counts: whoever sends spends one count', [['src/ratelimit.ts', '`${use}.${sentBy(req)}|${key}`', '`${use}|${key}`']]],
  ['D107: counts: what another site\'s page asks for unseen is counted and answered', [['src/oauth-http.ts', "      if (authorizes && unseen(req)) return page(403", "      if (false && authorizes && unseen(req)) return page(403"]]],
  ['D107: counts: a frame of another site\'s page counts as a window', [['src/oauth-http.ts', "req.headers.get('Sec-Fetch-Mode') === 'navigate' && req.headers.get('Sec-Fetch-Dest') === 'document'", "req.headers.get('Sec-Fetch-Mode') === 'navigate'"]]],
  ['D107: counts: a page of a sibling host is taken for nobody\'s', [['src/ratelimit.ts', "site === 'cross-site' || site === 'same-site' ? 'other'", "site === 'cross-site' ? 'other'"]]],
  ['D107: a failure of the page is answered as the token endpoint\'s', [['src/oauth-http.ts', "    if (path === '/oauth/authorize') return page(500,", "    if (path === '/oauth/nothing') return page(500,"]]],
  // One approval per request, known by application and challenge (test/approve-once.test.ts).
  ['D107: once: a request is good again when its grant has ended', [['src/ops-oauth.ts', "DELETE FROM oauth_codes WHERE tenant = ? AND grant_id = ? AND used_at IS NULL'", "DELETE FROM oauth_codes WHERE tenant = ? AND grant_id = ?'"]]],
  ['D107: once: what a used code sealed is kept after its grant', [['src/ops-oauth.ts', "  t.run(\"UPDATE oauth_codes SET sealed = '' WHERE tenant = ? AND grant_id = ?\", t.tenant, g.id)\n", '']]],
  ['D107: once: another application\'s request with the same challenge is the same request', [['src/ops-oauth.ts', '(c.client_id = ? OR c.id IS NULL)', '(c.client_id = ? OR TRUE)']]],
  ['D107: once: an application that is no longer bound is another one', [['src/ops-oauth.ts', '(c.client_id = ? OR c.id IS NULL)', '(c.client_id = ?)']]],
  // A refusal at a limit says what would make room (test/earlier-connections.test.ts).
  ['D107: limits: a full tenant does not say what the application has', [['src/ops-oauth.ts', "'Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke.', atLimit(left))", "'Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke.')"]]],
  ['D107: limits: a tenant with no room for a key does not say what the application has', [['src/ops-oauth.ts', "'Delete keys or revoke grants that are no longer used.', atLimit(left))", "'Delete keys or revoke grants that are no longer used.')"]]],
  ['D107: limits: a tenant past its approvals an hour does not say what the application has', [['src/ops-oauth.ts', "'Wait, then approve again.', atLimit(left), {", "'Wait, then approve again.', {}, {"]]],
  ['D107: limits: a tenant with no room for a client answers in another shape', [['src/ops-oauth.ts', 'an application with no live grant gives way to a new one.\', atLimit([]))', 'an application with no live grant gives way to a new one.\')']]],
  ['D107: limits: what the key does not hold is not said at a limit', [['src/ops-oauth.ts', 'withheld: notGiven(req.scope, req.scope.filter((s) => mine.has(s))) })', 'withheld: [] })']]],
  // What a scope includes (test/oauth.test.ts).
  ['D107: includes: what a granted scope includes is said to be withheld', [['src/ops-oauth.ts', '  const withheld = notGiven(req.scope, granted)\n', '  const withheld = req.scope.filter((s) => !granted.includes(s))\n']]],
  ['D107: includes: the approval does not say what a granted scope includes', [['src/ops-oauth.ts', '  if (included.length) warnings.push(', '  if (false) warnings.push(']]],
  ['D107: includes: the text does not say what a scope includes', [['src/oauth-http.ts', "${OAUTH_SCOPE_INCLUDES[s].length > 0 ? `", "${false ? `"]]],
  ['D107: includes: a wider scope than was asked for can be chosen', [['src/ops-oauth.ts', 'const within = OAUTH_SCOPES.filter((s) => covers(req.scope, s))', 'const within = OAUTH_SCOPES.filter((s) => covers(req.scope, s) || req.scope.some((r) => OAUTH_SCOPE_INCLUDES[s].includes(r)))']]],
  ['D107: the text is silent about who made an application that registered itself', [['src/oauth-http.ts', "      : ['Made by:      viz does not know. Any program can give itself this name.']),", '      : []),']]],
  // (test/words-version.test.ts, where a later release answers, whose words are the third wording)
  ['D107: words: every grant is recorded under the current wording', [['src/oauth.ts', 'Math.min(r.words ?? 1, OAUTH_WORDS_VERSION)', 'OAUTH_WORDS_VERSION']]],
  ['D107: words: a wording that this release does not know is recorded', [['src/oauth.ts', 'Math.min(r.words ?? 1, OAUTH_WORDS_VERSION)', '(r.words ?? 1)']]],
  ['D107: words: a request that says no version is taken for a current one', [['src/oauth.ts', 'Math.min(r.words ?? 1, OAUTH_WORDS_VERSION)', 'Math.min(r.words ?? OAUTH_WORDS_VERSION, OAUTH_WORDS_VERSION)']]],
  ['D107: words: a request does not say in which words it was shown', [['src/oauth-http.ts', ', resource, words: OAUTH_WORDS_VERSION }', ', resource }']]],
  ['D107: words: anything is taken for a version', [['src/oauth.ts', '    if (r.words !== undefined && !(Number.isSafeInteger(r.words) && r.words >= 1)) return null\n', '']]],
  ['D107: words: the agent surface is told the current wording, not the grant\'s', [['src/ops-oauth.ts', 'wordsVersion: g.words_version,', 'wordsVersion: wordsShown({ words: 999 }),']]],
  ['D107: words: a grant from before the version was written is taken for a current one', [['src/schema.ts', 'words_version INTEGER NOT NULL DEFAULT 1', 'words_version INTEGER NOT NULL DEFAULT 3']]],
]

const only = process.argv[2]
let survived = 0
let n = 0
for (const [name, edits] of mutants) {
  if (only && !name.includes(only)) continue
  n++
  const originals = new Map()
  let applied = true
  for (const [file, from, to] of edits) {
    const current = originals.has(file) ? readFileSync(file, 'utf8') : (originals.set(file, readFileSync(file, 'utf8')), originals.get(file))
    if (!current.includes(from)) {
      applied = false
      break
    }
    writeFileSync(file, current.replace(from, to))
  }
  let failed = false
  let noResult = false
  let timedOut = false
  let detail = ''
  const cache = mkdtempSync(join(tmpdir(), 'viz-mutant-cache-'))
  if (applied) {
    try {
      // The generated document must follow its source, as it would in a real change.
      if (edits.some(([file]) => file === 'src/openapi.ts')) execSync('node scripts/gen-openapi.mjs', { stdio: 'pipe' })
      // coreutils `timeout` signals its whole process group, workerd included, so a hung mutant
      // leaves nothing running; 124 is its exit status on a timeout, 137 if it had to SIGKILL.
      execSync(`timeout -k 10 ${Number(process.env.MUTANT_TIMEOUT_S ?? 900)} npx vitest run --maxWorkers=2 --fsModuleCachePath ${cache} ${process.env.MUTANT_TESTS ?? ''}`, { stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
    } catch (e) {
      if (e.status === 124 || e.status === 137) timedOut = true
      const out = String(e.stdout ?? '') + String(e.stderr ?? '')
      const tests = /Tests\s+(\d+) failed/.exec(out)
      const files = [...new Set([...out.matchAll(/FAIL\s+(test\/[a-z0-9-]+\.test\.ts)/g)].map((m) => m[1].replace('test/', '').replace('.test.ts', '')))]
      // Only a test that ran and failed, or a run that hung past the timeout, kills a mutant. A
      // suite that crashed or was killed otherwise gave no result: reported as such and counted as
      // not killed (rerun it).
      if (timedOut) {
        failed = true
        detail = `no result within ${process.env.MUTANT_TIMEOUT_S ?? 900} s: the mutant hangs the suite`
      } else if (tests) {
        failed = true
        detail = `${tests[1]} failed: ${files.join(', ')}`
      } else noResult = true
    }
  }
  rmSync(cache, { recursive: true, force: true })
  for (const [file, text] of originals) writeFileSync(file, text)
  if (edits.some(([file]) => file === 'src/openapi.ts')) execSync('node scripts/gen-openapi.mjs', { stdio: 'pipe' })
  if (!applied) {
    console.log(`NOT APPLIED  ${name}`)
    survived++
  } else if (noResult) {
    console.log(`NO RESULT    ${name}  (the suite did not finish; rerun)`)
    survived++
  } else if (timedOut) console.log(`killed (timeout) ${name}  [${detail}]`)
  else if (failed) console.log(`killed       ${name}  [${detail}]`)
  else {
    console.log(`SURVIVED     ${name}`)
    survived++
  }
}
console.log(`\n${n - survived} of ${n} mutants killed`)
process.exit(survived ? 1 : 0)
