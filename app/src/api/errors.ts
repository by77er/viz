/**
 * What an API failure means for the person waiting on it, and whether to ask again.
 *
 * The statuses and error types are the real viz API's (query/README.md, "The envelope";
 * deploy/gateway for 502), plus what a proxy or rate limit in front of it can send (429
 * without an envelope). e2e/contract.cjs checks the mock against the real API on each.
 *
 *   401 unauthorized, 403 forbidden          the key: not accepted / lacks the read scope
 *   429, 502, 504, 503 other than `timeout`  busy: retryable, after Retry-After when given
 *   503 timeout                               the API stopped the query at its time limit
 *   422 execution "query exceeded limit …"    a limit: the query asks for too much (the advice depends on which)
 *   400 bad_data "exceeded maximum resolution" the step is too small for the range (not the query)
 *   422 unsupported                           valid PromQL viz does not run
 *   400 bad_data, 422 execution (other)       the query or a parameter is wrong
 *   500 internal                              the API failed
 *   0 (no response)                           the network
 *   404 not_recorded, 405 read_only, 410 recording_ended
 *                                             a recording (contracts/public.ts): not a fault
 */
import { READ_ONLY, RECORDING_ENDED } from '../../../contracts/public'
import { isRecordingRefusal, PromApiError } from './client'
import { isFrozen, now, recordingStart } from '../lib/clock'
import { momentText } from '../lib/timeInput'

export type ErrorKind = 'auth' | 'scope' | 'busy' | 'timeout' | 'limit' | 'resolution' | 'unsupported' | 'query' | 'server' | 'network' | 'response' | 'recording'

export function errorKind(error: unknown): ErrorKind {
  if (!(error instanceof PromApiError)) return 'response'
  const { status, errorType, message } = error
  if (errorType === 'network' || status === 0) return 'network'
  if (isRecordingRefusal(error)) return 'recording'
  if (status === 401) return 'auth'
  if (status === 403) return 'scope'
  if (errorType === 'timeout') return 'timeout'
  if (status === 429 || status === 502 || status === 503 || status === 504) return 'busy'
  if (errorType === 'unsupported') return 'unsupported'
  if (errorType === 'execution' && /^query exceeded limit /.test(message)) return 'limit'
  // The engine's (and Prometheus') refusal of more than 11,000 points per series: the step, not the query.
  if (status === 400 && /^exceeded maximum resolution of \d+ points/.test(message)) return 'resolution'
  if (status === 400 || status === 422 || errorType === 'bad_data' || errorType === 'execution') return 'query'
  if (errorType === 'parse') return 'response'
  return 'server'
}

/**
 * Refused by a recording's limit per address, the only 429 it has: nothing is wrong with the query, and the wait is short and
 * known, so what was refused is asked again by itself when it is over. On a live deployment a 429 is an error like another.
 */
export const isLimited = (e: unknown): e is PromApiError => isFrozen() && e instanceof PromApiError && e.status === 429
/** Without a `Retry-After`, a refused query is asked again after this long. */
export const LIMITED_RETRY_MS = 60_000

/**
 * Whether the API refused the query for what it says (400 or 422), so that whoever else runs it is refused too. A refusal for how
 * much is asked is not one: a limit or a resolution is of the range on screen.
 */
export const refusedForWhatItAsks = (e: unknown): boolean => ['query', 'unsupported'].includes(errorKind(e))

/** Asking again: at most this many retries (so four tries), and never past the waiting table's 60 s stop. */
export const RETRY = {
  /** Retries after the first try. */
  retries: 3,
  /** Without Retry-After: 1 s, then 2 s, then 4 s. */
  firstDelayMs: 1000,
} as const

/** How long to wait before retry number `failures + 1` (failures counted from 0): the API's Retry-After when it gave one. */
export function retryDelayMs(error: unknown, failures: number): number {
  if (error instanceof PromApiError && error.retryAfterMs !== null) return error.retryAfterMs
  return RETRY.firstDelayMs * 2 ** Math.max(0, failures)
}

/**
 * Whether to ask again after `failures + 1` failed tries, `elapsedMs` into a wait that is
 * stopped at `budgetMs`: only when the API said it was busy, at most `RETRY.retries` times,
 * and only when the retry would be sent before the stop.
 */
export function shouldRetry(error: unknown, failures: number, elapsedMs: number, budgetMs: number): boolean {
  // A recording's limit has a way of its own (shell/Limited.tsx), however short the wait.
  if (errorKind(error) !== 'busy' || isLimited(error)) return false
  if (failures >= RETRY.retries) return false
  return elapsedMs + retryDelayMs(error, failures) < budgetMs
}

/** Whole seconds, at least one: "3 s". */
export const seconds = (ms: number) => `${Math.max(1, Math.ceil(ms / 1000))} s`

/** The waiting line while a busy answer is being asked for again: when the next try goes, or that it has gone (`untilRetryMs` is null). */
export function busyLine(untilRetryMs: number | null): string {
  return untilRetryMs !== null && untilRetryMs > 0 ? `viz is busy. Trying again in ${seconds(untilRetryMs)}.` : 'viz is busy. Trying again.'
}

/** The name of the limit a 422 "query exceeded limit <name>: …" names, or null. */
export function limitName(error: unknown): string | null {
  if (!(error instanceof PromApiError)) return null
  return /^query exceeded limit (\w+)/.exec(error.message)?.[1] ?? null
}

/** The API's words as a sentence on the page: a capital first, a full stop last (o5). */
export function sentence(text: string): string {
  const t = text.trim()
  if (t === '') return t
  return t[0]!.toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.')
}

/** A recording's refusal, in its terms: nothing failed. */
export function recordingAdvice(error: unknown): string {
  const type = error instanceof PromApiError ? error.errorType : ''
  if (type === RECORDING_ENDED) return 'This demo was a recording, and it has ended: it no longer answers.'
  if (type === READ_ONLY) return 'This demo is a recording: nothing in it can be changed.'
  const from = recordingStart()
  const since = from === null ? '' : ` from ${momentText(from / 1000, now())} on`
  return `This demo is a recording of one instant, and it holds no answer for this request. Nothing failed. It answers any metric query${since}, the dashboards, and the monitors as they stood.`
}

/**
 * Why something on screen could not be read again, as the end of "Not updated for 5 min: …": lower case, no full stop, short enough
 * for one line of a phone with those words before it.
 */
export function whyNotRead(error: unknown): string {
  switch (errorKind(error)) {
    case 'network':
      return 'viz did not answer'
    case 'busy':
      return 'viz is busy'
    case 'timeout':
      return 'the query took too long'
    case 'limit':
      switch (limitName(error)) {
        case 'max_query_bytes':
          return 'the query is too long'
        case 'max_depth':
          return 'the query is nested too deeply'
        case 'max_output_points':
        case 'max_step_points':
          return 'the result has too many points'
        default:
          return 'the query reads too much data'
      }
    case 'resolution':
      return 'the range needs too many points'
    case 'unsupported':
      return 'viz cannot run the query'
    case 'query':
      return 'the query has an error'
    case 'auth':
      return 'your key no longer works'
    case 'scope':
      return 'your key may no longer read it'
    case 'recording':
      return 'this is a recording'
    case 'response':
      return 'something other than viz answered'
    case 'server':
      return error instanceof PromApiError && error.status === 404 ? 'it no longer exists' : 'viz failed to answer'
  }
}
