/**
 * Whether the whole of a text matches a regular expression, in time in proportion to the text.
 *
 * The expression is one of Go's (`regexp/syntax`, Perl flags), which Prometheus and Alertmanager read
 * their label matchers with, and it is matched as Prometheus does it: `^(?s:…)$`. Alertmanager leaves
 * the `s` out, so its `.` takes no newline. What Go refuses is refused here (look-around,
 * backreferences, repetitions over 1,000), and so is an expression of too many states; nothing is taken
 * for something else. The differences that are known are in `contracts/README.md`.
 *
 * An expression is first a list of states (Thompson's construction). From it comes a table, whole,
 * when the expression is read: every set of states that a text can lead to, with the set that follows
 * it for each kind of character (a deterministic automaton). Characters are of one kind when no letter,
 * class or assertion of the expression tells them apart. A match is then a few looks into tables for
 * each character. An expression that only names texts (`api|web`) is a set of them.
 *
 * For some short expressions that table is huge (`.*-[a-z]{16}`), and is not made. Such an expression
 * is matched with its states, which costs each character about as many steps as there are (`weight`).
 *
 * A match makes, keeps and counts nothing: what it answers and what it can cost depend on the
 * expression and the text alone.
 */

/** States of one expression, counted repetitions written out: `x{1000}` has 1,001. */
export const MAX_REGEX_STATES = 4000
/** And its characters, so that reading it takes little memory too. */
export const MAX_REGEX_LENGTH = 32_768
/** Sets times kinds of character in the table of one expression, and the looks that making it may take; what needs more gets no table. */
export const MAX_TABLE_ENTRIES = 1 << 18
export const MAX_TABLE_LOOKS = 1_000_000
/** As in Go: the most repetitions, also of one inside another together, and how deep groups may be nested. */
const MAX_REPEAT = 1000
const MAX_DEPTH = 1000

export class RegexError extends Error {}
/** An expression that is right in itself, and too large. */
export class NoRoomError extends RegexError {}

/** What making a table has taken so far; a look is some 10 to 25 ns. */
interface Making {
  looks: number
}

export interface Regex {
  /** How it is matched: a look into a set, a table, or its states. */
  readonly by: 'texts' | 'table' | 'states'
  /** What a character of a text costs at most: 1, or about the number of its states when it has no table. */
  readonly weight: number
  match(text: string): boolean
}

// ───────────────────────────── characters ─────────────────────────────

/** One thing of a class that is not a range: `\d`, `[:alpha:]`, `\p{Greek}`. */
interface Named {
  name: string
  /** First and last of each range, in order and apart. */
  ranges: () => ArrayLike<number>
  not: boolean
}

/** What one character may be. `ranges`: first and last of each, in order and apart. */
interface Class {
  ranges: number[]
  named: Named[]
  not: boolean
  fold: boolean
}

const LAST = 0x10ffff
const between = (...ranges: [string, string][]): number[] => ranges.flatMap(([a, b]) => [a.charCodeAt(0), b.charCodeAt(0)])
const digit: [string, string] = ['0', '9']
const lower: [string, string] = ['a', 'z']
const upper: [string, string] = ['A', 'Z']
const WORDS = between(digit, upper, ['_', '_'], lower)
const isWord = (c: number): boolean => inRanges(WORDS, c)
/** `\d`, `\s`, `\w`: ASCII only. */
const PERL: Record<string, number[]> = { d: between(digit), s: between(['\t', '\n'], ['\f', '\r'], [' ', ' ']), w: WORDS }
/** `[:name:]`, in a class only. */
const POSIX: Record<string, number[]> = {
  alnum: between(digit, upper, lower),
  alpha: between(upper, lower),
  ascii: between(['\0', '\x7f']),
  blank: between(['\t', '\t'], [' ', ' ']),
  cntrl: between(['\0', '\x1f'], ['\x7f', '\x7f']),
  digit: between(digit),
  graph: between(['!', '~']),
  lower: between(lower),
  print: between([' ', '~']),
  punct: between(['!', '/'], [':', '@'], ['[', '`'], ['{', '~']),
  space: between(['\t', '\r'], [' ', ' ']),
  upper: between(upper),
  word: WORDS,
  xdigit: between(digit, ['A', 'F'], ['a', 'f']),
}

/** The names `\p{…}` knows, as Go has them; capitals, blanks, `-` and `_` make no difference. */
const CATEGORIES = 'C Cc Cf Cn Co Cs L LC Ll Lm Lo Lt Lu M Mc Me Mn N Nd Nl No P Pc Pd Pe Pf Pi Po Ps S Sc Sk Sm So Z Zl Zp Zs Any ASCII Assigned Cased_Letter Close_Punctuation Combining_Mark Connector_Punctuation Control Currency_Symbol Dash_Punctuation Decimal_Number Enclosing_Mark Final_Punctuation Format Initial_Punctuation Letter Letter_Number Line_Separator Lowercase_Letter Mark Math_Symbol Modifier_Letter Modifier_Symbol Nonspacing_Mark Number Open_Punctuation Other Other_Letter Other_Number Other_Punctuation Other_Symbol Paragraph_Separator Private_Use Punctuation Separator Space_Separator Spacing_Mark Surrogate Symbol Titlecase_Letter Unassigned Uppercase_Letter cntrl digit punct'
const SCRIPTS = 'Adlam Ahom Anatolian_Hieroglyphs Arabic Armenian Avestan Balinese Bamum Bassa_Vah Batak Bengali Beria_Erfe Bhaiksuki Bopomofo Brahmi Braille Buginese Buhid Canadian_Aboriginal Carian Caucasian_Albanian Chakma Cham Cherokee Chorasmian Common Coptic Cuneiform Cypriot Cypro_Minoan Cyrillic Deseret Devanagari Dives_Akuru Dogra Duployan Egyptian_Hieroglyphs Elbasan Elymaic Ethiopic Garay Georgian Glagolitic Gothic Grantha Greek Gujarati Gunjala_Gondi Gurmukhi Gurung_Khema Han Hangul Hanifi_Rohingya Hanunoo Hatran Hebrew Hiragana Imperial_Aramaic Inherited Inscriptional_Pahlavi Inscriptional_Parthian Javanese Kaithi Kannada Katakana Kawi Kayah_Li Kharoshthi Khitan_Small_Script Khmer Khojki Khudawadi Kirat_Rai Lao Latin Lepcha Limbu Linear_A Linear_B Lisu Lycian Lydian Mahajani Makasar Malayalam Mandaic Manichaean Marchen Masaram_Gondi Medefaidrin Meetei_Mayek Mende_Kikakui Meroitic_Cursive Meroitic_Hieroglyphs Miao Modi Mongolian Mro Multani Myanmar Nabataean Nag_Mundari Nandinagari New_Tai_Lue Newa Nko Nushu Nyiakeng_Puachue_Hmong Ogham Ol_Chiki Ol_Onal Old_Hungarian Old_Italic Old_North_Arabian Old_Permic Old_Persian Old_Sogdian Old_South_Arabian Old_Turkic Old_Uyghur Oriya Osage Osmanya Pahawh_Hmong Palmyrene Pau_Cin_Hau Phags_Pa Phoenician Psalter_Pahlavi Rejang Runic Samaritan Saurashtra Sharada Shavian Siddham Sidetic SignWriting Sinhala Sogdian Sora_Sompeng Soyombo Sundanese Sunuwar Syloti_Nagri Syriac Tagalog Tagbanwa Tai_Le Tai_Tham Tai_Viet Tai_Yo Takri Tamil Tangsa Tangut Telugu Thaana Thai Tibetan Tifinagh Tirhuta Todhri Tolong_Siki Toto Tulu_Tigalari Ugaritic Vai Vithkuqi Wancho Warang_Citi Yezidi Yi Zanabazar_Square'
const plainName = (name: string): string => name.toLowerCase().replace(/[ _-]/g, '')
let properties: Map<string, string> | null = null
const scanned = new Map<string, Int32Array>()

