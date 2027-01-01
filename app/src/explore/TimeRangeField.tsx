import { memo, useEffect, useId, useState } from 'react'
import { absoluteSpec, parseDuration, resolveTimeSpec, stepWords, type TimeSpec } from '../lib/time'
import { LOCAL, momentText, parseSpan, parseTime, readRange, spanSpec, spanWords, timeText, type Zone } from '../lib/timeInput'
import { isFrozen, now as clockNow, recordingStart } from '../lib/clock'

/** The ranges one press away, as Prometheus durations (the URL's form) and as they are read. */
export const PRESETS = ['15m', '1h', '6h', '24h', '7d'] as const
export const presetWords = (p: string) => p.replace(/^(\d+)([a-z]+)$/, '$1 $2').replace(/ m$/, ' min')

/** The presets a recording can fill: none longer than what it holds. Live, or a recording that does not say, all of them. */
export function presetsFor(nowMs: number, heldFromMs: number | null): string[] {
  if (heldFromMs === null) return [...PRESETS]
  return PRESETS.filter((p) => (parseDuration(p) ?? 0) * 1000 <= nowMs - heldFromMs + 500)
}

/** Whether two specs name the same time: the same text, or the same length before now ("now-24h" and "now-1d"). */
export function sameSpec(a: TimeSpec, b: TimeSpec): boolean {
  if (a === b) return true
  return a.startsWith('now-') && b.startsWith('now-') && parseDuration(a.slice(4)) === parseDuration(b.slice(4))
}

/**
 * Where "Show later" (dir 1) or "Show earlier" (dir -1) moves a range: by half its length. On a recording nothing lies after its
 * instant, so a range moved later stops there, ending at "now", and one that already ends there does not move (null). Nothing
 * lies before where its metrics begin (`heldFromMs`) either, so a range moved earlier stops there in the same way. Pure: `nowMs`
 * is the app's now, `frozen` whether it stands still.
 */
export function shiftedRange(from: TimeSpec, to: TimeSpec, dir: -1 | 1, nowMs: number, frozen: boolean, heldFromMs: number | null = null): [TimeSpec, TimeSpec] | null {
  const now = nowMs / 1000
  const start = resolveTimeSpec(from, now)
  const end = resolveTimeSpec(to, now)
  const half = (end - start) / 2
  if (frozen && dir > 0) {
    if (end >= now - 0.5) return null
    if (end + half >= now) return [absoluteSpec(now - (end - start)), 'now']
  }
  if (frozen && dir < 0 && heldFromMs !== null) {
    const first = heldFromMs / 1000
    if (start <= first + 0.5) return null
    if (start - half < first) return [absoluteSpec(first), absoluteSpec(first + (end - start))]
  }
  return [absoluteSpec(start + dir * half), absoluteSpec(end + dir * half)]
}

/**
 * On a recording, what a range that reaches before its metrics says about it: that the earlier part is empty, or, when all of it
 * is earlier, that the range is before the recording. Null when the range is inside it, or live.
 */
export function beforeRecording(startSec: number, endSec: number, nowMs: number, heldFromMs: number | null, zone: Zone = LOCAL): string | null {
  if (heldFromMs === null) return null
  const first = heldFromMs / 1000
  if (startSec >= first - 0.5) return null
  const begins = momentText(first, nowMs, zone)
  if (endSec <= first + 0.5) return `This range is before the recording, which starts ${begins}.`
  return `The recording holds ${begins} to ${momentText(nowMs / 1000, nowMs, zone)}; earlier is empty.`
}

/** On a recording, a To later than its instant is refused with this sentence; null when To is allowed. */
export function afterRecording(to: TimeSpec, nowMs: number, frozen: boolean, zone: Zone = LOCAL): string | null {
  if (!frozen || resolveTimeSpec(to, nowMs / 1000) <= nowMs / 1000 + 0.5) return null
  return `This recording ends at ${timeText(absoluteSpec(nowMs / 1000), nowMs, zone)}. Set To at or before it, or "now".`
}

/** Whether a range has something in it: it ends after it starts. */
export const isRange = (from: TimeSpec, to: TimeSpec, nowMs: number): boolean => resolveTimeSpec(to, nowMs / 1000) > resolveTimeSpec(from, nowMs / 1000)

const EMPTY = { field: 'order', message: 'To is not after From. Set From earlier, or To later.' } as const
const UNTOUCHED = { from: null, to: null }
/** How often the words of a range are brought up to the time, in ms: they are to the minute. */
const SAY_AGAIN_MS = 15_000

