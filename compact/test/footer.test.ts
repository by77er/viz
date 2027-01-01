/// <reference path="../../engine/wasm/js/wasm.d.ts" />
/**
 * What a data file holds, by its footer (src/footer.ts): what hyparquet (no code shared with viz) reads
 * from the same file, for every table, in one row group or several; and an end to anything that is not
 * a footer.
 */
import { describe, expect, it } from 'vitest'
import { parquetMetadata } from '../../bench/node_modules/hyparquet/src/index.js'
import { LONG_VALUE, footerBytes, held } from '../src/footer'
import { everyTable, longNames, random } from './files'

/** What hyparquet makes of the same file. */
function independent(bytes: Uint8Array) {
  const m = parquetMetadata(bytes.slice().buffer) as { num_rows: bigint; row_groups: { columns: { meta_data: { num_values: bigint; total_uncompressed_size: bigint } }[] }[] }
  const columns = m.row_groups.flatMap((g) => g.columns.map((c) => c.meta_data))
  return { rows: Number(m.num_rows), values: columns.reduce((a, c) => a + Number(c.num_values), 0), rawBytes: columns.reduce((a, c) => a + Number(c.total_uncompressed_size), 0), groups: m.row_groups.length }
}

describe('what a file holds, from its footer', () => {
  it('is what an independent reader finds, for every table, in one row group and in several', () => {
    const files = everyTable()
    expect(Object.values(files).map((f) => f.table)).toEqual(['metric_samples', 'metric_series', 'spans', 'trace_index', 'logs', 'logs'])
    for (const [name, { bytes }] of Object.entries(files)) {
      const { groups, ...want } = independent(bytes)
      if (name === 'logs, merged') expect(groups).toBeGreaterThan(1)
      expect(held(bytes), name).toEqual(want)
      // The footer alone is enough.
      expect(held(bytes.subarray(bytes.byteLength - footerBytes(bytes))), name).toEqual(want)
    }
    // Neither the rows nor the size of a file says how many values it has.
    expect(held(files['spans with 128 attributes']!.bytes)).toMatchObject({ rows: 40 })
    expect(held(files['spans with 128 attributes']!.bytes).values).toBeGreaterThan(40 * 256)
    expect(held(files.samples!.bytes).rows).toBe(60_000)
    expect(files.samples!.bytes.byteLength).toBeLessThan(60_000)
  })

  it('counts long strings for every row that has them, by what the file says they have together', () => {
    const text = (bytes: Uint8Array) => {
      const m = parquetMetadata(bytes.slice().buffer) as { row_groups: { columns: { meta_data: { num_values: bigint; total_uncompressed_size: bigint; size_statistics?: { unencoded_byte_array_data_bytes?: bigint } } }[] }[] }
      return m.row_groups.flatMap((g) => g.columns.map((c) => c.meta_data)).reduce((a, c) => a + Math.max(0, Number(c.size_statistics?.unencoded_byte_array_data_bytes ?? 0) - Math.max(Number(c.total_uncompressed_size), LONG_VALUE * Number(c.num_values))), 0)
    }
    const [samples] = longNames(4_000)
    // 1,000 rows of 4,000 bytes, less 256 a row; the file holds each of the 20 names once.
    expect(held(samples).sharedBytes).toBe(text(samples))
    expect(held(samples).sharedBytes).toBe(1_000 * (4_000 - LONG_VALUE))
    expect(held(samples).rawBytes).toBeLessThan(100_000)
    // Ordinary names, and every other file here, cost by their values and bytes alone.
    for (const bytes of [...longNames(200), ...Object.values(everyTable()).map((f) => f.bytes)]) {
      expect(text(bytes)).toBe(0)
      expect(held(bytes).sharedBytes).toBeUndefined()
    }
  })

  it('fields it does not know are passed over, whatever their type', () => {
    const { bytes } = everyTable().logs!
    const size = footerBytes(bytes)
    const metadata = bytes.subarray(bytes.byteLength - size, bytes.byteLength - 8)
    // More fields after the last one, each a short header (field id + 1 or more, type): a boolean, a
    // byte, a double, a string, a list of booleans, a map of strings to integers, a set of lists, an
    // empty map and a struct that holds a boolean and a long id.
    const more = [0x81, 0x13, 7, 0x17, 1, 2, 3, 4, 5, 6, 7, 8, 0x18, 3, 97, 98, 99, 0x19, 0x31, 1, 2, 1, 0x1b, 2, 0x86, 1, 97, 4, 1, 98, 6, 0x1a, 0x29, 0x15, 2, 0x25, 4, 6, 0x1b, 0, 0x1c, 0x12, 0x05, 0xc8, 1, 2, 0, 0]
    const file = new Uint8Array(metadata.byteLength - 1 + more.length + 8)
    file.set(metadata.subarray(0, metadata.byteLength - 1))
    file.set(more, metadata.byteLength - 1)
    new DataView(file.buffer).setUint32(file.byteLength - 8, file.byteLength - 8, true)
    file.set([0x50, 0x41, 0x52, 0x31], file.byteLength - 4)
    expect(held(file)).toEqual(held(bytes))
  })

  it('anything that is not a footer is an error or some numbers, never a loop', () => {
    const { bytes } = everyTable()['logs, merged']!
    const tail = bytes.slice(bytes.byteLength - footerBytes(bytes))
    expect(() => held(tail.subarray(1))).toThrow('cut short')
    expect(() => held(tail.subarray(0, tail.byteLength - 1))).toThrow('does not end')
    expect(() => held(new Uint8Array(3))).toThrow('does not end')
    const r = random(7)
    let refused = 0
    for (let i = 0; i < 3000; i++) {
      const broken = tail.slice()
      for (let k = 0; k <= i % 4; k++) broken[Math.floor(r() * (tail.byteLength - 8))] = Math.floor(r() * 256)
      try {
        const h = held(broken)
        expect(Number.isFinite(h.rows + h.values + h.rawBytes)).toBe(true)
      } catch (e) {
        expect((e as Error).message).toMatch(/^parquet footer: /)
        refused++
      }
    }
    expect(refused).toBeGreaterThan(100)
  })
})
