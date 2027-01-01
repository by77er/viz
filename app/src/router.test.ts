import { afterEach, expect, it, vi } from 'vitest'
import { setRecording, type Recording } from './lib/recording'

// In a file of its own: it puts others in the place of two pages, and what stands beside that (shell/recording.test.ts) needs the real modules.

const T = Date.parse('2026-12-09T20:28:00Z')
const REC: Recording = { tenant: 'demo', notice: 'A made-up shop in a payments outage', frozenAt: T, expiresAt: T + 7 * 86_400_000, heldFrom: T - 86_400_000, landing: '/dashboards?id=shop_overview', examples: [] }

afterEach(() => setRecording(null))

it('a recording opens on the page it names; live, "/" opens Explore', async () => {
  // The pages draw with the design system's chart, which needs a browser; where "/" leads does not.
  vi.doMock('./explore/ExplorePage', () => ({ ExplorePage: () => null }))
  vi.doMock('./dashboards/DashboardsPage', () => ({ DashboardsPage: () => null }))
  setRecording(REC)
  const { router } = await import('./router')
  const goes = () => {
    try {
      void (router.routesByPath['/'].options.beforeLoad as unknown as () => void)()
    } catch (r) {
      const { to, search } = (r as { options: { to: string; search?: unknown } }).options
      return { to, search }
    }
    return null
  }
  expect(goes()).toEqual({ to: '/dashboards', search: { id: 'shop_overview' } })
  setRecording({ ...REC, landing: null })
  expect(goes()).toEqual({ to: '/explore', search: undefined })
  setRecording(null)
  expect(goes()).toEqual({ to: '/explore', search: undefined })
})
