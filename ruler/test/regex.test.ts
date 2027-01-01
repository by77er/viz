/**
 * contracts/regex.ts: whether the whole of a text matches one of Go's regular expressions.
 *
 * Properties held here:
 *   - it answers, and refuses, what Go's own `regexp` does (`fixtures/regex-go.json`, made by
 *     `scripts/regex-go`; `scripts/regex-diff.mjs` compares as many more as one likes);
 *   - its table, its states and its set of texts give the same answers;
 *   - the expressions people write get a table, and making one has a bound, which is counted;
 *   - one whose table would be huge is matched with its states, and says what that costs;
 *   - one with too many states is refused before anything is made of it.
 */
import { describe, expect, it } from 'vitest'
import { compileRegex, Expression, matchesEmpty, MAX_REGEX_LENGTH, MAX_REGEX_STATES, MAX_TABLE_ENTRIES, MAX_TABLE_LOOKS, RegexError } from '../../contracts/regex'
import go from './fixtures/regex-go.json'

const refusal = (p: string): string => {
  try {
    compileRegex(p)
  } catch (e) {
    if (e instanceof RegexError) return e.message
    throw e
  }
  return 'accepted'
}
const matches = (p: string, text: string) => compileRegex(p).match(text)

describe('the dialect is Go\'s', () => {
  it('reads and refuses the expressions Go does, and finds the matches Go finds', () => {
    const different: string[] = []
    let answers = 0
    for (const { p, ok, t = [], m = '' } of go as { p: string; ok: boolean; t?: string[]; m?: string }[]) {
      const refused = refusal(p)
      if ((refused === 'accepted') !== ok) different.push(`${JSON.stringify(p)}: ${refused}`)
      else if (ok) {
        t.forEach((text, i) => {
          answers++
          if (matches(p, text) !== (m[i] === '1')) different.push(`${JSON.stringify(p)} on ${JSON.stringify(text)}`)
        })
        const read = new Expression(p)
        const { table } = read.table()
        t.forEach((text, i) => {
          for (const re of table ? [read.plain, table] : [read.plain]) if (re.match(text) !== (m[i] === '1')) different.push(`${JSON.stringify(p)} on ${JSON.stringify(text)} by ${re.by}`)
        })
        if (matchesEmpty(p) !== read.plain.match('')) different.push(`${JSON.stringify(p)} on nothing`)
      }
    }
    expect(different).toEqual([])
    expect(go.length).toBeGreaterThan(400)
    expect(answers).toBeGreaterThan(3000)
  })

  it('knows the end of a line before what follows it, and two sets of states apart whose numbers are alike', () => {
    expect([matches('(?m)a$.b', 'a\nb'), matches('(?m)a$.b', 'acb'), matches('a$.b', 'a\nb')]).toEqual([true, false, false])
    const re = compileRegex('pa|qc|qd|pb{61}')
    expect(['pa', 'qc', 'qd', 'qa', 'pc', `p${'b'.repeat(61)}`, `q${'b'.repeat(61)}`].map((s) => re.match(s))).toEqual([true, true, true, false, false, true, false])
  })

  it('tells apart what stands on both sides of a place, in one expression after many texts', () => {
    const word = compileRegex('..\\b..')
    expect(['aaaa', 'aa--', '----', '--aa', 'a--a'].map((s) => word.match(s))).toEqual([false, true, false, true, false])
    const line = compileRegex('(?m)..$..')
    expect(['aaaa', 'aa\na', '\n\naa', '\n\n\na'].map((s) => line.match(s))).toEqual([false, true, false, true])
    const before = compileRegex('.*\\bx')
    expect(['ax', '-x', 'aax', 'a-x', 'x'].map((s) => before.match(s))).toEqual([false, true, false, true, true])
  })

  it('says what is wrong with an expression in words, each with the part it means', () => {
    expect(refusal('a(?=b)')).toBe('look-around ("(?=") is not supported, as in Prometheus')
    expect(refusal('(?<!b)a')).toBe('look-around ("(?<!") is not supported, as in Prometheus')
    expect(refusal('(a)\\1')).toBe('a backreference ("\\\\1") is not supported, as in Prometheus')
    expect(refusal('a)(b')).toBe('there is a ")" without its "("')
    expect(refusal('(a')).toBe('there is a "(" without its ")"')
    expect(refusal('[a')).toContain('there is a "[" without its "]"')
    expect(refusal('*.example.com')).toBe('there is nothing before "*" to repeat')
    expect(refusal('a**')).toContain('"**" repeats a repetition')
    expect(refusal('a{1001}')).toBe('"{1001}" is more than 1000 repetitions')
    expect(refusal('\\p{Klingon}')).toContain('"\\\\p{Klingon}" is no Unicode category or script')
  })

  it('half a surrogate pair in a text is U+FFFD, and a pair is one character', () => {
    expect(matches('.', '\ud83d')).toBe(true)
    expect(matches('\\x{FFFD}', '\ud83d')).toBe(true)
    expect(matches('.', '\u{1f600}')).toBe(true)
    expect(matches('..', '\u{1f600}')).toBe(false)
    // By a table and by its states.
    for (const re of [compileRegex('a*[\\x{FFFD}b]'), new Expression('a*[\\x{FFFD}b]').plain]) expect([re.by, re.match('a\ud83d'), re.match('\udc00'), re.match('a\u{1f600}')]).toEqual([re.by, true, true, false])
  })
})

