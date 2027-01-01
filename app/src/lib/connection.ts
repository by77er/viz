import { useSyncExternalStore } from 'react'

/**
 * Whether the API can be reached, known in one place for the whole page.
 *
 * Every request says here what became of it (api/client.ts): an answer, whatever it says, or none. One request without an answer may
 * be an accident, so the API is tried once more at once; when that has no answer either, the connection is lost. The shell then says
 * so, once for every page, and what each page shows stays (AppShell.tsx): not for a loss that is over within a second, and then long
 * enough to be read (`told`). While it is lost the API is tried every 10 s as long as
 * somebody looks at the page, and at once when the browser says that the network is back or the page is looked at again. The first
 * answer to anything ends it, and what could not be read is read again (readAgain.ts).
 */

/** How often a lost connection is tried. */
export const TRY_EVERY_MS = 10_000
/** A try without an answer for this long has none. */
export const TRY_FOR_MS = 10_000

/** From the first request without an answer to the banner that says so: what is over by then is not worth moving the page for. */
export const SAY_AFTER_MS = 1000
/** The banner stays at least this long, so that it can be read; and a page that was told of the loss has this long to read again. */
export const SAY_FOR_MS = 2000

/**
 * What the page has been told. `brief`: something had no answer less than a second ago, and may have one by now: nothing is said, here or
 * beside what could not be read. `banner`: the shell says it, and once it is no longer `lost`, for the rest of the time the banner stays, that viz answers again. `over`: it came back a moment ago, and what could not be read is being read
 * again. `no`: nothing; whatever has no answer now says so itself.
 */
export type Told = 'no' | 'brief' | 'banner' | 'over'

export interface ConnectionState {
  lost: boolean
  /** Of the loss: the browser said that the device had no network when it was last tried. That there is one is not believed before a try has shown what it is worth. */
  noNetwork: boolean
  told: Told
  /** When it last came back, by the device's clock; 0 when it has not been lost. */
  backAt: number
}

/** A small request whose answer says that the API is there (api/client.ts, `reach`). The client reports what became of it, as of every other. */
type Try = (signal: AbortSignal) => Promise<unknown>

/** The browser's word that the device has no network. Its word that there is one says nothing about viz. */
const offline = () => !navigator.onLine

export class Connection {
  private state: ConnectionState = { lost: false, noNetwork: false, backAt: 0, told: 'no' }
  private readonly listeners = new Set<() => void>()
  private ask: Try | null = null
  private trying = false
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Ends what is told now, or changes it. */
  private next: ReturnType<typeof setTimeout> | null = null
  private bannerAt = 0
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
    if (!this.state.lost) return
    this.set({ lost: false, backAt: Date.now() })
    if (this.state.told === 'banner') this.then(Math.max(0, this.bannerAt + SAY_FOR_MS - performance.now()), () => this.settle())
    // Nothing was said of it, and nothing is while the pages read again.
    else this.brief()
  }

  failed(): void {
    if (this.state.lost || !this.ask) return
    if (this.state.told === 'no') this.brief()
    void this.attempt()
  }

  /** How the API is tried, for as long as somebody is signed in. Returns what ends it. */
  tries(ask: Try): () => void {
    this.ask = ask
    // The browser says that the network went, or came back, before any request can.
    const onNetwork = () => {
      if (this.state.lost && offline()) this.set({ noNetwork: true })
      void this.attempt()
    }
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
      this.then(null)
      this.set({ lost: false, told: 'no' })
    }
  }

  private async attempt(): Promise<void> {
    if (this.trying || !this.ask) return
    this.trying = true
    const ask = this.ask
    const began = performance.now()
    const without = offline()
    await ask(AbortSignal.timeout(TRY_FOR_MS)).catch(() => {})
    this.trying = false
    // Signed out, or signed in with another key, while it was tried.
    if (this.ask !== ask) return
    // An answer to this try, or to anything else since it began, has been reported by now.
    const noNetwork = without || offline()
    if (this.answeredAt < began && this.state.lost) this.set({ noNetwork })
    if (this.answeredAt < began && !this.state.lost) {
      this.set({ lost: true, noNetwork })
      if (this.state.told === 'banner') this.then(null)
      else if (this.state.told !== 'brief') this.say()
    }
    this.plan()
  }

  /** The next try, while the connection is lost and somebody is looking. */
  private plan(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    if (this.state.lost && this.ask && document.visibilityState !== 'hidden') this.timer = setTimeout(() => void this.attempt(), TRY_EVERY_MS)
  }

  /** `what` after `ms`, in place of whatever was to come; null: nothing is. */
  private then(ms: number | null, what: () => void = () => {}): void {
    if (this.next !== null) clearTimeout(this.next)
    this.next = ms === null ? null : setTimeout(what, ms)
  }
  private brief(): void {
    this.set({ told: 'brief' })
    this.then(SAY_AFTER_MS, () => (this.state.lost ? this.say() : this.set({ told: 'no' })))
  }
  private say(): void {
    this.bannerAt = performance.now()
    this.then(null)
    this.set({ told: 'banner' })
  }
  private settle(): void {
    this.set({ told: 'over' })
    this.then(SAY_FOR_MS, () => this.set({ told: 'no' }))
  }

  private set(change: Partial<ConnectionState>): void {
    const next = { ...this.state, ...change }
    if (next.lost === this.state.lost && next.noNetwork === this.state.noNetwork && next.backAt === this.state.backAt && next.told === this.state.told) return
    this.state = next
    if (!next.lost) this.plan()
    for (const fn of [...this.listeners]) fn()
  }
}

/** The page's connection: one, as the page has one origin. */
export const CONNECTION = new Connection()

const now = () => CONNECTION.get()
export const useConnection = (): ConnectionState => useSyncExternalStore((fn) => CONNECTION.subscribe(fn), now, now)
