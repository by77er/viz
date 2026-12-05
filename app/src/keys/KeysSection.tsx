import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ControlApiError, PromApiError } from '../api/client'
import { createKey, deleteKey, fieldOf, listKeys, refusedForSure, rotateKey, setKeyDisabled, type ApiKey, type Issued, type KeyList } from '../api/keys'
import type { Identity } from '../api/types'
import { useWaiting, WAIT } from '../explore/waiting'
import { useSession } from '../shell/session'
import './keys.css'
import { byWords, canWords, DEFAULT_OVERLAP, EXPIRY, FIRST_ROWS, rowsInWindow, isLastAdmin, isThisTab, lastAdminWords, kvRefusedWords, listText, masked, mayManage, mayRotate, noStandingAdminWords, overlapChoices, SCOPE_INFO, scopeWords, stateWords, usedWords, when } from './model'

/**
 * Settings, Keys: the tenant's API keys, for a key with the admin scope (control's key routes).
 * List; create, with the secret shown once; disable and enable; rotate with an overlap; delete
 * with the key's name typed. Nothing is changed on screen before control has answered: the list
 * is read again after every write, and the outcome is said at the row it concerns. When the answer
 * is lost (no answer, the gateway's 502), the write may have been done: the list is read again and
 * the page says what is now true, never "nothing was changed" (review d83-keys, m-1).
 *
 * A secret control returns lives in this component's state while its dialog is open and nowhere
 * else: not in storage, an address or a log, and not in the page once the dialog is closed. The
 * dialog cannot be dismissed by Escape (a second Escape that the browser forces through opens it
 * again), the router blocks leaving while it is open, and the page asks before unloading (D84).
 * The ids, never the secrets, of keys whose secret was shown and not confirmed saved are kept in
 * this tab's sessionStorage, so that their rows say so after a reload.
 */
export default function KeysSection() {
  const { session, keyLabel, signOut } = useSession()
  const identity = session.status === 'in' ? session.identity : null
  const manage = mayManage(identity)
  return (
    <section className="vz-section" aria-labelledby="set-keys" data-testid="settings-keys">
      <h2 className="vz-section-title" id="set-keys">
        Keys
      </h2>
      {manage === true && identity ? (
        <KeysManager identity={identity} />
      ) : manage === false && identity ? (
        <div className="vz-sections" data-testid="keys-no-admin">
          <p className="vz-text">
            This tab is signed in with {identity.name ?? 'an unnamed key'}
            {keyLabel ? (
              <>
                {' '}
                (<span className="vz-qty">{keyLabel}</span>)
              </>
            ) : null}
            , which can {identity.scopes.length ? identity.scopes.map(scopeWords).join(', ').toLowerCase() : 'do nothing'}. Listing, making, rotating and deleting keys needs a key with the admin scope
            (manage this tenant).
          </p>
          <div className="vz-controls">
            <button className="vz-button" onClick={() => signOut('left')} data-testid="keys-sign-in">
              Sign out and use an admin key
            </button>
          </div>
        </div>
      ) : (
        <p className="vz-text" data-testid="keys-unknown">
          Keys are managed with a key that has the admin scope. Whose key this tab holds is not known yet, so they are not listed.
        </p>
      )}
    </section>
  )
}

/** The scopes of a key for daily use: what the web app reads, without admin (review d83-keys, m-9). */
const DAILY_SCOPES = ['read', 'dashboards:read', 'monitors:read', 'monitors:ack']
/** Where the ids of keys whose secret was shown and not confirmed saved are kept (this tab only; never a secret). */
export const UNSAVED_STORE = 'viz.keys.unsaved'