interface RangeProps {
  from: TimeSpec
  to: TimeSpec
  onChange: (from: TimeSpec, to: TimeSpec) => void
  zone?: Zone
  /** While nothing is read: when the page last read something, and so the time its "now" was. */
  heldAt?: number | null
}

/**
 * The time range as two typed times (design system, Field, "Time range"): "18 Nov 09:16",
 * "09:16" for today, "now", "now - 6 h". The help line echoes what was read, with the length
 * and the zone, once. A field that cannot be read keeps its text and says what it takes.
 */
export const TimeRangeField = memo(function TimeRangeField({ from, to, onChange, zone = LOCAL, heldAt = null }: RangeProps) {
  const id = useId()
  const [now, setNow] = useState(() => clockNow())
  // What somebody typed and has not left yet. A field nobody touched shows the range's own time, and is never read back from its words.
  const [typed, setTyped] = useState<{ from: string | null; to: string | null }>(UNTOUCHED)
  const [bad, setBad] = useState<{ field: 'from' | 'to' | 'order'; message: string } | null>(null)
  // The fields follow the range when it changes elsewhere (a preset, a link, Back).
  useEffect(() => {
    setNow(clockNow())
    setTyped(UNTOUCHED)
    setBad(null)
  }, [from, to, zone])
  // A range that ends "now" moves with the time, and so does what is said of it.
  useEffect(() => {
    if (isFrozen()) return
    const tick = setInterval(() => setNow(clockNow()), SAY_AGAIN_MS)
    return () => clearInterval(tick)
  }, [])

  const commit = () => {
    const t = clockNow()
    const a = typed.from === null ? from : parseTime(typed.from, t, zone)
    const b = typed.to === null ? to : parseTime(typed.to, t, zone)
    const takes = 'Use a time such as "18 Nov 09:16", "09:16" for today, "now" or "now - 6 h".'
    if (a === null) return setBad({ field: 'from', message: `From was not read. ${takes}` })
    if (b === null) return setBad({ field: 'to', message: `To was not read. ${takes}` })
    if (!isRange(a, b, t)) return setBad(EMPTY)
    const ends = afterRecording(b, t, isFrozen(), zone)
    if (ends) return setBad({ field: 'to', message: ends })
    setBad(null)
    setNow(t)
    if (!sameSpec(a, from) || !sameSpec(b, to)) {
      // Said in the form it was read as ("9:16" becomes "26 Nov 09:16"), and kept until the page has the new range.
      setTyped({ from: timeText(a, t, zone), to: timeText(b, t, zone) })
      onChange(a, b)
    } else setTyped(UNTOUCHED)
  }
  // A link can name a range that ends before it starts: said here, where it is set right.
  const wrong = bad ?? (isRange(from, to, now) ? null : EMPTY)
  const text = { from: typed.from ?? timeText(from, now, zone), to: typed.to ?? timeText(to, now, zone) }
  const field = (which: 'from' | 'to', label: string) => (
    <label className="vz-field">
      <span className="vz-label">{label}</span>
      <input
        className="vz-input"
        data-mono=""
        value={text[which]}
        aria-invalid={wrong && (wrong.field === which || wrong.field === 'order') ? true : undefined}
        aria-describedby={`${id}-help`}
        onChange={(e) => setTyped((v) => ({ ...v, [which]: e.target.value }))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        data-testid={`time-${which}`}
      />
    </label>
  )
  const read = readRange(from, to, heldAt ?? now, zone, heldAt !== null)
  const held = isFrozen() ? beforeRecording(read.startSec, read.endSec, now, recordingStart(), zone) : null
  return (
    <fieldset className="vz-field" data-span="6" data-testid="time-range">
      {/* From and To are the labels a person reads; the group's name is for a reader who cannot see that they sit together. */}
      <legend className="vz-sr">Time range</legend>
      <div className="vz-range">
        {field('from', 'From')}
        {field('to', 'To')}
      </div>
      {wrong ? (
        <span className="vz-help" data-error="" id={`${id}-help`} role="alert" data-testid="time-error">
          <span className="vz-mark" data-state="critical" />
          {wrong.message}
        </span>
      ) : (
        <span className="vz-help" id={`${id}-help`} data-testid="time-read">
          Read as {read.text}.
          {held && (
            <>
              {' '}
              <span data-testid="time-held">{held}</span>
            </>
          )}
        </span>
      )}
    </fieldset>
  )
})

interface ShiftProps {
  from: TimeSpec
  to: TimeSpec
  onChange: (from: TimeSpec, to: TimeSpec) => void
  /** The range the chart shows after a zoom (epoch ms), when it is not the whole result; null otherwise. */
  shown: { fromMs: number; toMs: number } | null
}

/**
 * The ranges one press away, and moving the range: the last 15 min to 7 d as one segmented
 * control (the chosen one is marked while the range is that one), a step earlier and later
 * (half the range), and, while the chart is zoomed into its result, asking for that range
 * itself, which a zoom on the chart does not do (Chart: zoom never leaves the data).
 */
export const RangeControls = memo(function RangeControls({ from, to, onChange, shown }: ShiftProps) {
  const id = useId()
  const current = to === 'now' && from.startsWith('now-') ? from : null
  const shift = (dir: -1 | 1) => {
    const next = shiftedRange(from, to, dir, clockNow(), isFrozen(), recordingStart())
    if (next) onChange(next[0], next[1])
  }
  // A recording's range ends at its instant at the latest, and starts where its metrics begin at the earliest.
  const atEnd = shiftedRange(from, to, 1, clockNow(), isFrozen()) === null
  const atStart = shiftedRange(from, to, -1, clockNow(), isFrozen(), recordingStart()) === null
  const presets = presetsFor(clockNow(), isFrozen() ? recordingStart() : null)
  return (
    <div className="vz-controls" data-testid="range-controls">
      <span className="vz-label" id={`${id}-last`}>
        Last
      </span>
      <div className="vz-segmented" role="group" aria-labelledby={`${id}-last`}>
        {presets.map((p) => (
          <button key={p} aria-pressed={current !== null && sameSpec(current, `now-${p}`)} onClick={() => onChange(`now-${p}`, 'now')} data-testid={`preset-${p}`}>
            {presetWords(p)}
          </button>
        ))}
      </div>
      <button className="vz-button" data-size="sm" onClick={() => shift(-1)} disabled={atStart} aria-label="Show earlier: move the time range back by half its length" data-testid="earlier">
        Show earlier
      </button>
      <button className="vz-button" data-size="sm" onClick={() => shift(1)} disabled={atEnd} aria-label="Show later: move the time range forward by half its length" data-testid="later">
        Show later
      </button>
      {/* Offered only while it would change something: its place is kept, so nothing moves when the chart is zoomed. */}
      <button
        className={shown ? 'vz-button' : 'vz-button is-reserved'}
        data-size="sm"
        aria-hidden={shown ? undefined : true}
        tabIndex={shown ? undefined : -1}
        onClick={() => shown && onChange(String(Math.round(shown.fromMs)), String(Math.round(shown.toMs)))}
        data-focus-after="[data-testid=time-from]"
        data-testid="query-shown"
      >
        Query the chart's range
      </button>
    </div>
  )
})

/**
 * The step: empty for the automatic one, or a duration in any form ("30 s", "1 min", "5m").
 * The help line says the automatic step in use, or what the typed one was read as.
 */
export const StepField = memo(function StepField({ value, auto, onChange }: { value: string; auto: number | null; onChange: (v: string) => void }) {
  const id = useId()
  const shown = (v: string) => (v === 'auto' ? '' : spanWords(parseSpan(v) ?? 0))
  const [text, setText] = useState(() => shown(value))
  const [invalid, setInvalid] = useState(false)
  useEffect(() => {
    setText(shown(value))
    setInvalid(false)
  }, [value])
  const commit = () => {
    const t = text.trim()
    if (t === '' || /^auto(matic)?$/i.test(t)) {
      setInvalid(false)
      setText('')
      if (value !== 'auto') onChange('auto')
      return
    }
    const spec = spanSpec(t)
    if (spec === null) return setInvalid(true)
    setInvalid(false)
    if (spec !== value) onChange(spec)
    else setText(shown(spec))
  }
  return (
    <div className="vz-field" data-span="3">
      <label className="vz-label" htmlFor={id}>
        Step
      </label>
      <input
        id={id}
        className="vz-input"
        data-mono=""
        value={text}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={`${id}-help`}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        data-testid="step"
      />
      {invalid ? (
        <span className="vz-help" data-error="" id={`${id}-help`} role="alert" data-testid="step-error">
          <span className="vz-mark" data-state="critical" />
          Use a duration such as <span className="vz-qty">30 s</span>, <span className="vz-qty">1 min</span> or <span className="vz-qty">5 min</span>, or leave it empty.
        </span>
      ) : (
        <span className="vz-help" id={`${id}-help`} data-testid="step-read">
          {value === 'auto' ? (
            auto === null ? (
              'Empty: one value for each pixel column of the chart.'
            ) : (
              <>
                Empty: automatic, now <span className="vz-qty">{stepWords(auto)}</span>.
              </>
            )
          ) : (
            <>
              One value every <span className="vz-qty">{stepWords(parseSpan(value) ?? 0)}</span>.
            </>
          )}
        </span>
      )}
    </div>
  )
})
