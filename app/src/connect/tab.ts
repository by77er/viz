import { KEY_STORE } from '../shell/session'

/**
 * What the approval page takes from its tab (decision D107): the key, if the tab is signed in to viz, so that a person who is signed in is not
 * asked again. Read, never written here: approving signs nobody in.
 *
 * It is not taken where the page of somebody else could have changed the request while a person was reading it. This page would then look
 * as it did a moment ago, signed in and ready, and another application would get the approval. There the person gives the
 * key again, for the request in front of them:
 *
 * - in a window that another page opened: the browser gave it a copy of what the tab before it held, and that page can send it
 *   to another address at any time;
 * - in a tab that showed another request before, to which there was no answer. A window that was opened from this tab earlier can
 *   send it to another address too, and nothing in this page shows that there is one.
 */
export interface TabKey {
  /** Empty: ask for it. */
  key: string
  /** The tab holds a key, and showed another request before this one. */
  changed: boolean
}

/** The request this tab showed, until it is answered: a hash of its query, since only "is it the same" is asked of it. */
const SHOWN = 'viz.connect'

async function hash(search: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(search)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function tabKey(search: string): Promise<TabKey> {
  try {
    const key = sessionStorage.getItem(KEY_STORE) ?? ''
    if (key === '') return { key, changed: false }
    const shown = sessionStorage.getItem(SHOWN)
    const changed = shown !== null && shown !== (await hash(search))
    return { key: changed || window.opener !== null ? '' : key, changed }
  } catch {
    // No storage, or no hash (a page that did not come over https): asked for, as in any tab that is not signed in.
    return { key: '', changed: false }
  }
}

/** The person has given the key for the request of `search`: here, or by being signed in. */
export async function keepShown(search: string): Promise<void> {
  try {
    if (sessionStorage.getItem(KEY_STORE) !== null) sessionStorage.setItem(SHOWN, await hash(search))
  } catch {
    // Not kept: the next request in this tab is then not known to be another one.
  }
}

/** The request for which an approval was sent from this tab, until viz says what became of it: a hash, as above. */
const SENT = 'viz.connect.sent'

/** Whether an approval of the request of `search` was sent from this tab and has no answer: the page was loaded again meanwhile, or none came. There may be one. */
export async function wasSent(search: string): Promise<boolean> {
  try {
    const sent = sessionStorage.getItem(SENT)
    return sent !== null && sent === (await hash(search))
  } catch {
    return false
  }
}

/** An approval of the request of `search` goes out now. */
export async function keepSent(search: string): Promise<void> {
  try {
    sessionStorage.setItem(SENT, await hash(search))
  } catch {
    // Not kept: the page that is loaded again says what it says to everybody.
  }
}

/** viz said what became of it. */
export function dropSent(): void {
  try {
    sessionStorage.removeItem(SENT)
  } catch {
    // Nothing was kept.
  }
}

/** The request was answered, or can be answered no more: the next one in this tab does not take its place. */
export function dropShown(): void {
  try {
    sessionStorage.removeItem(SHOWN)
  } catch {
    // Nothing was kept.
  }
}
