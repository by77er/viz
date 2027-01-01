import type { MouseEvent, ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'

/**
 * A link that someone wrote as an address: in a dashboard's note, or as a monitor's runbook. One to a page of this app opens in
 * the tab it is pressed in, as the bar's links do, so Back leads to where the reader was and the tab's key is still there (a new
 * tab has none). Any other address opens a new tab, which keeps the page the reader is working on. So does the rest of this
 * origin, the page on which an application is approved among it: a note may be an agent's, and a page it leads to must not find
 * the reader signed in.
 */

/** The app's pages, by path: the router's (router.tsx), which a test holds this list against. */
export const PAGES: readonly string[] = ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']

/** Where an address leads from `origin`: a page of this app, by its path, or elsewhere; null when it is no web address. Pure. */
export function placeOf(href: string, origin: string): { page: string } | { elsewhere: string } | null {
  // A path as it is written in a note, and never "//host", which is another site.
  const own = /^\/(?![/\\])/.test(href)
  if (!own && !/^https?:\/\//i.test(href)) return null
  let u: URL
  try {
    u = new URL(href, own ? origin || 'http://app' : undefined)
  } catch {
    return null
  }
  const path = u.pathname + u.search + u.hash
  if (own || u.origin === origin) return PAGES.includes(u.pathname) ? { page: path } : { elsewhere: path }
  return { elsewhere: href }
}

const ORIGIN = (globalThis as { location?: { origin?: string } }).location?.origin ?? ''

export function AppLink({ href, children, testId, origin = ORIGIN }: { href: string; children: ReactNode; testId?: string; /** For tests. */ origin?: string }) {
  // No router in a test: the browser follows the link.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null
  const place = placeOf(href, origin)
  if (!place) return <>{children}</>
  if ('elsewhere' in place)
    return (
      <a className="vz-link" href={place.elsewhere} rel="noreferrer noopener" target="_blank" data-testid={testId}>
        {children}
      </a>
    )
  const follow = (e: MouseEvent) => {
    // A press that asks for another tab or window is the browser's, as on any link.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (!router) return
    e.preventDefault()
    router.history.push(place.page)
  }
  return (
    <a className="vz-link" href={place.page} onClick={follow} data-testid={testId}>
      {children}
    </a>
  )
}
