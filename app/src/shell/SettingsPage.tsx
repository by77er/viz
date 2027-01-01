import { lazy, Suspense, useEffect, useState } from 'react'
import { recording, type Recording } from '../lib/recording'
import { useBackendInfo } from './AppShell'
import { Boundary, StoppedPage } from './ErrorBoundary'
import { instantText } from './RecordingBanner'
import { useSession } from './session'
import { useTheme, type ThemePref } from './theme'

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

/** In place of the tab's key on a recording, which has none: whose data it shows, and from when until when. */
function RecordedAccess({ recorded }: { recorded: Recording }) {
  const instant = (ms: number) => (
    <time className="vz-qty" dateTime={new Date(ms).toISOString()}>
      {instantText(ms, Date.now())}
    </time>
  )
  return (
    <dl className="vz-kv">
      <dt>Tenant</dt>
      <dd className="vz-num">{recorded.tenant}</dd>
      <dt>Key</dt>
      <dd>none (a recording, read-only)</dd>
      <dt>Recorded</dt>
      <dd>{instant(recorded.frozenAt)}</dd>
      <dt>Shown until</dt>
      <dd>{instant(recorded.expiresAt)}</dd>
    </dl>
  )
}

/** What this browser holds for viz: the key it is signed in with, and the theme; and, for a key with the admin scope, the tenant's keys (their dialogs are the page's only ones). */
export function SettingsPage() {
  const { session, keyLabel, signOut } = useSession()
  const { pref, setPref } = useTheme()
  const info = useBackendInfo()
  const keysNow = useAfterFirstPaint()
  const recorded = recording()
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
            {recorded ? 'Access' : 'Your key'}
          </h2>
          {recorded ? (
            <RecordedAccess recorded={recorded} />
          ) : session.status === 'in' && identity ? (
            <>
              <dl className="vz-kv">
                <dt>Tenant</dt>
                <dd className="vz-num">{identity.tenant}</dd>
                <dt>Key</dt>
                <dd>
                  {identity.name ?? 'unnamed'}
                  {identity.kind === 'agent' && ", an agent's key"}
                  {keyLabel ? (
                    <>
                      {' '}
                      (<span className="vz-code">{keyLabel}</span>)
                    </>
                  ) : null}
                </dd>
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
            <p className="vz-text">This server has no sign-in. Requests are sent without a key.</p>
          ) : session.status === 'in' && session.unchecked === 'asking' ? (
            <p className="vz-text">Checking your key.</p>
          ) : session.status === 'in' ? (
            <>
              <p className="vz-text">
                viz did not answer, so this page cannot say whose key you use{keyLabel ? <> (<span className="vz-code">{keyLabel}</span>)</> : null}.
              </p>
              <div className="vz-controls">
                <button className="vz-button" onClick={() => signOut('left')} data-testid="sign-out">
                  Sign out
                </button>
              </div>
            </>
          ) : session.status === 'checking' ? (
            <p className="vz-text">Checking your key.</p>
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
        {/* Last: its height is known only once the list has arrived, and nothing above it moves when it does. A recording has no keys. */}
        {session.status === 'in' && keysNow && !recorded && (
          // A file of its own: when it does not load (a release replaced it), the rest of the page stays, with Sign out.
          <Boundary
            fallback={(error) => (
              <section className="vz-section" aria-labelledby="keys-title">
                <h2 className="vz-section-title" id="keys-title">
                  Keys
                </h2>
                <StoppedPage error={error} />
              </section>
            )}
          >
            <Suspense fallback={null}>
              <KeysSection />
            </Suspense>
          </Boundary>
        )}
      </div>
    </div>
  )
}
