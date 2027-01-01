import { useEffect, useState } from 'react'
import { formatAge } from '../explore/waiting'
import type { StatusWords } from './model'
import { isFrozen, now as clockNow } from '../lib/clock'

/** The system's status component: the mark (shape, then colour), and the words in `ink`, times as `vz-qty`. One run of text. */
export function Status({ words, testId }: { words: StatusWords; testId?: string }) {
  return (
    <span className="vz-status" data-state={words.mark || undefined} data-testid={testId}>
      <span>
        {words.parts.map((p, i) =>
          p.qty ? (
            <span key={i} className="vz-qty">
              {p.text}
            </span>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </span>
    </span>
  )
}

/** The same inside a sentence: the mark and its words are part of the line, on its baseline. */
export function InLine({ words, testId }: { words: StatusWords; testId?: string }) {
  return (
    <span className="in-line" data-state={words.mark || undefined} data-testid={testId}>
      <span className="vz-mark" data-state={words.mark || undefined} />
      <Words words={words} />
    </span>
  )
}

/** The words of a status as one run of text with its times in `vz-qty` and a channel's name whole (it has a hyphen to break at), for a state line or a
    sentence (the mark is drawn by the caller). */
export function Words({ words }: { words: StatusWords }) {
  return (
    <>
      {words.parts.map((p, i) =>
        p.qty ? (
          <time key={i} className="vz-qty">
            {p.text}
          </time>
        ) : p.strong ? (
          <strong key={i}>{p.text}</strong>
        ) : (
          <span key={i}>{p.text.split(/(#[\w-]+)/).map((t, k) => (k % 2 ? <span key={k} className="vz-whole">{t}</span> : t))}</span>
        ),
      )}
    </>
  )
}

/** An age as `Ago` says it; on a recording it is counted back from the recording's instant, and says so. */
export function agoWords(seconds: number, atEpochSec: number, nowMs: number, frozen: boolean): { n: string; rest: string } {
  const age = formatAge(seconds, atEpochSec, nowMs)
  if (!frozen) return age
  if (age.n === '') return { n: '', rest: 'at the recording\'s instant' }
  return age.rest === ' ago' ? { n: age.n, rest: ' before the recording' } : { n: age.n, rest: age.rest }
}

/** "12 s ago", "just now", "14 min ago": how old a time the API gave is, kept current every second. */
export function Ago({ ms }: { ms: number }) {
  const [now, setNow] = useState(() => clockNow())
  const frozen = isFrozen()
  useEffect(() => {
    setNow(clockNow())
    if (frozen) return
    const tick = setInterval(() => setNow(clockNow()), 1000)
    return () => clearInterval(tick)
  }, [ms, frozen])
  const age = agoWords(Math.max(0, (now - ms) / 1000), ms / 1000, now, frozen)
  return (
    <span data-testid="ago">
      {age.n === '' ? age.rest : <span className="vz-qty">{age.n}</span>}
      {age.n === '' ? '' : age.rest}
    </span>
  )
}
