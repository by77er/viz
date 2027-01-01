// Mutation check: break one behaviour at a time, run the suite, expect it to FAIL, restore.
//   node scripts/mutants.mjs [substring of a mutant's name]
//   node scripts/mutants.mjs --check   runs nothing: every replacement still applies, once (deploy/ci/mutants-check.cjs)
//   MUTANT_TESTS='test/keys.test.ts' MUTANT_TIMEOUT_S=120 node scripts/mutants.mjs D88
// Each mutant runs with a module cache of its own (AGENTS.md: a shared cache can serve the previous
// mutant's code). A run that outlives MUTANT_TIMEOUT_S (default 900) is "killed (timeout)": the
// mutant made the suite hang, as mutation tools count it (review d83-keys-r4). A suite that crashes
// without a result is still "NO RESULT" and counts as not killed.
// A mutant is [name, [[file, from, to], ...]]; every replacement must apply or the mutant counts as not killed.
//
// It edits the sources in place (here and in ../contracts), so run it from control/ in a COPY
// of the repository outside any git work tree (AGENTS.md: a mutant caught in a commit ships).
// The copy needs control/ with node_modules, and most of the other components, whose own code the
// tests drive (the ruler, the MCP server, the janitor's parser of a retention record): leave out only
// `.git`. It refuses to run in a work tree.
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHECK = process.argv.includes('--check')
if (!CHECK) {
  try {
    execSync('git rev-parse --is-inside-work-tree', { stdio: 'pipe' })
    console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see the header of this file).')
    process.exit(2)
  } catch {
    // Not a work tree (or no git): a copy. Go on.
  }
}

const INVOKE_TENANT_CHECK = "if (this.tenant === '' || id.tenant !== this.tenant) throw new Problem(401, 'unauthenticated', 'The credential is not usable.', 'Use a key of a provisioned tenant.')"
const FROM_QUERY = [
  ['src/index.ts', "    if (url.searchParams.has('tenant')) throw tenantNotAccepted('query string')\n", ''],
  ['src/index.ts', 'env.TENANT.get(env.TENANT.idFromName(identity.tenant))', "env.TENANT.get(env.TENANT.idFromName(url.searchParams.get('tenant') ?? identity.tenant))"],
]

