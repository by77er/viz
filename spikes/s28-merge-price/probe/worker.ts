/**
 * S28: one merge per invocation, with the engine viz compacts with, so that Cloudflare's own
 * `cpuTime` of an invocation (its tail) is what that merge costs. Keyed, and refuses everything after
 * DEADLINE.
 *
 *   POST /make?shape=…&i=…              one flush file (or one per table) of a shape, into R2
 *   POST /merge?kind=…&out=…&in=a,b,…   merge those files into another, as a compaction step does
 *
 * Both answer with what the files hold (compact/src/footer.ts), for the price to be fitted to.
 */
import wasm from '../../../engine/wasm/js/viz_engine.wasm'
import { type Held, held } from '../../../compact/src/footer'
import type { LedgerTable, SignalTable } from '../../../contracts/ledger'
import { createEngine } from '../../../engine/wasm/js/index'
import { SHAPES } from './shapes'

interface Env {
  BUCKET: R2Bucket
  KEY: string
  DEADLINE: string
}

const engine = createEngine(wasm)
/** Merges this isolate has done: the first ones cost more, because its WASM is compiled as it runs. */
let merged = 0
const keyOf = (name: string, table: string) => `s28/${name}/${table}.parquet`
const tablesOf = (kind: string): LedgerTable[] => (kind === 'metric' ? ['metric_samples', 'metric_series'] : [kind as SignalTable])
const facts = (b: Uint8Array): Held & { bytes: number } => ({ ...held(b), bytes: b.byteLength })
const add = (a: Held & { bytes: number }, b: Held & { bytes: number }) => ({ rows: a.rows + b.rows, values: a.values + b.values, rawBytes: a.rawBytes + b.rawBytes, bytes: a.bytes + b.bytes })

async function make(env: Env, shape: string, i: number) {
  const s = SHAPES[shape]!
  const batches = s.batches(i)
  const raw = batches.reduce((a, b) => a + b.byteLength, 0)
  const files = s.kind === 'metric' ? engine.encodeSegment(batches) : s.kind === 'spans' ? engine.encodeSpans(batches) : engine.encodeLogs(batches)
  if (new Set(files.map((f) => f.table)).size !== files.length) throw new Error(`${shape}: ${files.length} files; one per table wanted`)
  await Promise.all(files.map((f) => env.BUCKET.put(keyOf(`${shape}-${i}`, f.table), f.bytes)))
  return { shape, i, raw, files: Object.fromEntries(files.map((f) => [f.table, facts(f.bytes)])) }
}

/** What a compaction step does with its inputs (compact/src/compact.ts), without the ledger. */
async function merge(env: Env, kind: string, inputs: string[], out: string) {
  const tables: Record<string, unknown> = {}
  const done: { table: string; bytes: Uint8Array }[] = []
  for (const table of tablesOf(kind)) {
    const files: Uint8Array[] = []
    for (let i = 0; i < inputs.length; i += 6) files.push(...(await Promise.all(inputs.slice(i, i + 6).map(async (n) => new Uint8Array(await (await env.BUCKET.get(keyOf(n, table)))!.arrayBuffer())))))
    const f = kind === 'metric' ? engine.mergeFiles(table as 'metric_samples', files) : engine.mergeSignalFiles(table as SignalTable, files)
    tables[table] = { in: files.map(facts).reduce(add), out: facts(f.bytes) }
    done.push({ table, bytes: f.bytes })
  }
  await Promise.all(done.map(async (f) => {
    await crypto.subtle.digest('SHA-256', f.bytes as Uint8Array<ArrayBuffer>)
    await env.BUCKET.put(keyOf(out, f.table), f.bytes)
  }))
  return { kind, inputs, out, tables, wasmBytes: engine.memoryBytes(), nth: ++merged }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (!(Date.now() < Date.parse(env.DEADLINE))) return new Response('past the deadline', { status: 410 })
    if (!env.KEY || req.headers.get('x-key') !== env.KEY || req.method !== 'POST') return new Response('no', { status: 403 })
    const u = new URL(req.url)
    const q = (k: string) => u.searchParams.get(k) ?? ''
    try {
      if (u.pathname === '/make') return Response.json(await make(env, q('shape'), Number(q('i'))))
      if (u.pathname === '/merge') return Response.json(await merge(env, q('kind'), q('in').split(','), q('out')))
      return new Response('make or merge', { status: 404 })
    } catch (e) {
      return Response.json({ error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : String(e) }, { status: 500 })
    }
  },
}
