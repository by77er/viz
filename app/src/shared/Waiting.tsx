import { WAIT } from '../explore/waiting'

/**
 * The line over a region somebody waits for (the design system's waiting table): what is waited for and for how long, from 400 ms on
 * (`useWaiting` says when), and from 2 s a way to end it. `focusAfter` finds what takes the focus when Cancel goes away.
 */
export function WaitingLine({ wait, words, onCancel, focusAfter, testId }: { wait: { shown: boolean; elapsedMs: number }; words: string; onCancel?: () => void; focusAfter?: string; testId?: string }) {
  if (!wait.shown) return null
  return (
    <div className="vz-progress" data-unmeasured="" data-testid={testId}>
      <div className="vz-progress-text">
        <span role="status">{words}</span>
        <span className="vz-qty" data-running="" aria-hidden="true">
          {(wait.elapsedMs / 1000).toFixed(1)} s
        </span>
        {onCancel && wait.elapsedMs >= WAIT.cancelAfter && (
          <button className="vz-progress-action" onClick={onCancel} data-testid="cancel" data-focus-after={focusAfter}>
            Cancel
          </button>
        )}
      </div>
    </div>
  )
}

/** In the place of an answer whose wait somebody ended. */
export function Stopped({ onAgain }: { onAgain: () => void }) {
  return (
    <div className="vz-empty" role="status" data-testid="stopped">
      <p className="vz-empty-title">Stopped before it finished</p>
      <div className="vz-controls">
        <button className="vz-button" data-size="sm" onClick={onAgain} data-testid="try-again">
          Try again
        </button>
      </div>
    </div>
  )
}

/** Over what is still on screen, after the wait for its next answer was ended: by whom, that this is not the answer (`words`), and the way to ask again. */
export function StoppedLine({ words, timedOut = false, onAgain, focusAfter }: { words: string; timedOut?: boolean; onAgain: () => void; focusAfter?: string }) {
  return (
    <div className="vz-progress" data-unmeasured="" data-testid="stopped">
      <div className="vz-progress-text">
        <span role="status">
          {timedOut ? `No answer after ${WAIT.stopAfter / 1000} s, so the query was stopped.` : 'Stopped before it finished.'} {words}
        </span>
        <button className="vz-progress-action" onClick={onAgain} data-testid="try-again" data-focus-after={focusAfter}>
          Try again
        </button>
      </div>
    </div>
  )
}
