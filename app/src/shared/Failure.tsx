import type { ReactNode } from 'react'
import { PromApiError } from '../api/client'
import { errorKind, limitName, recordingAdvice, seconds, sentence } from '../api/errors'
import { useConnection } from '../lib/connection'
import { useSession } from '../shell/session'

/**
 * Something could not be read and nothing earlier of it is on screen: what happened in one line, what to do next in another, the button
 * that does it, and last and muted what the server said, for whoever is asked for help. The same words for the same kind of failure on
 * every page (design-system/reviews/platform-2026-12/readability.md, R4). What is still on screen keeps its place: Freshness.tsx.
 */

/** What a page reads of viz itself, each with the scope that reads it. */
export type What = 'metrics' | 'dashboards' | 'dashboard' | 'monitors' | 'monitor' | 'keys'
const READS: Record<What, { of: string; scope: string }> = {
  metrics: { of: 'metrics', scope: 'read' },
  dashboards: { of: 'dashboards', scope: 'dashboards:read' },
  dashboard: { of: 'dashboards', scope: 'dashboards:read' },
  monitors: { of: 'monitors', scope: 'monitors:read' },
  monitor: { of: 'monitors', scope: 'monitors:read' },
  keys: { of: 'keys', scope: 'admin' },
}
/** "dashboards", for one of them and for the list. */
export const readsOf = (what: What): string => READS[what].of

export interface FailureWords {
  title: string
  next: ReactNode
  /** What the button does: asks again, or leads to the sign-in form; null: neither would help. */
  act: 'again' | 'sign-in' | null
}

const signInWith = (scope: string) => (
  <>
    Sign in with a key that has the <span className="vz-code">{scope}</span> scope.
  </>
)
const KEY_GONE: FailureWords = { title: 'Your key no longer works', next: 'It was disabled, rotated or deleted, or it has expired. Sign in with another key.', act: 'sign-in' }
const NOT_VIZ: FailureWords = { title: 'Something other than viz answered', next: 'A proxy or a network sign-in page may be in the way. Try again.', act: 'again' }

/**
 * A list, a dashboard or a monitor that could not be read. The page that shows this tries again by itself. `above`: the banner at the top
 * says that there is no connection, and it is said once.
 */
export function readFailure(error: unknown, what: What, above = false): FailureWords {
  const one = what === 'dashboard' || what === 'monitor'
  switch (errorKind(error)) {
    case 'network':
      if (above) return { title: `The ${what} did not load`, next: `${one ? 'It loads by itself' : 'They load by themselves'} once viz answers.`, act: 'again' }
      return { title: 'viz did not answer', next: 'Check your connection. This page tries again by itself.', act: 'again' }
    case 'auth':
      return KEY_GONE
    case 'scope':
      return { title: `Your key cannot read ${READS[what].of}`, next: signInWith(READS[what].scope), act: 'sign-in' }
    case 'busy':
    case 'timeout':
      return { title: 'viz is busy', next: 'This page tries again by itself.', act: 'again' }
    case 'response':
      return NOT_VIZ
    default:
      if (one && error instanceof PromApiError && error.status === 404) return { title: `This ${what} does not exist`, next: 'It may have been deleted, or the link belongs to another tenant.', act: null }
      return { title: `The ${what} did not load`, next: 'Try again. If it keeps failing, tell your viz administrator the time.', act: 'again' }
  }
}

/** What the page knows about a query that failed. */
export interface QueryContext {
  /** How many times it was sent, and how long that took in all. */
  tries?: number
  elapsedMs?: number
  /** The step is the one viz chose, so the time range is what has to change. */
  autoStep?: boolean
  /** This tab holds a key: a 401 without one asks for a key, not for another one. */
  keySet?: boolean
  /** Where in the query the error is, counted from 1. */
  character?: number | null
  /** The banner at the top says that there is no connection, and it is said once. */
  above?: boolean
}

