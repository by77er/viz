/**
 * How a time in a request is read, the same in every viz API of its own (D139): RFC 3339 with a zone, `2026-12-31T22:00:00Z` or with
 * an offset. (The query APIs read what Prometheus, Loki and Tempo read, Unix seconds among it, and do not use this.)
 *
 * `Date.parse` alone also reads "2028" and "Jan 5 2028", and takes a time without a zone for UTC or for local time depending on its
 * form. Somebody who meant another moment must hear of it, so nothing is guessed.
 */

const RFC3339 = /^(\d{4})-(\d\d)-(\d\d)T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i

/** The time as Unix ms, or null when it is not one. */
export function timeOf(raw: unknown): number | null {
  const m = typeof raw === 'string' ? RFC3339.exec(raw) : null
  // The last day of the month, since a day the month does not have would roll over into the next.
  if (!m || Number(m[3]) > new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()) return null
  const ms = Date.parse(m[0].toUpperCase())
  return Number.isFinite(ms) ? ms : null
}
