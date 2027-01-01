import { describe, expect, it } from 'vitest'
import { Text, base64, cut, jsonText, pieceEnd } from '../src/text'
import { rng } from './otelhelpers'

/** A random value of the kinds `JSON.parse` makes, with strings around the length of a piece (1,024). */
function anyValue(rnd: () => number, depth = 0): unknown {
  const int = (n: number) => Math.floor(rnd() * n)
  const units = ['a', '"', '\\', '\n', '\u0001', 'é', '🌡', '\ud800', '\udc00', '\u2028']
  const str = () => {
    let s = ''
    for (let i = int(4); i > 0; i--) s += units[int(units.length)]!.repeat(int(5) === 0 ? 1000 + int(50) : int(5))
    return s
  }
  const k = int(depth > 3 ? 4 : 6)
  if (k < 2) return str()
  if (k === 2) return [0, -0, 1.5, 1e21, Number.NaN, Number.POSITIVE_INFINITY, 123456789][int(7)]
  if (k === 3) return [null, true, false][int(3)]
  if (k === 4) return Array.from({ length: int(5) }, () => anyValue(rnd, depth + 1))
  const o: Record<string, unknown> = {}
  for (let i = int(5); i > 0; i--) o[int(3) === 0 ? String(int(20)) : str()] = anyValue(rnd, depth + 1)
  return o
}

describe('text with a limit', () => {
  it('is what JSON.stringify writes, or longer than the limit where that is', () => {
    const rnd = rng(7)
    let longer = 0
    for (let i = 0; i < 3000; i++) {
      const v = anyValue(rnd)
      const want = JSON.stringify(v)
      expect(jsonText(v, Number.POSITIVE_INFINITY)).toBe(want)
      for (const max of [0, 10, 1024, want.length - 1, want.length]) {
        const got = jsonText(v, max)
        if (want.length <= max) expect(got).toBe(want)
        else {
          longer++
          expect(got.length).toBeGreaterThan(max)
          expect(got.length).toBeLessThanOrEqual(max + 6 * 1024 + 2)
        }
      }
    }
    expect(longer).toBeGreaterThan(3000)
  })

  it('base64 joins its pieces without padding between them', () => {
    for (const n of [0, 1, 2, 3, 3071, 3072, 3073, 6144, 6145, 10_000]) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 131) & 255)
      expect(base64(b)).toBe(btoa(Array.from(b, (x) => String.fromCharCode(x)).join('')))
    }
    const t = new Text(100)
    t.base64(new Uint8Array(1 << 20))
    expect(t.s.length).toBe(4096)
  })

  it('a piece never ends inside a surrogate pair, and a cut string is one character over', () => {
    const s = `${'a'.repeat(1023)}🌡${'b'.repeat(2000)}`
    expect(pieceEnd(s, 0)).toBe(1023)
    expect(pieceEnd(s, 1023)).toBe(2047)
    expect(pieceEnd('\ud800', 0)).toBe(1)
    expect(cut('abc', 3)).toBe('abc')
    expect(cut('abcd', 3)).toBe('abcd')
    expect(cut('abcdef', 3)).toBe('abcd')
  })
})
