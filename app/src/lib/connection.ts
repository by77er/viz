import { useSyncExternalStore } from 'react'

/**
 * Whether the API can be reached, known in one place for the whole page.
 *
 * Every request says here what became of it (api/client.ts): an answer, whatever it says, or none. One request without an answer may
 * be an accident, so the API is tried once more at once; when that has no answer either, the connection is lost. The shell then says
 * so, once for every page, and what each page shows stays (AppShell.tsx). While it is lost the API is tried every 10 s as long as
 * somebody looks at the page, and at once when the browser says that the network is back or the page is looked at again. The first
 * answer to anything ends it, and what could not be read is read again (readAgain.ts).
 */

/** How often a lost connection is tried. */
export const TRY_EVERY_MS = 10_000
/** A try without an answer for this long has none. */
export const TRY_FOR_MS = 10_000

export interface ConnectionState {
  lost: boolean
  /** When it last came back, by the device's clock; 0 when it has not been lost. */
  backAt: number
}

/** A small request whose answer says that the API is there (api/client.ts, `reach`). The client reports what became of it, as of every other. */
type Try = (signal: AbortSignal) => Promise<unknown>

export class Connection {
  private state: ConnectionState = { lost: false, backAt: 0 }
  private readonly listeners = new Set<() => void>()
  private ask: Try | null = null
  private trying = false
  private timer: ReturnType<typeof setTimeout> | null = null
  /** When something last had an answer (`performance.now()`). */
  private answeredAt = -Infinity

  get(): ConnectionState {
    return this.state
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  answered(): void {
    this.answeredAt = performance.now()
    if (this.state.lost) this.set({ lost: false, backAt: Date.now() })
  }

  failed(): void {
    if (!this.state.lost) void this.attempt()
  }

  /** How the API is tried, for as long as somebody is signed in. Returns what ends it. */
  tries(ask: Try): () => void {
    this.ask = ask
    // The browser says that the network went, or came back, before any request can.
    const onNetwork = () => void this.attempt()
    const onVisible = () => {
      if (!this.state.lost) return
      if (document.visibilityState === 'hidden') this.plan()
      else void this.attempt()
    }
    addEventListener('online', onNetwork)
    addEventListener('offline', onNetwork)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      removeEventListener('online', onNetwork)
      removeEventListener('offline', onNetwork)
      document.removeEventListener('visibilitychange', onVisible)
      if (this.ask === ask) this.ask = null
      this.set({ lost: false, backAt: this.state.backAt })
    }
  }

  private async attempt(): Promise<void> {
    if (this.trying || !this.ask) return
    this.trying = true
    const ask = this.ask
    const began = performance.now()
    await ask(AbortSignal.timeout(TRY_FOR_MS)).catch(() => {})
    this.trying = false
    // Signed out, or signed in with another key, while it was tried.
    if (this.ask !== ask) return
    // An answer to this try, or to anything else since it began, has been reported by now.
    if (this.answeredAt < began) this.set({ lost: true, backAt: this.state.backAt })
    this.plan()
  }

  /** The next try, while the connection is lost and somebody is looking. */
  private plan(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    if (this.state.lost && this.ask && document.visibilityState !== 'hidden') this.timer = setTimeout(() => void this.attempt(), TRY_EVERY_MS)
  }

  private set(next: ConnectionState): void {
    if (next.lost === this.state.lost && next.backAt === this.state.backAt) return
    this.state = next
    if (!next.lost) this.plan()
    for (const fn of [...this.listeners]) fn()
  }
}

/** The page's connection: one, as the page has one origin. */
export const CONNECTION = new Connection()

const now = () => CONNECTION.get()
export const useConnection = (): ConnectionState => useSyncExternalStore((fn) => CONNECTION.subscribe(fn), now, now)
