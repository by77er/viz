import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useWaiting } from '../explore/waiting'
import { WaitingLine } from '../shared/Waiting'
import { useSession, type SignedOutReason } from './session'

/** What is missing, by why the form is on screen (FirstRun: the title says what is missing, the sentence what to do). */
const WORDS: Record<SignedOutReason, { title: string; text: ReactNode }> = {
  none: {
    title: 'Sign in',
    text: (
      <>
        Paste an API key that has the <span className="vz-code">read</span> scope. An admin of your tenant can make one in Settings.
      </>
    ),
  },
  refused: {
    title: 'Your key no longer works',
    text: 'It was disabled, rotated or deleted, or it has expired. Paste another key.',
  },
  left: {
    title: 'You are signed out',
    text: 'This tab has forgotten your key. Paste a key to sign in again.',
  },
  'no-answer': {
    title: 'viz did not answer',
    text: 'Check your connection and try again.',
  },
}

/**
 * Sign-in with a viz API key. The key goes to the API once, as an `Authorization` header, to
 * ask whose it is (control's `whoami`); only a key that can read metrics is kept, in this tab
 * (shell/session.tsx). The field has no name and the form posts nowhere, so the key cannot
 * end up in an address even if the script fails.
 */
export function SignIn({ reason, detail }: { reason: SignedOutReason; detail?: string }) {
  const { signIn, recheck } = useSession()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [key, setKey] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ where: 'field' | 'notice'; message: string; detail?: string } | null>(null)
  const words = WORDS[reason]
  const wait = useWaiting(busy)
  const asked = useRef<AbortController | null>(null)
  useEffect(() => () => asked.current?.abort(), [])

  const submit = async () => {
    if (busy) return
    const { signal } = (asked.current = new AbortController())
    setBusy(true)
    setProblem(null)
    const result = await signIn(key, signal).catch(() => null)
    // On success this form is gone: the page it stood in for is on screen.
    if (result?.ok) return
    setBusy(false)
    if (!result) return
    setProblem(result)
    if (result.where === 'field') input.current?.focus()
  }

  return (
    <div className="vz-page">
      <section className="vz-start" aria-labelledby={`${id}-title`} data-testid="sign-in" data-reason={reason}>
        <h1 className="vz-section-title" id={`${id}-title`}>
          {words.title}
        </h1>
        <p>{words.text}</p>
        <form
          className="vz-stack"
          method="post"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div className="vz-field">
            <label className="vz-label" htmlFor={`${id}-key`}>
              API key
            </label>
            <input
              ref={input}
              id={`${id}-key`}
              className="vz-input"
              data-mono=""
              type={show ? 'text' : 'password'}
              value={key}
              onChange={(e) => {
                setKey(e.target.value)
                if (problem?.where === 'field') setProblem(null)
              }}
              aria-invalid={problem?.where === 'field' ? true : undefined}
              aria-describedby={`${id}-help`}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              data-testid="sign-in-key"
            />
            {problem?.where === 'field' ? (
              <span className="vz-help" data-error="" id={`${id}-help`} role="alert" data-testid="sign-in-error">
                <span className="vz-mark" data-state="critical" />
                {problem.message}
              </span>
            ) : (
              <span className="vz-help" id={`${id}-help`}>
                The key stays in this tab until you close it or sign out. Links you share never contain it.
              </span>
            )}
          </div>
          <label className="vz-check">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
            Show the key
          </label>
          <div className="vz-notice-group">
            <div className="vz-controls">
              <button type="submit" className="vz-button" data-tone="blue" aria-busy={busy} data-testid="sign-in-submit">
                Sign in
              </button>
              {reason === 'no-answer' && (
                <button type="button" className="vz-button" onClick={recheck} data-testid="sign-in-ask-again">
                  Try again
                </button>
              )}
            </div>
            <WaitingLine wait={wait} words="Checking your key." onCancel={() => asked.current?.abort()} focusAfter={`[id="${id}-key"]`} testId="sign-in-progress" />
            {reason === 'no-answer' && detail && !problem && (
              <p className="vz-help" data-testid="server-words">
                {detail}
              </p>
            )}
            {problem?.where === 'notice' && (
              <div className="vz-notice" role="alert" data-testid="sign-in-notice">
                <span className="vz-mark" data-state="critical" />
                <p>
                  {problem.message}
                  {problem.detail && <span className="vz-help">{problem.detail}</span>}
                </p>
                <button type="button" className="vz-button" data-size="sm" data-quiet="" onClick={() => setProblem(null)}>
                  Dismiss
                </button>
              </div>
            )}
          </div>
        </form>
      </section>
    </div>
  )
}
