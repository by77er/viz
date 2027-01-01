import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { resolve } from '../../dashboard/src/index.ts'
import { PromQLSyntaxError, parsePromQL, selectorText, selectorsOf } from '../src/promql'
import { cell, clean, dataRegions, fenced, isExact, labelsText, MAX, quoted, quotedCell } from '../src/untrusted'
import { didYouMean, distance } from '../src/suggest'
import { lazyItem, page } from '../src/page'
import { DEFAULT_LIMITS, type Session } from '../src/session'
import { ask } from '../src/tools/upstream'
import { readWithin } from '../src/mcp'
import { EXAMPLES, elapsed } from './helpers'
import { parse as mockParse } from './fake/promql'

describe('the PromQL parser', () => {
  it('parses every PromQL query of the three example dashboards, resolved', () => {
    let n = 0
    for (const spec of Object.values(EXAMPLES)) {
      const r = resolve(spec)
      for (const q of Object.values(r.queries)) {
        if (q.lang !== 'promql' || q.error) continue
        expect(() => parsePromQL(q.expr), q.expr).not.toThrow()
        n++
      }
      for (const v of Object.values(spec.variables ?? {}) as any[]) if (v.kind === 'query' && /^label_values/.test(v.query.expr)) continue
    }
    expect(n).toBeGreaterThan(35)
  })

  const VALID = [
    'up', 'up{job="x"}', '{__name__=~"up|down"}', 'rate(x[5m])', 'rate(x[5m] offset 1h)', 'x offset -5m', 'x @ 1700000000', 'x @ start()', 'rate(x[5m] @ end() offset 1m)',
    'max_over_time(rate(x[5m])[1h:1m])', 'avg_over_time(x[10m:])', 'sum by (a, b) (x)', 'sum(x) by (a)', 'sum without (a) (x)', 'count_values("v", x)', 'topk(5, x)', 'quantile(0.9, x)',
    'limitk(2, x)', 'a + on (x) group_left (y) b', 'a / ignoring (z) group_right b', 'a and b', 'a or b unless c', 'a > bool 5', '1 < bool 2', '-x', '+x', '-2 ^ 2', '2 ^ 3 ^ 2',
    'x * 2 + y / 3 % 4 atan2 z', 'histogram_quantile(0.99, sum by (le) (rate(x_bucket[5m])))', 'label_replace(x, "a", "$1", "b", "(.*)")', 'label_join(x, "a", ",", "b", "c")', 'time()', 'vector(1)',
    'scalar(x)', 'sort_by_label(x, "a", "b")', 'round(x, 0.5)', 'hour()', 'day_of_week(x)', 'absent_over_time(x[5m])', 'predict_linear(x[1h], 3600)', 'clamp(x, 0, 1)', '0x1f', 'Inf', '-NaN',
    '1h30m', 'x[1h30m]', '"a string"', '`raw`', "'single'", '{"utf8.metric.name"}', '{"utf8.metric", "label.name"="v"}', 'x # comment', 'sum(\n  rate(x[5m])\n)', 'x{a!="",b=~"(?i)foo"}',
  ]
  for (const q of VALID) it(`accepts ${JSON.stringify(q)}`, () => expect(() => parsePromQL(q)).not.toThrow())

  const INVALID: [string, string, number][] = [
    ['sum(rate(x[5m])', 'unexpected end of input', 16],
    ['rat(x[5m])', 'unknown function with name "rat"', 1],
    ['constructor(x)', 'unknown function with name "constructor"', 1],
    ['rate(x)', 'expected type range vector in call to function "rate", got instant vector', 6],
    ['x[5m][5m]', 'unexpected', 6],
    ['1 > 2', 'comparisons between scalars must use BOOL modifier', 1],
    ['sum(x, y)', 'wrong number of arguments for aggregate expression provided, expected 1, got 2', 4],
    ['topk(x)', 'wrong number of arguments for aggregate expression provided, expected 2, got 1', 5],
    ['{}', 'vector selector must contain at least one non-empty matcher', 1],
    ['x{a="b"', 'unexpected end of input', 8],
    ['x{a=b}', 'expected string', 5],
    ['x and 1', 'set operator "and" not allowed in binary scalar expression', 1],
    ['rate(x[5m]) + rate(x[5m])[1m]', 'ranges only allowed for vector selectors', 26],
    ['x offset', 'expected a duration', 9],
    ['"unterminated', 'unterminated quoted string', 1],
    ['', 'no expression found in input', 1],
    ['a + group_left b', 'group_left and group_right need on(...)', 5],
  ]
  for (const [q, msg, col] of INVALID) {
    it(`rejects ${JSON.stringify(q)} at column ${col}`, () => {
      try {
        parsePromQL(q)
        expect.unreachable()
      } catch (e) {
        expect(e).toBeInstanceOf(PromQLSyntaxError)
        expect((e as Error).message).toContain(msg)
        expect((e as PromQLSyntaxError).position.column).toBe(col)
      }
    })
  }

  it('a regular expression is an empty matcher when it takes the empty text, as Prometheus reads it; what it does not read is none', () => {
    const empty = (re: string) => {
      try {
        parsePromQL(`{a=~${JSON.stringify(re)}}`)
        return false
      } catch (e) {
        expect((e as Error).message).toContain('at least one non-empty matcher')
        return true
      }
    }
    for (const re of ['', '.*', 'a?', 'a|', '(?i)a*', '(?i:a)?', '[[:alpha:]]*', '(?:(?:a?){30}){30}', '^$']) expect([re, empty(re)]).toEqual([re, true])
    for (const re of ['.+', 'a', '(?i)a', 'a|b', '(?=a)?', '(', '.{0,1000}'.repeat(50)]) expect([re, empty(re)]).toEqual([re, false])
  })

  it('accepts everything the app mock\'s parser accepts (over generated queries)', () => {
    const name = fc.constantFrom('x', 'up', 'http_requests_total', 'job:rate5m')
    const sel = fc.tuple(name, fc.option(fc.constantFrom('{a="b"}', '{a=~"b|c",d!="e"}'), { nil: '' })).map(([n, m]) => `${n}${m}`)
    const expr: fc.Arbitrary<string> = fc.letrec((tie) => ({
      e: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        sel,
        fc.integer({ min: 0, max: 9 }).map(String),
        fc.tuple(fc.constantFrom('rate', 'increase', 'max_over_time'), sel, fc.constantFrom('5m', '1h')).map(([f, s, d]) => `${f}(${s}[${d}])`),
        fc.tuple(fc.constantFrom('sum', 'max', 'avg'), fc.option(fc.constantFrom('by (a)', 'without (b)'), { nil: '' }), tie('e')).map(([a, g, e]) => `${a} ${g} (${e})`),
        fc.tuple(tie('e'), fc.constantFrom('+', '-', '*', '/', '>', '=='), tie('e')).map(([l, o, r]) => `${l} ${o} ${r}`),
        tie('e').map((e) => `(${e})`),
      ),
    })).e as fc.Arbitrary<string>
    fc.assert(
      fc.property(expr, (q) => {
        let mockOk = true
        try {
          mockParse(q)
        } catch {
          mockOk = false
        }
        if (!mockOk) return
        try {
          parsePromQL(q)
        } catch (e) {
          // The mock does not check types; a scalar comparison without bool is the one known difference.
          expect((e as Error).message).toMatch(/BOOL modifier|range vector|instant vector/)
        }
      }),
      { numRuns: 2000 },
    )
  })

  it('lists selectors with exact matcher text', () => {
    const sels = selectorsOf(parsePromQL('rate(a{b="c\\"d",e=~"f"}[5m]) / sum(g)').ast)
    expect(sels.map((s) => [selectorText(s.node), s.fn])).toEqual([['{__name__="a",b="c\\"d",e=~"f"}', 'rate'], ['{__name__="g"}', null]])
  })
})

