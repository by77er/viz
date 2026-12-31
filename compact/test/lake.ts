/**
 * A pretend lake for tests that need very many files or days of runs: a ledger, a bucket and an engine in
 * memory. A file is a few bytes that say what it holds, with a real Parquet footer that says the same, so
 * the policy, the prices and the notes of failed merges are the ones under test. What a merge does to rows
 * is not: that is tested against the real parts.
 */
import type { LiveFile, SignalTable } from '../../contracts/ledger'
import type { CompactEnv } from '../src/index'
import type { engine } from '../src/index'
import type { Held } from '../src/footer'

const varint = (x: number): number[] => (x < 128 ? [x] : [(x % 128) | 128, ...varint(Math.floor(x / 128))])
const int = (x: number) => varint(x * 2)
/** The footer of a file with one column in one row group. */
const footer = (h: Held): Uint8Array => {
  const metadata = [0x36, ...int(h.rows), 0x19, 0x1c, 0x19, 0x1c, 0x3c, 0x56, ...int(h.values), 0x16, ...int(h.rawBytes), 0, 0, 0, 0]
  return Uint8Array.from([...metadata, metadata.length, 0, 0, 0, 0x50, 0x41, 0x52, 0x31])
}

interface Rows extends Held {
  minTs: number
  maxTs: number
}
const bodyOf = (r: Rows): Uint8Array => {
  const [head, tail] = [new TextEncoder().encode(`${JSON.stringify(r)}\n`), footer(r)]
  const out = new Uint8Array(head.length + tail.length)
  out.set(head)
  out.set(tail, head.length)
  return out
}
const rowsOf = (b: Uint8Array): Rows => JSON.parse(new TextDecoder().decode(b.subarray(0, b.indexOf(10)))) as Rows

export function pretendLake(tenant = 'pretend') {
  const live = new Map<string, LiveFile>()
  const objects = new Map<string, Uint8Array>()
  let written = 0
  const lake = {
    /** Footers read, and merges asked for (by the keys' content hashes), since the start. */
    footers: [] as string[],
    merges: [] as { table: SignalTable; files: number }[],
    /** Whether a merge fails. */
    broken: false,
    live: (table?: SignalTable): LiveFile[] => [...live.values()].filter((f) => table === undefined || f.table === table).sort((a, b) => a.precedence - b.precedence),
    /** A file of `table` that arrived `level`-high on `day`, with `bytes` as its size and rows of the time `at`. */
    add(table: Exclude<SignalTable, 'spans'>, day: string, level: number, held: Held, bytes: number, at?: number): LiveFile {
      const n = ++written
      const minTs = at ?? Date.parse(`${day}T12:00:00Z`) + n
      const key = `cell-0/data/${table}/tenant=${tenant}/day=${day}/L${level}-s-${n}-${n.toString(16).padStart(8, '0')}.parquet`
      const file: LiveFile = { table, day, key, bytes, rows: held.rows, minTs, maxTs: minTs, level, index: '', precedence: n, precedenceLow: n } as unknown as LiveFile
      live.set(key, file)
      objects.set(key, bodyOf({ ...held, minTs, maxTs: minTs }))
      return file
    },
    env: {
      LEDGER: {
        idFromName: (name: string) => name,
        get: () => ({
          plan: async ({ table }: { table: string }) => ({ version: 1, ledgerIncarnation: 1, files: [...live.values()].filter((f) => f.table === table) }),
          replace: async ({ remove, add }: { remove: string[]; add: LiveFile[] }) => {
            const gone = remove.map((k) => live.get(k)!)
            for (const k of remove) live.delete(k)
            for (const f of add) live.set(f.key, { ...f, precedence: Math.max(...gone.map((g) => g.precedence)), precedenceLow: Math.min(...gone.map((g) => g.precedenceLow)) })
            return { status: 'ok', version: 1 }
          },
        }),
      },
      BUCKET: {
        get: async (key: string, o?: { range?: unknown }) => {
          if (o?.range) lake.footers.push(key)
          const b = objects.get(key)
          return b ? { arrayBuffer: async () => b.slice().buffer } : null
        },
        put: async (key: string, b: Uint8Array) => (objects.set(key, b), {}),
      },
    } as unknown as CompactEnv,
    engine: {
      mergeSignalFiles: (table: SignalTable, inputs: Uint8Array[]) => {
        lake.merges.push({ table, files: inputs.length })
        if (lake.broken) throw new Error('injected: nothing can be merged')
        const all = inputs.map(rowsOf)
        const sum = (of: (r: Rows) => number) => all.reduce((a, r) => a + of(r), 0)
        const r: Rows = { rows: sum((x) => x.rows), values: sum((x) => x.values), rawBytes: sum((x) => x.rawBytes), minTs: Math.min(...all.map((x) => x.minTs)), maxTs: Math.max(...all.map((x) => x.maxTs)) }
        return { table, day: new Date(r.minTs).toISOString().slice(0, 10), hour: null, bytes: bodyOf(r), rows: r.rows, minTs: r.minTs, maxTs: r.maxTs, index: '' }
      },
    } as unknown as typeof engine,
  }
  return lake
}
