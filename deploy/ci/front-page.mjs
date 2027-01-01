#!/usr/bin/env node
// The front page's "Run it on your machine", tried: each command as README.md prints it, in its order, and then what the page
// promises of them: the app at the address it gives, its dashboards, and six hours of data.
//
//   node deploy/ci/front-page.mjs
//
// It is for a machine on which nothing was installed or built before (.github/workflows/front-page.yml): in a checkout in use the
// commands find what is there already, and prove less. It ends what it started.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../lib/common.mjs'

const STOP = 'node app/real/stack.mjs stop'

/** The commands of the page, without the comments between them, and the address one of those comments gives for the app. */
function frontPage(readme) {
  const block = /^## Run it on your machine\n.*?^```sh\n(.*?)^```/ms.exec(readme)?.[1] ?? ''
  const commands = block.split('\n').filter((l) => l.trim() && !l.startsWith('#'))
  const app = /^#.* the app on (http:\S+)\.$/m.exec(block)?.[1]
  if (!app || commands.at(-1) !== STOP) throw new Error(`README.md, "Run it on your machine": it names no address for the app, or does not end with \`${STOP}\``)
  return { commands, app }
}

function run(command, stdout = 'inherit') {
  const r = spawnSync('bash', ['-c', command], { cwd: REPO_ROOT, stdio: ['ignore', stdout, 'inherit'], encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`it ended with ${r.status ?? r.signal}`)
  return r.stdout
}

/** Asks the app at `app` for what the page promises; `server` is the process that serves it. */
async function promised(app, key, server) {
  let page = null
  for (let i = 0; i < 120 && page === null && server.exitCode === null; i++) {
    page = await fetch(app).then((r) => (r.ok ? r.text() : null), () => null)
    if (page === null) await new Promise((r) => setTimeout(r, 500))
  }
  if (!page?.includes('<title>viz')) throw new Error(`the app is not at ${app}, where the page says it is`)
  const ask = async (path) => {
    const r = await fetch(new URL(path, app), { headers: { authorization: `Bearer ${key}` } })
    if (!r.ok) throw new Error(`${path.split('?')[0]} answers ${r.status}`)
    return r.json()
  }
  const now = Math.floor(Date.now() / 1000)
  const boards = (await ask('/api/v1/control/dashboards')).items.length
  if (boards !== 4) throw new Error(`the page says four dashboards, and there are ${boards}`)
  const range = `start=${now - 11 * 1800}&end=${now}&step=1800`
  const points = (await ask(`/api/v1/query_range?query=${encodeURIComponent('count(up)')}&${range}`)).data.result[0]?.values.length ?? 0
  if (points !== 12) throw new Error(`the page says six hours of data, and ${points} of twelve half hours have any`)
  console.log(`the app is at ${app}, with four dashboards and six hours of data`)
}

const { commands, app } = frontPage(readFileSync(join(REPO_ROOT, 'README.md'), 'utf8'))
let key = '', server = null, failed = null
for (const command of commands) {
  if (failed && command !== STOP) continue
  console.log(`\n$ ${command}`)
  const t0 = Date.now()
  try {
    if (command.includes('vite preview')) {
      server = spawn('bash', ['-c', command], { cwd: REPO_ROOT, stdio: 'inherit', detached: true })
      await promised(app, key, server)
    } else if (command.includes('keys.json')) key = run(command, 'pipe').trim()
    else run(command)
    console.log(`(${Math.round((Date.now() - t0) / 1000)} s)`)
  } catch (e) {
    failed ??= `${command}\n  ${e.message}`
  }
  if (server) {
    try { process.kill(-server.pid) } catch { /* it has ended by itself */ }
    server = null
  }
}
if (failed) {
  console.error(`\nThe front page is not true: ${failed}`)
  process.exitCode = 1
}