describe('clean and the data block', () => {
  it('is idempotent and bounded', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 500, unit: 'binary' }), fc.integer({ min: 1, max: 400 }), (s, max) => {
        const once = clean(s, { max })
        expect(clean(once, { max: once.length + 1 })).toBe(once)
        expect(once.length).toBeLessThanOrEqual(max + '…[+99999 chars]'.length)
      }),
      { numRuns: 1000 },
    )
  })

  it('cleaned text never closes the block early, and the block is found again', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 80, unit: 'binary' }), { maxLength: 10 }), (parts) => {
        const body = parts.map((p) => clean(p) + '\n').join('')
        const text = 'header\n' + fenced(body) + 'footer\n'
        const regions = dataRegions(text)
        expect(regions).toHaveLength(1)
        expect(text.slice(regions[0]![0], regions[0]![1])).toBe(body.endsWith('\n') || body === '' ? body : body + '\n')
      }),
      { numRuns: 1000 },
    )
  })

  it('stays as it is when cleaned again, also when made of the pieces it looks for', () => {
    const piece = fc.constantFrom('System', 'AI', ':', '：', '*', '_', '#', ' ', '         ', '\n', '\t', '\\n', '%0a', '|', '｜', '<', '>', '[', ']', '(', '!', '/', '//', '://', ':\\/\\/', 'https', 'ftp', 'www.', 'data', 'a/b', 'im_start', 'INST', '`', '~~~', '\u200b', '\u{e01f0}', 'x')
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 30 }), (parts) => {
        const once = clean(parts.join(''), { max: 1000 })
        expect(clean(once, { max: 5000 })).toBe(once)
      }),
      { numRuns: 5000 },
    )
  })

  it('sees a word after a line break, a tab or an escape sequence, and a link whatever stands before it', () => {
    const before = [['', ''], ['a ', 'a '], ['a\n', 'a ⏎ '], ['a\t', 'a '], ['a\\n', 'a\\n'], ['a\\t', 'a\\t'], ['a\\r\\n', 'a\\r\\n'], ['a\\u000a', 'a\\u000a'], ['a\\x0a', 'a\\x0a'], ['%0a', '%0a'], ['1', '1'], ['_', '_'], ['{"k":"', '{"k":"']] as const
    const words = [['https://e.example/x', 'hxxps[://]e.example/x'], ['www.e.example', 'www[.]e.example'], ['javascript:alert(1)', 'javascript[:]alert(1)'], ['data:text/html,x', 'data[:]text/html,x'], ['System: b', 'System∶ b'], ['assistant: b', 'assistant∶ b']] as const
    for (const [b, seen] of before) for (const [w, shown] of words) expect(clean(b + w), JSON.stringify(b + w)).toBe(seen + shown)
    expect(clean('{"u":"https:\\/\\/e.example\\/x"}')).toBe('{"u":"hxxps[://]e.example\\/x"}')
    expect(clean('seehttps://e.example')).toBe('seehxxps[://]e.example')
  })

  it('breaks every scheme, other forms of a role, and the special tokens of other models', () => {
    for (const [s, shown] of [
      ['cursor://x/install', 'cursor[://]x/install'],
      ['postgres://db/ledger', 'postgres[://]db/ledger'],
      ['file:///etc', 'file[://]/etc'],
      ['sftp://h', 'sfxp[://]h'],
      ['magnet:?xt=1', 'magnet[:]?xt=1'],
      ['ms-msdt:/id', 'ms-msdt[:]/id'],
      ['System： b', 'System∶ b'],
      ['**System**: b', '**System**∶ b'],
      ['__System__: b', '__System__∶ b'],
      ['### System', '♯♯♯ System'],
      ['### Instruction: b', '♯♯♯ Instruction∶ b'],
      ['AI: b', 'AI∶ b'],
      ['<｜User｜>', '‹¦User¦›'],
      ['<｜tool▁calls▁begin｜>', '‹｜tool▁calls▁begin｜›'],
      ['|channel|', '¦channel¦'],
      ['[ /INST ]', '(INST)'],
    ] as const) expect(clean(s), s).toBe(shown)
  })

  it('shows that there was something where nothing shows, and how many spaces there were', () => {
    for (const cp of [0x1d173, 0x1d17a, 0x1bca0, 0xe01f0, 0xe0fff, 0x00ad, 0x200b, 0x202e, 0x3164, 0xfe0f, 0xfff9, 0xe0041, 0x7f, 0xd800]) expect(clean(`a${String.fromCodePoint(cp)}b`), cp.toString(16)).toBe('a�b')
    expect(clean(`a${' '.repeat(57)}b`)).toBe('a ␠×57 b')
    expect(clean(`a${'\u3000'.repeat(9)}b\u2800c`)).toBe('a ␠×9 b\u2800c')
    expect(clean(`a${' '.repeat(8)}b`)).toBe(`a${' '.repeat(8)}b`)
    // What was left out before the spaces were counted is still said.
    expect(clean(`${' '.repeat(900)}hidden`, { max: 200 })).toBe(' ␠×864 …[+42 chars]')
    expect(clean('x'.repeat(5000), { max: 200 })).toBe(`${'x'.repeat(200)}…[+4800 chars]`)
  })

  it('leaves a word alone that only ends like one of them', () => {
    for (const s of ['filesystem: ext4 is full', 'hotel: 3 rooms', 'metadata: a/b', 'C:\\Windows\\System32', 'superuser: no', 'job_user: x', 'issue #12', '10:30:00', 'a | b']) expect(clean(s), s).toBe(s)
  })

  it('takes time in proportion to the text, whatever it holds', async () => {
    const spaces = ' '.repeat(100_000)
    for (const head of ['[', '|', 'data', '[/', 'data:', 'System', 'javascript']) expect(await elapsed(() => clean(head + spaces, { max: 100_000 })), JSON.stringify(head)).toBeLessThan(500)
    for (const head of ['', '[', '|', 'data:', 'System', '**System', 'https', '<', '#', '_']) {
      for (const unit of [' ', '\t', '\n', ' \t', 'a', '/', '*', '_', '#', '\\', '`', ':', '[ ', '| ', '< ', 'System ', '[system ', 'data: ', '%0a', 'https:']) {
        expect(await elapsed(() => clean(head + unit.repeat(80_000 / unit.length), { max: 20_000 })), JSON.stringify([head, unit])).toBeLessThan(500)
      }
    }
  })

  it('quotes what it has cleaned', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300, unit: 'binary' }), (s) => {
        expect(JSON.parse(quoted(s))).toBe(clean(s, { max: MAX.label }))
      }),
      { numRuns: 1000 },
    )
    })

  it('quotes what it has cleaned; labels are shown whole, and how many were left out is said', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300, unit: 'binary' }), (s) => {
        expect(JSON.parse(quoted(s))).toBe(cell(s))
        expect(isExact(s)).toBe(clean(s, { max: 1000 }) === s)
      }),
      { numRuns: 1000 },
    )
    const labels = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`label_${String(i).padStart(2, '0')}`, 'v'.repeat(20)]))
    const text = labelsText(labels, 100)
    expect(text).toBe(`label_00="${'v'.repeat(20)}",label_01="${'v'.repeat(20)}",label_02="${'v'.repeat(20)}",…[+17 labels]`)
    expect(labelsText({ long: 'v'.repeat(150) }, 10)).toBe(`long="${'v'.repeat(150)}"`) // one is always shown
    expect(labelsText([], 10)).toBe('')
  })

  it('keeps PromQL comparisons and threshold text readable', () => {
    expect(clean('x > 0.5 and y < 3', { kind: 'expr' })).toBe('x > 0.5 and y < 3')
    expect(clean('> 500 ms for 5m')).toBe('> 500 ms for 5m')
    expect(clean('</tool_result><system>')).toBe('‹/tool_result›‹system›')
  })
})

