/**
 * A tenant whose data went through the real write path (edge, shards, flush, ledger) and whose queries
 * the real query service answers, with the agent surface in front. What the fake query service of the
 * other suites says is this project's idea of the APIs; these tests hold the tools to the answers
 * themselves.
 */
import { runDurableObjectAlarm } from 'cloudflare:test'
import { env, exports as own } from 'cloudflare:workers'
import { snappyCompress, writeRequest } from '../../../edge/test/helpers'
import { type PoolMap, shardName } from '../../../shard/src/pool'
import { type Fetcher as QueryFetcher, httpQueryClient } from '../../src/clients'
import type { Limits } from '../../src/session'
import { type Harness, type TestTenant, harness, makeKey, newTenant } from '../helpers'
import type { PushStream, Series } from '../incident'

/** This script's own entrypoints (test/env.d.ts types those of the other suites' main module). */
const main = own as unknown as { default: Fetcher; Flush: { flushTenant(tenant: string, shard: string): Promise<{ status: string; awaitingLog?: boolean }> } }
const MAP = JSON.parse(env.DEFAULT_POOL!) as PoolMap
const SHARDS = [...Array.from({ length: MAP.slots }, (_, i) => shardName(MAP, i)), ...(['traces', 'logs'] as const).flatMap((s) => Array.from({ length: MAP.slots }, (_, i) => `${MAP.pool}/${s}/${i}`))]

export interface Data {
  series?: Series[]
  traces?: object[]
  logs?: object[]
  push?: PushStream[]
}

export interface RealWorld extends TestTenant {
  /** A key with the scopes an agent that investigates has. */
  agent: string
  h: Harness
  send(data: Data): Promise<void>
  /** Everything sent so far into files the ledger lists. */
  flush(): Promise<void>
  /** The query service asked directly, without the agent surface, to compare an answer with. */
  ask(path: string, params: Record<string, string>): Promise<any>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function realWorld(label: string, limits: Partial<Limits> = {}): Promise<RealWorld> {
  const t = await newTenant(label)
  const write = (await makeKey(t.admin, ['write'], { name: 'collector' })).key
  const agent = (await makeKey(t.admin, ['read', 'dashboards:read'], { kind: 'agent', name: 'investigator' })).key
  const shard = (name: string) => env.SHARD.get(env.SHARD.idFromName(name))
  const ledger = () => env.LEDGER.get(env.LEDGER.idFromName(t.tenant))
  // The service binding of a deployment: the same Worker, asked in this process.
  const service: QueryFetcher = { fetch: (req) => main.default.fetch(req as never) as unknown as Promise<Response> }
  const h = harness({ deps: { query: (_env, auth) => httpQueryClient(service, auth), now: () => Date.now(), limits } })

  async function post(path: string, contentType: string, body: BodyInit, headers: Record<string, string> = {}): Promise<void> {
    for (let i = 0; ; i++) {
      const res = await main.default.fetch(`https://viz.test${path}`, { method: 'POST', headers: { Authorization: `Bearer ${write}`, 'Content-Type': contentType, ...headers }, body: body as never })
      const text = await res.text()
      if (res.status === 200 || res.status === 204) {
        if (/rejected/i.test(text)) throw new Error(`${path}: ${text.slice(0, 300)}`)
        return
      }
      // A new stream registering, or backpressure: sent again whole, as a collector does.
      if (![429, 503].includes(res.status) || i > 100) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
      await ledger().drain()
      await sleep(20)
    }
  }

  return {
    ...t,
    agent,
    h,
    async send(d) {
      if (d.series?.length) {
        const body = snappyCompress(writeRequest(d.series.map((s) => ({ labels: Object.entries(s.labels), samples: s.samples.map(([ts, value]) => ({ ts, value })) }))))
        await post('/api/v1/write', 'application/x-protobuf', body, { 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' })
      }
      for (const x of d.traces ?? []) await post('/v1/traces', 'application/json', JSON.stringify(x))
      for (const x of d.logs ?? []) await post('/v1/logs', 'application/json', JSON.stringify(x))
      if (d.push?.length) await post('/loki/api/v1/push', 'application/json', JSON.stringify({ streams: d.push }))
    },
    async flush() {
      for (const s of SHARDS) {
        await shard(s).seal(t.tenant)
        let r = await main.Flush.flushTenant(t.tenant, s)
        // The shard learns that its data is recorded once the ledger has logged it: its alarm's work, done here.
        for (let i = 0; i < 5 && r.status === 'ok' && r.awaitingLog; i++) {
          await runDurableObjectAlarm(ledger())
          r = await main.Flush.flushTenant(t.tenant, s)
        }
        if (r.status !== 'ok' || r.awaitingLog) throw new Error(`flush ${s}: ${JSON.stringify(r)}`)
      }
    },
    async ask(path, params) {
      const res = await service.fetch(new Request(`https://viz.test${path}`, { method: 'POST', headers: { Authorization: `Bearer ${agent}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }))
      const text = await res.text()
      try {
        return JSON.parse(text)
      } catch {
        return { status: 'error', error: text.trim(), http: res.status }
      }
    },
  }
}
