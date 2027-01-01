/**
 * What goes wrong in the shop, and when (UTC). Two kinds of incident:
 *
 * - **payments**: the card provider slows down and times out. Payments' latency and 5xx rise,
 *   checkout's orders fail with it and wait to be charged again, and the storefront's
 *   POST /checkout answers 500.
 * - **database**: lock contention in the shop's Postgres. Connections in use near the pool's
 *   maximum, locks waiting, slow queries; inventory's latency rises.
 *
 * They come at irregular times and in different sizes, as real ones do, but nothing here is
 * random: the day is cut into slots, and whether a slot holds an incident, when it starts, how
 * long it lasts and how bad it gets is a pure function of the slot's number. So any minute can be
 * generated on its own, by the live feeder or years later by the snapshot, with the same result.
 */
import { hashStr, u01, wave } from './rng.ts'

export type IncidentKind = 'payments' | 'database'

export interface IncidentWindow {
  kind: IncidentKind
  /** Unix ms of the first minute of the window. */
  start: number
  /** Unix ms just after its last minute. */
  end: number
  /** How bad it gets, from 0 to 1 (1: a third of all charges time out). */
  peak: number
}

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

interface Plan {
  slotHours: number
  /** The share of slots that hold an incident. */
  chance: number
  /** The minutes of the slot an incident may start in. With the longest size it still ends inside the slot. */
  startMinutes: readonly [number, number]
  /** The sizes it comes in: how often (the shares add up to 1), how many minutes long, how bad. */
  sizes: readonly { share: number; minutes: readonly [number, number]; peak: readonly [number, number] }[]
}

export const PLANS: Record<IncidentKind, Plan> = {
  payments: {
    slotHours: 3,
    chance: 0.85,
    startMinutes: [10, 145],
    sizes: [
      { share: 0.4, minutes: [4, 8], peak: [0.3, 0.55] },
      { share: 0.6, minutes: [14, 28], peak: [0.8, 1] },
    ],
  },
  database: {
    slotHours: 8,
    chance: 0.95,
    startMinutes: [40, 430],
    sizes: [{ share: 1, minutes: [9, 19], peak: [0.75, 1] }],
  },
}

/** The number every draw of the schedule starts from. Another number is another history. */
export const SCHEDULE_SEED = 22768

const between = (range: readonly [number, number], u: number) => range[0] + (range[1] - range[0]) * u

const planned = new Map<string, IncidentWindow | null>()

/** The incident of one slot (slots are numbered from the Unix epoch), or null when it has none. */
function incidentOf(kind: IncidentKind, slot: number): IncidentWindow | null {
  const id = `${kind} ${slot}`
  const known = planned.get(id)
  if (known !== undefined) return known
  const plan = PLANS[kind]
  const draw = (what: number) => u01(SCHEDULE_SEED, hashStr(kind), slot, what)
  let window: IncidentWindow | null = null
  if (draw(1) < plan.chance) {
    let size = plan.sizes[0]!
    let share = draw(2)
    for (const s of plan.sizes) {
      size = s
      if ((share -= s.share) < 0) break
    }
    const start = slot * plan.slotHours * HOUR + Math.round(between(plan.startMinutes, draw(3))) * MINUTE
    const end = start + Math.round(between(size.minutes, draw(4))) * MINUTE
    window = { kind, start, end, peak: between(size.peak, draw(5)) }
  }
  if (planned.size > 512) planned.clear()
  planned.set(id, window)
  return window
}

const slotOf = (kind: IncidentKind, t: number) => Math.floor(t / (PLANS[kind].slotHours * HOUR))

/** The window of `kind` that contains `t`, or null. */
export function windowAt(kind: IncidentKind, t: number): IncidentWindow | null {
  const w = incidentOf(kind, slotOf(kind, t))
  return w && t >= w.start && t < w.end ? w : null
}

/** The window of `kind` that contains `t`, or else the last one that ended before it, up to a day back. */
export function latestWindow(kind: IncidentKind, t: number): IncidentWindow | null {
  const now = slotOf(kind, t)
  for (let slot = now; slot >= now - 24 / PLANS[kind].slotHours; slot--) {
    const w = incidentOf(kind, slot)
    if (w && w.start <= t) return w
  }
  return null
}

/** 0 up to `x` = 0, 1 from `x` = 1, eased in between. */
const ease = (x: number) => {
  const c = Math.min(1, Math.max(0, x))
  return c * c * (3 - 2 * c)
}

/**
 * How bad `kind` is at `t`, from 0 (nothing wrong) to 1: it builds up over the first three
 * minutes, wavers while it lasts, and lets go over the last two.
 */
export function severity(kind: IncidentKind, t: number): number {
  const w = windowAt(kind, t)
  if (!w) return 0
  const length = w.end - w.start
  const up = ease((t - w.start) / Math.min(3 * MINUTE, length / 3))
  const down = ease((w.end - t) / Math.min(2 * MINUTE, length / 4))
  const wavers = 0.92 + 0.08 * wave(SCHEDULE_SEED, hashStr(`${kind} wavers`), t / (2 * MINUTE))
  return w.peak * Math.min(up, down) * wavers
}

/** Every window that overlaps [from, to), in time order: what the scripts print and the tests compare with. */
export function windowsBetween(from: number, to: number): IncidentWindow[] {
  const out: IncidentWindow[] = []
  for (const kind of Object.keys(PLANS) as IncidentKind[]) {
    for (let slot = slotOf(kind, from); slot <= slotOf(kind, to); slot++) {
      const w = incidentOf(kind, slot)
      if (w && w.end > from && w.start < to) out.push(w)
    }
  }
  return out.sort((a, b) => a.start - b.start)
}
