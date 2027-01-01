/**
 * Deterministic randomness without state: every value is a pure function of the seed and of
 * what it is for (a series, a minute, an index). So any minute can be generated on its own, by
 * the feeder at the minute's end or by the backfill hours later, and both produce the same
 * bytes; the ingest path's row-key deduplication then makes a repeated minute invisible.
 */

/** FNV-1a 32 over a string: a stable number for a name. */
export function hashStr(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** A 32-bit finaliser (murmur3's fmix32). */
function mix(h: number): number {
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** Uniform in [0, 1) from the seed and up to four integer keys. */
export function u01(seed: number, a: number, b = 0, c = 0, d = 0): number {
  let h = mix(seed ^ 0x9e3779b9)
  h = mix(h ^ Math.imul(a | 0, 0xcc9e2d51))
  h = mix(h ^ Math.imul(b | 0, 0x1b873593))
  h = mix(h ^ Math.imul(c | 0, 0xe6546b64))
  h = mix(h ^ Math.imul(d | 0, 0x85ebca77))
  return h / 4294967296
}

/** Standard normal from the same keys (Box-Muller on two uniforms). */
export function normal(seed: number, a: number, b = 0, c = 0): number {
  const u = Math.max(u01(seed, a, b, c, 1), 1e-12)
  const v = u01(seed, a, b, c, 2)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** Smooth noise in [-1, 1]: a uniform draw at every whole number of `x`, eased in between. */
export function wave(seed: number, key: number, x: number): number {
  const i = Math.floor(x)
  const f = x - i
  const at = (n: number) => 2 * u01(seed, key, n, 77) - 1
  return at(i) + (at(i + 1) - at(i)) * f * f * (3 - 2 * f)
}

/** Hex of `bytes` random bytes from the keys: trace and span ids. Never all zero. */
export function hexId(seed: number, bytes: number, a: number, b: number, c: number): string {
  let out = ''
  for (let i = 0; i < bytes; i += 4) {
    const h = Math.floor(u01(seed, a, b, c, 100 + i) * 4294967296) >>> 0
    out += h.toString(16).padStart(8, '0')
  }
  out = out.slice(0, bytes * 2)
  return /^0+$/.test(out) ? `${out.slice(0, -1)}1` : out
}
