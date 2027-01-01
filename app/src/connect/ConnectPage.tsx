import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { OAUTH_LIFETIMES, type OAuthRequestRefusal, type OAuthRequestView } from '../../../contracts/oauth'
import { WAIT } from '../explore/waiting'
import { momentText, spanWords } from '../lib/timeInput'
import { keyPrefix } from '../shell/session'
import { approve, checkKey, load, type Loaded } from './api'
import { KEY_REFUSED, NEEDS_ADMIN, PressGuard, REFUSED, addressParts, allowed, atAddress, atLimit, canMakeRoom, choices, hostParts, leftMs, limitWords, nameParts, quietFor, scopeRows, tick, withoutClaim, type Approver, type Choice, type Earlier, type Mark, type Reading, type Refusal } from './model'
import { dropSent, dropShown, keepSent, keepShown } from './tab'

/**
 * The approval page (decision D107): an application asks to act on a viz tenant, and a person says yes or no.
 *
 * - Outside the app's shell, whose links are ways out of a page that asks one question: of its bar the name stays, and the tenant once it is known.
 * - Every fact on it is control's answer to the request in the address (contracts/oauth.ts,
 *   `OAuthRequestView`); nothing is shown that was read from the address itself, which anyone can write.
 * - The key typed here stays in this page's memory until it is used, replaced or left. It is not written to storage, an
 *   address, an attribute or a log. A tab that is signed in to viz already is not asked again, with two exceptions (tab.ts).
 * - Nothing is sent to the application, and nothing is approved, without a press.
 */

const HERE = window.location.host

/**
 * A prefix for the ids this page refers to itself with. Not React's, which are the same on every load: a window that opened this
 * one can add a fragment to its address, and with an id it knows could scroll the page past the facts.
 */
const randomId = (): string => `c${Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('')}`

/** Pieces that each stay on one line where a line can hold them (connect.css). */
const Pieces = ({ of }: { of: readonly string[] }) =>
  of.map((text, i) => (
    <span className="connect-whole" key={i}>
      {text}
    </span>
  ))

/** A host name in a sentence. */
function Host({ name }: { name: string }) {
  return (
    <span className="vz-qty connect-breaks">
      <Pieces of={hostParts(name)} />
    </span>
  )
}

/**
 * An address, which may break anywhere after its host: it is read letter by letter, in the face that tells l, I and 1 apart. Its host, which
 * is what a person decides by, stands out from the rest, as in a browser's address bar.
 */
function Address({ uri, id, fact }: { uri: string; id?: string; fact?: boolean }) {
  const { before, host, after } = addressParts(uri)
  return (
    <span className="vz-qty connect-breaks connect-address" data-testid="address">
      {before}
      <span className="connect-host" id={id} data-fact={fact ? '' : undefined} data-testid="host">
        <Pieces of={host} />
      </span>
      {after}
    </span>
  )
}

/** A sentence under a value. `warn`: it is about this request being unusual, not about every request. */
function Said({ warn, children }: { warn?: boolean; children: ReactNode }) {
  return (
    <p className="vz-help" data-error={warn ? '' : undefined}>
      {warn && <span className="vz-mark" data-state="warn" />}
      {children}
    </p>
  )
}

/** A page of the documentation, in a window of its own: this one holds a request that is not answered yet. */
const Doc = ({ to, children }: { to: string; children: ReactNode }) => (
  <a className="vz-link" href={`/docs/${to}`} target="_blank" rel="noreferrer">
    {children}
  </a>
)

/** `onSeen`: the name and the return address have each been on screen. `id` names both, for the buttons that send the answer there. `onGrow`: what is under a press may have moved. */
function Facts({ id, view, onSeen, onGrow, began, counts }: { id: string; view: OAuthRequestView; onSeen: () => void; onGrow: () => void; began: Began; counts: () => boolean }) {
  const list = useRef<HTMLDListElement>(null)
  const [whole, setWhole] = useState(false)
  useEffect(() => {
    const unseen = new Set<Element>(list.current?.querySelectorAll('[data-fact]'))
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) unseen.delete(e.target)
        if (unseen.size > 0) return
        watch.disconnect()
        onSeen()
      },
      { threshold: 0.6 },
    )
    for (const e of unseen) watch.observe(e)
    return () => watch.disconnect()
    // Once per request: the facts are drawn anew when it is loaded again.
  }, [view])
  const doc = view.client.publishedOn
  const to = view.returnsTo
  const name = nameParts(view.client.name)
  const checked = Date.parse(view.checkedAt) / 1000
  const read = doc ? Date.parse(doc.readAt) / 1000 : 0
  return (
    <dl className="vz-kv connect-facts" ref={list} data-testid="facts">
      <dt>Application</dt>
      <dd>
        <bdi id={`${id}-name`} data-fact="" data-testid="client-name">
          {`\u201C${name.start !== null && !whole ? name.start : name.whole}\u201D`}
        </bdi>
        {name.start !== null && !whole && (
          <div className="vz-controls connect-under">
            <button
              type="button"
              className="vz-button"
              data-size="sm"
              {...began}
              onClick={() => {
                if (!counts()) return
                setWhole(true)
                onGrow()
              }}
              data-testid="whole-name"
            >
              Show the whole name
            </button>
          </div>
        )}
        <span className="vz-help connect-claim" data-testid="claim">
          That is what it calls itself. {doc ? 'viz has not checked it.' : 'viz does not know who made it: any program can register under any name.'}
        </span>
      </dd>
      {doc && (
        <>
          <dt>Described at</dt>
          <dd data-testid="published-on">
            <Address uri={doc.uri} />
            <Said>Whoever can put files on that site could have written it.</Said>
            {doc.stale && (
              <Said warn>
                viz could not read the address again just now. This is the copy it read <span className="vz-qty">{spanWords(Math.max(60, Math.floor((checked - read) / 60) * 60))}</span>{' '}
                earlier, at <span className="vz-qty">{momentText(Math.floor(read / 60) * 60, checked * 1000)}</span>. The description may have changed since.
              </Said>
            )}
          </dd>
        </>
      )}
      <dt>Access goes to</dt>
      <dd data-testid="returns-to">
        <Address uri={to.uri} id={`${id}-to`} fact />
        {to.otherHost && doc && (
          <Said warn>
            That is not <Host name={doc.host} />, which published the description.
          </Said>
        )}
        {to.loopback && (
          <Said>
            If the application runs on another computer: <Doc to="mcp#approve-remote">what to do</Doc>
          </Said>
        )}
      </dd>
    </dl>
  )
}

