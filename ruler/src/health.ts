/**
 * Rule health as stored: the `rule_health` table (schema version 4), format `store.rule-health`.
 *
 * What a rule's last evaluation found (`ok`, `err` with the error, data missing) is durable, so an
 * object rebuilt from storage serves the monitors list and `/api/v1/rules` as the object that
 * evaluated did (D95). It is written in the transaction that commits the tick's alert transitions,
 * and only when it changed: a tick in which no rule's health, error (`errorKey`) or no-data flag
 * changes writes nothing, as a tick in which no alert changes state writes nothing.
 *
 * One row per (group, chunk) of `RULE_HEALTH_CHUNK` rules, in the group's evaluation order: whole
 * batches of rules per row, never a row per rule, so an engine outage that fails every rule of a
 * group costs one row per chunk, not one per rule. A row names the rules it holds by key; the reader
 * takes an entry only from the chunk its rule's current position puts it in (`Ruler.load`), so a row
 * a writer left behind cannot override the current one. Rules never evaluated (`unknown`) are not
 * stored; a chunk with none evaluated has no row.
 *
 *   {"v":1,"rules":{"<rule key>":{"health":"ok"|"err","lastError":string|null,
 *     "lastEvaluationMs":number|null,"lastDurationMs":number|null,"noData":boolean}}}
 */
import type { RuleHealthV2 as RuleHealth } from '../contracts-proposal/rules.v2'

export type { RuleHealth }

/** Rules per `rule_health` row. At most 500 characters of error each, a row stays far below the 2 MB value cap. */
export const RULE_HEALTH_CHUNK = 200

/** A rule's stored error is cut to this many characters (memory too: memory is what storage holds). */
export const MAX_ERROR_CHARS = 500

export const RULE_HEALTH_VERSION = 1

export const UNKNOWN: Readonly<RuleHealth> = Object.freeze({ health: 'unknown', lastError: null, lastEvaluationMs: null, lastDurationMs: null, noData: false })

/**
 * An error with the counts the ruler's own messages carry masked: what decides whether a change of
 * error text is a change. Those counts move every tick while the error stays the same ("exceeded
 * limit of 1 with 7 alerts", `state_limit_exceeded` with its bytes and series, `series_cap_exceeded`
 * with the series returned), and a steadily failing rule writes nothing (review of D95, H-4). Every
 * other text, the engine's and the sinks' included, is compared exactly: a number there can be the
 * whole meaning (HTTP 429 against 400, the host a series names; review round 2, R2-1). Memory keeps
 * the latest text; storage keeps the text of the last write, which an object rebuilt from storage
 * shows until the rule's next evaluation: for these messages only, the same error with older counts.
 */
export function errorKey(e: string | null): string | null {
  if (e === null) return null
  let k = e.replace(/^(exceeded limit of [0-9]+ with )[0-9]+( alerts| series)$/, '$1#$2')
  if (k.startsWith('state_limit_exceeded: ') || k.startsWith('series_cap_exceeded: ')) {
    k = k.replace(/\b(is|would be) [0-9]+ bytes/g, '$1 # bytes').replace(/\b(for|returned) [0-9]+ series/g, '$1 # series')
  }
  return k
}

/** What decides whether a row is written: the state a reader acts on, not the times, which move every tick. */
export function sameHealth(a: RuleHealth | undefined, b: RuleHealth | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.health === b.health && errorKey(a.lastError) === errorKey(b.lastError) && a.noData === b.noData
}

/** The body of one row: the evaluated rules among `entries`, or null when none was evaluated (no row). */
export function healthBody(entries: [string, RuleHealth | undefined][]): string | null {
  const rules: Record<string, RuleHealth> = {}
  let n = 0
  for (const [key, h] of entries) {
    if (!h || h.health === 'unknown') continue
    rules[key] = { health: h.health, lastError: h.lastError, lastEvaluationMs: h.lastEvaluationMs, lastDurationMs: h.lastDurationMs, noData: h.noData }
    n++
  }
  return n === 0 ? null : JSON.stringify({ v: RULE_HEALTH_VERSION, rules })
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** One stored entry, checked; null when it is not one (it is then read as `unknown`). */
export function readHealthEntry(v: unknown): RuleHealth | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (o.health !== 'ok' && o.health !== 'err') return null
  if (o.lastError !== null && typeof o.lastError !== 'string') return null
  if (o.lastEvaluationMs !== null && !num(o.lastEvaluationMs)) return null
  if (o.lastDurationMs !== null && !num(o.lastDurationMs)) return null
  if (typeof o.noData !== 'boolean') return null
  return { health: o.health, lastError: o.lastError === null ? null : (o.lastError as string).slice(0, MAX_ERROR_CHARS), lastEvaluationMs: o.lastEvaluationMs as number | null, lastDurationMs: o.lastDurationMs as number | null, noData: o.noData }
}

/**
 * A row's rules, by key. A row this code cannot read (another version, or not JSON) gives nothing:
 * its rules are `unknown` until their next evaluation, which rewrites the row. Health is what the
 * last evaluation found, not state the next evaluation depends on, so nothing is lost by that.
 */
export function readHealthBody(body: string): Map<string, RuleHealth> {
  const out = new Map<string, RuleHealth>()
  let o: unknown
  try {
    o = JSON.parse(body)
  } catch {
    return out
  }
  if (typeof o !== 'object' || o === null || (o as { v?: unknown }).v !== RULE_HEALTH_VERSION) return out
  const rules = (o as { rules?: unknown }).rules
  if (typeof rules !== 'object' || rules === null) return out
  for (const [key, v] of Object.entries(rules as Record<string, unknown>)) {
    const h = readHealthEntry(v)
    if (h) out.set(key, h)
  }
  return out
}
