#!/usr/bin/env node
// Mutation check for the docs generator (AGENTS.md, "Tests must have teeth"; design/DECISIONS.md D98): each mutant is one text
// replacement in a file of docs/; docs/'s tests must fail with it. A mutant marked `rebuild` changes what is generated: docs/site.json
// is rebuilt from the mutated sources first, so the tests read the mutated output and the freshness test cannot be what catches
// it; a build that refuses the mutant (a described() table, a link to a heading that is gone) counts as caught, by the build.
// Every file it touches, site.json included, is restored after each mutant, also on failure.
//
//   node scripts/mutants.mjs [name substring]   (from docs/, in a COPY of the tree outside any git work tree, with mcp/node_modules)
//   node scripts/mutants.mjs --check            (anywhere: lists the mutants whose text is not in their file exactly once; exits 1
//                                                if there is one)
//
// The copy: `git archive HEAD | tar -x -C <copy>`, then the uncommitted files over it, and mcp/node_modules linked or installed
// there (the build introspects the MCP server). It edits sources in place, so never in the work tree: a mutant caught in a
// commit ships.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DOCS = new URL('..', import.meta.url).pathname
const ROOT = join(DOCS, '..')
const NODE = ['--experimental-transform-types', '--no-warnings', '--import', './lib/hooks.mjs']
const ALL = ['test/drift.test.mjs', 'test/openapi.test.mjs', 'test/render.test.mjs', 'test/examples.test.mjs']
const R = { rebuild: true, tests: ALL }
const API = { tests: ['test/openapi.test.mjs'] }

