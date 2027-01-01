#!/usr/bin/env node
/**
 * Mutation checks (AGENTS.md, "Tests must have teeth"). Each mutant breaks one safety
 * property in the source, the whole suite runs, the source is restored. A mutant is killed
 * when at least one test fails. The table printed at the end is what the README lists.
 *
 *   node scripts/mutants.mjs          all mutants
 *   node scripts/mutants.mjs 3 7      only these
 *   node scripts/mutants.mjs --check  runs nothing: every change still applies, once (deploy/ci/mutants-check.cjs)
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// It edits sources in place: run it in a copy outside any git work tree (AGENTS.md: a mutant
// caught in a commit ships). The copy needs mcp/ (with node_modules), control/{src,openapi.json},
// dashboard/{src,examples,schema,package.json}, edge/src, shard/src, ledger/src, contracts/,
// ruler/openapi.json, docs/{lib,test} and e2e/lib, which the tests import (directly or through
// control/src, edge/src and docs/test/document.mjs).
const CHECK = process.argv.includes('--check')
if (!CHECK) {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'pipe' })
    console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see above).')
    process.exit(2)
  } catch {
    // Not a work tree (or no git): a copy. Go on.
  }
}

/** Each change is [file, exact text (must occur once), replacement]. `tests`: the files that should notice; without it, all. */
const MUTANTS = [
  {
    name: 'Tenant taken from a request header (X-Viz-Tenant) instead of the credential',
    changes: [['src/index.ts', `caller = { id: await identify(req, env, probe ? (a: string) => make.control(env, a)! : null), downstream: authorization }`, `caller = { id: { ...(await identify(req, env, probe ? (a: string) => make.control(env, a)! : null)), ...(req.headers.get('X-Viz-Tenant') ? { tenant: req.headers.get('X-Viz-Tenant')! } : {}) }, downstream: authorization }`]],
  },
  {
    name: 'Agent apply allowed: whoami\'s mayApply is not consulted before writing',
    changes: [
      ['src/tools/write.ts', "if (s.id.mayApply === false) refuseApply(", 'if (false) refuseApply('],
      ['src/tools/write.ts', "if (s.id.mayApply !== true) refuseApply(", 'if (false) refuseApply('],
    ],
  },
  {
    name: 'Dry run writes: the control-plane check is sent without dryRun',
    changes: [['src/tools/write.ts', "? s.control!.call('PATCH', `/dashboards/${encodeURIComponent(id)}`, { body: { ops: flatOps, baseRevision: base, ...(message ? { message } : {}), dryRun: true } })", "? s.control!.call('PATCH', `/dashboards/${encodeURIComponent(id)}`, { body: { ops: flatOps, baseRevision: base, ...(message ? { message } : {}), dryRun: false } })"]],
  },
  {
    name: 'Preview digests skipped: changed panels are not run',
    changes: [['src/tools/write.ts', `previews = await runPanels(s, resolved, changed.ids.slice(0, s.limits.maxPanels), r, { topK: 3, checkNames: true })`, `previews = []`]],
  },
  {
    name: 'Injection outside the data field: the dashboard title in read_dashboard\'s header',
    changes: [['src/tools/dashboards.ts', '`read_dashboard: revision ${n} (', '`read_dashboard: ${spec.metadata.title}; revision ${n} (']],
  },
  {
    name: 'Budget ignored: pages are laid out for 32,000 tokens whatever max_tokens says',
    changes: [['src/tool.ts', 'budgetChars: charsFor(p.maxTokens)', 'budgetChars: charsFor(32000)']],
  },
  {
    name: 'Cursor repeats: the next page starts at the last item shown',
    changes: [['src/page.ts', 'const next = i < total ? i : null', 'const next = i < total ? Math.max(offset + (shown.length > 1 ? 1 : 0), i - 1) : null']],
  },
  {
    name: 'Telemetry URL rendered as a link: URLs are not defanged',
    changes: [['src/untrusted.ts', ".replace(WEB_SCHEME, (_m, start: string, rest: string) => `${start.replace(/t/i, 'x')}x${rest}`)\n    .replace(URL_SCHEME, '[://]')", '']],
  },
  {
    name: 'Did-you-mean leaks another tenant\'s names: the names cache is not keyed by tenant',
    changes: [['src/session.ts', 'const key = s.id.tenant', "const key = 'all'"]],
  },
  {
    name: 'Raw series by default: query defaults to format "series"',
    changes: [['src/tools/query.ts', "?? 'digest'", "?? 'series'"]],
  },
  {
    name: 'Control characters and invisible text not neutralised',
    changes: [['src/untrusted.ts', ".replace(INVISIBLE, '\uFFFD')", '']],
  },
  {
    name: 'Long values not cut',
    changes: [['src/untrusted.ts', 'if (s.length <= max && before === 0) return s', 'return s']],
  },
  {
    name: 'Role tags and special tokens not neutralised',
    changes: [['src/untrusted.ts', '.replace(ROLE_TAG, (_m, tag: string) => `(${tag})`)', '']],
  },
  {
    name: 'Deadline ignored: queries are started and awaited past it',
    changes: [
      ['src/session.ts', 'if (remaining() <= 0) {', 'if (false) {'],
      ['src/session.ts', 'await Promise.race([all, stop])', 'await all'],
      // The deadline is enforced twice: nothing starts after it, and what is in flight is aborted.
      // The first version of this mutant removed only the first and survived (README, "Mutation checks").
      ['src/session.ts', "ctrl.abort(new DOMException('deadline', 'TimeoutError'))", 'void ctrl'],
    ],
  },
  {
    name: 'Parallelism unbounded: every query in flight at once',
    changes: [['src/session.ts', 'Math.max(1, Math.min(limit, items.length))', 'Math.max(1, items.length)']],
  },
  {
    name: 'Scope check skipped in the dispatcher',
    changes: [['src/dispatch.ts', 'if (!hasScopes(s.id, tool.scopes)) {', 'if (false) {']],
  },
  {
    name: 'Cursor accepted for other arguments',
    changes: [['src/page.ts', 'if (c.a !== argsHash(args)) throw', 'if (false) throw']],
  },
  {
    name: 'Revoked key accepted: a control-plane 401 falls back to edge\'s cached answer',
    changes: [['src/auth.ts', "if (who.status === 401) throw unauthenticated('The API key is disabled, expired or deleted.')", 'void 0']],
  },
  {
    name: 'A tenant in the query string is ignored instead of refused',
    changes: [['src/index.ts', "if (url.searchParams.has('tenant')) return problem(", "if (false) return problem("]],
  },
  {
    name: 'Unknown metric names not checked in the write preview (no did-you-mean)',
    changes: [['src/tools/common.ts', 'for (const sel of selectorsOf(parsePromQL(rq.expr).ast)) {', 'for (const sel of [] as ReturnType<typeof selectorsOf>) {']],
  },
  {
    name: 'No answer on mayApply (an older control release, or edge\'s fallback) is taken as yes',
    changes: [['src/tools/write.ts', "if (s.id.mayApply !== true) refuseApply(", 'if (false) refuseApply(']],
  },
  {
    name: 'A proposed new dashboard is sent as a direct create',
    changes: [['src/tools/write.ts', "s.control.call('POST', '/proposals', { body: { spec: candidate,", "s.control.call('POST', '/dashboards', { body: { spec: candidate,"]],
  },
  {
    name: 'read_dashboard lists panels in structure in layout order, not the order the text uses',
    changes: [['src/tools/dashboards.ts', 'const ordered = panelOrder(panels).map((i) => ({ p: panels[i]!, i }))', 'const ordered = panels.map((p, i) => ({ p, i }))']],
  },
  {
    name: '`validate_query` drops the refusal the plan foresees',
    changes: [['src/tools/validate.ts', 'if (plan!.refusal) findings.push(', 'if (plan!.refusal && false) findings.push(']],
  },
  {
    name: '`/healthz` says ok whatever is bound',
    changes: [['src/bindings.ts', "needs: ['CONFIG', 'QUERY', 'CONTROL', 'RULER', 'OAUTH']", 'needs: []']],
  },
  // 27–33: OAuth at the resource (D44, contracts/oauth.ts)
  {
    name: 'OAuth: token passthrough (downstream calls carry the client\'s access token, not the grant\'s key)',
    changes: [['src/auth.ts', 'downstream: `Bearer ${r.credential}`,', 'downstream: `Bearer ${presented.token}`,']],
  },
  {
    name: 'OAuth: audience not this resource (introspection asked about the token\'s own resource, whatever this server is configured as)',
    changes: [['src/index.ts', 'caller = await identifyOAuth(oauth, env, cfg.resource)', "caller = await identifyOAuth(oauth, env, 'https://viz.bitcru.sh/mcp')"]],
  },
  {
    name: 'OAuth: the JSON agent API accepts access tokens (audience widened)',
    changes: [['src/index.ts', "          if (!isMcp) throw new AuthError(401, 'wrong-audience',", "          if (false) throw new AuthError(401, 'wrong-audience',"]],
  },
  {
    name: 'OAuth: no 403 insufficient_scope (step-up never signalled)',
    changes: [['src/index.ts', 'const denied = await stepUp(req, session.id, cfg)', 'const denied = null as Response | null']],
  },
  {
    name: 'OAuth: the 401 challenge does not name the protected resource metadata',
    changes: [['src/oauth.ts', 'const parts = [`realm="viz"`, `resource_metadata=${q(cfg.metadataUrl)}`,', 'const parts = [`realm="viz"`,']],
  },
  {
    // Replaces "the tenant object asked is the one a request header names" (review of D44, M-1):
    // this Worker no longer picks a tenant's object at all; control's entrypoint takes the tenant
    // from the token (control's mutants "review M-1" and "review M-2" cover that side).
    name: 'OAuth: a binding control does not accept (props naming another caller) is taken for an unknown token (401), not a deployment fault (503)',
    changes: [['src/auth.ts', "  if (r?.status === 'unauthorized') throw new AuthError(503, 'oauth-unavailable',", "  if (r?.status === 'unauthorized') throw new AuthError(401, 'invalid-token',"]],
  },
  {
    name: 'OAuth: protected resource metadata names no authorization server',
    changes: [['src/oauth.ts', '    authorization_servers: [cfg.issuer],', '    authorization_servers: [],']],
  },
  // 34–39: backtest_monitor
  {
    name: 'backtest_monitor: tenant taken from the arguments (accepted by the schema and sent to the ruler)',
    changes: [
      ['src/tools/backtest.ts', '      monitor: MONITOR_ARG,', "      monitor: MONITOR_ARG,\n      tenant: { type: 'string', maxLength: 200 },"],
      ['src/tools/backtest.ts', 'const req = { monitor: { ...monitor }, fromMs: range.fromMs, toMs: range.toMs, step: durText(range.stepMs) }', 'const req = { monitor: { ...monitor }, fromMs: range.fromMs, toMs: range.toMs, step: durText(range.stepMs), ...(args.tenant ? { tenant: args.tenant } : {}) }'],
    ],
  },
  {
    name: 'backtest_monitor: a refusal swallowed and answered as an empty backtest',
    changes: [['src/tools/backtest.ts', 'if (!answer.ok) throw refusal(answer, { kind: asked, range, monitor }, s)', "if (!answer.ok) return pagedResult({ tool: this.name, s, args, maxTokens: 1500, header: 'backtest_monitor: would not have fired.\\n', items: [], offset: 0 })"]],
  },
  {
    name: 'backtest_monitor: intervals past the listing cap dropped without the count (text)',
    changes: [['src/tools/backtest.ts', '${omitted ? `; the first ${grouped(listed.length)} are listed, ${grouped(omitted)} more (${grouped(omittedFiring)} firing, ${grouped(omitted - omittedFiring)} pending) are only counted above` : \'\'}', '']],
  },
  {
    name: 'backtest_monitor: intervals past the listing cap dropped without the count (structure)',
    changes: [['src/tools/backtest.ts', 'intervals: { total: sorted.length, listed: listed.length, omitted, omittedFiring, malformed },', 'intervals: { total: listed.length, listed: listed.length, omitted: 0, omittedFiring: 0, malformed },']],
  },
  {
    name: 'backtest_monitor: over_budget does not say which budget (plan, memory, cpu) refused',
    changes: [['src/tools/backtest.ts', 'const { budget, reason } = whichBudget(ob, rulerMessage)', "const { budget, reason } = { budget: 'unknown' as BudgetName, reason: 'unknown' as Reason }"]],
  },
  {
    name: 'backtest_monitor: a refusal retried once',
    changes: [['src/tools/backtest.ts', 'const answer = await ruler.backtest(req, { signal: AbortSignal.timeout(s.limits.backtestTimeoutMs) })', 'let answer = await ruler.backtest(req, { signal: AbortSignal.timeout(s.limits.backtestTimeoutMs) })\n    if (!answer.ok) answer = await ruler.backtest(req, { signal: AbortSignal.timeout(s.limits.backtestTimeoutMs) })']],
  },
  // review of D44 (design/reviews/d44-d52-d53-d60.md)
  {
    name: 'review m-6: scopes compared literally (dashboards:apply does not cover dashboards:write)',
    changes: [['src/auth.ts', 'all.every((s) => (IMPLIED[s] ?? [s]).some((x) => id.scopes.includes(x)))', 'all.every((s) => id.scopes.includes(s))']],
  },
  {
    name: 'review m-2: the step-up check reads the whole body (no cap on one without Content-Length)',
    changes: [['src/index.ts', '    const bytes = await readCapped(req.clone(), STEP_UP_MAX_BYTES)\n    if (bytes === null) return null\n', '    const bytes = new Uint8Array(await req.clone().arrayBuffer())\n']],
  },
  // D70: control's introspection answers rate_limited over its limits
  {
    name: "D70: control's rate_limited not mapped (falls through to the retryable 503 for a status this release does not know)",
    changes: [['src/auth.ts', "  if (r?.status === 'rate_limited') {\n    const s = retryAfterSeconds(r.retryAfterMs)\n", "  if (false as boolean) {\n    const s = retryAfterSeconds((r as { retryAfterMs: number }).retryAfterMs)\n"]],
  },
  {
    name: 'D70: the 429 carries no Retry-After',
    changes: [['src/index.ts', "  if (e.retryAfterS !== undefined) headers['Retry-After'] = String(e.retryAfterS)\n", '']],
  },
  {
    name: 'A refused cursor is quoted in the refusal',
    changes: [['src/page.ts', "bad('The cursor belongs to another tool.')", 'bad(`The cursor belongs to "${c.t}".`)']],
  },
  {
    name: 'The kind of an error is repeated as the service sent it',
    changes: [['src/tools/common.ts', "(/^[a-z_]{1,20}$/.test(type) ? type : 'error')", 'type']],
  },
  {
    name: 'A label value is quoted first and cleaned afterwards',
    changes: [['src/untrusted.ts', '${cell(k, MAX.name)}=${quotedCell(v)}', '${cell(k, MAX.name)}=${cell(JSON.stringify(v))}']],
  },
  {
    name: 'Two repeats side by side in one expression of clean()',
    changes: [['src/untrusted.ts', '([\\\\s*_]*)[:：]', '([\\\\s*_]*[\\\\s*_]*)[:：]']],
  },
  {
    name: 'Runs of spaces kept, and role tags looked for across any number of them',
    changes: [
      ['src/untrusted.ts', ".replace(SPACE_RUN, (run) => ` ␠×${run.length} `)", ''],
      ['src/untrusted.ts', '/\\[\\s{0,8}(?:\\/\\s{0,8})?(', '/\\[\\s*\\/?\\s*('],
    ],
  },
  {
    name: 'A batch of any size the SDK takes',
    changes: [['src/mcp.ts', 'MAX_BATCH_MESSAGES = 10', 'MAX_BATCH_MESSAGES = 100']],
  },
  {
    name: 'List changes are promised',
    changes: [['src/mcp.ts', 'tools: { listChanged: false }', 'tools: { listChanged: true }']],
  },
  {
    name: 'An answer is waited for without end',
    changes: [['src/mcp.ts', 'setTimeout(() => resolve(null), ms)', 'setTimeout(() => {}, ms)']],
  },
  {
    name: 'A selector is shown as a cell of a table is: the bars of its regular expressions become other characters',
    changes: [['src/untrusted.ts', 'JSON.stringify(clean(value, { max }))', 'JSON.stringify(cell(value, max))']],
  },
  {
    name: 'An answer that is cut off ends in the middle of an event',
    changes: [['src/mcp.ts', "return whole < 0 ? '' : text.slice(0, whole + 2)", 'return text']],
  },
  {
    name: 'D139: the 401 of the JSON API is not problem details',
    changes: [['src/index.ts', `mcp ? 'application/json; charset=utf-8' : 'application/problem+json'`, `'application/json; charset=utf-8'`]],
  },
  {
    name: 'D139: a refused body of the JSON API is answered as a result, not as problem details',
    changes: [['src/rest.ts', `      return refused(r.structured, r.text)\n    }\n    throw e`, `      return json(e.opts.status ?? 400, { ...r.structured, text: r.text })\n    }\n    throw e`]],
  },
  {
    name: "D124: /openapi.json has the problems of /mcp as the protocol's messages only",
    changes: [['../docs/lib/routes.mjs', "'application/json': { schema: ref('JsonRpcMessage') }, 'application/problem+json': { schema: ref('Problem') }", "'application/json': { schema: ref('JsonRpcMessage') }"]],
  },
  // D110: traces and logs. First what marks text from telemetry.
  {
    name: 'D110: tenant text is quoted first and cleaned after that',
    changes: [['src/untrusted.ts', 'JSON.stringify(cell(value, max))', "cell(JSON.stringify(typeof value === 'string' ? value : String(value ?? '')), max)"]],
  },
  {
    name: 'D110: a trace id is taken from telemetry as it is (it is also written outside the data block)',
    changes: [['src/signals.ts', "if (typeof v !== 'string' || !/^[0-9a-fA-F]{1,32}$/.test(v)) return null", "if (typeof v !== 'string' || v === '') return null"]],
  },
  {
    name: 'D110: a log line comes before the columns this server writes, so that its text can pose as them',
    changes: [['src/tools/lines.ts', "row: (e) => `${first.of(e)}${labels", "row: (e) => `${clean(e.line, { max: LINE_CHARS })} | ${first.of(e)}${labels"]],
  },
  // Limits
  {
    name: 'D110: a refused trace search is answered as one that found nothing',
    changes: [['src/tools/query.ts', "if (!res.ok) throw signalError(res, { lang: 'traceql', expr, r })", "if (!res.ok) return nothing(q, 'traceql', 'traces', '')"]],
  },
  {
    name: 'D110: a refusal over a limit does not name a range that should fit',
    changes: [['src/tools/upstream.ts', 'const w = shorterRange(res.error, q.r)\n    // Without', 'const w = null as ReturnType<typeof shorterRange>\n    // Without']],
  },
  {
    name: 'D110: search_telemetry reads a shorter range without saying so',
    changes: [['src/tools/discover.ts', '(w.start === r.start && w.end === r.end ? spanText(w)', '(r.end > 0 ? spanText(w)']],
  },
  {
    name: 'D110: a trace search that reached its limit says that these are all',
    changes: [['src/tools/found.ts', 'const full = rows.length >= q.limit', 'const full = false']],
  },
  {
    name: 'D110: the lines read are taken for all the lines that matched',
    changes: [['src/tools/lines.ts', 'const matched = Math.max(matchedLines(data) ?? entries.length, entries.length)\n', 'const matched = entries.length\n']],
  },
  {
    name: 'D110: counts by level are of the lines read, not of the range',
    changes: [['src/tools/lines.ts', 'const counts = all ? countEntries(entries, b) : first ? await countAll(q, b) : null', 'const counts = all || first ? countEntries(entries, b) : null']],
  },
  {
    name: 'D110: a page of lines starts after the last time shown, not after the last line',
    changes: [['src/tools/lines.ts', 'end: at.ts + 1n < w.end ? at.ts + 1n : w.end', 'end: at.ts']],
  },
  {
    name: 'D110: the summary of a trace has no bound on the spans it shows one by one',
    changes: [['src/tools/trace.ts', 'outline(t, MAX_TREE_SPANS, {', 'outline(t, Infinity, {']],
  },
  {
    name: 'D110: spans that are not shown are not counted either',
    changes: [['src/traces.ts', '  g.spans++\n', '']],
  },
  {
    name: 'D110: a trace or log query is started when the call has no time left',
    changes: [['src/tools/upstream.ts', 'if (left < REPLY_MS) return', 'if (left < -Infinity) return']],
  },
  {
    name: 'D110: a panel that was not run is reported as one without data',
    changes: [['src/tools/dashboards.ts', 'return pr ? { ...d, unread: { badge: badgeOf(x.digest, pr), why: clean(pr.text, { max: MAX.error }) } } : d', 'return d']],
  },
  // Scopes, and what the server says about itself
  {
    name: 'D110: get_trace needs no scope',
    changes: [['src/tools/trace.ts', "scopes: ['read'],", 'scopes: [],']],
  },
  {
    name: 'D110: read_dashboard needs dashboards:read alone, though it runs queries',
    changes: [['src/tools/dashboards.ts', "scopes: ['dashboards:read', 'read'],", "scopes: ['dashboards:read'],"]],
  },
  {
    name: 'D110: the structured copy is sent over MCP to calls that did not ask for it',
    changes: [['src/mcp.ts', "const both = ctx.mcpReq._meta?.[STRUCTURED_META] === true", 'const both = true']],
  },
  {
    name: 'D110: a revision is cut in the text, which is all a model gets',
    changes: [['src/tools/dashboards.ts', "`#${Number(v.number)} ${String(v.revision).replace(/[^0-9a-f]/g, '')}", "`#${Number(v.number)} ${String(v.revision).slice(0, 12).replace(/[^0-9a-f]/g, '')}"]],
  },
  // validate_query's verdict on PromQL is the query service's.
  {
    name: "validate_query: this server's own parser has a say in the verdict",
    changes: [['src/tools/validate.ts', 'const valid = planned.ok\n', 'const valid = planned.ok && !stopped\n']],
  },
  {
    name: 'validate_query: an answer of the query service that is not about the expression is taken for a verdict',
    changes: [['src/tools/validate.ts', 'if (!planned.ok && !aboutExpression(planned)) throw promError(planned, expr)', 'void aboutExpression']],
  },
  {
    name: 'validate_query: an aggregation that drops le under histogram_quantile() is not found',
    changes: [['src/tools/validate.ts', 'if (buckets && dropsBuckets(buckets)) findings.push(', 'if (buckets && false) findings.push(']],
  },
  // D110: what the review of it found.
  {
    name: "D110: search_telemetry leaves out log streams that have none of the labels it knows",
    changes: [["src/logs.ts", "  while (left.length && by.length < max) {\n    const seen", "  while (false) {\n    const seen"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: every line that was read is made into text, not only those the page shows",
    changes: [["src/page.ts", "  get text() {\n    return text()\n  },", "  text: text(),"]],
    tests: ["test/units.test.ts"],
  },
  {
    name: "D110: of calls that overlap by a moment, the one that began first is left out of where the time went",
    changes: [["src/traces.ts", "if (c.start < f.at) next = c.end <= f.at ? c : { ...c, end: f.at }", "if (c.end <= f.at) next = c"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a number in any label is read as OpenTelemetry numbers levels",
    changes: [["src/logs.ts", "if (label === 'severity_number') return", "if (n < 25) return"]],
    tests: ["test/logs.test.ts"],
  },
  {
    name: "D110: two values that make a role prefix only together are not broken",
    changes: [["src/untrusted.ts", "breakRoles(`${a}: ${b}`)", "`${a}: ${b}`"]],
  },
  {
    name: "D110: the log view of a trace names streams it could not search as searched",
    changes: [["src/tools/trace.ts", "else unread = { label: other,", "else label = other, unread = null && { label: other,"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a short trace id is looked for in log lines as the few digits it ends with",
    changes: [["src/tools/trace.ts", "id.replace(/^0{1,16}/, '')", "id.replace(/^0+/, '')"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: the names a query should match are taken for a promise of what it finds: a selector that matches no stream is not said",
    changes: [["src/tools/names.ts", "if (n.streams === 0) return", "if (false) return"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: validate_query promises that a query fits when what it can hold is over the limit",
    changes: [["src/tools/validate.ts", "plan.rowsAtMost > plan.rowsLimit ?", "false ?"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: a log line that cannot be parsed is explained as too many series",
    changes: [["src/tools/upstream.ts", "/\\bmore than \\d+ series\\b|\\bmaximum of series\\b/", "/series/"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: a trace that goes on after what was read around \"at\" is not said to",
    changes: [["src/tools/trace.ts", "} else near = ' Only", "} else void ' Only"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a panel that breaches is not marked so when another of its queries failed",
    changes: [["src/tools/common.ts", "return [said, PROBLEM_BADGES[problem.kind]].filter(Boolean).join(', ')", "return PROBLEM_BADGES[problem.kind]"]],
  },
  {
    name: "D110: the lines that only print the trace id are not looked for",
    changes: [["src/tools/trace.ts", "const lists = some.map(entriesOf)", "const lists = [entriesOf(some[0]!), []]"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: the trace id is looked for in one label only",
    changes: [["src/tools/trace.ts", "${TRACE_LABELS.map((l) => `${l}=~\"(?i)0*${shortId(id)}\"`).join(' or ')}", "trace_id=~\"(?i)0*${shortId(id)}\""]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a log line does not say its span",
    changes: [["src/tools/lines.ts", "const span = ids.span && entries.some", "const span = false && entries.some"]],
    tests: ["test/logs.test.ts", "test/budget.test.ts"],
  },
  {
    name: "D110: a pattern is printed without the quotes the filter needs",
    changes: [["src/tools/lines.ts", "${isoNs(x.newest.ts)} | ${JSON.stringify(x.text)}", "${isoNs(x.newest.ts)} | \"${x.text}\""]],
    tests: ["test/logs.test.ts"],
  },
  {
    name: "D110: a pattern is ranked by the level most of its lines have",
    changes: [["src/tools/lines.ts", "LEVELS.find((l) => levels[l])!", "LEVELS.filter((l) => levels[l]).sort((a, b) => levels[b]! - levels[a]!)[0]!"]],
    tests: ["test/logs.test.ts"],
  },
  {
    name: "D110: the colour codes of a terminal hide the level of a line",
    changes: [["src/logs.ts", "const head = plain(line.slice(0, 2000))", "const head = line.slice(0, 2000)"]],
    tests: ["test/logs.test.ts"],
  },
  {
    name: "D110: the mean duration is shown as the longest too",
    changes: [["src/tools/discover.ts", "duration('max_over_time')", "duration('avg_over_time')"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: search_telemetry gives up when there are more names than one query may return",
    changes: [["src/tools/upstream.ts", "(isLimit(res) || tooManySeries(res)) && left", "isLimit(res) && left"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: empty braces are TraceQL whatever follows them",
    changes: [["src/signals.ts", "  if (/\\|=|\\|~|", "  if (/^\\s*\\{\\s*\\}\\s*\\|/.test(b)) return 'traceql'\n  if (/\\|=|\\|~|"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: a plan that names no language is taken for one of this query",
    changes: [["src/tools/validate.ts", "if (plan.lang !== lang || plan.returns", "if (plan.returns"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: an error in PromQL is taken for one in the trace or log query",
    changes: [["src/tools/validate.ts", "if (res.errorType === 'bad_data' && /^(?:invalid", "if (false && /^(?:invalid"]],
    tests: ["test/signals.test.ts"],
  },
  {
    name: "D110: a prelude that does not fit pushes the cursor out of the answer",
    changes: [["src/page.ts", "  if (left() < least) {\n    cut = true", "  if (left() < -Infinity) {\n    cut = true"]],
    tests: ["test/budget.test.ts"],
  },
  {
    name: "D110: the address of a resource that is not there comes back changed",
    changes: [["src/mcp.ts", "if (typeof uri === 'string' && isAddress(uri))", "if (false)"]],
    tests: ["test/protocol.test.ts"],
  },
  {
    name: "D110: an error repeats any text as the address of a resource",
    changes: [["src/mcp.ts", "if (typeof uri === 'string' && isAddress(uri))", "if (typeof uri === 'string')"]],
    tests: ["test/protocol.test.ts"],
  },
  {
    name: "D110: an application approved for metrics reads logs and traces",
    changes: [["src/index.ts", "id.metricsOnly ? metricsOnly(query) : query", "query"]],
    tests: ["test/oauth.test.ts"],
  },
  {
    name: "D110: the wording a grant was approved under is not looked at",
    changes: [["src/auth.ts", "(r.wordsVersion ?? 1) >= WORDS_WITH_SIGNALS", "(r.wordsVersion ?? 1) >= 1"]],
    tests: ["test/oauth.test.ts"],
  },
  {
    name: "D110: a control plane that does not say the wording is taken to have said the present one",
    changes: [["src/auth.ts", "(r.wordsVersion ?? 1) >=", "(r.wordsVersion ?? 2) >="]],
    tests: ["test/oauth.test.ts"],
  },
  {
    name: "D110: a page takes any range from a cursor",
    changes: [["src/tools/common.ts", "throw badCursor()\n    return pinned", "void badCursor\n    return pinned"]],
    tests: ["test/injection.test.ts"],
  },
  // What an answer lets its reader take for true
  {
    name: "D110: a table asks with the step of a digest, which is finer than its buckets",
    changes: [["src/tools/query.ts", "args.format === 'table' ? tableStep : autoStep", "autoStep"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a table takes only round steps, so that the end of the range is in no bucket",
    changes: [["src/args.ts", "  if (Number.isInteger(width)) for", "  if (width < 0) for"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a table does not say that it leaves out points",
    changes: [["src/tools/numbers.ts", "(${g.per === 1 ?", "(${g.per > 0 ?"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a table begins with the point at the start, which is over what came before the range",
    changes: [["src/tools/numbers.ts", "Math.ceil((r.start + 0.0005 - any) / r.step)", "Math.ceil((r.start - 0.0005 - any) / r.step)"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a table does not say that its windows are shorter than its steps",
    changes: [["src/tools/numbers.ts", "const windows = instant ? [] : (q.windows ?? [])", "const windows: number[] = []"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a part of a call is no call: the whole range takes one more than is said",
    changes: [["src/signals.ts", "Math.ceil((r.end - r.start) / (w.end - w.start))", "Math.floor((r.end - r.start) / (w.end - w.start))"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a filter is blamed for an empty answer though no line was there to read",
    changes: [["src/tools/names.ts", "(rows === 0 || ", "(false || "]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a filter is blamed for an empty answer though there is none",
    changes: [["src/tools/names.ts", "(rows === 0 || /^\\s*\\{[^{}]*\\}\\s*$/.test(bare(expr)))", "rows === 0"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: one value is shown as last, lowest, highest and mean",
    changes: [["src/tools/numbers.ts", "text: instant ? `", "text: false ? `"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a series unlike its peers is called an outlier",
    changes: [["src/tools/numbers.ts", "far from the other series (z ${formatNumber(s.z)})", "outlier z=${formatNumber(s.z)}"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: spans that are only counted are not named",
    changes: [["src/traces.ts", "const NAMED_KINDS = 3", "const NAMED_KINDS = 0"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: equal children of a span have a line each",
    changes: [["src/traces.ts", "const ALIKE = 4", "const ALIKE = 1e9"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: failed children of a span stand where they started",
    changes: [["src/traces.ts", "all.filter((x) => x.error).slice(0, SHOWN_FAILED)", "all.filter((x) => x.error).slice(0, 0)"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: failed children without a line are counted with those that went well",
    changes: [["src/traces.ts", "groups[x.error ? 0 : 1]!", "groups[1]!"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: children without a line are not counted",
    changes: [["src/traces.ts", "const rest = [...many.slice(lines.length), ...ranked(left)]", "const rest = many.slice(lines.length)"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: of traces with as many errors one is said to have the most",
    changes: [["src/tools/found.ts", "x.errors === best.errors).length > 1", "x.errors === best.errors).length > 1e9"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: the first row of a later page points to a row that is not there",
    changes: [["src/tools/found.ts", "(i > offset && ", "(i > 0 && "]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a row is shortened though its spans matched with other attributes",
    changes: [["src/tools/found.ts", "[x.name ?? '', attrText(x.attributes, SAID)]", "[x.name ?? '']"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: the status unset is not explained",
    changes: [["src/tools/query.ts", "x.metric.status === 'unset'", "x.metric.status === 'none'"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: increase() is looked for in the text and not in the parsed expression",
    changes: [["src/tools/query.ts", "if (n.type === 'call' && n.fn === 'increase') increase = true", "if (/increase\\(/.test(expr)) increase = true"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: the library that recorded a span is shown by the word for it alone",
    changes: [["src/tools/trace.ts", "`instrumentation library = ", "`scope instrumentation = "]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: list_monitors with a filter that none passes says that there are none",
    changes: [["src/tools/misc.ts", "(args.filter ?? 'all') === 'all'", "(args.filter ?? 'all') !== ''"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: "D110: a point of the next day stands at its time of day alone",
    changes: [["src/tools/numbers.ts", "iso.slice(0, 10) === day ?", "day !== '' ?"]],
    tests: ['test/reading.test.ts'],
  },
  {
    name: 'D110: a list of the control plane keeps no room for the cursor it continues with',
    changes: [['src/tools/dashboards.ts', '({ o, p: { rc, k: o } })', '({ o })']],
    tests: ['test/budget.test.ts'],
  },
  // What an answer says of what it did not read
  {
    name: "D110: a trace read around \"at\" says what was not looked for only when something read shows it",
    changes: [["src/tools/trace.ts", "near: whole ? '' : near", "near: ''"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: one span of a trace read around \"at\" does not say that",
    changes: [["src/tools/trace.ts", "resource it ran in.${q.near}", "resource it ran in."]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a search gives \"at\" for a trace longer than what is read around it",
    changes: [["src/tools/found.ts", "best.durationMs * 1e6 < Number(TRACE_MARGIN_NS)", "best.durationMs < 1e99"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a short row does not say that its matched spans took another time",
    changes: [["src/tools/found.ts", "x.took === rows[i - 1]!.took ?", "x.took !== '' ?"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: a row is shortened though its errors or its services are others",
    changes: [["src/tools/found.ts", "JSON.stringify([where, stats, count, listed", "JSON.stringify([count, listed"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: a trace of one span has \"1 spans\"",
    changes: [["src/tools/found.ts", "${plural(spans, 'span')}, ", "${spans} spans, "]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: an empty answer at an instant speaks of the range",
    changes: [["src/tools/query.ts", "lang === 'logql' ? lookedAt(q.expr, q.r, q.instant) : ''", "''"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: an empty answer does not say that an offset moved what was looked at",
    changes: [["src/tools/names.ts", "  if (offset) return", "  if (offset && r.step < 0) return"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: an empty answer does not say what lies between its windows",
    changes: [["src/tools/names.ts", "if (shortest < r.step) return", "if (shortest < 0) return"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: an empty answer does not say that the end of the range was not looked at",
    changes: [["src/tools/names.ts", "if (after > 0 && after < r.step) return", "if (after < 0) return"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: the filters after one selection are blamed where there are two",
    changes: [["src/tools/names.ts", "selectorsIn(expr).length > 1", "selectorsIn(expr).length > 99"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: PromQL at an instant without a series speaks of a range",
    changes: [["src/tools/numbers.ts", "instant && !q.when ? 'at this time'", "instant && r.step < 0 ? 'at this time'"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: the first and the last point of a TraceQL range do not say what they hold",
    changes: [["src/tools/query.ts", "${edgesText(r)}${unset}", "${unset}"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: one point that holds a part of its step is described as two",
    changes: [["src/tools/numbers.ts", "Math.floor(start / step) + 1 >= Math.ceil(end / step)", "start > end"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: the longest window decides whether a table leaves something out",
    changes: [["src/tools/numbers.ts", "const shortest = Math.min(...windows)", "const shortest = Math.max(...windows)"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: a window is called short only under half a step",
    changes: [["src/tools/numbers.ts", "shortest < r.step ?", "shortest < r.step / 2 ?"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: the refused log lines of a trace propose arguments that get_trace does not take",
    changes: [["src/tools/trace.ts", "throw smaller ?", "throw !res ?"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: a range that was shortened here is said to need widening",
    changes: [["src/tools/discover.ts", "  shortened ? `There are no", "  what === '' ? `There are no"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: a refused search counts the calls of the part it was shortened to",
    changes: [["src/tools/upstream.ts", "callsText(q.whole ?? q.r, w)", "callsText(q.r, w)"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: an application approved for metrics lists the labels of log streams",
    changes: [["src/clients.ts", "    logLabels: no,", "    logLabels: q.logLabels,"]],
    tests: ["test/clients.test.ts"],
  },
  {
    name: "D110: a line of a data block begins like one of this server's own",
    changes: [["src/untrusted.ts", "breakLines(breakRoles(body.endsWith('\\n') || body === '' ? body : body + '\\n'))", "breakRoles(body.endsWith('\\n') || body === '' ? body : body + '\\n')"]],
    tests: ["test/injection.test.ts"],
  },
  {
    name: "D110: a line of a data block begins like the sentence about data blocks",
    changes: [["src/untrusted.ts", ".replace(LINE_NOTICE, '$1·')", ""]],
    tests: ["test/injection.test.ts"],
  },
  {
    name: "D110: lines too long for one answer are not asked for again in parts",
    changes: [["src/tools/query.ts", "res.errorType === 'too_large' && limit > 1", "res.errorType === 'none' && limit > 1"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: a page of lines too long for one answer is refused",
    changes: [["src/tools/lines.ts", "!fewer && wanted > 1", "!fewer && wanted < 0"]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: the lines of a trace too long for one answer are refused",
    changes: [["src/tools/trace.ts", "&& most === MAX_TRACE_LINES)", "&& most < 0)"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: "D110: an answer does not say that it asked for fewer lines",
    changes: [["src/tools/query.ts", "    spec.note += fewerText(limit)\n", ""]],
    tests: ["test/reading.test.ts"],
  },
  {
    name: "D110: a span that was not looked for is said not to exist",
    changes: [["src/tools/trace.ts", "!hits.length && q.near", "!hits.length && q.near === 'x'"]],
    tests: ["test/traces.test.ts"],
  },
  {
    name: 'a regular expression that is not read counts as one that takes the empty text',
    changes: [['src/promql.ts', 'if (e instanceof RegexError) return false', 'if (e instanceof RegexError) return true']],
  },
]
if (CHECK) (await import('../../deploy/ci/mutants-check.cjs')).default(root, MUTANTS.map((m) => ({ name: m.name, edits: m.changes })))

const only = process.argv.slice(2).map(Number)
const out = mkdtempSync(join(tmpdir(), 'viz-mcp-mutants-'))
/** Runs the suite, or the test files a mutant names (`tests`); the report, or null when it did not finish. */
const suite = (name, files = []) => {
  const report = join(out, `${name}.json`)
  try {
    execFileSync('npx', ['vitest', 'run', ...files, '--maxWorkers=2', '--no-fsModuleCache', '--reporter=json', `--outputFile=${report}`], { cwd: root, stdio: 'ignore', timeout: 600_000 })
  } catch {
    /* a failing suite is what a mutant is for */
  }
  try {
    return JSON.parse(readFileSync(report, 'utf8'))
  } catch {
    return null
  }
}
// The tests must pass before the first mutant: one that fails anyway, or cannot start, says nothing about any of them.
const unmutated = suite('unmutated')
if (!unmutated?.success) {
  const failed = (unmutated?.testResults ?? []).filter((f) => f.status === 'failed').map((f) => `${f.name.replace(/^.*\/test\//, '')}: ${f.assertionResults.find((a) => a.status === 'failed')?.fullName ?? String(f.message).split('\n')[0]}`)
  console.error(`the unmutated tests fail:\n${failed.slice(0, 8).join('\n') || 'the suite wrote no report; run `npx vitest run` in this copy to see why'}`)
  rmSync(out, { recursive: true, force: true })
  process.exit(2)
}
const rows = []
for (const [i, m] of MUTANTS.entries()) {
  const n = i + 1
  if (only.length && !only.includes(n)) continue
  const originals = new Map()
  try {
    for (const [file, from, to] of m.changes) {
      const path = join(root, file)
      const text = originals.get(path) ?? readFileSync(path, 'utf8')
      if (!originals.has(path)) originals.set(path, text)
      const current = readFileSync(path, 'utf8')
      const count = current.split(from).length - 1
      if (count !== 1) throw new Error(`mutant ${n}: expected exactly one occurrence in ${file}, found ${count}: ${from}`)
      writeFileSync(path, current.replace(from, () => to))
    }
    // No report: the suite did not finish (it hung or timed out). Reported as such, never as killed.
    const report = suite(`m${n}`, m.tests)
    const noResult = report === null
    const r = report ?? { numFailedTests: 0, testResults: [] }
    const failedFiles = r.testResults.filter((f) => f.status === 'failed').map((f) => f.name.replace(/^.*\/test\//, '').replace('.test.ts', ''))
    const failedTests = r.numFailedTests
    rows.push({ n, name: m.name, killed: failedTests > 0, noResult, failedTests, by: failedFiles.join(', ') })
    console.log(`${n}\t${failedTests > 0 ? 'KILLED' : noResult ? 'NO RESULT (rerun)' : 'SURVIVED'}\t${failedTests} failing\t${failedFiles.join(', ')}\t${m.name}`)
  } finally {
    for (const [path, text] of originals) writeFileSync(path, text)
  }
}
rmSync(out, { recursive: true, force: true })
console.log('\n| # | Mutant | Caught by (failing tests) |\n|---|---|---|')
for (const r of rows) console.log(`| ${r.n} | ${r.name} | ${r.killed ? `${r.by} (${r.failedTests})` : r.noResult ? '**NO RESULT**' : '**SURVIVED**'} |`)
const survived = rows.filter((r) => !r.killed)
console.log(`\n${rows.length - survived.length} of ${rows.length} killed.`)
process.exit(survived.length ? 1 : 0)
