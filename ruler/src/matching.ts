import { Expression, RegexError, type Regex } from '../../contracts/regex'
import { labelValue, type Labels } from './util'

/**
 * The regular expressions of matchers, and what asking them may cost.
 *
 * Nothing here depends on what was asked before, or on other alerts. Which expressions of a config get
 * a table follows from the config (`Patterns`), and which labels of an alert the expressions are asked
 * about from that and the alert's labels (`unasked`). So an alert has the same answers each time.
 */

/** As long as the expression of one matcher may be. */
export const MAX_PATTERN_LENGTH = 1024
/** Bytes of the tables of one config, or of all silences. Who comes when they are used up is matched without one. */
export const MAX_TABLES_BYTES = 4 << 20
/** And the looks that making them may take, about a second. */
export const MAX_TABLES_LOOKS = 50_000_000
/** Different Unicode categories and scripts in one config, or in all silences: each has to be looked up once. */
export const MAX_NAMES = 8
/** States of all that have no table, and a quarter of the characters of all expressions: what they take in memory. */
export const MAX_STATES = 200_000
/**
 * What the expressions of a config may cost for one alert, and those of all silences as much again. An
 * expression costs the bytes of the value it is asked about (`bytesOf`), times its weight
 * (contracts/regex.ts): a character past ASCII takes as much more time as it has bytes.
 */
export const MAX_ALERT_COST = 50_000

/** One expression for the values of one label, each matched as a whole. */
export class Pattern {
  regex: Regex | null = null
  /** Why it has no answer for any value; null when nothing is wrong with it. */
  problem: string | null = null
  /** The value it was asked about last. Many matchers ask one expression about one alert. */
  private value: string | null = null
  private answer = false

  constructor(
    readonly name: string,
    readonly text: string,
  ) {}

  /** What a byte of a value costs. */
  get weight(): number {
    return this.regex?.weight ?? 0
  }

  test(value: string): boolean | null {
    if (!this.regex) return null
    if (value !== this.value) {
      this.answer = this.regex.match(value)
      this.value = value
    }
    return this.answer
  }
}

/** One that was read, or why it cannot be. What its table costs is known once one was made: without end when it cannot have one. */
type Read = { expression: Expression; table: (Regex & { bytes: number }) | null; made: { looks: number; bytes: number } | null } | { problem: string }

/** What was read and made before, by its text. That saves work, and changes nothing. */
export class Library {
  private readonly all = new Map<string, Read>()

  read(text: string): Read {
    let known = this.all.get(text)
    if (!known) {
      try {
        if (text.length > MAX_PATTERN_LENGTH) throw new RegexError(`it is longer than ${MAX_PATTERN_LENGTH} characters`)
        known = { expression: new Expression(text), table: null, made: null }
      } catch (e) {
        if (!(e instanceof RegexError)) throw e
        known = { problem: `invalid regex: ${e.message}` }
      }
      this.all.set(text, known)
    }
    return known
  }

  /** Forgets all but these. */
  keep(texts: ReadonlySet<string>): void {
    for (const text of this.all.keys()) if (!texts.has(text)) this.all.delete(text)
  }
}

/** The expressions of one config, or of all silences, in their order: who comes first has the first claim to a table. */
export class Patterns {
  /** What a byte costs in the value of each label that is asked about. */
  readonly weights = new Map<string, number>()
  /** How many expressions ask about it. */
  readonly counts = new Map<string, number>()
  /** There was no room even without a table. From then on nothing is read any more. */
  full = false
  private bytes = 0
  private looks = 0
  private states = 0
  private readonly names = new Set<string>()
  private readonly texts = new Map<string, Pick<Pattern, 'regex' | 'problem'>>()
  private readonly all = new Map<string, Pattern>()

  constructor(
    private readonly tooLarge = 'the regular expressions are too large together',
    private readonly library = new Library(),
  ) {}

  /** The expression of a matcher on the label `name`. */
  pattern(name: string, text: string): Pattern {
    const key = `${name}\n${text}`
    let p = this.all.get(key)
    if (!p) {
      this.all.set(key, (p = new Pattern(name, text)))
      let made = this.texts.get(text)
      if (!made) this.texts.set(text, (made = this.make(text)))
      ;[p.regex, p.problem] = [made.regex, made.problem]
      if (p.regex) {
        this.weights.set(name, (this.weights.get(name) ?? 0) + p.weight)
        this.counts.set(name, (this.counts.get(name) ?? 0) + 1)
      }
    }
    return p
  }

  private make(text: string): Pick<Pattern, 'regex' | 'problem'> {
    const no = (problem: string) => ({ regex: null, problem })
    const left = MAX_STATES - this.states - (text.length >> 2)
    if (this.full || (left < 0 && text.length <= MAX_PATTERN_LENGTH)) {
      this.full = true
      return no(this.tooLarge)
    }
    const read = this.library.read(text)
    if ('problem' in read) return no(read.problem)
    const { expression } = read
    const names = new Set([...this.names, ...expression.names])
    if (names.size > MAX_NAMES) return no(`invalid regex: more than ${MAX_NAMES} different Unicode categories and scripts are used together`)
    let regex = expression.plain
    if (regex.by === 'states' && this.looks < MAX_TABLES_LOOKS) {
      if (!read.table && (!read.made || this.bytes + read.made.bytes <= MAX_TABLES_BYTES)) {
        const { table, looks } = expression.table()
        read.table = table
        read.made = { looks, bytes: table?.bytes ?? Infinity }
      }
      this.looks += (read.made as { looks: number }).looks
      if (read.table && this.bytes + read.table.bytes <= MAX_TABLES_BYTES) {
        this.bytes += read.table.bytes
        regex = read.table
      } else read.table = null
    }
    const states = (regex.by === 'states' ? expression.states : 0) + (text.length >> 2)
    if (this.states + states > MAX_STATES) {
      this.full = true
      return no(this.tooLarge)
    }
    this.states += states
    for (const n of expression.names) this.names.add(n)
    return { regex, problem: null }
  }
}

/** The bytes of a text in UTF-8. */
export function bytesOf(text: string): number {
  let bytes = text.length
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    // Each half of a pair counts two.
    if (c > 0x7f) bytes += c > 0x7ff && (c & 0xf800) !== 0xd800 ? 2 : 1
  }
  return bytes
}

/** No label. */
export const NONE: ReadonlySet<string> = new Set()

/**
 * The labels of an alert whose values no expression is asked about: none, as long as all of it costs no
 * more than `MAX_ALERT_COST`. Else the labels are asked about in the order of what they cost, and then of
 * their names, until that is used up. So one long value costs only the matchers on that label.
 */
export function unasked(labels: Labels, weights: ReadonlyMap<string, number>): ReadonlySet<string> {
  let total = 0
  const costs: { name: string; cost: number }[] = []
  for (const name of Object.keys(labels)) {
    const weight = weights.get(name)
    if (weight === undefined) continue
    const cost = weight * bytesOf(labelValue(labels, name))
    total += cost
    costs.push({ name, cost })
  }
  if (total <= MAX_ALERT_COST) return NONE
  costs.sort((a, b) => a.cost - b.cost || (a.name < b.name ? -1 : 1))
  const out = new Set<string>()
  total = 0
  for (const { name, cost } of costs) if ((total += cost) > MAX_ALERT_COST) out.add(name)
  return out
}
