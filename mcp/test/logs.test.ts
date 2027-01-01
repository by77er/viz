import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { dataRegions } from '../src/untrusted'
import { bucketsOf, countTimes, levelOf, ownLabels } from '../src/logs'
import type { FakeLine } from './fake/signals'
import { type CallResult, type Harness, type Key, type TestTenant, NOW, NOW_MS, elapsed, harness, makeKey, mcp, newTenant, reset, rest } from './helpers'

/**
 * Log lines for an agent (D110): how many there are over time, their patterns, and every line page by
 * page, from LogQL queries through `query`.
 */

let h: Harness
let t: TestTenant
let k: Key
const has = (lines: FakeLine[]) => h.prom.signals.set(t.tenant, { spans: [], lines })
const query = (args: Record<string, unknown> = {}, on: Harness = h) => rest(on, k.key, 'query', { lang: 'logql', expr: '{service_name="checkout"}', ...args })
const items = (r: CallResult): any[] => r.structured.data.items
const trusted = (r: CallResult): string => {
  let out = ''
  let at = 0
  for (const [a, b] of dataRegions(r.text)) {
    out += r.text.slice(at, a)
    at = b
  }
  return out + r.text.slice(at)
}
const TRACE = 'c3'.padEnd(32, '1')
const line = (at: number, text: string, meta: Record<string, string> = {}, stream: Record<string, string> = { service_name: 'checkout' }): FakeLine => ({ at, stream, meta, line: text })
const START = NOW_MS - 3_600_000

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('logs')
  k = await makeKey(t.admin, ['read'], { kind: 'agent' })
})

