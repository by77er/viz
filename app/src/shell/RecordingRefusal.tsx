import type { ReactNode } from 'react'
import { READ_ONLY, RECORDING_ENDED } from '../../../contracts/public'
import { PromApiError } from '../api/client'
import { recordingAdvice } from '../api/errors'

/**
 * A recording's refusal (`not_recorded`, `read_only`, `recording_ended`) where a page or a panel would show an error. Nothing
 * failed, so it is an empty state, not an error: no mark, a title that says what is so, one sentence in the reader's terms, and
 * the way back. The API's path, error type and status are not shown: a visitor can do nothing with them.
 */
export type Refused = 'monitor' | 'dashboard' | 'monitors' | 'dashboards' | 'panel'

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const counted = (n: number, noun: string) => `${NUMBER_WORDS[n] ?? String(n)} ${noun}${n === 1 ? '' : 's'}`

/** The title and the sentence for a refusal of `what`; `count` is how many of that kind the recording holds, when known. Pure. */
export function refusalWords(error: unknown, what: Refused, count: number | null = null): { title: string; text: string } {
  const type = error instanceof PromApiError ? error.errorType : ''
  if (type === RECORDING_ENDED) return { title: 'This recording has ended', text: recordingAdvice(error) }
  if (type === READ_ONLY) return { title: 'Nothing can be changed here', text: recordingAdvice(error) }
  const title = 'Not in this recording'
  switch (what) {
    case 'monitor':
      return { title, text: count !== null ? `This recording has ${counted(count, 'monitor')}; this link names another.` : 'This recording holds the shop\'s monitors as they stood; this link names none of them.' }
    case 'dashboard':
      return { title, text: count !== null ? `This recording has ${counted(count, 'dashboard')}; this link names another.` : 'This recording holds the shop\'s dashboards; this link names none of them.' }
    case 'monitors':
      return { title, text: 'This demo recorded the list of monitors as it stood, but not this view of it.' }
    case 'dashboards':
      return { title, text: 'This demo recorded the list of dashboards, but not this search or page of it.' }
    case 'panel':
      return { title, text: 'This demo holds no answer for what this panel asks.' }
  }
}

/** The empty state itself. `children` is the way back ("See every monitor"). */
export function RecordingRefusal({ error, what, count = null, testId, children }: { error: unknown; what: Refused; count?: number | null; testId: string; children?: ReactNode }) {
  const words = refusalWords(error, what, count)
  return (
    <div className="vz-empty" role="status" data-testid={testId} data-kind="recording">
      <p className="vz-empty-title">{words.title}</p>
      <p data-testid={`${testId}-text`}>{words.text}</p>
      {children && <div className="vz-controls">{children}</div>}
    </div>
  )
}
