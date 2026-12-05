import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ControlApiError, PromApiError } from '../api/client'
import { createKey, deleteKey, fieldOf, listKeys, rotateKey, setKeyDisabled, type ApiKey, type Issued, type KeyList } from '../api/keys'
import type { Identity } from '../api/types'
import { useWaiting } from '../explore/waiting'
import { useSession } from '../shell/session'
import './keys.css'
import { byWords, EXPIRY, isLastAdmin, isThisTab, listText, masked, mayManage, OVERLAP, SCOPE_INFO, scopeWords, stateWords, usedWords, when } from './model'

/**
 * Settings, Keys: the tenant's API keys, for a key with the admin scope (control's key routes).
 * List; create, with the secret shown once; disable and enable; rotate with an overlap; delete
 * with the key's name typed. Nothing is changed on screen before control has answered: the list
 * is read again after every write, and a refusal is said in control's words where it was made.
 *
 * A secret control returns lives in this component's state while its dialog is open and nowhere
 * else: not in storage, an address or a log, and not in the page once the dialog is closed.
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
            <button className="vz-button" data-size="sm" onClick={() => signOut('left')} data-testid="keys-sign-in">
              Sign in with an admin key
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

/** How many rows the list's first frame holds: more than a 900 px window shows below the page's other sections. */
const FIRST_ROWS = 20

type DialogState =
  | { kind: 'create' }
  | { kind: 'secret'; issued: Issued; origin: 'create' | 'rotate'; ownNow: boolean }
  | { kind: 'rotate'; key: ApiKey }
  | { kind: 'delete'; key: ApiKey }
  | { kind: 'disable-own'; key: ApiKey }

interface Failure {
  keyName: string
  verb: string
  error: Error
  retry: () => void
}

