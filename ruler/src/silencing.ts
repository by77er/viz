import type { SilenceInput } from '../contracts-proposal/rules.v2'
import { compileSilenceMatchers, holdAll, silenceProblem, silenceRoom, type CompiledSilence, type Matcher } from './amconfig'
import { bytesOf, Library, MAX_ALERT_COST, type Pattern, type Patterns } from './matching'
import { labelValue, type Labels } from './util'

/** A silence as it is stored. */
export interface Stored {
  input: SilenceInput
  updatedAt: number
}

/** A silence in its place, with a number that stays. */
interface Placed extends CompiledSilence {
  no: number
  plain: Matcher[]
  asking: Matcher[]
  /** How its expressions are matched: when that changes, so may every answer. */
  by: string
}

/** What is known of one alert. */
interface Entry {
  /** The silences that hold for it, a bit for each number. */
  bits: Uint8Array
  /** All with a smaller number were gone through. */
  upTo: number
  spent: number
  /** The silences that could mute it and whose expressions it was not asked about, a bit for each place; null when there is none. */
  missed: Uint8Array | null
  /** The order of silences that it was asked in. */
  order: number
}

/**
 * Which silences hold for an alert, whenever they begin and end.
 *
 * What their expressions cost for one alert has a bound of its own (`MAX_ALERT_COST`). They are asked in
 * the order in which they were made; the first that does not fit ends it for the expressions of all later
 * ones, and silences with plain matchers still hold. So one that mutes an alert goes on doing so whatever
 * is made later. Those that have ended are asked last, since only what is decided late still needs them.
 *
 * Answers are kept in memory, and a new silence is added to them. That changes none: an alert that was
 * asked about all silences has the same answers in any order, and one that was not is asked anew when the
 * order changes.
 */
export class Silencing {
  /** When the next of them ends, and the order with that. */
  until = Infinity
  private readonly library = new Library()
  private order: Placed[] = []
  private orders = 0
  private byId = new Map<string, Placed>()
  private byNumber: (Placed | undefined)[] = []
  private kept = new WeakMap<Labels, Entry>()

  /** The order and the room there would be for one more silence, which is the last that has not ended. */
  roomWith(silences: ReadonlyMap<string, Stored>, now: number): Patterns {
    const room = silenceRoom(this.library)
    for (const [, s] of inOrder(silences, now)) if (s.input.endsAt > now) compileSilenceMatchers(s.input.matchers, room)
    return room
  }

  /** From now on there are these. */
  use(silences: ReadonlyMap<string, Stored>, now: number): void {
    const room = silenceRoom(this.library)
    const before = this.byId
    if (this.byNumber.length > 2 * silences.size + 1000) {
      this.byNumber = []
      this.kept = new WeakMap()
    }
    const fresh = this.byNumber.length === 0
    this.byId = new Map()
    this.until = Infinity
    let same = true
    this.order = inOrder(silences, now).map(([id, { input }]) => {
      const matchers = compileSilenceMatchers(input.matchers, room)
      const asking = matchers.filter((m) => m.re)
      const by = asking.map((m) => (m.re as Pattern).regex?.by ?? '-').join()
      const old = fresh ? undefined : before.get(id)
      if (old && old.by !== by) same = false
      const s: Placed = { id, matchers, startsAt: input.startsAt, endsAt: input.endsAt, no: old?.no ?? this.byNumber.length, plain: matchers.filter((m) => !m.re), asking, by }
      this.byNumber[s.no] = s
      this.byId.set(id, s)
      if (s.endsAt > now) this.until = Math.min(this.until, s.endsAt)
      return s
    })
    for (const [id, old] of before) if (!fresh && !this.byId.has(id)) this.byNumber[old.no] = undefined
    this.library.keep(new Set(this.order.flatMap((s) => s.asking.map((m) => m.value))))
    this.orders++
    if (!same) this.kept = new WeakMap()
  }

  get(id: string): CompiledSilence {
    return this.byId.get(id) as Placed
  }

