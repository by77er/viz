import { lazy, Suspense, useEffect, useState } from 'react'
import { useBackendInfo } from './AppShell'
import { useSession } from './session'
import { useTheme, type ThemePref } from './theme'
import { LOCAL, momentText, zoneName } from '../lib/timeInput'

/** The tenant's keys (src/keys/): a chunk of its own, fetched when the section is first rendered. */
const KeysSection = lazy(() => import('../keys/KeysSection'))

/**
 * True once the page's first frame has been painted. The keys section is rendered only then: rendering the lazy
 * section in the same render as the page cost the phone's Settings shell about 10 ms at the 75th percentile against
 * main, which has no keys section (round 6, measured: `app/README.md`, "Speed (keys)"). A frame callback runs before
 * that frame's paint, so the flag is set from a task queued by it, which runs after the paint. Nothing of the keys is
 * started before then: fetching the section's chunk from this effect, which React runs before the paint after a press,
 * cost the shell about as much again once main was merged (round 7, measured: a build that only fetched it was as slow
 * as the branch, one that only rendered it was level with main).
 */
function useAfterFirstPaint(): boolean {
  const [painted, setPainted] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setPainted(true), 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [])
  return painted
}

const THEMES: [ThemePref, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
]

/** An instant as the app writes one: "16 Dec 00:00 UTC", in the reader's zone. */
function Moment({ iso }: { iso: string }) {
  const ms = Date.parse(iso)
  return (
    <time className="vz-qty" dateTime={iso}>
      {momentText(ms / 1000, ms)} {zoneName(LOCAL, ms)}
    </time>
  )
}

/** What this browser holds for viz: the key it is signed in with, and the theme; and, for a key with the admin scope, the tenant's keys (their dialogs are the page's only ones). */
export function SettingsPage() {
  const { session, keyLabel, signOut, publicSession } = useSession()
  const { pref, setPref } = useTheme()
  const info = useBackendInfo()
  const keysNow = useAfterFirstPaint()
  useEffect(() => {
    document.title = 'Settings · viz'
  }, [])
  const identity = session.status === 'in' ? session.identity : null
  return (
    <div className="vz-page">
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title">Settings</h1>
        </div>
      </header>
      <div className="vz-sections">
        <section className="vz-section" aria-labelledby="set-key" data-testid="settings-key">
          <h2 className="vz-section-title" id="set-key">
            {publicSession ? 'Access' : <>This tab&apos;s key</>}
          </h2>
          {session.status === 'in' && identity && publicSession ? (
            <>
              <dl className="vz-kv">
                <dt>Tenant</dt>
                <dd className="vz-num">{identity.tenant}</dd>
                <dt>Key</dt>
                <dd>{publicSession.frozenAt ? 'none (a recording, read-only)' : 'none (public demo, read-only)'}</dd>
                {/* A recording has no key whose scopes a visitor could need to know (review 2 n3). */}
                {!publicSession.frozenAt && (
                  <>
                    <dt>Scopes</dt>
                    <dd className="vz-num">{identity.scopes.length ? identity.scopes.join(', ') : 'none'}</dd>
                  </>
                )}
                {publicSession.frozenAt && (
                  <>
                    <dt>Recorded</dt>
                    <dd>
                      <Moment iso={publicSession.frozenAt} />
                    </dd>
                  </>
                )}
                <dt>{publicSession.frozenAt ? 'Shown until' : 'Demo ends'}</dt>
                <dd>
                  <Moment iso={publicSession.expiresAt} />
                </dd>
              </dl>
              {/* A recording (D97) has nothing behind it to sign in to. */}
              {!publicSession.frozenAt && (
                <div className="vz-controls">
                  <button className="vz-button" onClick={() => signOut('sign-in')} data-testid="sign-in-public">
                    Sign in with a key
                  </button>
                </div>
              )}
            </>
          ) : session.status === 'in' && identity ? (
            <>
              <dl className="vz-kv">
                <dt>Tenant</dt>
                <dd className="vz-num">{identity.tenant}</dd>
                <dt>Key</dt>
                <dd>
                  {identity.name ?? 'unnamed'}
                  {keyLabel ? (
                    <>
                      {' '}
                      (<span className="vz-qty">{keyLabel}</span>)
                    </>
                  ) : null}
                </dd>
                <dt>Kind</dt>
                <dd>{identity.kind === 'agent' ? 'an agent\'s key' : 'a key'}</dd>
                <dt>Scopes</dt>
                <dd className="vz-num">{identity.scopes.length ? identity.scopes.join(', ') : 'none'}</dd>
                <dt>Kept</dt>
                <dd>in this tab, until you sign out or close it</dd>
              </dl>
              <div className="vz-controls">
                <button className="vz-button" onClick={() => signOut('left')} data-testid="sign-out">
                  Sign out
                </button>
              </div>
            </>
          ) : session.status === 'in' && session.unchecked === 'no-control' ? (
            <p className="vz-text">This API has no sign-in: it answered HTTP 404 to the question of whose key this is. Requests are sent without a key.</p>
          ) : session.status === 'in' && session.unchecked === 'asking' ? (
            <p className="vz-text">Asking the API who this tab's key is.</p>
          ) : session.status === 'in' ? (
            <>
              <p className="vz-text">
                This tab holds a key{keyLabel ? <> (<span className="vz-qty">{keyLabel}</span>)</> : null}, but the API did not answer when asked whose it is. Queries are sent with it and say
                if it is refused.
              </p>
              <div className="vz-controls">
                <button className="vz-button" onClick={() => signOut('left')} data-testid="sign-out">
                  Sign out
                </button>
              </div>
            </>
          ) : session.status === 'checking' ? (
            <p className="vz-text">Asking the API who this tab's key is.</p>
          ) : (
            <p className="vz-text">Not signed in. Explore asks for a key.</p>
          )}
        </section>
        <section className="vz-section" aria-labelledby="set-theme">
          <h2 className="vz-section-title" id="set-theme">
            Theme
          </h2>
          <div className="vz-controls">
            <div className="vz-segmented" role="group" aria-labelledby="set-theme">
              {THEMES.map(([p, label]) => (
                <button key={p} type="button" aria-pressed={pref === p} onClick={() => setPref(p)} data-testid={`theme-${p}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <p className="vz-secondary">System follows this device's setting. The choice is kept in this browser.</p>
        </section>
        <section className="vz-section" aria-labelledby="set-api">
          <h2 className="vz-section-title" id="set-api">
            API
          </h2>
          <dl className="vz-kv">
            <dt>Address</dt>
            <dd className="vz-num">{window.location.origin}/api/v1</dd>
            <dt>Version</dt>
            <dd className="vz-num" data-testid="api-version">
              {info.data ? `${info.data.version}${info.data.revision ? ` (${info.data.revision})` : ''}` : info.isError ? 'not reported' : session.status === 'in' ? 'asking' : 'shown once signed in'}
            </dd>
          </dl>
        </section>
        {/* Last: its height is known only once the list has arrived, and nothing above it moves when it does.
            Not in the public demo (D93): the tab holds no key to sign out of, and the section above offers the sign-in. */}
        {session.status === 'in' && keysNow && !publicSession && (
          <Suspense fallback={null}>
            <KeysSection />
          </Suspense>
        )}
      </div>
    </div>
  )
}
