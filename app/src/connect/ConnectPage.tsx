import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { OAUTH_LIFETIMES, type OAuthRequestView } from '../../../contracts/oauth'
import { useWaiting } from '../explore/waiting'
import { momentText, spanWords } from '../lib/timeInput'
import { keyPrefix } from '../shell/session'
import { approve, checkKey, load, type Loaded } from './api'
import { KEY_REFUSED, PressGuard, REFUSED_TITLE, REFUSED_WHY, addressParts, allowed, atAddress, choices, hostParts, leftMs, quietFor, scopeRows, tick, type Approver, type Choice, type Earlier, type Reading, type Refusal } from './model'
import { dropShown, keepShown, type TabKey } from './tab'

/**
 * The approval page (decision D107): an application asks to act on a viz tenant, and a person says yes or no.
 *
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

/** A host name: a value of its own, or `said` in a sentence. */
function Host({ name, said }: { name: string; said?: boolean }) {
  return (
    <span className={said ? 'vz-qty connect-breaks' : 'vz-num'} data-testid={said ? undefined : 'host'}>
      <Pieces of={hostParts(name)} />
    </span>
  )
}

/** An address, which may break anywhere after its host: it is read letter by letter, in the face that tells l, I and 1 apart. */
function Address({ uri }: { uri: string }) {
  const { before, host, after } = addressParts(uri)
  return (
    <span className="vz-qty connect-breaks" data-testid="address">
      {before}
      <Pieces of={host} />
      {after}
    </span>
  )
}

/** A sentence under a value. `warn`: it is about this request being unusual, not about every request. */
function Said({ warn, children }: { warn?: boolean; children: ReactNode }) {
  return (
    <span className="vz-help" data-error={warn ? '' : undefined}>
      {warn && <span className="vz-mark" data-state="warn" />}
      {children}
    </span>
  )
}

/** `onSeen`: the name and the return address have each been on screen. `id` names both, for the buttons that send the answer there. */
function Facts({ id, view, onSeen }: { id: string; view: OAuthRequestView; onSeen: () => void }) {
  const list = useRef<HTMLDListElement>(null)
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
  const checked = Date.parse(view.checkedAt) / 1000
  const read = doc ? Date.parse(doc.readAt) / 1000 : 0
  return (
    <dl className="vz-kv connect-facts" ref={list} data-testid="facts">
      <dt>Application</dt>
      <dd>
        <bdi id={`${id}-name`} data-fact="" data-testid="client-name">
          {view.client.name}
        </bdi>
        <Said>The name the application gives itself. viz has not checked it.</Said>
      </dd>
      {doc && (
        <>
          <dt>Published on</dt>
          <dd data-testid="published-on">
            <Host name={doc.host} />
            <Said>
              <Address uri={doc.uri} />
            </Said>
            <Said>
              viz read the application's description there. That shows only where it is published. Anyone who can put files on <Host name={doc.host} said /> could have written it.
            </Said>
            {doc.stale && (
              <Said warn>
                viz could not read the address again just now. This is the copy it read <span className="vz-qty">{spanWords(Math.max(60, Math.floor((checked - read) / 60) * 60))}</span>{' '}
                earlier, at <span className="vz-qty">{momentText(Math.floor(read / 60) * 60, checked * 1000)}</span>. The description may have changed since.
              </Said>
            )}
          </dd>
        </>
      )}
      <dt>Returns to</dt>
      <dd data-testid="returns-to">
        <span id={`${id}-to`} data-fact="">
          <Host name={to.host} />
        </span>
        <Said>
          <Address uri={to.uri} />
        </Said>
        {to.loopback ? (
          <Said>
            That is a program on this device
            {doc && (
              <>
                , not <Host name={doc.host} said />
              </>
            )}
            . Any program listening on that port can receive the approval code.
          </Said>
        ) : (
          <Said warn={to.otherHost}>
            {to.otherHost && doc && (
              <>
                That is not <Host name={doc.host} said />, which published the description.{' '}
              </>
            )}
            Whoever runs that site receives the approval code.
          </Said>
        )}
      </dd>
    </dl>
  )
}