const mutants = [
  // ---- a tenant's streams registered before its senders write (D111); MUTANT_TESTS='test/streams.test.ts' ----
  ['streams (D111): never asked for a new tenant', [['src/tenant.ts', 'const registered = await askForStreams(this.streams, tenant, null)', 'const registered = true']]],
  ['streams (D111): a tenant is not made when its streams are not registered', [['src/tenant.ts', '      if (!registered) oweStreams(this, now)\n', "      if (!registered) throw new Error('its streams are not registered')\n"]]],
  ['streams (D111): a tenant is not made when viz-ingest refuses the call', [['src/streams.ts', '  } catch {\n    return false\n  } finally {', '  } finally {']]],
  ['streams (D111): a call that never ends is waited for without end', [['src/streams.ts', 'const answer = await Promise.race([rpc.register(tenant, pool), late])', 'const answer = await rpc.register(tenant, pool)']]],
  ['streams (D111): a new tenant whose streams are not registered owes nothing', [['src/tenant.ts', '      if (!registered) oweStreams(this, now)\n', '']]],
  ['streams (D111): two creations at once both make a first key', [['src/tenant.ts', '      mustBeNew() // again: another call may have made it meanwhile\n', '']]],
  ['streams (D111): not asked before a changed map is published, only by the alarm after it', [['src/tenant.ts', "if (op === 'settings.put' && input.params.section === 'pool' && !dryRun) {", 'if (false) {']]],
  ['streams (D111): not asked again after a map change, before or after', [
    ['src/tenant.ts', "if (op === 'settings.put' && input.params.section === 'pool' && !dryRun) {", 'if (false) {'],
    ['src/ops-settings.ts', "  if (section === 'pool') {\n    if (c.prepared === text)", "  if (section === 'pool') {\n    if (c.now > 0)"],
  ]],
  ['streams (D111): the shared pool is asked for, not the map of the change', [['src/tenant.ts', 'await askForStreams(this.streams, this.tenant, value)', 'await askForStreams(this.streams, this.tenant, null)']]],
  ['streams (D111): a map is not published when its streams are not registered', [['src/ops-settings.ts', '    else oweStreams(t, Date.now())\n', "    else throw new Problem(503, 'streams-not-registered', 'x', 'y')\n"]]],
  ['streams (D111): a map whose streams are not registered owes nothing', [['src/ops-settings.ts', '    if (c.prepared === text) settleStreams(t)\n    else oweStreams(t, Date.now())\n', '    settleStreams(t)\n']]],
  ['streams (D111): a map whose streams are registered is still owed', [['src/ops-settings.ts', '    if (c.prepared === text) settleStreams(t)\n    else oweStreams(t, Date.now())\n', '    oweStreams(t, Date.now())\n']]],
  ['streams (D111): a dry run asks', [['src/tenant.ts', "input.params.section === 'pool' && !dryRun) {", "input.params.section === 'pool') {"]]],
  ['streams (D111): a key disabled during the wait still makes the change', [['src/tenant.ts', '        await this.admit(id, op)\n        c.now', '        c.now']]],
  ['streams (D111): the alarm is not set for what is owed', [['src/tenant.ts', '    if (s !== null) deadlines.push(s)\n', '']]],
  ['streams (D111): the alarm does not ask', [['src/tenant.ts', "    await retryStreams(this) // last: a key's change never waits for viz-ingest\n", '']]],
  ['streams (D111): the alarm asks before it writes to KV', [['src/tenant.ts', "    await this.outbox.sendDue(this.outbox.taken())\n    await this.sendOwed()\n    await retryStreams(this) // last: a key's change never waits for viz-ingest\n", '    await retryStreams(this)\n    await this.outbox.sendDue(this.outbox.taken())\n    await this.sendOwed()\n']]],
  ['streams (D111): asked again before it is due', [['src/streams.ts', 'if (!due || due.note.at > Date.now()) return', 'if (!due) return']]],
  ['streams (D111): asked for ever', [['src/streams.ts', 'if (tries >= MAX_TRIES) {', 'if (false) {']]],
  ['streams (D111): the answer for an older map settles a newer one', [['src/streams.ts', '  if (owed(t)?.row !== due.row) return\n', '']]],
  // ---- the ten the task names ----
  ['tenant taken from a request parameter (?tenant=)', FROM_QUERY],
  ['tenant taken from a request parameter, and the Tenant object trusting what it is told', [
    ...FROM_QUERY,
    ['src/index.ts', 'await rpc.invoke(identity, match.route.op as OpName, input)', "await rpc.invoke({ ...identity, tenant: url.searchParams.get('tenant') ?? identity.tenant }, match.route.op as OpName, input)"],
    ['src/tenant.ts', INVOKE_TENANT_CHECK, ''],
    // (Since the review of D44 the object checks every identity's key; trusting what it is told is now this.)
    ['src/tenant.ts', '    const live = await this.resolveKey(id.tenant, id.keyId)\n', "    const live = { subject: id.subject, kind: id.kind as 'key', name: id.name ?? '', scopes: id.scopes }\n"],
  ]],
  ['secret stored in clear', [['src/ops-keys.ts', 't.tenant, keyId, id, sha256Hex(secret))', 't.tenant, keyId, id, secret)']]],
  ['list returning the stored secret material', [['src/ops-keys.ts', '    prefix: `viz_${row.key_id}`,', "    prefix: `viz_${row.key_id}`,\n    secretSha256: t.one<{ s: string }>('SELECT secret_sha256 AS s FROM key_secrets WHERE tenant = ? AND key_id = ?', t.tenant, row.key_id)?.s ?? null,"]]],
  ['base-revision check skipped on patch', [['src/ops-dashboards.ts',
    "  if (base !== dash.revision) throw staleProblem(t, dash, base)\n  const before = specAt(t, dash.id, dash.head)\n  const r = applyPatch(before, ops, { baseRevision: base })",
    "  const before = specAt(t, dash.id, dash.head)\n  const r = applyPatch(before, ops, { baseRevision: dash.revision })"]]],
  ['apply without the apply scope', [['src/routes.ts', "'proposals.apply', D_APPLY)", "'proposals.apply', D_WRITE)"]]],
  ['agent self-apply allowed', [['src/ops-proposals.ts', '  if (!mayApply(t, c)) {\n    const own', '  if (false) {\n    const own']]],
  ['proposal applied against a moved dashboard without the rebase check', [['src/ops-proposals.ts', 'if (ev.needsRebase) {', 'if (false) {']]],
  ['mutation not atomic with its audit row: a failure part-way, then a retry, leaves a change with no entry', [
    ['src/tenant.ts', 'const result = this.transaction(() => {\n        const audits', 'const result = (() => {\n        const audits'],
    ['src/tenant.ts', "        return r\n      })\n      return { result, committed: true }", "        return r\n      })()\n      return { result, committed: true }"],
  ]],
  ['KV written before the transaction commits', [['src/outbox.ts',
    '    this.queued.add(name)\n',
    '    if (value !== null) void t.kv.put(name, JSON.stringify(value)).catch(() => {})\n    this.queued.add(name)\n']]],
  ['soft-deleted dashboard still listed', [['src/ops-dashboards.ts', "'deleted_at IS NOT NULL' : 'deleted_at IS NULL'", "'deleted_at IS NOT NULL' : '1 = 1'"]]],
  // ---- further ones ----
  ['the default webhook may be any https URL', [['src/ops-settings.ts', 'const problem = webhookUrlProblem(o.webhookUrl)', "const problem = String(o.webhookUrl).startsWith('https:') ? null : webhookUrlProblem(o.webhookUrl)"]]],
  ['dry run commits', [['src/tenant.ts', '        if (c.dryRun) throw new Rollback(r)\n', '']]],
  ['a mutation without an audit row (owner change), structural guard removed', [
    ['src/tenant.ts', "        if (written !== 1) throw new Error(`${written} audit rows for one mutation`)\n", ''],
    ['src/ops-dashboards.ts', "  t.audit(c.actor, c.now, 'dashboard.owner', 'dashboard', dash.id, { owner: dash.owner }, { owner })\n", ''],
  ]],
  ['disabled key still accepted by the Tenant object', [['src/tenant.ts', 'WHERE s.tenant = ? AND s.key_id = ? AND k.disabled = 0', 'WHERE s.tenant = ? AND s.key_id = ?']]],
  ['disabled key published to KV as enabled', [['src/ops-keys.ts', 'disabled: row.disabled === 1, ...(end', 'disabled: false, ...(end']]],
  ['old secret kept in KV after a rotation without overlap', [['src/ops-keys.ts', "t.all<{ key_id: string }>('SELECT key_id FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)) t.publish(`key:${s.key_id}`, null, c.now)", "[] as { key_id: string }[]) t.publish(`key:${s.key_id}`, null, c.now)"]]],
  ['key deleted without its name as confirmation', [['src/ops-keys.ts', 'if (confirm !== row.name) {', 'if (false) {']]],
  ['last admin key may be disabled or deleted', [['src/ops-keys.ts', "  if (!rule) return\n  throw new Problem(409, 'last-admin-key', `Cannot ${verb}", "  if (!rule || now > 0) return\n  throw new Problem(409, 'last-admin-key', `Cannot ${verb}"]]],
  ['usage accepted for another tenant', [['src/tenant.ts', "if (this.tenant === '' || tenant !== this.tenant) return { accepted: 0, unknown: batch.length }", '']]],
  ['rebase check ignores edits made underneath (only failing ops count)', [['src/ops-proposals.ts', 'const conflicts = [...new Set(underneath.filter((u) => mine.some((m) => overlaps(m, u.prefix))).map((u) => u.path))]', 'const conflicts: string[] = []']]],
  ['expired proposal can still be applied', [['src/ops-proposals.ts', "(row.status === 'open' && row.expires_at <= now ? 'expired' : row.status)", '(now > 0 ? row.status : row.status)']]],
  ['partial apply applies every change', [['src/ops-proposals.ts', 'chosen = all.filter((ch) => (b.changes as string[]).includes(ch.name))', 'chosen = all']]],
  ['proposer not recorded on the applied revision', [['src/ops-proposals.ts', "{ kind: 'apply', message, proposal: row.id, proposedBy: by }", "{ kind: 'apply', message, proposal: row.id }"]]],
  ['an agent with the apply scope may write directly', [['src/ops-dashboards.ts', "return c.id.kind !== 'agent' || general(t).agentsMayApply", 'return true']]],
  ['If-Match ignored', [['src/ops-dashboards.ts', 'const fromHeader = c.input.ifMatch', 'const fromHeader = undefined as string | undefined']]],
  ['pool epoch not bumped when spread grows', [['src/ops-settings.ts', 'epoch: spread === before.spread ? before.epoch : before.epoch + 1', 'epoch: before.epoch']]],
  ['pool slot-count change not refused', [['src/ops-settings.ts', "  if (slots !== before.slots) throw unsupported('the number of slots')\n", '']]],
  ['shortening retention needs no confirmation', [['src/ops-settings.ts', 'if (shorter.length && !confirmShorter) {', 'if (false) {']]],
  ['a statement that does not name the tenant', [['src/ops-audit.ts', "FROM audit WHERE tenant = ? AND id = ?`, t.tenant, c.input.params.entry!)", "FROM audit WHERE id = ?`, c.input.params.entry!)"]]],
  ['alarm left set when there is nothing to do', [['src/tenant.ts', ': this.ctx.storage.deleteAlarm()', ': Promise.resolve()']]],
  ['CORS answers any origin', [['src/index.ts', 'if (!origin || !allowed.includes(origin)) return', 'if (!origin) return']]],
  ['a route without documentation', [['src/openapi.ts', "  'GET /audit/{entry}': { summary: 'Read one audit entry', scopes: ADMIN, ok: [200, 'The entry', ref('AuditEntry')], errors: [404] },\n", '']]],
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
  ['versioned: migration 2 declared forward-only (readableFrom 2)', [['src/schema.ts', "      readableFrom: 1,\n      up: (sql) => {\n        if (!columnsOf(sql, 'proposals')", "      readableFrom: 2,\n      up: (sql) => {\n        if (!columnsOf(sql, 'proposals')"]]],
  ['versioned: released migration 2 edited in place (the column is not added)', [['src/schema.ts', "if (!columnsOf(sql, 'proposals').has('spec')) sql.exec(V2)", 'void columnsOf']]],
  ['health: /healthz is not served (or needs a credential)', [['src/index.ts', "      if (pathname === HEALTH_PATH) return answerHealth(req, env, BINDINGS, () => healthLines(env))\n", '']]],
  // 59–65: the service surface (contracts/control.ts) and the notification settings it serves.
  ['service: notificationTarget answers for any tenant (the tenant check dropped)', [['src/tenant.ts', "    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }\n    return notificationTarget(this)", "    if (this.tenant === '') return { v: 1, status: 'not_provisioned' }\n    return notificationTarget(this)"]]],
  ['service: serviceKey issues for any tenant (the tenant check dropped)', [['src/tenant.ts', "    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }\n    if (!Object.hasOwn(SERVICE_KEYS, service))", "    if (this.tenant === '') return { v: 1, status: 'not_provisioned' }\n    if (!Object.hasOwn(SERVICE_KEYS, service))"]]],
  ['service: the webhook secret is stored in the settings value (so reads and the audit log carry it)', [['src/ops-settings.ts', 'return { value: { email: email as string[], webhookUrl, webhookFormat: format, sendResolved: o.sendResolved !== false, webhookSecretSetAt: setAt }, secret, ignored }', 'return { value: { email: email as string[], webhookUrl, webhookFormat: format, sendResolved: o.sendResolved !== false, webhookSecretSetAt: setAt, ...(typeof secret === \'string\' ? { webhookSecret: secret } : {}) } as NotificationsValue, secret, ignored }']]],
  ['service: a webhook secret follows the webhook to a new URL', [['src/ops-settings.ts', '} else if (webhookUrl !== null && webhookUrl === before.webhookUrl && before.webhookSecretSetAt !== null) {', '} else if (webhookUrl !== null && before.webhookSecretSetAt !== null) {']]],
  ['service: a service key a person disabled is replaced (access the tenant withdrew comes back)', [['src/ops-keys.ts', "  if (row && row.disabled === 1) return { v: 1, status: 'disabled', name }\n", '']]],
  ['service: a rotation keeps the previous secret live', [['src/ops-keys.ts', "  t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)\n  const { keyId, secret } = mint()", "  const { keyId, secret } = mint()"]]],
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
  ['oauth: the audience is not checked (a token for another resource is accepted)', [['src/ops-oauth.ts', "  if (!sameResource(resource, g.resource) || !grantServed(t.oauth, g)) return inactive('audience')", "  if (!grantServed(t.oauth, g)) return inactive('audience')"]]],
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
    "    if (typeof id.keyId !== 'string') throw new Problem(401, 'unauthenticated', 'Only an API key is accepted here.', 'Send \"Authorization: Bearer viz_<keyId>_<secret>\".')\n    // The key must still be live here, whatever KV or a cache said a moment ago.\n    const live = await this.resolveKey(id.tenant, id.keyId)\n    if (!live) throw new Problem(401, 'unauthenticated', 'The API key is disabled, expired or deleted.', 'Use a key that is enabled and not expired.')\n    if ('status' in live) throw schemaProblem(live)\n    const identity: Identity = { ...id, ...live }",
    "    let identity: Identity = id\n    if (id.keyId !== undefined) {\n      const live = await this.resolveKey(id.tenant, id.keyId)\n      if (!live) throw new Problem(401, 'unauthenticated', 'The API key is disabled, expired or deleted.', 'Use a key that is enabled and not expired.')\n      if ('status' in live) throw schemaProblem(live)\n      identity = { ...id, ...live }\n    }"]]],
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
  ['review m-2: a body without Content-Length is read whole before its size is checked', [['../contracts/body.ts', '    if (size > max) {\n      await reader.cancel().catch(() => {})\n      return null\n    }\n    chunks.push(value)', '    chunks.push(value)'], ['../contracts/body.ts', '  if (chunks.length === 1) return chunks[0]!\n', '  if (size > max) return null\n  if (chunks.length === 1) return chunks[0]!\n']]],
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
  ["signals review B-1: shortening is judged only on the fields both values name (the fix undone)", [["src/ops-settings.ts", "  const shorter = KEPT_KEYS.filter((k) => keptDays(out, k) < keptDays(before, k))", "  const shorter = KEPT_KEYS.filter((k) => before[k] !== undefined && out[k] !== undefined && out[k]! < before[k]!)"]]],
  ["signals review B-1: a field left out counts as unchanged (a PUT that drops trace_days or log_days passes)", [["src/ops-settings.ts", "  const shorter = KEPT_KEYS.filter((k) => keptDays(out, k) < keptDays(before, k))", "  const shorter = KEPT_KEYS.filter((k) => (out[k] ?? keptDays(before, k)) < keptDays(before, k))"]]],
  ["signals review B-1: a signal set for the first time is not compared with its default", [["src/ops-settings.ts", "  const shorter = KEPT_KEYS.filter((k) => keptDays(out, k) < keptDays(before, k))", "  const shorter = KEPT_KEYS.filter((k) => before[k] !== undefined && keptDays(out, k) < before[k]!)"]]],
  ["signals review B-1: control's signal default is 29 days, the janitor's 30 (they drift: shortenings pass)", [['src/ops-settings.ts', 'log_days: 30, trace_days: 30 }', 'log_days: 29, trace_days: 29 }']]],
  ["signals review B-1: control's signal default is 31 days, the janitor's 30 (they drift: lengthenings refused)", [['src/ops-settings.ts', 'log_days: 30, trace_days: 30 }', 'log_days: 31, trace_days: 31 }']]],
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
  // ---- D70, answers and counts (24 December 2026); tests: test/oauth-answers.test.ts, test/ratelimit.test.ts ----
  ["rate limit (D70) answers and counts: one count for every use of a network", [["src/ratelimit.ts", "[name, `${use}|${key}`]", "[name, key]"]]],
  ["rate limit (D70) answers and counts: a count for each sender a request claims", [["src/ratelimit.ts", "[name, `${use}|${key}`]", "[name, `${use}.${req.headers.get('Sec-Fetch-Site')}|${key}`]"]]],
  ["rate limit (D70) answers and counts: what nobody sees is served and counted", [["src/oauth-http.ts", "if (authorizes && unseen(req)) return", "if (false) return"]]],
  ["rate limit (D70) answers and counts: a window of another site is refused too", [["src/oauth-http.ts", "/^(cross-site|same-site)$/.test(req.headers.get('Sec-Fetch-Site') ?? '') && !(", "/^(cross-site|same-site)$/.test(req.headers.get('Sec-Fetch-Site') ?? '') || ("]]],
  ["rate limit (D70) answers and counts: every scope that is not offered is named", [["src/oauth.ts", "unknown.find((w) => SCOPE_SHAPED.test(w)) ?? null", "unknown.join(' ')"]]],
  ["rate limit (D70) answers and counts: error_description keeps every character", [["src/oauth-http.ts", "description.replace(/[^\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]/g, '')", "description"]]],
  ["rate limit (D70) answers and counts: a repeated parameter is named whatever it is called", [["src/oauth-http.ts", "FORM_PARAMS.has(k) ? `The parameter ${k}` : 'A parameter'", "`The parameter ${k}`"]]],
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
  ['D88 r5: no limit check before the put (a refusal is only a retry)', [['src/outbox.ts', '          const broken = kvLimitBroken(row)\n', '          const broken = null as string | null\n']]],
  ['D88 r5: a write KV threw on is set aside (a transient failure loses the write)', [['src/outbox.ts', '            this.pause(row)\n', "            this.setAside(row, 'KV threw')\n"]]],
  ['D88 r6: a setting KV cannot take is never set aside (it waits for ever)', [['src/outbox.ts', 'if (broken !== null && row.seq !== aside) {', 'if (broken !== null && row.seq !== aside && isKey(name)) {']]],
  ['D88 r5: a key record set aside is dropped, not deleted (the old record stays live)', [['src/outbox.ts', '    const toDelete = isKey(row.kv_key) && ', '    const toDelete = false && ']]],
  ['D88 r5: a set-aside is not audited', [['src/outbox.ts', "      t.audit(SYSTEM, Date.now(), 'kv.refused', 'outbox', String(row.seq), null, {", "      void (SYSTEM, Date.now(), 'kv.refused', 'outbox', String(row.seq), null, {"]]],
  ['D88 r5: kv state hides a refusal', [['src/outbox.ts', "            state = 'refused'\n", '']]],
  ['D88 r5: a failed delete is retried at once, for ever (the hanging mutant of round 4)', [['src/outbox.ts', '            this.pause(row)\n', '            if (row.value === null) continue\n            this.pause(row)\n']]],
  ['D88 r5: a set-aside leaves the row in place (each row is set aside at most once in a run)', [['src/outbox.ts', "      if (toDelete) t.run('UPDATE outbox SET value = NULL", "      if (toDelete) t.run('UPDATE outbox SET value = value"]]],
  ['D88 r5: no such bound, and a set-aside leaves the row in place (expected: killed (timeout))', [
    ['src/outbox.ts', "      if (toDelete) t.run('UPDATE outbox SET value = NULL, expiration = NULL", "      if (toDelete) t.run('UPDATE outbox SET value = value, expiration = expiration"],
    ['src/outbox.ts', 'if (broken !== null && row.seq !== aside) {', 'if (broken !== null) {'],
  ]],
  // ---- the round-5 review's survivors (design/reviews/d83-keys-r5.md, N5-2 and N5-4) ----
  ['D88 RV5-1: a key of exactly 512 bytes counts as over the limit', [['src/outbox.ts', 'if (bytes(row.kv_key) > KV_LIMITS.keyBytes)', 'if (bytes(row.kv_key) >= KV_LIMITS.keyBytes)']]],
  ['D88 RV5-2: no value-size check', [['src/outbox.ts', "  if (row.value !== null && bytes(row.value) > KV_LIMITS.valueBytes) return `value of ${bytes(row.value)} bytes, over KV's ${KV_LIMITS.valueBytes}`\n", '']]],
  ['D88 RV5-5: create checks now + 3650 days, not the 2038 bound', [['src/ops-keys.ts', '  if (expiresAt > maxExpiryMs(now)) {', '  if (expiresAt > now + MAX_EXPIRY_DAYS * 86_400_000) {']]],
  // ---- D89 (design/reviews/d89-retention*.md), R1 to R7 as control/README.md lists them, written down here when
  // the keys branch merged D89 (they had been applied by hand): run with MUTANT_TESTS='test/retention-apply.test.ts test/settings.test.ts' ----
  ['D89 R1: a maintenance request that cannot be sent holds up the records', [['src/tenant.ts', 'const kv = names.length ? await this.outbox.send(names) : null', "await this.sendOwed()\n    const owed = this.one('SELECT 1 AS x FROM tenant_meta WHERE tenant = ? AND k = ?', this.tenant, MAINT_OWED)\n    const kv = names.length === 0 ? null : owed ? 'pending' : await this.outbox.send(names)"]]],
  ['D89 R2: the published retention row owes nothing', [['src/tenant.ts', 'if (name === `retention:${this.tenant}`) this.oweMaintenance(value)', 'void name, void value']]],
  ['D89 R3: a failed send deletes the owed row', [['src/tenant.ts', "      } catch {\n        return\n      }\n    }\n    // Only what was sent", "      } catch {\n        // ignored\n      }\n    }\n    // Only what was sent"]]],
  ['D89 R4: the alarm ignores an owed request', [['src/tenant.ts', "    if (this.one('SELECT 1 AS x FROM tenant_meta WHERE tenant = ? AND k = ?', t, MAINT_OWED)) deadlines.push(Date.now() + MAINT_RETRY_MS)\n", '']]],
  ["D89 R5: the record published without its revision", [["src/ops-settings.ts", "{ metric_samples_days, ...(value as Record<string, number>), revision: version + 1 }", "{ metric_samples_days, ...(value as Record<string, number>) }"]]],
  ['D89 R6: the request sent without retentionRevision', [['src/tenant.ts', ', ...(revision > 0 ? { retentionRevision: revision } : {}) }', ' }']]],
  ['D89 R7: the owed revision is the latest, not the highest (expected to survive: equivalent while records of one name land in order)', [['src/tenant.ts', 'String(Math.max(before, revision))', 'String(revision)']]],
  // ---- D114: who may apply, and what a name, a body and a patch may be ----
  ['D114 agents: one agent applies what another wrote', [['src/ops-proposals.ts', '  if (!mayApply(t, c)) {\n    const own', '  if (!mayApply(t, c) && (by.subject === c.id.subject || editors.some((e) => e.subject === c.id.subject))) {\n    const own']]],
  ['D114 body: nested as deep as the sender likes', [['src/index.ts', 'if (deeperThan(body, MAX_BODY_DEPTH)) throw', 'if (false) throw']]],
  ['D114 body: each change of a proposal has a count of its own for what it copies', [['src/ops-proposals.ts', 'applyOps(doc, ch.ops, copies)', 'applyOps(doc, ch.ops)']]],
  ['D114 body: copies are not counted', [['../dashboard/src/patch.ts', 'if (root.copies.used > MAX_PATCH_COPIED) throw', 'if (false) throw']]],
  ['D114 body: a patch nests as deep as it likes', [['../dashboard/src/patch.ts', 'if (deeperThan(value, MAX_PATCH_DEPTH - at.length)) throw', 'if (false) throw']]],
  ['D114 names: any character is taken', [['src/util.ts', 'const unseen = s === undefined ? null : UNSEEN.exec(s)', 'const unseen = null as RegExpExecArray | null']]],
  ['D114 names: only control characters are refused', [['src/util.ts', '(?![\\u{FE00}-\\u{FE0F}])${INVISIBLE_CLASS}|[\\p{Zl}\\p{Zp}${BLANK_SIGNS}]', '[\\p{Cc}]']]],
  ['D114 names: a sign that shows as an empty cell is taken', [['src/util.ts', '[\\p{Zl}\\p{Zp}${BLANK_SIGNS}]', '[\\p{Zl}\\p{Zp}]']]],
  ['D114 names: a dashboard\'s owner may be any text', [['src/ops-dashboards.ts', "nameStr(b.owner, 'owner', { max: 80 })!", "str(b.owner, 'owner', { max: 80 })!"]]],
  // ---- D114: when a secret ends ----
  ['D114 end: the record does not say when its secret ends', [['src/ops-keys.ts', '...(end === null ? {} : { expiresAt: end }) }', '}']]],
  ['D114 end: a record with less than a minute to go is removed at once', [['src/outbox.ts', '  if (left <= 0) return null\n', '  if (left < 61) return null\n']]],
  ['D114 end: a record with less than a minute to go is written with an expiration KV refuses', [['src/outbox.ts', 'return Math.max(row.expiration, Math.ceil(now / 1000) + KV_NEAREST_EXPIRATION_S)', 'return row.expiration']]],
  ['D114 end: a record that does not say its end outlives it', [['src/outbox.ts', "  if ((JSON.parse(row.value) as { expiresAt?: number }).expiresAt === undefined) return left < 61 ? null : row.expiration\n", '']]],
  ['D114 end: the later of the overlap and the expiry', [['src/ops-keys.ts', 'const end = ends.length ? Math.min(...ends) : null', 'const end = ends.length ? Math.max(...ends) : null']]],
  // ---- D114 (d): from storage to KV (src/outbox.ts) ----
  ['D114 queue: an older record of the name goes on waiting', [['src/outbox.ts', "    t.run('DELETE FROM outbox WHERE tenant = ? AND kv_key = ?', t.tenant, name)\n", '']]],
  ['D114 queue: a record queued during a write goes with the one that was written', [['src/outbox.ts', "    t.transaction(() => {\n      this.landed(row.kv_key, row.value)\n      t.run('DELETE FROM outbox WHERE tenant = ? AND kv_key = ? AND seq <= ?', t.tenant, row.kv_key, row.seq)", "    t.transaction(() => {\n      this.landed(row.kv_key, row.value)\n      t.run('DELETE FROM outbox WHERE tenant = ? AND kv_key = ? AND seq <= ?', t.tenant, row.kv_key, row.seq + 1e9)"]]],
  ['D114 queue: two writes of one name at once', [['src/outbox.ts', '    let run = this.writing.get(name)\n', '    let run: Promise<KvState> | undefined\n']]],
  ['D114 queue: the record is read before the wait for a lane', [['src/outbox.ts', "      while (this.newest(name)) {\n        await this.lane(isKey(name))\n        try {\n          // Read again: a newer record may have taken its place while this one waited for a lane.\n          const row = this.newest(name)\n", "      for (let row = this.newest(name); row; row = this.newest(name)) {\n        await this.lane(isKey(name))\n        try {\n"]]],
  ['D114 queue: a row goes before KV has it', [['src/outbox.ts', 'if (broken === null && (await this.put(row))) {\n            this.done(row)\n', 'if (broken === null && (this.done(row), await this.put(row))) {\n']]],
  ['D114 queue: one write at a time for all names', [['src/outbox.ts', 'const LANES = 5\n', 'const LANES = 1\n']]],
  ['D114 queue: as many writes at once as there are names', [['src/outbox.ts', 'const LANES = 5\n', 'const LANES = 1000\n']]],
  ['D114 queue: a lane goes to the oldest key', [['src/outbox.ts', 'this.newestNext ? this.keys.pop() : this.keys.shift()', 'this.keys.shift()']]],
  ['D114 queue: a lane goes to the newest key', [['src/outbox.ts', 'this.newestNext ? this.keys.pop() : this.keys.shift()', 'this.keys.pop()']]],
  ['D114 queue: settings go before keys', [['src/outbox.ts', '    if (this.keys.length > 0) {\n', '    if (this.others.length > 0) next = this.others.shift()\n    else if (this.keys.length > 0) {\n']]],
  ['D114 queue: a new object writes at once over what may still be on its way', [['src/outbox.ts', 'this.quietUntil = Date.now() + QUIET_MS', 'this.quietUntil = 0']]],
  ['D114 queue: a refused name is tried again at once', [['src/outbox.ts', 'const FIRST_PAUSE_MS = 1_000', 'const FIRST_PAUSE_MS = 0']]],
  ['D114 queue: the pause does not grow', [['src/outbox.ts', ' * 2 ** Math.min(row.tries, 10)', '']]],
  ['D114 queue: the pause grows without end', [['src/outbox.ts', 'Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.min(row.tries, 10))', 'FIRST_PAUSE_MS * 2 ** Math.min(row.tries, 10)']]],
  ['D114 queue: a request leaves a refused record to the alarm at once', [['src/outbox.ts', '        if (again >= until) return ', '        if (again > 0) return ']]],
  ['D114 queue: a request tries again after its own pause, though the alarm has just been refused', [['src/outbox.ts', '        if (again <= Date.now()) break\n        await sleep(again - Date.now())\n', '        await sleep(again - Date.now())\n        break\n']]],
  ['D114 queue: a request waits for KV however long it takes', [['src/outbox.ts', 'const REQUEST_WAITS_MS = 3_000', 'const REQUEST_WAITS_MS = 60_000']]],
  ['D114 queue: a request asks over and over whether a slow write is done', [['src/outbox.ts', "      const state = await within(until - Date.now(), this.write(name))\n      if (state === undefined) return 'pending' // KV is still at it, and the write goes on\n", "      const state = (await within(until - Date.now(), this.write(name))) ?? 'pending'\n"]]],
  ['D114 queue: the alarm is set for the time a row of an older release has, which is 0', [['src/tenant.ts', 'setAlarm(Math.max(Date.now(), Math.min(...deadlines)))', 'setAlarm(Math.min(...deadlines))']]],
  ['D114 queue: nothing arms the alarm for what waits', [['src/tenant.ts', '    if (o !== null) deadlines.push(o)\n', '']]],
  ['D114 queue: the alarm tries every name, due or not', [['src/outbox.ts', "'SELECT kv_key FROM outbox WHERE tenant = ? AND retry_at <= ? ORDER BY retry_at LIMIT ?', this.t.tenant, Date.now(), ALARM_NAMES", "'SELECT kv_key FROM outbox WHERE tenant = ? AND retry_at <= ? ORDER BY retry_at LIMIT ?', this.t.tenant, 1e15, ALARM_NAMES"]]],
  ['D114 queue: one alarm takes on any number of names', [['src/outbox.ts', 'const ALARM_NAMES = 500', 'const ALARM_NAMES = 100_000']]],
  ['D114 queue: an alarm waits for its writes however long they take', [['src/outbox.ts', 'const ALARM_WAITS_MS = 10_000', 'const ALARM_WAITS_MS = 600_000']]],
  ['D114 queue: what a rolled-back change queued is left for the next request', [['src/tenant.ts', '      this.outbox.backTo(before) // rolled back with the rest\n', '']]],
  ['D114 queue: the queue is counted for every change', [['src/outbox.ts', "    this.queued.add(name)\n", "    this.queued.add(name)\n    t.one('SELECT COUNT(*) AS n, MIN(created_at) AS m FROM outbox WHERE tenant = ?', t.tenant)\n"]]],
  // ---- D114 (e): what is kept, and what gives way (src/kept.ts) ----
  ['D114 kept: the oldest revisions go first, however long they were current', [['src/kept.ts', 'grid: grid(r.at, kept[i + 1]?.at ?? r.at)', 'grid: 0']]],
  ['D114 kept: the revisions that were current for the shortest time go first, those in the place of others too', [['src/kept.ts', 'grid: grid(r.at, kept[i + 1]?.at ?? r.at)', 'grid: (kept[i + 1]?.at ?? r.at) - r.at']]],
  ['D114 kept: the newest revisions go with the rest', [['src/kept.ts', 'newest: i >= kept.length - t.caps.newestRevisions', 'newest: false']]],
  ['D114 kept: what an open proposal is based on may go', [['src/kept.ts', 'new Set([dash.head, ...bases])', 'new Set([dash.head])']]],
  ['D114 kept: what a dashboard was at the end of a day or a week may go', [['src/kept.ts', 'for (const moment of moments(now)) stays', 'for (const moment of [] as number[]) stays']]],
  ['D114 kept: the moments are counted back from now', [['src/kept.ts', 'for (const moment of moments(now)) stays', 'for (const moment of [1, 7, 30].map((d) => now - d * DAY_MS)) stays']]],
  ['D114 kept: only the last five days stay', [['src/kept.ts', 'const STAYS_DAYS = 7', 'const STAYS_DAYS = 5']]],
  ['D114 kept: only what it was four weeks back stays', [['src/kept.ts', 'const STAYS_WEEKS = 5', 'const STAYS_WEEKS = 4']]],
  ['D114 kept: only what the changed dashboard\'s proposals are based on stays, for every dashboard', [['src/kept.ts', 'thin(t, d, now, bases.get(d.id) ?? [], want, left)', 'thin(t, d, now, bases.get(dash.id) ?? [], want, left)']]],
  ['D114 kept: of a dashboard with several open proposals one base stays', [['src/kept.ts', 'bases.set(p.dashboard, [...(bases.get(p.dashboard) ?? []), p.base])', 'bases.set(p.dashboard, [p.base])']]],
  ['D114 kept: the purge reads all the proposals for each dashboard', [['src/schema.ts', 'CREATE INDEX IF NOT EXISTS proposals_of ON proposals (tenant, dashboard, status);\n', '']]],
  ['D114 kept: the open proposals are read again for every dashboard', [['src/kept.ts', 'bases ??= openBases(t)', 'bases = openBases(t)']]],
  ['D114 kept: one change removes any number of revisions', [['src/kept.ts', '    left -= gone.numbers.length\n', '']]],
  ['D114 kept: dashboards in use are given up with the deleted ones', [['src/kept.ts', 'FROM dashboards WHERE tenant = ? AND deleted_at IS NOT NULL\n', 'FROM dashboards WHERE tenant = ?\n']]],
  ['D114 kept: revisions past their number stay', [['src/kept.ts', '    if (count > 0) take(dash, { count })\n', '']]],
  ['D114 kept: a full tenant refuses a change while there is history to remove', [['src/kept.ts', '  for (const d of history) {\n', '  for (const d of [] as typeof history) {\n']]],
  ['D114 kept: history goes from the dashboard with the least first', [['src/kept.ts', 'ORDER BY history DESC, id`', 'ORDER BY history, id`']]],
  ['D114 kept: a tenant may hold any number of bytes', [['src/kept.ts', "  if (over <= 0 || left <= 0) return removed\n  const used = ", "  if (over < Infinity) return removed\n  const used = "]]],
  ['D114 kept: the bytes of a deleted dashboard count until it is purged', [['src/kept.ts', "'SELECT SUM(bytes) AS n FROM dashboards WHERE tenant = ? AND deleted_at IS NULL'", "'SELECT SUM(bytes) AS n FROM dashboards WHERE tenant = ?'"]]],
  ['D114 kept: a deleted dashboard counts as one until it is purged', [['src/kept.ts', "'SELECT COUNT(*) AS n FROM dashboards WHERE tenant = ? AND deleted_at IS NULL'", "'SELECT COUNT(*) AS n FROM dashboards WHERE tenant = ?'"]]],
  ['D114 kept: a dashboard is restored past the number a tenant may have', [['src/ops-dashboards.ts', "c.input.params.dashboard!, 'deleted')\n  requireRoomForDashboard(t)\n", "c.input.params.dashboard!, 'deleted')\n"]]],
  ['D114 kept: a dashboard is restored past the bytes a tenant may have', [['src/ops-dashboards.ts', 'const gone = goneOf(makeRoom(t, dash, c.now))\n  t.audit(c.actor, c.now, \'dashboard.restore\'', 'const gone = {}\n  t.audit(c.actor, c.now, \'dashboard.restore\'']]],
  ['D114 kept: any number of deleted dashboards is kept', [['src/ops-dashboards.ts', '  trimDeleted(t, c.now)\n', '']]],
  ['D114 kept: the ones deleted first are given up first', [['src/kept.ts', 'ORDER BY deleted_at - created_at DESC, id', 'ORDER BY deleted_at DESC, id']]],
  ['D114 kept: deleted dashboards are counted, not weighed', [['src/kept.ts', "       WHERE n > ? OR held > ?)`,\n    now, t.tenant, t.tenant, t.caps.maxDeletedDashboards, t.caps.maxTenantBytes,", "       WHERE n > ? OR held > ?)`,\n    now, t.tenant, t.tenant, t.caps.maxDeletedDashboards, 1e15,"]]],
  ['D114 kept: a deletion promises 30 days, whatever is given up', [['src/ops-dashboards.ts', "iso(loadDashboard(t, dash.id, 'deleted').purge_at)", 'iso(c.now + DELETED_RETENTION_DAYS * DAY_MS)']]],
  ['D114 kept: the audit log does not say which revisions went', [['src/ops-dashboards.ts', 'Object.keys(removed).length > 0 ? { revisionsRemoved: removed } : {}', '{}']]],
  ['D114 kept: one proposer may have any number of open proposals', [['src/kept.ts', 'mine.n >= caps.maxOpenProposalsPerKey)', 'false)']]],
  ['D114 kept: one proposer may have open proposals of any size', [['src/kept.ts', 'p.proposer !== null && myBytes > caps.maxOpenProposalBytesPerKey)', 'false)']]],
  ['D114 kept: a tenant may have any number of open proposals', [['src/kept.ts', 'all.n >= caps.maxOpenProposals)', 'false)']]],
  ['D114 kept: a tenant may have open proposals of any size', [['src/kept.ts', 'if (all.bytes + p.bytes > caps.maxOpenProposalBytes)', 'if (false)']]],
  ['D114 kept: an edit counts in full, not by what it adds', [['src/ops-proposals.ts', 'proposer: c.actor.subject === by.subject ? by.subject : null, more: 0, bytes: bytes - existing.bytes })\n    t.run(\'UPDATE proposals SET message', 'proposer: c.actor.subject === by.subject ? by.subject : null, more: 0, bytes })\n    t.run(\'UPDATE proposals SET message']]],
  ['D114 kept: what a reviewer adds counts against the proposer', [['src/ops-proposals.ts', 'proposer: c.actor.subject === by.subject ? by.subject : null, more: 0, bytes: bytes - existing.bytes })\n    t.run(\'UPDATE proposals SET message', 'proposer: by.subject, more: 0, bytes: bytes - existing.bytes })\n    t.run(\'UPDATE proposals SET message']]],
  ['D114 kept: past a limit not even a smaller proposal is taken', [['src/kept.ts', '  if (p.more === 0 && p.bytes <= 0) return\n', '']]],
  ['D114 kept: a closed proposal stays for ever', [['src/kept.ts', "  t.run(\"DELETE FROM proposals WHERE tenant = ? AND status <> 'open' AND resolved_at <= ?\", t.tenant, now - CLOSED_RETENTION_DAYS * DAY_MS)\n", '']]],
  ['D114 kept: nothing wakes the object for a closed proposal', [['src/tenant.ts', '    if (closed !== null) deadlines.push(closed)\n', '']]],
  ['D114 kept: closed proposals have no limit but their time', [['src/kept.ts', '       WHERE n > ? OR held > ?)`,\n    t.tenant, t.tenant, t.caps.maxClosedProposals, t.caps.maxClosedProposalBytes,', '       WHERE n > ? OR held > ?)`,\n    t.tenant, t.tenant, 1e9, 1e15,']]],
  ['D114 kept: the proposals closed last go first', [['src/kept.ts', 'ORDER BY resolved_at DESC, id', 'ORDER BY resolved_at, id']]],
  ['D114 kept: only a decline makes room among the closed', [['src/ops-proposals.ts', "  trimClosed(t, c.now)\n  t.audit(c.actor, c.now, 'proposal.apply', 'proposal', row.id, null", "  t.audit(c.actor, c.now, 'proposal.apply', 'proposal', row.id, null"], ['src/ops-proposals.ts', "  trimClosed(t, c.now)\n  t.audit(c.actor, c.now, 'proposal.apply', 'proposal', row.id, {", "  t.audit(c.actor, c.now, 'proposal.apply', 'proposal', row.id, {"]]],
  ['D114 kept: the audit log repeats all that a proposal holds', [['src/ops-proposals.ts', '({ ...view(row, now, false), bytes: row.bytes, ...content })', '({ ...view(row, now, true), bytes: row.bytes, ...content })']]],
  ['D114 kept: the size of a dashboard does not follow what is removed', [['src/schema.ts', 'SET bytes = bytes - OLD.bytes', 'SET bytes = bytes']]],
  ['D114 kept: an upgrade starts every size at nothing', [['src/schema.ts', 'UPDATE dashboards SET bytes = COALESCE((SELECT SUM(r.bytes) FROM revisions r WHERE r.tenant = dashboards.tenant AND r.dashboard = dashboards.id), 0);\n', '']]],
  // The name an application gives itself, without the characters that show as nothing (contracts/text.ts); what a granted scope includes (contracts/oauth.ts).
  ['names: one that an earlier release signed is shown as it signed it', [['src/oauth.ts', 'name: displayName(r.name)', 'name: r.name']]],
  ['names: one that an earlier release stored is shown as it stored it', [['src/ops-oauth.ts', '({ ...c, name: displayName(c.name) })', 'c']]],
  ['names: the approval\'s answer puts the name into a sentence', [['src/ops-oauth.ts', `warnings.push("The application's name is the one it gives itself. viz has not checked it.")`, 'warnings.push(`The application\'s name ("${client.name}") is the one it gives itself. viz has not checked it.`)']]],
  ['includes: the approval does not say what a granted scope includes', [['src/ops-oauth.ts', '  if (included.length) {\n', '  if (false) {\n']]],
  // ---- D139: what a request asks for ----
  ['D139 dry run: the query is not read', [['src/tenant.ts', 'readDryRun(Object.entries(input.query).flatMap(([name, values]) => values.map((v) => [name, v] as const)), body)', 'readDryRun([], body)']]],
  ['D139 dry run: one asked for in a way that is refused is carried out', [['src/tenant.ts', '    if (!asked.ok) throw invalid(asked.problems[0]!.message, asked.problems[0]!.fix, { field: asked.problems[0]!.path })\n    dryRun = asked.dryRun\n', '    dryRun = asked.ok && asked.dryRun\n']]],
  ['D139 dry run: a body that is not an object counts as none', [['src/tenant.ts', "    const body = input.body === undefined ? {} : input.body\n    if (!isRecord(body)) throw invalid('The request body must be a JSON object.', 'Send a JSON object, or no body at all.')\n", '    const body = isRecord(input.body) ? input.body : {}\n']]],
  ['D139 dry run: another value than true or false is ignored', [['../contracts/dry-run.ts', "    else if (typeof value !== 'boolean') problems.push({ path: name, message: 'dryRun must be true or false', fix: DRY_RUN_FIX })\n    else given.add(value)", '    else if (typeof value === \'boolean\') given.add(value)']]],
  ['D139 dry run: another spelling of the name is ignored', [['../contracts/dry-run.ts', "    if (name !== 'dryRun') problems.push({ path: name, message: `unknown field \"${name}\"; a dry run is asked for with \"dryRun\"`, fix: DRY_RUN_FIX })\n    else if", "    if (name !== 'dryRun') continue\n    if"]]],
  ['D139 dry run: true in one place and false in the other makes the change', [['../contracts/dry-run.ts', "  if (given.size === 2) problems.push({ path: 'dryRun', message: 'dryRun is given as true and as false', fix: DRY_RUN_FIX })\n", '  if (given.size === 2) given.delete(true)\n']]],
  ['D139 query: a parameter the route does not take is ignored', [['src/tenant.ts', '  if (unknown !== undefined) {\n    const known', '  if (false) {\n    const known']]],
  ['D139 query: a value outside the list of a parameter is ignored', [['src/util.ts', "  throw new Problem(400, 'bad-parameter'", "  if (raw) return undefined\n  throw new Problem(400, 'bad-parameter'"]]],
  ['D139 times: any that JavaScript can read', [['../contracts/time.ts', "  const m = typeof raw === 'string' ? RFC3339.exec(raw) : null\n", "  if (typeof raw === 'string' && Number.isFinite(Date.parse(raw))) return Date.parse(raw)\n  const m = typeof raw === 'string' ? RFC3339.exec(raw) : null\n"]]],
  ['D139 times: a day its month does not have is one of the next month', [['../contracts/time.ts', '  if (!m || Number(m[3]) > new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()) return null\n', '  if (!m) return null\n']]],
  ['D139 times: the audit log reads since and until in its own way', [['src/ops-audit.ts', 'const ms = timeOf(raw)\n  if (ms === null)', 'const ms = Date.parse(raw)\n  if (!Number.isFinite(ms))']]],
  // ---- D139: a settings section that is read, changed and saved, and what it says applies ----
  ['D139 settings: what viz sets beside the value is an unknown field', [['src/ops-settings.ts', "['value', 'version', 'confirmShorter', 'dryRun', ...SET_BY_VIZ]", "['value', 'version', 'confirmShorter', 'dryRun']"]]],
  ['D139 settings: a change to what viz sets beside the value is not noticed', [['src/ops-settings.ts', '  if (edited) throw setByViz(edited)\n', '']]],
  ['D139 settings: a document of another section is not noticed before its version', [['src/ops-settings.ts', "  if (differs('section')) throw setByViz('section')", "  if (false) throw setByViz('section')"]]],
  ['D139 settings: a section nobody has set cannot be saved as it reads', [['src/ops-settings.ts', '  if (b.value === null && !current) throw new NoChange', '  if (false) throw new NoChange']]],
  ['D139 settings: null is taken where there is a value', [['src/ops-settings.ts', '  if (b.value === null && !current) throw new NoChange', '  if (b.value === null) throw new NoChange']]],
  ['D139 settings: what viz does not say now may be sent as anything', [['src/ops-settings.ts', '!deepEqual(b[k], shown[k] ?? null)', 'shown[k] !== undefined && !deepEqual(b[k], shown[k])']]],
  ['D139 settings: a pool map cannot be sent with its epoch', [['src/ops-settings.ts', 'if (v.epoch !== undefined && v.epoch !== before?.epoch) throw', 'if (v.epoch !== undefined) throw']]],
  ['D139 settings: another epoch than the current one is not noticed', [['src/ops-settings.ts', 'if (v.epoch !== undefined && v.epoch !== before?.epoch) throw', 'if (false) throw']]],
  ['D139 settings: another webhookSecretSetAt is dropped without a word', [['src/ops-settings.ts', '  const said = ignored.length ? { ignored } : {}\n', '  const said = {}\n']]],
  ['D139 settings: webhookSecretSetAt is taken from what is sent', [['src/ops-settings.ts', '    setAt = before.webhookSecretSetAt\n', "    setAt = (typeof o.webhookSecretSetAt === 'number' ? o.webhookSecretSetAt : before.webhookSecretSetAt)\n"]]],
  ["D139 settings: a section with a value of its own says nothing of the defaults", [["src/ops-settings.ts", "const out: Record<string, unknown> = { ...defaults, ...(isRecord(stored) ? stored : {}) }", "const out: Record<string, unknown> = { ...(isRecord(stored) ? stored : defaults) }"]]],
  ["D139 settings: a limit that nothing applies is shown as one that applies", [["src/ops-settings.ts", "  for (const k of NOT_APPLIED[section] ?? []) delete out[k]\n", ""]]],
  ["D139 settings: nobody is told that a stored field does nothing", [["src/ops-settings.ts", "...(notApplied.length ? { notApplied } : {})", "...{}"]]],
  ["D139 settings: retention of rollups is taken", [["src/ops-settings.ts", "if (v[k] !== undefined && v[k] !== before[k]) throw invalid(`\"${k}\" cannot be set", "if (false) throw invalid(`\"${k}\" cannot be set"]]],
  ["D139 settings: retention of rollups is refused where it is stored, too", [["src/ops-settings.ts", "if (v[k] !== undefined && v[k] !== before[k]) throw invalid(`\"${k}\" cannot be set", "if (v[k] !== undefined) throw invalid(`\"${k}\" cannot be set"]]],
  ["D139 settings: a stored limit is refused when it is sent back under a lower ceiling", [["src/ops-settings.ts", " && out[k] !== before[k]) {", ") {"]]],
  ["D139 settings: a limit above the ceiling is taken from whoever has another one stored", [["src/ops-settings.ts", " && out[k] !== before[k]) {", " && before[k] === undefined) {"]]],
  ["D139 settings: the janitor's record has no days for metrics when they are left out", [["src/ops-settings.ts", "{ metric_samples_days, ...(value as Record<string, number>), revision", "{ ...(value as Record<string, number>), revision"]]],
  // ---- D139: what an answer says ----
  ["D139 usage: the list says where last use comes from while nothing reports it", [["src/ops-keys.ts", "usage: t.one('SELECT 1 AS x FROM keys WHERE tenant = ? AND last_used_at IS NOT NULL LIMIT 1', t.tenant) ?", "usage: t.tenant ?"]]],
  ["D139 openapi: a write answers a field that the document does not have", [["src/ops-keys.ts", "return { status: 200, body: { deleted: row.id } }", "return { status: 200, body: { deleted: row.id, gone: true } }"]]],
  ["D139 openapi: a limit has another range than the document says", [["src/ops-settings.ts", "query_concurrency: [1, 1000]", "query_concurrency: [1, 2000]"]]],
  ["D139 kept: one change takes away as many revisions as are too many", [["src/kept.ts", "gone.numbers.length >= most || (", "("]]],
  ["D139 outbox: a transaction that is rolled back forgets what others queued", [["src/tenant.ts", "this.outbox.backTo(before)", "this.outbox.backTo([])"]]],
  ["D139 kept: a change is refused when the most that may go at once went in the last dashboard with history", [["src/kept.ts", "  if (over <= 0 || left <= 0) return removed\n  const used", "  if (over <= 0) return removed\n  const used"]]],
  ["D139 query: of a parameter that is sent twice the first counts", [["src/tenant.ts", "input.query[name]!.length > 1 && !mayRepeat", "false && !mayRepeat"]]],
  ["D139 query: a variable cannot have several values", [["src/routes.ts", " || !route.query.includes(name)", ""]]],
  ["D139 queries: the answer to a proposal does not count what was not checked", [["src/index.ts", "  if (notChecked) at.queriesNotChecked", "  if (notChecked && at === b) at.queriesNotChecked"]]],
  ["D139 queries: one that its variables do not fill in is asked about", [["src/querycheck.ts", " && q.error === undefined", ""]]],
  ["D139 answers: an unchanged answer has no ETag", [["src/tenant.ts", "...(headers && e instanceof NoChange ? { headers } : {})", "...{}"]]],
  ["D139 queries: a query that cannot be read is not said", [["src/querycheck.ts", "if (said.errorType !== 'bad_data' && said.errorType !== 'unsupported') return 'not checked'", "return 'not checked'"]]],
  ["D139 queries: a service that is away reads as if all were fine", [["src/querycheck.ts", "  } catch {\n    return 'not checked'", "  } catch {\n    return 'fine'"]]],
  ["D139 queries: a dry run does not ask", [["src/tenant.ts", ", ...(queries ? { queries } : {}) }, committed: false }", " }, committed: false }"]]],
  ["D139 queries: a change asks about the whole dashboard", [["src/querycheck.ts", "!known.has(q.expr) && ", ""]]],
  ["D139 queries: a service that hangs is waited for", [["src/querycheck.ts", "        signal,\n", ""]]],
  ["D139 queries: they are planned for now (each reads the files that describe its series)", [["src/querycheck.ts", ", time: BEFORE_ANY_DATA }", " }"]]],
  ["D139 audit: the entries of a dashboard leave out the proposals for it", [["src/ops-audit.ts", "(target_id = ? OR (target_type = 'proposal' AND json_extract(after, '$.dashboard') = ?))", "(target_id = ? AND ? <> '')"]]],
  ["D139 audit: a declined proposal does not say which dashboard it was for", [["src/ops-proposals.ts", "{ dashboard: row.dashboard, status: 'declined', reason }", "{ status: 'declined', reason }"]]],
  ["D139 answers: a dry run says so last", [["src/tenant.ts", "{ dryRun: c.dryRun, ...body }", "{ ...body, dryRun: c.dryRun }"]]],
  ["D139 answers: a dry run has the ETag of a revision that was not made", [["src/tenant.ts", "...(headers && e instanceof NoChange ? { headers } : {})", "...(headers ? { headers } : {})"]]],
  ["D139 answers: a dry run of a new key names a key", [["src/ops-keys.ts", "{ key: { ...k.view, id: null, prefix: null }, ...NO_SECRET }", "{ key: k.view, ...NO_SECRET }"]]],
  ["D139 answers: a dry run of a rotation names the prefix of a secret", [["src/ops-keys.ts", "{ key: { ...after, prefix: null }, ...NO_SECRET }", "{ key: after, ...NO_SECRET }"]]],
  ["D139 answers: a dry run says it shows a secret once", [["src/ops-keys.ts", "const NO_SECRET = { secret: null, shownOnce: false }", "const NO_SECRET = { secret: null, shownOnce: true }"]]],
  ["D139 answers: a dry run of a proposal names one", [["src/ops-proposals.ts", "(c.dryRun && made ? { ...shown, id: null } : shown)", "shown"]]],
  ["D139 answers: an edit tried by a dry run loses the id of its proposal", [["src/ops-proposals.ts", "(c.dryRun && made ? { ...shown, id: null } : shown)", "(c.dryRun ? { ...shown, id: null } : shown)"]]],
  ["D139 answers: what an error adds takes the place of its status", [["src/errors.ts", "{ ...standard, ...this.extra, ...standard }", "{ ...standard, ...this.extra }"]]],
  ["D139 answers: the word of a closed proposal is nowhere in its error", [["src/ops-proposals.ts", "{ proposalStatus: status, appliedNumber: row.applied_number }", "{ status, appliedNumber: row.applied_number }"]]],
  ["D139 answers: a base that is not known is one the dashboard has changed since", [["src/ops-dashboards.ts", "    known === null\n      ? `No revision", "    base === undefined\n      ? `No revision"]]],
  ["D139 answers: who proposes a taken id is told to decline a proposal", [["src/ops-proposals.ts", "existing ? 'proposed' : 'propose'", "'proposed'"]]],
  ["D139 answers: a creation is refused without the way to propose it", [["src/ops-dashboards.ts", "'dashboards.create': ['create a dashboard', 'POST /api/v1/control/proposals with the whole \"spec\"']", "'dashboards.create': ['create a dashboard', null]"]]],
  ["D139 answers: a deletion is refused with a way to propose it, which there is not", [["src/ops-dashboards.ts", "'dashboards.delete': ['delete a dashboard', null]", "'dashboards.delete': ['delete a dashboard', 'POST /api/v1/control/proposals']"]]],
  ['D139 answers: a key that may propose is told only which scope is missing', [['src/tenant.ts', '      if (instead) throw instead\n', '']]],
  ["D139 http: HEAD is a method that no path has", [["src/index.ts", "(req.method === 'HEAD' ? 'GET' : req.method)", "req.method"]]],
  ["D139 http: OPTIONS does not say which methods there are", [["src/index.ts", "headers: { ...allowOf(pathname), ...cors }", "headers: cors"]]],
  ["D139 search: only the letters of ASCII are the same in both cases", [["src/ops-dashboards.ts", "s.normalize('NFC').toLowerCase()", "s.replace(/[A-Z]/g, (l) => l.toLowerCase())"]]],
  ["D139 search: an accent that is a character of its own is another text", [["src/ops-dashboards.ts", "s.normalize('NFC').toLowerCase()", "s.toLowerCase()"]]],
  ["D139 search: a part of a tag is the tag", [["src/ops-dashboards.ts", "tags.includes(tag)", "tags.some((s) => s.includes(tag))"]]],
  ['D139 answers: "pending" without what that means', [['src/tenant.ts', "...(kv === 'pending' ? { note: PENDING_NOTE } : {})", '']]],
  // ---- D107: the approval page: the forms of /oauth/authorize, and one approval per request (test/authorize-forms.test.ts, test/approve-once.test.ts) ----
  ['D107: the door opens an address the query names (open redirect)', [['src/oauth-http.ts', "location.replace('${OAUTH_APPROVAL_PATH}'+location.search)`", "location.replace(new URLSearchParams(location.search).get('next')||'${OAUTH_APPROVAL_PATH}'+location.search)`"]]],
  ['D107: the door\'s policy allows any inline script', [['src/oauth-http.ts', "script-src 'sha256-${DOOR_SCRIPT_SHA256}'", "script-src 'unsafe-inline'"]]],
  ['D107: the door writes the query into the page as it came', [['src/oauth-http.ts', "${q.toString().replace(/&/g, '&amp;')}", '${decodeURIComponent(url.search)}']]],
  ['D107: the door may be framed', [['src/oauth-http.ts', "form-action 'none'; frame-ancestors 'none'`,\n", "form-action 'none'`,\n"], ['src/oauth-http.ts', "  'X-Frame-Options': 'DENY',\n", '']]],
  ['D107: the page\'s address is told to where it leads (no referrer policy)', [['src/oauth-http.ts', "  'Referrer-Policy': 'no-referrer',\n", '']]],
  ['D107: a page or its facts may be kept', [['src/oauth-http.ts', "  ...NO_STORE,\n  Vary: 'Accept',\n", "  Vary: 'Accept',\n"]]],
  ['D107: another site may read the facts', [['src/oauth-http.ts', "  Vary: 'Accept',\n", "  Vary: 'Accept',\n  'Access-Control-Allow-Origin': '*',\n"]]],
  ['D107: a client that names no HTML is given the door', [['src/oauth-http.ts', "  const browser = (q['text/html'] ?? 0) > 0 &&", "  const browser = (q['text/html'] ?? q['*/*'] ?? 0) > 0 && (q['text/html'] ?? 1) > 0 || (q['text/html'] ?? 0) > 0 &&"]]],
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
  ['D107: names: only controls, zero-width characters and direction marks are taken out', [['../contracts/text.ts', String.raw`[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u{FFF9}-\u{FFFC}]`, String.raw`[\p{Cc}\p{Cs}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]`]]],
  ['D107: names: what shows as nothing stays in a name', [['src/oauth.ts', "    .replace(INVISIBLE, ' ')\n", '']]],
  ['D107: names: a sign that shows as an empty cell is a letter', [['src/oauth.ts', '[\\s${BLANK_SIGNS}]+', '\\s+']]],
  ['D107: names: a name of blanks is a name', [['src/oauth.ts', "one || 'unnamed application'", 'one']]],
  ['D107: names: one that an earlier release signed is shown as it signed it', [['src/oauth.ts', 'name: displayName(r.name)', 'name: r.name']]],
  ['D107: names: one in an earlier copy of a description is shown as it was signed', [['src/cimd.ts', 'name: displayName(d.name)', 'name: d.name']]],
  ['D107: names: one that an earlier release stored is shown as it stored it', [['src/ops-oauth.ts', '({ ...c, name: displayName(c.name) })', 'c']]],
  ['D107: names: half a character stays in a name', [['../contracts/text.ts', String.raw`\p{Cc}\p{Cs}`, String.raw`\p{Cc}`]]],
  ['D107: names: a name is cut inside a letter', [['src/oauth.ts', "  for (const { segment, index } of LETTERS.segment(one)) {\n    taken += [...segment].length\n    if (taken > OAUTH_LIMITS.clientNameLength) return `${one.slice(0, index).trimEnd()}…`\n  }\n", "  if ([...one].length > OAUTH_LIMITS.clientNameLength) return `${[...one].slice(0, OAUTH_LIMITS.clientNameLength).join('')}…`\n"]]],
  ['D107: names: any number of marks stand on one letter', [['src/oauth.ts', "    .replace(TOO_MANY_MARKS, '$1')\n", '']]],
  ['D107: names: a mark before the first letter is drawn over what is before the name', [['src/oauth.ts', String.raw`    .replace(/^[\s\p{M}]+/u, '')`, "    .replace(/^\\s+/u, '')"]]],
  // What a request says is not said again by viz (test/authorize-forms.test.ts, "what a request says is not said again by viz").
  ['D107: repeats: an address that is refused as a client id is said', [['src/oauth-http.ts', 'The application is identified by an address that viz does not accept: the client id ${problem}.', 'The application is identified by ${clientId}, but the client id ${problem}.']]],
  ['D107: repeats: the approval\'s answer puts the name into a sentence', [['src/ops-oauth.ts', `warnings.push("The application's name is the one it gives itself. viz has not checked it.")`, 'warnings.push(`The application\'s name ("${client.name}") is the one it gives itself. viz has not checked it.`)']]],
  ['D107: a failure of the page is answered as the token endpoint\'s', [['src/oauth-http.ts', "    if (path === '/oauth/authorize') return page(500,", "    if (path === '/oauth/nothing') return page(500,"]]],
  // One approval per request, known by application and challenge (test/approve-once.test.ts).
  ['D107: once: a request is good again when its grant has ended', [['src/ops-oauth.ts', "DELETE FROM oauth_codes WHERE tenant = ? AND grant_id = ? AND used_at IS NULL'", "DELETE FROM oauth_codes WHERE tenant = ? AND grant_id = ?'"]]],
  ['D107: once: what a used code sealed is kept after its grant', [['src/ops-oauth.ts', "  t.run(\"UPDATE oauth_codes SET sealed = '' WHERE tenant = ? AND grant_id = ?\", t.tenant, g.id)\n", '']]],
  ['D107: once: another application\'s request with the same challenge is the same request', [['src/ops-oauth.ts', '(c.client_id = ? OR c.id IS NULL)', '(c.client_id = ? OR TRUE)']]],
  ['D107: once: an application that is no longer bound is another one', [['src/ops-oauth.ts', '(c.client_id = ? OR c.id IS NULL)', '(c.client_id = ?)']]],
  // A refusal at a limit says what would make room (test/earlier-connections.test.ts).
  ['D107: earlier connections: a connection that is over is offered to be ended', [['src/ops-oauth.ts', 'g.client = ? AND g.revoked_at IS NULL AND g.expires_at > ?', 'g.client = ? AND g.revoked_at IS NULL AND ? > 0']]],
  ['D107: earlier connections: a grant of another application may be named when it is over', [['src/ops-oauth.ts', 'if (was && client && was.client === client.id && (', 'if (was && client && (']]],
  ['D107: limits: a full tenant does not say what the application has', [['src/ops-oauth.ts', "'Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke.', atLimit(left))", "'Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke.')"]]],
  ['D107: limits: a tenant with no room for a key does not say what the application has', [['src/ops-oauth.ts', "'Delete keys or revoke grants that are no longer used.', atLimit(left))", "'Delete keys or revoke grants that are no longer used.')"]]],
  ['D107: limits: a tenant past its approvals an hour does not say what the application has', [['src/ops-oauth.ts', '{ ...atLimit(left), retryAfterS }', '{ retryAfterS }']]],
  ['D107: limits: a tenant past its approvals an hour says a fixed time to wait', [['src/ops-oauth.ts', 'const retryAfterS = Math.max(1, Math.ceil((recent.at(-1)!.at + HOUR_MS - c.now) / 1000))', 'const retryAfterS = 600']]],
  ['D107: whether applications may change dashboards by themselves is not read from the tenant', [['src/ops-oauth.ts', 'const { agentsMayApply } = general(t)', 'const agentsMayApply = false']]],
  ['D107: limits: a tenant with no room for a client answers in another shape', [['src/ops-oauth.ts', 'an application with no live grant gives way to a new one.\', atLimit([]))', 'an application with no live grant gives way to a new one.\')']]],
  ['D107: limits: what the key does not hold is not said at a limit', [['src/ops-oauth.ts', 'withheld: notGiven(req.scope, req.scope.filter((s) => mine.has(s))), agentsMayApply })', 'withheld: [], agentsMayApply })']]],
  // What a scope includes (test/oauth.test.ts).
  ['D107: includes: what a granted scope includes is said to be withheld', [['src/ops-oauth.ts', '  const withheld = notGiven(req.scope, granted)\n', '  const withheld = req.scope.filter((s) => !granted.includes(s))\n']]],
  ['D107: includes: the approval does not say what a granted scope includes', [['src/ops-oauth.ts', '  if (included.length) {\n', '  if (false) {\n']]],
  ['D107: includes: the text does not say what a scope includes', [['src/oauth-http.ts', '  if (includes.length > 0) lines.push(', '  if (false) lines.push(']]],
  ['D107: includes: a wider scope than was asked for can be chosen', [['src/ops-oauth.ts', 'const within = OAUTH_SCOPES.filter((s) => covers(req.scope, s))', 'const within = OAUTH_SCOPES.filter((s) => covers(req.scope, s) || req.scope.some((r) => OAUTH_SCOPE_INCLUDES[s].includes(r)))']]],
  ['D107: the text is silent about who made an application that registered itself', [['src/oauth-http.ts', "'viz does not know who made it: any program can register under any name.'", "'viz has not checked it.'"]]],
  ['D107: names: an application can close the quotation marks around its name', [['../contracts/text.ts', 'text.replace(QUOTES, \' \')', 'text']]],
  ['D107: the text as a page takes markup out of a name for its own', [['src/oauth-http.ts', "text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)", 'text']]],
  ['D107: the policy of the pages allows any style', [['src/oauth-http.ts', "`default-src 'none'; style-src 'sha256-${PAGE_STYLE_SHA256}'; base-uri", "`default-src 'none'; style-src 'unsafe-inline'; base-uri"]]],
  // (test/words-version.test.ts, where a later release answers, whose words are the third wording)
  ['D107: words: every grant is recorded under the current wording', [['src/oauth.ts', 'Math.min(r.words ?? 1, OAUTH_WORDS_VERSION)', 'OAUTH_WORDS_VERSION']]],
  ['D107: words: a wording that this release does not know is recorded', [['src/oauth.ts', 'Math.min(r.words ?? 1, OAUTH_WORDS_VERSION)', '(r.words ?? 1)']]],
  ['D107: words: a request that says no version is taken for a current one', [['src/oauth.ts', 'Math.min(r.words ?? 1, OAUTH_WORDS_VERSION)', 'Math.min(r.words ?? OAUTH_WORDS_VERSION, OAUTH_WORDS_VERSION)']]],
  ['D107: words: a request does not say in which words it was shown', [['src/oauth-http.ts', ', resource, words: OAUTH_WORDS_VERSION }', ', resource }']]],
  ['D107: words: anything is taken for a version', [['src/oauth.ts', '    if (r.words !== undefined && !(Number.isSafeInteger(r.words) && r.words >= 1)) return null\n', '']]],
  ['D107: words: the agent surface is told the current wording, not the grant\'s', [['src/ops-oauth.ts', 'wordsVersion: g.words_version,', 'wordsVersion: wordsShown({ words: 999 }),']]],
  ['D107: words: a grant from before the version was written is taken for a current one', [['src/schema.ts', 'words_version INTEGER NOT NULL DEFAULT 1', 'words_version INTEGER NOT NULL DEFAULT 3']]],
  // /openapi.json says something else than the service does (docs/test/document.mjs, D124).
  ['D124: the document does not have the sign-in page\'s answer for programs', [['../docs/lib/routes.mjs', "'text/html': { schema: S }, 'text/plain': { schema: S }, [type]: { schema } }", "'text/html': { schema: S }, 'text/plain': { schema: S } }"]]],
]
if (CHECK) (await import('../../deploy/ci/mutants-check.cjs')).default(join(import.meta.dirname, '..'), mutants.map(([name, edits]) => ({ name, edits })))

