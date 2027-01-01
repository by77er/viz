import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockApi } from '../../mock/handler'
import { PromClient } from '../api/client'
import { listMonitors, type Monitor, type MonitorList } from '../api/monitors'
import { setRecording } from '../lib/recording'

// The head of the page as its first frame draws it, from the list the tab already has. The chart needs a browser.
vi.mock('../charts/warm', () => ({ warmChartWhenIdle: () => {} }))
vi.mock('../charts', () => ({ Chart: () => null, toSpec: () => null }))
vi.mock('../charts/Chart', () => ({ reservedStyle: () => ({}) }))
vi.mock('../shell/commands', () => ({ useCommands: () => {}, MOD: 'Ctrl' }))
vi.mock('../shell/session', () => ({ useSession: () => ({ client: {}, connectionId: 'c', session: { status: 'in', identity: { subject: '', scopes: [] } }, me: [], signOut: () => {} }) }))
vi.mock('@tanstack/react-router', async (real) => ({ ...(await real<object>()), useNavigate: () => () => {}, Link: () => null }))

const T = Date.UTC(2026, 10, 28, 9, 30)

describe('a monitor\'s head on a recording', () => {
  beforeEach(() => setRecording({ tenant: 'demo', notice: 'A shop', frozenAt: T, expiresAt: T + 1, heldFrom: null, landing: null, examples: [] }))
  afterEach(() => setRecording(null))

  const head = async (over: Partial<Monitor>) => {
    const { MonitorPage } = await import('./MonitorPage')
    const c = new PromClient({ fetch: createMockApi({ now: () => T / 1000 }).fetch })
    const list: MonitorList = await listMonitors(c, 'all')
    const found = list.monitors.find((m) => m.name === 'Catalog p99 latency')!
    // As a ruler since D112 writes an alert: whether the last try to tell somebody failed stands beside when one was told.
    const firing = { ...found, alerts: found.alerts.map((a) => ({ ...a, lastFailure: null })), ...over }
    const queries = new QueryClient()
    queries.setQueryData(['monitors', 'c', 'all'], { ...list, monitors: [firing] })
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: queries }, createElement(MonitorPage, { id: firing.id, search: {} })))
  }

  it('says that nobody has it, as a fact, and offers nothing to press', async () => {
    const html = await head({ acknowledged: null })
    expect(html.replace(/<[^>]+>/g, '')).toContain('Not acknowledged. Notified')
    expect(html).not.toMatch(/<button|ack-done/)
  })

  it('names who has it, and since when', async () => {
    const html = await head({ acknowledged: { by: 'ana', at: T - 20 * 60_000 } })
    expect(/data-testid="ack-done-words">([^<]+)/.exec(html)?.[1]).toMatch(/^Acknowledged by ana at \d\d:10$/)
    expect(html).toMatch(/; no repeats while it is acknowledged/)
    expect(html).not.toMatch(/<button|Not acknowledged/)
  })
})