/** All characters that `re` matches, which are of one category or script. */
function scan(re: RegExp): Int32Array {
  const out: number[] = []
  const codes = new Array<number>(4096)
  for (let first = 0; first <= LAST; first += 4096) {
    // No text holds half a surrogate pair as a character.
    if (first >= 0xd000 && first < 0xe000) {
      for (let c = first; c < 0xd800 && first === 0xd000; c++) if (re.test(String.fromCodePoint(c))) push(out, c, c), (re.lastIndex = 0)
      continue
    }
    for (let i = 0; i < 4096; i++) codes[i] = first + i
    const wide = first > 0xffff ? 1 : 0
    for (const m of String.fromCodePoint(...codes).matchAll(re)) push(out, first + (m.index >> wide), first + ((m.index + m[0].length) >> wide) - 1)
  }
  return Int32Array.from(out)
}

/** Adds a range that begins after all others, or goes on with the last one. */
function push(out: number[], lo: number, hi: number): void {
  if (out.length > 0 && lo <= (out[out.length - 1] as number) + 1) out[out.length - 1] = Math.max(out[out.length - 1] as number, hi)
  else out.push(lo, hi)
}

/** A Unicode category or script by JavaScript's own table, or undefined when there is none of that name. */
function property(name: string): Named['ranges'] | undefined {
  properties ??= new Map([...SCRIPTS.split(' ').map((s) => [plainName(s), `Script=${s}`] as const), ...CATEGORIES.split(' ').map((s) => [plainName(s), s] as const)])
  // A name outside ASCII is none, also where small letters would make it one.
  const known = /^[ -~]*$/.test(name) ? properties.get(plainName(name)) : undefined
  if (known === undefined) return undefined
  let re: RegExp
  try {
    re = new RegExp(`\\p{${known}}+`, 'gu')
  } catch {
    // A script that is newer than the Unicode tables of the runtime.
    return undefined
  }
  return () => {
    let ranges = scanned.get(known)
    if (!ranges) scanned.set(known, (ranges = scan(re)))
    return ranges
  }
}

/** Characters that are the same under `(?i)` and are not just a small letter and its capital. */
const ALIKE = 'Kk\u212a Ss\u017f \u00b5\u039c\u03bc \u00c5\u00e5\u212b \u00df\u1e9e \u01c4\u01c5\u01c6 \u01c7\u01c8\u01c9 \u01ca\u01cb\u01cc \u01f1\u01f2\u01f3 \u0345\u0399\u03b9\u1fbe \u0390\u1fd3 \u0392\u03b2\u03d0 \u0395\u03b5\u03f5 \u0398\u03b8\u03d1\u03f4 \u039a\u03ba\u03f0 \u03a0\u03c0\u03d6 \u03a1\u03c1\u03f1 \u03a3\u03c2\u03c3 \u03a6\u03c6\u03d5 \u03a9\u03c9\u2126 \u03b0\u1fe3 \u0412\u0432\u1c80 \u0414\u0434\u1c81 \u041e\u043e\u1c82 \u0421\u0441\u1c83 \u0422\u0442\u1c84\u1c85 \u042a\u044a\u1c86 \u0462\u0463\u1c87 \u1c88\ua64a\ua64b \u1e60\u1e61\u1e9b \u1f80\u1f88 \u1f81\u1f89 \u1f82\u1f8a \u1f83\u1f8b \u1f84\u1f8c \u1f85\u1f8d \u1f86\u1f8e \u1f87\u1f8f \u1f90\u1f98 \u1f91\u1f99 \u1f92\u1f9a \u1f93\u1f9b \u1f94\u1f9c \u1f95\u1f9d \u1f96\u1f9e \u1f97\u1f9f \u1fa0\u1fa8 \u1fa1\u1fa9 \u1fa2\u1faa \u1fa3\u1fab \u1fa4\u1fac \u1fa5\u1fad \u1fa6\u1fae \u1fa7\u1faf \u1fb3\u1fbc \u1fc3\u1fcc \u1ff3\u1ffc \ufb05\ufb06'.split(' ')
/** Characters JavaScript has another letter for, and `(?i)` has not. */
const ALONE = '\u0131'
let alike: Map<number, number[]> | null = null
/** All characters that `(?i)` has another one for. */
let cased: number[] | null = null

/** The characters that are the same as `c` under `(?i)`, `c` among them. */
function folded(c: number): number[] {
  if (!alike) {
    alike = new Map([...ALONE].map((x) => [x.codePointAt(0) as number, [x.codePointAt(0) as number]]))
    for (const set of ALIKE) for (const x of set) alike.set(x.codePointAt(0) as number, [...set].map((y) => y.codePointAt(0) as number))
  }
  const known = alike.get(c)
  if (known) return known
  const text = String.fromCodePoint(c)
  const out = [c]
  for (const other of [text.toLowerCase(), text.toUpperCase()]) {
    const o = other.codePointAt(0) as number
    if (o !== c && other.length === (o > 0xffff ? 2 : 1)) out.push(o)
  }
  return out
}

function inRanges(ranges: ArrayLike<number>, c: number): boolean {
  let [lo, hi] = [0, ranges.length >> 1]
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((ranges[2 * mid + 1] as number) < c) lo = mid + 1
    else hi = mid
  }
  return 2 * lo < ranges.length && (ranges[2 * lo] as number) <= c
}

/** In order and apart. */
function merged(pairs: [number, number][]): number[] {
  const out: number[] = []
  for (const [lo, hi] of pairs.sort((a, b) => a[0] - b[0])) push(out, lo, hi)
  return out
}

const pairsOf = (ranges: ArrayLike<number>): [number, number][] => Array.from({ length: ranges.length >> 1 }, (_, i) => [ranges[2 * i] as number, ranges[2 * i + 1] as number])

function without(ranges: ArrayLike<number>): number[] {
  const out: number[] = []
  let next = 0
  for (let i = 0; i < ranges.length; i += 2) {
    if ((ranges[i] as number) > next) out.push(next, (ranges[i] as number) - 1)
    next = (ranges[i + 1] as number) + 1
  }
  if (next <= LAST) out.push(next, LAST)
  return out
}

/** With everything that is the same under `(?i)`. */
function foldedRanges(ranges: ArrayLike<number>, making: Making): ArrayLike<number> {
  let size = 0
  for (let i = 0; i < ranges.length; i += 2) size += (ranges[i + 1] as number) - (ranges[i] as number) + 1
  if (!cased && size > 1000) {
    const all = scan(/[\p{Changes_When_Casemapped}\p{Changes_When_Casefolded}]+/gu)
    cased = []
    for (const [lo, hi] of pairsOf(all)) for (let c = lo; c <= hi; c++) cased.push(c)
  }
  const more: [number, number][] = []
  const look = (c: number) => {
    for (const x of folded(c)) if (x !== c) more.push([x, x])
  }
  if (size > 1000) {
    making.looks += 10 * (cased as number[]).length
    for (const c of cased as number[]) if (inRanges(ranges, c)) look(c)
  } else {
    making.looks += 20 * size
    for (const [lo, hi] of pairsOf(ranges)) for (let c = lo; c <= hi; c++) look(c)
  }
  return more.length === 0 ? ranges : merged([...pairsOf(ranges), ...more])
}

