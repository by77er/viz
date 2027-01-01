/**
 * The same failing receivers on the released Alertmanager and on viz's notifier.
 *
 * `fixtures/outages.json` says when alerts fire and what their receiver answers;
 * `fixtures/outages.alertmanager-0.29.0.json` is what Alertmanager then sent, recorded in real time
 * by `scripts/alertmanager.mjs`. Here viz runs the same on the fake clock. What the receivers
 * accepted has to be the same, in the same order, but for the cases in `DIFFERENT`; and in viz's
 * case what a receiver believes at the end has to be what is true.
 */
import { expect, it } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate, WebhookPayload } from '../contracts-proposal/rules.v2'
import { fingerprint } from '../src/util'
import { T0, tenantWorld, world } from './harness'
import { notifierStub, ok, runNotifierUntil } from './helpers'
import outages from './fixtures/outages.json'
import recorded from './fixtures/outages.alertmanager-0.29.0.json'

/** [seconds, what it was answered, what it says] */
type Request = [number, string, string]
interface Scenario { name: string; firing: Record<string, [number, number | null][]>; receiver: [number, number, string][] }

/** Where viz means to do something else (README, "Deviations from Alertmanager"): what its receiver accepts. */
const DIFFERENT: Record<string, string[]> = {
  // The receiver has it, and Alertmanager cannot know: it never says that the alert is over.
  'takes it and does not answer, then the alert ends': ['resolved:a'],
  // Nobody was told of b, so its end is news to nobody.
  'one comes and goes beside one that was told': ['firing:a', 'firing:a', 'firing:a'],
}

async function viz({ name, firing, receiver }: Scenario): Promise<Request[]> {
  // Named, so that the pauses, which are random but follow from the tenant, are the same in every run.
  const tenant = `am-${name.replace(/[^a-z]+/g, '-')}`
  const stub = notifierStub(tenant)
  const w = tenantWorld(tenant)
  const got: Request[] = []
  world.now = T0
  w.respond = (r) => {
    const at = (r.at - T0) / 1000
    const answer = receiver.find(([from, to]) => at >= from && at < to)?.[2] ?? '200'
    const list = (status: string) => (r.body as WebhookPayload).alerts.filter((a) => a.status === status).map((a) => a.labels.instance).sort().join('+')
    got.push([at, answer, ['firing', 'resolved'].filter((s) => list(s) !== '').map((s) => `${s}:${list(s)}`).join(' ')])
    return answer === 'silent' ? 'network' : Number(answer)
  }
  ok(await stub.setConfig(tenant, { route: { receiver: 'ops', group_by: ['alertname'], ...outages.timers }, receivers: [{ name: 'ops', webhook_configs: [{ url: 'https://ops.example.com/hook' }] }] }))
  const changes = Object.entries(firing).flatMap(([instance, spells]) => spells.flatMap(([from, to]) => {
    const labels = { alertname: 'Down', instance }
    const update = (status: 'firing' | 'resolved', s: number): AlertUpdate => ({
      fingerprint: fingerprint(labels), labels, annotations: {}, status, startsAt: T0 + from * 1000, endsAt: status === 'resolved' ? T0 + s * 1000 : null,
      value: 1, at: T0 + s * 1000, generator: { group: 'g', rule: 'Down' }, expiresAt: null,
    })
    return [update('firing', from), ...(to === null ? [] : [update('resolved', to)])]
  })).sort((a, b) => a.at - b.at)
  for (const u of changes) {
    await runNotifierUntil(stub, tenant, u.at - 1)
    world.now = u.at
    ok(await stub.ingest(tenant, `${tenant}/0`, [u]))
  }
  await runNotifierUntil(stub, tenant, T0 + outages.runsFor * 1000)
  return got
}

const table: string[] = []

it.each(outages.scenarios as unknown as Scenario[])('$name', async (scenario) => {
  const { name, firing, receiver } = scenario
  const am = (recorded as unknown as Record<string, Request[]>)[name]!
  const got = await viz(scenario)
  const accepted = (list: Request[]) => list.filter(([, answer]) => answer === '200')
  expect(accepted(got).map(([, , says]) => says)).toEqual(DIFFERENT[name] ?? accepted(am).map(([, , says]) => says))

  // What the receiver believes of each alert: the last thing it was told, answered or not.
  const believes = new Map<string, string>()
  for (const [, answer, says] of got) {
    if (answer === '200' || answer === 'silent') for (const part of says.split(' ')) for (const who of part.split(':')[1]!.split('+')) believes.set(who, part.split(':')[0]!)
  }
  const fires = Object.keys(firing).filter((who) => firing[who]!.some(([, to]) => to === null))
  expect([...believes].filter(([, s]) => s === 'firing').map(([who]) => who).sort()).toEqual(fires)

  const back = receiver[0]?.[1]
  if (back === undefined) return
  /** When what waited was accepted; null when nothing did, and the next message is only a repeat. */
  const caughtUp = (list: Request[]): number | null => {
    const first = accepted(list).find(([at]) => at >= back)
    const tried = list.filter(([, answer]) => answer !== '200').at(-1)
    return first && first[2] === tried?.[2] ? first[0] : null
  }
  const [theirs, ours] = [caughtUp(am), caughtUp(got)]
  const seconds = (at: number | null) => (at === null ? 'nothing to tell' : `${Math.round(at)} s`)
  table.push(`| ${name} | ${back} s | ${seconds(theirs)} | ${seconds(ours)} |`)
  if (ours !== null) expect(ours - back).toBeLessThan(60)
})

it('prints how long each took', () => {
  console.log(['| Scenario | Receiver back at | Alertmanager | viz |', '|---|---|---|---|', ...table].join('\n'))
})