describe('the digest', () => {
  it('counts every line by level over time, exactly, though it reads only the newest thousand', async () => {
    // 3,600 lines, one a second, from the first instant of the range; one in ten failed, more towards the end.
    const lines = Array.from({ length: 3600 }, (_, i) => line(START + i * 1000, `request ${i} took ${i % 700}ms`, { severity_text: i % 10 === 0 || (i > 3000 && i % 3 === 0) ? 'ERROR' : 'INFO' }))
    // One at the very end of the range, which a range does not include.
    has([...lines, line(NOW_MS, 'after the end', { severity_text: 'ERROR' })])
    const r = await query()
    expect(r.status).toBe(200)
    expect(trusted(r)).toContain('3,600 lines matched; the newest 1,000 were read, back to 2026-11-18T11:43:20.000Z: patterns, shares and examples are of those')
    const want = { error: new Array(12).fill(0), info: new Array(12).fill(0) }
    lines.forEach((l, i) => want[l.meta!.severity_text === 'ERROR' ? 'error' : 'info'][Math.floor(i / 300)]++)
    expect(r.structured.counts).toMatchObject({ bucketSeconds: 300, start: '2026-11-18T11:00:00.000Z', levels: want })
    const sum = (x: number[]) => x.reduce((a, b) => a + b, 0)
    expect(trusted(r)).toContain(`Lines per 5m from the start of the range:\nall 3,600: ${new Array(12).fill(300).join(' ')}\nerror ${sum(want.error)}: ${want.error.join(' ')}\ninfo ${sum(want.info).toLocaleString('en-US')}: ${want.info.join(' ')}\n`)
    expect(r.structured).toMatchObject({ resultType: 'logs', matched: 3600, read: 1000, complete: false })
    expect(r.structured.tokens).toBeLessThanOrEqual(1500)
  })

  it('counts line up with the lines at every bucket border, in any range', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 21, max: 60 }), fc.integer({ min: 20, max: 7200 }), fc.array(fc.nat(), { minLength: 30, maxLength: 60 }), async (limit, seconds, places) => {
        const from = NOW - seconds
        const b = bucketsOf({ start: from, end: NOW })
        const width = Number(b.width / 1_000_000n)
        // On the borders and right beside them.
        const lines = places.map((p, i) => line(Math.min(NOW_MS - 1, Math.max(from * 1000, from * 1000 + (p % (b.n + 1)) * width + ((p >> 4) % 3) - 1)), `line ${i} of many`, { level: i % 2 ? 'warn' : 'info' }))
        has(lines)
        const r = await query({ from, to: NOW, limit: Math.min(limit, lines.length - 1) })
        const want: Record<string, number[]> = { warn: new Array(b.n).fill(0), info: new Array(b.n).fill(0) }
        for (const l of lines) want[l.meta!.level!]![Math.floor((l.at - from * 1000) / width)]!++
        expect(r.structured.complete).toBe(false)
        expect(r.structured.counts.levels).toEqual(want)
      }),
      { numRuns: 40 },
    )
  })

  it('the times it counts at cover the range once, whatever its length', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 86_400_000 }), (ms) => {
        const b = bucketsOf({ start: 1000, end: 1000 + ms / 1000 })
        const c = countTimes(b)
        const windows = Array.from({ length: b.n }, (_, i) => c.start + b.width * BigInt(i))
        expect(windows[windows.length - 1]).toBe(c.end)
        // (t - width, t] at one nanosecond before each border is [border - width, border).
        expect(windows[0]! - b.width + 1n).toBe(b.start)
        expect(b.width * BigInt(b.n) >= BigInt(ms) * 1_000_000n).toBe(true)
        expect(b.n).toBeLessThanOrEqual(20)
      }),
    )
  })

  it('groups the lines into patterns, errors first, each with an example and a filter that finds its lines', async () => {
    has([
      ...Array.from({ length: 40 }, (_, i) => line(START + 60_000 * i, `GET /cart/${i} 200 in ${i}ms`, { severity_text: 'INFO' })),
      ...Array.from({ length: 6 }, (_, i) => line(START + 60_000 * (40 + i), `charge failed for order ${4000 + i}: card declined`, { severity_text: 'ERROR', trace_id: TRACE.replace(/1$/, String(i)) })),
      ...Array.from({ length: 3 }, (_, i) => line(START + 60_000 * i, 'slow query', { severity_text: 'WARN' })),
    ])
    const r = await query()
    const [error, warn, info] = items(r)
    expect([error.pattern, error.lines, warn.pattern, info.pattern, info.lines]).toEqual(['charge failed for order <_>: card declined', 6, 'slow query', 'GET /cart/<_> <_> in <_>', 40])
    expect(error.example).toMatchObject({ line: 'charge failed for order 4005: card declined', traceId: TRACE.replace(/1$/, '5'), level: 'error', service: 'checkout' })
    // Sent back as it is, the filter gives those lines and no others.
    for (const x of [error, warn, info]) {
      const again = await query({ expr: `{service_name="checkout"} ${x.filter}` })
      expect(again.structured.matched, x.filter).toBe(x.lines)
    }
    // The next call it names is about the newest failed line.
    const next = /Next: get_trace (\{.*?\}) is the trace of the newest error line/.exec(trusted(r))
    expect(JSON.parse(next![1]!)).toEqual({ trace_id: TRACE.replace(/1$/, '5'), at: '2026-11-18T11:45:00.000Z' })
  })

  it('prints a pattern as the filter takes it, whatever stands in it', async () => {
    for (const text of ['cannot read C:\\temp\\new after', 'bad expression \\d+ in rule', 'no "such" key']) {
      has(Array.from({ length: 30 }, (_, i) => line(START + i * 1000, `${text} ${i}`)))
      const r = await query()
      expect(trusted(r)).toContain('with |> and the pattern added, as it stands with its quotes')
      const printed = /^30 \| 100% .* \| ("(?:[^"\\]|\\.)*")$/m.exec(r.text)
      expect((await query({ expr: `{service_name="checkout"} |> ${printed![1]}` })).structured.matched, text).toBe(30)
    }
  })

  it('a text that is logged at two levels stands where its errors do, with how many there are, and an error as the example', async () => {
    const access = (i: number, code: number, level: string) => line(START + i * 1000, `HTTP GET /cart/${i} responded ${code} in ${i} ms`, { severity_text: level })
    has([...Array.from({ length: 30 }, (_, i) => access(i, 500, 'ERROR')), ...Array.from({ length: 570 }, (_, i) => access(30 + i, 200, 'INFO')), ...Array.from({ length: 700 }, (_, i) => line(START + i * 1000 + 1, `cache lookup ${i}`, { severity_text: 'INFO' }))])
    const r = await query({ limit: 5000 })
    expect(items(r)[0]).toMatchObject({ lines: 600, levels: { error: 30, info: 570 }, example: { level: 'error', line: 'HTTP GET /cart/29 responded 500 in 29 ms' } })
    expect(r.text).toContain('\n600 | 46% | error 30, info 570 | checkout | ')
  })

  it('reads and prints a line that is coloured for a terminal without its colours, and its pattern finds it', async () => {
    const coloured = (i: number, colour: number, level: string, text: string) => line(START + i * 1000, `\u001b[2m2026-11-18T11:00:00Z\u001b[0m \u001b[${colour}m${level}\u001b[0m \u001b[2mshop\u001b[0m: ${text}`)
    has([...Array.from({ length: 40 }, (_, i) => coloured(i, 32, ' INFO', `served ${i}`)), ...Array.from({ length: 12 }, (_, i) => coloured(i, 31, 'ERROR', `charge ${i} failed`))])
    const r = await query()
    const [first] = items(r)
    expect(first).toMatchObject({ lines: 12, levels: { error: 12 }, example: { line: '2026-11-18T11:00:00Z ERROR shop: charge 11 failed' } })
    expect(r.text).not.toMatch(/\[\d+m/)
    expect((await query({ expr: `{service_name="checkout"} ${first.filter}` })).structured.matched).toBe(12)
  })

  it('top_k patterns are shown, the others counted', async () => {
    const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
    has(words.flatMap((w, i) => Array.from({ length: 10 - i }, (_, j) => line(START + i * 60_000 + j, `${w} ${w} ${w} ${j}`))))
    const r = await query({ top_k: 3 })
    expect(items(r).map((x) => x.pattern ?? x.more)).toEqual(['alpha alpha alpha <_>', 'beta beta beta <_>', 'gamma gamma gamma <_>', 5])
    expect(r.text).toContain('(5 more patterns of 25 lines; raise top_k or filter to see them)')
  })

  it('lists them all when there are few', async () => {
    has([line(START + 1000, 'one', { severity_text: 'INFO' }), line(START + 2000, 'two | three', { severity_text: 'ERROR', trace_id: TRACE, span_id: 'd4'.repeat(8), 'http.route': '/cart' })])
    const r = await query()
    expect(r.structured.format).toBe('lines')
    expect(r.text).toContain('Columns: time | level | service | labels | trace id | span id | line; newest first')
    expect(r.text).toContain(`2026-11-18T11:00:02.000Z | error | checkout | http.route="/cart" | ${TRACE} | ${'d4'.repeat(8)} | two | three\n2026-11-18T11:00:01.000Z | info | checkout | - | - | - | one\n`)
  })

  it('says which levels it knows only from the text of the lines', async () => {
    has(Array.from({ length: 60 }, (_, i) => line(START + i * 1000, `${i % 4 ? 'INFO' : 'ERROR'} step ${i}`)))
    const r = await query({ limit: 40 })
    expect(r.structured.counts.levels).toEqual({ other: expect.any(Array) })
    expect(trusted(r)).toContain('Levels above come from labels; most of these lines say theirs only in their text: of the lines read, 10 error, 30 info.')
  })

  it('knows the levels clients write', () => {
    for (const [word, level] of [['CRITICAL', 'fatal'], ['Error', 'error'], ['WARN2', 'warn'], ['notice', 'info'], ['nonsense', 'other']] as const) expect(levelOf({ level: word })).toBe(level)
    expect(levelOf({ service_name: 'x' }, '{"time":1,"severity":"warning"}')).toBe('warn')
  })

  it('reads a number as a level where it says one, and shows it as it is where it does not', () => {
    // OpenTelemetry's, four to a level.
    expect(['1', '4', '5', '9', '13', '17', '21', '24'].map((v) => levelOf({ severity_number: v }))).toEqual(['trace', 'trace', 'debug', 'info', 'warn', 'error', 'fatal', 'fatal'])
    // pino's and bunyan's, as a label and in the text of a line.
    for (const [n, level] of [['10', 'trace'], ['20', 'debug'], ['30', 'info'], ['40', 'warn'], ['50', 'error'], ['60', 'fatal']] as const) {
      for (const label of ['level', 'severity', 'lvl']) expect(levelOf({ [label]: n })).toBe(level)
      expect([levelOf({}, `{"level":${n},"time":1766500000000,"msg":"x"}`), levelOf({}, `level=${n} msg=x`)]).toEqual([level, level])
    }
    // 3 is an error to syslog and GELF and a trace to OpenTelemetry, 6 is info and debug.
    for (const n of ['0', '1', '3', '6', '7', '17', '24', '35', '70', '500', '-10', '5.0']) {
      expect([levelOf({ level: n }), levelOf({ severity: n }), levelOf({}, `{"level":${n}}`)], n).toEqual(['other', 'other', 'other'])
      expect(ownLabels({ ts: 0n, line: '', labels: { severity: n, level: '50' } }, new Set())).toEqual([['severity', n]])
    }
    for (const n of ['0', '25', '3.5', '']) expect(levelOf({ severity_number: n }), n).toBe('other')
  })

  it('a level that is called like something every object has is none, and is shown', async () => {
    const words = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']
    for (const v of words) expect([levelOf({ level: v }), levelOf({}, `level=${v}`)], v).toEqual(['other', 'other'])
    has([...Array.from({ length: 30 }, (_, i) => line(START + i * 1000, `started ${i}`, { level: words[i % words.length]! })), ...Array.from({ length: 5 }, (_, i) => line(START + i * 1000 + 1, `failed ${i}`, { level: 'error' }))])
    const r = await query()
    expect(Object.fromEntries(Object.entries(r.structured.counts.levels as Record<string, number[]>).map(([l, n]) => [l, n.reduce((a, b) => a + b, 0)]))).toEqual({ error: 5, other: 30 })
    expect(r.text).not.toContain('undefined')
    expect((await query({ format: 'lines' })).text).toContain('level="constructor"')
  })

  it('puts the errors of a client that writes numbers first', async () => {
    const pino = (at: number, level: number, msg: string) => line(at, JSON.stringify({ level, time: at, msg }), {}, { app: 'api' })
    has([...Array.from({ length: 40 }, (_, i) => pino(START + i * 1000, 20, `cache lookup ${i}`)), ...Array.from({ length: 40 }, (_, i) => pino(START + i * 1000 + 1, 30, `served ${i}`)), ...Array.from({ length: 6 }, (_, i) => pino(START + i * 1000 + 2, 50, `payment failed for order ${i}`))])
    const r = await query({ expr: '{app="api"}' })
    expect(Object.fromEntries(Object.entries(r.structured.counts.levels as Record<string, number[]>).map(([l, n]) => [l, n.reduce((a, b) => a + b, 0)]))).toEqual({ error: 6, info: 40, debug: 40 })
    expect(items(r)[0]).toMatchObject({ lines: 6, levels: { error: 6 } })
    expect(items(r)[0].pattern).toContain('payment failed')
  })
})