/** The characters of a class. */
function rangesOf(k: Class, making: Making): ArrayLike<number> {
  const fold = (r: ArrayLike<number>): ArrayLike<number> => (k.fold ? foldedRanges(r, making) : r)
  const parts = [k.ranges.length > 0 ? fold(k.ranges) : [], ...k.named.map((n) => (n.not ? without(fold(n.ranges())) : fold(n.ranges())))]
  for (const r of parts) making.looks += 3 * r.length
  const own = parts.length === 1 ? (parts[0] as ArrayLike<number>) : merged(parts.flatMap(pairsOf))
  return k.not ? without(own) : own
}

/** Whether a character is of a class; `same` are those that are the same under `(?i)`. */
function inClass(k: Class, c: number, same: number[]): boolean {
  const has = (r: ArrayLike<number>): boolean => (k.fold ? same.some((x) => inRanges(r, x)) : inRanges(r, c))
  return (has(k.ranges) || k.named.some((n) => has(n.ranges()) !== n.not)) !== k.not
}

const makeClass = (ranges: [number, number][], named: Named[], not: boolean, fold: boolean): Class => ({ ranges: merged(ranges), named: [...new Map(named.map((n) => [`${n.not}${n.name}`, n])).values()], not, fold })

/** Two classes with one text are the same. */
const classText = (k: Class): string => `${k.not}${k.fold}${k.ranges.join()};${k.named.map((n) => `${n.not}${n.name}`).join()}`

// ───────────────────────────── the expression ─────────────────────────────

/** Where an assertion holds: `^` `$` with and without the flag `m`, `\b`, `\B`. */
type Place = 'begin' | 'end' | 'line-begin' | 'line-end' | 'word' | 'not-word'

/** `size`: its states. `deep`: the product of the counted repetitions inside one another. */
type Node = { size: number; deep: number } & (
  /** `fold`: under `(?i)`; `code` is then the first of those that are the same. */
  | { kind: 'char'; code: number; fold: boolean }
  | { kind: 'class'; of: Class; atom?: number }
  | { kind: 'at'; place: Place }
  | { kind: 'all' | 'any'; of: Node[] }
  | { kind: 'repeat'; of: Node; min: number; max: number }
)

const sum = (nodes: Node[]): number => nodes.reduce((n, x) => n + x.size, 0)
const deepest = (nodes: Node[]): number => nodes.reduce((n, x) => Math.max(n, x.deep), 1)
/** Without what has no states, so that nobody goes over that again for each repetition. */
function all(nodes: Node[]): Node {
  const of = nodes.filter((n) => n.size > 0)
  if (of.length === 1) return { ...(of[0] as Node), deep: deepest(nodes) }
  return { kind: 'all', of, size: sum(of), deep: deepest(nodes) }
}
const any = (of: Node[]): Node => (of.length === 1 ? (of[0] as Node) : { kind: 'any', of, size: sum(of) + of.length - 1, deep: deepest(of) })

function repeat(of: Node, min: number, max: number): Node {
  const more = max === Infinity ? (min === 0 ? of.size + 1 : 1) : (max - min) * (of.size + 1)
  const times = max === Infinity ? min : max
  if (min === 1 && max === 1) return of
  return { kind: 'repeat', of, min, max, size: min * of.size + more, deep: max === 0 ? 1 : Math.max(1, times) * of.deep }
}

interface Flags {
  i: boolean
  m: boolean
  s: boolean
}

const hexDigits = (s: string): boolean => /^[0-9A-Fa-f]+$/.test(s)
const LETTERS: Record<string, number> = { a: 7, f: 12, n: 10, r: 13, t: 9, v: 11 }
const PLACES: Record<string, Place> = { A: 'begin', z: 'end', b: 'word', B: 'not-word' }

/** Reads an expression. Its characters are Unicode's; half a surrogate pair is U+FFFD, as it is in UTF-8. */
class Parser {
  private at = 0
  private readonly chars: string[]
  /** Set once no `:]` is ahead, so that nobody looks for one again. */
  private noNames = false
  /** The first thing that JavaScript reads as something else, or not at all. */
  goOnly: string | null = null

  constructor(pattern: string) {
    this.chars = Array.from(pattern, (c) => (isLoneSurrogate(c) ? '\ufffd' : c))
  }

  parse(): Node {
    const node = this.alternatives({ i: false, m: false, s: true }, 0)
    if (this.at < this.chars.length) throw new RegexError('there is a ")" without its "("')
    return node
  }

  /** `text`, or what stands from there to here. */
  private differs(text: string | number): void {
    this.goOnly ??= typeof text === 'string' ? text : this.chars.slice(text, this.at).join('')
  }

  private looking(text: string): boolean {
    for (let i = 0; i < text.length; i++) if (this.chars[this.at + i] !== text[i]) return false
    return true
  }

  private take(text: string): boolean {
    if (!this.looking(text)) return false
    this.at += text.length
    return true
  }

