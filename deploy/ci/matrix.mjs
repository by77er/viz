#!/usr/bin/env node
// The CI matrix, from what is in THIS checkout. A component whose directory is missing (app/
// and design-system/ on main, for now) is left out with a notice instead of failing; a test
// file that needs a missing directory is excluded with a warning that names the reason.
//
//   node deploy/ci/matrix.mjs            → GitHub output lines: ts=<json> rust=<json> wasm=<json> notices=<json>
//   node deploy/ci/matrix.mjs --pretty   → the same, readable
//   node deploy/ci/matrix.mjs --annotations → one GitHub ::notice per component or test left out
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT } from '../lib/common.mjs'

/**
 * TypeScript components. `wasm`: needs the built engines (artifact `wasm-engines`).
 * `install`: other directories whose node_modules a test or a `prepare` script imports from.
 * `rust`: the job needs the Rust toolchain, because `prepare` builds a native example.
 * `prepare`: commands run in the component's directory after the installs and before tsc, for
 * fixtures that are generated and git-ignored (tens of MB). `needs`: directories
 * without which the component cannot run at all. `tsc: false`: the component has no TypeScript to
 * check (plain Node tools). `commands`: further checks, run in the component's directory after
 * the tests. `optional`: test files that import from a
 * directory that may be absent, excluded (tsc and vitest) when it is; `imports` is the text in
 * that file that makes it depend on `needs`, and deploy/test/matrix.test.mjs fails once the file
 * no longer contains it, so an exclusion cannot outlive its reason.
 */
/** Where CI's export build of the app is handed over: the runner's temporary directory, outside the checkout. */
const APP_EXPORT = '$' + '{RUNNER_TEMP:-$' + '{TMPDIR:-/tmp}}/viz-app-export'

export const TS = [
  { dir: 'shard', wasm: true },
  { dir: 'edge' },
  { dir: 'ledger' },
  // flush, compact and engine/wasm read the files they write back with hyparquet, an implementation
  // viz did not write, which lives in bench/node_modules.
  { dir: 'flush', wasm: true, install: ['bench'] },
  { dir: 'compact', wasm: true, install: ['bench'] },
  { dir: 'janitor', wasm: true },
  { dir: 'stack', wasm: true, install: ['bench'], optional: [{ file: 'test/e2e.test.ts', needs: 'bench/package.json', imports: 'bench/node_modules/hyparquet', why: 'imports hyparquet from bench/node_modules' }] },
  // query's trace and log tests compare the Worker's answers with the native engines' over a
  // generated corpus: tools/gen-signal-fixtures.sh builds engine/wasm-query's example
  // signal_fixtures and runs edge/scripts/otel-corpus.mjs, which imports from edge/node_modules.
  // The benchmark's fixtures (example signal_bench, 7 and 12 MB) are not generated in CI.
  {
    dir: 'query',
    wasm: true,
    install: ['edge'],
    rust: true,
    prepare: ['tools/gen-signal-fixtures.sh'],
    optional: [{ file: 'test/signals.bench.ts', needs: 'query/test/fixtures/signals/bench-small.json', imports: 'fixtures/signals/bench-small.json', why: 'is a benchmark over fixtures CI does not generate' }],
  },
  { dir: 'control' },
  { dir: 'dashboard' },
  { dir: 'anomaly' },
  // ruler: the tests of what a rule counts and records run PromQL in the built query engine (test/metrics.ts);
  // one test holds the app mock's copy of the annotation rendering (app/mock/render.ts) to the ruler's own.
  { dir: 'ruler', wasm: true, optional: [{ file: 'test/app-mock-render.test.ts', needs: 'app/mock/render.ts', imports: 'app/mock/render', why: "holds the app mock's copy of the annotation rendering to the ruler's" }] },
  { dir: 'publisher' },
  // mcp's test/real runs the tools against the real query service and write path in one workerd.
  { dir: 'mcp', wasm: true },
  { dir: 'engine/wasm', wasm: true, install: ['bench'] },
  { dir: 'deploy' },
  // The end-to-end harness's own tests. The suites need a deployed stage: the workflow "End to end" (e2e.yml) runs them, by hand.
  { dir: 'e2e', tsc: false },
  // The web app. Its sources import the design system's generated dist/ (git-ignored), which
  // scripts/ensure-design-system.mjs generates before tsc; the token check (check:tokens, without
  // the rendered audit) parses with css-tree and parse5 from design-system/node_modules. After
  // the unit tests: the production build made as the deploy makes it, from an export of app/ and
  // what deploy/workers.json says it needs (deploy/app.mjs handover, the deploy workflow's
  // app-build job, without secrets; an import from outside that export fails here, as it failed a
  // production deploy on 2026-12-05), and that build read by app/serve.json's rules as the deploy
  // reads it (deploy/ci/app-build.mjs), so a file the gateway would not know how to serve fails a
  // pull request, not a deploy. `--release ci-export` is no commit: the handover's source gate
  // (production only) does not apply, and the build is not kept. The suites that need a browser or
  // the local stack (npm run e2e, e2e:real, contract) run in jobs of their own: browsers.mjs.
  {
    dir: 'app',
    // dashboard: the dashboards views import the viz.dashboard/v1 model from dashboard/src by
    // relative path (no package of its own is needed for that: nothing is installed there).
    // contracts: the approval page imports the OAuth contract (its path, its media type, the scopes' words; D107).
    needs: ['design-system', 'dashboard', 'contracts'],
    install: ['design-system'],
    prepare: ['node scripts/ensure-design-system.mjs'],
    commands: ['npm run check:tokens', `node ../deploy/app.mjs handover --release ci-export --out "${APP_EXPORT}"`, `node ../deploy/ci/app-build.mjs "${APP_EXPORT}/dist"`],
  },
  // The design system: plain Node tools, no TypeScript. `npm test` runs the checks' mutation
  // corpus except the mutants only a browser can catch (VIZ_SLOW=1, not run in CI); the check runs
  // here without its rendered part, which browsers.mjs runs with the page audit (tools/audit.mjs).
  { dir: 'design-system', tsc: false, commands: ['node tools/check.mjs --no-render'] },
  // The public demo (D97): a synthetic shop's generator and feeder, and the one Worker that serves the recording of it. Its sources
  // and tests read other components' sources by relative path (nothing is installed there): the dashboards' and monitors' own
  // validators, the ingest decoder and the storage engine, through which the metric snapshot is made, the query engine and query's
  // reading of parameters, and the app's list of files and its reading of a recording. `npm test` makes the snapshot (4 MB,
  // git-ignored, under a minute) and holds it to the stage's recorded answers. Not run in CI: the browser tour (frozen/e2e/tour.mjs).
  { dir: 'demo', wasm: true, needs: ['contracts', 'dashboard', 'ruler', 'anomaly', 'edge', 'query', 'shard', 'app', 'design-system'], commands: ['npm run typecheck'] },
  // The public docs (D98): plain Node, no TypeScript of their own. The tests import the TypeScript sources they document
  // (Node's type stripping) and ask the MCP server for its tools/list, so mcp/'s packages are installed; they fail when
  // docs/site.json is not what the sources build, or when a page names something the code does not have.
  { dir: 'docs', tsc: false, needs: ['contracts', 'mcp', 'control', 'ruler', 'edge', 'query', 'design-system'], install: ['mcp'] },
]

