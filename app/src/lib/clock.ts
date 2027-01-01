import { deviceSkew } from './deviceClock'
import { recording } from './recording'

/**
 * The app's "now": the device's clock, set right by what the API's answers say (`deviceClock.ts`), or on a
 * recording (`recording.ts`) its instant, always. Default ranges end at it and ages are
 * measured from it. Only "what time is it" goes through here: how long a request has taken, or a retry's wait, is measured with the
 * real clock, on a recording too.
 */
export const now = (): number => recording()?.frozenAt ?? Date.now() + deviceSkew()

/**
 * What time the reader has: `now()` on a live deployment, and on a recording the real time, not its instant. Only for how a time is
 * written for them: one of today's needs no date.
 */
export const readerNow = (): number => Date.now() + deviceSkew()

/** An instant the device's clock stamped (`Date.now()`: when an answer arrived, as the query cache keeps it), by the app's clock. */
export const fromDevice = (ms: number): number => (ms === 0 ? 0 : ms + deviceSkew())

/** Whether the app's clock stands still: this is a recording. */
export const isFrozen = (): boolean => recording() !== null

/** Unix ms where a recording's metrics begin; null on a live deployment, or when the recording does not say. */
export const recordingStart = (): number | null => recording()?.heldFrom ?? null
