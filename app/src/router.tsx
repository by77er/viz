import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from '@tanstack/react-router'
import { AfterCheck, AppShell, Landing, RequireKey } from './shell/AppShell'
import { HelpPage } from './shell/HelpPage'
import { SettingsPage } from './shell/SettingsPage'
import { ExplorePage } from './explore/ExplorePage'
import { DashboardsPage } from './dashboards/DashboardsPage'
import { parseDashboardsSearch, type DashboardsSearch } from './dashboards/model'
import { parseExploreSearch, parseSearchString, stringifySearch, withoutDefaults, type ExploreSearch } from './lib/urlState'

const rootRoute = createRootRoute({ component: AppShell })

/** `/` opens Explore, or the page a public deployment names (`Landing`, after the session check). */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: Landing,
})

export const exploreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/explore',
  // Validated, with defaults dropped, so links elsewhere need not spell out every field.
  validateSearch: (raw: Record<string, unknown>): Partial<ExploreSearch> => withoutDefaults(parseExploreSearch(raw)),
  // Explore shows a tenant's data: the sign-in form stands in its place, at its address, until a key is accepted.
  component: () => (
    <RequireKey>
      <ExplorePage />
    </RequireKey>
  ),
})

/**
 * Dashboards, read-only: the list, and one dashboard as `/dashboards?id=<id>`. One document path
 * for both: the gateway serves only the exact paths of serve.json, so a dashboard is named in
 * the query string, never in the path.
 */
export const dashboardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboards',
  validateSearch: (raw: Record<string, unknown>): DashboardsSearch => parseDashboardsSearch(raw),
  component: () => (
    <RequireKey>
      <DashboardsPage />
    </RequireKey>
  ),
})

/**
 * Monitors, the on-call slice: the list, and one monitor as `/monitors?id=<id>`, on one document
 * path as dashboards are. Its own chunk (src/monitors/MonitorsPage.tsx), which keeps the sign-in.
 */
export const monitorsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/monitors',
  validateSearch: (raw: Record<string, unknown>): Record<string, string> => Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string' || typeof e[1] === 'number').map(([k, v]) => [k, String(v)])),
  component: lazyRouteComponent(() => import('./monitors/MonitorsPage'), 'MonitorsPage'),
})

// Not behind a key, but after the session check, so a notice that arrives with it moves nothing (review B1).
const helpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/help',
  component: () => (
    <AfterCheck>
      <HelpPage />
    </AfterCheck>
  ),
})
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: () => (
    <AfterCheck>
      <SettingsPage />
    </AfterCheck>
  ),
})

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, exploreRoute, dashboardsRoute, monitorsRoute, helpRoute, settingsRoute]),
  // Flat, human-readable search params (no JSON quoting); defaults are omitted.
  parseSearch: parseSearchString,
  stringifySearch,
  defaultPreload: false,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
