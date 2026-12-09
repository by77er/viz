/**
 * The scripted incidents, in UTC. Two recurring ones, so a monitor goes pending, firing and
 * resolved while someone is looking:
 *
 * - **payments**: the card provider slows down and times out. Every hour, minutes 20 to 31
 *   (12 minutes). Payments' latency and 5xx rise, checkout's orders fail with it, its order
 *   queue backs up, and the frontend's POST /checkout answers 500.
 * - **database**: lock contention in the shop's Postgres. Every third hour (hours 1, 4, 7, …,
 *   22 UTC), minutes 45 to 54 (10 minutes). Connections in use near the pool's maximum, locks
 *   waiting, slow queries; inventory's latency rises.
 *
 * Severity ramps up over the first minute and down over the last, so lines rise and fall
 * rather than jump.
 */

export type IncidentKind = 'payments' | 'database'

export interface IncidentWindow {
  kind: IncidentKind
  /** Unix ms of the first minute of the window. */
  start: number
  /** Unix ms just after its last minute. */
  end: number
}

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

/** Each incident: which hours, which minutes of the hour (start inclusive, end exclusive). */
export const INCIDENTS: Record<IncidentKind, { everyHours: number; hourOffset: number; fromMinute: number; toMinute: number; what: string }> = {
  payments: { everyHours: 1, hourOffset: 0, fromMinute: 20, toMinute: 32, what: 'card provider timeouts: payments latency and 5xx, failed orders, order queue backing up' },
  database: { everyHours: 3, hourOffset: 1, fromMinute: 45, toMinute: 55, what: 'Postgres lock contention: connection pool near its maximum, slow queries, inventory latency' },
}

/** The window of `kind` that contains `t`, or null. */
export function windowAt(kind: IncidentKind, t: number): IncidentWindow | null {
  const spec = INCIDENTS[kind]
  const hourStart = Math.floor(t / HOUR) * HOUR
  const hour = new Date(hourStart).getUTCHours()
  if ((hour - spec.hourOffset + 24) % spec.everyHours !== 0) return null
  const start = hourStart + spec.fromMinute * MINUTE
  const end = hourStart + spec.toMinute * MINUTE
  return t >= start && t < end ? { kind, start, end } : null
}

/**
 * How bad `kind` is at `t`: 0 outside its window, 1 in its middle, ramping linearly over the
 * first and the last minute.
 */
export function severity(kind: IncidentKind, t: number): number {
  const w = windowAt(kind, t)
  if (!w) return 0
  const ramp = MINUTE
  const up = Math.min(1, (t - w.start) / ramp + 0.25)
  const down = Math.min(1, (w.end - t) / ramp + 0.25)
  return Math.max(0, Math.min(up, down, 1))
}

/** Minutes since the last window of `kind` ended at or before `t` (Infinity if none in the last day); 0 inside one. */
export function minutesSinceEnd(kind: IncidentKind, t: number): number {
  if (windowAt(kind, t)) return 0
  for (let h = 0; h <= 24; h++) {
    const probe = Math.floor(t / HOUR) * HOUR - h * HOUR + INCIDENTS[kind].fromMinute * MINUTE
    const w = windowAt(kind, probe)
    if (w && w.end <= t) return (t - w.end) / MINUTE
  }
  return Infinity
}

/** Every window that overlaps [from, to), in time order: what the README and the seed script print. */
export function windowsBetween(from: number, to: number): IncidentWindow[] {
  const out: IncidentWindow[] = []
  for (let h = Math.floor(from / HOUR) * HOUR; h < to; h += HOUR) {
    for (const kind of Object.keys(INCIDENTS) as IncidentKind[]) {
      const w = windowAt(kind, h + INCIDENTS[kind].fromMinute * MINUTE)
      if (w && w.end > from && w.start < to) out.push(w)
    }
  }
  return out.sort((a, b) => a.start - b.start)
}