  /** The silences that hold for an alert. */
  of(labels: Labels): CompiledSilence[] {
    const { bits } = this.entry(labels)
    const out: CompiledSilence[] = []
    bits.forEach((byte, i) => {
      for (let b = 0; byte >> b > 0; b++) {
        const s = (byte >> b) & 1 ? this.byNumber[8 * i + b] : undefined
        if (s) out.push(s)
      }
    })
    return out
  }

  /** Why a silence does not mute what it names, or not all of it. `alerts`: the labels of those that fire. */
  problems(alerts: Labels[]): (id: string) => string | null {
    const missed = new Uint32Array(8 * ((this.order.length + 7) >> 3))
    for (const labels of alerts) {
      this.entry(labels).missed?.forEach((byte, i) => {
        for (let b = 0; byte >> b > 0; b++) if ((byte >> b) & 1) missed[8 * i + b] = (missed[8 * i + b] as number) + 1
      })
    }
    const counts = new Map(this.order.map((s, place) => [s.id, missed[place] as number]))
    return (id) => {
      const n = counts.get(id) ?? 0
      const wrong = silenceProblem(this.get(id))
      if (wrong !== null || n === 0) return wrong
      return `${n === 1 ? 'One alert that fires was' : `${n} alerts that fire were`} not asked about its regular expressions, and ${n === 1 ? 'is' : 'are'} not muted by them: the labels are long, and the silences made before this one use up what may be asked about one alert. Use matchers without a regular expression, or expire silences that are no longer needed.`
    }
  }

  private entry(labels: Labels): Entry {
    const known = this.kept.get(labels)
    if (known && known.upTo === this.byNumber.length && (!known.missed || known.order === this.orders)) return known
    let entry = known && !known.missed ? this.ask(labels, this.byNumber.slice(known.upTo).filter((s) => s !== undefined), known) : null
    if (!entry || entry.missed) entry = this.ask(labels, this.order)
    this.kept.set(labels, entry)
    return entry
  }

  /** Asks about these silences, after what is known from `before`. */
  private ask(labels: Labels, silences: Placed[], before?: Entry): Entry {
    const bits = new Uint8Array((this.byNumber.length + 7) >> 3)
    if (before) bits.set(before.bits)
    let spent = before?.spent ?? 0
    let missed: Uint8Array | null = null
    const paid = new Set<Pattern>()
    const bytes = new Map<string, number>()
    const costOf = (m: Matcher): number => {
      const re = m.re as Pattern
      if (paid.has(re)) return 0
      paid.add(re)
      let size = bytes.get(m.name)
      if (size === undefined) bytes.set(m.name, (size = bytesOf(labelValue(labels, m.name))))
      return size * re.weight
    }
    silences.forEach((s, place) => {
      if (holdAll(s.plain, labels) !== 'yes') return
      if (s.asking.length > 0) {
        const cost = missed ? 0 : s.asking.reduce((n, m) => n + costOf(m), 0)
        if (missed || spent + cost > MAX_ALERT_COST) {
          missed ??= new Uint8Array((silences.length + 7) >> 3)
          missed[place >> 3] = (missed[place >> 3] as number) | (1 << (place & 7))
          return
        }
        spent += cost
        if (holdAll(s.asking, labels) !== 'yes') return
      }
      bits[s.no >> 3] = (bits[s.no >> 3] as number) | (1 << (s.no & 7))
    })
    return { bits, upTo: this.byNumber.length, spent, missed, order: this.orders }
  }
}

/** Those that have not ended as they were made, then the others, the last that ended first. */
function inOrder<T extends Stored>(silences: ReadonlyMap<string, T>, now: number): [string, T][] {
  const over = (s: T): boolean => s.input.endsAt <= now
  return [...silences].sort(([x, a], [y, b]) => Number(over(a)) - Number(over(b)) || (over(a) ? b.input.endsAt - a.input.endsAt : a.updatedAt - b.updatedAt) || (x < y ? -1 : 1))
}
