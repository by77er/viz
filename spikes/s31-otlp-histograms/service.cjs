// A small shop with nothing about telemetry in it: `node --require @opentelemetry/auto-instrumentations-node/register service.cjs`
// instruments it, as the SDK's documentation says. It calls itself for RUN_MS and then ends as a deploy ends it: SIGTERM,
// at which the SDK's hook sends what it has.
const express = require('express')

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
/** Latencies with a long tail, so that the quantiles of a route are apart: about `ms`, one in twenty ten times that. */
const work = (ms) => wait(ms * (0.5 + Math.random()) * (Math.random() < 0.05 ? 10 : 1))

const app = express()
app.get('/products/:id', async (req, res) => {
  await work(4)
  res.json({ id: req.params.id })
})
app.get('/search', async (req, res) => {
  await work(60)
  res.json([])
})
app.post('/checkout', async (req, res) => {
  await work(25)
  if (Math.random() < 0.1) return res.status(502).json({ error: 'the payment provider did not answer' })
  res.status(201).end()
})

const server = app.listen(Number(process.env.PORT ?? 0), '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}`
  const until = Date.now() + Number(process.env.RUN_MS ?? 60_000)
  const call = (method, path) => fetch(base + path, { method }).then((r) => r.arrayBuffer()).catch(() => {})
  while (Date.now() < until) {
    await Promise.all([call('GET', `/products/${Math.floor(Math.random() * 1000)}`), call('GET', `/products/${Math.floor(Math.random() * 1000)}`), call('GET', '/search?q=tea'), call('POST', '/checkout')])
    await wait(50)
  }
  process.kill(process.pid, 'SIGTERM')
})
process.on('SIGTERM', () => {
  server.close()
  server.closeAllConnections()
})
