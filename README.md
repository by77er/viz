# viz

Metrics, logs and traces on Cloudflare, for many tenants. Workers and Durable Objects take the data in, R2 keeps it as Parquet
files and Apache Iceberg tables, and PromQL, LogQL and TraceQL read it over the HTTP APIs of Prometheus, Loki and Tempo. People
use the web app or Grafana, AI agents use MCP. There is no server to run.

| You want to | Go to |
|---|---|
| Look at one | The public demo: [demo.viz.bitcru.sh](https://demo.viz.bitcru.sh) |
| Send data, ask questions, set up alerts | The documentation: [viz.bitcru.sh/docs](https://viz.bitcru.sh/docs). For an agent: [viz.bitcru.sh/llms.txt](https://viz.bitcru.sh/llms.txt) |
| Know what works and what does not | [STATUS.md](STATUS.md) |
| Run one in a Cloudflare account of your own | [deploy/RUNNING.md](deploy/RUNNING.md#your-own-viz), "Your own viz" |
| Try it on your machine, or change it | Read on |

## How it works

```
 senders ──► gateway ──► edge ──► shard ──► flush ──► files on R2 ──► publisher ──► Iceberg tables
                                    │ the newest rows     │ the rest; the ledger says which files count
                                    └──────────┬──────────┘
 people, Grafana, agents ──► gateway ──► query ┘
                                    ├──► ruler      the monitors: asks their queries every minute, and tells people
                                    ├──► control    tenants, keys, dashboards, settings
                                    └──► mcp        all of this for AI agents
```

1. A **shard** stores a request before viz answers that it was accepted.
2. **flush** writes what the shards hold to R2 as Parquet files, and **compact** merges small files into larger ones.
3. Each tenant has one **ledger**, which knows the tenant's files. A query takes the list of files from there and the newest rows
   from the shards, so data can be queried a second or two after it was sent.
4. The **publisher** makes Iceberg tables of the same files, for other programs.

Shards, ledgers, the publisher, the ruler and the tenants' settings are Durable Objects with storage of their own; all the rest keeps
nothing. [design/DESIGN.md](design/DESIGN.md) says why it is built like this, and [design/DECISIONS.md](design/DECISIONS.md) what was
decided, what else was considered, and what would change the decision.

## Run it on your machine

This needs Node 22, and Rust with the target `wasm32-unknown-unknown`. It needs no Cloudflare account.

```sh
# The engines, compiled to WebAssembly, and the packages.
(cd engine/wasm && ./build.sh) && (cd engine/wasm-query && ./build.sh)
npm --prefix query install && npm --prefix app install && npm --prefix app run build

# viz on http://127.0.0.1:8851, with a tenant, its keys, four dashboards and six hours of data.
node app/real/stack.mjs start && node app/real/stack.mjs seed --until-now

# A key to sign in with, and the app on http://127.0.0.1:8820.
node -p 'require("./app/real/.wrangler/keys.json").admin'
(cd app && VIZ_API_TARGET=http://127.0.0.1:8851 npx vite preview)

node app/real/stack.mjs stop
```

That is what takes in, stores and answers, and the settings. The monitors, MCP and the Iceberg tables are not part of it: their tests
run them, and a deployment has everything.

## Change something

- [AGENTS.md](AGENTS.md) has the rules, for people and for agents.
- What one component expects of another stands in [contracts/](contracts/README.md) and is changed there first.
- The component's own README says what it does, what it does not do yet, how that was verified, and what is known to go wrong.
- This does for one component what CI does: what its tests need, the type check, the tests. Without a name it lists the components.

```sh
node deploy/ci/component.mjs shard
```

A push to `main` deploys to production ([deploy/README.md](deploy/README.md)). Changes come as pull requests, and what a person sees is
reviewed as design before it is merged.

## Where things are

| Place | What it holds |
|---|---|
| **Taking data in** | |
| `edge/` | Reads what senders send (OTLP, Prometheus Remote Write, Loki push), checks the key and the limits, and chooses the shard |
| `shard/` | The log of what was accepted, and the newest rows |
| `flush/` | From the shards' rows to Parquet files |
| `ledger/` | Which files a tenant has |
| `compact/` | Merges small files |
| `janitor/` | Retention: takes away what is too old, and deletes it |
| `stack/` | These six as one Worker, with its queues and its hourly run |
| **Reading it** | |
| `query/` | The APIs of Prometheus, Loki and Tempo |
| `engine/` | The engines in Rust: Parquet, PromQL, LogQL, TraceQL |
| `publisher/` | The Iceberg tables |
| **Everything around it** | |
| `control/` | Tenants, keys, dashboards, settings, and sign-in for agents' applications |
| `ruler/` | Monitors, alerts, and who is told |
| `anomaly/` | The detectors that a monitor can use |
| `dashboard/` | What a dashboard is: its schema, and its text form |
| `mcp/` | The tools for AI agents |
| `app/` | The web app |
| `design-system/` | How it looks and behaves, and the tools that check it |
| `docs/` | The public documentation, made from text and from the code |
| `demo/` | The public demo: a recording of a made-up shop |
| **Working on it** | |
| `contracts/` | What the components expect of each other |
| `design/` | The design, the decisions, the reviews |
| `deploy/` | From `main` to production, going back, running viz, and what CI runs |
| `e2e/` | Tests of a deployed viz, through its public address |
| `spec/` | Models of writing and reading, checked for lost or doubled data |
| `bench/` | The engines beside the same work in JavaScript |
| `spikes/` | Experiments on Cloudflare, and what they measured |
| `research/` | What was read before the design was made |

## Licence

Apache-2.0 (`LICENSE`, `NOTICE`). What comes from others keeps its own licence: [THIRD_PARTY.md](THIRD_PARTY.md) lists it.
