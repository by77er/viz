/**
 * A query that is typed and not run, over a reload of its tab. It is written down when the page goes and read when it is back, so a
 * keystroke costs nothing; signing out forgets it (shell/session.tsx). `of` is the query the address named: under another one the
 * typed text means nothing.
 */
export interface Draft {
  of: string
  text: string
}

const STORE = 'viz.draft'

export function readDraft(committed: string): Draft | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Partial<Draft> | null
    return v?.of === committed && typeof v.text === 'string' ? { of: committed, text: v.text } : null
  } catch {
    return null
  }
}

/** Keeps `text` typed over the query `committed`, or nothing when it is that query. */
export function keepDraft(committed: string, text: string): void {
  try {
    if (text === committed) sessionStorage.removeItem(STORE)
    else sessionStorage.setItem(STORE, JSON.stringify({ of: committed, text }))
  } catch {
    // Storage is not available: the query is lost with the page.
  }
}

export function forgetDraft(): void {
  try {
    sessionStorage.removeItem(STORE)
  } catch {
    // Nothing was kept.
  }
}