function KeysManager({ identity }: { identity: Identity }) {
  const { client, connectionId, keyLabel, signOut: forget } = useSession()
  const navigate = useNavigate()
  // This tab's own key stopped working (disabled, deleted, rotated with no overlap): forget it and go to the sign-in form, which stands at Explore's address.
  const signOut = (reason: 'left' | 'refused') => {
    forget(reason)
    void navigate({ to: '/explore' })
  }
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => ['keys', connectionId], [connectionId])
  const list = useQuery<KeyList>({ queryKey, queryFn: ({ signal }) => listKeys(client, { signal }), retry: false, staleTime: 0 })
  const wait = useWaiting(list.isFetching && !list.data)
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
  const [failure, setFailure] = useState<Failure | null>(null)
  const textId = useId()
  const [textOpen, setTextOpen] = useState(false)

  const keys = list.data?.items ?? []
  // A long list is painted a screen of rows first and the rest in the next frame (coarse first, refined in place): fifty
  // rows' style and layout in one frame took the answer's paint past 100 ms at 4x CPU ("Speed (keys)").
  const [drawn, setDrawn] = useState(FIRST_ROWS)
  useEffect(() => {
    if (keys.length <= drawn) return
    const r = requestAnimationFrame(() => setDrawn(Number.POSITIVE_INFINITY))
    return () => cancelAnimationFrame(r)
  }, [keys.length, drawn])
  const rows = keys.slice(0, drawn)
  const thisTab = (k: ApiKey) => isThisTab(k, keyLabel, identity)
  const mine = (subject: string) => subject === identity.subject || keys.some((k) => subject === `key:${k.id}` && thisTab(k))

  const open = (d: DialogState, from: string) => {
    returnTo.current = from
    setFailure(null)
    setDialog(d)
  }
  const close = () => {
    setDialog(null)
    // Focus goes back to what opened the dialog, or to "New key…" when that is gone (a deleted key's row).
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(returnTo.current) ?? document.querySelector<HTMLElement>('[data-testid=new-key]')
      el?.focus()
    })
  }
  const reread = () => void queryClient.invalidateQueries({ queryKey })

  const toggle = (k: ApiKey, disabled: boolean) => {
    if (busy) return
    setBusy(k.id)
    setFailure(null)
    setKeyDisabled(client, k.id, disabled)
      .then(() => {
        if (disabled && thisTab(k)) {
          signOut('refused')
          return
        }
        reread()
      })
      .catch((e: Error) => setFailure({ keyName: k.name, verb: disabled ? 'disable' : 'enable', error: e, retry: () => toggle(k, disabled) }))
      .finally(() => setBusy(null))
  }

  const error = list.error as Error | null
  const forbidden = error instanceof PromApiError && error.status === 403
  const refused = error instanceof PromApiError && error.status === 401

  return (
    <div className="vz-sections" aria-busy={list.isFetching} data-testid="keys-region">
      <div className="vz-stack">
        <p className="vz-secondary" data-testid="keys-lead">
          {list.data ? (
            <>
              <span className="vz-qty">{keys.length}</span> {keys.length === 1 ? 'key' : 'keys'} in {identity.tenant}.{' '}
            </>
          ) : null}
          A key&apos;s secret is shown once, when the key is made or rotated; viz keeps only a hash of it.
        </p>
        <div className="vz-controls">
          <button className="vz-button" data-tone="blue" onClick={() => open({ kind: 'create' }, '[data-testid=new-key]')} data-testid="new-key">
            New key…
          </button>
        </div>
      </div>
      {wait.shown && !list.data && !error && (
        <div className="vz-progress" data-unmeasured="" data-testid="keys-progress">
          <div className="vz-progress-text">
            <span role="status">Asking the API for this tenant&apos;s keys.</span>
            <span className="vz-qty" aria-hidden="true">
              {(wait.elapsedMs / 1000).toFixed(1)} s
            </span>
          </div>
        </div>
      )}
      {error && !list.data ? (
        <div className="vz-empty" role="alert" data-testid={forbidden ? 'keys-forbidden' : 'keys-error'}>
          <p className="vz-empty-title">
            <span className="vz-mark" data-state="critical" />
            {forbidden ? 'This key may not manage keys' : refused ? 'The API no longer accepts this tab\'s key' : 'The keys could not be listed'}
          </p>
          <p data-testid="keys-error-message">
            {error.message}
            {error instanceof ControlApiError && error.fix ? ` ${error.fix}` : ''}
          </p>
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
          <div>
            <p className="vz-table-caption" data-testid="keys-caption">
              <span className="vz-qty">{rows.length}</span> of <span className="vz-qty">{keys.length}</span> keys, oldest first
              {list.data.usageKnown ? '' : '. The API does not report last use yet'}.
            </p>
            <div className="vz-table-wrap">
              <table className="vz-table" data-fold="wide" role="table" data-testid="keys-table">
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
                      Last used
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
                    const last = isLastAdmin(k, keys, now)
                    return (
                      <tr role="row" key={k.id} data-testid="key-row" data-key-id={k.id} data-state={st.state}>
                        <td role="cell" data-key="">
                          {/* One run of text: a folded row lays the key's cell out as a box, which would drop the space. */}
                          <span>
                            {k.name}
                            {thisTab(k) ? (
                              <>
                                {' '}
                                <span className="vz-secondary">(this tab)</span>
                              </>
                            ) : null}
                          </span>
                        </td>
                        <td role="cell" data-label="Can" className="cell-wrap">
                          <span className="vz-num">{k.scopes.join(', ')}</span>
                          {k.kind === 'agent' ? <span className="vz-phrase">. An agent&apos;s key</span> : null}
                        </td>
                        <td role="cell" data-label="Key" className="vz-num">
                          {k.prefix}
                        </td>
                        <td role="cell" data-label="Created" className="cell-wrap">
                          <span className="vz-qty">{when(k.createdAt, now)}</span> <span className="vz-phrase">by {byWords(k, mine)}</span>
                        </td>
                        <td role="cell" data-label="Last used">
                          {usedWords(k, list.data!.usageKnown, now)}
                        </td>
                        <td role="cell" data-label="State" data-priority="1" className="cell-wrap" data-testid="key-state">
                          {/* Enabled: the ok square. Disabled: paused by a person, two bars (neutral). Expired: the dash (Status has no mark for "ended"). */}
                          <span className="vz-status" data-state={st.state === 'enabled' ? 'ok' : st.state === 'disabled' ? 'silenced' : undefined}>
                            <span>
                              {st.words}
                              {last ? '. The last admin key' : ''}
                            </span>
                          </span>
                        </td>
                        <td role="cell" className="vz-row-actions">
                          <RowMenu
                            k={k}
                            last={last}
                            busy={busy === k.id}
                            onToggle={() => (thisTab(k) && !k.disabled ? open({ kind: 'disable-own', key: k }, `[data-testid="key-actions-${k.id}"]`) : toggle(k, !k.disabled))}
                            onRotate={() => open({ kind: 'rotate', key: k }, `[data-testid="key-actions-${k.id}"]`)}
                            onDelete={() => open({ kind: 'delete', key: k }, `[data-testid="key-actions-${k.id}"]`)}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {failure && (
            <div className="vz-notice" role="alert" data-testid="keys-notice">
              <span className="vz-mark" data-state="critical" />
              <p>
                Could not {failure.verb} &ldquo;{failure.keyName}&rdquo;: {failure.error.message}
                {failure.error instanceof ControlApiError && failure.error.fix ? ` ${failure.error.fix}` : ''} Nothing was changed.
              </p>
              <button className="vz-button" data-size="sm" onClick={failure.retry} data-testid="keys-notice-retry">
                Try again
              </button>
              <button className="vz-button" data-size="sm" data-quiet onClick={() => setFailure(null)}>
                Dismiss
              </button>
            </div>
          )}
          {keys.length === 1 && (
            <p className="vz-text" data-testid="keys-only-one">
              This is the tenant&apos;s only key. Make a key for each sender, tool and person, with only what each needs, so that one can be rotated or disabled without stopping the others.
            </p>
          )}
          <details className="vz-details" onToggle={(e) => setTextOpen((e.target as HTMLDetailsElement).open)} data-testid="keys-text">
            <summary>Text form of the keys</summary>
            {textOpen && (
              <pre className="vz-query code-scroll is-prose" tabIndex={0} aria-label="Text form of the keys" id={textId}>
                {listText(keys, identity.tenant, list.data.usageKnown, now, thisTab)}
              </pre>
            )}
          </details>
        </div>
      ) : null}

      {dialog?.kind === 'create' && (
        <CreateDialog
          onCancel={close}
          onCreated={(issued) => {
            reread()
            setDialog({ kind: 'secret', issued, origin: 'create', ownNow: false })
          }}
        />
      )}
      {dialog?.kind === 'secret' && (
        <SecretDialog
          issued={dialog.issued}
          origin={dialog.origin}
          ownNow={dialog.ownNow}
          onDone={() => {
            const own = dialog.ownNow
            close()
            if (own) signOut('refused')
          }}
          onDiscarded={() => {
            reread()
            close()
          }}
        />
      )}
      {dialog?.kind === 'rotate' && (
        <RotateDialog
          k={dialog.key}
          own={thisTab(dialog.key)}
          now={now}
          onCancel={close}
          onRotated={(issued, overlap) => {
            const ownNow = thisTab(dialog.key) && overlap === 0
            // This tab's key with no overlap is refused from now: reading the list again would only be refused.
            if (!ownNow) reread()
            setDialog({ kind: 'secret', issued, origin: 'rotate', ownNow })
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          k={dialog.key}
          own={thisTab(dialog.key)}
          onCancel={close}
          onDeleted={() => {
            const own = thisTab(dialog.key)
            close()
            if (own) signOut('left')
            else reread()
          }}
        />
      )}
      {dialog?.kind === 'disable-own' && (
        <DisableOwnDialog
          k={dialog.key}
          onCancel={close}
          onDisabled={() => {
            close()
            signOut('refused')
          }}
        />
      )}
    </div>
  )
}

/** A native modal dialog on the system's scrim. `onCancel` absent: Escape does nothing (a secret shown once). */
function Modal({ labelledBy, onCancel, children, testid }: { labelledBy: string; onCancel?: () => void; children: ReactNode; testid: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (!d.open) d.showModal()
    return () => {
      if (d.open) d.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="vz-dialog"
      aria-labelledby={labelledBy}
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault()
        onCancel?.()
      }}
      data-testid={testid}
    >
      {children}
    </dialog>
  )
}

/** "Actions…" for one key: Disable or Enable, Rotate…, Delete…. The last admin key's menu says why it offers neither Disable nor Delete. */
function RowMenu({ k, last, busy, onToggle, onRotate, onDelete }: { k: ApiKey; last: boolean; busy: boolean; onToggle: () => void; onRotate: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const noteId = useId()
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    anchor.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])
  const choose = (act: () => void) => () => {
    setOpen(false)
    act()
  }
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(anchor.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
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
        <div className="vz-menu" role="menu" aria-label={`Actions for ${k.name}`} aria-describedby={last ? noteId : undefined} data-open="" data-align="end" data-testid="key-menu">
        {!last && (
          <button role="menuitem" onClick={choose(onToggle)} data-testid="key-toggle">
            {k.disabled ? 'Enable' : 'Disable'}
          </button>
        )}
        <button role="menuitem" onClick={choose(onRotate)} data-testid="key-rotate">
          Rotate…
        </button>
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
            Disable and Delete are not offered: this is the last enabled key with the admin scope, and without it nobody could manage this tenant. Make another admin key first.
          </p>
        )}
        </div>
      )}
    </div>
  )
}