  /** What stands from `from` to here, for a message. */
  private since(from: number): string {
    const text = this.chars.slice(from, this.at).join('')
    return JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text)
  }

  /** What is between here and the next `end`, which is taken too; null when there is none. */
  private until(end: string): string | null {
    const close = this.chars.indexOf(end, this.at)
    if (close < 0) return null
    const text = this.chars.slice(this.at, close).join('')
    this.at = close + 1
    return text
  }

  /** Up to the end of the group or of the expression. Flags set inside hold until there. */
  private alternatives(flags: Flags, depth: number): Node {
    if (depth > MAX_DEPTH) throw new RegexError(`groups are nested more than ${MAX_DEPTH} deep`)
    const own = { ...flags }
    const out: Node[] = []
    do out.push(this.sequence(own, depth))
    while (this.take('|'))
    return any(out)
  }

  private sequence(flags: Flags, depth: number): Node {
    const out: Node[] = []
    /** The repetition just read, which cannot be repeated again. */
    let repeated = ''
    while (this.at < this.chars.length && !this.looking('|') && !this.looking(')')) {
      const from = this.at
      const times = this.repetition()
      if (times) {
        const last = out.pop()
        if (repeated !== '') throw new RegexError(`${JSON.stringify(repeated + this.chars.slice(from, this.at).join(''))} repeats a repetition; put the inner one in "(?:…)"`)
        if (!last) throw new RegexError(`there is nothing before ${this.since(from)} to repeat`)
        const node = repeat(last, times.min, times.max)
        if (node.deep > MAX_REPEAT && times.counted) throw new RegexError(`${this.since(from)} makes more than ${MAX_REPEAT} repetitions`)
        out.push(node)
        repeated = this.chars.slice(from, this.at).join('')
        continue
      }
      repeated = ''
      const node = this.take('(') ? this.group(flags, depth) : this.single(flags)
      if (Array.isArray(node)) for (const n of node) out.push(n)
      else if (node) out.push(node)
    }
    return all(out)
  }

  /** `*`, `+`, `?`, `{2}`, `{2,}`, `{2,5}`, each also with a `?` after it, which makes no difference to whether the whole matches. */
  private repetition(): { min: number; max: number; counted: boolean } | null {
    const from = this.at
    let out: { min: number; max: number; counted: boolean } | null = null
    if (this.take('*')) out = { min: 0, max: Infinity, counted: false }
    else if (this.take('+')) out = { min: 1, max: Infinity, counted: false }
    else if (this.take('?')) out = { min: 0, max: 1, counted: false }
    else if (this.take('{')) {
      const min = this.number()
      let max = min
      if (min !== null && this.take(',')) max = this.looking('}') ? Infinity : this.number()
      if (min === null || max === null || !this.take('}')) {
        // Not a repetition: the "{" stands for itself.
        this.at = from
        return null
      }
      if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) throw new RegexError(`${this.since(from)} is more than ${MAX_REPEAT} repetitions`)
      if (min > max) throw new RegexError(`${this.since(from)} ends before it begins`)
      out = { min, max, counted: min > 1 || (max > 1 && max !== Infinity) }
    }
    if (out) this.take('?')
    return out
  }

  /** A decimal number without a leading zero, or null. */
  private number(): number | null {
    let digits = ''
    while (/^[0-9]$/.test(this.chars[this.at + digits.length] ?? '')) digits += this.chars[this.at + digits.length]
    if (digits === '' || (digits.length > 1 && digits.startsWith('0'))) return null
    this.at += digits.length
    return Number(digits)
  }

  /** After a "(". Null for `(?i)`, which only changes `flags`. */
  private group(flags: Flags, depth: number): Node | null {
    const from = this.at - 1
    let inner = flags
    if (this.take('?')) {
      if (this.looking('=') || this.looking('!') || this.looking('<=') || this.looking('<!')) throw new RegexError(`look-around ("${this.take('<') ? '(?<' : '(?'}${this.chars[this.at]}") is not supported, as in Prometheus`)
      if (this.take('P<') || this.take('<')) {
        const name = this.until('>')
        if (this.chars[from + 2] === 'P') this.differs(from)
        if (name === null || !/^[A-Za-z0-9_]+$/.test(name)) throw new RegexError(`${this.since(from)} is not a group with a name; write "(?P<name>…)"`)
      } else {
        const set = this.flags(from)
        // `(?:` is what JavaScript has too.
        if (this.at > from + 2) this.differs(`${this.chars.slice(from, this.at).join('')}${this.chars[this.at]}`)
        if (this.take(')')) {
          Object.assign(flags, set(flags))
          return null
        }
        this.at++
        inner = set(flags)
      }
    }
    const node = this.alternatives(inner, depth + 1)
    if (!this.take(')')) throw new RegexError('there is a "(" without its ")"')
    return node
  }

  /** The flags of `(?i-s)` and `(?i-s:…)`, up to the `)` or `:`. */
  private flags(from: number): (f: Flags) => Flags {
    const set: Partial<Flags> = {}
    let [on, seen] = [true, false]
    for (; ; this.at++) {
      const c = this.chars[this.at]
      if (c === 'i' || c === 'm' || c === 's') set[c] = on
      // `U` swaps which repetitions are greedy: no difference to whether the whole matches.
      else if (c === '-' && on) [on, seen] = [false, false]
      else if ((c === ')' || c === ':') && (on || seen)) return (f) => ({ ...f, ...set })
      else if (c !== 'U') {
        if (c !== undefined) this.at++
        throw new RegexError(c === undefined ? 'there is a "(" without its ")"' : `${this.since(from)} is not supported; after "(?" come the flags i, m, s and U, "P<name>" or ":"`)
      }
      if (c !== '-') seen = true
    }
  }

  private char(code: number, flags: Flags): Node {
    const same = flags.i ? folded(code) : [code]
    return { kind: 'char', code: Math.min(...same), fold: same.length > 1, size: 1, deep: 1 }
  }

  private place(place: Place): Node {
    return { kind: 'at', place, size: 1, deep: 1 }
  }

  /** One character, class or assertion, or the characters between `\Q` and `\E`. */
  private single(flags: Flags): Node | Node[] {
    const c = this.chars[this.at] as string
    if (c === '[') return { kind: 'class', of: this.charClass(flags), size: 1, deep: 1 }
    if (c === '\\') {
      const next = this.chars[this.at + 1] ?? ''
      if (this.take('\\Q')) {
        this.differs('\\Q')
        const out: Node[] = []
        while (!this.take('\\E')) {
          // Without its end it would take in what stands after the expression.
          if (this.at >= this.chars.length) throw new RegexError('there is a "\\Q" without its "\\E"')
          out.push(this.char((this.chars[this.at++] as string).codePointAt(0) as number, flags))
        }
        return out
      }
      if (Object.hasOwn(PLACES, next)) {
        this.at += 2
        if (next === 'A' || next === 'z') this.differs(`\\${next}`)
        return this.place(PLACES[next] as Place)
      }
      const named = this.named()
      if (named) return { kind: 'class', of: makeClass([], [named], false, flags.i), size: 1, deep: 1 }
      return this.char(this.escape(), flags)
    }
    this.at++
    if (c === '^') return this.place(flags.m ? 'line-begin' : 'begin')
    if (c === '$') return this.place(flags.m ? 'line-end' : 'end')
    if (c === '.') return { kind: 'class', of: makeClass(flags.s ? [[0, LAST]] : [[0, 9], [11, LAST]], [], false, false), size: 1, deep: 1 }
    return this.char(c.codePointAt(0) as number, flags)
  }

  /** `\d`, `\pL`, `\p{^Greek}` and the like, or null when no such thing stands here. */
  private named(): Named | null {
    const [from, letter] = [this.at, this.chars[this.at + 1] ?? '']
    if (Object.hasOwn(PERL, letter.toLowerCase())) {
      this.at += 2
      return { name: letter.toLowerCase(), ranges: () => PERL[letter.toLowerCase()] as number[], not: letter !== letter.toLowerCase() }
    }
    if (letter !== 'p' && letter !== 'P') return null
    this.at += 2
    let name: string | null = this.chars[this.at++] ?? ''
    if (name === '{') name = this.until('}')
    const not = name?.startsWith('^') ?? false
    const ranges = name === null ? undefined : property(not ? name.slice(1) : name)
    this.differs(from)
    if (!ranges) throw new RegexError(`${this.since(from)} is no Unicode category or script that is known here; write e.g. "\\pL" or "\\p{Greek}"`)
    return { name: `p${plainName(not ? (name as string).slice(1) : (name as string))}`, ranges, not: not !== (letter === 'P') }
  }

  /** The character an escape stands for. */
  private escape(): number {
    const from = this.at++
    const c = this.chars[this.at++]
    if (c === undefined) throw new RegexError('there is nothing after the "\\" at the end')
    const code = c.charCodeAt(0)
    if (code < 128 && !isWord(code)) return code
    if (c === '_') return code
    if (c === 'a') this.differs('\\a')
    if (Object.hasOwn(LETTERS, c)) return LETTERS[c] as number
    const octal = (x: string | undefined): boolean => x !== undefined && /^[0-7]$/.test(x)
    // A digit on its own would be a backreference.
    if (c === '0' || (octal(c) && octal(this.chars[this.at]))) {
      let digits = c
      while (digits.length < 3 && octal(this.chars[this.at])) digits += this.chars[this.at++]
      if (Number.parseInt(digits, 8) > 255) this.differs(from)
      return Number.parseInt(digits, 8)
    }
    if (/^[0-9]$/.test(c)) throw new RegexError(`a backreference (${this.since(from)}) is not supported, as in Prometheus`)
    if (c === 'x') {
      const digits = this.take('{') ? this.until('}') : this.chars.slice(this.at, (this.at += 2)).join('')
      if (this.chars[from + 2] === '{') this.differs(from)
      if (digits !== null && hexDigits(digits) && (digits.length === 2 || this.chars[this.at - 1] === '}')) {
        const value = Number.parseInt(digits, 16)
        if (value <= LAST) return value >= 0xd800 && value <= 0xdfff ? 0xfffd : value
      }
      throw new RegexError(`${this.since(from)} is not a character; write "\\x41" or "\\x{1F600}"`)
    }
    throw new RegexError(`${this.since(from)} is not an escape that is known here; a backslash stands before a sign, not before this`)
  }

  private charClass(flags: Flags): Class {
    const from = this.at++
    const not = this.take('^')
    const [ranges, named]: [[number, number][], Named[]] = [[], []]
    if (this.looking(']')) this.differs(not ? '[^]' : '[]')
    for (let first = true; first || !this.looking(']'); first = false) {
      if (this.at >= this.chars.length) throw new RegexError(`there is a "[" without its "]"`)
      if (!this.noNames && this.looking('[:')) {
        let close = this.at + 2
        while (close < this.chars.length && !(this.chars[close] === ':' && this.chars[close + 1] === ']')) close++
        if (close < this.chars.length) {
          const start = this.at
          const text = this.chars.slice(this.at + 2, close).join('')
          this.at = close + 2
          const name = text.replace(/^\^/, '')
          if (!Object.hasOwn(POSIX, name)) throw new RegexError(`${this.since(start)} is no class that is known here; there are ${Object.keys(POSIX).join(', ')}`)
          named.push({ name: `:${name}`, ranges: () => POSIX[name] as number[], not: name !== text })
          this.differs(start)
          continue
        }
        this.noNames = true
      }
      const set = this.looking('\\') ? this.named() : null
      if (set) {
        named.push(set)
        continue
      }
      const start = this.at
      const lo = this.classChar(from)
      let hi = lo
      if (this.looking('-') && this.chars[this.at + 1] !== ']' && this.at + 1 < this.chars.length) {
        this.at++
        hi = this.classChar(from)
        if (hi < lo) throw new RegexError(`the range ${this.since(start)} ends before it begins`)
      }
      ranges.push([lo, hi])
    }
    this.at++
    return makeClass(ranges, named, not, flags.i)
  }

  private classChar(from: number): number {
    if (this.at >= this.chars.length) throw new RegexError(`there is a "[" without its "]" (${this.since(from)})`)
    if (this.looking('\\')) return this.escape()
    return (this.chars[this.at++] as string).codePointAt(0) as number
  }
}