/** What ends the page, under its title: what happened, what to do, and at most one button. */
interface Ending {
  /** Null: nothing went right or wrong. */
  mark: Mark | null
  title: string
  body: ReactNode
  /** It is the outcome of something the person did, so the focus goes to it. */
  focus?: boolean
}

/** Why, in control's words: for whoever makes the application, who can mend it. */
const Reason = ({ children }: { children: ReactNode }) => (
  <p className="vz-help" data-testid="reason">
    To pass on to whoever makes the application: <span className="vz-qty connect-breaks">{children}</span>
  </p>
)

/** Asks viz again. `afterS`: not before, since it would only be refused again. */
function Again({ afterS, onPress, began }: { afterS: number | null; onPress: () => void; began: Began }) {
  const [from] = useState(() => performance.now())
  const [left, setLeft] = useState(afterS ?? 0)
  useEffect(() => {
    if (afterS === null) return
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil(afterS - (performance.now() - from) / 1000))), 250)
    return () => clearInterval(t)
  }, [afterS, from])
  return (
    <div className="vz-controls">
      <button type="button" className="vz-button" disabled={left > 0} {...began} onClick={onPress} data-testid="try-again">
        Try again
      </button>
      {afterS !== null && (
        <>
          {left > 0 && (
            <span className="vz-secondary" data-testid="again-in">
              in <span className="vz-qty">{left} s</span>
            </span>
          )}
          <span className="vz-secondary" role="status">
            {left > 0 ? '' : 'You can try again now.'}
          </span>
        </>
      )}
    </div>
  )
}

/**
 * How long the page has waited for `what`, in ms, ten times a second, once that is long enough to be said (the design system, "Waiting, by
 * duration"); null before that, and in the frame that shows what was waited for. Each wait is counted from its own start.
 */
function useWait<T extends string>(what: T | null): number | null {
  const [is, setIs] = useState<{ what: T; ms: number } | null>(null)
  useEffect(() => {
    setIs(null)
    if (what === null) return
    const from = performance.now()
    const say = () => setIs({ what, ms: performance.now() - from })
    let tick: ReturnType<typeof setInterval> | undefined
    const show = setTimeout(() => {
      say()
      tick = setInterval(say, 100)
    }, WAIT.showAfter)
    return () => {
      clearTimeout(show)
      clearInterval(tick)
    }
  }, [what])
  return is !== null && is.what === what ? is.ms : null
}

/** What the page waits for, and for how long already. `onStop`: offered once the wait is long. */
function Waiting({ what, ms, onStop }: { what: string; ms: number; onStop?: () => void }) {
  return (
    <div className="vz-progress" data-unmeasured="" data-testid="waiting">
      <div className="vz-progress-text">
        <span role="status">{what}</span>
        <span className="vz-qty" aria-hidden="true">
          {(ms / 1000).toFixed(1)} s
        </span>
        {onStop && ms >= WAIT.cancelAfter && (
          <button type="button" className="vz-progress-action" onClick={onStop} data-testid="stop-waiting">
            Stop waiting
          </button>
        )}
      </div>
    </div>
  )
}

/** A waiting line over a row of controls that are of no use meanwhile. The row keeps its place, so nothing on the page moves; hidden, it takes no press and no focus. */
function Strip({ over, children }: { over: ReactNode; children: ReactNode }) {
  return (
    <div className="connect-strip" data-waiting={over ? '' : undefined}>
      {children}
      {over}
    </div>
  )
}

/** A key by its owner's name for it and its public part. */
function KeyName({ name, prefix }: { name: string | null; prefix: string }) {
  const id = <span className="vz-qty connect-breaks">{prefix}</span>
  return name === null ? id : (
    <>
      {name} ({id})
    </>
  )
}

/** What someone without an admin's key can do. */
const NoAdminKey = () => (
  <>
    {' '}
    If you have no admin's key, ask an admin of your viz for a key for the agent instead (<Doc to="mcp#api-keys">how</Doc>).
  </>
)