describe('long lines of any text', () => {
  it('cost what the page shows of them, not what was read; the digest too answers in time', async () => {
    const texts = ['\n'.repeat(8000), `[${' '.repeat(8000)}`, 'a1 '.repeat(2700), `{"msg":"${'a='.repeat(4000)}`]
    has(Array.from({ length: 1000 }, (_, i) => line(START + i * 1000, `${texts[i % texts.length]}${i}`)))
    let r: CallResult
    // A line is cleaned only when the page has room for it, so the time is that of what is shown.
    expect(await elapsed(async () => (r = await query({ format: 'lines', max_tokens: 32000 })))).toBeLessThan(4000)
    expect(r!.status, r!.text.slice(0, 300)).toBe(200)
    expect(r!.structured).toMatchObject({ matched: 1000, truncated: true })
    expect(items(r!).length).toBeGreaterThan(50)
    expect(await elapsed(async () => (r = await query()))).toBeLessThan(4000)
    expect(r!.structured).toMatchObject({ matched: 1000, read: 1000, format: 'digest' })
  })
})

describe('every line, page by page', () => {
  /** All pages with the given budgets, as the texts of the lines. */
  async function pages(args: Record<string, unknown>, budgets: number[], between?: (page: number) => void): Promise<{ lines: string[]; pages: number; totals: Set<number> }> {
    const out: string[] = []
    const totals = new Set<number>()
    let cursor: string | null = null
    let n = 0
    do {
      const budget = budgets[n % budgets.length]!
      const r = await query({ format: 'lines', ...args, max_tokens: budget, ...(cursor ? { cursor } : {}) })
      expect(r.status, r.text).toBe(200)
      expect(r.text.length).toBeLessThanOrEqual(budget * 4)
      out.push(...items(r).map((x) => x.line))
      totals.add(r.structured.total)
      cursor = r.structured.cursor
      if (++n > 400) throw new Error('no end')
      between?.(n)
    } while (cursor)
    return { lines: out, pages: n, totals }
  }

  it('shows each once, newest first, at any budgets, however many have one time', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 12 }), { minLength: 1, maxLength: 120 }), fc.array(fc.integer({ min: 200, max: 1500 }), { minLength: 1, maxLength: 4 }), async (times, budgets) => {
        const lines = times.map((s, i) => line(START + s * 1000, `line ${String(i).padStart(3, '0')} ${'.'.repeat(i % 60)}`, i % 3 ? {} : { level: 'info' }))
        has(lines)
        const got = await pages({}, budgets)
        expect(new Set(got.lines).size).toBe(got.lines.length)
        expect([...got.lines].sort()).toEqual(lines.map((l) => l.line).sort())
        const at = new Map(lines.map((l) => [l.line, l.at]))
        got.lines.forEach((l, i) => i && expect(at.get(l)!).toBeLessThanOrEqual(at.get(got.lines[i - 1]!)!))
        expect([...got.totals]).toEqual([lines.length])
      }),
      { numRuns: 40 },
    )
  })

  it('lines that arrive meanwhile change no later page', async () => {
    const old = Array.from({ length: 80 }, (_, i) => line(START + i * 1000, `line ${i}`))
    has(old)
    const got = await pages({ to: '2026-11-18T11:30:00Z' }, [500], (page) => has([...old, ...Array.from({ length: page * 5 }, (_, i) => line(START + 100_000 + i, `new ${i}`))]))
    expect(got.lines).toEqual(old.map((l) => l.line).reverse())
  })

  it('"limit" is how many there are in all pages', async () => {
    has(Array.from({ length: 300 }, (_, i) => line(START + i * 1000, `line ${i}`)))
    const got = await pages({ limit: 90 }, [600])
    expect(got.lines).toEqual(Array.from({ length: 90 }, (_, i) => `line ${299 - i}`))
    expect(got.pages).toBeGreaterThan(2)
    const first = await query({ format: 'lines', limit: 90, max_tokens: 600 })
    expect(trusted(first)).toContain('300 lines matched, at most 90 listed ("limit")')
  })

  it('more lines of one time than it can page through are refused, not cut', async () => {
    has(Array.from({ length: 5100 }, (_, i) => line(START, `line ${i}`)))
    const r = await query({ format: 'lines' })
    expect([r.status, r.structured.error.code]).toEqual([422, 'query-failed'])
    expect(r.structured.error.message).toContain('More than 5,000 lines have the same time')
  })

  it('a cursor somebody made up is refused', async () => {
    has(Array.from({ length: 80 }, (_, i) => line(START + i * 1000, `line ${i}`)))
    const first = await query({ format: 'lines', max_tokens: 400 })
    const c = JSON.parse(atob(first.structured.cursor.slice(3).replace(/-/g, '+').replace(/_/g, '/')))
    for (const p of [{ ...c.p, ts: 'x' }, { ...c.p, n: -1 }, { ...c.p, n: 1e9 }, { ...c.p, ts: undefined }]) {
      const forged = 'c1.' + btoa(JSON.stringify({ ...c, p })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      const r = await query({ format: 'lines', max_tokens: 400, cursor: forged })
      expect(r.structured.error?.code).toBe('bad-cursor')
    }
  })
})

