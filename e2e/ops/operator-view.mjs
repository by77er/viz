#!/usr/bin/env node
// What somebody who runs a viz can find out about its write path today, gathered in one place because
// nothing in viz shows it: the queues' backlogs, the dead letters written to R2, and the error lines
// Workers Logs kept (viz keeps one invocation in a hundred). Reads only. Needs the two Cloudflare variables.
//
//   node e2e/ops/operator-view.mjs --stage <s> [--minutes 60] [--letters 5]
import { parseArgs } from 'node:util'
import { cf, cfList, listScripts } from '../../deploy/lib/cf.mjs'
import { redact } from '../lib/viz.mjs'

const { values: a } = parseArgs({ options: { stage: { type: 'string' }, minutes: { type: 'string', default: '60' }, letters: { type: 'string', default: '5' } } })
if (!/^[a-z][a-z0-9]{1,15}$/.test(a.stage ?? '')) throw new Error('--stage: the name of a stage')
const PREFIX = `viz-${a.stage}-`
const to = new Date()
const from = new Date(to.getTime() - Number(a.minutes) * 60_000)
const out = { from: from.toISOString(), to: to.toISOString(), queues: {}, deadLetters: {}, errors: {} }

async function graphql(query, variables) {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { a: process.env.CLOUDFLARE_ACCOUNT_ID, f: from.toISOString(), t: to.toISOString(), ...variables } }) })
  const j = await res.json()
  if (j.errors?.length) throw new Error(JSON.stringify(j.errors).slice(0, 300))
  return j.data.viewer.accounts[0].x
}

const queues = (await cfList('/queues')).filter((q) => q.queue_name.startsWith(PREFIX))
for (const q of queues) {
  const rows = await graphql(`query($a:String!,$f:Time!,$t:Time!,$q:String!){ viewer { accounts(filter:{accountTag:$a}) { x: queueBacklogAdaptiveGroups(limit:200, orderBy:[datetimeMinute_DESC], filter:{datetime_geq:$f, datetime_leq:$t, queueId:$q}) { dimensions { datetimeMinute } avg { messages bytes } } } } }`, { q: q.queue_id }).catch((e) => ({ error: e.message }))
  out.queues[q.queue_name] = Array.isArray(rows) ? { latest: rows[0] ? { at: rows[0].dimensions.datetimeMinute, messages: rows[0].avg.messages } : null, most: rows.length ? Math.max(...rows.map((r) => r.avg.messages)) : 0 } : rows
}

const bucket = `${PREFIX}lake`
const objects = await cf('GET', `/r2/buckets/${bucket}/objects?prefix=${encodeURIComponent('cell-0/dead-letters/')}&per_page=1000`, undefined, { okStatuses: [404] })
out.deadLetters.objects = (objects.result ?? []).length
out.deadLetters.newest = []
for (const o of (objects.result ?? []).slice(-Number(a.letters))) {
  const res = await cf('GET', `/r2/buckets/${bucket}/objects/${encodeURIComponent(o.key)}`, undefined, { raw: true })
  const body = JSON.parse(await res.text())
  out.deadLetters.newest.push({ key: o.key, letters: (body.letters ?? [body]).map((l) => ({ queue: l.queue, attempts: l.attempts, reason: l.reason, body: l.body })) })
}

// The telemetry API behind the dashboard's Workers Logs.
for (const { id } of (await listScripts()).filter((s) => s.id.startsWith(PREFIX))) {
  const j = await cf('POST', '/workers/observability/telemetry/query', {
    queryId: 'viz-operator-view', limit: 20, view: 'events', timeframe: { from: from.getTime(), to: to.getTime() },
    parameters: { datasets: ['cloudflare-workers'], filterCombination: 'and', filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: id }, { key: '$metadata.level', operation: 'eq', type: 'string', value: 'error' }] },
  }, { okStatuses: [400, 403, 404] }).catch((e) => ({ errors: [{ message: e.message }] }))
  const events = j.result?.events?.events ?? []
  out.errors[id] = j.errors?.length ? { unreadable: j.errors.map((e) => e.message).join('; ').slice(0, 200) } : { kept: j.result?.events?.count ?? events.length, examples: [...new Set(events.map((e) => String(e.$metadata?.error ?? e.$metadata?.message ?? '').slice(0, 160)))].slice(0, 3) }
}
console.log(redact(JSON.stringify(out, null, 2)))
