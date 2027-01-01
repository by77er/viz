import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolve } from '../../../dashboard/src/index.ts'
import { SEED_DASHBOARDS } from '../../mock/dashboards'
import { createMockApi } from '../../mock/handler'
import { PromApiError, PromClient } from '../api/client'
import { setRecording } from '../lib/recording'
import { resolveFor } from './model'
import { DashboardStore, earlierIn, isBehind, isBlocked, isKept, NotSent, STOP_AFTER_MS, type Question } from './store'

const T1 = Date.UTC(2026, 10, 18, 12, 30) / 1000
const W = { start: T1 - 3 * 3600, end: T1, step: 60 }
const spec = (id: string) => SEED_DASHBOARDS.find((d) => d.spec.metadata.id === id)!.spec
const KEY = 'viz_storeTestKey00000_storeTestSecret000000000000000000000000'
/** What a load asks, by its range. */
const Q = (range: string, over: Partial<Question> = {}): Question => ({ revision: '1', range, values: '[]', ...over })

interface Seen {
  url: string
  auth: string | null
  body: string
  signal: AbortSignal | null
}

/**
 * A client over the in-process mock whose requests can be watched, held back and counted.
 * `hold`: a request waits until the test releases it. `deaf`: it ignores its abort signal, so
 * its answer arrives although nobody waits for it (a `fetch` honours the signal; this is the
 * worse case).
 */
function harness(opts: { hold?: boolean; deaf?: boolean } = {}) {
  const api = createMockApi({ requireToken: 'r', dashboardsToken: KEY })
  const seen: Seen[] = []
  const gates: (() => void)[] = []
  let inFlight = 0
  let most = 0
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input)
    const signal = init?.signal ?? null
    seen.push({ url, auth: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : '', signal })
    inFlight++
    most = Math.max(most, inFlight)
    try {
      await new Promise<void>((resolve, reject) => {
        if (!opts.deaf) signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true })
        if (opts.hold) gates.push(resolve)
        else setTimeout(resolve, 1)
      })
      return await api.fetch(input, { ...init, signal: undefined })
    } finally {
      inFlight--
    }
  }
  const client = new PromClient({ token: KEY, fetch: fetchFn })
  return { client, seen, gates, most: () => most, release: () => gates.splice(0).forEach((g) => g()) }
}
const settle = async (store: DashboardStore, tries = 200) => {
  for (let i = 0; i < tries && store.summary().waiting > 0; i++) await new Promise((r) => setTimeout(r, 2))
}