describe('the ways to match', () => {
  const by = (p: string) => compileRegex(p).by
  const WORDS = Array.from({ length: 60 }, (_, i) => `${(i * 7919 + 1000).toString(36)}-svc`)

  it('the texts of an alternation are a set, with "^" and "$" and brackets around them or not', () => {
    for (const p of ['api|web|worker', '^(api|web|worker)$', '(api|web|worker)', '(?:api|web|worker)', '^api$|^(web|worker)$', 'api|(web|(?:worker))']) {
      const re = compileRegex(p)
      expect([p, re.by, ...['api', 'web', 'worker', '', 'apiweb', 'ap', 'xapi'].map((s) => re.match(s))]).toEqual([p, 'texts', true, true, true, false, false, false, false])
    }
    expect(['', '()', 'a|', '^$'].map((p) => [by(p), matches(p, ''), matches(p, 'b')])).toEqual(Array.from({ length: 4 }, () => ['texts', true, false]))
    expect(['a$b', 'a^', '(?i)api|web', 'api|w.b'].map(by)).toEqual(['table', 'table', 'table', 'table'])
    expect(['a$b', 'a^b'].map((p) => matches(p, 'ab'))).toEqual([false, false])
    expect([matches('\\x{fffd}', '\ud83d'), matches('\\x{fffd}|a', '\ufffd'), matches('a|b', '\ud83d')]).toEqual([true, true, false])
  })

  it('what people write gets a table, and making it is little work', () => {
    const some: [string, number][] = [
      [WORDS.map((w) => `${w}-.*`).join('|'), 60_000],
      [`.*(${WORDS.join('|')}).*`, 400_000],
      [WORDS.slice(0, 30).map((w) => `.*${w}.*`).join('|'), 400_000],
      [`^(${WORDS.slice(0, 30).map((w) => `.*${w}.*`).join('|')})$`, 400_000],
      [`(?i).*(${WORDS.slice(0, 30).join('|')}).*`, 200_000],
      ['.*-[a-z0-9]{8,10}-[a-z0-9]{5}', 60_000], ['10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}:\\d+', 10_000], ['.{1,253}', 20_000],
      ['[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}', 10_000], ['5..', 1000], ['.*\\b(error|fail)\\b.*', 20_000], ['(.*):\\d+', 1000],
    ]
    for (const [p, most] of some) {
      const { table, looks } = new Expression(p).table()
      expect([p.slice(0, 30), table?.by, (table?.bytes ?? 0) < 16_384, looks < most ? 'little' : looks]).toEqual([p.slice(0, 30), 'table', true, 'little'])
    }
  })

  it('one whose table would be huge has none, says so after a bounded work, and has the same answers', () => {
    for (const [p, yes, no] of [
      ['.*-[a-z0-9-]{8,16}', 'api-7f9c-abcdefgh', 'api-7f9c-abcdefghijklmnopqrstuvw!'],
      ['.*error.{0,50}timeout.*', 'an error and a timeout', `error${' '.repeat(51)}timeout`],
      ['.*-.{16}', `x-${'y'.repeat(16)}`, `x-${'y'.repeat(15)}`],
    ] as const) {
      const { table, looks } = new Expression(p).table()
      expect([p, table, looks < 1.1 * MAX_TABLE_LOOKS]).toEqual([p, null, true])
      const re = compileRegex(p)
      expect([re.by, re.weight < 300, re.match(yes), re.match(no)]).toEqual(['states', true, true, false])
    }
    // Little work, and too much room: one letter after the other, all unlike, is as many sets as kinds.
    const letters = (n: number) => `a*${Array.from({ length: n }, (_, i) => String.fromCharCode(0x4e00 + i)).join('')}`
    const made = [400, 600].map((n) => new Expression(letters(n)).table())
    expect([MAX_TABLE_ENTRIES, ...made.map((m) => m.table?.by), made.every((m) => m.looks < MAX_TABLE_LOOKS)]).toEqual([1 << 18, 'table', undefined, true])
    expect(compileRegex('.*-[a-z0-9-]{8,16}').weight).toBe(new Expression('.*-[a-z0-9-]{8,16}').states)
    expect(compileRegex('(?i).*-[-\\pL\\pN]{8,26}').weight).toBeGreaterThan(20 + new Expression('(?i).*-[-\\pL\\pN]{8,26}').states)
  })

  it('an expression with many ways through a text has one way through its table', () => {
    for (const [p, text] of [['(a+)+', `${'a'.repeat(8191)}!`], ['(a*)*b', 'a'.repeat(8192)], ['(a|aa)+', `${'a'.repeat(8191)}!`], ['(.*)(.*)(.*)(.*)(.*)x', 'a'.repeat(8192)], ['(\\w+\\s?)*', `${'word '.repeat(1600)}!`], ['.*foo.*bar.*baz.*', 'foobar'.repeat(1365)], ['(?i)([a-z]+|\\pL+|é)+\\d', 'é'.repeat(8192)]] as const) {
      expect([p, compileRegex(p).by, matches(p, text)]).toEqual([p, 'table', false])
    }
  })

  it('knows the characters of a class far beyond ASCII, one by one', () => {
    const wrong: string[] = []
    for (const [p, js] of [['\\pL', /^\p{L}$/u], ['[^\\p{Lu}\\p{Nd}]', /^[^\p{Lu}\p{Nd}]$/u], ['[\\p{Han}α-ω]', /^[\p{Script=Han}α-ω]$/u], ['[一-龥😀-😃]', /^[一-龥😀-😃]$/u], ['\\PZ', /^\P{Z}$/u]] as const) {
      const read = new Expression(p)
      for (const re of [read.plain, read.table().table!]) for (let c = 0; c <= 0x10ffff; c += c < 0x3000 || (c > 0xff00 && c < 0x20000) ? 1 : 61) {
        if (c >= 0xd800 && c < 0xe000) continue
        const text = String.fromCodePoint(c)
        if (re.match(text) !== js.test(text)) wrong.push(`${p} ${c.toString(16)} ${re.by}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('an expression is bounded by its states with the repetitions written out, and by its length, before it is built', () => {
    const states = (p: string) => new Expression(p).states
    expect(states('a{1000}b*')).toBe(1003)
    expect(states('(?:a{2,5}b*|c)+')).toBe(14)
    expect(states('.{1000}.{1000}.{1000}.{999}')).toBe(MAX_REGEX_STATES)
    expect(refusal('.{1000}.{1000}.{1000}.{1000}')).toBe(`it has 4001 states with its repetitions written out; the limit is ${MAX_REGEX_STATES}. Use smaller counts, or "*" or "+"`)
    expect(refusal('.{1000}'.repeat(4000))).toContain('it has 4000001 states')
    expect(refusal(`[${'a'.repeat(MAX_REGEX_LENGTH)}]`)).toContain('it is longer than')
    expect(refusal(`${'('.repeat(1001)}a${')'.repeat(1001)}`)).toContain('nested more than')
    expect(matches(`${'('.repeat(900)}a${')'.repeat(900)}`, 'a')).toBe(true)
  })

  it('says whether the empty text matches without a table, also of the largest', () => {
    expect(['a*', '', '^$', 'a?b?', '\\B', '(?m)$', '.{0,1000}', 'a|'].map(matchesEmpty)).toEqual(Array(8).fill(true))
    expect(['a', '.+', '\\b', 'a*b', '.*-[a-z]{16}'].map(matchesEmpty)).toEqual(Array(5).fill(false))
    expect(() => matchesEmpty('a(')).toThrow(RegexError)
  })

  it('names the first thing that JavaScript reads as something else', () => {
    const of = (p: string) => new Expression(p).goOnly
    expect(['a\\pL', '[x\\p{Lu}]', '[^\\PN]', '[[:alpha:]_]', '\\Qa.b\\E', '\\Aa', 'a\\z', '\\a', '\\x{41}', '(?i)a', '(?i:a)', '(?-s:.)', '(?P<n>a)', '[]a]'].map(of))
      .toEqual(['\\pL', '\\p{Lu}', '\\PN', '[:alpha:]', '\\Q', '\\A', '\\z', '\\a', '\\x{41}', '(?i)', '(?i:', '(?-s:', '(?P<n>', '[]'])
    expect(['(?:a|b)', '\\d\\s\\w[\\d.]', '^a$', '\\x41\\n\\.', '(?<n>a)', '[a-z]{2,3}?', 'api|web'].map(of)).toEqual(Array(7).fill(null))
  })
})