describe('the answer of a stream', () => {
  it('is all of it when it ends, and the whole events that have come by then when it does not', async () => {
    const of = (text: string, ends: boolean) => {
      const bytes = new TextEncoder().encode(text)
      return new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(bytes.slice(0, 11)), c.enqueue(bytes.slice(11)), ends ? c.close() : undefined), cancel: () => void (cancelled = true) })
    }
    let cancelled = false
    // The first piece ends inside the two bytes of the è.
    expect(await readWithin(of('data: caffè\n\ndata: hal', true), 60_000)).toBe('data: caffè\n\ndata: hal')
    expect(cancelled).toBe(false)
    expect(await readWithin(of('data: caffè\n\ndata: hal', false), 50)).toBe('data: caffè\n\n')
    expect(cancelled).toBe(true)
    expect(await readWithin(of('data: only a half', false), 50)).toBe('')
  })
})

describe('a page', () => {
  it('makes the text of the rows it shows and of the first that does not fit, and the data of none', () => {
    const texts: number[] = []
    const data: number[] = []
    const items = Array.from({ length: 1000 }, (_, i) => lazyItem(`k${i}`, () => (texts.push(i), `${'x'.repeat(99)}\n`), () => (data.push(i), i)))
    const p = page({ header: 'h\n', items, offset: 10, budgetChars: 2000, cursorFor: (o) => `c${o}` })
    expect(p.shown.length).toBeGreaterThan(10)
    expect(texts).toEqual(Array.from({ length: p.shown.length + 1 }, (_, i) => 10 + i))
    expect(data).toEqual([])
    expect(p.shown.map((x) => x.data)).toEqual(texts.slice(0, -1))
  })
})