function readUnsaved(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(UNSAVED_STORE) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
function writeUnsaved(ids: readonly string[]): void {
  try {
    if (ids.length) sessionStorage.setItem(UNSAVED_STORE, JSON.stringify(ids))
    else sessionStorage.removeItem(UNSAVED_STORE)
  } catch {
    // storage refused: the rows simply will not remember after a reload
  }
}

type DialogState =
  | { kind: 'create'; preset?: { name: string; scopes: string[] } }
  | { kind: 'secret'; issued: Issued; origin: 'create' | 'rotate'; own: boolean }
  | { kind: 'rotate'; key: ApiKey }
  | { kind: 'delete'; key: ApiKey }
  | { kind: 'disable-own'; key: ApiKey }

/** What happened to a row, said under it: done (with its opposite), refused, or not known until the list was read again. */
interface RowNote {
  keyId: string
  tone: 'done' | 'failed' | 'unknown'
  /** The mark of what is now true (a done note): ok, or silenced for a disabled key. */
  mark?: 'ok' | 'silenced'
  text: string
  action?: { label: string; run: () => void }
}

/** An error in the reader's words, with control's fix when it gave one. */
const said = (e: Error) => `${e.message}${e instanceof ControlApiError && e.fix ? ` ${e.fix}` : ''}`
const ensure = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`)
/** A lost answer, said once: "The keys service did not answer." alone, or "The answer was lost: <what the client saw>." (design review r2, m-r2-7). */
const lost = (e: Error) => {
  const m = ensure(e.message)
  return /did not answer/.test(m) ? m : `The answer was lost: ${m.charAt(0).toLowerCase()}${m.slice(1)}`
}
/** The time a list was read again: what it shows is true as of then, since a write whose answer was lost may still land (review d83-keys-r2, N-5). */
const at = () => when(Date.now(), Date.now())

function KeysManager({ identity }: { identity: Identity }) {
  const { client, connectionId, keyLabel, signIn, signOut: forget } = useSession()
  const navigate = useNavigate()
  // This tab's own key stopped working (disabled, deleted): forget it and go to the sign-in form, which stands at Explore's address.
  const signOut = (reason: 'left' | 'refused') => {
    forget(reason)
    void navigate({ to: '/explore' })
  }
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => ['keys', connectionId], [connectionId])
  const list = useQuery<KeyList>({ queryKey, queryFn: ({ signal }) => listKeys(client, { signal }), retry: false, staleTime: 0 })
  const waiting = list.isFetching && !list.data
  const wait = useWaiting(waiting)
  const [stopped, setStopped] = useState<null | 'cancelled' | 'timeout'>(null)
  const stop = (why: 'cancelled' | 'timeout') => {
    setStopped(why)
    void queryClient.cancelQueries({ queryKey })
  }
  // The waiting table: stop at 60 s, keep nothing, say so (design review M6).
  useEffect(() => {
    if (waiting && wait.elapsedMs >= WAIT.stopAfter) stop('timeout')
  })
  // The clock the words are written against: the answer's time, moved on every 30 s (ages, "expired"). Not set in an effect, which would draw the list twice.
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const now = Math.max(tick, list.dataUpdatedAt)
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const returnTo = useRef<string>('[data-testid=new-key]')
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<RowNote | null>(null)
  const [listNote, setListNote] = useState<{ tone: 'done' | 'unknown'; text: string } | null>(null)
  const [unsaved, setUnsaved] = useState<string[]>(readUnsaved)
  const textId = useId()
  const [textOpen, setTextOpen] = useState(false)

  const keys = list.data?.items ?? []
  const floor = noStandingAdminWords(keys, now, unsaved)
  // A long list is painted a screen of rows first and the rest in the next frame (coarse first, refined in place): fifty
  // rows' style and layout in one frame took the answer's paint past 100 ms at 4x CPU ("Speed (keys)").
  // Counted once, in the render the list first arrives in, from the region already on screen (it has no rows yet).
  const region = useRef<HTMLDivElement>(null)
  const firstCount = useRef<number | null>(null)
  if (firstCount.current === null && list.data) {
    const box = region.current?.getBoundingClientRect()
    firstCount.current = box ? rowsInWindow(box.top, window.innerHeight, box.width) : FIRST_ROWS
  }
  const [drawn, setDrawn] = useState(0)
  const first = firstCount.current ?? FIRST_ROWS
  const limit = Math.max(drawn, first)
  useEffect(() => {
    if (keys.length <= limit) return
    const r = requestAnimationFrame(() => setDrawn(Number.POSITIVE_INFINITY))
    return () => cancelAnimationFrame(r)
  }, [keys.length, limit])
  const rows = keys.slice(0, limit)
  const thisTab = (k: ApiKey) => isThisTab(k, keyLabel, identity)
  const mine = (subject: string) => subject === identity.subject || keys.some((k) => subject === `key:${k.id}` && thisTab(k))

  // Focus moves to the result of an action once it is on the page (design review B2): set here, applied after the render that draws it.
  const pendingFocus = useRef<string | null>(null)
  const focusWhenDrawn = (selector: string) => {
    pendingFocus.current = selector
  }
  useEffect(() => {
    const sel = pendingFocus.current
    if (!sel) return
    const el = document.querySelector<HTMLElement>(sel)
    if (el && !document.querySelector('dialog[open]')) {
      pendingFocus.current = null
      el.focus()
    }
  })

  // A secret on screen: leaving would lose it (design review M2). The router's navigation is blocked; an unload is asked about.
  const secretOpen = useRef(false)
  // A create whose record was refused holds a secret that does not work: nothing to lose (design review r5, M5-1).
  const holdsSecret = dialog?.kind === 'secret' && !(dialog.origin === 'create' && dialog.issued.kv === 'refused')
  secretOpen.current = holdsSecret
  const [leaveTried, setLeaveTried] = useState(0)
  useBlocker({
    shouldBlockFn: () => {
      if (!secretOpen.current) return false
      setLeaveTried((n) => n + 1)
      return true
    },
    enableBeforeUnload: () => secretOpen.current,
    disabled: !holdsSecret,
  })

  // When each id was marked in this tab: a list fetched before then cannot know the key yet.
  const markedAt = useRef(new Map<string, number>())
  const markUnsaved = (id: string, on: boolean) => {
    if (on) markedAt.current.set(id, Date.now())
    setUnsaved((cur) => {
      const next = on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id)
      writeUnsaved(next)
      return next
    })
  }
  // Forget ids of keys that no longer exist, by a list fetched after they were marked.
  useEffect(() => {
    if (!list.data) return
    const live = unsaved.filter((id) => list.data.items.some((k) => k.id === id) || (markedAt.current.get(id) ?? 0) >= list.dataUpdatedAt)
    if (live.length !== unsaved.length) {
      writeUnsaved(live)
      setUnsaved(live)
    }
  }, [list.data, list.dataUpdatedAt, unsaved])

  const actionsOf = (id: string) => `[data-testid="key-actions-${id}"]`
  const open = (d: DialogState, from: string) => {
    returnTo.current = from
    setNote(null)
    setListNote(null)
    setDialog(d)
  }
  const close = (focus?: string) => {
    setDialog(null)
    focusWhenDrawn(focus ?? returnTo.current)
  }
  const reread = () => void queryClient.invalidateQueries({ queryKey })
  /** The list as control has it now, or null when it could not be read. */
  const fresh = async (): Promise<KeyList | null> => {
    try {
      return await queryClient.fetchQuery({ queryKey, queryFn: ({ signal }) => listKeys(client, { signal }), staleTime: 0 })
    } catch {
      return null
    }
  }
  /** After a key leaves the list: focus the next row's "Actions…", the one before when it was last, or "New key…". */
  const focusAfterRemoval = (id: string) => {
    const i = keys.findIndex((k) => k.id === id)
    const next = keys[i + 1] ?? keys[i - 1]
    focusWhenDrawn(next ? actionsOf(next.id) : '[data-testid=new-key]')
  }

  const toggle = (k: ApiKey, disabled: boolean) => {
    if (busy) return
    const verb = disabled ? 'disable' : 'enable'
    setBusy(k.id)
    setNote(null)
    setListNote(null)
    const doneNote = (lead: string): RowNote => ({
      keyId: k.id,
      tone: 'done',
      mark: disabled ? 'silenced' : 'ok',
      text: `${lead} ${disabled ? 'Disabled' : 'Enabled'} by this tab at ${when(Date.now(), Date.now())}.${disabled ? ' Anything using it is refused (a sender may get through for up to a minute while caches expire).' : ''}`,
      action: isLastAdmin(k, keys, Date.now(), unsaved) && !disabled ? undefined : { label: disabled ? 'Enable' : 'Disable', run: () => toggle({ ...k, disabled }, !disabled) },
    })
    setKeyDisabled(client, k.id, disabled)
      .then(({ kv }) => {
        reread()
        // Enabled, but its record refused (D88): it does not work, and the note says so (review d83-keys-r4, N4-1).
        if (kv === 'refused' && !disabled) setNote({ keyId: k.id, tone: 'failed', text: kvRefusedWords('enable', k.name, null, Date.now()), action: { label: 'Disable', run: () => toggle({ ...k, disabled: false }, true) } })
        else setNote(doneNote(''))
        focusWhenDrawn('[data-testid=key-note-action]')
      })
      .catch(async (e: Error) => {
        // Read again on any failure, so the row and what is said about it agree (design review M7).
        const now2 = await fresh()
        const after = now2?.items.find((x) => x.id === k.id)
        if (now2 && !after) {
          setListNote({ tone: 'unknown', text: `Could not ${verb} “${k.name}”: it is no longer listed; another admin deleted it.` })
          focusAfterRemoval(k.id)
          return
        }
        if (refusedForSure(e)) {
          setNote({ keyId: k.id, tone: 'failed', text: `Could not ${verb} “${k.name}”: ${ensure(said(e))} Nothing was changed.`, action: { label: 'Try again', run: () => toggle(k, disabled) } })
        } else if (after && after.disabled === disabled) {
          setNote(doneNote(`${lost(e)} The list read again at ${at()} shows it done.`))
        } else if (after) {
          setNote({ keyId: k.id, tone: 'unknown', text: `${lost(e)} The list read again at ${at()} shows “${k.name}” still ${disabled ? 'enabled' : 'disabled'}.`, action: { label: 'Try again', run: () => toggle(k, disabled) } })
        } else {
          setNote({ keyId: k.id, tone: 'unknown', text: `${lost(e)} The list could not be read again, so whether “${k.name}” was ${verb}d is not known.`, action: { label: 'Ask again', run: () => toggle(k, disabled) } })
        }
        focusWhenDrawn('[data-testid=key-note-action]')
      })
      .finally(() => setBusy(null))
  }

  const error = list.error as Error | null
  const forbidden = error instanceof PromApiError && error.status === 403
  const refused = error instanceof PromApiError && error.status === 401
  const usage = list.data?.usage ?? null
  const ownAdmin = keys.find((k) => thisTab(k))
  const onlyAdminKeyInTab = !!ownAdmin && keys.length > 0 && !keys.some((k) => !k.scopes.includes('admin') && k.scopes.includes('read') && !k.disabled)

  return (
    <div className="vz-sections" aria-busy={list.isFetching} data-testid="keys-region" ref={region}>
      <div className="vz-stack">
        <p className="vz-secondary" data-testid="keys-lead">
          A key&apos;s secret is shown once, when the key is made or rotated; viz keeps only a hash of it.
        </p>
        <div className="vz-controls">
          <button className="vz-button" data-tone="blue" onClick={() => open({ kind: 'create' }, '[data-testid=new-key]')} data-testid="new-key">
            New key…
          </button>
        </div>
      </div>
      {wait.shown && waiting && !error && (
        <div className="vz-progress" data-unmeasured="" data-testid="keys-progress">
          <div className="vz-progress-text">
            <span role="status">Asking the API for this tenant&apos;s keys.</span>
            <span className="vz-qty" aria-hidden="true">
              {(wait.elapsedMs / 1000).toFixed(1)} s
            </span>
            {wait.elapsedMs >= WAIT.cancelAfter && (
              <button className="vz-button" data-size="sm" data-quiet="" onClick={() => stop('cancelled')} data-testid="keys-cancel">
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      {stopped && !list.data && !list.isFetching && !error && (
        <div className="vz-notice" role="status" data-testid="keys-stopped">
          <span className="vz-mark" />
          <p>{stopped === 'timeout' ? 'The API did not answer within 60 s, so this page stopped asking. Nothing was changed.' : 'Stopped asking for the keys. Nothing was changed.'}</p>
          <button
            className="vz-button"
            data-size="sm"
            onClick={() => {
              setStopped(null)
              void list.refetch()
            }}
            data-testid="keys-ask-again"
          >
            Ask again
          </button>
        </div>
      )}
      {error && !list.data ? (
        <div className="vz-empty" role="alert" data-testid={forbidden ? 'keys-forbidden' : 'keys-error'}>
          <p className="vz-empty-title">
            <span className="vz-mark" data-state="critical" />
            {forbidden ? 'This key may not manage keys' : refused ? 'The API no longer accepts this tab\'s key' : 'The keys could not be listed'}
          </p>
          <p data-testid="keys-error-message">{ensure(said(error))}</p>
          <p>{forbidden ? 'The API refused the list although this tab was told the key has the admin scope; its scopes may have changed since it signed in.' : refused ? 'It may have been disabled, rotated or deleted. Sign in again.' : 'Nothing was changed. Ask again; if it keeps failing, note the time and report it.'}</p>
          <div className="vz-controls">
            {forbidden || refused ? (
              <button className="vz-button" data-size="sm" onClick={() => signOut(refused ? 'refused' : 'left')}>
                Sign in again
              </button>
            ) : (
              <button className="vz-button" data-size="sm" onClick={() => void list.refetch()} aria-busy={list.isFetching} data-testid="keys-retry">
                Ask again
              </button>
            )}
          </div>
        </div>
      ) : list.data ? (
        <div className="vz-stack">
          {listNote && (
            <div className="vz-notice" role="status" data-testid="keys-notice" data-tone={listNote.tone}>
              <span className="vz-mark" data-state={listNote.tone === 'done' ? 'ok' : undefined} />
              <p>{listNote.text}</p>
            </div>
          )}
          {floor && (
            // A tenant from before D84 with no admin key lacking an expiry: no key's menu says so (review d83-keys-r3, N3-2).
            // A standing condition of the tenant, said once at the top of the list: a banner, not a failure notice (design r4, m-r4-2).
            <div className="vz-banner key-floor" role="note" data-testid="keys-floor">
              <span className="vz-mark" data-state="warn" />
              <p>{floor}</p>
            </div>
          )}
          <div>
            <p className="vz-table-caption" data-testid="keys-caption">
              {rows.length === keys.length ? (
                <>
                  <span className="vz-qty">{keys.length}</span> {keys.length === 1 ? 'key' : 'keys'} in {identity.tenant}, oldest first.
                </>
              ) : (
                <>
                  <span className="vz-qty">{rows.length}</span> of <span className="vz-qty">{keys.length}</span> keys in {identity.tenant}, oldest first.
                </>
              )}{' '}
              {usage
                ? `Last data use is what the data path reports${usage.resolution === '1h' ? ', which it does hourly, so it can be up to an hour behind' : ''}; use of this page and the rest of the control API is not reported.`
                : 'The API does not say where last use comes from, so none is shown.'}
            </p>
            <div className="vz-table-wrap">
              <table className="vz-table key-table" data-fold="wide" role="table" data-testid="keys-table" data-first-rows={first}>
                <thead>
                  <tr role="row">
                    <th role="columnheader" className="vz-label">
                      Name
                    </th>
                    <th role="columnheader" className="vz-label">
                      Can
                    </th>
                    <th role="columnheader" className="vz-label">
                      Key
                    </th>
                    <th role="columnheader" className="vz-label">
                      Created
                    </th>
                    <th role="columnheader" className="vz-label">
                      Last data use
                    </th>
                    <th role="columnheader" className="vz-label" data-priority="1">
                      State
                    </th>
                    <th role="columnheader" className="vz-label">
                      <span className="vz-sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((k) => {
                    const st = stateWords(k, now)
                    const last = isLastAdmin(k, keys, now, unsaved)
                    const own = thisTab(k)
                    const notSaved = unsaved.includes(k.id)
                    const rowNote = note?.keyId === k.id ? note : null
                    // One keyed fragment per key: unkeyed [row, note] pairs were matched by position, so deleting a
                    // middle row rebuilt every row after it and dropped the focus just given to the next "Actions…" (design review r2, B2).
                    return (
                      <Fragment key={k.id}>
                      <tr role="row" data-testid="key-row" data-key-id={k.id} data-state={st.state}>
                        <td role="cell" data-key="">
                          {/* One run of text: a folded row lays the key's cell out as a box, which would drop the space. */}
                          <span>
                            {k.name}
                            {own || k.kind === 'agent' ? (
                              <>
                                {' '}
                                <span className="vz-secondary">{own ? '(this tab)' : '(an agent)'}</span>
                              </>
                            ) : null}
                          </span>
                        </td>
                        <td role="cell" data-label="Can" className="cell-wrap" title={k.scopes.join(', ')}>
                          {canWords(k.scopes)}
                        </td>
                        <td role="cell" data-label="Key" className="vz-num">
                          {k.prefix}
                        </td>
                        <td role="cell" data-label="Created" className="cell-wrap">
                          <span className="vz-qty">{when(k.createdAt, now)}</span> <span className="vz-phrase">by {byWords(k, mine)}</span>
                        </td>
                        <td role="cell" data-label="Last data use" data-testid="key-used">
                          {usage ? usedWords(k, now) : 'Not reported'}
                        </td>
                        <td role="cell" data-label="State" data-priority="1" className="cell-wrap" data-testid="key-state">
                          {/* Enabled: the ok square. Disabled: paused by a person, two bars (neutral). Expired: the dash (Status has no mark for "ended"). */}
                          <span className="vz-status" data-state={st.state === 'enabled' ? 'ok' : st.state === 'disabled' ? 'silenced' : undefined}>
                            <span>
                              {st.words}
                              {last ? '. The last admin key' : ''}
                              {notSaved ? '. Its secret was not confirmed saved: rotate it to get a new one' : ''}
                            </span>
                          </span>
                        </td>
                        <td role="cell" className="vz-row-actions">
                          <RowMenu
                            k={k}
                            last={last}
                            why={last ? lastAdminWords(k, keys, now, unsaved) : ''}
                            rotatable={mayRotate(k, now)}
                            busy={busy === k.id}
                            onToggle={() => (own && !k.disabled ? open({ kind: 'disable-own', key: k }, actionsOf(k.id)) : toggle(k, !k.disabled))}
                            onRotate={() => open({ kind: 'rotate', key: k }, actionsOf(k.id))}
                            onDelete={() => open({ kind: 'delete', key: k }, actionsOf(k.id))}
                          />
                        </td>
                      </tr>
                      {rowNote ? (
                        <tr role="row" className="key-note-row" data-testid="key-note-row" data-key-id={k.id}>
                          <td role="cell" colSpan={7} className="cell-wrap">
                            <RowNoteView note={rowNote} />
                          </td>
                        </tr>
                      ) : null}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {keys.length === 1 && (
            <p className="vz-text" data-testid="keys-only-one">
              This is the tenant&apos;s only key. Make a key for each sender, tool and person, with only what each needs, so that one can be rotated or disabled without stopping the others.
            </p>
          )}
          {onlyAdminKeyInTab && (
            <div className="vz-notice" data-testid="keys-daily">
              <span className="vz-mark" data-state="info" />
              <p>This tab is signed in with an admin key. For daily use, make a key that reads without admin, sign in with it, and keep this one for managing keys.</p>
              <button className="vz-button" data-size="sm" onClick={() => open({ kind: 'create', preset: { name: 'daily', scopes: DAILY_SCOPES } }, '[data-testid=keys-daily-make]')} data-testid="keys-daily-make">
                Make a daily key…
              </button>
            </div>
          )}
          <details className="vz-details" onToggle={(e) => setTextOpen((e.target as HTMLDetailsElement).open)} data-testid="keys-text">
            <summary>Text form of the keys</summary>
            {textOpen && (
              <pre className="vz-query code-scroll is-prose" tabIndex={0} aria-label="Text form of the keys" id={textId}>
                {listText(keys, identity.tenant, now, thisTab, mine, undefined, unsaved)}
              </pre>
            )}
          </details>
        </div>
      ) : null}

      {dialog?.kind === 'create' && (
        <CreateDialog
          preset={dialog.preset}
          onCancel={() => close()}
          onCreated={(issued) => {
            reread()
            markUnsaved(issued.key.id, true)
            setDialog({ kind: 'secret', issued, origin: 'create', own: false })
          }}
          onLost={async (name, e) => {
            const after = (await fresh())?.items.find((x) => x.name === name)
            if (after) {
              // Made, but its secret never reached this page: say so on its row.
              markUnsaved(after.id, true)
              setNote({ keyId: after.id, tone: 'unknown', text: `${lost(e)} “${name}” was made, but its secret never reached this page. Rotate it to get a secret, or delete it.` })
              close(actionsOf(after.id))
              return null
            }
            return `${lost(e)} The list read again at ${at()} has no key named “${name}”.`
          }}
        />
      )}
      {dialog?.kind === 'secret' && (
        <SecretDialog
          issued={dialog.issued}
          origin={dialog.origin}
          own={dialog.own}
          leaveTried={leaveTried}
          offerSignIn={dialog.origin === 'create' && dialog.issued.kv !== 'refused' && dialog.issued.key.scopes.includes('read') && !dialog.issued.key.scopes.includes('admin')}
          onDone={async (useInTab) => {
            const k = dialog.issued.key
            // A secret whose record KV refused does not work (D88): the tab keeps its old secret.
            const refusedKv = dialog.issued.kv === 'refused'
            if ((dialog.own || useInTab) && !refusedKv) {
              // Sign-in reads edge's record of the key, which can lag a new secret by a few seconds (review d83-keys-r2, N-6):
              // a refusal is asked again for up to 10 s before it is said.
              let r = await signIn(dialog.issued.secret)
              for (let i = 0; !r.ok && r.status === 401 && i < 4; i++) {
                await new Promise((res) => setTimeout(res, 2500))
                r = await signIn(dialog.issued.secret)
              }
              if (!r.ok && r.status === 401) return `This tab could not switch to the new key yet: the API has not accepted it for 10 s, which can happen while a new key reaches every location. ${dialog.own ? 'The tab keeps the old secret, which works for the overlap. ' : ''}Keep the key saved, wait a minute and press Done again.`
              if (!r.ok) return `This tab could not switch to the new key: ${ensure(r.message)}${dialog.own ? ' It keeps the old secret, which works for the overlap.' : ''}`
            }
            if (dialog.origin === 'create' && refusedKv) {
              // Made, but its record refused (D88): however the dialog is left, the row says the key cannot be used,
              // with Delete, as rotate's refusal does (design review r5, M5-1). Its secret was never saved, so the
              // row keeps that mark too, and the key does not count as another admin.
              reread()
              setNote({
                keyId: k.id,
                tone: 'failed',
                text: `Made by this tab at ${when(Date.now(), Date.now())}. ${kvRefusedWords('create', k.name, null, Date.now())}`,
                action: { label: 'Delete…', run: () => open({ kind: 'delete', key: k }, actionsOf(k.id)) },
              })
              close('[data-testid=key-note-action]')
              return null
            }
            // Only now is the secret known to be in use or saved: the row's mark goes after the switch, not before it.
            markUnsaved(k.id, false)
            if ((dialog.own || useInTab) && !refusedKv) {
              if (useInTab) {
                setDialog(null)
                return null
              }
            }
            reread()
            if (dialog.origin === 'rotate') {
              const until = k.previousSecretValidUntil
              setNote({
                keyId: k.id,
                tone: 'done',
                text: refusedKv
                  ? `Rotated by this tab at ${when(Date.now(), Date.now())}, but ${kvRefusedWords('rotate', k.name, until, Date.now()).replace(/^The/, 'the')}${dialog.own ? ' This tab keeps the old secret.' : ''}`
                  : `Rotated by this tab at ${when(Date.now(), Date.now())}. ${until ? `The old secret works until ${when(until, Date.now())}.` : 'The old secret no longer works.'}${dialog.own ? ' This tab now uses the new secret.' : ''}`,
                ...(refusedKv ? { tone: 'failed' as const } : {}),
              })
            }
            close(actionsOf(k.id))
            return null
          }}
          onDiscarded={(id) => {
            markUnsaved(id, false)
            reread()
            setListNote({ tone: 'done', text: `Deleted “${dialog.issued.key.name}” at ${when(Date.now(), Date.now())}; its secret was never used.` })
            close('[data-testid=new-key]')
          }}
          fresh={fresh}
        />
      )}
      {dialog?.kind === 'rotate' && (
        <RotateDialog
          k={dialog.key}
          own={thisTab(dialog.key)}
          last={isLastAdmin(dialog.key, keys, now, unsaved)}
          now={now}
          onCancel={() => close()}
          onRotated={(issued) => {
            reread()
            markUnsaved(issued.key.id, true)
            setDialog({ kind: 'secret', issued, origin: 'rotate', own: thisTab(dialog.key) })
          }}
          onLost={async (e) => {
            const after = (await fresh())?.items.find((x) => x.id === dialog.key.id)
            if (after && after.rotatedAt !== dialog.key.rotatedAt) {
              markUnsaved(after.id, true)
              const until = after.previousSecretValidUntil
              setNote({
                keyId: after.id,
                tone: 'unknown',
                text: `${lost(e)} “${after.name}” was rotated, but its new secret never reached this page. ${until ? `The old secret works until ${when(until, Date.now())}.` : 'The old secret no longer works.'} Rotate it again to get a secret.`,
              })
              close()
              return null
            }
            return after ? `${lost(e)} The list read again at ${at()} shows the key not rotated.` : `${lost(e)} The list could not be read again, so whether the key was rotated is not known.`
          }}
          onRefused={() => reread()}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          k={dialog.key}
          own={thisTab(dialog.key)}
          now={now}
          onCancel={() => close()}
          onDeleted={() => {
            const k = dialog.key
            if (thisTab(k)) {
              setDialog(null)
              signOut('left')
              return
            }
            reread()
            setListNote({ tone: 'done', text: `Deleted “${k.name}” at ${when(Date.now(), Date.now())}.` })
            setDialog(null)
            focusAfterRemoval(k.id)
          }}
          onLost={async (e) => {
            const l = await fresh()
            if (l && !l.items.some((x) => x.id === dialog.key.id)) return 'gone'
            return l ? `${lost(e)} The list read again at ${at()} still has “${dialog.key.name}”.` : `${lost(e)} The list could not be read again, so whether the key was deleted is not known.`
          }}
          onRefused={() => reread()}
        />
      )}
      {dialog?.kind === 'disable-own' && (
        <DisableOwnDialog
          k={dialog.key}
          onCancel={() => close()}
          onDisabled={() => {
            setDialog(null)
            signOut('refused')
          }}
          onLost={async (e) => {
            const l = await fresh()
            const after = l?.items.find((x) => x.id === dialog.key.id)
            if (l && (!after || after.disabled)) return 'done'
            return l ? `${lost(e)} The list read again at ${at()} shows the key still enabled.` : `${lost(e)} The list could not be read again with this tab's key, so whether it was disabled is not known. If the next request is refused, it was.`
          }}
          onRefused={() => reread()}
        />
      )}
    </div>
  )
}

