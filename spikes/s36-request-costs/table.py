#!/usr/bin/env python3
"""S36: what each kind of request used, by Cloudflare's analytics. table.py <analytics.mjs> <state dir with ids.json> <out dir> <phases.json>...
One kind has a minute of its own and an idle one after it: both are read together, and the idle pairs (first and last row) are taken off."""
import json, subprocess, sys, os, datetime as dt
tool, state, out, files = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]
os.makedirs(out, exist_ok=True)
KEYS = ['workerRequests', 'workerCpuMs', 'doRequests', 'doGbS', 'rowsRead', 'rowsWritten', 'r2ClassA', 'r2ClassB', 'queueOps', 'kvReads', 'kvWritesDeletesLists']
PRICE = dict(workerRequests=0.30, workerCpuMs=0.02, doRequests=0.15, doGbS=12.5, rowsRead=0.001, rowsWritten=1.0, r2ClassA=4.5, r2ClassB=0.36, queueOps=0.4, kvReads=0.5, kvWritesDeletesLists=5.0)  # US$ a million
WRITES = ['rowsWritten', 'r2ClassA', 'queueOps', 'kvWritesDeletesLists']
env = {**os.environ, 'NODE_USE_ENV_PROXY': '1', 'NODE_NO_WARNINGS': '1'}; env.pop('NEST_GITHUB_ADMIN_TOKEN', None)
rows = []
for f in files:
    phases = json.load(open(f)); got = []
    for p in phases:
        a = dt.datetime.fromisoformat(p['minute'].replace('Z', '+00:00')); b = a + dt.timedelta(seconds=119)
        o = f"{out}/{a:%H%M}.json"
        if not os.path.exists(o):
            subprocess.run(['node', tool, '--from', f'{a:%Y-%m-%dT%H:%M:%SZ}', '--to', f'{b:%Y-%m-%dT%H:%M:%SZ}', '--state', state, '--only', 'workers,dos,doPeriodic,r2,queues,kv', '--out', o], env=env, check=True, stdout=subprocess.DEVNULL)
        d = json.load(open(o)); got.append((p, d))
    idle = [d['usage'] for p, d in got if p['n'] == 0]
    base = {k: sum(u[k] for u in idle) / len(idle) for k in KEYS} if idle else dict.fromkeys(KEYS, 0)
    print('idle, two minutes:', {k: round(v, 2) for k, v in base.items() if v})
    for p, d in got:
        if not p['n']: continue
        u = {k: max(0, d['usage'][k] - base[k]) / p['n'] for k in KEYS}
        # Who asks writes nothing: what was written in those minutes is the stage's own housekeeping (flushes, merges, rules).
        if not p['name'].startswith('metrics sent'): u.update({k: 0 for k in WRITES})
        # Cloudflare asks a request fee for the call from outside, none for a call from one Worker to the next through a binding.
        usd = {k: (1 if k == 'workerRequests' else u[k]) * PRICE[k] for k in KEYS}  # US$ for a million requests of this kind
        rows.append({'name': p['name'], 'n': p['n'], **{k: round(u[k], 3) for k in KEYS}, 'usdPerMillion': round(sum(usd.values()), 2), 'most': sorted(((round(v, 2), k) for k, v in usd.items()), reverse=True)[:3]})
json.dump(rows, open(f'{out}/table.json', 'w'), indent=1)
print('| A request of this kind | n | Workers it passes | CPU ms | calls to objects | their GB-s | rows read | rows written | R2 reads | KV reads | US$ a million |\n|---|---|---|---|---|---|---|---|---|---|---|')
for r in rows:
    print(f"| {r['name']} | {r['n']} | {r['workerRequests']:.1f} | {r['workerCpuMs']:.1f} | {r['doRequests']:.1f} | {r['doGbS']:.4f} | {r['rowsRead']:.0f} | {r['rowsWritten']:.1f} | {r['r2ClassB']:.2f} | {r['kvReads']:.2f} | {r['usdPerMillion']:.2f} |")