describe('a dashboard\'s panels, loaded through the app\'s client', () => {
  it('twelve panels and fourteen queries: never more than six requests in flight, every panel answered', async () => {
    const h = harness()
    const store = new DashboardStore(h.client)
    const r = resolveFor(spec('services_overview'), {}, W)
    store.load(r, W, Q('a'))
    expect(store.summary()).toEqual({ total: 12, answered: 0, failed: 0, waiting: 12 })
    await settle(store)
    expect(store.summary()).toEqual({ total: 12, answered: 12, failed: 0, waiting: 0 })
    expect(h.seen).toHaveLength(14)
    expect(h.most()).toBe(6)
    expect(store.limiter.peak).toBe(6)
    expect(store.get('routes').result!.data.route_rate!.length).toBe(12)
    expect(store.get('routes').result!.window).toEqual(W)
  })

  it('the key goes in the Authorization header of every request and in no URL or body', async () => {
    const h = harness()
    const store = new DashboardStore(h.client)
    store.load(resolveFor(spec('service_red'), { service: 'orders' }, W), W, Q('a'))
    await settle(store)
    await h.client.dashboards({ q: 'check', tag: 'on-call', limit: 200 })
    await h.client.dashboard('service_red')
    expect(h.seen.length).toBeGreaterThan(6)
    for (const s of h.seen) {
      expect(s.auth).toBe(`Bearer ${KEY}`)
      expect(s.url).not.toContain('viz_')
      expect(s.url).not.toContain('Secret')
      expect(s.body).not.toContain('viz_storeTestKey')
    }
    expect(h.seen.map((s) => s.url)).toContain('/api/v1/control/dashboards?q=check&tag=on-call&limit=200')
    expect(h.seen.map((s) => s.url)).toContain('/api/v1/control/dashboards/service_red')
  })

  it('one panel\'s refused query is that panel\'s error; the other five panels are answered', async () => {
    const h = harness()
    const store = new DashboardStore(h.client)
    const r = resolveFor(spec('pod_capacity'), {}, W)
    store.load(r, W, Q('a'))
    await settle(store)
    expect(store.summary()).toEqual({ total: 6, answered: 5, failed: 1, waiting: 0 })
    const failed = store.get('sample')
    expect(failed.error).toBeInstanceOf(PromApiError)
    expect(failed.error).toMatchObject({ status: 422, errorType: 'unsupported' })
    expect(failed.result).toBeNull()
    for (const id of ['cpu', 'memory', 'durations', 'restarts', 'notes']) expect(store.get(id), id).toMatchObject({ error: null, waiting: false, stale: null })
    expect(store.get('cpu').result!.data.cpu).toHaveLength(12)
    // Matched nothing: an answer, not an error.
    expect(store.get('restarts').result!.data.restarts).toEqual([])
    // A text note asks nothing and is answered at once.
    expect(store.get('notes').result!.data).toEqual({})
  })

  it('a query the model could not write is not sent, and fails its panel only', async () => {
    const h = harness()
    const store = new DashboardStore(h.client)
    const base = spec('service_red')
    const broken = { ...base, queries: { ...base.queries, cpu: { lang: 'promql' as const, expr: 'topk($service, pod_cpu_usage_cores)' }, by_status: { lang: 'logql' as const, expr: '{app="x"}' } } }
    const r = resolve(broken, { variables: { service: 'not a number' } })
    expect(r.queries.cpu!.error).toBeDefined()
    store.load(r, W, Q('a'))
    await settle(store)
    expect(store.get('cpu').error).toBeInstanceOf(NotSent)
    expect(store.get('statuses').error).toBeInstanceOf(NotSent)
    expect((store.get('statuses').error as Error).message).toContain('logql')
    expect(store.get('rate').error).toBeNull()
    expect(h.seen.some((s) => s.body.includes('topk') || s.body.includes('app%3D'))).toBe(false)
  })

  it('a superseded answer is never put into a panel: the range changed while the first answers were on their way', async () => {
    const h = harness({ hold: true, deaf: true })
    const store = new DashboardStore(h.client)
    const r = resolveFor(spec('checkout_path'), {}, W)
    // Two panels, so that both ranges' requests fit in the six (a request that ignores its abort keeps its place until it ends).
    const two = { ...r, panels: { 'orders.rate': r.panels['orders.rate']!, 'orders.latency': r.panels['orders.latency']! }, order: ['orders.rate', 'orders.latency'] }
    store.load(two, W, Q('A'))
    await new Promise((res) => setTimeout(res, 5))
    const first = h.gates.splice(0)
    expect(first).toHaveLength(2)
    const W2 = { start: W.start + 3600, end: W.end + 3600, step: 60 }
    store.load(two, W2, Q('B'))
    // The requests of range A were told to stop.
    expect(h.seen.slice(0, 2).every((s) => s.signal?.aborted)).toBe(true)
    await new Promise((res) => setTimeout(res, 5))
    // Range B answers first; range A's answers arrive after it.
    h.release()
    await settle(store)
    first.forEach((g) => g())
    await new Promise((res) => setTimeout(res, 20))
    for (const id of two.order) {
      const s = store.get(id)
      expect(s.result!.window, id).toEqual(W2)
      expect(s).toMatchObject({ waiting: false, stale: null, error: null })
    }
    expect(store.summary()).toEqual({ total: 2, answered: 2, failed: 0, waiting: 0 })
    // And the other order: range A's answers arrive first, while range B still waits. Nothing of A is drawn as B's.
    const h2 = harness({ hold: true, deaf: true })
    const store2 = new DashboardStore(h2.client)
    store2.load(two, W, Q('A'))
    await new Promise((res) => setTimeout(res, 5))
    const stale = h2.gates.splice(0)
    store2.load(two, W2, Q('B'))
    await new Promise((res) => setTimeout(res, 5))
    stale.forEach((g) => g())
    await new Promise((res) => setTimeout(res, 20))
    expect(store2.get('orders.rate')).toMatchObject({ waiting: true, result: null })
    h2.release()
    await settle(store2)
    expect(store2.get('orders.rate').result!.window).toEqual(W2)
  })

  it('while a new range waits, the answer drawn stays and is marked as the earlier range\'s; a refresh of the same range is not', async () => {
    const h = harness({ hold: true })
    const store = new DashboardStore(h.client)
    const r = resolveFor(spec('checkout_path'), {}, W)
    store.load(r, W, Q('A'))
    await new Promise((res) => setTimeout(res, 5))
    h.release()
    await settle(store)
    store.load(r, W, Q('A'))
    expect(store.get('orders.rate')).toMatchObject({ waiting: true, stale: null })
    const W2 = { start: W.start + 3600, end: W.end + 3600, step: 60 }
    store.load(resolveFor(spec('checkout_path'), {}, W2), W2, Q('B'))
    const waiting = store.get('orders.rate')
    expect(waiting).toMatchObject({ waiting: true, stale: 'range' })
    expect(waiting.result!.window).toEqual(W)
    await new Promise((res) => setTimeout(res, 5))
    h.release()
    await settle(store)
    expect(store.get('orders.rate')).toMatchObject({ waiting: false, stale: null })
    expect(store.get('orders.rate').result!.window).toEqual(W2)
  })

  it('leaving the view aborts every request in flight, sends none of the waiting ones, and nothing is delivered afterwards', async () => {
    const h = harness({ hold: true })
    const store = new DashboardStore(h.client)
    store.load(resolveFor(spec('services_overview'), {}, W), W, Q('a'))
    await new Promise((res) => setTimeout(res, 5))
    expect(h.seen).toHaveLength(6)
    store.dispose()
    expect(h.seen.every((s) => s.signal?.aborted)).toBe(true)
    h.release()
    await new Promise((res) => setTimeout(res, 20))
    expect(h.seen).toHaveLength(6)
    expect(store.summary().answered).toBe(0)
    expect(store.get('requests').result).toBeNull()
  })

  it('Cancel ends one panel\'s wait and no other\'s; running it again answers it', async () => {
    const h = harness({ hold: true })
    const store = new DashboardStore(h.client)
    store.load(resolveFor(spec('checkout_path'), {}, W), W, Q('a'))
    await new Promise((res) => setTimeout(res, 5))
    store.cancelPanel('checkout.rate')
    await new Promise((res) => setTimeout(res, 5))
    expect(store.get('checkout.rate')).toMatchObject({ waiting: false, halted: 'cancelled', error: null })
    expect(store.get('orders.rate').waiting).toBe(true)
    h.release()
    await settle(store)
    expect(store.summary()).toEqual({ total: 4, answered: 3, failed: 1, waiting: 0 })
    store.reload('checkout.rate')
    await new Promise((res) => setTimeout(res, 5))
    h.release()
    await settle(store)
    expect(store.get('checkout.rate')).toMatchObject({ halted: null, error: null })
    expect(store.get('checkout.rate').result).not.toBeNull()
  })
})