/** On a control whose press may not count: when the press began, wherever it ends. For a box, on its label: most presses begin on the words. */
interface Began {
  onPointerDown: () => void
  onKeyDown: (e: KeyboardEvent) => void
}

/** What the page says at the key's field, or beside the buttons. */
interface Problem {
  message: ReactNode
  /** Marked as something that went wrong, as something to mind, or as a remark. */
  tone: 'critical' | 'warn' | 'note'
}

/** A press that does not count (model.ts, `PressGuard`) says so: the page looks the same as before it. */
const NOT_COUNTED: Record<'stray' | 'early' | 'unread', string> = {
  stray: 'That press did not count: the page had just changed under it. Press again if you mean it.',
  early: 'Nothing was approved: you pressed as the page was opening. Read who is asking and where the access goes, then press Approve.',
  unread: 'Nothing was approved: who is asking and where the access goes have not been on this screen yet. Scroll up and read them first.',
}

// Once an approval was sent and got no answer, there may be one: from then on nothing here says that nothing was approved or allowed, after "Try again" and a reload too (tab.ts).
const AGAIN = 'That press did not count. The approval you sent before may or may not have gone through. Press Approve again; it is safe to repeat.'
const NOT_COUNTED_UNANSWERED: typeof NOT_COUNTED = {
  stray: AGAIN,
  early: AGAIN,
  unread: 'That press did not count: who is asking and where the access goes have not been on this screen yet. Scroll up and read them first.',
}
const ENDS_BY_ITSELF = (
  <>
    If the approval you sent did go through, it ends by itself after <span className="vz-qty">{OAUTH_LIFETIMES.codeSeconds / 60} minutes</span>, because the application did not get its code.
  </>
)

/** The offer to end what this key approved for the application before. Not ticked: only the person knows whether another device uses it. */
function EndEarlier({ of, now, checked, onChange, began }: { of: readonly Earlier[]; now: number; checked: boolean; onChange: (on: boolean) => void; began: Began }) {
  const one = of.length === 1
  const quiet = quietFor(of, now)
  return (
    <label className="vz-check connect-choice" {...began} data-testid="earlier">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Also end the{' '}
        {one ? (
          'connection you approved on'
        ) : (
          <>
            <span className="vz-qty">{of.length}</span> connections you approved before, the latest on
          </>
        )}{' '}
        <span className="vz-qty">{momentText(Math.floor(of[0]!.approvedAt / 60_000) * 60, now)}</span>{' '}
        {quiet === null ? (
          '(used in the last hour)'
        ) : (
          <>
            (last used <span className="vz-qty">{quiet}</span> ago)
          </>
        )}
        <span className="vz-help">Keep {one ? 'it' : 'them'} if you use this application on another device too.</span>
      </span>
    </label>
  )
}

/** What there is to say about one scope, under its words. `tenant`: known once a key is. */
function aboutScope(r: Choice, tenant: string | null, mayApply: boolean | null): string {
  if (!r.held) return 'Your key does not hold this.'
  if (r.scope !== 'dashboards:apply') return ''
  const now = tenant === null || mayApply === null ? '' : mayApply ? ` ${tenant} allows this.` : ` ${tenant} does not let applications do this now.`
  return `Your colleagues see each change at once; each can be undone.${now}`
}

const said = (r: Refusal): string => `${r.detail}${r.fix ? ` ${r.fix}` : ''}`

/** Said in the notice when an approval would meet a limit of the tenant, or met one. */
function Limit({ of, tenant, room }: { of: Refusal; tenant: string; room: boolean }) {
  const words = limitWords(of, tenant)
  if (words === null) return said(of)
  return (
    <>
      {words.parts.map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <span className="vz-qty" key={i}>
            {p.qty}
          </span>
        ),
      )}
      {words.how && (
        <>
          {' '}
          (<Doc to="mcp#tokens">how</Doc>).
        </>
      )}
      {room && ' Or end the earlier connection above with this approval.'}
    </>
  )
}

/** The page has been left for the application, or for its error address: what was opened, in case it did not. */
interface Left {
  how: 'approved' | 'declined' | 'told'
  host: string
  link: string
}

