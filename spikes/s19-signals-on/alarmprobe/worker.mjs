// S19, question 3: what makes a Durable Object alarm event end `canceled` (analytics:
// `clientDisconnected`) with no CPU and no logs. One object per request; each trial sets the
// alarm 600 ms ahead, then, at `offset` ms from the alarm's due time, deletes it, moves it a
// minute ahead, moves it 10 ms ahead, or leaves it. The object counts what its alarm handler ran;
// `wrangler tail` of this Worker gives each alarm event's outcome. Refuses everything after DEADLINE.
import { DurableObject } from 'cloudflare:workers'

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))

export class Probe extends DurableObject {
  async alarm(info) {
    const n = (await this.ctx.storage.get('ran')) ?? 0
    await this.ctx.storage.put('ran', n + 1)
    console.log(`alarm ran trial=${(await this.ctx.storage.get('trial')) ?? '?'} retry=${info?.retryCount ?? 0}`)
  }

  async fetch(req) {
    const u = new URL(req.url)
    const mode = u.searchParams.get('mode') ?? 'none'
    const offsets = (u.searchParams.get('offsets') ?? '-50,-20,0,10,25,50,100,200').split(',').map(Number)
    const out = []
    for (const off of offsets) {
      const trial = `${mode}@${off}`
      await this.ctx.storage.put('trial', trial)
      const before = (await this.ctx.storage.get('ran')) ?? 0
      const due = Date.now() + 600
      await this.ctx.storage.setAlarm(due)
      await sleep(due + off - Date.now())
      if (mode === 'delete') await this.ctx.storage.deleteAlarm()
      else if (mode === 'move') await this.ctx.storage.setAlarm(Date.now() + 60_000)
      else if (mode === 'nudge') await this.ctx.storage.setAlarm(Date.now() + 10)
      await sleep(1500)
      const ran = ((await this.ctx.storage.get('ran')) ?? 0) - before
      const pending = await this.ctx.storage.getAlarm()
      if (pending !== null) await this.ctx.storage.deleteAlarm()
      out.push({ trial, ran, pendingAfter: pending === null ? null : pending - Date.now() })
    }
    return Response.json(out)
  }
}

export default {
  async fetch(req, env) {
    if (Date.now() > Date.parse(env.DEADLINE)) return new Response('expired', { status: 410 })
    const u = new URL(req.url)
    if (u.searchParams.get('key') !== env.PROBE_KEY) return new Response('no', { status: 403 })
    const id = env.PROBE.idFromName(`${u.searchParams.get('mode')}-${u.searchParams.get('run') ?? 0}`)
    return env.PROBE.get(id).fetch(req)
  },
}