/** The suite's error, with its output, if it failed, or null. */
const failure = () => {
  const cache = mkdtempSync(join(tmpdir(), 'viz-mutant-cache-'))
  try {
    // coreutils `timeout` signals its whole process group, workerd included, so a hung mutant
    // leaves nothing running; 124 is its exit status on a timeout, 137 if it had to SIGKILL.
    execSync(`timeout -k 10 ${Number(process.env.MUTANT_TIMEOUT_S ?? 900)} npx vitest run --maxWorkers=2 --fsModuleCachePath ${cache} ${process.env.MUTANT_TESTS ?? ''}`, { stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
    return null
  } catch (e) {
    return Object.assign(e, { out: String(e.stdout ?? '') + String(e.stderr ?? '') })
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
}

const only = process.argv[2]
const chosen = mutants.filter(([name]) => !only || name.includes(only))
// The tests must pass before the first mutant: one that fails anyway, or cannot start, says nothing about any of them.
const unmutated = failure()
if (unmutated) {
  console.error(`the unmutated tests fail (${process.env.MUTANT_TESTS ?? 'the whole suite'}):\n${unmutated.out.split('\n').filter((l) => /FAIL|×|[Ee]rror|not found/.test(l)).slice(0, 8).join('\n') || unmutated.out.slice(0, 800) || unmutated.message}`)
  process.exit(2)
}
let survived = 0
let n = 0
for (const [name, edits] of chosen) {
  n++
  const originals = new Map()
  let applied = true
  for (const [file, from, to] of edits) {
    const current = originals.has(file) ? readFileSync(file, 'utf8') : (originals.set(file, readFileSync(file, 'utf8')), originals.get(file))
    if (!current.includes(from)) {
      applied = false
      break
    }
    writeFileSync(file, current.replace(from, () => to))
  }
  let failed = false
  let noResult = false
  let timedOut = false
  let detail = ''
  if (applied) {
    try {
      // The generated document must follow its source, as it would in a real change.
      if (edits.some(([file]) => file === 'src/openapi.ts')) execSync('node scripts/gen-openapi.mjs', { stdio: 'pipe' })
      const e = failure()
      if (e) throw e
    } catch (e) {
      if (e.status === 124 || e.status === 137) timedOut = true
      const out = e.out ?? ''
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
        const names = [...new Set([...out.matchAll(/^ FAIL\s+test\/\S+ > (.+)$/gm)].map((m) => m[1]))]
        detail = `${tests[1]} failed: ${files.join(', ')}: ${names.slice(0, 3).join(' | ')}`
      } else noResult = true
    }
  }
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
