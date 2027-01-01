// What Cloudflare counted for the tenants of some labels (spike S27): requests, SQLite rows written and
// read of each tenant's own objects, which are named after it: its control object, its ledger, and the
// shards of a pool of its own (`tenant/<tenant>/…`).
//
//   export STATE=…    (as driver.mjs; `driver.mjs ids` has written STATE/ids.json)
//   node usage.mjs --labels ca,cb --from 2026-12-24T02:33:00Z --to 2026-12-24T03:59:59Z
//
// The shards of the shared pool serve many tenants, so what one of them did for one tenant cannot be read
// here; the totals of a window are in spikes/s10-signals-trial/analytics.mjs, and
// stack/test/gateway/cost.e2e.test.ts counts their part. The figures for Durable Objects arrive about half
// an hour late, and Cloudflare samples some of them: `sampled` is the largest interval seen (1: everything
// was counted). Reads the credentials from the environment; prints no id.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d)
const { namespaces } = JSON.parse(readFileSync(join(process.env.STATE, 'ids.json'), 'utf8'))
const from = opt('from')
const to = opt('to')

async function gql(query, variables) {
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) })
  const j = await r.json()
  if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 500))
  return j.data.viewer.accounts[0]
}

const Q = (set, sum, dims) => `query ($acc: String!, $from: Time!, $to: Time!, $name: String!) { viewer { accounts(filter: { accountTag: $acc }) {
  rows: ${set}(limit: 9999, filter: { datetime_geq: $from, datetime_leq: $to, name_like: $name }) { ${sum} dimensions { ${dims} } avg { sampleInterval } } } } }`

for (const [label, name] of opt('labels').split(',').flatMap((l) => [[l, `reg-${l}-%`], [`${l}, pool of its own`, `tenant/reg-${l}-%`]])) {
  const v = { acc: process.env.CLOUDFLARE_ACCOUNT_ID, from, to, name }
  const out = {}
  const add = (r, field, n) => {
    const cls = (namespaces[r.dimensions.namespaceId] ?? '?').replace(/^viz-reg-/, '')
    const o = (out[cls] ??= { objects: new Set(), sampled: 1 })
    o.objects.add(r.dimensions.name)
    o[field] = (o[field] ?? 0) + n
    o.sampled = Math.max(o.sampled, r.avg?.sampleInterval ?? 1)
  }
  for (const r of (await gql(Q('durableObjectsInvocationsAdaptiveGroups', 'sum { requests }', 'namespaceId name type'), v)).rows) add(r, `requests ${r.dimensions.type}`, r.sum.requests)
  for (const r of (await gql(Q('durableObjectsPeriodicGroups', 'sum { rowsWritten rowsRead cpuTime }', 'namespaceId name'), v)).rows) for (const f of ['rowsWritten', 'rowsRead', 'cpuTime']) add(r, f, r.sum[f] ?? 0)
  for (const [cls, o] of Object.entries(out).sort()) console.log(JSON.stringify({ label, object: cls, ...o, objects: o.objects.size }))
}
