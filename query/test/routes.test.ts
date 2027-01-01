/**
 * The list of routes that the documentation and /openapi.json are made from (docs/lib/routes.mjs, D124) is this
 * service's: which methods each path takes, and which parameters it reads. The parameters are found by sending each
 * name of the whole list with a value that none of them takes: a path that reads the name then answers otherwise.
 */
import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { ROUTES } from '../../docs/lib/routes.mjs'
import { type World, world } from './world'

const MINE = ROUTES.filter((r) => ['metrics', 'logs', 'traces'].includes(r.tag))
const named = (r: (typeof MINE)[number]) => r.params.filter((x) => x.in === 'query').map((x) => x.name)

/** What the service reads only to refuse it: the list has these in words (`not`). */
const REFUSED: Record<string, string[]> = {
  '/loki/api/v1/query_range': ['interval'],
  '/api/search': ['tags', 'minDuration', 'maxDuration'],
  '/api/traces/{id}': ['q', 'span_pruning'],
  '/api/v2/traces/{id}': ['q', 'span_pruning'],
}
/** What it reads and does nothing with, so that the list leaves it out. */
const WITHOUT_EFFECT: Record<string, string[]> = {
  '/loki/api/v1/query': ['limit', 'direction'], // for lines, which this path refuses
  '/api/v1/status/tsdb': ['lookback'], // for the series that are new, which only the other report counts
}
/** What it reads and takes with any value: an unfinished query, as somebody types it, is no error there (test/signals.test.ts has what it does). */
const TOLERANT: Record<string, string[]> = { '/api/v2/search/tag/{tag}/values': ['q'] }

const NOW = Math.floor(Date.now() / 1000)
/** A request of each path that is taken: what it needs, and a value for each. */
const VALUES: Record<string, string> = { start: String(NOW - 600), end: String(NOW), step: '60', 'match[]': 'up' }
const EXPRESSIONS: Record<string, string> = { metrics: 'up', logs: 'count_over_time({a="b"}[1m])', traces: '{ } | rate()' }
const taken = (r: (typeof MINE)[number]) =>
  new URLSearchParams(r.params.filter((x) => x.needs).map((x): [string, string] => [x.name, x.name === 'query' || x.name === 'q' ? EXPRESSIONS[r.tag]! : x.name === 'match[]' && r.tag === 'logs' ? '{a="b"}' : VALUES[x.name]!]))
const address = (r: (typeof MINE)[number]) => `https://viz.test${r.path.replace('{id}', '0123456789abcdef0123456789abcdef').replace('{tag}', 'name').replace('{name}', 'job')}`

describe('the documented list of routes', () => {
  let w: World
  beforeAll(async () => {
    w = await world()
  })
  const ask = (url: string, method = 'GET') => exports.default.fetch(url, { method, headers: { Authorization: `Bearer ${w.a.key}` } })

  it('has the methods each path takes', async () => {
    expect(MINE.length).toBeGreaterThan(20)
    for (const r of MINE) {
      const res = await ask(address(r), 'PUT')
      expect([r.path, res.status, res.headers.get('Allow')]).toEqual([r.path, 405, r.methods.join(', ')])
    }
  })

  it('has every parameter each path reads, and none that it does not', async () => {
    const names = [...new Set([...MINE.flatMap(named), ...Object.values(REFUSED).flat()])]
    expect(names.length).toBeGreaterThan(15)
    for (const r of MINE) {
      const base = taken(r)
      const usual = await ask(`${address(r)}?${base}`)
      expect([r.path, [200, 404].includes(usual.status)], await usual.clone().text()).toEqual([r.path, true])
      const read: string[] = []
      for (const name of names) {
        const params = new URLSearchParams(base)
        params.set(name, '!')
        const res = await ask(`${address(r)}?${params}`)
        await res.arrayBuffer()
        if (res.status !== usual.status) read.push(name)
      }
      const known = [...named(r), ...(REFUSED[r.path] ?? []), ...(WITHOUT_EFFECT[r.path] ?? [])].filter((name) => !TOLERANT[r.path]?.includes(name))
      expect([r.path, read.sort()]).toEqual([r.path, known.sort()])
    }
  })
})