/** Rust crates: `cargo test -j 2` in each. */
export const RUST = ['engine/storage', 'engine/promql', 'engine/query', 'engine/goregex', 'engine/traceql', 'engine/logql', 'engine/wasm', 'engine/wasm-query']

/** The WASM modules other jobs need, and the scripts that build them. */
export const WASM = [
  { build: 'engine/wasm/build.sh', output: 'engine/wasm/js/viz_engine.wasm' },
  { build: 'engine/wasm-query/build.sh', output: 'engine/wasm-query/js/viz_query.wasm' },
]

export function matrix(root = REPO_ROOT) {
  const has = (p) => existsSync(join(root, p))
  const notices = []
  const ts = []
  for (const c of TS) {
    if (!has(join(c.dir, 'package.json'))) {
      notices.push(`${c.dir}: not in this checkout; skipped`)
      continue
    }
    const missing = (c.needs ?? []).filter((d) => !has(d))
    if (missing.length) {
      notices.push(`${c.dir}: skipped, needs ${missing.join(', ')}, which is not in this checkout`)
      continue
    }
    const exclude = []
    for (const o of c.optional ?? []) {
      if (has(o.needs)) continue
      exclude.push(o.file)
      notices.push(`${c.dir}/${o.file}: excluded because ${o.needs} is not in this checkout (it ${o.why}); see deploy/README.md "Needed changes"`)
    }
    const install = (c.install ?? []).filter((d) => has(join(d, 'package-lock.json')))
    const lock = has(join(c.dir, 'package-lock.json'))
    ts.push({
      dir: c.dir,
      wasm: Boolean(c.wasm),
      install: install.join(' '),
      lockfiles: [lock ? `${c.dir}/package-lock.json` : null, ...install.map((d) => `${d}/package-lock.json`)].filter(Boolean).join('\n') || 'deploy/package-lock.json',
      npm: lock,
      rust: Boolean(c.rust),
      tsc: lock && c.tsc !== false,
      prepare: (c.prepare ?? []).join(' && '),
      exclude: exclude.join(' '),
      commands: (c.commands ?? []).join(' && '),
    })
  }
  const rust = RUST.filter((d) => {
    if (has(join(d, 'Cargo.toml'))) return true
    notices.push(`${d}: not in this checkout; skipped`)
    return false
  })
  const wasm = WASM.filter((w) => has(w.build))
  return { ts, rust, wasm, notices }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = matrix()
  if (process.argv.includes('--pretty')) console.log(JSON.stringify(m, null, 2))
  else if (process.argv.includes('--annotations')) for (const n of m.notices) console.log(`::notice title=CI: not run in this checkout::${n}`)
  else for (const [k, v] of Object.entries(m)) console.log(`${k}=${JSON.stringify(v)}`)
}