const isLoneSurrogate = (c: string): boolean => c.length === 1 && c >= '\ud800' && c <= '\udfff'

// ───────────────────────────── states ─────────────────────────────

/** What a state does: takes one character, goes on two ways, goes on only at a place, or is the end. */
const [TAKE, SPLIT, AT, DONE] = [0, 1, 2, 3] as const

/** What stands beside a place, as far as an assertion asks. */
const [EDGE, NEWLINE, WORD, OTHER] = [0, 1, 2, 3] as const
const PLACE_NUMBERS: Place[] = ['begin', 'end', 'line-begin', 'line-end', 'word', 'not-word']

/** What a closure is made with; nothing in it outlives one. `seen` has the number of the closure that looked at a state last. */
const seen = new Uint32Array(MAX_REGEX_STATES + 1)
const open = new Int32Array(2 * MAX_REGEX_STATES + 3)
let closures = 0

/** The list of states of an expression. */
class States {
  /** What each does (`op`), with what (`arg`: the number of its characters in `atoms`, the place, or the first way), and where it goes on. */
  readonly op: Uint8Array
  readonly arg: Uint16Array
  readonly to: Uint16Array
  readonly start: number
  /** The characters that states take, each by what tells it from the others. */
  readonly atoms: Class[] = []
  private readonly numbers = new Map<string, number>()
  /** Whether what stands beside a place matters. */
  places = false
  private made = 0
  /** Of the last closure: how many states it looked at, how many of them take a character, and whether the end is among them. */
  looks = 0
  count = 0
  done = false

  constructor(node: Node) {
    const n = node.size + 1
    ;[this.op, this.arg, this.to] = [new Uint8Array(n), new Uint16Array(n), new Uint16Array(n)]
    this.start = this.add(node, this.state(DONE, 0, 0))
    this.numbers.clear()
  }

  private state(op: number, arg: number, to: number): number {
    this.op[this.made] = op
    this.arg[this.made] = arg
    this.to[this.made] = to
    return this.made++
  }

  private atom(of: Class): number {
    const text = classText(of)
    let n = this.numbers.get(text)
    if (n === undefined) this.numbers.set(text, (n = this.atoms.push(of) - 1))
    return n
  }

  /** The states of `node`, which go on to `next`; where they begin. */
  private add(node: Node, next: number): number {
    switch (node.kind) {
      case 'char':
        return this.state(TAKE, this.atom({ ranges: [node.code, node.code], named: [], not: false, fold: node.fold }), next)
      case 'class':
        return this.state(TAKE, (node.atom ??= this.atom(node.of)), next)
      case 'at':
        this.places = true
        return this.state(AT, PLACE_NUMBERS.indexOf(node.place), next)
      case 'all':
        return node.of.reduceRight((to, x) => this.add(x, to), next)
      case 'any': {
        const ways = node.of.map((x) => this.add(x, next))
        return ways.reduceRight((rest, way) => this.state(SPLIT, way, rest))
      }
      case 'repeat': {
        const { of, min, max } = node
        // Nothing of nothing, however often.
        if (of.size === 0 || max === 0) return next
        let to = next
        if (max === Infinity) {
          const again = this.state(SPLIT, 0, next)
          this.arg[again] = this.add(of, again)
          to = min === 0 ? again : (this.arg[again] as number)
        } else for (let i = min; i < max; i++) to = this.state(SPLIT, this.add(of, to), next)
        for (let i = max === Infinity ? 1 : 0; i < min; i++) to = this.add(of, to)
        return to
      }
    }
  }

  private holds(place: number, before: number, after: number): boolean {
    switch (PLACE_NUMBERS[place] as Place) {
      case 'begin':
        return before === EDGE
      case 'end':
        return after === EDGE
      case 'line-begin':
        return before === EDGE || before === NEWLINE
      case 'line-end':
        return after === EDGE || after === NEWLINE
      case 'word':
        return (before === WORD) !== (after === WORD)
      case 'not-word':
        return (before === WORD) === (after === WORD)
    }
  }

  /**
   * Goes from some states to all that are reached without a character, where `before` and `after` stand
   * beside the place, and puts those that take a character into `found`. Each is looked at once, however
   * many ways lead to it.
   */
  closure(states: ArrayLike<number>, begin: number, end: number, before: number, after: number, found: Int32Array): void {
    const { op, arg, to } = this
    if (++closures > 0xffffffff) {
      closures = 1
      seen.fill(0)
    }
    const now = closures
    let [looks, count] = [0, 0]
    this.done = false
    for (let i = begin; i < end; i++) {
      let top = 0
      open[top++] = states[i] as number
      while (top > 0) {
        const s = open[--top] as number
        if (seen[s] === now) continue
        seen[s] = now
        looks++
        const what = op[s]
        if (what === TAKE) found[count++] = s
        else if (what === SPLIT) {
          open[top++] = to[s] as number
          open[top++] = arg[s] as number
        } else if (what === DONE) this.done = true
        else if (this.holds(arg[s] as number, before, after)) open[top++] = to[s] as number
      }
    }
    ;[this.looks, this.count] = [looks, count]
  }