export function ConnectPage({ search, first }: { search: string; first: Promise<Loaded> }) {
  const [id] = useState(randomId)
  const [reading, setReading] = useState<Reading | null>(null)
  const [approver, setApprover] = useState<Approver | null>(null)
  /** `tab`: asking about the key this tab holds; `typed`: about the one in the field. */
  const [checking, setChecking] = useState<'tab' | 'typed' | null>(null)
  const [keyProblem, setKeyProblem] = useState<Problem | null>(null)
  /** Why the key is asked for in a tab that holds one. */
  const [tabSaid, setTabSaid] = useState<ReactNode>(null)
  /** The boxes the person changed, and those that changed with them. */
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(new Map())
  /** Which others the last press changed, and why. */
  const [linked, setLinked] = useState('')
  const [endEarlier, setEndEarlier] = useState(false)
  const [approving, setApproving] = useState(false)
  /** An approval was sent and no answer came: there may be one. */
  const [unanswered, setUnanswered] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [ended, setEnded] = useState<Refusal | 'elsewhere' | null>(null)
  /** The hour is over in which control takes this request. */
  const [late, setLate] = useState(false)
  // An approval that is on its way has its answer first: control decides whether it came in time.
  const over = ended ?? (late && !approving ? 'expired' : null)
  const [left, setLeft] = useState<Left | null>(null)
  /** Declined, and the application not told: it is a website, which a press would open. */
  const [declined, setDeclined] = useState(false)
  const [show, setShow] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  /** The key that will approve. In memory only, and dropped as soon as the page has no more use for it. */
  const key = useRef('')
  const inFlight = useRef(false)
  /** Stops waiting for the approval that is on its way. */
  const giveUp = useRef<AbortController | null>(null)
  const notice = useRef<HTMLDivElement>(null)
  const guard = useRef(new PressGuard())
  const began = useRef<number | null>(null)
  /** Counts what was asked last: an answer to anything earlier is dropped. */
  const asked = useRef(0)

  const noteBegan: Began = {
    onPointerDown: () => void (began.current = performance.now()),
    onKeyDown: (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      if (!e.repeat) began.current = performance.now()
      else {
        // Held down: no press of its own, and one that did not begin on this control never counts.
        if (e.key === 'Enter') e.preventDefault()
        began.current ??= Number.NEGATIVE_INFINITY
      }
    },
  }
  /** When the press that ends now began, once. */
  const beganAt = (now: number): number => {
    const from = began.current ?? now
    began.current = null
    return from
  }
  /** Whether a press on a control other than Approve counts. One that does not says so. */
  const counts = (): boolean => {
    const now = performance.now()
    const stray = guard.current.stray(beganAt(now), now)
    setProblem((cur) => (stray ? { tone: 'note', message: NOT_COUNTED.stray } : cur?.tone === 'note' ? null : cur))
    return !stray
  }

  const waited = useWait(reading === null ? 'reading' : checking !== null ? checking : approving ? 'approving' : null)
  /** An approval is on its way, for long enough that the page says so. */
  const sending = approving && waited !== null
  const view = reading?.kind === 'request' ? reading.view : null
  /** Control's time now (ms): what it said when it answered, and the browser's running clock since. */
  const now = () => (reading?.kind === 'request' ? Date.parse(reading.view.checkedAt) + performance.now() - reading.at : Date.now())

  /** Forget the key and everything it was asked for. */
  const forget = () => {
    key.current = ''
    if (field.current) field.current.value = ''
  }

  const check = async (candidate: string, v: OAuthRequestView, from: 'tab' | 'typed') => {
    const mine = ++asked.current
    setChecking(from)
    setKeyProblem(null)
    setTabSaid(null)
    setProblem(null)
    if (from === 'tab') void keepShown(search)
    const out = await checkKey(candidate, v.request)
    if (mine !== asked.current) return
    setChecking(null)
    if (out.ok) {
      key.current = candidate
      if (from === 'typed') void keepShown(search)
      setApprover(out.approver)
      setEndEarlier(false)
      // To what was learned, not to the button: approving takes a press of its own. The title now says which viz is asked for.
      if (from === 'typed') requestAnimationFrame(() => title.current?.focus())
      return
    }
    setApprover(null)
    if (out.about === 'request' && out.refusal) {
      forget()
      dropShown()
      setEnded(out.refusal)
      return
    }
    if (out.about === 'key') {
      const why = out.refusal && out.status !== 401 ? (KEY_REFUSED[out.refusal.code] ?? `was refused: ${said(out.refusal)}`) : null
      const none = out.refusal && NEEDS_ADMIN.has(out.refusal.code) ? <NoAdminKey /> : null
      if (from === 'tab') {
        // Said about the tab's key and not at the field, which is empty.
        setTabSaid(
          <>
            The key this tab is signed in with, <KeyName name={out.name} prefix={keyPrefix(candidate)} />, {why ?? 'no longer works.'} Paste another key.{none}
          </>,
        )
        return
      }
      setKeyProblem({
        tone: 'critical',
        message: why ? (
          <>
            This key {why}
            {none && " Paste a person's key with the admin scope."}
            {none}
          </>
        ) : (
          <>
            This key was not accepted. Check that you pasted all of it: it starts with <span className="vz-qty">viz_</span> and has two parts after that, joined by an underscore. It may also be disabled or expired.
          </>
        ),
      })
      field.current?.focus()
      return
    }
    setKeyProblem({
      tone: 'critical',
      message: (
        <>
          {out.status === 0 ? (
            'viz did not answer'
          ) : (
            <>
              viz answered with an error (<span className="vz-qty">HTTP {out.status}</span>)
            </>
          )}
          , so the key was not checked.{!unanswered && ' Nothing was approved.'} Try again.
        </>
      ),
    })
  }

  const take = ({ reading: r, tab, sent }: Loaded) => {
    setReading(r)
    if (sent) setUnanswered(true)
    if (r.kind !== 'request') return
    const candidate = key.current || tab.key
    if (candidate) void check(candidate, r.view, 'tab')
    else if (tab.changed) setTabSaid('This tab showed another request before this one, so viz asks for your key again. Read this one first.')
  }

  const read = () => {
    const mine = ++asked.current
    guard.current = new PressGuard()
    setReading(null)
    setApprover(null)
    setChecking(null)
    setEnded(null)
    setLate(false)
    setDeclined(false)
    setProblem(null)
    setKeyProblem(null)
    setTabSaid(null)
    void load(search).then((got) => {
      if (mine === asked.current) take(got)
    })
  }

  useEffect(() => {
    const mine = ++asked.current
    void first.then((got) => {
      if (mine === asked.current) take(got)
    })
    // The request the page was opened with is read once; "Try again" reads it anew.
  }, [first])

  // A page brought back from the browser's memory (Back) would show an answer to an old request: load it afresh. A page
  // that is left keeps no key.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload()
    }
    const gone = () => forget()
    window.addEventListener('pageshow', shown)
    window.addEventListener('pagehide', gone)
    return () => {
      window.removeEventListener('pageshow', shown)
      window.removeEventListener('pagehide', gone)
    }
  }, [])

  // The press guard's clock starts again whenever this window comes to the front or is shown again.
  useEffect(() => {
    const settle = () => guard.current.settle(performance.now())
    const visible = () => {
      if (document.visibilityState === 'visible') settle()
    }
    window.addEventListener('focus', settle)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('focus', settle)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  const offered = approver !== null && over === null && left === null && !declined
  const wasOffered = useRef(false)
  useEffect(() => {
    const now = performance.now()
    if (offered) guard.current.settle(now)
    if (offered !== wasOffered.current) guard.current.changes(now)
    wasOffered.current = offered
  }, [offered])

  // When control would no longer take this request, the page says so and offers no approval.
  useEffect(() => {
    if (reading?.kind !== 'request') return
    const ms = leftMs(reading.view, performance.now() - reading.at)
    if (ms === null) return
    const t = setTimeout(() => setLate(true), Math.max(0, ms))
    return () => clearTimeout(t)
  }, [reading])

  const signIn = (e: FormEvent) => {
    e.preventDefault()
    if (checking || !view || !field.current) return
    const candidate = field.current.value.trim()
    if (!/^[\x21-\x7e]+$/.test(candidate)) {
      setKeyProblem({ tone: 'critical', message: candidate === '' ? 'Paste a key first.' : <>This is not a whole key. Copy it again: it starts with <span className="vz-qty">viz_</span> and has letters, digits and two underscores.</> })
      field.current.focus()
      return
    }
    // Enter in the field, or on a box beside it: that press ends here.
    began.current = null
    guard.current.asks(performance.now())
    void check(candidate, view, 'typed')
  }

  /** Leave for `link`, which control made for the address shown. In this page's place in the history: Back does not come here again. */
  const leave = (how: Left['how'], to: { host: string; uri: string }, link: string) => {
    if (!atAddress(link, to.uri)) {
      forget()
      setEnded('elsewhere')
      return
    }
    asked.current++
    forget()
    dropShown()
    setLeft({ how, host: to.host, link })
    window.location.replace(link)
  }

  /** No. A program on this device is told at once; a website only if the person presses for that, since telling it opens it. */
  const decline = () => {
    if (!view || approving || !counts()) return
    if (view.returnsTo.loopback) return leave('declined', view.returnsTo, view.decline)
    guard.current.asks(performance.now())
    asked.current++
    forget()
    dropShown()
    setChecking(null)
    setDeclined(true)
  }

  const rows = view ? choices(scopeRows(view, approver?.withheld ?? []), pressed) : []
  const chosen = allowed(rows)
  const full = approver !== null && atLimit(approver, endEarlier)

  const press = async () => {
    const now = performance.now()
    const from = beganAt(now)
    if (!view || !approver || inFlight.current || checking || chosen.length === 0 || full) return
    const why = guard.current.refuses(from, now)
    if (why) {
      setProblem({ tone: 'note', message: (unanswered ? NOT_COUNTED_UNANSWERED : NOT_COUNTED)[why] })
      return
    }
    inFlight.current = true
    setApproving(true)
    setProblem(null)
    const stop = new AbortController()
    giveUp.current = stop
    await keepSent(search)
    const out = await approve(key.current, view.request, chosen, endEarlier ? approver.earlier.map((e) => e.grant) : [], view.returnsTo.uri, stop)
    const stopped = giveUp.current === null
    giveUp.current = null
    inFlight.current = false
    setApproving(false)
    if (out.kind === 'approved' || (out.kind !== 'lost' && !unanswered)) dropSent()
    if (out.kind === 'approved') return leave('approved', view.returnsTo, out.link)
    if (out.kind === 'over' || out.kind === 'elsewhere') {
      forget()
      dropShown()
      setEnded(out.kind === 'over' ? out.refusal : 'elsewhere')
    } else if (out.kind === 'key') {
      forget()
      setApprover(null)
      setKeyProblem({ tone: 'critical', message: `Your key no longer works${unanswered ? '' : ', and nothing was approved'}. Paste another key.` })
    } else if (out.kind === 'lost') {
      setUnanswered(true)
      setProblem({ tone: stopped ? 'warn' : 'critical', message: `${stopped ? 'You stopped waiting' : 'viz did not answer'}, so the approval may or may not have gone through. Press Approve again; it is safe to repeat.` })
      // The button that was pressed is gone: on to what it led to.
      if (stopped) requestAnimationFrame(() => notice.current?.focus())
    } else {
      setApprover({ ...approver, notice: out.refusal })
      setEndEarlier(false)
    }
  }
  /** No longer wait for the approval that is on its way. It was sent, so the page goes on as after one that got no answer. */
  const stopWaiting = () => {
    // A second press here would land on "Use another key".
    guard.current.asks(performance.now())
    const stop = giveUp.current
    giveUp.current = null
    stop?.abort()
  }

  const again = (afterS: number | null) => <Again key={afterS ?? 'now'} afterS={afterS} began={noteBegan} onPress={read} />
  const returnTo = (to: { host: string }, link: string) => (
    <a className="vz-button" data-size="sm" href={link} rel="noreferrer" data-testid="return">
      Return to {to.host}
    </a>
  )

  // ---- what ends the page ----

  const nothing = unanswered ? ENDS_BY_ITSELF : 'Nothing was allowed.'
  let end: Ending | null = null
  if (left?.how === 'approved') {
    end = {
      mark: 'ok',
      title: `The application can now use ${approver?.tenant ?? 'your viz'}`,
      focus: true,
      body: (
        <>
          <p>
            For up to <span className="vz-qty">{OAUTH_LIFETIMES.grantDays} days</span>. <Doc to="mcp#tokens">You can end it sooner.</Doc>
          </p>
          <p>If your browser does not go back by itself, use this link within <span className="vz-qty">{OAUTH_LIFETIMES.codeSeconds / 60} minutes</span>:</p>
          <div className="vz-controls">{returnTo(left, left.link)}</div>
          <p className="vz-secondary" data-size="sm">It carries the code: give it only to the application that asks for it.</p>
        </>
      ),
    }
  } else if (left) {
    end = {
      mark: null,
      title: left.how === 'told' ? 'Going back to the application' : unanswered ? 'Declined' : 'Declined. Nothing was allowed.',
      focus: true,
      body: (
        <>
          <p>If your browser does not go back by itself, use this link, or close this page.</p>
          <div className="vz-controls">{returnTo(left, left.link)}</div>
        </>
      ),
    }
  } else if (declined && view) {
    end = {
      mark: null,
      title: unanswered ? 'Declined' : 'Declined. Nothing was allowed.',
      focus: true,
      body: (
        <>
          {unanswered && <p>{ENDS_BY_ITSELF}</p>}
          <p>You can close this page. The application has not been told; telling it opens its site.</p>
          <div className="vz-controls">
            <button type="button" className="vz-button" data-size="sm" {...noteBegan} onClick={() => counts() && leave('told', view.returnsTo, view.decline)} data-testid="tell">
              Tell {view.returnsTo.host}
            </button>
          </div>
        </>
      ),
    }
  } else if (over === 'expired') {
    end = {
      mark: 'warn',
      title: 'This page is too old to approve on',
      focus: true,
      body: (
        <>
          <p>viz read the application's description more than an hour ago, and it may have changed since. {nothing} Try again, and viz reads it anew.</p>
          {again(null)}
        </>
      ),
    }
  } else if (over === 'elsewhere') {
    end = { mark: 'critical', title: 'Stopped: the address changed', focus: true, body: <p>viz answered with a different address from the one shown here, so nothing was opened. Close this page and tell whoever runs your viz.</p> }
  } else if (over) {
    end =
      over.code === 'already-approved'
        ? { mark: 'ok', title: 'This was approved already', focus: true, body: <p>Nothing more was allowed. Go back to the application. If it is not connected, connect again from there.</p> }
        : {
            mark: 'warn',
            title: 'This request can no longer be approved',
            focus: true,
            body: (
              <>
                <p>{nothing} Connect again from the application.</p>
                <Reason>{over.detail}</Reason>
              </>
            ),
          }
  } else if (reading?.kind === 'nothing') {
    end = {
      mark: null,
      title: 'Nothing is asking to connect',
      body: (
        <p>
          An application opens this page when it wants to use your viz. Start from the application: add viz to it as an MCP server, at{' '}
          <span className="vz-qty connect-breaks">{`${window.location.origin}/mcp`}</span>. <Doc to="mcp#clients">How to set up yours</Doc>
        </p>
      ),
    }
  } else if (reading?.kind === 'updating' || reading?.kind === 'unread') {
    end = {
      mark: 'warn',
      title: reading.kind === 'updating' ? 'viz is being updated' : reading.status === 0 ? 'viz did not answer' : 'The request could not be read',
      body: (
        <>
          <p>
            {reading.kind === 'updating' ? (
              <>{nothing} Try again in a minute or two.</>
            ) : reading.status === 0 ? (
              <>{nothing} Check your connection and try again.</>
            ) : (
              <>
                viz answered with an error (<span className="vz-qty">HTTP {reading.status}</span>). {nothing} Try again. If it keeps failing, tell whoever runs your viz the time.
              </>
            )}
          </p>
          {again(null)}
        </>
      ),
    }
  } else if (reading?.kind === 'refused') {
    const p = reading.problem
    const known = REFUSED[p.code] as (typeof REFUSED)[OAuthRequestRefusal] | undefined
    const tell = p.tell && atAddress(p.tell.link, p.tell.uri) ? p.tell : null
    const refusal = unanswered ? withoutClaim(known?.text ?? '') : (known?.text ?? 'Nothing was allowed.')
    end = {
      mark: known?.mark ?? 'critical',
      title: known?.title ?? 'This request cannot be approved',
      body: (
        <>
          {refusal !== '' && <p data-testid="text">{refusal}</p>}
          {unanswered && <p>{ENDS_BY_ITSELF}</p>}
          {known?.mark === 'warn' ? (
            again(reading.retryAfterS)
          ) : tell ? (
            <div className="vz-controls">
              <button type="button" className="vz-button" data-size="sm" {...noteBegan} onClick={() => counts() && leave('told', tell, tell.link)} data-testid="tell">
                Return to {tell.host}
              </button>
            </div>
          ) : null}
          {known?.mark !== 'warn' && <Reason>{p.detail}</Reason>}
        </>
      ),
    }
  }
  const focusEnd = end?.focus === true
  useEffect(() => {
    if (focusEnd) title.current?.focus()
  }, [focusEnd, end?.title])

  // ---- the request ----

  const asking = checking === 'tab'
  const answers = (first: ReactNode) => (
    <div className="vz-controls connect-answers">
      {first}
      <button type="button" className="vz-button" aria-describedby={`${id}-name ${id}-to`} disabled={sending} {...noteBegan} onClick={decline} data-testid="decline">
        Decline
      </button>
    </div>
  )
  return (
    <>
      <header className="vz-nav">
        <span className="vz-nav-name">viz</span>
        {approver && (
          <span className="vz-nav-end vz-secondary connect-tenant" title={`Your key belongs to the tenant ${approver.tenant}`} data-testid="tenant">
            {approver.tenant}
          </span>
        )}
      </header>
      <main className="vz-page connect" aria-busy={reading === null} data-testid="connect">
        <header className="vz-page-head">
          <div>
            <h1 className="vz-page-title" id={`${id}-title`} ref={title} tabIndex={-1} data-testid="title">
              {end?.mark && <span className="vz-mark" data-state={end.mark} />}
              {end ? end.title : `An application asks to use ${approver?.tenant ?? 'your viz'}`}
            </h1>
            {view && !end && (
              <p className="vz-page-sub connect-rule" data-testid="rule">
                Approve only if you started this yourself, just now: anyone can send you a link to this page. Approving gives access to{' '}
                {view.returnsTo.loopback ? (
                  'a program on this device.'
                ) : (
                  <>
                    whoever runs <Host name={view.returnsTo.host} />: go on only if you know it.
                  </>
                )}
              </p>
            )}
          </div>
        </header>

        {reading === null && waited !== null && <Waiting what="Loading the request." ms={waited} />}

        {end && (
          <div className="vz-section connect-end" data-testid="end" data-mark={end.mark ?? undefined}>
            {end.body}
            {problem?.tone === 'note' && (
              <div className="vz-notice" role="status" data-testid="notice">
                <p>{problem.message}</p>
              </div>
            )}
          </div>
        )}

        {view && !end && (
          <>
            <Facts id={id} view={view} onSeen={() => guard.current.seen()} onGrow={() => guard.current.changes(performance.now())} began={noteBegan} counts={counts} />

            <fieldset className="vz-field connect-scopes" aria-describedby={`${id}-terms`} data-testid="scopes">
              <legend>
                <h2 className="vz-section-title">Allow it to</h2>
              </legend>
              <div className="vz-stack">
                {rows.map((r) => {
                  const about = aboutScope(r, approver?.tenant ?? null, approver?.mayApply ?? null)
                  return (
                    <label className="vz-check connect-choice" key={r.scope} {...noteBegan}>
                      <input
                        type="checkbox"
                        checked={r.on}
                        disabled={!r.held}
                        onChange={(e) => {
                          // While the approval is on its way the boxes stay as they were sent.
                          if (approving || !counts()) return
                          const on = e.target.checked
                          const { changed, said } = tick(rows, r.scope, on)
                          setPressed((cur) => new Map([...cur, ...changed.map((s) => [s, on] as const)]))
                          setLinked(said)
                        }}
                        data-scope={r.scope}
                      />
                      <span>
                        {r.words}
                        {about && <span className="vz-help">{about}</span>}
                      </span>
                    </label>
                  )
                })}
              </div>
              <span className="vz-secondary connect-linked" data-size="sm" role="status" data-testid="linked">
                {linked}
              </span>
              <p className="vz-help" id={`${id}-terms`}>
                For up to <span className="vz-qty">{OAUTH_LIFETIMES.grantDays} days</span>. <Doc to="mcp#tokens">You can end it sooner.</Doc>
              </p>
            </fieldset>

            <section className="vz-section" aria-label="Your key" aria-busy={checking !== null} data-testid="your-key">
              {approver || asking ? (
                <>
                  <Strip
                    over={
                      sending ? (
                        <Waiting what="Approving." ms={waited} onStop={stopWaiting} />
                      ) : (
                        approver && asking && waited !== null && <Waiting what="Checking your key." ms={waited} />
                      )
                    }
                  >
                    <div className="vz-controls connect-who">
                      {!approver && waited !== null && <Waiting what="Checking your key." ms={waited} />}
                      <span role="status" data-testid="key">
                        {approver === null ? null : approver.name == null ? (
                          <>
                            Signed in with <KeyName name={null} prefix={approver.prefix} />
                          </>
                        ) : (
                          <>
                            Signed in as {approver.name}
                            <span className="connect-handle">
                              {' '}
                              (<span className="vz-qty">{approver.prefix}</span>)
                            </span>
                          </>
                        )}
                      </span>
                      <button
                        type="button"
                        className="vz-button"
                        data-size="sm"
                        {...noteBegan}
                        onClick={() => {
                          if (approving || !counts()) return
                          guard.current.asks(performance.now())
                          asked.current++
                          forget()
                          setChecking(null)
                          setApprover(null)
                          setProblem(null)
                          requestAnimationFrame(() => field.current?.focus())
                        }}
                        data-testid="another-key"
                      >
                        Use another key
                      </button>
                    </div>
                  </Strip>
                  {approver && approver.earlier.length > 0 && (
                    <EndEarlier of={approver.earlier} now={now()} checked={endEarlier} onChange={(on) => !approving && counts() && setEndEarlier(on)} began={noteBegan} />
                  )}
                  {answers(
                    // No id and no name: an address could otherwise move the focus here with its fragment.
                    <button
                      type="button"
                      className="vz-button"
                      data-tone="blue"
                      disabled={!approver || asking || chosen.length === 0 || full}
                      aria-busy={approving}
                      aria-describedby={`${id}-title ${id}-name ${id}-to ${id}-terms`}
                      {...noteBegan}
                      onClick={() => void press()}
                      data-testid="approve"
                    >
                      Approve
                    </button>,
                  )}
                </>
              ) : (
                <form className="vz-stack" method="post" noValidate onSubmit={signIn}>
                  {tabSaid && (
                    <div className="vz-notice" role="status" data-testid="tab-key">
                      <span className="vz-mark" data-state="warn" />
                      <p>{tabSaid}</p>
                    </div>
                  )}
                  <div className="vz-field">
                    <label className="vz-label" htmlFor={`${id}-key`}>
                      Your API key
                    </label>
                    {/* Not a controlled field: React would write each keystroke into the element's attribute. It has no name, so no form can send it. */}
                    <input
                      ref={field}
                      id={`${id}-key`}
                      className="vz-input"
                      data-mono=""
                      type={show ? 'text' : 'password'}
                      onInput={() => keyProblem && setKeyProblem(null)}
                      aria-invalid={keyProblem ? true : undefined}
                      aria-describedby={`${id}-key-help`}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      data-testid="key-field"
                    />
                    {keyProblem ? (
                      <p className="vz-help" data-error="" id={`${id}-key-help`} role="alert" data-testid="key-error">
                        <span className="vz-mark" data-state="critical" />
                        {keyProblem.message}
                      </p>
                    ) : (
                      <span className="vz-help" id={`${id}-key-help`}>
                        A person's key with the admin scope, not an agent's. It goes only to <Host name={HERE} /> and is not stored. Signing in approves nothing yet.
                      </span>
                    )}
                  </div>
                  <Strip over={checking === 'typed' && waited !== null && <Waiting what="Checking your key." ms={waited} />}>
                    <label className="vz-check" {...noteBegan}>
                      <input type="checkbox" checked={show} onChange={(e) => counts() && setShow(e.target.checked)} />
                      Show the key
                    </label>
                  </Strip>
                  {answers(
                    <button type="submit" className="vz-button" data-tone="blue" aria-busy={checking === 'typed'} data-testid="sign-in">
                      Sign in
                    </button>,
                  )}
                </form>
              )}
              {approver && chosen.length === 0 && (
                <p className="vz-help" role="status" data-testid="nothing-chosen">
                  Choose at least one thing to allow.
                </p>
              )}
              {full && approver?.notice && (
                <div className="vz-notice" role="alert" data-testid="limit">
                  <span className="vz-mark" data-state="warn" />
                  <p>
                    <Limit of={approver.notice} tenant={approver.tenant} room={canMakeRoom(approver)} />
                  </p>
                  <button
                    type="button"
                    className="vz-button"
                    data-size="sm"
                    {...noteBegan}
                    onClick={() => {
                      if (approving || asking || !counts()) return
                      guard.current.asks(performance.now())
                      void check(key.current, view, 'tab')
                    }}
                    data-testid="check-again"
                  >
                    Check again
                  </button>
                </div>
              )}
              {problem && (
                <div className="vz-notice" ref={notice} tabIndex={-1} role={problem.tone === 'note' ? 'status' : 'alert'} data-testid="notice">
                  {problem.tone !== 'note' && <span className="vz-mark" data-state={problem.tone} />}
                  <p>{problem.message}</p>
                </div>
              )}
              <p className="vz-secondary" data-size="sm" data-testid="closing">
                {approving ? (
                  'Closing this page may not stop the approval.'
                ) : unanswered ? (
                  <>Decline, or close this page. {ENDS_BY_ITSELF}</>
                ) : (
                  'Decline, or close this page: nothing is allowed.'
                )}
              </p>
            </section>
          </>
        )}
      </main>
    </>
  )
}