describe('a 429 to a dashboard\'s panels', () => {
  afterEach(() => setRecording(null))

  /** An API whose first answers are all 429 with `Retry-After: 1`, until it is let go. */
  function limited() {
    const api = createMockApi({ requireToken: 'r', dashboardsToken: KEY })
    const h = { asked: 0, refuse: true }
    const fetchFn: typeof fetch = async (input, init) => {
      h.asked++
      if (h.refuse) return new Response(JSON.stringify({ status: 'error', errorType: 'rate_limited', error: 'Too many queries from this address: the demo answers 120 a minute to each.' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '1' } })
      return api.fetch(input, { ...init, signal: undefined })
    }
    const store = new DashboardStore(new PromClient({ token: KEY, fetch: fetchFn }))
    store.load(resolveFor(spec('checkout_path'), {}, W), W, Q('a'))
    return { h, store }
  }
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))

  it('on a recording is said once for the page, and every panel it refused is asked again once, when Retry-After is up', async () => {
    setRecording({ tenant: 'demo', notice: 'A recording', frozenAt: W.end * 1000, expiresAt: W.end * 1000 + 1, heldFrom: null, landing: null, examples: [] })
    const { h, store } = limited()
    await settle(store)
    const first = store.summary()
    expect(first).toMatchObject({ total: 4, answered: 0, failed: 4, waiting: 0, limited: { panels: 4 } })
    expect(first.limited?.error.message).toMatch(/120 a minute/)
    const sent = h.asked
    h.refuse = false
    // Not before the wait the API named.
    await wait(500)
    expect(h.asked).toBe(sent)
    await wait(700)
    await settle(store)
    expect(store.summary()).toEqual({ total: 4, answered: 4, failed: 0, waiting: 0 })
    // Once each: one request per query of the refused panels, and none after.
    expect(h.asked).toBe(sent * 2)
    await wait(50)
    expect(h.asked).toBe(sent * 2)
    store.dispose()
  })

  it('on a live deployment stays each panel\'s own error, and the page is told to leave viz alone for as long as it asked', async () => {
    const { h, store } = limited()
    await settle(store)
    const sent = h.asked
    h.refuse = false
    await wait(1200)
    expect(h.asked).toBe(sent)
    expect(store.summary()).toEqual({ total: 4, answered: 0, failed: 4, waiting: 0 })
    expect(store.reading()).toMatchObject({ reading: false, error: { status: 429, retryAfterMs: 1000 } })
    store.dispose()
  })
})