/** A query that could not run. */
export function queryFailure(error: unknown, { tries = 1, elapsedMs = 0, autoStep = true, keySet = true, character = null, above = false }: QueryContext = {}): FailureWords {
  switch (errorKind(error)) {
    case 'network':
      if (above) return { title: 'The query has no answer yet', next: 'It runs by itself once viz answers.', act: 'again' }
      return { title: 'viz did not answer', next: 'Check your connection, then try again.', act: 'again' }
    case 'auth':
      return keySet ? KEY_GONE : { title: 'You are not signed in', next: signInWith('read'), act: 'sign-in' }
    case 'scope':
      return { title: 'Your key cannot read metrics', next: signInWith('read'), act: 'sign-in' }
    case 'busy':
      return { title: 'viz is busy', next: tries > 1 ? `It did not answer ${tries} tries in ${seconds(elapsedMs)}. Try again in a moment.` : 'Try again in a moment.', act: 'again' }
    case 'timeout':
      return { title: 'The query took too long', next: 'Choose a shorter time range, or select fewer series.', act: 'again' }
    case 'limit':
      switch (limitName(error)) {
        case 'max_query_bytes':
          return { title: 'The query is too long', next: 'Shorten it.', act: null }
        case 'max_depth':
          return { title: 'The query is nested too deeply', next: 'Use fewer brackets and operators inside each other.', act: null }
        case 'max_output_points':
        case 'max_step_points':
          return { title: 'The result has too many points', next: 'Use a larger step or a shorter time range.', act: null }
        default:
          return { title: 'The query reads too much data', next: 'Choose a shorter time range, or select fewer series.', act: null }
      }
    case 'resolution': {
      const most = /maximum resolution of (\d+) points/.exec(error instanceof Error ? error.message : '')?.[1]
      const allowed = most ? `viz returns at most ${Number(most).toLocaleString('en-US')} points per series.` : 'viz returns fewer points per series.'
      return autoStep
        ? { title: 'The time range is too long for one query', next: `${allowed} Choose a shorter range.`, act: null }
        : { title: 'The step is too small for this time range', next: `${allowed} Use a larger step.`, act: null }
    }
    case 'unsupported':
      return { title: 'viz cannot run this query yet', next: 'It uses a part of PromQL that viz does not have. Write it another way.', act: null }
    case 'query':
      return { title: `The query has an error${character === null ? '' : ` at character ${character}`}`, next: sentence((error as Error).message.replace(/^\d+:\d+: /, '')), act: null }
    case 'response':
      return NOT_VIZ
    case 'recording':
      return { title: 'Not in this recording', next: recordingAdvice(error), act: null }
    default:
      return { title: 'viz failed to run the query', next: 'The fault is in viz, not in your query. Try again. If it keeps failing, tell your viz administrator the time.', act: 'again' }
  }
}

/** The server's own words and status; without the words when the notice has them already (`said`). Without an answer there are none: what the browser calls it helps nobody. */
export function serverWords(error: unknown, said = false): string {
  if (errorKind(error) === 'network') return ''
  if (!(error instanceof PromApiError)) return error instanceof Error ? error.message : ''
  const type = error.errorType === 'http' || error.errorType === 'parse' ? '' : error.errorType
  const status = error.status ? `HTTP ${error.status}` : ''
  const message = said || error.message === status ? '' : error.message
  return [[type, message.startsWith(status) ? '' : status].filter(Boolean).join(', '), message].filter(Boolean).join(': ')
}

/** The notice itself. `children`: other ways on, after the button. */
export function FailureNotice({ words, server, kind, scopes, asking, onAgain, onSignIn, focusAfter, testId, children }: { words: FailureWords; server: string; kind: string; scopes?: readonly string[] | null; asking: boolean; onAgain: () => void; onSignIn: () => void; focusAfter?: string; testId: string; children?: ReactNode }) {
  return (
    <div className="vz-empty" role="alert" data-testid={testId} data-kind={kind}>
      <p className="vz-empty-title">
        <span className="vz-mark" data-state="critical" />
        {words.title}
      </p>
      {words.next && (
        <p data-testid="failure-next">
          {words.next}
          {scopes && (
            <>
              {' '}
              Your key has {scopes.length ? <span className="vz-code">{scopes.join(', ')}</span> : 'no scopes'}.
            </>
          )}
        </p>
      )}
      {(words.act || children) && (
        <div className="vz-controls">
          {words.act === 'again' && (
            <button className="vz-button" data-size="sm" onClick={onAgain} aria-busy={asking} data-testid="try-again" data-focus-after={focusAfter}>
              Try again
            </button>
          )}
          {words.act === 'sign-in' && (
            <button className="vz-button" data-size="sm" onClick={onSignIn} data-testid="failure-sign-in">
              Sign in
            </button>
          )}
          {children}
        </div>
      )}
      {server && (
        <div className="vz-help wrap-anywhere" data-testid="server-words">
          {server}
        </div>
      )}
    </div>
  )
}

/** In the place of a list, a dashboard or a monitor that could not be read. `onSignIn`: how the page signs out, when that is not all it does. */
export function ReadFailure({ error, what, asking, onAgain, onSignIn, testId, children }: { error: unknown; what: What; asking: boolean; onAgain: () => void; onSignIn?: (reason: 'refused' | 'left') => void; testId: string; children?: ReactNode }) {
  const { session, signOut } = useSession()
  const { told } = useConnection()
  const kind = errorKind(error)
  const scopes = kind === 'scope' && session.status === 'in' ? (session.identity?.scopes ?? null) : null
  return (
    <FailureNotice words={readFailure(error, what, told === 'banner')} server={serverWords(error)} kind={kind} scopes={scopes} asking={asking} onAgain={onAgain} onSignIn={() => (onSignIn ?? signOut)(kind === 'auth' ? 'refused' : 'left')} testId={testId}>
      {children}
    </FailureNotice>
  )
}