/** A refusal said where it was made: control's words and its fix. */
function Refusal({ error, testid }: { error: Error; testid: string }) {
  return (
    <p className="vz-help" data-error="" role="alert" data-testid={testid}>
      <span className="vz-mark" data-state="critical" />
      {error.message}
      {error instanceof ControlApiError && error.fix ? ` ${error.fix}` : ''} Nothing was changed.
    </p>
  )
}

function CreateDialog({ onCancel, onCreated }: { onCancel: () => void; onCreated: (i: Issued) => void }) {
  const { client } = useSession()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>([])
  const [kind, setKind] = useState<'key' | 'agent'>('key')
  const [expiry, setExpiry] = useState(EXPIRY[0]!.id)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ field: string | null; error: Error } | null>(null)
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
    createKey(client, { name: name.trim(), scopes, kind, expiresAt })
      .then(onCreated)
      .catch((e: Error) => {
        // control's 409 name-taken names no field; it is about the name.
        const field = fieldOf(e) ?? (e instanceof ControlApiError && e.errorType === 'name-taken' ? 'name' : null)
        setProblem({ field, error: e })
        setBusy(false)
      })
  }
  return (
    <Modal labelledBy={`${id}-t`} onCancel={busy ? undefined : onCancel} testid="create-dialog">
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
      {problem && problem.field !== 'name' && problem.field !== 'scopes' && <Refusal error={problem.error} testid="create-refused" />}
      <div className="vz-dialog-actions">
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
function SecretDialog({ issued, origin, ownNow, onDone, onDiscarded }: { issued: Issued; origin: 'create' | 'rotate'; ownNow: boolean; onDone: () => void; onDiscarded: () => void }) {
  const { client } = useSession()
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no')
  const [saved, setSaved] = useState(false)
  const [discard, setDiscard] = useState<{ busy: boolean; error: Error | null }>({ busy: false, error: null })
  const id = useId()
  const valueRef = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    if (copied !== 'yes') return
    const t = setTimeout(() => setCopied('no'), 2000)
    return () => clearTimeout(t)
  }, [copied])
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
  const overlapUntil = origin === 'rotate' && issued.overlapSeconds ? issued.key.previousSecretValidUntil : null
  return (
    <Modal labelledBy={`${id}-t`} testid="secret-dialog">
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
        <p className="vz-help" data-error="">
          <span className="vz-mark" data-state="warn" />
          This is the only time the key is shown. viz keeps a hash of it and cannot show it again.
          {origin === 'rotate'
            ? ownNow
              ? ' This tab was signed in with the old secret, which no longer works: after Done, sign in with this one.'
              : overlapUntil !== null
                ? ` The old secret works until ${when(overlapUntil, Date.now())}.`
                : ' The old secret no longer works.'
            : ''}
        </p>
        <label className="vz-check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} data-testid="secret-saved" />I have saved the key
        </label>
      </div>
      {discard.error && <Refusal error={discard.error} testid="secret-discard-refused" />}
      <div className="vz-dialog-actions">
        {origin === 'create' && (
          <button
            className="vz-button"
            data-quiet=""
            aria-busy={discard.busy || undefined}
            onClick={() => {
              if (discard.busy) return
              setDiscard({ busy: true, error: null })
              deleteKey(client, k.id, k.name)
                .then(onDiscarded)
                .catch((e: Error) => setDiscard({ busy: false, error: e }))
            }}
            data-testid="secret-discard"
          >
            Discard this key
          </button>
        )}
        <button className="vz-button" data-tone="blue" disabled={!saved} onClick={onDone} data-testid="secret-done">
          Done
        </button>
      </div>
    </Modal>
  )
}