/** An API that can be told to refuse, for one panel's query or all; and a store that has loaded the checkout path's four panels from it. */
async function loaded(id = 'checkout_path') {
  const api = createMockApi({ requireToken: 'r', dashboardsToken: KEY })
  const h = { bodies: [] as string[], refuse: null as null | ((body: string) => Response | Error | null), hold: false, gates: [] as (() => void)[] }
  const fetchFn: typeof fetch = async (input, init) => {
    const body = typeof init?.body === 'string' ? init.body : ''
    h.bodies.push(body)
    if (h.hold)
      await new Promise<void>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error), { once: true })
        h.gates.push(resolve)
      })
    const no = h.refuse?.(body)
    if (no instanceof Error) throw no
    return no ?? api.fetch(input, { ...init, signal: undefined })
  }
  const store = new DashboardStore(new PromClient({ token: KEY, fetch: fetchFn }))
  store.load(resolveFor(spec(id), {}, W), W, Q('A'))
  await settle(store)
  h.bodies.length = 0
  // The requests of a read nobody asked for go out one by one: those still to come are not held either.
  const release = () => {
    h.hold = false
    h.gates.splice(0).forEach((g) => g())
  }
  return { h, store, release }
}
const refusal = (status: number, errorType: string, headers: Record<string, string> = {}) => new Response(JSON.stringify({ status: 'error', errorType, error: 'no' }), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const later = (s: number) => ({ start: W.start + s, end: W.end + s, step: W.step })
const drawn = async (store: DashboardStore) => {
  for (let i = 0; i < 400 && (store.reading().reading || i < 4); i++) await new Promise((r) => setTimeout(r, 2))
  await new Promise((r) => setTimeout(r, 30))
}

describe('a dashboard reads again by itself (D122)', () => {
  it('says nothing: no panel waits, what is drawn stays until its next answer is, and the facts line does not change', async () => {
    const { h, store, release } = await loaded()
    const before = store.get('orders.rate').result
    let renders = 0
    store.subscribe('orders.rate', () => renders++)
    let facts = 0
    store.subscribeSummary(() => facts++)
    h.hold = true
    store.again(later(60))
    await new Promise((r) => setTimeout(r, 5))
    expect(store.reading().reading).toBe(true)
    expect(store.get('orders.rate')).toMatchObject({ waiting: false, stale: null, error: null })
    expect(store.get('orders.rate').result).toBe(before)
    expect(store.summary()).toEqual({ total: 4, answered: 4, failed: 0, waiting: 0 })
    release()
    await drawn(store)
    expect(store.get('orders.rate').result!.window).toEqual(later(60))
    expect(renders).toBe(1)
    expect(facts).toBe(0)
  })

  it('a second read does not begin while one is under way, nor does one before anything was loaded', async () => {
    const { h, store, release } = await loaded()
    h.hold = true
    store.again(later(60))
    await vi.waitFor(() => expect(h.bodies).toHaveLength(4))
    const sent = h.bodies.length
    store.again(later(120))
    await new Promise((r) => setTimeout(r, 5))
    expect(h.bodies).toHaveLength(sent)
    release()
    await drawn(store)
    expect(store.get('orders.rate').result!.window).toEqual(later(60))
    const fresh = new DashboardStore(new PromClient({ fetch: () => Promise.reject(new Error('never')) }))
    fresh.again(W)
    expect(fresh.reading()).toEqual({ reading: false, endedAt: 0, error: null })
  })

  it('a panel that could not be read again keeps its figures and their age, and says why once for the page; the next answer ends it', async () => {
    const { h, store } = await loaded()
    const had = store.get('checkout.rate').result!
    h.refuse = () => refusal(503, 'unavailable', { 'Retry-After': '7' })
    store.again(later(60))
    await drawn(store)
    const s = store.get('checkout.rate')
    expect(isBehind(s)).toBe(true)
    expect(isBlocked(s)).toBe(false)
    expect(s.result).toBe(had)
    expect(store.summary()).toMatchObject({ total: 4, answered: 4, failed: 0, waiting: 0, behind: [{ kind: 'busy', why: 'viz is busy', panels: 4, since: Math.min(...['orders.rate', 'orders.latency', 'checkout.rate', 'checkout.latency'].map((id) => store.get(id).result!.receivedAt)) }] })
    expect(store.reading()).toMatchObject({ reading: false, error: { status: 503, retryAfterMs: 7000 } })
    h.refuse = null
    store.again(later(120))
    await drawn(store)
    expect(isBehind(store.get('checkout.rate'))).toBe(false)
    expect(store.summary()).toEqual({ total: 4, answered: 4, failed: 0, waiting: 0 })
    expect(store.reading().error).toBeNull()
  })

  it('the same reason said again a moment later is no change of the line that says it', async () => {
    const { h, store } = await loaded()
    h.refuse = () => refusal(503, 'unavailable')
    store.again(later(60))
    await drawn(store)
    let facts = 0
    store.subscribeSummary(() => facts++)
    store.again(later(120))
    await drawn(store)
    expect(facts).toBe(0)
  })

  it('without the network the figures stay, and a refused key counts before a busy viz', async () => {
    const { h, store } = await loaded()
    h.refuse = () => new TypeError('Failed to fetch')
    store.again(later(60))
    await drawn(store)
    expect(store.summary()).toMatchObject({ answered: 4, failed: 0, behind: [{ kind: 'network', panels: 4 }] })
    expect(store.reading().error).toMatchObject({ errorType: 'network' })
    let n = 0
    h.refuse = () => (n++ === 0 ? refusal(503, 'unavailable') : refusal(401, 'unauthorized'))
    store.again(later(120))
    await drawn(store)
    expect(store.reading().error).toMatchObject({ status: 401 })
  })

  it('a query that cannot run as it is written is not sent again, nor is a note; Refresh sends it', async () => {
    const { h, store } = await loaded('pod_capacity')
    expect(store.get('sample').error).toMatchObject({ errorType: 'unsupported' })
    store.again(later(60))
    await drawn(store)
    expect(h.bodies.some((b) => b.includes('limitk'))).toBe(false)
    expect(h.bodies.length).toBeGreaterThan(3)
    h.bodies.length = 0
    store.load(resolveFor(spec('pod_capacity'), {}, W), W, Q('A'), 'refresh')
    await settle(store)
    expect(h.bodies.some((b) => b.includes('limitk'))).toBe(true)
  })

  it('over a range that has ended only what had no answer is asked again', async () => {
    const { h, store } = await loaded()
    let n = 0
    h.refuse = () => (n++ === 0 ? refusal(503, 'unavailable') : null)
    store.again(later(60))
    await drawn(store)
    h.refuse = null
    h.bodies.length = 0
    store.again()
    await drawn(store)
    expect(h.bodies).toHaveLength(1)
    expect(store.summary()).toEqual({ total: 4, answered: 4, failed: 0, waiting: 0 })
    store.again()
    expect(h.bodies).toHaveLength(1)
  })

  it('what arrives waits while somebody reads the panel, and no other panel waits for it', async () => {
    const { store } = await loaded()
    let reading = true
    const withdraw = store.readBy('orders.rate', () => reading)
    store.again(later(60))
    await drawn(store)
    expect(store.get('orders.rate').result!.window).toEqual(W)
    expect(store.get('checkout.rate').result!.window).toEqual(later(60))
    reading = false
    await new Promise((r) => setTimeout(r, 700))
    expect(store.get('orders.rate').result!.window).toEqual(later(60))
    withdraw()
  })

  it('a change of range takes its place: what was read meanwhile is never drawn, and the panel says it shows the range before', async () => {
    const { h, store, release } = await loaded()
    store.readBy('orders.rate', () => true)
    store.again(later(60))
    await drawn(store)
    h.hold = true
    store.expect('range')
    expect(store.get('orders.rate')).toMatchObject({ waiting: true, stale: 'range' })
    store.load(resolveFor(spec('checkout_path'), {}, later(9000)), later(9000), Q('B'))
    await new Promise((r) => setTimeout(r, 700))
    expect(store.get('orders.rate').result!.window).toEqual(W)
    release()
    await settle(store)
    expect(store.get('orders.rate')).toMatchObject({ waiting: false, stale: null })
    expect(store.get('orders.rate').result!.window).toEqual(later(9000))
  })

  it('a read that is due begins once, and not when somebody asked for something else before', async () => {
    const { store } = await loaded()
    const read = vi.fn()
    store.whenAtRest(read)
    store.whenAtRest(read)
    await new Promise((r) => setTimeout(r, 30))
    expect(read).toHaveBeenCalledTimes(1)
    store.whenAtRest(read)
    store.load(resolveFor(spec('checkout_path'), {}, later(9000)), later(9000), Q('B'))
    await settle(store)
    await new Promise((r) => setTimeout(r, 30))
    expect(read).toHaveBeenCalledTimes(1)
    // The next one is not held up by the one that was withdrawn.
    store.whenAtRest(read)
    await new Promise((r) => setTimeout(r, 30))
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('after leaving, nothing that was read is drawn', async () => {
    const { store } = await loaded()
    let reading = true
    store.readBy('orders.rate', () => reading)
    store.again(later(60))
    await drawn(store)
    store.dispose()
    reading = false
    await new Promise((r) => setTimeout(r, 700))
    expect(store.get('orders.rate').result!.window).toEqual(W)
  })
})

describe('a panel whose question changed', () => {
  it('says which part of the question its figures are an earlier answer to', () => {
    expect(earlierIn(Q('A'), Q('A'))).toBeNull()
    expect(earlierIn(Q('A'), Q('B', { values: 'x', revision: '2' }))).toBe('range')
    expect(earlierIn(Q('A'), Q('A', { values: 'x', revision: '2' }))).toBe('values')
    expect(earlierIn(Q('A'), Q('A', { revision: '2' }))).toBe('revision')
  })

  it('has nothing to show when the new question failed: that is not old data, the panel says what failed', async () => {
    const { h, store } = await loaded()
    h.refuse = () => refusal(503, 'unavailable')
    store.load(resolveFor(spec('checkout_path'), {}, later(9000)), later(9000), Q('B'))
    await settle(store)
    const s = store.get('orders.rate')
    expect(isBlocked(s)).toBe(true)
    expect(isBehind(s)).toBe(false)
    expect(store.summary()).toEqual({ total: 4, answered: 0, failed: 4, waiting: 0 })
    // Read again by itself, it is answered.
    h.refuse = null
    store.again(later(9060))
    await drawn(store)
    expect(store.summary()).toEqual({ total: 4, answered: 4, failed: 0, waiting: 0 })
  })

  it('the time of its figures is that of the newest, whichever panel was answered last', async () => {
    // Each look at the clock is a second later, so that no two panels have the same time.
    let t = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (t += 1000))
    try {
      const { store } = await loaded()
      const read = Object.keys(resolveFor(spec('checkout_path'), {}, W).panels).map((id) => store.get(id).result!.receivedAt)
      expect(new Set(read).size).toBe(4)
      expect(store.latest()).toBe(Math.max(...read))
      store.dispose()
    } finally {
      clock.mockRestore()
    }
  })

  it('without a connection, or with a key that is refused, another range takes nothing away: the figures stay as the earlier answer they are', async () => {
    for (const [kind, how] of [['network', () => { throw new TypeError('Failed to fetch') }], ['auth', () => refusal(401, 'unauthorized')], ['scope', () => refusal(403, 'forbidden')]] as const) {
      const { h, store } = await loaded()
      const before = store.get('orders.rate').result!
      const readAt = store.latest()
      h.refuse = how as never
      store.load(resolveFor(spec('checkout_path'), {}, later(9000)), later(9000), Q('B'))
      await settle(store)
      const s = store.get('orders.rate')
      expect(s, kind).toMatchObject({ waiting: false, stale: 'range', result: before })
      expect([isKept(s), isBlocked(s), isBehind(s)], kind).toEqual([true, false, false])
      expect(store.summary(), kind).toMatchObject({ total: 4, answered: 0, failed: 0, waiting: 0, behind: [{ kind, panels: 4 }] })
      expect(store.latest(), kind).toBe(readAt)
      // The connection is back: what was asked for is read by itself, and drawn at once, also in a panel that somebody is reading.
      h.refuse = null
      store.readBy('orders.rate', () => true)
      store.again(later(9060))
      for (let i = 0; i < 200 && store.reading().reading; i++) await new Promise((r) => setTimeout(r, 2))
      expect(store.get('orders.rate'), kind).toMatchObject({ stale: null, error: null, result: { question: { range: 'B' }, window: later(9060) } })
      store.dispose()
    }
  })

  it('Refresh over figures that could not be read again: they stay, and say so until they have been', async () => {
    const { h, store, release } = await loaded()
    h.refuse = () => refusal(500, 'internal')
    store.again(later(60))
    await drawn(store)
    h.refuse = null
    h.hold = true
    store.load(resolveFor(spec('checkout_path'), {}, later(120)), later(120), Q('A'), 'refresh')
    expect(store.get('orders.rate')).toMatchObject({ waiting: true, stale: null, error: { status: 500 } })
    expect(isBehind(store.get('orders.rate'))).toBe(true)
    await new Promise((r) => setTimeout(r, 5))
    release()
    await settle(store)
    expect(store.get('orders.rate')).toMatchObject({ waiting: false, error: null })
  })

  it('a request without an answer is stopped after 60 s, and its figures say so', async () => {
    const { h, store } = await loaded()
    vi.useFakeTimers()
    try {
      h.hold = true
      store.again(later(60))
      await vi.advanceTimersByTimeAsync(STOP_AFTER_MS - 1)
      expect(store.reading().reading).toBe(true)
      await vi.advanceTimersByTimeAsync(2)
      expect(store.reading().reading).toBe(false)
      expect(store.get('orders.rate')).toMatchObject({ halted: 'stopped', error: null })
      expect(isBehind(store.get('orders.rate'))).toBe(true)
      expect(store.summary().behind).toMatchObject([{ kind: 'stopped', why: 'viz did not answer within 60 s', panels: 4 }])
    } finally {
      vi.useRealTimers()
      store.dispose()
    }
  })
})
