import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useWaiting } from '../explore/waiting'
import { CONNECTION, TRY_EVERY_MS, useConnection } from '../lib/connection'
import { useDeviceSkew } from '../lib/deviceClock'
import { installFocusKeeper } from '../lib/focusKeeper'
import { recording } from '../lib/recording'
import { useAnyEarlier } from '../shared/earlier'
import { WaitingLine } from '../shared/Waiting'
import { ClockBanner, wrongWords } from './ClockBanner'
import { CommandPalette } from './CommandPalette'
import { ErrorBoundary } from './ErrorBoundary'
import { useCommands, useCommandsControl, type Command } from './commands'
import { RecordingBanner } from './RecordingBanner'
import { isReleased, type View } from './released'
import { useSession } from './session'
import { SignIn } from './SignIn'
import { useTheme } from './theme'

/** The version Settings shows, and whether this is the mock. Asked only once signed in: it needs the key. */
export function useBackendInfo() {
  const { client, connectionId, session } = useSession()
  return useQuery({
    queryKey: ['buildinfo', connectionId],
    queryFn: ({ signal }) => client.buildInfo({ signal }),
    enabled: session.status === 'in',
    retry: false,
    staleTime: 5 * 60_000,
  })
}

/** The development mock says what it is: the page shows data that is not a deployment's. */
function MockBanner() {
  return (
    <div role="status" data-testid="mock-banner" className="vz-banner">
      <span className="vz-mark" data-state="warn" />
      <p>This is the development mock: synthetic data and a subset of PromQL. It is not a viz deployment.</p>
    </div>
  )
}

/** A page that shows a tenant's data: the sign-in form until the API has said who the key is. */
export function RequireKey({ children }: { children: ReactNode }) {
  const { session } = useSession()
  const wait = useWaiting(session.status === 'checking')
  if (session.status === 'in') return <>{children}</>
  if (session.status === 'out') return <SignIn reason={session.reason} detail={session.detail} />
  // Asking who the key is. Nothing under 400 ms, not even an empty page (a box here would be
  // moved by a banner that arrives with the answer); then what is being waited for, and for how long.
  if (!wait.shown) return null
  return (
    <div className="vz-page" aria-busy="true" data-testid="checking">
      <WaitingLine wait={wait} words="Checking your key." />
    </div>
  )
}

/**
 * Said once for every page, over whatever each of them last read: viz cannot be reached (lib/connection.ts), and what may be done about it.
 * A banner that has to stay longer than the loss says that it is over, in the same place and as high as it was, so that nothing moves
 * twice. That is for the eye: the polite line under it says it to everybody else, once.
 */
function OfflineBanner() {
  const { lost, noNetwork } = useConnection()
  const earlier = useAnyEarlier()
  const box = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  useLayoutEffect(() => {
    if (lost && box.current) height.current = box.current.offsetHeight
  })
  // Two elements, not one whose words change: an alert that changes is spoken again.
  if (!lost)
    return (
      <div key="back" aria-hidden="true" className="vz-banner" data-testid="offline-banner" data-over="" style={{ minHeight: height.current }}>
        <span className="vz-mark" data-state="ok" />
        <p>{BACK}</p>
      </div>
    )
  return (
    <div key="lost" ref={box} role="alert" className="vz-banner" data-testid="offline-banner">
      <span className="vz-mark" data-state="critical" />
      <p>
        {noNetwork ? 'This device has no network.' : 'viz does not answer. Check your connection.'} {earlier ? 'What you see is from before; this page' : 'This page'} tries again every{' '}
        <span className="vz-qty">{TRY_EVERY_MS / 1000} s</span>.
      </p>
    </div>
  )
}
const BACK = 'viz answers again.'

/** An address that names no page: what may be wrong with it, and the pages there are. */
export function NoSuchPage() {
  useEffect(() => {
    document.title = 'No page · viz'
  }, [])
  return (
    <div className="vz-page" data-testid="no-such-page">
      <section className="vz-start" aria-labelledby="no-page">
        <h1 className="vz-section-title" id="no-page">
          No page at this address
        </h1>
        <p>It may have moved, or the link may be cut short.</p>
        <ul className="vz-links">
          <li>
            <Link to="/explore" className="vz-link">
              Explore
            </Link>
          </li>
          <li>
            <Link to="/dashboards" className="vz-link">
              Dashboards
            </Link>
          </li>
          <li>
            <Link to="/monitors" className="vz-link">
              Monitors
            </Link>
          </li>
          <li>
            <Link to="/help" className="vz-link">
              Help
            </Link>
          </li>
        </ul>
      </section>
    </div>
  )
}

