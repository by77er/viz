/**
 * The app's "now". On a live deployment it is the wall clock. On a recording (D97: the public
 * descriptor carries `frozenAt`) it is the recording's instant, always: default ranges end at it,
 * ages are measured from it, and nothing that waits for the clock to move ever fires.
 *
 * Only "what time is it" goes through here. Elapsed time (how long a request has taken, a retry's
 * wait) is still measured with the real clock.
 */
let frozenAt: number | null = null
let heldFrom: number | null = null

/**
 * Set once the session knows whether this is a recording; null for a live deployment. `fromMs`
 * is where the recording's metrics begin (the descriptor's `heldFrom`), when it says.
 */
export function setFrozenNow(ms: number | null, fromMs: number | null = null): void {
  frozenAt = ms !== null && Number.isFinite(ms) ? ms : null
  heldFrom = frozenAt !== null && fromMs !== null && Number.isFinite(fromMs) && fromMs < frozenAt ? fromMs : null
}

/** Unix ms: the recording's instant, or the wall clock. */
export const now = (): number => frozenAt ?? Date.now()

/** Whether the app is showing a recording. */
export const isFrozen = (): boolean => frozenAt !== null

/** Unix ms where a recording's metrics begin; null for a live deployment, or a recording that does not say. */
export const recordingStart = (): number | null => heldFrom