/** Something that ends the page: a mark, what happened, what to do, and at most one button. */
function End({ state, title, children, action, focus }: { state: 'critical' | 'ok' | 'unknown'; title: string; children: ReactNode; action?: ReactNode; focus?: boolean }) {
  const at = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (focus) at.current?.focus()
  }, [focus])
  return (
    <div className="vz-empty" data-testid="end" data-state={state}>
      <p className="vz-empty-title" ref={at} tabIndex={-1}>
        <span className="vz-mark" data-state={state === 'unknown' ? undefined : state} />
        {title}
      </p>
      {children}
      {action && <div className="vz-controls">{action}</div>}
    </div>
  )
}

/** A key by its owner's name for it and its public part. */
function KeyName({ name, prefix }: { name: string | null; prefix: string }) {
  const id = <span className="vz-qty">{prefix}</span>
  return name === null ? id : (
    <>
      {name} ({id})
    </>
  )
}

/** On a control whose press may not count: when the press began, wherever it ends. */
interface Began {
  onPointerDown: () => void
  onKeyDown: (e: KeyboardEvent) => void
}

/** What the page says at the key's field, or beside the buttons. */
interface Problem {
  message: string
  /** Marked as something that went wrong, or as a remark. */
  tone: 'critical' | 'note'
}

/** A press that does not count (model.ts, `PressGuard`) says so: the page looks the same as before it. */
const NOT_COUNTED = {
  stray: 'That press did not count: the page had just changed under it. Press again if you mean it.',
  early: 'Nothing was approved: you pressed as the page was opening. Read who is asking and where the answer goes, then press Approve.',
  unread: 'Nothing was approved: who is asking and where the answer goes have not been on this screen yet. Scroll up and read them first.',
} as const

/** The offer to end what this key approved for the application before. Not ticked: only the person knows whether another device uses it. */
function EndEarlier({ of, now, checked, disabled, onChange, began }: { of: readonly Earlier[]; now: number; checked: boolean; disabled: boolean; onChange: (on: boolean) => void; began: Began }) {
  const one = of.length === 1
  const quiet = quietFor(of, now)
  return (
    <label className="vz-check connect-choice" data-testid="earlier">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} {...began} />
      <span>
        End your{' '}
        {one ? (
          'earlier connection with this application, approved'
        ) : (
          <>
            <span className="vz-qty">{of.length}</span> earlier connections with this application, the latest approved
          </>
        )}{' '}
        <span className="vz-qty">{momentText(Math.floor(of[0]!.approvedAt / 60_000) * 60, now)}</span>{' '}
        <span className="vz-help">
          {quiet === null ? (
            'Active in the last hour'
          ) : (
            <>
              Last active about <span className="vz-qty">{quiet}</span> ago
            </>
          )}
          . Leave {one ? 'it' : 'them'} if you also use the application on {one ? 'another device' : 'other devices'}.
        </span>
      </span>
    </label>
  )
}

/** What there is to say about one scope, after its id. */
const aboutScope = (r: Choice): string =>
  !r.held ? '. Your key does not hold this.' : `${r.brings ? `. ${r.brings}` : ''}${r.scope === 'dashboards:apply' ? ' Your colleagues see each change at once.' : ''}`