/** [name, file (from the repository's root), text, replacement, { rebuild?, tests? }] */
const MUTANTS = [
  // What the generator refuses.
  ['D1 described() accepts words for a limit the code dropped', 'docs/lib/generate.mjs', 'if (missing.length || extra.length) throw', 'if (missing.length) throw', { tests: ['test/render.test.mjs'] }],
  ['D2 described() accepts a limit without words', 'docs/lib/generate.mjs', 'if (missing.length || extra.length) throw', 'if (extra.length) throw', { tests: ['test/render.test.mjs'] }],
  ['D3 a javascript: link is rendered', 'docs/lib/markdown.mjs', 'if (!/^(https?:\\/\\/|\\/|#|mailto:)/.test(href)) throw', 'if (false) throw', { tests: ['test/render.test.mjs'] }],
  ['D4 < is not escaped', 'docs/lib/markdown.mjs', "const ESC = { '&': '&amp;', '<': '&lt;',", "const ESC = { '&': '&amp;', '<': '<',", { tests: ['test/render.test.mjs'] }],
  // What the pages say, against the code (drift).
  ['D5 a page names a path viz does not answer', 'docs/pages/50-dashboards.md', '`GET /api/v1/control/proposals?status=open`', '`GET /api/v1/control/proposal?status=open`', R],
  ['D6 the Reference drops the control routes table', 'docs/pages/80-reference.md', '{{block:routes-control}}', '', R],
  ['D7 a page names a scope that does not exist', 'docs/pages/60-keys-and-scopes.md', '`dashboards:read`', '`dashboards:view`', R],
  ['D8 the tool catalog drops the last tool', 'docs/lib/generate.mjs', 'function toolCatalog(f, live, examples) {', 'function toolCatalog(f, live0, examples) {\n  const live = { ...live0, tools: live0.tools.slice(0, -1) }', R],
  ['D9 a curl example asks a path viz does not route', 'docs/pages/40-query.md', 'curl -sS https://viz.bitcru.sh/api/v1/query_range \\', 'curl -sS https://viz.bitcru.sh/api/v1/query_rangez \\', { tests: ['test/examples.test.mjs'] }],
  ['D10 a tool example with an argument its schema does not have', 'docs/examples/tools.json', '"arguments": { "q": "checkout latency", "limit": 10 }', '"arguments": { "q": "checkout latency", "limit": 10, "no_such_argument": 1 }', { tests: ['test/examples.test.mjs'] }],
  ['D11 a page changed and site.json not rebuilt', 'docs/pages/90-changelog.md', 'Public documentation at', 'Public docs at', { tests: ['test/render.test.mjs'] }],
  ['D12 the server card names another endpoint', 'docs/build.mjs', 'url: `${origin}${f.mcp.path}`', 'url: `${origin}/mcp/`', R],
  ['D13 the Reference drops the query paths', 'docs/pages/80-reference.md', '{{block:routes-metrics}}', '', R],
  ['D14 a sign-in path is listed under another name', 'docs/lib/routes.mjs', "signIn('revoke', 'POST', '/oauth/revoke',", "signIn('revoke', 'POST', '/oauth/revoked',", R],
  ['D15 an example for a tool the server does not have (a tool renamed or split)', 'docs/examples/tools.json', '  "tools": {', '  "tools": {\n    "no_such_tool": { "why": "a tool that is gone", "arguments": {} },', { tests: ['test/examples.test.mjs'] }],
  // The forms the design review asked for (review of D98, R1, R7, R8, R13, R16).
  ['D16 a reference table does not fold', 'docs/lib/markdown.mjs', '<table class="vz-table vz-docs-table" data-fold>', '<table class="vz-table vz-docs-table">', R],
  ['D17 a folded row has no key', 'docs/lib/markdown.mjs', "k === 0 ? ' data-key' : ", "k === 0 ? '' : ", R],
  ['D18 a column of numbers is not aligned right', 'docs/lib/markdown.mjs', "const right = (k) => b.align[k] === 'right' || numeric[k]", "const right = (k) => b.align[k] === 'right'", R],
  ['D19 a code span breaks inside a word', 'docs/lib/markdown.mjs', "html.replace(/((?<!:\\/?)\\/|[?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/([a-z])(?=[a-z])/g, '$1<wbr>')", R],
  ['D20 a code span\'s break hint splits an escape', 'docs/lib/markdown.mjs', "html.replace(/((?<!:\\/?)\\/|[?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/((?<!:\\/?)\\/|[?,&])(?=[^\\s])/g, '$1<wbr>')", R],
  ['D21 a folded code block is open (or not folded)', 'docs/lib/markdown.mjs', "  if (b.attrs.fold === undefined) return figure\n", "  if (true) return figure\n", R],
  ['D22 the contents never list ### headings', 'docs/lib/markdown.mjs', '      if (opts.tocDepth === 3) toc.push(', '      if (false) toc.push(', R],
  ['D23 the 404 page loses its mark for the path', 'docs/build.mjs', "'<p class=\"vz-page-sub\"><code><!--viz:path--></code> is not a page.</p>'", "'<p class=\"vz-page-sub\">This address is not a page.</p>'", R],
  ['D24 the 404 page names an address of its own', 'docs/lib/page.mjs', '  const links = opts.notFound\n    ? \'\'', '  const links = false\n    ? \'\'', R],
  ['D25 the script keeps every code block a Tab stop', 'docs/assets/docs.js', "        pre.removeAttribute('tabindex')\n", '', R],
  ['D26 "Close contents" never shows', 'docs/assets/docs.js', '      close.hidden = false\n', '', R],
  ['D27 a tool without an example stops the catalog', 'docs/lib/generate.mjs', '    const ex = examples[t.name]\n', "    const ex = examples[t.name]\n    if (!ex) throw new Error(`no example for ${t.name}`)\n", { tests: ['test/render.test.mjs'] }],
  ['D29 a code span breaks inside a host name', 'docs/lib/markdown.mjs', "html.replace(/((?<!:\\/?)\\/|[?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/((?<!:\\/?)\\/|[.?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", R],
  ['D30 a date breaks at its hyphens', 'docs/lib/markdown.mjs', "'<span class=\"vz-docs-nowrap\">$&</span>'", "'$&'", R],
  ['D37 emphasis with one asterisk is passed through, asterisks and all', 'docs/lib/markdown.mjs', "if (c === '*' && /^", "if (false && /^", R],
  ['D38 the approval page links to a part of the MCP page that is not there', 'app/src/connect/ConnectPage.tsx', '<Doc to="mcp#approve-remote">', '<Doc to="mcp#approve-elsewhere">', { tests: ['test/drift.test.mjs'] }],
  ['D43 a command of the monitors page no longer says which scope it needs', 'docs/pages/52-monitors.md', 'This needs a key with `monitors:write`; `admin` is not enough:', 'This tries a file; `admin` is not enough:', { tests: ['test/examples.test.mjs'] }],
  ['D44 a command names a scope that will not do', 'docs/pages/50-dashboards.md', 'It needs a key with `dashboards:read` or', 'It needs a key with `monitors:read` or', { tests: ['test/examples.test.mjs'] }],
  ['D45 the guide gives its key one scope more', 'docs/pages/10-getting-started.md', 'make a new key with `write` and `read`.', 'make a new key with `write`, `read` and `monitors:write`.', { tests: ['test/examples.test.mjs'] }],
  ['D46 the line that reads the key is two lines again', 'docs/pages/10-getting-started.md', 'read -rs VIZ_KEY; export VIZ_KEY; echo', 'read -rs VIZ_KEY\nexport VIZ_KEY', { tests: ['test/examples.test.mjs'] }],
  ['D47 the scan misses the codes of a refused key at the monitors API', 'docs/lib/sources.mjs', "e\\.status === (?<status>\\d{3}) \\? '(?<code>", "f\\.status === (?<status>\\d{3}) \\? '(?<code>", R],
  ['D48 the errors page leaves out the codes of the monitors API', 'docs/pages/70-errors-and-limits.md', '{{block:errors-monitors}}', '', R],
  ['D49 a code the control plane may refuse a tool with is in neither list', 'docs/lib/generate.mjs', "'spec-too-large', 'stale-revision',", "'spec-too-large',", R],
  ['D50 a code that no tool meets is listed though the control plane has dropped it', 'docs/lib/generate.mjs', "  'self-apply': 'a person applies proposals',", "  'self-apply': 'a person applies proposals',\n  'self-decline': 'a person applies proposals',", R],
  ['D54 the page does not say that the first key of a tenant will not do for a monitor', 'docs/pages/52-monitors.md', 'It needs a key with `monitors:write`; `admin` is not enough.', 'It needs a key with `monitors:write`.', { tests: ['test/examples.test.mjs'] }],
  ['D55 a code of the monitors API has no words on what to do', 'docs/lib/generate.mjs', "  undo_expired: 'The time to undo is over.", "  undo_over: 'The time to undo is over.", R],
  ['D39 the heading the approval page links to gets another anchor', 'docs/pages/20-mcp.md', '{#approve-remote}', '{#another-computer}', R],
  ['D31 the 404 ways forward are a sentence, not standalone links', 'docs/build.mjs', '<ul class="vz-links"><!--viz:near--><li><a class="vz-link" href="/docs">Overview</a></li></ul>', '<p class="vz-text"><!--viz:near--> <a class="vz-link" href="/docs">Overview</a></p>', R],
  ['D32 the receiver in Node takes a message however old its signature is', 'docs/pages/54-notifications.md', '  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false\n', '', { tests: ['test/examples.test.mjs'] }],
  ['D33 the receiver in Python leaves the key out of what is signed', 'docs/pages/54-notifications.md', `f"{signature[1]}.{headers.get('Idempotency-Key')}."`, 'f"{signature[1]}."', { tests: ['test/examples.test.mjs'] }],
  ['D34 the receiver in Node acts on a copy', 'docs/pages/54-notifications.md', 'if (!done.has(key)) {', 'if (true) {', { tests: ['test/examples.test.mjs'] }],
  ['D35 the notification on the page has a field that viz does not send', 'docs/pages/54-notifications.md', '  "truncatedAlerts": 0,\n', '  "truncated": 0,\n', { tests: ['test/examples.test.mjs'] }],
  ['D36 /openapi.json leaves out what viz sends to a webhook', 'docs/lib/openapi.mjs', '    webhooks: services[1].webhooks,\n', '', R],
  ['D40 the example for two receivers sends the tickets to the second one', 'docs/pages/54-notifications.md', '"matchers": ["severity=\\"page\\""]', '"matchers": ["severity!=\\"page\\""]', { tests: ['test/examples.test.mjs'] }],
  ['D41 the route for `DeadMansSwitch` is one that does not get it', 'docs/pages/54-notifications.md', '"matchers": ["alertname=\\"DeadMansSwitch\\""]', '"matchers": ["severity=\\"none\\""]', { tests: ['test/examples.test.mjs'] }],
  ['D42 an example has no title', 'docs/pages/54-notifications.md', '```json title=What_viz_sends check=notification', '```json check=notification', { tests: ['test/examples.test.mjs'] }],
  ['D51 the page gives another time for a repeat', 'docs/pages/54-notifications.md', 'a repeat comes every four hours', 'a repeat comes every six hours', { tests: ['test/examples.test.mjs'] }],
  ['D52 the page leaves out a severity that an anomaly monitor can have', 'docs/pages/54-notifications.md', 'has `page`, `ticket` or `info`', 'has `page` or `ticket`', { tests: ['test/examples.test.mjs'] }],
  ['D53 the settings for `DeadMansSwitch` send every alert to its receiver', 'docs/pages/54-notifications.md', '"receiver": "viz:default",\n    "group_by": ["alertname"],\n    "routes": [{\n      "receiver": "heartbeat"', '"receiver": "heartbeat",\n    "group_by": ["alertname"],\n    "routes": [{\n      "receiver": "heartbeat"', { tests: ['test/examples.test.mjs'] }],
  // The address that an error gives as its `type`, and what to do about each code.
  ['D70 a code of the control plane has no words on what to do', 'docs/lib/generate.mjs', "  'stale-version': 'Read the settings again", "  'stale-settings': 'Read the settings again", R],
  ['D71 the rows of codes have no address', 'docs/lib/markdown.mjs', "plain(b.head[0]) === 'Code'", "plain(b.head[0]) === 'Error'", R],
  ['D72 a code in two tables of a page gives two rows one id', 'docs/lib/markdown.mjs', '    if (id === undefined || ids.has(id)) return \'\'', '    if (id === undefined) return \'\'', { tests: ['test/render.test.mjs'] }],
  ['D73 the address of every error leads to one row', 'docs/build.mjs', 'return [code, `${page}#${codeId(code)}`]', "return [code, `${page}#${codeId('not-found')}`]", R],
  ["D74 the page leaves out the table of the agents' codes", 'docs/pages/70-errors-and-limits.md', '{{block:errors-mcp}}\n', '', R],
  ['D76 a row names what the error says by a placeholder', 'docs/lib/generate.mjs', ".replace('{message}', message)", '', R],
  ['D75 words are kept for a code that is gone', 'docs/lib/generate.mjs', 'if (without.length || gone.length) throw', 'if (without.length) throw', { tests: ['test/render.test.mjs'] }],
  // What Send data says of the senders' files, the paths and the limits (D116).
  ['D56 the printed prometheus.yml loses what is answered 429', 'docs/pages/30-ingest.md', '    queue_config:\n      retry_on_http_429: true\n', '', R],
  ['D57 the printed Collector file has no receivers', 'docs/pages/30-ingest.md', 'receivers:\n  otlp:\n    protocols:\n      grpc:\n      http:\n\n', '', R],
  ['D58 an ingest path the list does not have', 'docs/lib/routes.mjs', "takes('remoteWritePush', '/api/v1/push',", "takes('remoteWritePush', '/api/v1/pushed',", R],
  ['D59 a limit of a log record the page has no words for', 'docs/lib/generate.mjs', "  maxSeverityText: ['The severity text of an OTLP record', bytes],\n", '', R],
  ['D60 the page divides a limit otherwise than the configuration does', 'docs/pages/30-ingest.md', 'in two parts, each with half the limit', 'in three parts, each with a third of the limit', R],
  ['D61 a longer metadata value is not said beside a label\'s', 'docs/lib/generate.mjs', 'if (maxMetadataValue === values.maxValueBytes) return', 'return', { tests: ['test/render.test.mjs'] }],
  ['D62 the row of a metadata entry is named after a label', 'docs/lib/generate.mjs', "['The value of a metadata entry (in OTLP, an attribute)', bytes]", "['The value of a label', bytes]", { tests: ['test/render.test.mjs'] }],
  // /openapi.json, the list of the routes that no service describes, and the tables made from both (D124).
  ['D77 a route of the agent API has another method in the list', 'docs/lib/routes.mjs', "agent('getPrompt', 'POST',", "agent('getPrompt', 'GET',", R],
  ['D78 a query path is listed with the scope that writes', 'docs/lib/routes.mjs', "return { id, tag, path, methods, scope: 'read',", "return { id, tag, path, methods, scope: 'write',", R],
  ['D79 sending metrics is answered 429, says the list', 'docs/lib/routes.mjs', "{ otlp: 'OtlpMetricsAnswer' }", "{ otlp: 'OtlpMetricsAnswer', rated: true }", R],
  ['D80 a field of /healthz is not in the document', 'docs/lib/routes.mjs', "    notes: list(S),\n    checkedMsAgo", '    checkedMsAgo', R],
  ["D81 two services' schemas of one name: the second replaces the first", 'docs/lib/openapi.mjs', "renameSchema(ruler, 'Problem', 'RulerProblem')", 'ruler', R],
  ['D82 a path that two parts describe is taken from the last', 'docs/lib/openapi.mjs', 'if (paths[k]) throw', 'if (false) throw', API],
  ['D83 an operation without a name of its own is let through', 'docs/lib/openapi.mjs', 'if (unnamed.length) throw', 'if (false) throw', API],
  ['D84 an operation that no group has is let through', 'docs/lib/openapi.mjs', 'if (lost.length) throw', 'if (false) throw', API],
  ["D85 a description may cite viz's own records", 'docs/lib/openapi.mjs', 'if (cited) throw', 'if (false) throw', API],
  ['D86 the POST form of a query has its parameters in the address', 'docs/lib/openapi.mjs', "const inUrl = form ? params.filter((x) => x.in === 'path') : params", 'const inUrl = params', R],
  ['D87 the Reference says that a route without a key needs any key', 'docs/lib/generate.mjs', "(scopes === null ? 'no key' :", "(scopes === null ? 'any' :", R],
  ['D88 a table on the Query page leaves out what a path needs', 'docs/lib/generate.mjs', '(x.needs === true) === needed', 'needed === false', R],
  ['D63 the Query page does not say what viz lacks of an API', 'docs/lib/generate.mjs', 'return lacks.length ? ', 'return false ? ', R],
  ['D64 words for the parameters that belong together may leave one out', 'docs/lib/generate.mjs', 'if (words.sort().join() !== have.sort().join()) throw', 'if (false) throw', R],
  ["D65 the row of a resource does not name the parameter it needs", 'docs/lib/routes.mjs', "'Read one resource, named by the parameter `uri`, such as `viz://catalog/panels`'", "'Read one resource'", R],
  ['D66 a call of a tool needs any key, says the Reference', 'docs/lib/generate.mjs', 'r.as ?? scope(r)', 'scope(r)', R],
  ['D89 the Query page does not say that every path takes a timeout', 'docs/pages/40-query.md', ', and a `timeout`, which can only shorten the time a query may take.', '.', R],
  ["D90 the check of the services' answers passes whatever it finds", 'docs/test/document.mjs', 'if (problems.length) throw', 'if (false) throw', API],
  ["D91 the check of the services' answers takes no notice of an unknown parameter", 'docs/test/document.mjs', '{ ...sent, query }', '{ ...sent, query: {} }', API],
  ['D92 an answer is not looked at when it is an error', 'docs/test/document.mjs', 'const ANYWHERE = [405, 500, 502]', 'const ANYWHERE = [404, 405, 418, 500, 502]', API],
  // The pages of the second rewrite: the one that moved, the links to the app, and the examples that are held to the services' code.
  ['D110 the page that moved stands in the contents and the sitemap', 'docs/build.mjs', 'const pages = served.filter((p) => !p.moved)', 'const pages = served', R],
  ['D111 a page may link to one that has moved', 'docs/build.mjs', "if (!p.moved && moved.has(target.replace(/\\.md$/, '')))", "if (false)", { tests: ['test/render.test.mjs'] }],
  ['D112 any address below a page of the app is taken for one', 'docs/build.mjs', "documents.includes(target.split('?')[0])", 'documents.some((d) => target.startsWith(d))', { tests: ['test/render.test.mjs'] }],
  ['D113 a search engine keeps the page that moved', 'docs/lib/page.mjs', "opts.moved ? '<meta name=\"robots\" content=\"noindex\">' : ", '', R],
  ['D114 an old heading is gone from the page that moved', 'docs/pages/50-dashboards-and-monitors.md', '{#receive}', '{#receiving}', R],
  ['D115 an old heading leads nowhere', 'docs/pages/50-dashboards-and-monitors.md', '[On call](/docs/monitors#on-call)', 'See the page on monitors.', R],
  ['D116 a change starts from a revision that the dashboard never had', 'docs/pages/50-dashboards.md', '"baseRevision": "12e8fa74726f0b43ba11275fd0cbd923"', '"baseRevision": "b5b2917cf7445a4743d91cbde461260a"', { tests: ['test/examples.test.mjs'] }],
  ['D117 the dashboard is edited, and the revisions below it are not', 'docs/pages/50-dashboards.md', '"title": "Right now"', '"title": "Now"', { tests: ['test/examples.test.mjs'] }],
  ['D118 a printed body has a field that the API does not know', 'docs/pages/52-monitors.md', '"fromMs": ', '"from": ', { tests: ['test/examples.test.mjs'] }],
  ['D119 the SLO on the page counts the good requests with a query that is none', 'docs/pages/52-monitors.md', '"total": "sum(', '"total": "sum((', { tests: ['test/examples.test.mjs'] }],
  ['D120 a page cannot show a template of Prometheus', 'docs/lib/generate.mjs', '/\\{\\{(?! \\$)[^}]*\\}\\}/g', '/\\{\\{[^}]*\\}\\}/g', R],
  ['D121 the page links to another dashboard than the one it makes', 'docs/pages/50-dashboards.md', '(/dashboards?id=demo_room)', '(/dashboards?id=room)', { tests: ['test/examples.test.mjs'] }],
  ['D122 the example for Slack tells nobody', 'docs/pages/54-notifications.md', '"receiver": "slack"', '"receiver": "viz:default"', { tests: ['test/examples.test.mjs'] }],
  ['D123 a sentence that begins with a status is a numbered list', 'docs/lib/markdown.mjs', 'if (ordered && Number(m[2]) !== items.length + 1) throw', 'if (false) throw', { tests: ['test/render.test.mjs'] }],
  ['D124 a code span breaks between https: and the host', 'docs/lib/markdown.mjs', "html.replace(/((?<!:\\/?)\\/|[?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/([/?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", R],
  ['D125 Troubleshooting quotes a message that viz does not write', 'docs/pages/68-troubleshooting.md', '### `exceeded maximum resolution of', '### `exceeded the maximum resolution of', { rebuild: true, tests: ['test/drift.test.mjs'] }],
  ['D126 a word of a quoted message is another than the service has', 'edge/src/logs.ts', 'without labels', 'that has no labels', { tests: ['test/drift.test.mjs'] }],
  ['D127 the pages do not name the guide for agents in their HTML', 'docs/lib/page.mjs', '<link rel="service-doc" href="/docs/mcp">\n', '', R],
  ['D128 a list may be written as one value, with commas and no spaces', 'docs/lib/generate.mjs', "if (v !== null && typeof v === 'object') throw", "if (false) throw", { tests: ['test/render.test.mjs'] }],
  ['D129 the command for a shorter retention confirms by itself what it would delete', 'docs/pages/65-control.md', '"trace_days": 30}, "dryRun": true}', '"trace_days": 30}, "confirmShorter": true, "dryRun": true}', { tests: ['test/examples.test.mjs'] }],
  ['D130 a second heading that the address names is not marked', 'design-system/src/components.css', ':is(.vz-section-title, .vz-docs-h3):target { width', ':is(.vz-section-title):target { width', { rebuild: true, tests: ['test/render.test.mjs'] }],
  ['D132 the monitor for a slow service does not say what Python needs', 'docs/pages/52-monitors.md', 'by itself](/docs/from-an-application#ask); in Python [one more variable](/docs/from-an-application#start) has to be set for that. The metric', 'by itself](/docs/from-an-application#ask). The metric', { tests: ['test/examples.test.mjs'] }],
  ['D133 half of the mark is printed', 'design-system/src/components.css', '@media print { .vz-docs-page :is(.vz-section-title, .vz-docs-h3):target { background: none; box-shadow: none; } }', '', { rebuild: true, tests: ['test/render.test.mjs'] }],
  ['D131 an error type of the query API has no advice, and the build goes on', 'docs/lib/generate.mjs', "  timeout: 'Ask for a shorter time or fewer series, or send it again',\n", '', R],
  ['D28 the pages name the read-only tools as the ones that write', 'docs/lib/sources.mjs', 'registry.TOOLS.filter((t) => !t.readOnly)', 'registry.TOOLS.filter((t) => t.readOnly)', { tests: ['test/render.test.mjs'] }],
]