  /** The states from which every rest of a text is taken, whatever stands before it: a loop over all characters that the end follows. `full`: the atoms that have all. */
  certain(full: boolean[]): boolean[] {
    const { op, arg, to } = this
    const [ends, sure] = [new Array<boolean>(op.length).fill(false), new Array<boolean>(op.length).fill(false)]
    // Most states are made after those they go on to. What a few passes do not find only costs room.
    for (let pass = 0; pass < 3; pass++) {
      for (let s = 0; s < op.length; s++) {
        const [a, b] = [arg[s] as number, to[s] as number]
        if (op[s] === DONE) ends[s] = true
        else if (op[s] === SPLIT) {
          ends[s] = (ends[a] as boolean) || (ends[b] as boolean)
          sure[s] = (sure[a] as boolean) || (sure[b] as boolean) || ((ends[b] as boolean) && op[a] === TAKE && to[a] === s && (full[arg[a] as number] as boolean))
        }
      }
    }
    return sure
  }
}

function read(pattern: string): { node: Node; goOnly: string | null } {
  if (pattern.length > MAX_REGEX_LENGTH) throw new RegexError(`it is longer than ${MAX_REGEX_LENGTH} characters`)
  const parser = new Parser(pattern)
  const node = parser.parse()
  if (node.size + 1 > MAX_REGEX_STATES) throw new NoRoomError(`it has ${node.size + 1} states with its repetitions written out; the limit is ${MAX_REGEX_STATES}. Use smaller counts, or "*" or "+"`)
  return { node, goOnly: parser.goOnly }
}

// ───────────────────────────── kinds of character ─────────────────────────────

/** The kind of each character: a table for ASCII, and for the others pages that are shared where they are equal. */
interface Kinds {
  count: number
  near: Uint16Array
  /** Of all characters past ASCII when they are one kind; else -1. */
  far: number
  /** `top[c >> 12]` is a block, `blocks[16 * block + …]` a page, `pages[256 * page + …]` a kind. */
  top: Uint16Array
  blocks: Uint16Array
  pages: Uint8Array | Uint16Array
  /** For each atom the kinds it has. */
  has: Uint16Array[]
  /** What each kind is beside a place. */
  place: Uint8Array
}