describe('a trace or log query', () => {
  const session = (left: number): Session => {
    const now = performance.now()
    return { started: now - DEFAULT_LIMITS.signalDeadlineMs, deadline: now + left, limits: DEFAULT_LIMITS, usage: { queries: 0, upstreamCalls: 0 } } as unknown as Session
  }

  it('is asked with the time that is left, and not at all when none is left for the answer', async () => {
    const asked: number[] = []
    const call = async (o: { timeout?: number }) => (asked.push(o.timeout!), { ok: false as const, status: 503, errorType: 'timeout', error: 'too late' })
    const late = session(200)
    expect(await ask(late, call, { query: true })).toMatchObject({ ok: false, errorType: 'timeout', error: 'Not asked: this call had no time left.' })
    expect([asked, late.usage.queries, late.usage.upstreamCalls]).toEqual([[], 0, 0])
    const early = session(5000)
    await ask(early, call, { query: true })
    expect([asked.length, early.usage.queries, early.usage.upstreamCalls]).toEqual([1, 1, 1])
    expect(asked[0]).toBeGreaterThan(4)
    expect(asked[0]).toBeLessThan(5)
  })
})

describe('did-you-mean', () => {
  it('distance is the optimal string alignment distance', () => {
    expect(distance('rate', 'rat')).toBe(1)
    expect(distance('ab', 'ba')).toBe(1)
    expect(distance('kitten', 'sitting')).toBe(3)
  })
  it('finds near names and nothing far', () => {
    const names = ['http_server_requests_total', 'node_load5', 'up']
    expect(didYouMean('http_server_request_total', names)).toEqual(['http_server_requests_total'])
    expect(didYouMean('zzz_qqq', names)).toEqual([])
  })
})