const stale = MUTANTS.filter(([, file, from]) => readFileSync(join(ROOT, file), 'utf8').split(from).length !== 2)
if (stale.length || process.argv[2] === '--check') {
  for (const [name, file] of stale) console.log(`NOT APPLIED  ${name} (its text is not in ${file} exactly once)`)
  console.log(`${MUTANTS.length - stale.length} of ${MUTANTS.length} mutants apply`)
  process.exit(stale.length ? 1 : 0)
}
try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DOCS, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see above).')
  process.exit(2)
} catch {
  // not a work tree: go on
}

const env = { ...process.env, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' }
const SITE = join(DOCS, 'site.json')
const site = readFileSync(SITE, 'utf8')
/** What fails with the tree as it is, and whether that is a test that ran (or the build) or a run without a result; null when nothing does. */
const failure = (opts) => {
  if (opts.rebuild) {
    try {
      execFileSync('node', [...NODE, 'build.mjs'], { cwd: DOCS, env, stdio: 'pipe', timeout: 300_000 })
    } catch (e) {
      return { killed: true, by: `the build refused it: ${String(e.stderr ?? '').split('\n').find((l) => /Error/.test(l)) ?? 'error'}`.slice(0, 160) }
    }
  }
  try {
    execFileSync('node', [...NODE, '--test', '--test-concurrency=2', ...opts.tests], { cwd: DOCS, env, stdio: 'pipe', timeout: 600_000 })
    return null
  } catch (e) {
    const out = String(e.stdout ?? '')
    // Only a test that ran and failed kills a mutant; a file that did not load is reported as no result.
    const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/^test\/[^ ]+\.test\.mjs$/.test(n))
    return names.length ? { killed: true, by: `${names.length} failed, e.g. "${names[0].slice(0, 120)}"` } : { killed: false, by: '(NO RESULT: no test ran to a failure; rerun)', out: out + String(e.stderr ?? '') }
  }
}

