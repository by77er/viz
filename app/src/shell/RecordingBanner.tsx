import type { Recording } from '../lib/recording'
import { LOCAL, momentText, zoneName } from '../lib/timeInput'

/** An instant of the recording for its reader: "24 Dec 10:15 UTC", in the reader's zone, and with its year when that is not the reader's own year. */
export function instantText(ms: number, readerNowMs: number): string {
  // One unit, held together by no-break spaces: on a narrow screen neither the day nor the zone is left alone on a line.
  return `${momentText(ms / 1000, readerNowMs)} ${zoneName(LOCAL, ms)}`.replaceAll(' ', '\u00a0')
}

/** "A made-up shop in a payments outage, recorded 24 Dec 10:15 UTC. Not live, read-only." Two lines on a phone at most. `readerNowMs` is the real time, not the app's: a recording is read long after it was made. */
export const noticeText = (r: Recording, readerNowMs: number): string => `${r.notice}, recorded ${instantText(r.frozenAt, readerNowMs)}. Not live, read-only.`

/** Said on every page of a recording. A note, not a state that needs attention: no mark. */
export function RecordingBanner({ recorded }: { recorded: Recording }) {
  return (
    <div role="note" data-testid="recording-banner" className="vz-banner">
      <p>{noticeText(recorded, Date.now())}</p>
    </div>
  )
}
