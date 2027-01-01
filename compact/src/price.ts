import type { LedgerTable, LiveFile, SignalTable } from '../../contracts/ledger'
import type { MergeKind } from './failed'
import { type Held, footerBytes, held } from './footer'

/**
 * What a merge costs in CPU on Cloudflare, in milliseconds (design/DECISIONS.md D82, D113).
 *
 * A Worker cannot measure its own CPU (the clock stands still while JavaScript or WASM runs), and an
 * invocation that passes its limit is stopped where it stands, so a merge is priced before it starts,
 * as the ruler prices a warm-up (D51). The work is in what the files hold: every value is decoded,
 * compared and encoded again, every byte is decompressed and compressed again. So a file costs so much
 * a value and so much a MiB before compression, by its table, and its footer says how many it has.
 *
 * Fitted to merges measured on Cloudflare, ordinary ones and the extremes that the ingest limits allow
 * (S28, `spikes/s28-merge-price/`): none that the policy may pick cost more in any run, but for what the
 * first merges of an isolate cost more, whatever their size (test/price.test.ts).
 */
export const PRICES: Readonly<Record<LedgerTable, { nsPerValue: number; msPerRawMiB: number }>> = {
  metric_samples: { nsPerValue: 200, msPerRawMiB: 5 },
  metric_series: { nsPerValue: 100, msPerRawMiB: 5 },
  spans: { nsPerValue: 800, msPerRawMiB: 5 },
  trace_index: { nsPerValue: 900, msPerRawMiB: 10 },
  logs: { nsPerValue: 700, msPerRawMiB: 45 },
}
/** The same for a MiB of `Held.sharedBytes`, in any table: a long name is compared, hashed and written for every row that has it. */
export const MS_PER_SHARED_MIB = 6
/** What a merge costs besides its files: plans, footers, hashing, the ledger's answer. */
export const STEP_CPU_MS = 100

/** Modelled CPU that a file brings to a merge, by what it holds. */
export const fileMs = (table: LedgerTable, h: Held): number => (h.values * PRICES[table].nsPerValue) / 1e6 + (h.rawBytes / 1048576) * PRICES[table].msPerRawMiB + ((h.sharedBytes ?? 0) / 1048576) * MS_PER_SHARED_MIB

/**
 * What the same is guessed to be from a file's size and rows, which the ledger knows: whichever of the
 * two gives more. Files are chosen by this until their footers are read, so it is fitted to ordinary
 * data (S10, S18, S19 and S28 in `spikes/`); nothing is merged on a guess.
 */
export const CPU_MS_PER_MIB: Readonly<Record<'metric' | SignalTable, number>> = { metric: 200, spans: 700, trace_index: 350, logs: 350 }
export const CPU_MS_PER_KROW: Readonly<Record<'metric' | SignalTable, number>> = { metric: 1, spans: 65, trace_index: 12, logs: 8 }

/** A merge of `bytes` and `rows` of input, guessed. */
export const modelledCpuMs = (kind: 'metric' | SignalTable, bytes: number, rows = 0): number =>
  Math.ceil(STEP_CPU_MS + Math.max((bytes / 1048576) * CPU_MS_PER_MIB[kind], (rows / 1000) * CPU_MS_PER_KROW[kind]))

/** Modelled CPU of files whose footers were read, by key. */
export type Prices = Map<string, number>

/**
 * Prices kept from run to run, in the memory of an isolate. A file never changes under its key, so a price
 * stays true. Bounded: past `most` files the one learnt first is forgotten (and read again if it is
 * wanted); 10,000 take about 3 MB, by the length of a key.
 */
export class KeptPrices extends Map<string, number> {
  constructor(private readonly most = 10_000) {
    super()
  }

  override set(key: string, ms: number): this {
    super.set(key, ms)
    if (this.size > this.most) this.delete(this.keys().next().value!)
    return this
  }
}

/** Kinds of table, each with a part of its own in what a run may read (`FooterReads`). */
const KINDS = 4

/**
 * How many footers one run may read. A tenant can have very many small files that look as if they could be
 * merged and, by what they hold, cannot (many values in few bytes), and only their footers say so.
 *
 * Every kind of table has a quarter, so that none takes another's. Files are read as the policy asks for
 * them, the oldest day first. When half of the quarter is spent and more is wanted, the rest of it goes to
 * files from a random place on; when that is spent too, the run goes on with the files whose price it
 * knows. What was passed over is for a later run (`left`), and since the place is another one each time,
 * every file has its turn, even if every run starts without a price.
 */
export class FooterReads {
  private readonly kinds = new Map<MergeKind, { room: number; jumped: boolean; passed: ReadonlySet<string> }>()
  /** Reads made. */
  made = 0
  /** Whether files that a merge might have taken were passed over. */
  left = false

  constructor(readonly most: number, private readonly random: () => number = Math.random) {}

  private of(kind: MergeKind) {
    let k = this.kinds.get(kind)
    if (!k) this.kinds.set(kind, (k = { room: this.half(), jumped: false, passed: new Set() }))
    return k
  }

  private half(): number {
    return Math.floor(this.most / KINDS / 2)
  }

  /** Files of `kind` that may be read now, before `stop` is called for it. */
  room(kind: MergeKind): number {
    return this.of(kind).room
  }

  count(kind: MergeKind, files: number, reads: number): void {
    this.of(kind).room -= files
    this.made += reads
  }

  /** Whether this run does without the unit of this key. */
  passes(kind: MergeKind, key: string): boolean {
    return this.of(kind).passed.has(key)
  }

  /** More is wanted than there is room for. `unread`: the units of `kind` that a merge may take and whose price is not known, in order. */
  stop(kind: MergeKind, unread: readonly string[]): void {
    const k = this.of(kind)
    const from = k.jumped ? unread.length : Math.floor(this.random() * unread.length)
    k.room = k.jumped ? 0 : this.half()
    k.jumped = true
    k.passed = new Set(unread.slice(0, from))
    if (from > 0) this.left = true
  }
}

/** The end of a file read for its footer, first; a footer that is longer is read again, whole. */
const TAIL_BYTES = 128 << 10

/** Read the footers of `files`, at most six at a time, and put what the files cost in `prices`. Returns how many reads it took. */
export async function readPrices(bucket: R2Bucket, files: readonly LiveFile[], prices: Prices): Promise<number> {
  let reads = 0
  const tail = async (f: LiveFile, n: number): Promise<Uint8Array> => {
    const length = Math.min(n, f.bytes)
    reads++
    const o = await bucket.get(f.key, { range: { offset: f.bytes - length, length } })
    if (!o) throw new Error(`compact: the ledger lists ${f.key} but it is not in R2`)
    return new Uint8Array(await o.arrayBuffer())
  }
  for (let i = 0; i < files.length; i += 6) {
    await Promise.all(
      files.slice(i, i + 6).map(async (f) => {
        const end = await tail(f, TAIL_BYTES)
        const size = footerBytes(end)
        prices.set(f.key, fileMs(f.table, held(size <= end.byteLength ? end : await tail(f, size))))
      }),
    )
  }
  return reads
}