const said = (r: Refusal): string => `${r.detail}${r.fix ? ` ${r.fix}` : ''}`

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
  const [over, setOver] = useState<Refusal | 'expired' | 'elsewhere' | null>(null)
  const [left, setLeft] = useState<Left | null>(null)
  const [show, setShow] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const yourKey = useRef<HTMLElement>(null)
  /** The key that will approve. In memory only, and dropped as soon as the page has no more use for it. */
  const key = useRef('')
  const inFlight = useRef(false)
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

  const wait = useWaiting(reading === null || checking === 'tab')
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
      if (out.approver.notice) setProblem({ tone: 'critical', message: said(out.approver.notice) })
      // To what was learned, not to the button: approving takes a press of its own.
      if (from === 'typed') requestAnimationFrame(() => yourKey.current?.focus())
      return
    }
    if (out.about === 'request' && out.refusal) {
      forget()
      dropShown()
      setOver(out.refusal)
      return
    }
    if (out.about === 'key') {
      const why = out.refusal && out.status !== 401 ? (KEY_REFUSED[out.refusal.code] ?? `was refused: ${said(out.refusal)}`) : null
      if (from === 'tab') {
        // Said about the tab's key and not at the field, which is empty.
        setTabSaid(
          <>
            The key this tab is signed in with, <KeyName name={out.name} prefix={keyPrefix(candidate)} />, {why ?? 'no longer works.'} Paste another key.
          </>,
        )
        return
      }
      setKeyProblem({
        tone: 'critical',
        message: why
          ? `This key ${why}`
          : 'This key was not accepted. Check that you pasted all of it: it starts with viz_ and has two parts after that, joined by an underscore. It may also be disabled or expired.',
      })
      field.current?.focus()
      return
    }
    setKeyProblem({ tone: 'critical', message: `${out.status === 0 ? 'viz did not answer' : `viz answered with an error (HTTP ${out.status})`}, so the key was not checked. Nothing was approved. Try again.` })
  }

  const take = ({ reading: r, tab }: Loaded) => {
    setReading(r)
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
    setUnanswered(false)
    setOver(null)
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
  const offered = approver !== null && over === null && left === null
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
    const t = setTimeout(() => setOver((cur) => cur ?? 'expired'), Math.max(0, ms))
    return () => clearTimeout(t)
  }, [reading])

  const signIn = (e: FormEvent) => {
    e.preventDefault()
    if (checking || !view || !field.current) return
    const candidate = field.current.value.trim()
    if (!/^[\x21-\x7e]+$/.test(candidate)) {
      setKeyProblem({ tone: 'critical', message: candidate === '' ? 'Paste a key first.' : 'This is not a whole key. Copy it again: it starts with viz_ and has letters, digits and two underscores.' })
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
      setOver('elsewhere')
      return
    }
    asked.current++
    forget()
    dropShown()
    setLeft({ how, host: to.host, link })
    window.location.replace(link)
  }

  const rows = view ? choices(scopeRows(view, approver?.withheld ?? []), pressed) : []
  const chosen = allowed(rows)

  const press = async () => {
    const now = performance.now()
    const from = beganAt(now)
    if (!view || !approver || inFlight.current || chosen.length === 0) return
    const why = guard.current.refuses(from, now)
    if (why) {
      setProblem({ tone: 'note', message: NOT_COUNTED[why] })
      return
    }
    inFlight.current = true
    setApproving(true)
    setProblem(null)
    const out = await approve(key.current, view.request, chosen, endEarlier ? approver.earlier.map((e) => e.grant) : [], view.returnsTo.uri)
    inFlight.current = false
    setApproving(false)
    if (out.kind === 'approved') return leave('approved', view.returnsTo, out.link)
    if (out.kind === 'over' || out.kind === 'elsewhere') {
      forget()
      dropShown()
      setOver(out.kind === 'over' ? out.refusal : 'elsewhere')
    } else if (out.kind === 'key') {
      forget()
      setApprover(null)
      setKeyProblem({ tone: 'critical', message: 'Your key no longer works, and nothing was approved. Paste another key.' })
    } else if (out.kind === 'lost') {
      setUnanswered(true)
      setProblem({ tone: 'critical', message: 'viz did not answer, so the approval may or may not have gone through. Press Approve again; it is safe to repeat.' })
    } else {
      setProblem({ tone: 'critical', message: said(out.refusal) })
    }
  }

  // ---- what ends the page ----

  let end: ReactNode = null
  if (left) {
    end = (
      <End
        state={left.how === 'approved' ? 'ok' : 'unknown'}
        title={{ approved: 'Approved', declined: 'Declined', told: 'Going back to the application' }[left.how]}
        focus
        action={
          <a className="vz-button" data-size="sm" href={left.link} rel="noreferrer" data-testid="return">
            Return to {left.host}
          </a>
        }
      >
        <p>
          {left.how === 'approved' ? (
            <>
              The application gets its approval code at the address it asked for. If nothing happens, use this link within <span className="vz-qty">{OAUTH_LIFETIMES.codeSeconds / 60} minutes</span>. It carries
              the code: give it to nobody.
            </>
          ) : (
            'If nothing happens, use this link, or close this page.'
          )}
        </p>
      </End>
    )
  } else if (over === 'expired') {
    end = (
      <End
        state="critical"
        title="This request is too old to approve"
        focus
        action={
          <button type="button" className="vz-button" data-size="sm" onClick={read} data-testid="load-again">
            Try again
          </button>
        }
      >
        <p>viz read the application's description more than an hour ago, and it may have changed since. Nothing was approved. Try again, and viz reads it anew.</p>
      </End>
    )
  } else if (over === 'elsewhere') {
    end = (
      <End state="critical" title="Stopped: the address changed" focus>
        <p>viz answered with a different address from the one shown here, so nothing was opened. Close this page and tell your viz administrator.</p>
      </End>
    )
  } else if (over) {
    end = (
      <End state="critical" title={over.code === 'already-approved' ? 'This request was approved already' : 'This request can no longer be approved'} focus>
        <p>{over.detail}</p>
        {over.fix && <p>{over.fix}</p>}
      </End>
    )
  } else if (reading?.kind === 'nothing') {
    end = (
      <End state="unknown" title="Nothing is asking to connect">
        <p>
          An application opens this page when it wants to connect to viz. Start from the application: add viz to it as an MCP server, at <Address uri={`${window.location.origin}/mcp`} />.
        </p>
      </End>
    )
  } else if (reading?.kind === 'updating' || reading?.kind === 'unread') {
    const why =
      reading.kind === 'updating'
        ? { title: 'viz is being updated', text: 'Try again in a minute or two.' }
        : reading.status === 0
          ? { title: 'viz did not answer', text: 'Nothing was approved. Check your connection and try again.' }
          : {
              title: 'The request could not be read',
              text: (
                <>
                  viz answered with an error (HTTP <span className="vz-qty">{reading.status}</span>). Nothing was approved. Try again. If it keeps failing, tell your viz administrator the time.
                </>
              ),
            }
    end = (
      <End
        state="critical"
        title={why.title}
        action={
          <button type="button" className="vz-button" data-size="sm" onClick={read} data-testid="try-again">
            Try again
          </button>
        }
      >
        <p>{why.text}</p>
      </End>
    )
  } else if (reading?.kind === 'refused') {
    const p = reading.problem
    const retry = p.code === 'client-document-unavailable' || p.code === 'too-many-requests'
    end = (
      <End
        state="critical"
        title={REFUSED_TITLE[p.code] ?? 'This request cannot be approved'}
        action={
          p.tell && atAddress(p.tell.link, p.tell.uri) ? (
            <button type="button" className="vz-button" data-size="sm" onClick={() => leave('told', p.tell!, p.tell!.link)} data-testid="tell">
              Return to {p.tell.host}
            </button>
          ) : retry ? (
            <button type="button" className="vz-button" data-size="sm" onClick={read} data-testid="try-again">
              Try again
            </button>
          ) : undefined
        }
      >
        {REFUSED_WHY[p.code] && <p data-testid="why">{REFUSED_WHY[p.code]}</p>}
        <p data-testid="detail">{p.detail}</p>
        {p.fix && <p data-testid="fix">{p.fix}</p>}
      </End>
    )
  }

  // ---- the request ----

  const asking = checking === 'tab'
  return (
    <main className="vz-page connect" aria-busy={reading === null} data-testid="connect">
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title">Request to connect to viz</h1>
          {view && !end && (
            <p className="vz-page-sub" data-testid="rule">
              Approve only a connection you started yourself, in the application you mean to connect. Anyone can make a link to this page and send it to you.
            </p>
          )}
        </div>
      </header>

      {reading === null && wait.shown && (
        <div className="vz-progress" data-unmeasured="" data-testid="reading">
          <div className="vz-progress-text">
            <span role="status">Loading the request.</span>
            <span className="vz-qty" aria-hidden="true">
              {(wait.elapsedMs / 1000).toFixed(1)} s
            </span>
          </div>
        </div>
      )}

      {end}

      {view && !end && (
        <>
          <Facts id={id} view={view} onSeen={() => guard.current.seen()} />

          <fieldset className="vz-field connect-scopes" aria-describedby={`${id}-terms`} data-testid="scopes">
            <legend className="vz-section-title">Allow it to</legend>
            <div className="vz-stack">
              {rows.map((r) => (
                <label className="vz-check connect-choice" key={r.scope}>
                  <input
                    type="checkbox"
                    checked={r.on}
                    disabled={!r.held || approving}
                    onChange={(e) => {
                      const on = e.target.checked
                      const { changed, said } = tick(rows, r.scope, on)
                      setPressed((cur) => new Map([...cur, ...changed.map((s) => [s, on] as const)]))
                      setLinked(said)
                    }}
                    data-scope={r.scope}
                  />
                  <span>
                    {r.words}{' '}
                    <span className="vz-help">
                      <span className="vz-qty">{r.scope}</span>
                      {aboutScope(r)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <span className="vz-secondary connect-linked" data-size="sm" role="status" data-testid="linked">
              {linked}
            </span>
            <span className="vz-help" id={`${id}-terms`}>
              It works only at <Address uri={view.resource} />, for up to <span className="vz-qty">{OAUTH_LIFETIMES.grantDays} days</span>. An admin can end it sooner.
            </span>
          </fieldset>

          <section className="vz-section" aria-labelledby={`${id}-key-title`} aria-busy={checking !== null} ref={yourKey} tabIndex={-1} data-testid="your-key">
            <h2 className="vz-section-title" id={`${id}-key-title`}>
              Your key
            </h2>
            <p className="vz-secondary">The application acts on the tenant your key belongs to, and never gets more than your key holds.</p>
            {approver || asking ? (
              <>
                <dl className="vz-kv">
                  <dt>Tenant</dt>
                  <dd id={`${id}-tenant`} data-waiting={approver ? undefined : ''} data-testid="tenant">
                    {approver ? <span className="vz-qty connect-breaks">{approver.tenant}</span> : wait.shown ? <span role="status">Checking your key.</span> : null}
                  </dd>
                  <dt>Key</dt>
                  <dd data-waiting={approver ? undefined : ''} data-testid="key">
                    {approver && <KeyName name={approver.name} prefix={approver.prefix} />}
                  </dd>
                </dl>
                <div className="vz-controls">
                  <button
                    type="button"
                    className="vz-button"
                    data-size="sm"
                    disabled={approving}
                    {...noteBegan}
                    onClick={() => {
                      if (!counts()) return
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
                {approver && approver.earlier.length > 0 && (
                  <EndEarlier of={approver.earlier} now={now()} checked={endEarlier} disabled={approving} onChange={(on) => counts() && setEndEarlier(on)} began={noteBegan} />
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
                    API key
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
                    <span className="vz-help" data-error="" id={`${id}-key-help`} role="alert" data-testid="key-error">
                      <span className="vz-mark" data-state="critical" />
                      {keyProblem.message}
                    </span>
                  ) : (
                    <span className="vz-help" id={`${id}-key-help`}>
                      A person's key with the admin scope, not an agent's. It goes only to <Host name={HERE} said /> and is not stored. Signing in approves nothing yet.
                    </span>
                  )}
                </div>
                <label className="vz-check">
                  <input type="checkbox" checked={show} onChange={(e) => counts() && setShow(e.target.checked)} {...noteBegan} />
                  Show the key
                </label>
                <div className="vz-controls">
                  <button type="submit" className="vz-button" data-tone="blue" aria-busy={checking === 'typed'} data-testid="sign-in">
                    Sign in
                  </button>
                </div>
              </form>
            )}
          </section>

          <div className="vz-section">
            <div className="vz-notice-group">
              <div className="vz-controls">
                {(approver || asking) && (
                  // No id and no name: an address could otherwise move the focus here with its fragment.
                  <button
                    type="button"
                    className="vz-button"
                    data-tone="blue"
                    disabled={!approver || chosen.length === 0}
                    aria-busy={approving}
                    aria-describedby={`${id}-name ${id}-to ${id}-tenant`}
                    {...noteBegan}
                    onClick={() => void press()}
                    data-testid="approve"
                  >
                    Approve
                  </button>
                )}
                <button
                  type="button"
                  className="vz-button"
                  disabled={approving}
                  aria-describedby={`${id}-name ${id}-to`}
                  {...noteBegan}
                  onClick={() => counts() && leave('declined', view.returnsTo, view.decline)}
                  data-testid="decline"
                >
                  Decline
                </button>
              </div>
              {approver && chosen.length === 0 && (
                <p className="vz-help" role="status" data-testid="nothing-chosen">
                  Choose at least one thing to allow.
                </p>
              )}
              {problem && (
                <div className="vz-notice" role={problem.tone === 'note' ? 'status' : 'alert'} data-testid="notice">
                  {problem.tone === 'critical' && <span className="vz-mark" data-state="critical" />}
                  <p>{problem.message}</p>
                </div>
              )}
            </div>
            <p className="vz-secondary" data-size="sm">
              {unanswered ? (
                <>
                  Decline tells the application. If the approval did go through, it ends by itself after <span className="vz-qty">{OAUTH_LIFETIMES.codeSeconds / 60} minutes</span>, because the application
                  did not get its code.
                </>
              ) : (
                'Decline tells the application. If you did not start this, close the page instead: nothing has been stored, and nothing is sent.'
              )}
            </p>
          </div>
        </>
      )}
    </main>
  )
}

