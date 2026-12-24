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
const ALL = ['test/drift.test.mjs', 'test/render.test.mjs', 'test/examples.test.mjs']
const R = { rebuild: true, tests: ALL }

/** [name, file (from the repository's root), text, replacement, { rebuild?, tests? }] */
const MUTANTS = [
  // What the generator refuses.
  ['D1 described() accepts words for a limit the code dropped', 'docs/lib/generate.mjs', 'if (missing.length || extra.length) throw', 'if (missing.length) throw', { tests: ['test/render.test.mjs'] }],
  ['D2 described() accepts a limit without words', 'docs/lib/generate.mjs', 'if (missing.length || extra.length) throw', 'if (extra.length) throw', { tests: ['test/render.test.mjs'] }],
  ['D3 a javascript: link is rendered', 'docs/lib/markdown.mjs', 'if (!/^(https?:\\/\\/|\\/|#|mailto:)/.test(href)) throw', 'if (false) throw', { tests: ['test/render.test.mjs'] }],
  ['D4 < is not escaped', 'docs/lib/markdown.mjs', "const ESC = { '&': '&amp;', '<': '&lt;',", "const ESC = { '&': '&amp;', '<': '<',", { tests: ['test/render.test.mjs'] }],
  // What the pages say, against the code (drift).
  ['D5 a page names a path viz does not answer', 'docs/pages/40-query.md', '| `/api/v1/query_range` |', '| `/api/v1/query_ranges` |', R],
  ['D6 the Reference drops the control routes table', 'docs/pages/80-reference.md', '{{block:control-routes}}', '', R],
  ['D7 a page names a scope that does not exist', 'docs/pages/60-keys-and-scopes.md', '`dashboards:read`', '`dashboards:view`', R],
  ['D8 the tool catalog drops the last tool', 'docs/lib/generate.mjs', 'function toolCatalog(f, live, examples) {', 'function toolCatalog(f, live0, examples) {\n  const live = { ...live0, tools: live0.tools.slice(0, -1) }', R],
  ['D9 a curl example asks a path viz does not route', 'docs/pages/40-query.md', 'curl -sS https://viz.bitcru.sh/api/v1/query_range \\', 'curl -sS https://viz.bitcru.sh/api/v1/query_rangez \\', { tests: ['test/examples.test.mjs'] }],
  ['D10 a tool example with an argument its schema does not have', 'docs/examples/tools.json', '"arguments": { "q": "checkout latency", "limit": 10 }', '"arguments": { "q": "checkout latency", "limit": 10, "no_such_argument": 1 }', { tests: ['test/examples.test.mjs'] }],
  ['D11 a page changed and site.json not rebuilt', 'docs/pages/90-changelog.md', 'Public documentation at', 'Public docs at', { tests: ['test/render.test.mjs'] }],
  ['D12 the server card names another endpoint', 'docs/build.mjs', 'url: `${origin}${f.mcp.path}`', 'url: `${origin}/mcp/`', R],
  ['D13 the Reference drops the query paths', 'docs/pages/80-reference.md', '{{block:query-paths}}', '', R],
  ['D14 the sign-in table leaves out the paths control routes', 'docs/lib/generate.mjs', 'const paths = [...f.gateway.mcpOauthPaths, ...f.gateway.controlOauthPaths]', 'const paths = [...f.gateway.mcpOauthPaths]', R],
  ['D15 an example for a tool the server does not have (a tool renamed or split)', 'docs/examples/tools.json', '  "tools": {', '  "tools": {\n    "no_such_tool": { "why": "a tool that is gone", "arguments": {} },', { tests: ['test/examples.test.mjs'] }],
  // The forms the design review asked for (review of D98, R1, R7, R8, R13, R16).
  ['D16 a reference table does not fold', 'docs/lib/markdown.mjs', '<table class="vz-table vz-docs-table" data-fold>', '<table class="vz-table vz-docs-table">', R],
  ['D17 a folded row has no key', 'docs/lib/markdown.mjs', "k === 0 ? ' data-key' : ", "k === 0 ? '' : ", R],
  ['D18 a column of numbers is not aligned right', 'docs/lib/markdown.mjs', "const right = (k) => b.align[k] === 'right' || numeric[k]", "const right = (k) => b.align[k] === 'right'", R],
  ['D19 a code span breaks inside a word', 'docs/lib/markdown.mjs', "html.replace(/([/?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/([a-z])(?=[a-z])/g, '$1<wbr>')", R],
  ['D20 a code span\'s break hint splits an escape', 'docs/lib/markdown.mjs', "html.replace(/([/?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/([/?,&])(?=[^\\s])/g, '$1<wbr>')", R],
  ['D21 a folded code block is open (or not folded)', 'docs/lib/markdown.mjs', "  if (b.attrs.fold === undefined) return figure\n", "  if (true) return figure\n", R],
  ['D22 the contents never list ### headings', 'docs/lib/markdown.mjs', '      if (opts.tocDepth === 3) toc.push(', '      if (false) toc.push(', R],
  ['D23 the 404 page loses its mark for the path', 'docs/build.mjs', "'<p class=\"vz-page-sub\"><code><!--viz:path--></code> is not a page.</p>'", "'<p class=\"vz-page-sub\">This address is not a page.</p>'", R],
  ['D24 the 404 page names an address of its own', 'docs/lib/page.mjs', '  const links = opts.notFound\n    ? \'\'', '  const links = false\n    ? \'\'', R],
  ['D25 the script keeps every code block a Tab stop', 'docs/assets/docs.js', "        pre.removeAttribute('tabindex')\n", '', R],
  ['D26 "Close contents" never shows', 'docs/assets/docs.js', '      close.hidden = false\n', '', R],
  ['D27 a tool without an example stops the catalog', 'docs/lib/generate.mjs', '    const ex = examples[t.name]\n', "    const ex = examples[t.name]\n    if (!ex) throw new Error(`no example for ${t.name}`)\n", { tests: ['test/render.test.mjs'] }],
  ['D29 a code span breaks inside a host name', 'docs/lib/markdown.mjs', "html.replace(/([/?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", "html.replace(/([/.?,]|&amp;)(?=[^\\s])/g, '$1<wbr>')", R],
  ['D30 a date breaks at its hyphens', 'docs/lib/markdown.mjs', "'<span class=\"vz-docs-nowrap\">$&</span>'", "'$&'", R],
  ['D31 the 404 ways forward are a sentence, not standalone links', 'docs/build.mjs', '<ul class="vz-links"><!--viz:near--><li><a class="vz-link" href="/docs">Overview</a></li></ul>', '<p class="vz-text"><!--viz:near--> <a class="vz-link" href="/docs">Overview</a></p>', R],
  // What Send data and /openapi.json say of the ingest paths (D116).
  ['D32 the printed prometheus.yml loses what is answered 429', 'docs/pages/30-ingest.md', '    queue_config:\n      retry_on_http_429: true\n', '', R],
  ['D33 the printed Collector file has no receivers', 'docs/pages/30-ingest.md', 'receivers:\n  otlp:\n    protocols:\n      grpc:\n      http:\n\n', '', R],
  ['D34 a metadata entry of a log is printed as a label of its stream', 'docs/lib/generate.mjs', 'code(label ? matcher({ [label]: value }) : `| ${metadata}="${value}"`)', 'code(matcher({ [label ?? metadata]: value }))', R],
  ['D35 a metric is printed without the suffix of its unit', 'docs/lib/generate.mjs', 'f.names.series({}, {}, { name, unit, kind }).__name__', 'f.names.series({}, {}, { name, kind }).__name__', R],
  ['D36 an ingest path the page has no words for', 'docs/lib/generate.mjs', "  '/api/v1/push': ['The same, at the path that senders to Mimir and Cortex use', 'metrics'],\n", '', R],
  ['D37 /openapi.json: OTLP is answered 204', 'docs/lib/openapi.mjs', '...(otlp ? { 200:', '...(false ? { 200:', R],
  ['D38 /openapi.json: Remote Write is answered 429', 'docs/lib/openapi.mjs', '...(rated ? { 429:', '...(true ? { 429:', R],
  ['D39 the page gives the length of a metadata value that edge could take, not the one it does', 'docs/lib/sources.mjs', 'edgeLimits.metadataValueBytes(ingestVars.INGEST_LOG_VALUE_BYTES)', "edgeLimits.metadataValueBytes('65535')", R],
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
const results = []
for (const [name, file, from, to, opts] of MUTANTS) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue
  const edits = [[file, from, to]]
  const originals = edits.map(([f]) => [f, readFileSync(join(ROOT, f), 'utf8')])
  let verdict = 'SURVIVED'
  let by = ''
  try {
    for (const [f, a, b] of edits) writeFileSync(join(ROOT, f), readFileSync(join(ROOT, f), 'utf8').replace(a, () => b)) // literal: a $& in a replacement is text, not the match
    if (opts.rebuild) {
      try {
        execFileSync('node', [...NODE, 'build.mjs'], { cwd: DOCS, env, stdio: 'pipe', timeout: 300_000 })
      } catch (e) {
        verdict = 'killed  '
        by = `the build refused it: ${String(e.stderr ?? '').split('\n').find((l) => /Error/.test(l)) ?? 'error'}`.slice(0, 160)
      }
    }
    if (!by) {
      try {
        execFileSync('node', [...NODE, '--test', '--test-concurrency=2', ...opts.tests], { cwd: DOCS, env, stdio: 'pipe', timeout: 600_000 })
      } catch (e) {
        const out = String(e.stdout ?? '')
        // Only a test that ran and failed kills a mutant; a file that did not load is reported as no result.
        const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/^test\/[^ ]+\.test\.mjs$/.test(n))
        if (names.length) {
          verdict = 'killed  '
          by = `${names.length} failed, e.g. "${names[0].slice(0, 120)}"`
        } else by = '(NO RESULT: no test ran to a failure; rerun)'
      }
    }
  } finally {
    for (const [f, text] of originals) writeFileSync(join(ROOT, f), text)
    writeFileSync(SITE, site)
  }
  results.push({ name, killed: verdict !== 'SURVIVED' })
  console.log(`${verdict} ${name}${by ? ` — ${by}` : ''}`)
}
const survived = results.filter((r) => !r.killed)
console.log(`${results.length - survived.length} of ${results.length} killed`)
process.exit(survived.length ? 1 : 0)
