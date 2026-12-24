import type { LedgerTable, LiveFile, SignalTable } from '../../contracts/ledger'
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
/** What a merge costs besides its files: plans, footers, hashing, the ledger's answer. */
export const STEP_CPU_MS = 100

/** Modelled CPU that a file brings to a merge, by what it holds. */
export const fileMs = (table: LedgerTable, h: Held): number => (h.values * PRICES[table].nsPerValue) / 1e6 + (h.rawBytes / 1048576) * PRICES[table].msPerRawMiB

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

/** The end of a file read for its footer, first; a footer that is longer is read again, whole. */
const TAIL_BYTES = 128 << 10

/** Read the footers of `files`, at most six at a time, and put what the files cost in `prices`. */
export async function readPrices(bucket: R2Bucket, files: readonly LiveFile[], prices: Prices): Promise<void> {
  const tail = async (f: LiveFile, n: number): Promise<Uint8Array> => {
    const length = Math.min(n, f.bytes)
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
}
