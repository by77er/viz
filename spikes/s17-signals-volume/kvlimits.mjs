// Puts or deletes limits:<tenant> in the stage's own KV namespace (viz-s17-config) only.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const [STATE, TREE, op, tenant, value] = process.argv.slice(2)
const cfm = await import(pathToFileURL(join(TREE, 'deploy/lib/cf.mjs')).href)
const ids = JSON.parse(readFileSync(join(STATE, 'ids.json'), 'utf8'))
const [kvId, title] = Object.entries(ids.kv).find(([, t]) => t === 'viz-s17-config')
if (title !== 'viz-s17-config' || !tenant.startsWith('s17-')) throw new Error('only the s17 stage')
const path = `/storage/kv/namespaces/${kvId}/values/${encodeURIComponent(`limits:${tenant}`)}`
if (op === 'put') console.log(JSON.stringify((await cfm.cf('PUT', path, JSON.parse(value))).success ?? 'done'))
else console.log(JSON.stringify((await cfm.cf('DELETE', path)).success ?? 'done'))
