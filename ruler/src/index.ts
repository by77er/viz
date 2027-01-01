import { HEALTH_PATH, answerHealth } from '../../contracts/health'
import { BINDINGS } from './bindings'
import { createApi, type ApiEnv } from './http'
import { sweep } from './registry'
import type { RulerEnv } from './ruler'
import { stageExpired } from './util'

export { Ruler, DEFAULT_RULER_CONFIG, type RulerEnv } from './ruler'
export { Notifier } from './notifier'
export { RulerIndex, sweep } from './registry'
export { createApi, ROUTES, type ApiEnv } from './http'
export { classify, maxWindowMs } from './classify'
export { parseRuleFile } from './rules'
export { importRuleFile, exportRuleFile } from './rulefile'
export { parseYaml, toYaml } from './yaml'
export { runBacktest } from './backtest'
export { batchFromSingle, permissiveValidator } from './evaluator'
export { verifySignature } from './signature'
export { parseTemplate, expandTemplate } from './template'
export * from '../contracts-proposal/rules.v2'

const api = createApi()

type Env = ApiEnv & RulerEnv

export default {
  /**
   * `GET /healthz` (contracts/health.ts), without a credential: the gateway asks it through its service binding and never
   * forwards the path. It calls no Durable Object and no service: without a credential there is no tenant to ask.
   *
   * Every answer, whatever its route and status, is one tenant's and of the type it names: no cache keeps it, and no
   * browser guesses another type. Set where answers leave, so that a new route has them too.
   */
  fetch: async (req, env) => {
    const res = new URL(req.url).pathname === HEALTH_PATH ? answerHealth(req, env, BINDINGS) : await api.fetch(req, env)
    res.headers.set('Cache-Control', 'no-store')
    res.headers.set('X-Content-Type-Options', 'nosniff')
    return res
  },
  /** The sweeper: a Cron Trigger re-arms rulers whose alarm was lost. A staged trial stops at its deadline. */
  scheduled: async (_event, env, ctx) => {
    if (stageExpired(env.VIZ_STAGE_EXPIRES_AT, Date.now())) return
    ctx.waitUntil(sweep(env))
  },
} satisfies ExportedHandler<Env>
