/**
 * Prometheus Remote Write 1.0 (prometheus.io/docs/specs/prw/remote_write_spec/): a
 * WriteRequest protobuf, snappy block format. No dependencies: the four messages the request
 * uses, and a snappy "compressor" that emits literals only (valid snappy that every decoder
 * reads; the body is not smaller, which at this volume does not matter).
 */
import type { Series } from './metrics.ts'

class Bytes {
  buf = new Uint8Array(1 << 16)
  len = 0
  private room(n: number) {
    if (this.len + n <= this.buf.length) return
    let size = this.buf.length * 2
    while (size < this.len + n) size *= 2
    const next = new Uint8Array(size)
    next.set(this.buf.subarray(0, this.len))
    this.buf = next
  }
  byte(b: number) {
    this.room(1)
    this.buf[this.len++] = b
  }
  bytes(b: Uint8Array) {
    this.room(b.length)
    this.buf.set(b, this.len)
    this.len += b.length
  }
  varint(n: number) {
    // Non-negative integers up to 2^53: timestamps in ms and lengths.
    while (n >= 0x80) {
      this.byte((n % 0x80) | 0x80)
      n = Math.floor(n / 0x80)
    }
    this.byte(n)
  }
  out(): Uint8Array {
    return this.buf.slice(0, this.len)
  }
}

const enc = new TextEncoder()

function field(out: Bytes, num: number, body: Uint8Array) {
  out.varint((num << 3) | 2)
  out.varint(body.length)
  out.bytes(body)
}

/** The WriteRequest for `series` (labels sorted by name, as the spec asks). */
export function encodeWriteRequest(series: Series[]): Uint8Array {
  const req = new Bytes()
  const f64 = new DataView(new ArrayBuffer(8))
  for (const s of series) {
    if (s.samples.length === 0) continue
    const ts = new Bytes()
    for (const name of Object.keys(s.labels).sort()) {
      const l = new Bytes()
      field(l, 1, enc.encode(name))
      field(l, 2, enc.encode(s.labels[name]!))
      field(ts, 1, l.out())
    }
    for (const [t, v] of s.samples) {
      const sm = new Bytes()
      sm.byte(0x09)
      f64.setFloat64(0, v, true)
      for (let i = 0; i < 8; i++) sm.byte(f64.getUint8(i))
      sm.byte(0x10)
      sm.varint(t)
      field(ts, 2, sm.out())
    }
    field(req, 1, ts.out())
  }
  return req.out()
}

/** Snappy block format, literals only. */
export function snappyLiterals(input: Uint8Array): Uint8Array {
  const out = new Bytes()
  out.varint(input.length)
  for (let off = 0; off < input.length; off += 65536) {
    const chunk = input.subarray(off, Math.min(off + 65536, input.length))
    const n = chunk.length - 1
    if (n < 60) out.byte(n << 2)
    else if (n < 256) {
      out.byte(60 << 2)
      out.byte(n)
    } else {
      out.byte(61 << 2)
      out.byte(n & 0xff)
      out.byte(n >> 8)
    }
    out.bytes(chunk)
  }
  return out.out()
}

export const remoteWriteBody = (series: Series[]): Uint8Array => snappyLiterals(encodeWriteRequest(series))
