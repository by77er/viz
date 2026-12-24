import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/**
 * A page that reads again by itself must not take from somebody what they are reading: the crosshair and its readout, a zoom, selected
 * text, the row that has the focus. A new answer to the same question waits until they are done, and the age beside it says how old
 * what they see is. (Once the chart keeps its crosshair, its zoom and its focus by itself, only the selection is left:
 * design-system, `setData`.)
 */

/** A pointer that rests, or a focus that stays, where somebody once was holds nothing for longer than this. */
export const HOLD_FOR_MS = 10_000
/** Nor does selected text that somebody left behind. */
export const HOLD_SELECTION_MS = 5 * 60_000
/** How often it is looked at whether they are done. */
const LOOK_EVERY_MS = 500

/** Tells whether somebody is reading something on this element that a new answer would take from them. */
export function useReadingOf(ref: RefObject<HTMLElement | null>): () => boolean {
  const last = useRef({ input: -Infinity, selected: -Infinity })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const at = last.current
    const input = () => void (at.input = performance.now())
    const left = () => void (at.input = -Infinity)
    const selected = () => void (at.selected = performance.now())
    for (const type of ['pointermove', 'pointerdown', 'keydown'] as const) el.addEventListener(type, input, { passive: true })
    el.addEventListener('pointerleave', left)
    document.addEventListener('selectionchange', selected)
    return () => {
      for (const type of ['pointermove', 'pointerdown', 'keydown'] as const) el.removeEventListener(type, input)
      el.removeEventListener('pointerleave', left)
      document.removeEventListener('selectionchange', selected)
    }
  }, [ref])
  return useCallback(() => {
    const now = performance.now()
    if (now - last.current.input < HOLD_FOR_MS) return true
    if (now - last.current.selected >= HOLD_SELECTION_MS) return false
    const s = document.getSelection()
    return !!s && !s.isCollapsed && !!ref.current && s.containsNode(ref.current, true)
  }, [ref])
}

/** `next`, or while `busy` says that somebody is reading it the one before, when both answer the same question. */
export function useHeld<T>(next: T, same: (was: T, next: T) => boolean, busy: () => boolean): T {
  const [shown, setShown] = useState(next)
  const hold = shown !== next && same(shown, next) && busy()
  if (shown !== next && !hold) setShown(next)
  useEffect(() => {
    if (!hold) return
    const look = setInterval(() => {
      if (!busy()) setShown(next)
    }, LOOK_EVERY_MS)
    return () => clearInterval(look)
  }, [hold, next, busy])
  return hold ? shown : next
}

/** What in a chart's legend has the focus, as a selector that finds it again in a legend written anew. */
function legendControl(el: Element): string | null {
  const row = el.closest<HTMLElement>('tbody tr[data-key]')
  if (row) return `tbody tr[data-key="${CSS.escape(row.dataset.key!)}"] .vz-series`
  const head = el.closest<HTMLElement>('.vz-sort[data-col]')
  return head ? `.vz-sort[data-col="${CSS.escape(head.dataset.col!)}"]` : null
}

/** The chart writes its legend anew with new data (`drawn`): the row or the column's head that had the focus has it afterwards. */
export function useLegendFocus(ref: RefObject<HTMLElement | null>, drawn: unknown): void {
  const last = useRef<string | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const on = (e: FocusEvent) => void (last.current = legendControl(e.target as Element))
    // Focus given up on purpose leaves its control in the document; one written over does not.
    const off = (e: FocusEvent) =>
      queueMicrotask(() => {
        if ((e.target as Element).isConnected && document.activeElement !== e.target) last.current = null
      })
    el.addEventListener('focusin', on)
    el.addEventListener('focusout', off)
    return () => {
      el.removeEventListener('focusin', on)
      el.removeEventListener('focusout', off)
    }
  }, [ref])
  // After the chart has drawn: its own layout effect runs before this one.
  useLayoutEffect(() => {
    if (last.current !== null && document.activeElement === document.body) ref.current?.querySelector<HTMLElement>(last.current)?.focus({ preventScroll: true })
  }, [ref, drawn])
}