function RotateDialog({ k, own, now, onCancel, onRotated }: { k: ApiKey; own: boolean; now: number; onCancel: () => void; onRotated: (i: Issued, overlap: number) => void }) {
  const { client } = useSession()
  const [overlap, setOverlap] = useState(OVERLAP[0]!.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const id = useId()
  const seconds = OVERLAP.find((x) => x.id === overlap)?.seconds ?? 0
  return (
    <Modal labelledBy={`${id}-t`} onCancel={busy ? undefined : onCancel} testid="rotate-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Rotate the key &ldquo;{k.name}&rdquo;?
      </h2>
      <p className="vz-dialog-text">A new secret replaces this key&apos;s secret; its name, scopes and expiry stay. Whatever holds the old secret must be given the new one.</p>
      <div className="vz-field">
        <span className="vz-label" id={`${id}-o`}>
          Keep the old secret working
        </span>
        <div className="vz-segmented" role="group" aria-labelledby={`${id}-o`}>
          {OVERLAP.map((x) => (
            <button type="button" key={x.id} aria-pressed={overlap === x.id} onClick={() => setOverlap(x.id)} data-overlap={x.id}>
              {x.id === 'now' ? 'No: end it now' : `For ${x.words}`}
            </button>
          ))}
        </div>
        <span className="vz-help" data-testid="rotate-help">
          {seconds === 0 ? 'Anything still using the old secret is refused from now.' : <>Both secrets work until <span className="vz-qty">{when(now + seconds * 1000, now)}</span>; then only the new one.</>}
          {own ? (seconds === 0 ? ' This tab is signed in with this key and will need the new secret.' : ' This tab is signed in with this key and keeps working until then.') : ''}
        </span>
      </div>
      {error && <Refusal error={error} testid="rotate-refused" />}
      <div className="vz-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          className="vz-button"
          data-tone="blue"
          aria-busy={busy || undefined}
          onClick={() => {
            if (busy) return
            setBusy(true)
            setError(null)
            rotateKey(client, k.id, seconds)
              .then((i) => onRotated(i, seconds))
              .catch((e: Error) => {
                setError(e)
                setBusy(false)
              })
          }}
          data-testid="rotate-submit"
        >
          Rotate key
        </button>
      </div>
    </Modal>
  )
}

function DeleteDialog({ k, own, onCancel, onDeleted }: { k: ApiKey; own: boolean; onCancel: () => void; onDeleted: () => void }) {
  const { client } = useSession()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const id = useId()
  const matches = typed === k.name
  const submit = () => {
    // Never sent unless the typed name is the key's name: control checks it too (confirmName).
    if (busy || !matches) return
    setBusy(true)
    setError(null)
    deleteKey(client, k.id, typed)
      .then(onDeleted)
      .catch((e: Error) => {
        setError(e)
        setBusy(false)
      })
  }
  return (
    <Modal labelledBy={`${id}-t`} onCancel={busy ? undefined : onCancel} testid="delete-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Delete the key &ldquo;{k.name}&rdquo;?
      </h2>
      <p className="vz-dialog-text">
        Anything using it is refused from now (a sender may get through for up to a minute while caches expire). This cannot be undone; disabling a key can be.
        {own ? ' This tab is signed in with this key and is signed out when it is deleted.' : ''}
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
      {error && <Refusal error={error} testid="delete-refused" />}
      <div className="vz-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button className="vz-button" data-tone="red" type="submit" form={`${id}-f`} disabled={!matches} aria-busy={busy || undefined} data-testid="delete-submit">
          Delete key
        </button>
      </div>
    </Modal>
  )
}

function DisableOwnDialog({ k, onCancel, onDisabled }: { k: ApiKey; onCancel: () => void; onDisabled: () => void }) {
  const { client } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const id = useId()
  return (
    <Modal labelledBy={`${id}-t`} onCancel={busy ? undefined : onCancel} testid="disable-own-dialog">
      <h2 className="vz-dialog-title" id={`${id}-t`}>
        Disable the key this tab is signed in with?
      </h2>
      <p className="vz-dialog-text">
        &ldquo;{k.name}&rdquo; is refused from now, here too: this tab is signed out. Another admin key can enable it again.
      </p>
      {error && <Refusal error={error} testid="disable-own-refused" />}
      <div className="vz-dialog-actions">
        <button className="vz-button" data-quiet="" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          className="vz-button"
          data-tone="red"
          aria-busy={busy || undefined}
          onClick={() => {
            if (busy) return
            setBusy(true)
            setKeyDisabled(client, k.id, true)
              .then(onDisabled)
              .catch((e: Error) => {
                setError(e)
                setBusy(false)
              })
          }}
          data-testid="disable-own-submit"
        >
          Disable key
        </button>
      </div>
    </Modal>
  )
}