const chosen = MUTANTS.filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))
// What the chosen mutants run must pass before the first of them: a test that fails anyway, or cannot start, says nothing about any.
for (const key of new Set(chosen.map((m) => JSON.stringify(m[4])))) {
  const opts = JSON.parse(key)
  const failed = failure(opts)
  writeFileSync(SITE, site)
  if (!failed) continue
  console.error(`the unmutated tests fail (${opts.rebuild ? 'build.mjs, then ' : ''}${opts.tests.join(' ')}): ${failed.by}\n${(failed.out ?? '').split('\n').filter((l) => /[Ee]rror|not find/.test(l)).slice(0, 8).join('\n')}`)
  process.exit(2)
}
const results = []
for (const [name, file, from, to, opts] of chosen) {
  const edits = [[file, from, to]]
  const originals = edits.map(([f]) => [f, readFileSync(join(ROOT, f), 'utf8')])
  let failed
  try {
    for (const [f, a, b] of edits) writeFileSync(join(ROOT, f), readFileSync(join(ROOT, f), 'utf8').replace(a, () => b)) // literal: a $& in a replacement is text, not the match
    failed = failure(opts)
  } finally {
    for (const [f, text] of originals) writeFileSync(join(ROOT, f), text)
    writeFileSync(SITE, site)
  }
  const verdict = failed?.killed ? 'killed  ' : 'SURVIVED'
  const by = failed?.by
  results.push({ name, killed: verdict !== 'SURVIVED' })
  console.log(`${verdict} ${name}${by ? ` — ${by}` : ''}`)
}
const survived = results.filter((r) => !r.killed)
console.log(`${results.length - survived.length} of ${results.length} killed`)
process.exit(survived.length ? 1 : 0)