describe('numbers, and what does not apply', () => {
  const COUNT = 'sum by (level) (count_over_time({service_name="checkout"}[5m]))'
  it('a LogQL metric query is answered as numbers, in every format and at one instant', async () => {
    has(Array.from({ length: 60 }, (_, i) => line(START + i * 60_000, `line ${i}`, { level: i % 6 ? 'info' : 'error' })))
    const digest = await query({ expr: COUNT, step: '5m' })
    expect(trusted(digest)).toContain('query: LogQL, range')
    expect(items(digest).map((x) => [x.labels.level, x.last]).sort()).toEqual([['error', 1], ['info', 4]])
    expect(items(await query({ expr: COUNT, step: '5m', format: 'table' }))[0].values).toHaveLength(12)
    expect(items(await query({ expr: COUNT, step: '5m', format: 'series' })).flatMap((x) => x.points).length).toBeGreaterThan(20)
    // The five minutes before the end: four lines, none of them an error.
    expect(items(await query({ expr: COUNT, instant: true })).map((x) => [x.labels.level, x.last])).toEqual([['info', 4]])
  })

  it('a format or "instant" that does not fit the result is left out, and said to be', async () => {
    has(Array.from({ length: 30 }, (_, i) => line(START + i * 60_000, `line ${i}`)))
    const table = await query({ format: 'table' })
    expect(trusted(table)).toContain('Note: format "table" is for numbers; this query returns log lines.')
    expect(table.structured.resultType).toBe('logs')
    const instant = await query({ instant: true })
    expect(trusted(instant)).toContain('Note: "instant" is for numbers; this query returns log lines.')
    expect(instant.structured.matched).toBe(30)
    const lines = await query({ expr: COUNT, format: 'lines' })
    expect(trusted(lines)).toContain('Note: format "lines" is for log lines; this query returns numbers.')
    expect(lines.structured.resultType).toBe('matrix')
  })

  it('MCP and the JSON API give the same answer', async () => {
    has(Array.from({ length: 60 }, (_, i) => line(START + i * 60_000, `line ${i}`, { level: i % 6 ? 'info' : 'error' })))
    const same = (x: string) => x.replace(/viz-data [0-9a-f]+/g, 'viz-data N')
    for (const args of [{}, { format: 'lines', max_tokens: 500 }, { expr: COUNT }]) {
      const all = { lang: 'logql', expr: '{service_name="checkout"}', ...args }
      const [a, b] = [await rest(h, k.key, 'query', all), await mcp(h, k.key, 'query', all)]
      expect(same(b.text)).toBe(same(a.text))
      expect(b.structured.data).toEqual(a.structured.data)
    }
  })
})
