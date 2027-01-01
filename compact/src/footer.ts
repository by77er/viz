/**
 * How much a Parquet file holds, from its footer (`FileMetaData`, the Thrift compact protocol:
 * https://parquet.apache.org/docs/file-format/metadata/ and
 * https://github.com/apache/thrift/blob/master/doc/specs/thrift-compact-protocol.md).
 *
 * A merge is priced by it (src/price.ts): the work is in the values and in their bytes before
 * compression, and of those the ledger knows only a file's rows and its size.
 */

/** What the columns of a file hold, all row groups together. */
export interface Held {
  rows: number
  /** Leaf values, nulls among them (`ColumnMetaData.num_values`). */
  values: number
  /** Bytes of the columns' pages before compression (`ColumnMetaData.total_uncompressed_size`). */
  rawBytes: number
  /**
   * Bytes of long strings that a page holds once for many rows, or by what they share with the row before,
   * and that a merge handles for each row: of a column whose values are longer than `LONG_VALUE` on average,
   * what they have together (`SizeStatistics.unencoded_byte_array_data_bytes`) beyond that and beyond its pages. Only
   * columns with statistics say it: of viz's tables the metric names, and what spans and logs are sorted by.
   */
  sharedBytes?: number
}

/** A string so long costs no more than any other value (src/price.ts). */
export const LONG_VALUE = 256

/** Bytes at the end of a file that hold its footer: the metadata, its length (4 bytes) and `PAR1`. `tail` is any end of the file of 8 bytes or more. */
export function footerBytes(tail: Uint8Array): number {
  const n = tail.byteLength
  if (n < 8 || tail[n - 4] !== 0x50 || tail[n - 3] !== 0x41 || tail[n - 2] !== 0x52 || tail[n - 1] !== 0x31) throw new Error('parquet footer: the file does not end as a Parquet file does')
  return new DataView(tail.buffer, tail.byteOffset + n - 8, 4).getUint32(0, true) + 8
}

/** What the file holds that ends with `tail`, which must reach back over the whole footer (`footerBytes`). */
export function held(tail: Uint8Array): Held {
  const start = tail.byteLength - footerBytes(tail)
  if (start < 0) throw new Error('parquet footer: cut short')
  const t = new Compact(tail.subarray(start, tail.byteLength - 8))
  const out: Held = { rows: 0, values: 0, rawBytes: 0 }
  // FileMetaData { 3: num_rows, 4: row_groups }; RowGroup { 1: columns }; ColumnChunk { 3: meta_data };
  // ColumnMetaData { 5: num_values, 6: total_uncompressed_size, 16: size_statistics }; SizeStatistics { 1: unencoded_byte_array_data_bytes }.
  let shared = 0
  const column = () => {
    let values = 0, raw = 0, text = 0
    t.struct({ 5: () => void (values = t.int()), 6: () => void (raw = t.int()), 16: () => t.struct({ 1: () => void (text = t.int()) }) })
    out.values += values
    out.rawBytes += raw
    shared += Math.max(0, text - Math.max(raw, LONG_VALUE * values))
  }
  t.struct({
    3: () => void (out.rows = t.int()),
    4: () => t.list(() => t.struct({ 1: () => t.list(() => t.struct({ 3: column })) })),
  })
  if (shared > 0) out.sharedBytes = shared
  return out
}

/** The compact protocol's types. */
const STOP = 0, TRUE = 1, FALSE = 2, I8 = 3, I16 = 4, I64 = 6, DOUBLE = 7, BINARY = 8, LIST = 9, SET = 10, MAP = 11, STRUCT = 12

/** Reads the Thrift compact protocol, as far as a footer needs it: the fields asked for, skipping the others. */
class Compact {
  private at = 0
  constructor(private readonly b: Uint8Array) {}

  private byte(): number {
    if (this.at >= this.b.length) throw new Error('parquet footer: ends too early')
    return this.b[this.at++]!
  }

  private varint(): number {
    let x = 0
    for (let scale = 1; ; scale *= 128) {
      const b = this.byte()
      x += (b & 127) * scale
      if (b < 128) return x
      if (scale > 2 ** 56) throw new Error('parquet footer: a number too long')
    }
  }

  /** A zigzag integer. Exact up to 2^53, far above any count or size here. */
  int(): number {
    const x = this.varint()
    return x % 2 === 0 ? x / 2 : -(x + 1) / 2
  }

  struct(fields: Record<number, () => void>): void {
    let id = 0
    for (;;) {
      const head = this.byte()
      if (head === STOP) return
      id = head >> 4 ? id + (head >> 4) : this.int()
      const read = fields[id]
      if (read) read()
      else this.skip(head & 15)
    }
  }

  list(item: (type: number) => void): void {
    const head = this.byte()
    const n = head >> 4 === 15 ? this.varint() : head >> 4
    for (let i = 0; i < n; i++) item(head & 15)
  }

  private skip(type: number): void {
    // An element of a list or map: a boolean is a byte there, and part of the header in a struct.
    const element = (t: number) => this.skip(t === TRUE || t === FALSE ? I8 : t)
    if (type === TRUE || type === FALSE) return
    if (type === I8) this.byte()
    else if (type >= I16 && type <= I64) this.varint()
    else if (type === DOUBLE) {
      this.at += 7
      this.byte()
    } else if (type === BINARY) {
      const n = this.varint()
      this.at += n
    } else if (type === LIST || type === SET) this.list(element)
    else if (type === MAP) {
      const n = this.varint()
      const types = n > 0 ? this.byte() : 0
      for (let i = 0; i < n; i++) (element(types >> 4), element(types & 15))
    } else if (type === STRUCT) this.struct({})
    else throw new Error(`parquet footer: a field of unknown type ${type}`)
  }
}