export function AppShell() {
  const navigate = useNavigate()
  // The page the outlet is showing (the match it renders, which follows the address a moment later): a page that stopped is left behind with it.
  const page = useRouterState({ select: (s) => s.matches[s.matches.length - 1]?.id ?? '' })
  const { setPref } = useTheme()
  const { session, client, signOut } = useSession()
  const { lost, told } = useConnection()
  const { setPaletteOpen } = useCommandsControl()
  const clock = wrongWords(useDeviceSkew())
  const info = useBackendInfo()
  const recorded = recording()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        // Functional update: the listener must not depend on a possibly stale closure.
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setPaletteOpen])

  // A control that goes away while it has focus hands the focus on; it never falls to the document.
  useEffect(() => installFocusKeeper(), [])

  const signedIn = session.status === 'in'
  // Whether viz answers matters while there are pages to read; the sign-in form says itself when nothing answered it.
  useEffect(() => (signedIn ? CONNECTION.tries((signal) => client.reach(signal)) : undefined), [signedIn, client])
  useCommands(
    'shell',
    [
      // The sections this version lists (released.ts); an unlisted one is reached by its address only.
      ...(
        [
          ['explore', { id: 'nav-explore', group: 'Navigation', title: 'Go to Explore', keywords: 'metrics query promql', run: () => void navigate({ to: '/explore' }) }],
          ['dashboards', { id: 'nav-dashboards', group: 'Navigation', title: 'Go to Dashboards', keywords: 'boards panels overview list', run: () => void navigate({ to: '/dashboards' }) }],
          ['monitors', { id: 'nav-monitors', group: 'Navigation', title: 'Go to Monitors', keywords: 'alerts alerting firing on call acknowledge silence', run: () => void navigate({ to: '/monitors' }) }],
          ['help', { id: 'nav-help', group: 'Navigation', title: 'Go to Help', keywords: 'keyboard shortcuts about docs', run: () => void navigate({ to: '/help' }) }],
          ['settings', { id: 'nav-settings', group: 'Navigation', title: 'Go to Settings', keywords: 'api key tenant theme sign out', run: () => void navigate({ to: '/settings' }) }],
        ] satisfies [View, Command][]
      )
        .filter(([view]) => isReleased(view))
        .map(([, command]) => command),
      { id: 'theme-light', group: 'Settings', title: 'Use the light theme', run: () => setPref('light') },
      { id: 'theme-dark', group: 'Settings', title: 'Use the dark theme', run: () => setPref('dark') },
      { id: 'theme-system', group: 'Settings', title: 'Follow the system theme', run: () => setPref('system') },
      // A recording has nothing to sign out of.
      ...(signedIn && session.unchecked !== 'no-control' && !recorded ? [{ id: 'sign-out', group: 'Settings' as const, title: 'Sign out', keywords: 'api key forget', run: () => signOut('left') }] : []),
    ],
    signedIn ? 'in' : 'out',
  )

  // Known with the identity, which a page that shows data has before its first frame (so the
  // banner is there from the start and nothing moves); the build information says it too.
  const mock = signedIn && (session.identity?.mock === true || info.data?.mock === true)
  const tenant = signedIn ? session.identity?.tenant : undefined

  return (
    <>
      <a href="#main" className="vz-button vz-skip">
        Skip to content
      </a>
      <nav className="vz-nav" aria-label="Sections">
        <span className="vz-nav-name">viz</span>
        {isReleased('explore') && <Link to="/explore">Explore</Link>}
        {isReleased('dashboards') && <Link to="/dashboards">Dashboards</Link>}
        {isReleased('monitors') && <Link to="/monitors">Monitors</Link>}
        {isReleased('help') && <Link to="/help">Help</Link>}
        {/* The tenant is the key's, never a choice: text, not a link. */}
        {tenant && (
          <span className="vz-nav-end vz-secondary" data-testid="tenant" title={recorded ? `A recording of the tenant ${tenant}` : `Signed in to the tenant ${tenant}`}>
            {tenant}
          </span>
        )}
        {isReleased('settings') && (
          <Link to="/settings" className={tenant ? undefined : 'vz-nav-end'}>
            Settings
          </Link>
        )}
      </nav>

      {(mock || told === 'banner' || clock || recorded) && (
        <div className="vz-page app-notices">
          {recorded && <RecordingBanner recorded={recorded} />}
          {mock && <MockBanner />}
          {told === 'banner' && <OfflineBanner />}
          {clock && <ClockBanner by={clock.by} way={clock.way} />}
        </div>
      )}

      {/* The banner says by itself that it came. That it went is said here, without interrupting anybody. */}
      <p role="status" className="vz-sr" data-testid="connection-back">
        {told === 'over' || (told === 'banner' && !lost) ? BACK : ''}
      </p>

      <main id="main">
        {/* Something that throws in a page (the chart's script on a result it cannot draw) shows what happened, not an empty document. */}
        <ErrorBoundary resetKey={page}>
          <Outlet />
        </ErrorBoundary>
      </main>

      <CommandPalette />
    </>
  )
}
