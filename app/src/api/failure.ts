/**
 * A request that brought no result, in one shape whichever of viz's APIs was asked.
 *
 * Each API says what went wrong in its own way: Prometheus' envelope, control's problem details, the ruler's error body, and the
 * plain text of the traces and logs APIs. Each has one reader, beside the calls it reads for, and every reader ends in one of these.
 * Nothing else in the app reads a status, a code or a server's words to find out what happened: a page asks for the `kind`, writes its
 * own words for it (shared/Failure.tsx) and shows the server's under them.
 */

/** What happened, for whoever waits for the answer. */
export type FailureKind =
  /** No answer, or one that was cut off. */
  | 'network'
  /** An answer, and not viz's: a proxy, or the sign-in page of a network. */
  | 'response'
  /** The key is not accepted. */
  | 'auth'
  /** The key may not do this. */
  | 'scope'
  /** Not now: too many requests, or a part of viz that is not there for a moment. Asked again, it may answer. */
  | 'busy'
  /** viz ended the query at its time limit. */
  | 'timeout'
  /** The query asks for more than viz gives one query; `tooMuch` says of what. */
  | 'limit'
  /** The step is too small for the time range: more points for each series than viz returns. */
  | 'resolution'
  /** A query that is right, and that viz does not run. */
  | 'unsupported'
  /** The query has an error; `at` says where. */
  | 'query'
  /** There is no such thing, or no longer. */
  | 'missing'
  /** Refused as it stands: a field that is wrong (`fields`), a name that is taken, something that has changed meanwhile. */
  | 'refused'
  /** A recording holds no answer to it. Nothing failed. */
  | 'recording'
  /** viz failed. */
  | 'server'

/** What a query over a limit has too much of: characters, brackets inside each other, points in its result, data it reads, time it covers, lines it returns. */
export type TooMuch = 'text' | 'depth' | 'points' | 'data' | 'range' | 'lines'

/** A place in the query, both counted from 1, as the APIs count. */
export interface Place {
  line: number
  column: number
}

/** What is wrong with one field of what was sent. */
export interface FieldProblem {
  /** Its name, or its path in the document. */
  field: string
  said: string
  /** What the API says to do about it, or "". */
  fix: string
}

export interface FailureDetails {
  /** The HTTP status; 0 without an answer. */
  status?: number
  /** The API's own name for what happened: Prometheus' `errorType`, the `code` of control and the ruler. */
  code?: string
  /** What the API says to do about it. */
  fix?: string
  /** How long it asks to be left alone (`Retry-After`), in ms; null when it does not say. */
  retryAfterMs?: number | null
  tooMuch?: TooMuch | null
  at?: Place | null
  fields?: readonly FieldProblem[]
}

export class ApiFailure extends Error {
  readonly kind: FailureKind
  readonly status: number
  readonly code: string
  readonly fix: string
  readonly retryAfterMs: number | null
  readonly tooMuch: TooMuch | null
  readonly at: Place | null
  readonly fields: readonly FieldProblem[]

  /** `said`: what the server said, word for word, or without an answer what the browser said. It is the error's `message`. */
  constructor(kind: FailureKind, said: string, { status = 0, code = '', fix = '', retryAfterMs = null, tooMuch = null, at = null, fields = [] }: FailureDetails = {}) {
    super(said)
    this.name = 'ApiFailure'
    this.kind = kind
    this.status = status
    this.code = code
    this.fix = fix
    this.retryAfterMs = retryAfterMs
    this.tooMuch = tooMuch
    this.at = at
    this.fields = fields
  }
}

/** What a status alone says: a reader starts from this, and what the body says makes it more exact ("query" of a 400 that is about the query). Pure. */
export function kindOfStatus(status: number): FailureKind {
  switch (status) {
    case 0:
      return 'network'
    case 401:
      return 'auth'
    case 403:
      return 'scope'
    case 404:
      return 'missing'
    case 429:
    case 502:
    case 503:
    case 504:
      return 'busy'
    default:
      return status >= 500 ? 'server' : status >= 400 ? 'refused' : 'response'
  }
}