function RowNoteView({ note }: { note: RowNote }) {
  if (note.tone === 'done') {
    return (
      <div className="vz-done" role="status" data-testid="key-note" data-tone="done">
        <span className="vz-status" data-state={note.mark ?? 'ok'}>
          <span>{note.text.trim()}</span>
        </span>
        {note.action && (
          <button className="vz-button" data-size="sm" onClick={note.action.run} data-testid="key-note-action">
            {note.action.label}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="vz-notice" role="alert" data-testid="key-note" data-tone={note.tone}>
      <span className="vz-mark" data-state={note.tone === 'failed' ? 'critical' : 'warn'} />
      <p>{note.text}</p>
      {note.action && (
        <button className="vz-button" data-size="sm" onClick={note.action.run} data-testid="key-note-action">
          {note.action.label}
        </button>
      )}
    </div>
  )
}

/**
 * A native modal dialog on the system's scrim. `locked`: Escape is refused at the key (the browser
 * lets a page refuse its close request only once between clicks: review d83-keys, M-1), and if the
 * browser closes the dialog anyway (a back gesture) it is opened again, so what is on screen and the
 * app's state agree. Not locked: Escape, or any close the browser makes, is `onDismiss`.
 */
function Modal({ labelledBy, locked, onDismiss, children, testid }: { labelledBy: string; locked: boolean; onDismiss?: () => void; children: ReactNode; testid: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  const leaving = useRef(false)
  const state = useRef({ locked, onDismiss })
  state.current = { locked, onDismiss }
  useEffect(() => {
    const d = ref.current
    if (!d) return
    leaving.current = false
    if (!d.open) d.showModal()
    return () => {
      leaving.current = true
      if (d.open) d.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="vz-dialog"
      aria-labelledby={labelledBy}
      aria-modal="true"
      onKeyDown={(e) => {
        // Escape refused at the key: a cancelled keydown never becomes the browser's close request, which
        // after the first one in a user activation can no longer be cancelled (review d83-keys, M-1).
        if (e.key === 'Escape' && state.current.locked) e.preventDefault()
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (!state.current.locked) state.current.onDismiss?.()
      }}
      onClose={() => {
        const d = ref.current
        // Closed by this component (unmounting), or already open again: nothing to do.
        if (leaving.current || !d || d.open) return
        if (state.current.locked || !state.current.onDismiss) d.showModal()
        else state.current.onDismiss()
      }}
      data-testid={testid}
    >
      {children}
    </dialog>
  )
}

/**
 * "Actions…" for one key: Disable or Enable, Rotate…, Delete…. The last admin key's menu says why it
 * offers neither Disable nor Delete. The menu is drawn in the top layer (a popover), so the table's
 * scroll box neither cuts it nor scrolls to show it (design review B3); under the control, its
 * right edge on the control's, flipped above when there is no room below; with a coarse pointer
 * on a narrow screen, the system's sheet.
 */
function RowMenu({ k, last, why, rotatable, busy, onToggle, onRotate, onDelete }: { k: ApiKey; last: boolean; why: string; rotatable: boolean; busy: boolean; onToggle: () => void; onRotate: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const noteId = useId()
  useLayoutEffect(() => {
    const m = menu.current
    if (!open || !m) return
    if (typeof m.showPopover === 'function' && !m.matches(':popover-open')) m.showPopover()
    const place = () => {
      const b = opener.current
      if (!b) return
      for (const p of ['position', 'top', 'left', 'right', 'bottom']) m.style.removeProperty(p)
      m.removeAttribute('data-flip')
      // The sheet (a coarse pointer on a narrow screen): the system's rule places it, fixed to the screen's bottom; anchored, it is absolute.
      if (getComputedStyle(m).position === 'fixed') return
      m.style.position = 'fixed'
      m.style.right = 'auto'
      m.style.bottom = 'auto'
      m.style.top = '0'
      m.style.left = '0'
      const gap = parseFloat(getComputedStyle(m).getPropertyValue('--space-1')) || 0
      const r = b.getBoundingClientRect()
      const box = m.getBoundingClientRect()
      const below = r.bottom + gap
      const flip = below + box.height > window.innerHeight && r.top - gap - box.height >= 0
      m.toggleAttribute('data-flip', flip)
      m.style.top = `${flip ? r.top - gap - box.height : below}px`
      m.style.left = `${Math.max(gap, r.right - box.width)}px`
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    menu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])
  const choose = (act: () => void) => () => {
    setOpen(false)
    act()
  }
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      opener.current?.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus()
    } else if (e.key === 'Tab') setOpen(false)
  }
  return (
    <div className="vz-menu-anchor" ref={anchor} onKeyDown={open ? onKey : undefined}>
      <button
        ref={opener}
        className="vz-button"
        data-size="sm"
        data-quiet=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy || undefined}
        aria-label={`Actions for ${k.name}`}
        onClick={() => {
          if (!busy) setOpen((o) => !o)
        }}
        data-testid={`key-actions-${k.id}`}
      >
        Actions…
      </button>
      {/* Written only while open: fifty rows would otherwise draw fifty hidden menus. */}
      {open && (
        <div ref={menu} popover="manual" className="vz-menu key-menu" role="menu" aria-label={`Actions for ${k.name}`} aria-describedby={last ? noteId : undefined} data-open="" data-align="end" data-testid="key-menu">
          <p className="key-menu-name" aria-hidden="true">
            {k.name}
          </p>
          {!last && (
            <button role="menuitem" onClick={choose(onToggle)} data-testid="key-toggle">
              {k.disabled ? 'Enable' : 'Disable'}
            </button>
          )}
          {rotatable && (
            <button role="menuitem" onClick={choose(onRotate)} data-testid="key-rotate">
              Rotate…
            </button>
          )}
          {!last && (
            <>
              <div role="separator" />
              <button role="menuitem" onClick={choose(onDelete)} data-testid="key-delete">
                Delete…
              </button>
            </>
          )}
          {last && (
            <p className="vz-menu-note" id={noteId} data-testid="key-last-admin">
              {why}
            </p>
          )}
          {!rotatable && (
            <p className="vz-menu-note" data-testid="key-expired-note">
              Rotate is not offered: this key has expired, so a new secret for it would not work. Make a new key.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** A failure said where it was made: control's words and its fix, and only for a refusal that nothing was changed. */
function Refusal({ text, testid }: { text: string; testid: string }) {
  return (
    <p className="vz-help" data-error="" role="alert" data-testid={testid}>
      <span className="vz-mark" data-state="critical" />
      {text}
    </p>
  )
}
const refusalText = (e: Error) => `${ensure(said(e))} Nothing was changed.`
/** A refusal that a retry would only repeat until something else changes: the dialog then offers Cancel alone (design review r2, m-r2-3). */
const lastingRefusal = (e: Error) => e instanceof PromApiError && e.errorType === 'last-admin-key'

/** One line under a dialog's title: what the key can do, its last data use, and whether this tab holds it (design review M4). */
function KeyFacts({ k, own, now }: { k: ApiKey; own: boolean; now: number }) {
  return (
    <p className="vz-dialog-text" data-testid="key-facts">
      It can: {canWords(k.scopes).toLowerCase()}. Last data use: {usedWords(k, now).toLowerCase()}.{own ? ' This tab is signed in with it.' : ''}
    </p>
  )
}

function CreateDialog({ preset, onCancel, onCreated, onLost }: { preset?: { name: string; scopes: string[] }; onCancel: () => void; onCreated: (i: Issued) => void; onLost: (name: string, e: Error) => Promise<string | null> }) {
  const { client } = useSession()
  const [name, setName] = useState(preset?.name ?? '')
  const [scopes, setScopes] = useState<string[]>(preset?.scopes ?? [])
  const [kind, setKind] = useState<'key' | 'agent'>('key')
  const [expiry, setExpiry] = useState(EXPIRY[0]!.id)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ field: string | null; error: Error; text: string } | null>(null)
  const [tried, setTried] = useState(false)
  const id = useId()
  const days = EXPIRY.find((x) => x.id === expiry)?.days ?? null
  const [opened] = useState(() => Date.now())
  const expiresAt = days === null ? null : opened + days * 86_400_000
  const nameMissing = name.trim() === ''
  const scopesMissing = scopes.length === 0
  const nameError = tried && nameMissing ? 'Name the key: the sender, tool or person that will hold it.' : problem?.field === 'name' ? problem.error.message : null
  const scopesError = tried && scopesMissing ? 'Choose at least one thing the key may do.' : problem?.field === 'scopes' ? problem.error.message : null
  const submit = () => {
    setTried(true)
    if (busy || nameMissing || scopesMissing) return
    setBusy(true)
    setProblem(null)
    const asked = name.trim()
    createKey(client, { name: asked, scopes, kind, expiresAt })
      .then(onCreated)
      .catch(async (e: Error) => {
        if (!refusedForSure(e)) {
          const text = await onLost(asked, e)
          if (text === null) return
          setProblem({ field: null, error: e, text })
          setBusy(false)
          return
        }
        // control's 409 name-taken names no field; it is about the name.
        const field = fieldOf(e) ?? (e instanceof ControlApiError && e.errorType === 'name-taken' ? 'name' : null)
        setProblem({ field, error: e, text: refusalText(e) })
        setBusy(false)
      })
  }
  return (
    <Modal labelledBy={`${id}-t`} locked={busy} onDismiss={onCancel} testid="create-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        New key
      </h2>
      <p className="vz-dialog-text">The key is shown once, right after this. Keep it somewhere safe before you close the next window.</p>
      <form
        className="vz-stack"
        method="post"
        action="about:blank"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        id={`${id}-f`}
      >
        <label className="vz-field">
          <span className="vz-label">Name</span>
          <input
            className="vz-input"
            data-mono=""
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={`${id}-nh`}
            data-testid="create-name"
          />
          {nameError ? (
            <span className="vz-help" data-error="" id={`${id}-nh`} data-testid="create-name-error">
              <span className="vz-mark" data-state="critical" />
              {nameError}
              {problem?.field === 'name' && problem.error instanceof ControlApiError && problem.error.fix ? ` ${problem.error.fix}` : ''}
            </span>
          ) : (
            <span className="vz-help" id={`${id}-nh`}>
              Name it after the sender, tool or person that will hold it.
            </span>
          )}
        </label>
        <fieldset className="vz-field key-scopes" aria-describedby={scopesError ? `${id}-sh` : undefined} data-testid="create-scopes">
          <legend className="vz-label">What it may do</legend>
          <div className="vz-stack">
            {SCOPE_INFO.map((s) => (
              <label className="vz-check" key={s.scope}>
                <input
                  type="checkbox"
                  checked={scopes.includes(s.scope)}
                  onChange={(e) => setScopes((cur) => (e.target.checked ? [...cur, s.scope] : cur.filter((x) => x !== s.scope)))}
                  data-scope={s.scope}
                />
                <span>
                  {s.words} <span className="vz-help">
                    <span className="vz-num">{s.scope}</span>. {s.detail}
                  </span>
                </span>
              </label>
            ))}
          </div>
          {scopesError && (
            <span className="vz-help" data-error="" id={`${id}-sh`}>
              <span className="vz-mark" data-state="critical" />
              {scopesError}
            </span>
          )}
        </fieldset>
        <div className="vz-field">
          <span className="vz-label" id={`${id}-k`}>
            Held by
          </span>
          <div className="vz-segmented" role="group" aria-labelledby={`${id}-k`}>
            <button type="button" aria-pressed={kind === 'key'} onClick={() => setKind('key')} data-testid="create-kind-key">
              A person or a program
            </button>
            <button type="button" aria-pressed={kind === 'agent'} onClick={() => setKind('agent')} data-testid="create-kind-agent">
              An agent
            </button>
          </div>
          <span className="vz-help">{kind === 'agent' ? 'What it changes is shown as made by an agent.' : 'What it changes is shown under its name.'}</span>
        </div>
        <div className="vz-field">
          <span className="vz-label" id={`${id}-e`}>
            Expires
          </span>
          <div className="vz-segmented" role="group" aria-labelledby={`${id}-e`}>
            {EXPIRY.map((x) => (
              <button type="button" key={x.id} aria-pressed={expiry === x.id} onClick={() => setExpiry(x.id)} data-expiry={x.id}>
                {x.words}
              </button>
            ))}
          </div>
          <span className="vz-help" data-testid="create-expiry-help">
            {expiresAt === null ? 'It works until it is disabled or deleted.' : <>It stops working at <span className="vz-qty">{when(expiresAt, opened)}</span>.</>}
          </span>
        </div>
      </form>
      {problem && problem.field !== 'name' && problem.field !== 'scopes' && <Refusal text={problem.text} testid="create-refused" />}
      <div className="vz-dialog-actions key-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button className="vz-button" data-tone="blue" type="submit" form={`${id}-f`} aria-busy={busy || undefined} data-testid="create-submit">
          Create key
        </button>
      </div>
    </Modal>
  )
}

/** The secret shown once (Secret): masked, Reveal, Copy key, the warning, "I have saved the key", Done. */
function SecretDialog({
  issued,
  origin,
  own,
  leaveTried,
  offerSignIn,
  onDone,
  onDiscarded,
  fresh,
}: {
  issued: Issued
  origin: 'create' | 'rotate'
  own: boolean
  leaveTried: number
  offerSignIn: boolean
  onDone: (useInTab: boolean) => Promise<string | null>
  onDiscarded: (id: string) => void
  fresh: () => Promise<KeyList | null>
}) {
  const { client } = useSession()
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no')
  const [saved, setSaved] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [doneError, setDoneError] = useState<string | null>(null)
  const [discard, setDiscard] = useState<{ busy: boolean; error: string | null; confirming: boolean }>({ busy: false, error: null, confirming: false })
  const keepRef = useRef<HTMLButtonElement>(null)
  const askRef = useRef<HTMLButtonElement>(null)
  /** Close the question and put focus back on "Delete this key…", once it is drawn again (design review r3, R3-B1). */
  const backToAsk = (error: string | null = null) => {
    setDiscard({ busy: false, error, confirming: false })
    requestAnimationFrame(() => askRef.current?.focus())
  }
  const id = useId()
  const valueRef = useRef<HTMLOutputElement>(null)
  const savedRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (copied !== 'yes') return
    const t = setTimeout(() => setCopied('no'), 2000)
    return () => clearTimeout(t)
  }, [copied])
  // A navigation was blocked: bring the person to the one thing that lets them leave.
  useEffect(() => {
    if (leaveTried) savedRef.current?.focus()
  }, [leaveTried])
  const k = issued.key
  const copy = () => {
    const done = () => setCopied('yes')
    const failed = () => setCopied('failed')
    try {
      if (!navigator.clipboard) return failed()
      navigator.clipboard.writeText(issued.secret).then(done, failed)
    } catch {
      failed()
    }
  }
  const finish = (useInTab: boolean) => {
    if (finishing) return
    setFinishing(true)
    setDoneError(null)
    void onDone(useInTab).then((err) => {
      if (err) {
        setDoneError(err)
        setFinishing(false)
      }
    })
  }
  const overlapUntil = origin === 'rotate' && issued.overlapSeconds ? issued.key.previousSecretValidUntil : null
  // A create whose record control could not publish (D88): the key cannot be used, so nothing asks the person to save
  // it. Delete is the main action; Close (or Escape) needs no tick and leaves a note on the row (design review r5, M5-1).
  const dead = origin === 'create' && issued.kv === 'refused'
  const remove = () => {
    if (discard.busy) return
    setDiscard({ busy: true, error: null, confirming: !dead })
    deleteKey(client, k.id, k.name)
      .then(() => onDiscarded(k.id))
      .catch(async (e: Error) => {
        if (refusedForSure(e)) return backToAsk(refusalText(e))
        const l = await fresh()
        if (l && !l.items.some((x) => x.id === k.id)) return onDiscarded(k.id)
        backToAsk(l ? `${lost(e)} The list read again at ${at()} still has it.` : `${lost(e)} The list could not be read again, so whether the key was deleted is not known.`)
      })
  }
  if (dead) {
    return (
      <Modal labelledBy={`${id}-t`} locked={false} onDismiss={() => finish(false)} testid="secret-dialog">
        <h2 className="vz-dialog-title" id={`${id}-t`}>
          &ldquo;{k.name}&rdquo; cannot be used
        </h2>
        <div className="vz-notice key-kv-refused" role="alert" data-testid="secret-kv-refused">
          <span className="vz-mark" data-state="critical" />
          <p>{kvRefusedWords(origin, k.name, null, Date.now())}</p>
        </div>
        {discard.error && <Refusal text={discard.error} testid="secret-discard-refused" />}
        {doneError && <Refusal text={doneError} testid="secret-done-refused" />}
        <div className="vz-dialog-actions">
          <button className="vz-button" disabled={discard.busy} onClick={() => finish(false)} data-testid="secret-done">
            Close
          </button>
          <button ref={askRef} className="vz-button" data-tone="red" aria-busy={discard.busy || undefined} onClick={remove} data-testid="secret-discard">
            Delete &ldquo;{k.name}&rdquo;
          </button>
        </div>
      </Modal>
    )
  }
  return (
    <Modal labelledBy={`${id}-t`} locked testid="secret-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Save the {origin === 'rotate' ? 'new secret of' : 'key for'} &ldquo;{k.name}&rdquo;
      </h2>
      <div className="vz-secret">
        <div className="vz-secret-row">
          <output ref={valueRef} className="vz-query vz-secret-value" aria-label={`The key for ${k.name}`} data-testid="secret-value">
            {shown ? issued.secret : masked(issued.secret)}
          </output>
          <button className="vz-button" data-size="sm" aria-pressed={shown} onClick={() => setShown((s) => !s)} data-testid="secret-reveal">
            {shown ? 'Hide' : 'Reveal'}
          </button>
          <button className="vz-button" data-size="sm" onClick={copy} data-testid="secret-copy">
            {copied === 'yes' ? 'Copied' : 'Copy key'}
          </button>
        </div>
        {copied === 'failed' && (
          <div className="vz-notice" role="alert" data-testid="secret-copy-failed">
            <span className="vz-mark" data-state="critical" />
            <p>Could not copy: this browser did not allow it. Reveal the key, select it and copy it by hand.</p>
            <button
              className="vz-button"
              data-size="sm"
              onClick={() => {
                setShown(true)
                setCopied('no')
                requestAnimationFrame(() => {
                  const el = valueRef.current
                  if (el) window.getSelection()?.selectAllChildren(el)
                })
              }}
            >
              Reveal and select it
            </button>
          </div>
        )}
        {issued.kv === 'refused' && (
          // control could not publish the record (D88): say it does not work, never "wait" (review d83-keys-r4, N4-1).
          <div className="vz-notice key-kv-refused" role="alert" data-testid="secret-kv-refused">
            <span className="vz-mark" data-state="critical" />
            <p>{kvRefusedWords(origin, k.name, overlapUntil, Date.now())}</p>
          </div>
        )}
        <p className="vz-help" data-error="" data-testid="secret-warning">
          <span className="vz-mark" data-state="warn" />
          This is the only time the key is shown. viz keeps a hash of it and cannot show it again.
          {origin === 'rotate' ? (overlapUntil !== null ? ` The old secret works until ${when(overlapUntil, Date.now())}.` : ' The old secret no longer works.') : ''}
          {own && issued.kv !== 'refused' ? ' This tab is signed in with this key: after Done it uses the new secret.' : ''}
          {k.disabled ? ' The key is disabled: the new secret works once it is enabled.' : ''}
        </p>
        {leaveTried > 0 && (
          <p className="vz-help" data-error="" role="alert" data-testid="secret-leave">
            <span className="vz-mark" data-state="warn" />
            Leaving now would lose this secret. Save it, tick &ldquo;I have saved the key&rdquo; and press Done first{origin === 'create' ? ', or delete the key' : ''}.
          </p>
        )}
        <label className="vz-check">
          <input ref={savedRef} type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} data-testid="secret-saved" />I have saved the key
        </label>
      </div>
      {discard.error && <Refusal text={discard.error} testid="secret-discard-refused" />}
      {doneError && <Refusal text={doneError} testid="secret-done-refused" />}
      <div className="vz-dialog-actions">
        {origin === 'create' &&
          (discard.confirming ? (
            // Confirmed in place, at the start of the row, away from Done: a slip never deletes (design review r2, R2-M1).
            <div
              className="key-discard"
              role="group"
              aria-label={`Delete ${k.name}?`}
              data-testid="secret-discard-confirm"
              onKeyDown={(e) => {
                // Escape while asking is "Keep it". The dialog itself is locked, so it stays open either way.
                if (e.key !== 'Escape' || discard.busy) return
                e.preventDefault()
                backToAsk()
              }}
            >
              <span className="vz-text">Delete “{k.name}”?</span>
              <button ref={keepRef} className="vz-button" onClick={() => backToAsk()} data-testid="secret-discard-keep">
                Keep it
              </button>
              <button
                className="vz-button"
                data-tone="red"
                aria-busy={discard.busy || undefined}
                onClick={remove}
                data-testid="secret-discard"
              >
                Delete
              </button>
            </div>
          ) : (
            <button
              ref={askRef}
              className="vz-button key-discard"
              onClick={() => {
                setDiscard({ busy: false, error: null, confirming: true })
                requestAnimationFrame(() => keepRef.current?.focus())
              }}
              data-testid="secret-discard-ask"
            >
              Delete this key…
            </button>
          ))}
        {offerSignIn && (
          <button className="vz-button" disabled={!saved || finishing} onClick={() => finish(true)} data-testid="secret-use">
            Done, and use it in this tab
          </button>
        )}
        <button className="vz-button" data-tone="blue" disabled={!saved || finishing} aria-busy={finishing || undefined} onClick={() => finish(false)} data-testid="secret-done">
          Done
        </button>
      </div>
    </Modal>
  )
}

function RotateDialog({ k, own, last, now, onCancel, onRotated, onLost, onRefused }: { k: ApiKey; own: boolean; last: boolean; now: number; onCancel: () => void; onRotated: (i: Issued) => void; onLost: (e: Error) => Promise<string | null>; onRefused: () => void }) {
  const { client } = useSession()
  const choices = overlapChoices(own || last)
  const [overlap, setOverlap] = useState(DEFAULT_OVERLAP)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  const seconds = choices.find((x) => x.id === overlap)?.seconds ?? 86_400
  const ends = seconds === 0
  const until = now + seconds * 1000
  const capped = k.expiresAt !== null && k.expiresAt < until
  return (
    <Modal labelledBy={`${id}-t`} locked={busy} onDismiss={onCancel} testid="rotate-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Rotate the key &ldquo;{k.name}&rdquo;?
      </h2>
      <p className="vz-dialog-text">A new secret replaces this key&apos;s secret; its name, scopes and expiry stay. Whatever holds the old secret must be given the new one.</p>
      <div className="vz-field">
        <span className="vz-label" id={`${id}-o`}>
          Keep the old secret working
        </span>
        <div className="vz-segmented" role="group" aria-labelledby={`${id}-o`}>
          {choices.map((x) => (
            <button type="button" key={x.id} aria-pressed={overlap === x.id} onClick={() => setOverlap(x.id)} data-overlap={x.id}>
              {x.id === 'now' ? 'No: end it now' : `For ${x.words}`}
            </button>
          ))}
        </div>
        <span className="vz-help" data-testid="rotate-help">
          {ends ? (
            'Anything still using the old secret is refused from now (a sender may get through for up to a minute while caches expire).'
          ) : (
            <>
              Both secrets work until <span className="vz-qty">{when(capped ? k.expiresAt! : until, now)}</span>
              {capped ? ', when the key expires' : ''}; then only the new one (the old one may get through for up to a minute more while caches expire).
            </>
          )}
          {own ? ' This tab is signed in with this key and keeps working until you press Done on the next window, then uses the new secret.' : ''}
          {own || last ? ` “End it now” is not offered: ${last ? 'this is the last admin key' : 'this tab holds this key'}, and if the new secret were lost before it is put to use, ${last ? 'nobody could manage this tenant' : 'this tab would be locked out'}.` : ''}
          {k.disabled ? ' The key is disabled: the new secret works once it is enabled.' : ''}
        </span>
      </div>
      {error && <Refusal text={error} testid="rotate-refused" />}
      <div className="vz-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          className="vz-button"
          data-tone={ends ? 'red' : 'blue'}
          aria-busy={busy || undefined}
          onClick={() => {
            if (busy) return
            setBusy(true)
            setError(null)
            rotateKey(client, k.id, seconds)
              .then(onRotated)
              .catch(async (e: Error) => {
                if (refusedForSure(e)) {
                  onRefused()
                  setError(refusalText(e))
                } else {
                  const text = await onLost(e)
                  if (text === null) return
                  setError(text)
                }
                setBusy(false)
              })
          }}
          data-testid="rotate-submit"
        >
          {ends ? 'Rotate and end the old secret' : 'Rotate key'}
        </button>
      </div>
    </Modal>
  )
}

function DeleteDialog({ k, own, now, onCancel, onDeleted, onLost, onRefused }: { k: ApiKey; own: boolean; now: number; onCancel: () => void; onDeleted: () => void; onLost: (e: Error) => Promise<string>; onRefused: () => void }) {
  const { client } = useSession()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [final, setFinal] = useState(false)
  const id = useId()
  const matches = typed === k.name
  const submit = () => {
    // Never sent unless the typed name is the key's name: control checks it too (confirmName).
    if (busy || !matches) return
    setBusy(true)
    setError(null)
    deleteKey(client, k.id, typed)
      .then(onDeleted)
      .catch(async (e: Error) => {
        if (refusedForSure(e)) {
          onRefused()
          setError(refusalText(e))
          setFinal(lastingRefusal(e))
        } else {
          const text = await onLost(e)
          if (text === 'gone') return onDeleted()
          setError(text)
        }
        setBusy(false)
      })
  }
  return (
    <Modal labelledBy={`${id}-t`} locked={busy} onDismiss={onCancel} testid="delete-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Delete the key &ldquo;{k.name}&rdquo;?
      </h2>
      <KeyFacts k={k} own={own} now={now} />
      <p className="vz-dialog-text">
        Anything using it is refused from now (a sender may get through for up to a minute while caches expire). This cannot be undone; disabling a key can be.
        {own ? ' This tab is signed out when it is deleted.' : ''}
      </p>
      <form
        className="vz-stack"
        method="post"
        action="about:blank"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        id={`${id}-f`}
      >
        <label className="vz-field">
          <span className="vz-label">
            Type the key&apos;s name, <span className="vz-qty">{k.name}</span>, to confirm
          </span>
          <input className="vz-input" data-mono="" autoFocus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="delete-confirm" />
        </label>
      </form>
      {error && <Refusal text={error} testid="delete-refused" />}
      <div className="vz-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        {!final && (
          <button className="vz-button" data-tone="red" type="submit" form={`${id}-f`} disabled={!matches} aria-busy={busy || undefined} data-testid="delete-submit">
            Delete key
          </button>
        )}
      </div>
    </Modal>
  )
}

function DisableOwnDialog({ k, onCancel, onDisabled, onLost, onRefused }: { k: ApiKey; onCancel: () => void; onDisabled: () => void; onLost: (e: Error) => Promise<string>; onRefused: () => void }) {
  const { client } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [final, setFinal] = useState(false)
  const id = useId()
  return (
    <Modal labelledBy={`${id}-t`} locked={busy} onDismiss={onCancel} testid="disable-own-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Disable the key this tab is signed in with?
      </h2>
      <p className="vz-dialog-text">
        &ldquo;{k.name}&rdquo; is refused from now, here too: this tab is signed out. Another admin key can enable it again.
      </p>
      {error && <Refusal text={error} testid="disable-own-refused" />}
      <div className="vz-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        {!final && (
        <button
          className="vz-button"
          data-tone="red"
          aria-busy={busy || undefined}
          onClick={() => {
            if (busy) return
            setBusy(true)
            setKeyDisabled(client, k.id, true)
              .then(onDisabled)
              .catch(async (e: Error) => {
                if (refusedForSure(e)) {
                  onRefused()
                  setError(refusalText(e))
                  setFinal(lastingRefusal(e))
                } else {
                  const text = await onLost(e)
                  if (text === 'done') return onDisabled()
                  setError(text)
                }
                setBusy(false)
              })
          }}
          data-testid="disable-own-submit"
        >
          Disable key
        </button>
        )}
      </div>
    </Modal>
  )
}