/** Divides all characters by what the atoms have: two are of one kind when every atom has both or neither. Null when that is too much work. */
function kindsOf(nfa: States, making: Making, maxLooks: number): Kinds | null {
  const sets: ArrayLike<number>[] = []
  for (const k of nfa.atoms) {
    if (making.looks > maxLooks) return null
    sets.push(rangesOf(k, making))
  }
  // What stands beside a place tells characters apart too.
  if (nfa.places) sets.push([10, 10], WORDS)
  const ends: number[] = [0, 128]
  for (const r of sets) for (let i = 0; i < r.length; i += 2) ends.push(r[i] as number, (r[i + 1] as number) + 1)
  making.looks += 10 * ends.length
  if (making.looks > maxLooks) return null
  /** Where a range begins that no atom divides; the last one is past the end. */
  const cuts = Int32Array.from(new Set([...ends, LAST + 1])).sort()
  const at = (c: number): number => {
    let [lo, hi] = [0, cuts.length - 1]
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((cuts[mid] as number) < c) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const own = new Int32Array(cuts.length - 1)
  const spans = sets.map((r) => Array.from({ length: r.length >> 1 }, (_, i) => [at(r[2 * i] as number), at((r[2 * i + 1] as number) + 1)] as const))
  let made = 1
  for (const spansOf of spans) {
    if (making.looks > maxLooks) return null
    const parts = new Map<number, number>()
    for (const [a, b] of spansOf) {
      making.looks += b - a + 4
      for (let i = a; i < b; i++) {
        let part = parts.get(own[i] as number)
        if (part === undefined) parts.set(own[i] as number, (part = made++))
        own[i] = part
      }
    }
  }
  // Numbered anew, without those that nobody has any more.
  const numbers = new Map<number, number>()
  for (let i = 0; i < own.length; i++) {
    let n = numbers.get(own[i] as number)
    if (n === undefined) numbers.set(own[i] as number, (n = numbers.size))
    own[i] = n
  }
  const has = spans.map((spansOf) => {
    const some = new Set<number>()
    for (const [a, b] of spansOf) for (let i = a; i < b; i++) some.add(own[i] as number)
    return Uint16Array.from(some)
  })
  const place = new Uint8Array(numbers.size).fill(OTHER)
  if (nfa.places) {
    for (const k of has.pop() as Uint16Array) place[k] = WORD
    for (const k of has.pop() as Uint16Array) place[k] = NEWLINE
  }
  const near = new Uint16Array(128)
  let i = 0
  for (let c = 0; c < 128; c++) {
    if ((cuts[i + 1] as number) <= c) i++
    near[c] = own[i] as number
  }
  const first = at(128)
  const kinds = { count: numbers.size, near, has, place, far: own[first] as number, top: new Uint16Array(0), blocks: new Uint16Array(0), pages: new Uint16Array(0) }
  if (own.subarray(first).every((k) => k === kinds.far)) return kinds
  // Pages of equal content are one, and so are blocks.
  const numbered = (size: number) => {
    const [known, all]: [Map<string, number>, number[]] = [new Map(), []]
    return {
      all,
      of: (part: ArrayLike<number>, same: boolean): number => {
        making.looks += same ? 1 : size
        const key = same ? String(part[0]) : Array.prototype.join.call(part, ' ')
        let n = known.get(key)
        if (n === undefined) {
          known.set(key, (n = known.size))
          for (let j = 0; j < size; j++) all.push(part[j] as number)
        }
        return n
      },
    }
  }
  const [pages, blocks, top] = [numbered(256), numbered(16), new Uint16Array((LAST + 1) >> 12)]
  const [page, block] = [new Uint16Array(256), new Uint16Array(16)]
  i = 0
  /** Whether the characters up to `end` are of the range at `i`. */
  const whole = (begin: number, end: number): boolean => {
    while ((cuts[i + 1] as number) <= begin) i++
    return (cuts[i + 1] as number) >= end
  }
  for (let b = 0; b < top.length; b++) {
    if (making.looks > maxLooks) return null
    const same = whole(b << 12, (b + 1) << 12)
    for (let p = 0; p < (same ? 1 : 16); p++) {
      const begin = (b << 12) + (p << 8)
      const even = whole(begin, begin + 256)
      for (let j = 0; j < (even ? 1 : 256); j++) {
        while ((cuts[i + 1] as number) <= begin + j) i++
        page[j] = own[i] as number
      }
      if (even) page.fill(page[0] as number)
      block[p] = pages.of(page, even)
    }
    if (same) block.fill(block[0] as number)
    top[b] = blocks.of(block, same)
  }
  return { ...kinds, far: -1, top, blocks: Uint16Array.from(blocks.all), pages: numbers.size > 256 ? Uint16Array.from(pages.all) : Uint8Array.from(pages.all) }
}

// ───────────────────────────── the match ─────────────────────────────

/** In the table of sets: no state is left, and everything that follows is taken. The others are numbered from `FIRST`. */
const [NOWHERE, ANYTHING, FIRST] = [0, 1, 2] as const
/** Bytes for an array or an entry of a map, beside what is in it. */
const OBJECT = 100

/**
 * The table of what follows each set for each kind, of which most is the same for most sets. `usual` has
 * that, by kind. What differs stands in `cells`, where the rows of all sets lie over one another: that of
 * a set begins at `base[set]`, and a cell has the number of its set in the upper half and what follows in
 * the lower one.
 */
interface Packed {
  usual: Uint16Array
  base: Uint16Array | Uint32Array
  cells: Uint32Array
}

function pack(table: Uint16Array, sets: number, count: number): Packed {
  const usual = new Uint16Array(count)
  const times = new Uint32Array(sets)
  for (let k = 0; k < count; k++) {
    times.fill(0)
    let most = NOWHERE as number
    for (let s: number = FIRST; s < sets; s++) {
      const to = table[s * count + k] as number
      if (++(times[to] as number) > (times[most] as number)) most = to
    }
    usual[k] = most
  }
  const base = new Uint32Array(sets)
  let cells = new Uint32Array(2 * count)
  /** Before `free` nothing is tried; `end` is behind the last cell that is taken, as far as a row can reach. */
  let [free, end] = [0, 0]
  for (let s: number = FIRST; s < sets; s++) {
    const own: number[] = []
    for (let k = 0; k < count; k++) if (table[s * count + k] !== usual[k]) own.push(k)
    if (own.length === 0) continue
    const first = own[0] as number
    while (cells[free] !== 0) free++
    let at = Math.max(free, first) - first
    for (let tries = 1; own.some((k) => (cells[at + k] as number) !== 0); tries++) {
      at++
      // Holes that hardly anything fits in are left behind, so that nobody tries them again.
      if (tries % 32 === 0) free = Math.max(free, at + first - 16)
    }
    base[s] = at
    end = Math.max(end, at + count)
    if (2 * end > cells.length) {
      const more = new Uint32Array(4 * end)
      more.set(cells)
      cells = more
    }
    // No set has the number 0, so a cell that is taken is never 0.
    for (const k of own) cells[at + k] = ((s << 16) | (table[s * count + k] as number)) >>> 0
  }
  return { usual, base: end > 0xffff ? base : Uint16Array.from(base), cells: cells.slice(0, Math.max(end, count)) }
}

/** Puts numbers in order and each once. Most lists are short, or nearly in order as they come. */
function order(list: number[]): void {
  if (list.length > 64) list.sort((a, b) => a - b)
  let n = 0
  for (let i = 0; i < list.length; i++) {
    const x = list[i] as number
    let at = n
    while (at > 0 && (list[at - 1] as number) > x) at--
    if (at > 0 && list[at - 1] === x) continue
    for (let j = n++; j > at; j--) list[j] = list[j - 1] as number
    list[at] = x
  }
  list.length = n
}

/** An expression as the table of all sets of states that a text can lead to. */
class Table implements Regex {
  readonly by = 'table'
  readonly weight = 1
  private readonly near: Uint16Array
  private readonly far: number
  private readonly top: Uint16Array
  private readonly blocks: Uint16Array
  private readonly pages: Uint8Array | Uint16Array

  private constructor(
    kinds: Kinds,
    private readonly packed: Packed,
    /** Whether the text may end there. */
    private readonly ends: Uint8Array,
    private readonly start: number,
    readonly bytes: number,
  ) {
    ;[this.near, this.far, this.top, this.blocks, this.pages] = [kinds.near, kinds.far, kinds.top, kinds.blocks, kinds.pages]
  }

  /** Null when it would be too large, or too much work. */
  static make(nfa: States, making: Making): Table | null {
    const maxLooks = MAX_TABLE_LOOKS
    const kinds = kindsOf(nfa, making, maxLooks)
    if (!kinds) return null
    const { count, has, place } = kinds
    const full = has.map((k) => k.length === count)
    const sure = nfa.certain(full)
    /** The sets: the states of `s` are in `states` from `from[s]` to `from[s + 1]`, in order; `before[s]` stands before the next character. */
    let states = new Uint16Array(256)
    const from = [0, 0, 0]
    const before: number[] = [OTHER, OTHER]
    const ends: number[] = [0, 1]
    /** By a number made of its states; `alike` is the set before with the same number. */
    const byHash = new Map<number, number>()
    const alike = [0, 0]
    let table = new Uint16Array(64 * count)
    table.fill(ANYTHING, ANYTHING * count, FIRST * count)
    /** The number of a set, which is new or not; -1 when there is no room for it. */
    const numberOf = (list: number[], prev: number): number => {
      // In order and each once, since the same states are one set whichever way led to them.
      making.looks += list.length + 3
      order(list)
      let hash = prev
      for (let i = 0; i < list.length; i++) hash = (Math.imul(hash, 31) + (list[i] as number)) | 0
      const first = byHash.get(hash) ?? 0
      for (let s = first; s !== 0; s = alike[s] as number) {
        if (s !== first) making.looks += list.length
        const begin = from[s] as number
        if (before[s] !== prev || (from[s + 1] as number) - begin !== list.length) continue
        let i = 0
        while (i < list.length && states[begin + i] === list[i]) i++
        if (i === list.length) return s
      }
      const s = before.length
      if (s >= 0xffff || (s + 1) * count > MAX_TABLE_ENTRIES) return -1
      const begin = from[s] as number
      if (begin + list.length > states.length) states = grown(states, begin + list.length)
      states.set(list, begin)
      from.push(begin + list.length)
      before.push(prev)
      byHash.set(hash, s)
      alike.push(first)
      if ((s + 1) * count > table.length) table = grown(table, (s + 1) * count)
      return s
    }
    const start = sure[nfa.start] ? ANYTHING : numberOf([nfa.start], EDGE)
    if (start < 0) return null
    const found = new Int32Array(nfa.op.length)
    const next = Array.from({ length: count }, (): number[] => [])
    /** The kinds after which every rest is taken: those with the number of the set. */
    const taken = new Int32Array(count)
    /** What follows whatever comes, and the number of the set that it is alone. */
    const always: number[] = []
    /** What can stand after a place; one for all where nobody asks. */
    const places = nfa.places ? [NEWLINE, WORD, OTHER] : [OTHER]
    for (let s: number = FIRST; s < before.length; s++) {
      const [begin, end, prev] = [from[s] as number, from[s + 1] as number, before[s] as number]
      for (const list of next) list.length = 0
      always.length = 0
      making.looks += count + 10
      let done = false
      for (const after of places) {
        nfa.closure(states, begin, end, prev, after, found)
        making.looks += nfa.looks
        done = nfa.done
        for (let i = 0; i < nfa.count; i++) {
          const state = found[i] as number
          const [kindsOfIt, to] = [has[nfa.arg[state] as number] as Uint16Array, nfa.to[state] as number]
          if (!nfa.places && full[nfa.arg[state] as number]) {
            if (sure[to]) taken.fill(s)
            else always.push(to)
            continue
          }
          making.looks += kindsOfIt.length
          for (let j = 0; j < kindsOfIt.length; j++) {
            const k = kindsOfIt[j] as number
            if (place[k] !== after) continue
            if (sure[to]) taken[k] = s
            else (next[k] as number[]).push(to)
          }
        }
      }
      if (nfa.places) {
        nfa.closure(states, begin, end, prev, EDGE, found)
        making.looks += nfa.looks
        done = nfa.done
      }
      ends.push(done ? 1 : 0)
      if (making.looks > maxLooks) return null
      let alone: number | null = null
      for (let k = 0; k < count; k++) {
        const list = next[k] as number[]
        let to: number = NOWHERE
        if (taken[k] === s) to = ANYTHING
        else if (list.length > 0) {
          for (const x of always) list.push(x)
          making.looks += always.length
          to = numberOf(list, place[k] as number)
        } else if (always.length > 0) to = alone ??= numberOf([...always], place[k] as number)
        if (to < 0) return null
        table[s * count + k] = to
      }
    }
    // A set that leads to itself whatever comes is the end of the way.
    const sets = before.length
    const last = new Uint16Array(sets)
    for (let s = 0; s < sets; s++) {
      last[s] = s
      let k = 0
      while (k < count && table[s * count + k] === s) k++
      if (k === count) last[s] = ends[s] as number
    }
    for (let i = 0; i < sets * count; i++) table[i] = last[table[i] as number] as number
    making.looks += 2 * sets * count
    const packed = pack(table, sets, count)
    const bytes = 12 * OBJECT + sets + [kinds.near, kinds.top, kinds.blocks, kinds.pages, packed.usual, packed.base, packed.cells].reduce((n, a) => n + a.byteLength, 0)
    return new Table(kinds, packed, Uint8Array.from(ends), last[start] as number, bytes)
  }

  match(text: string): boolean {
    const { near, far } = this
    const { usual, base, cells } = this.packed
    let set = this.start
    if (set < FIRST) return set === ANYTHING
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      let kind: number
      if (c < 128) kind = near[c] as number
      else {
        const pair = isPair(text, i)
        kind = far >= 0 ? far : this.past(pair ? (text.codePointAt(i) as number) : whole(c))
        if (pair) i++
      }
      const cell = cells[(base[set] as number) + kind] as number
      set = cell >>> 16 === set ? cell & 0xffff : (usual[kind] as number)
      if (set < FIRST) return set === ANYTHING
    }
    return this.ends[set] === 1
  }

  /** The kind of a character past ASCII. */
  private past(c: number): number {
    const page = this.blocks[((this.top[c >> 12] as number) << 4) + ((c >> 8) & 15)] as number
    return this.pages[(page << 8) + (c & 255)] as number
  }
}

