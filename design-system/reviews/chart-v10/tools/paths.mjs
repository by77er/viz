// How a line's path is written: the text and what the browser then does with it, at 4x CPU. node paths.mjs [rounds]
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const rounds = Number(process.argv[2] ?? 12)
const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1440, height: 900 } }), cdp = await page.context().newCDPSession(page)
await page.setContent('<!doctype html><style>svg{width:1392px;height:244px;display:block}.l{fill:none;stroke:#05c;stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round}.b{fill:#eee}</style><svg viewBox="0 0 1392 244"></svg>')
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
const out = await page.evaluate(async (rounds) => {
  const N = 721, L = 44, W = 1340, T = 24, H = 200, svg = document.querySelector('svg')
  const mk = (k, noise) => { const a = new Float64Array(N); for (let i = 0; i < N; i++) a[i] = 50 + 40 * Math.sin(i / 50 + k) + noise * ((i * 7919 + k * 104729) % 1000) / 1000; return a }
  const y = (v) => T + H * (100 - v) / 100, x = (i) => L + W * i / (N - 1)
  const V = {
    // as it is: x once as text, y by toFixed, strings joined
    now(v, xs) { let d = '', pen = false; for (let i = 0; i < v.length; i++) { const p = v[i]; if (p == null) { pen = false; continue } d += (pen ? 'L' : 'M') + xs[i] + ' ' + y(p).toFixed(1); pen = true } return d },
    // implicit lineto, no trailing zero
    short(v, xs) { let d = 'M'; for (let i = 0; i < v.length; i++) d += xs[i] + ' ' + Math.round(y(v[i]) * 10) / 10 + ' '; return d },
    // bytes, absolute tenths
    bytes(v) { let o = 0; const put = (t) => { const w = (t / 10) | 0, f = t - w * 10; if (w > 999) B[o++] = 48 + ((w / 1000) | 0); if (w > 99) B[o++] = 48 + (((w / 100) | 0) % 10); if (w > 9) B[o++] = 48 + (((w / 10) | 0) % 10); B[o++] = 48 + w % 10; if (f) { B[o++] = 46; B[o++] = 48 + f } B[o++] = 32 }
      B[o++] = 77; for (let i = 0; i < v.length; i++) { put(X[i]); put(Math.round(y(v[i]) * 10)) } return DEC.decode(B.subarray(0, o)) },
    // bytes, relative tenths
    relative(v) { let o = 0, px = 0, py = 0; const num = (t) => { if (t < 0) { B[o++] = 45; t = -t } const w = (t / 10) | 0, f = t - w * 10; if (w > 999) B[o++] = 48 + ((w / 1000) | 0); if (w > 99) B[o++] = 48 + (((w / 100) | 0) % 10); if (w > 9) B[o++] = 48 + (((w / 10) | 0) % 10); if (w || !f) B[o++] = 48 + w % 10; if (f) { B[o++] = 46; B[o++] = 48 + f } }
      for (let i = 0; i < v.length; i++) { const cx = X[i], cy = Math.round(y(v[i]) * 10); if (!i) { B[o++] = 77; num(cx); B[o++] = 32; num(cy); B[o++] = 108 } else { const dx = cx - px, dy = cy - py; if (i > 1) B[o++] = 32; num(dx); if (dy >= 0) B[o++] = 32; num(dy) } px = cx; py = cy } return DEC.decode(B.subarray(0, o)) },
  }
  const B = new Uint8Array(1 << 20), DEC = new TextDecoder(), X = Int32Array.from({ length: N }, (_, i) => Math.round(x(i) * 10))
  const frame = () => new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0) }))
  const res = {}
  for (const noise of [0, 20]) for (const [name, f] of Object.entries(V)) for (const how of ['inner', 'attr']) { const t = [], b = [], l = []; let chars = 0
    for (let r = 0; r < rounds; r++) { const data = Array.from({ length: 10 }, (_, k) => mk(k + r, noise)); await frame()
      const t0 = performance.now(), xs = Array.from({ length: N }, (_, i) => x(i).toFixed(1)), ds = data.map((v) => f(v, xs)); chars = ds.reduce((a, d) => a + d.length, 0); const t1 = performance.now()
      if (how === 'inner') svg.innerHTML = ds.map((d) => `<path class="l" d="${d}"/>`).join('')
      else { svg.innerHTML = ds.map(() => '<path class="l"/>').join(''); ds.forEach((d, i) => svg.children[i].setAttribute('d', d)) }
      const t2 = performance.now(); svg.children[0].getBBox(); svg.getBoundingClientRect(); const t3 = performance.now(); t.push(t1 - t0); b.push(t2 - t1); l.push(t3 - t2) }
    const med = (a) => a.sort((p, q) => p - q)[a.length >> 1].toFixed(1).padStart(5)
    res[`${noise ? 'noisy ' : 'smooth'} ${name.padEnd(9)} ${how}`] = `text ${med(t)}  into the page ${med(b)}  style and layout ${med(l)}   ${(chars / 1000).toFixed(0)} KB` }
  return res
}, rounds)
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(26), v)
await browser.close()
