// When does each service stop taking a key that was disabled, deleted, or whose end has come? Asked from one place (D114).
//   node spikes/s35-notify-stage/revoke.mjs --url-file FILE --key-file FILE --out FILE     the key is an owner's; nothing secret is printed
import { readFileSync, writeFileSync } from 'node:fs'
const opt = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1]
const base = readFileSync(opt('url-file'), 'utf8').trim().replace(/\/$/, ''), owner = readFileSync(opt('key-file'), 'utf8').trim()
const call = (method, path, key, more = {}) => fetch(base + path, { method, headers: { Authorization: `Bearer ${key}`, ...(more.type ? { 'Content-Type': more.type } : {}) }, body: more.body, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
const json = async (r) => { const t = await r.text(); if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`); return JSON.parse(t) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const C = '/api/v1/control', stamp = Date.now().toString(36)
const uses = {
  query: (k) => call('GET', '/api/v1/query?query=vector(1)', k),
  ingest: (k) => call('POST', '/api/v1/write', k, { type: 'text/plain', body: 'x' }),
  ruler: (k) => call('GET', '/api/v1/monitors/silences', k),
  control: (k) => call('GET', `${C}/whoami`, k),
  agent: (k) => call('GET', '/api/v1/agent/tools', k),
}
const mint = async (name, more = {}) => json(await call('POST', `${C}/keys`, owner, { type: 'application/json', body: JSON.stringify({ name, scopes: ['read', 'write', 'monitors:read'], ...more }) }))
const EVERY = 300
async function watch(key, state, out) { // each service asked every EVERY ms, one question at a time a service
  await Promise.all(Object.entries(uses).map(async ([name, use]) => {
    const o = (out[name] = { taken: 0, refused: 0, lastTakenMs: null, firstRefusedMs: null, other: 0 })
    while (!state.stop) {
      const at = Date.now()
      try {
        const r = await use(key); await r.arrayBuffer()
        if (state.end !== null && at >= state.end) { // sent after the end
          if (r.status === 401) { o.refused++; o.firstRefusedMs ??= at - state.end } else if (r.status >= 500) o.other++; else { o.taken++; o.lastTakenMs = at - state.end }
        } else if (r.status === 401) o.earlyRefusals = (o.earlyRefusals ?? 0) + 1
      } catch { o.other++ }
      await sleep(Math.max(0, EVERY - (Date.now() - at)))
    }
  }))
}
async function one(how, i) {
  const expires = how === 'expired' ? Date.now() + 5 * 60_000 + 20_000 : null
  const name = `revoke ${how} ${i} ${stamp}`
  const k = await mint(name, expires ? { expiresAt: new Date(expires).toISOString() } : {})
  const id = k.key.id, secret = k.secret
  const state = { stop: false, end: expires }, out = {}
  if (expires) await sleep(expires - Date.now() - 25_000); else await sleep(20_000)
  const w = watch(secret, state, out)
  if (!expires) {
    await sleep(15_000)
    const r = how === 'disabled' ? await call('POST', `${C}/keys/${id}/disable`, owner, { type: 'application/json', body: '{}' }) : await call('DELETE', `${C}/keys/${id}?confirmName=${encodeURIComponent(name)}`, owner)
    if (!r.ok) throw new Error(`${how}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    state.end = Date.now() // the answer has come
    await sleep(100_000)
  } else await sleep(25_000 + 90_000)
  state.stop = true; await w
  if (how === 'expired' || how === 'disabled') await call('DELETE', `${C}/keys/${id}?confirmName=${encodeURIComponent(name)}`, owner).catch(() => {})
  return { how, i, end: new Date(state.end).toISOString(), ...out }
}
const runs = await Promise.all([one('disabled', 1), one('disabled', 2), one('deleted', 1), one('deleted', 2), one('expired', 1), one('expired', 2)].map((p) => p.catch((e) => ({ error: String(e).slice(0, 300) }))))
writeFileSync(opt('out'), JSON.stringify(runs, null, 1))
for (const r of runs) console.log(r.error ?? `${r.how} ${r.i}: ` + Object.keys(uses).map((u) => `${u} last taken ${r[u].lastTakenMs ?? '-'} ms, ${r[u].taken} taken, ${r[u].refused} refused${r[u].earlyRefusals ? `, ${r[u].earlyRefusals} refused before` : ''}${r[u].other ? `, ${r[u].other} other` : ''}`).join(' | '))
