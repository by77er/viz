# S34: do calls between Durable Objects count toward the six connections of an invocation?

**Question.** Cloudflare lets one invocation have six connections in flight; more wait. Its list of what counts names `fetch()`, KV, the
cache, R2, queues and TCP sockets, and not calls to Durable Objects
([limits, "Simultaneous open connections"](https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections), read
2026-12-31). viz has assumed that they may count: a shard asks at most four ledgers at a time about new streams (D61, D111), so that a queue
send and a KV write always find room, and that is what makes a shard slow to let many tenants in at once. Two reviews and
`query/README.md` list the question as not measured. A second one with them: do several calls into *one* object share its six, or has each its own?

**How.** `worker.mjs`, one Worker with two classes of objects and a bucket of its own.
- An object, and then the Worker itself, starts n calls at once to n other objects that answer after two seconds, and a tenth of a second later
  reads one missing key from R2. If the calls count, the read waits until one of them has ended (about two seconds) as soon as n is six or more, and the
  last of 24 calls ends after eight seconds. If they do not, the read takes its usual few hundredths of a second and all calls end after two.
- *What says that the test can tell:* the same with n small writes to R2, which count for certain (`spikes/s5-r2-writes/`).
- One to eight calls at once into one object, each writing six small objects to R2 at once. With six connections for the object, eight calls take
  eight times as long as one; with six each, as long as one.

**Names.** The Worker `viz-s34-calls` (workers.dev only, no cron, no alarm) with its two classes, and the bucket `viz-s34-calls`. Nothing of production or of a
stage is bound to it. Every request needs a key, generated when it is deployed and given to wrangler on stdin.

**Cost, at worst** (modelled, Workers Paid list prices, nothing counted against the included amounts): 30 cases, five rounds, at most 49 object calls each: under 10,000 requests
(US$0.002), 3,000 R2 writes (US$0.014) and reads, 1,000 GB-s of objects (US$0.013): **under US$0.05**. It refuses everything after its deadline, and is deleted when the numbers are read.

```
STATE=<a directory outside the repository> node spikes/s34-object-calls/run.mjs up --expires <ISO, at most 24 hours ahead>
STATE=… node spikes/s34-object-calls/run.mjs measure 5
STATE=… node spikes/s34-object-calls/run.mjs down
```

## Result (measured on Cloudflare, 2026-12-31, 16:21 to 16:30 UTC)

**Calls to Durable Objects do not count toward the six.** 48 calls at once are all answered after the two seconds that each takes, and an R2 read beside them takes as long as beside
nothing. Six writes to R2 make the same read wait for the first of them to end, 48 make it wait for nearly all. It is the same from an object and from a Worker, for methods and for `fetch`.

| What was in flight when the read began | The read took, ms (middle, longest of 5), in an object | in a Worker | The last of the calls ended after, ms (middle), object | Worker |
|---|---|---|---|---|
| nothing | 67, 77 | 66, 81 | | |
| 4 calls to other objects | 63, 72 | 54, 69 | 2,009 | 2,027 |
| 6 | 61, 65 | 55, 58 | 2,006 | 2,034 |
| 12 | 67, 87 | 55, 57 | 2,012 | 2,036 |
| 24 | 63, 64 | 52, 71 | 2,012 | 2,040 |
| 48 | 62, 70 | 53, 60 | 2,021 | 2,056 |
| 48 with `fetch` (4 to 24 are the same) | 67, 74 | 51, 61 | 2,018 | 2,045 |
| 6 writes to R2 | 136, 147 | 100, 138 | 224 | 256 |
| 48 writes to R2 | 1,629, 1,699 | 1,362, 3,274 | 1,807 | 1,604 |

**Calls into one object share its six.** Each call does the same work; the more come at once, the longer the last one takes, in proportion.

| Calls at once into one object | Each writes six objects of 1 KiB to R2: the last call ends after, ms (middle, longest of 12, of 7 for 16) | Each reads six of 64 KiB (of 7, of 6 for 16) |
|---|---|---|
| 1 | 239, 325 | 152, 183 |
| 2 | 405, 526 | 267, 371 |
| 4 | 758, 865 | 519, 697 |
| 8 | 1,752, 2,636 | 1,166, 1,804 |
| 16 | 3,844, 4,680 | 2,110, 2,641 |

What follows for viz:
- A shard may ask many ledgers at once about new streams without holding up its queue sends and KV writes. It asked four at a time and now asks 64 (D111).
- More R2 requests in parallel need more objects, not more calls into the same one: the reader calls that a query makes to one leaf object go in waves of six reads. `query/README.md` had left that open and now counts with it.
- Control's outgoing calls and `TenantStreams` wait for nobody's connections either; their own limits stay, as limits on work.

**Not measured:** calls whose answer is a stream that is still being read, and callers far from the objects they call.

**Created and deleted.** The Worker and the bucket, 16:20 UTC to 16:29:42 UTC; the account's inventory before and after has no difference. The Worker's key was generated, given on stdin and is
deleted. About 3,600 R2 writes, 1,500 reads and 4,000 calls of objects: about US$0.02 at list prices (modelled from these counts).
