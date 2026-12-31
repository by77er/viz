import type { MouseEvent, ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'

/**
 * A link that someone wrote as an address: in a dashboard's note, or as a monitor's runbook. An address of this app's own origin
 * opens in the tab it is pressed in, as the bar's links do, so Back leads to where the reader was and the tab's key is still
 * there (a new tab has none). Any other address opens a new tab, which keeps the page the reader is working on.
 */

/** Where an address leads from `origin`: a path of this origin, or another site; null when it is no web address. Pure. */
export function placeOf(href: string, origin: string): { path: string } | { site: string } | null {
  // A path as it is written in a note, and never "//host", which is another site.
  const own = /^\/(?![/\\])/.test(href)
  if (!own && !/^https?:\/\//i.test(href)) return null
  let u: URL
  try {
    u = new URL(href, own ? origin || 'http://app' : undefined)
  } catch {
    return null
  }
  return own || u.origin === origin ? { path: u.pathname + u.search + u.hash } : { site: href }
}

const ORIGIN = (globalThis as { location?: { origin?: string } }).location?.origin ?? ''

export function AppLink({ href, children, testId, origin = ORIGIN }: { href: string; children: ReactNode; testId?: string; /** For tests. */ origin?: string }) {
  // No router in a test, and none for a page of this origin that is not the app's (the documentation): the browser follows those.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null
  const place = placeOf(href, origin)
  if (!place) return <>{children}</>
  if ('site' in place)
    return (
      <a className="vz-link" href={place.site} rel="noreferrer noopener" target="_blank" data-testid={testId}>
        {children}
      </a>
    )
  const follow = (e: MouseEvent) => {
    // A press that asks for another tab or window is the browser's, as on any link.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (!router || !Object.hasOwn(router.routesByPath, place.path.replace(/[?#].*$/, ''))) return
    e.preventDefault()
    router.history.push(place.path)
  }
  return (
    <a className="vz-link" href={place.path} onClick={follow} data-testid={testId}>
      {children}
    </a>
  )
}