/** Whether a character of two halves stands at `i`. */
const isPair = (text: string, i: number): boolean => (text.charCodeAt(i) & 0xfc00) === 0xd800 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00
/** Half a pair alone is U+FFFD, as it is in UTF-8. */
const whole = (c: number): number => ((c & 0xf800) === 0xd800 ? 0xfffd : c)

function grown(a: Uint16Array, size: number): Uint16Array<ArrayBuffer> {
  const b = new Uint16Array(Math.max(size, 2 * a.length))
  b.set(a)
  return b
}

/** What `Stepping` is at; shared, since only one text is matched at a time. */
const found = new Int32Array(MAX_REGEX_STATES + 1)
const current = new Int32Array(MAX_REGEX_STATES + 1)
/** For each atom: the number of the character that was compared with it last, and twice that plus whether it has it. */
const compared = new Float64Array(MAX_REGEX_STATES + 1)
let characters = 0

/** An expression without a table: it is matched with the set of states that the text led to. */
class Stepping implements Regex {
  readonly by = 'states'
  readonly weight: number
  private readonly fold: boolean

  constructor(private readonly nfa: States) {
    this.fold = nfa.atoms.some((k) => k.fold)
    // A character is compared once with each atom, and with each name in it.
    this.weight = nfa.op.length + nfa.atoms.reduce((n, k) => n + k.named.length, 0) + (this.fold ? 20 : 0)
  }

  match(text: string): boolean {
    const { nfa } = this
    const { atoms, arg, to } = nfa
    let count = 1
    let before: number = EDGE
    current[0] = nfa.start
    for (let i = 0; i < text.length; i++) {
      const pair = isPair(text, i)
      const c = pair ? (text.codePointAt(i) as number) : whole(text.charCodeAt(i))
      if (pair) i++
      const after = !nfa.places ? OTHER : c === 10 ? NEWLINE : isWord(c) ? WORD : OTHER
      nfa.closure(current, 0, count, before, after, found)
      const same = this.fold ? folded(c) : []
      const now = 2 * ++characters
      count = 0
      for (let j = 0; j < nfa.count; j++) {
        const s = found[j] as number
        const a = arg[s] as number
        if ((compared[a] as number) < now) compared[a] = now + (inClass(atoms[a] as Class, c, same) ? 1 : 0)
        if (compared[a] === now + 1) current[count++] = to[s] as number
      }
      if (count === 0) return false
      before = after
    }
    nfa.closure(current, 0, count, before, EDGE, found)
    return nfa.done
  }
}

/** An expression that only names texts. */
class Texts implements Regex {
  readonly by = 'texts'
  readonly weight = 1
  /** Whether one has U+FFFD, which half a pair in the text then is the same as. */
  private readonly halves: boolean

  constructor(private readonly texts: Set<string>) {
    this.halves = [...texts].some((t) => t.includes('\ufffd'))
  }

  match(text: string): boolean {
    return this.texts.has(this.halves ? text.replace(/[\ud800-\udfff]/gu, '\ufffd') : text)
  }
}

/** Without `^` at the beginning and `$` at the end: the whole text is matched anyway. */
function bare(node: Node): Node {
  if (node.kind === 'any') return any(node.of.map(bare))
  if (node.kind !== 'all' && node.kind !== 'at') return node
  let of = node.kind === 'all' ? node.of : [node]
  const whole = of.length
  for (let first = of[0]; first?.kind === 'at' && first.place === 'begin'; first = of[0]) of = of.slice(1)
  for (let last = of.at(-1); last?.kind === 'at' && last.place === 'end'; last = of.at(-1)) of = of.slice(0, -1)
  if (of.length === whole) return node
  return of.length === 1 ? bare(of[0] as Node) : all(of)
}

/** Adds the texts that `node` names to `out`; false when it does something else. */
function textsOf(node: Node, out: Set<string>): boolean {
  if (node.kind === 'any') return node.of.every((n) => textsOf(n, out))
  let text = ''
  for (const n of node.kind === 'all' ? node.of : [node]) {
    if (n.kind !== 'char' || n.fold) return false
    text += String.fromCodePoint(n.code)
  }
  out.add(text)
  return true
}

/** An expression that has been read, and nothing made of it yet. */
export class Expression {
  /** The first thing in it that JavaScript reads as something else, or null. */
  readonly goOnly: string | null
  /** The Unicode categories and scripts in it. To know the characters of one, all there are have to be gone through, once. */
  readonly names: ReadonlySet<string>
  readonly states: number
  /** What matches it without a table: a set when it only names texts, else its states. */
  readonly plain: Regex
  private readonly nfa: States | null = null

  /** Throws a `RegexError` that says what is wrong with it. */
  constructor(pattern: string) {
    const { node: asWritten, goOnly } = read(pattern)
    const node = bare(asWritten)
    this.goOnly = goOnly
    this.states = node.size + 1
    const texts = new Set<string>()
    if (textsOf(node, texts)) {
      this.names = new Set()
      this.plain = new Texts(texts)
      return
    }
    this.nfa = new States(node)
    this.names = new Set(this.nfa.atoms.flatMap((k) => k.named.filter((n) => n.name.startsWith('p')).map((n) => n.name)))
    this.plain = new Stepping(this.nfa)
  }

  /** Makes its table. Null when it needs none or is too large for one. `looks`: what that took, also for nothing; the same each time. */
  table(): { table: (Regex & { bytes: number }) | null; looks: number } {
    const making = { looks: 0 }
    return { table: this.nfa && Table.make(this.nfa, making), looks: making.looks }
  }
}

/** Reads an expression and makes the best of it that there is. */
export function compileRegex(pattern: string): Regex {
  const read = new Expression(pattern)
  return read.table().table ?? read.plain
}

/** Whether the empty text matches, which needs no table. Throws as `Expression` does for one that cannot be read. */
export function matchesEmpty(pattern: string): boolean {
  const nfa = new States(read(pattern).node)
  nfa.closure([nfa.start], 0, 1, EDGE, EDGE, found)
  return nfa.done
}
