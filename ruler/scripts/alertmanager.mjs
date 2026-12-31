/**
 * What the released Alertmanager does when a receiver fails: runs the scenarios of
 * `test/fixtures/outages.json` on it, in real time (about six minutes), and records every request
 * its receivers got. `test/alertmanager.test.ts` runs the same scenarios on viz's notifier and
 * compares.
 *
 *   node scripts/alertmanager.mjs <the alertmanager binary of the official release>
 *
 * The result is `test/fixtures/outages.alertmanager-<version>.json`.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [binary] = process.argv.slice(2)
if (!binary) throw new Error('usage: node scripts/alertmanager.mjs <alertmanager binary>')
const version = /version (\d+\.\d+\.\d+)/.exec(execFileSync(binary, ['--version'], { encoding: 'utf8' }))[1]
const fixtures = new URL('../test/fixtures/', import.meta.url)
const { timers, runsFor, scenarios } = JSON.parse(readFileSync(new URL('outages.json', fixtures), 'utf8'))

const listen = (server, port = 0) => new Promise((done) => server.listen(port, '127.0.0.1', () => done(server.address().port)))
const start = Date.now() + 3_000
const elapsed = () => (Date.now() - start) / 1000

/** Every request, by scenario: [seconds, what it was answered, what it says]. */
const got = scenarios.map(() => [])
const receivers = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const i = Number(req.url.slice(1))
  const at = elapsed()
  const { alerts } = JSON.parse(Buffer.concat(chunks).toString())
  const list = (status) => alerts.filter((a) => a.status === status).map((a) => a.labels.instance).sort().join('+')
  const says = ['firing', 'resolved'].filter((s) => list(s) !== '').map((s) => `${s}:${list(s)}`).join(' ')
  const answer = scenarios[i].receiver.find(([from, to]) => at >= from && at < to)?.[2] ?? '200'
  got[i].push([Math.round(at * 10) / 10, answer, says])
  if (answer === 'silent') return req.socket.destroy()
  res.statusCode = Number(answer)
  res.end()
})
const hook = await listen(receivers)

const probe = createServer()
const port = await listen(probe)
await new Promise((done) => probe.close(done))
const dir = mkdtempSync(join(tmpdir(), 'viz-alertmanager-'))
writeFileSync(join(dir, 'am.yml'), JSON.stringify({
  route: { receiver: '0', group_by: ['scenario'], ...timers, routes: scenarios.map((_s, i) => ({ receiver: String(i), matchers: [`scenario="${i}"`] })) },
  receivers: scenarios.map((_s, i) => ({ name: String(i), webhook_configs: [{ url: `http://127.0.0.1:${hook}/${i}` }] })),
}))
const alertmanager = spawn(binary, [`--config.file=${join(dir, 'am.yml')}`, `--storage.path=${join(dir, 'data')}`, `--web.listen-address=127.0.0.1:${port}`, '--cluster.listen-address=', '--log.level=error'], {
  stdio: 'inherit', env: { NO_PROXY: '127.0.0.1' },
})
try {
  while (!(await fetch(`http://127.0.0.1:${port}/-/ready`).then((r) => r.ok, () => false))) await sleep(100)

  // As Prometheus does: a change at once, and what fires again and again.
  const changes = scenarios.flatMap(({ firing }, i) => Object.entries(firing).flatMap(([instance, spells]) => spells.flatMap(([from, to]) => {
    const alert = (endsAt) => ({ labels: { alertname: 'Down', scenario: String(i), instance }, startsAt: new Date(start + from * 1000).toISOString(), ...(endsAt === null ? {} : { endsAt: new Date(start + endsAt * 1000).toISOString() }) })
    const until = to ?? runsFor
    return [
      ...Array.from({ length: Math.ceil((until - from) / 60) }, (_, n) => ({ at: from + n * 60, alert: alert(null) })),
      ...(to === null ? [] : [{ at: to, alert: alert(to) }]),
    ]
  }))).sort((a, b) => a.at - b.at)
  for (const { at, alert } of changes) {
    await sleep(Math.max(0, start + at * 1000 - Date.now()))
    const r = await fetch(`http://127.0.0.1:${port}/api/v2/alerts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([alert]) })
    if (!r.ok) throw new Error(`alertmanager answered ${r.status}: ${await r.text()}`)
  }
  await sleep(Math.max(0, start + runsFor * 1000 - Date.now()))
} finally {
  alertmanager.kill()
  receivers.close()
  receivers.closeAllConnections()
  rmSync(dir, { recursive: true, force: true })
}
const lines = scenarios.map(({ name }, i) => `  ${JSON.stringify(name)}: ${JSON.stringify(got[i])}`)
writeFileSync(new URL(`outages.alertmanager-${version}.json`, fixtures), `{\n${lines.join(',\n')}\n}\n`)
for (const [i, { name }] of scenarios.entries()) console.log(`${name}\n${got[i].map((g) => `  ${g.join('  ')}`).join('\n')}`)
