import * as P from './pages.mjs'
import { writeFileSync, mkdirSync } from 'node:fs'
mkdirSync('html', { recursive: true })
const out = { 'm1-dashboard': P.dashboard(), 'm1-dashboard-dark': P.dashboard({ theme: 'dark' }), 'm1-dashboard-phone': P.dashboard({ phone: true }), 'm2-explore': P.explore(), 'm2-explore-dark': P.explore({ theme: 'dark' }), 'm2-explore-phone': P.explore({ phone: true }), 'm3-signin': P.signin(), 'm3-signin-dark': P.signin({ theme: 'dark' }), 'm4-palette': P.palette(), 'm4-bar': P.bar(), 'm4-bar-phone': P.bar({ phone: true }), 'm5-monitor': P.monitor(), 'm5-monitor-phone': P.monitor({ phone: true, theme: 'dark' }), 'm5-monitor-phone-light': P.monitor({ phone: true }), 'm6-wall': P.wall(), 'm7-pods': P.pods() }
for (const [k, v] of Object.entries(out)) { if (process.argv[2] && !process.argv[2].split(',').some((o) => k.startsWith(o))) { await v; continue } const h = await v; writeFileSync(`html/${k}.html`, h); console.log(k, h.length) }
