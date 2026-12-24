// As app.py: an application that knows only the OpenTelemetry API and a logger.
//   node --require @opentelemetry/auto-instrumentations-node/register app.cjs <orders> <milliseconds between two>
const { metrics, trace } = require('@opentelemetry/api')
const winston = require('winston')

const [count, every] = process.argv.slice(2).map(Number)
const log = winston.createLogger({ transports: [new winston.transports.Console({ silent: true })] })
const orders = metrics.getMeter('shop', '1.0').createCounter('shop.orders', { unit: '{order}' })
const tracer = trace.getTracer('shop', '1.0')
let i = 0
const go = setInterval(() => {
  tracer.startActiveSpan(`order ${i}`, (span) => {
    log.info(`order ${i}`)
    span.end()
  })
  orders.add(1)
  if (++i < count) return
  clearInterval(go)
  // Past the bad time, so that the last export at the end has a way through.
  setTimeout(() => process.kill(process.pid, 'SIGTERM'), 12_000)
  setTimeout(() => process.exit(0), 20_000)
}, every)
