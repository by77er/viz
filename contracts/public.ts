/**
 * A recording (design/DECISIONS.md D97): a deployment that answers as of one instant, read-only
 * and with no sign-in. The public demo is one (`demo/frozen/`): a single Worker that serves the
 * web app and a read API and has nothing behind it. Its metrics are a snapshot the query engine
 * reads; everything else it answers was recorded from a running stage at that instant.
 *
 * A recording says what it is in two places, with the same `RecordingDescriptor`:
 *
 *  - in the document it serves, for the web app: a `<meta name="viz-recording">` whose `content` is
 *    the descriptor as JSON. The app reads it once, before it draws, and asks nothing;
 *  - as the answer to `GET /api/v1/public`, for everyone else. It takes no credential.
 *
 * No live deployment does either: the app's build holds no such element, the path is the gateway's
 * ordinary 404, and the app behaves as if this file did not exist.
 *
 * The file is named for the path. An earlier design, a public read mode of a live stage, answered
 * the same path from the gateway; it was not adopted (D93).
 */

/** Where a recording says what it is: 200 and a `RecordingDescriptor`, `Cache-Control: no-store`. */
export const PUBLIC_PATH = '/api/v1/public'

/** The `name` of the `<meta>` element of a recording's document that holds its `RecordingDescriptor` as JSON. */
export const RECORDING_META = 'viz-recording'

/** Instants are ISO 8601, UTC, whole seconds. */
export interface RecordingDescriptor {
  /** Always true: nothing sent to a recording can change anything. */
  readOnly: true
  /** The tenant whose data was recorded. */
  tenant: string
  /**
   * What was recorded, in one phrase without a full stop: "A made-up shop in a payments outage". It names what a visitor walks into.
   * The app shows it on every page and completes it with what is so of every recording: when it was recorded, that it is not live,
   * and that it is read-only. All of it should fit two lines on a phone: about 40 characters are the phrase's.
   */
  notice: string
  /**
   * The instant every answer is as of. The app takes it as "now" everywhere: default ranges end at
   * it, ages are measured from it, and nothing refreshes.
   */
  frozenAt: string
  /** When it ends by itself. From then on every path answers 410. */
  expiresAt: string
  /**
   * The earliest instant its metrics hold; they run from here to `frozenAt`. A range that starts
   * before it is empty there, and the app says so rather than letting the gap read as missing data
   * or a wrong query.
   */
  heldFrom?: string
  /** The app path `/` opens (for example `/dashboards?id=shop_overview`), so the first screen holds data. Absent: the app's own default. */
  landing?: string
  /** Queries the recording has an answer for, to offer where a page starts without one: a visitor does not know its metrics. */
  examples?: readonly RecordingExample[]
}

/** One query to try: what it answers, in a few words, and its PromQL. */
export interface RecordingExample {
  title: string
  query: string
}

/**
 * The error types only a recording answers with, in the Prometheus error envelope
 * (`{"status":"error","errorType":"not_recorded","error":"…"}`). None is a fault: the request may be
 * valid, the recording just cannot answer it.
 */
/** 404: a read the recording holds no answer for. */
export const NOT_RECORDED = 'not_recorded'
/** 405: anything that would change something. */
export const READ_ONLY = 'read_only'
/** 410, on every path: the recording has ended. */
export const RECORDING_ENDED = 'recording_ended'
