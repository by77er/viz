#!/usr/bin/env node
// What CI does for one component, in this checkout: what its tests need, the type check, the tests, and its further checks.
//
//   node deploy/ci/component.mjs                  the components
//   node deploy/ci/component.mjs shard            all of it
//   node deploy/ci/component.mjs shard --setup    only what the tests need: packages, engines, fixtures
//   node deploy/ci/component.mjs shard --print    the commands, without running them
//
// What a component needs stands in matrix.mjs, which CI reads too, and nowhere else. An engine that is there is not built again:
// after a change under engine/, build it with the script that `--print` names.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT } from '../lib/common.mjs'
import { WASM, matrix } from './matrix.mjs'

const NPM_CI = 'npm ci --no-audit --no-fund'

/** The commands for a component or a Rust crate, in order: { dir, run, setup }. Null when there is none of that name in `root`. */
export function steps(name, root = REPO_ROOT) {
  const { ts, rust } = matrix(root)
  const c = ts.find((t) => t.dir === name)
  const out = []
  if (c) {
    const engines = (c.wasm ? WASM : []).filter((w) => !existsSync(join(root, w.output)))
    out.push(...engines.map((w) => ({ dir: '.', run: w.build, setup: true })))
    if (c.npm) out.push({ dir: c.dir, run: NPM_CI, setup: true })
    for (const d of c.install.split(' ').filter(Boolean)) out.push({ dir: d, run: NPM_CI, setup: true })
    if (c.prepare) out.push({ dir: c.dir, run: c.prepare, setup: true })
    const without = c.exclude.split(' ').filter(Boolean)
    const config = JSON.stringify({ extends: './tsconfig.json', exclude: ['node_modules', ...without] })
    if (c.tsc) out.push({ dir: c.dir, run: without.length ? `echo '${config}' > tsconfig.ci.json && npx tsc --noEmit -p tsconfig.ci.json` : 'npx tsc --noEmit', setup: false })
    if (c.npm) out.push({ dir: c.dir, run: without.length ? `npx vitest run ${without.map((f) => `--exclude ${f}`).join(' ')}` : 'npm test', setup: false })
    if (c.commands) out.push({ dir: c.dir, run: c.commands, setup: false })
  }
  if (rust.includes(name)) out.push({ dir: name, run: 'CARGO_TARGET_DIR=target cargo test -j 2', setup: false })
  return out.length ? out : null
}

function main(args) {
  const name = args.find((a) => !a.startsWith('--'))?.replace(/\/+$/, '')
  if (!name) {
    const { ts, rust } = matrix()
    console.log(`Components: ${ts.map((t) => t.dir).join(' ')}\nRust: ${rust.join(' ')}`)
    return 0
  }
  const all = steps(name)
  if (!all) {
    console.error(`${name}: no such component (node deploy/ci/component.mjs lists them)`)
    return 2
  }
  for (const s of all.filter((x) => x.setup || !args.includes('--setup'))) {
    console.log(`${s.dir === '.' ? '' : `cd ${s.dir} && `}${s.run}`)
    if (args.includes('--print')) continue
    const r = spawnSync('bash', ['-c', s.run], { cwd: join(REPO_ROOT, s.dir), stdio: 'inherit' })
    if (r.status !== 0) return r.status ?? 1
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2))
