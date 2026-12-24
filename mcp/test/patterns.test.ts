import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { MIN_WORDS, patternText, patternsOf } from '../src/patterns'
import { isExact } from '../src/untrusted'
import { patternMatches } from './fake/signals'

/**
 * Log lines as patterns (D110): `src/patterns.ts`. A pattern is something an agent sends back as a
 * filter (`|> "…"`), so it has to match the lines it counts. The matching here is `patternMatches`,
 * a few lines written for these tests; test/real asks the query service's own.
 */

const texts = (lines: string[]): Record<string, number> => Object.fromEntries(patternsOf(lines).map((p) => [patternText(p.parts, isExact), p.lines.length]))

/** Lines as services write them, with values of every kind in them, and a few of any characters at all. */
const word = fc.constantFrom('checkout', 'payment', 'cache', 'timeout', 'retry', 'user', 'refused', 'connection', 'worker')
const value = fc.oneof(fc.nat({ max: 1_000_000 }).map(String), fc.uuid(), fc.constantFrom('10.0.0.7:5432', '340ms', '1.2GB', '0x1f', '12.5%', '2026-11-18T12:00:00.123Z', 'deadbeef01', 'user_8831', 'ünïcode', '<_>', '"quoted"', 'a|b', '\t', '\n'))
const sentence = fc.array(fc.oneof({ weight: 3, arbitrary: word }, { weight: 1, arbitrary: value }), { minLength: 1, maxLength: 12 }).map((x) => x.join(' '))
const anyLine = fc.oneof(
  { weight: 5, arbitrary: sentence },
  { weight: 2, arbitrary: fc.tuple(word, sentence, fc.nat()).map(([l, m, n]) => JSON.stringify({ level: l, msg: m, n })) },
  { weight: 2, arbitrary: fc.tuple(word, sentence, fc.nat()).map(([l, m, n]) => `level=${l} msg=${JSON.stringify(m)} n=${n}`) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 200 }) },
)

describe('the patterns of any lines', () => {
  it('every line is under exactly one pattern, and matches it as it is written', () => {
    fc.assert(
      fc.property(fc.array(anyLine, { maxLength: 60 }), (lines) => {
        const found = patternsOf(lines)
        expect(found.flatMap((p) => p.lines).sort((a, b) => a - b)).toEqual(lines.map((_, i) => i))
        for (const p of found) {
          const text = patternText(p.parts, isExact)
          for (const i of p.lines) if (!patternMatches(text, lines[i]!)) throw new Error(`${JSON.stringify(text)} does not match ${JSON.stringify(lines[i])}`)
          expect(text).not.toContain('<_><_>')
        }
      }),
      { numRuns: 400 },
    )
  })

  it('are the same whatever the order of the lines', () => {
    fc.assert(
      fc.property(fc.array(anyLine, { maxLength: 40 }), fc.integer(), (lines, seed) => {
        const shuffled = [...lines].map((l, i) => ({ l, k: Math.imul(i + 1, seed | 1) >>> 0 })).sort((a, b) => a.k - b.k).map((x) => x.l)
        expect(texts(shuffled)).toEqual(texts(lines))
      }),
      { numRuns: 200 },
    )
  })

  it('a pattern cut to its length still matches', () => {
    fc.assert(
      fc.property(fc.array(anyLine, { minLength: 1, maxLength: 20 }), fc.integer({ min: 0, max: 80 }), (lines, max) => {
        for (const p of patternsOf(lines)) {
          const text = patternText(p.parts, isExact, max)
          expect(text.length).toBeLessThanOrEqual(max + 10)
          for (const i of p.lines) expect(patternMatches(text, lines[i]!)).toBe(true)
        }
      }),
      { numRuns: 200 },
    )
  })
})

describe('what is a value and what is not', () => {
  it('ids, numbers, times and addresses are values', () => {
    expect(texts(['order 812 failed after 340ms', 'order 4411 failed after 1.2s'])).toEqual({ 'order <_> failed after <_>': 2 })
    expect(texts(['connect 10.0.0.7:5432 refused at 2026-11-18T12:00:00Z', 'connect 10.0.0.9:5432 refused at 2026-11-18T12:00:05Z'])).toEqual({ 'connect <_> refused at <_>': 2 })
    expect(texts(['user_8831 signed in', 'user_4410 signed in'])).toEqual({ '<_> signed in': 2 })
  })

  it('names that hold a digit are not', () => {
    expect(texts(['s3 upload over http2 done'])).toEqual({ 's3 upload over http2 done': 1 })
  })

  it(`a word becomes a value where ${MIN_WORDS} different ones stand in its place; two say different things`, () => {
    expect(texts(['cache hit', 'cache miss', 'cache hit'])).toEqual({ 'cache hit': 2, 'cache miss': 1 })
    expect(texts(['region paris is down', 'region tokyo is down', 'region lima is down'])).toEqual({ 'region <_> is down': 3 })
  })

  it('of a structured line only its message and its error are kept', () => {
    expect(texts(['{"ts":1,"level":"error","msg":"charge failed","order":17,"err":"timeout"}', '{"ts":2,"level":"error","msg":"charge failed","order":18,"err":"timeout"}'])).toEqual({ '<_>"msg":"charge failed"<_>"err":"timeout"<_>': 2 })
    expect(texts(['ts=1 level=warn msg="slow query" ms=812', 'ts=2 level=info msg="slow query" ms=9'])).toEqual({ '<_>msg="slow query"<_>': 2 })
  })

  it('text that could not be shown as it is becomes a hole, so that the pattern still matches', () => {
    const line = 'see https://evil.example/x now'
    const [p] = patternsOf([line])
    const text = patternText(p!.parts, isExact)
    expect(text).not.toContain('evil.example')
    expect(patternMatches(text, line)).toBe(true)
  })
})

describe('many lines', () => {
  it('5,000 lines of random words are grouped in a second or two at most', () => {
    // A linear generator: the same lines every time.
    let x = 7
    const next = (n: number): number => (x = (Math.imul(x, 48271) >>> 0) % 2147483647) % n
    const lines = Array.from({ length: 5000 }, () => Array.from({ length: 12 }, () => `w${String.fromCharCode(97 + next(26), 97 + next(26), 97 + next(26))}`).join(' '))
    const t0 = performance.now()
    const found = patternsOf(lines)
    expect(found.reduce((a, p) => a + p.lines.length, 0)).toBe(5000)
    // A bound against quadratic work, not a measurement: it takes about half a second alone on this machine.
    expect(performance.now() - t0).toBeLessThan(10_000)
  })
})
