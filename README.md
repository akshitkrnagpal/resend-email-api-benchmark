# Resend's email API, rebuilt in TypeScript (Node and Bun), Go and Rust

In November 2026 Resend published [**Migrating our Email API to Go**](https://resend.com/blog/migrating-our-email-api-to-go):
7 weeks, 140 PRs, and their most critical API moved from Node.js to Go at roughly half the median latency,
a seventh of the memory per task and 62% less CPU per request.

I asked the obvious question in the replies: *why Go, not Rust?* The post doesn't say whether Rust was considered,
so instead of guessing I handed it to an AI coding agent, **Claude Opus 5.5** in Claude Code. I asked it for the best
version of the same API in **TypeScript, Go and Rust**, benchmarked on the same metrics, and later asked it to audit the
numbers and make the comparison fair and closer to production. That was about all I contributed. Opus wrote the spec from
Resend's post, built the servers, made them behave identically byte for byte, profiled and tuned each one, ran the
benchmarks and wrote this README. TypeScript runs on both **Node** (what Resend used) and **Bun**.

I haven't reviewed every line, so all of it is here: code, parity tests, profiles and every raw run. If a port looks
unfairly tuned, open a PR and the numbers get re-run.

**Update, 28 November 2026:** the numbers below come from a re-run on a Linux machine with each server pinned to its
own core, a rewritten harness, more repeats and current versions of everything. The earlier laptop results are in
[`results/archive/`](results/archive/).

> Independent project. Not affiliated with or endorsed by Resend. Their real service does far more than this one;
> this is a model of the request path their post describes, not their code.

![Benchmark results](results/fair/chart.svg)

## TL;DR

Measured on a 4-core Linux VM with each server pinned to its own core, 10 repeats of the main scenarios,
3.39 million requests, none failed. Ratios are per-repeat pairs with a 95% interval in brackets.

- **Node → Go is the big jump.** At the same load Go used **35–45% less CPU per request** than Node
  (0.65× small, 0.60× large, 0.55× batch) and 41% less under the production-like mix. Resend reported 62%.
- **Go → Rust is a smaller, real step.** Rust used **about 20% less CPU than Go on single emails**
  (0.80× [0.76–0.84] small, 0.78× [0.76–0.80] large), 42% less on batches and 24% less under the production-like
  mix. It had the lowest memory in every scenario.
- **Bun's native clients put TypeScript level with Rust on small emails and batches**
  (Bun / Rust 0.96× [0.91–1.00] and 1.00× [0.96–1.03]). On large emails Bun used 39% more CPU than Rust and 9% more
  than Go. This is a result about `Bun.serve` and Bun's built-in Postgres, Redis and S3 clients as much as about the
  runtime: the same TypeScript on Bun's Node-compatibility layer used about twice the CPU in the first version.
- **Memory is where Node loses most.** Under production-like traffic, typical memory per task was Node 214 MB against
  Bun 76 MB, Go 72 MB and Rust 56 MB. Container peaks were Node 219 MB, Bun 185 MB, Go 92 MB and Rust 74 MB.
- **Large requests in flight are the JavaScript runtimes' weak spot.** With about 80 large emails held in flight,
  Node and Bun sat near 510–520 MB and Bun peaked at 751 MB, against Go 198 MB and Rust 154 MB.
- **Median latency is a wash once real dependency latency is in the path** (51–61 ms for small emails). The tail
  differs: small-email p99 was Node 171 ms, Bun 102 ms, Go 92 ms and Rust 84 ms.

**Takeaway:** Resend's choice makes sense. Go captures most of the gain over Node, keeps memory flat and is far easier
to port a lenient JavaScript API to. Rust is measurably cheaper again if 20–40% of compute matters at your scale.

## Results

Each server runs alone, pinned to **one dedicated core with a 2 GB memory limit** (one "task"), against real Redis,
Postgres and S3. Numbers are **medians across repeats**, with the repeat count stated per section; every repeat used a
freshly shuffled server order. The full tables, with min–max for every figure, are in
[`results/fair/FAIR.md`](results/fair/FAIR.md) and every run is in [`results/fair/`](results/fair/).

> **Read ratios, not absolute milliseconds.** The machine is a shared VM (see [Caveats](#caveats)). Ratios are
> computed within each repeat, where the servers ran minutes apart, and then averaged, so they are steadier than the
> absolute figures.

### 1. Same load, local dependencies (CPU and memory per request)

All four servers get the same fixed request rate, one payload type at a time: 500 small, 40 large or 16 batch requests
per second, about half of what Node sustains on one core here. Dependencies are local, so this isolates each server's
own cost. 10 repeats of 60 s each after a 10 s warmup.

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| **Small email (2–3 KB)**: CPU per request | 1.19 ms | **0.58 ms** | 0.81 ms | 0.59 ms |
| Peak memory | 167 MB | 61 MB | 75 MB | **40 MB** |
| **Large email (366–889 KB)**: CPU per request | 10.6 ms | 7.1 ms | 6.45 ms | **5.0 ms** |
| Peak memory | 202 MB | 110 MB | 27 MB | **15 MB** |
| **Batch of 10–100**: CPU per request | 23.7 ms | 7.6 ms | 12.9 ms | **7.5 ms** |
| Peak memory | 162 MB | 75 MB | 32 MB | **25 MB** |

CPU per request as paired ratios:

| | Go / Node | Rust / Node | Bun / Node | Rust / Go | Bun / Go | Bun / Rust |
|---|---:|---:|---:|---:|---:|---:|
| small | 0.65× [0.63–0.68] | 0.52× [0.50–0.54] | 0.50× [0.46–0.54] | 0.80× [0.76–0.84] | 0.76× [0.70–0.83] | 0.96× [0.91–1.00] |
| large | 0.60× [0.59–0.62] | 0.47× [0.45–0.48] | 0.65× [0.63–0.68] | 0.78× [0.76–0.80] | 1.09× [1.06–1.11] | 1.39× [1.37–1.42] |
| batch | 0.55× [0.54–0.57] | 0.32× [0.32–0.32] | 0.32× [0.31–0.33] | 0.58× [0.56–0.59] | 0.58× [0.56–0.60] | 1.00× [0.96–1.03] |

Median latency at this load was 2.4–4.5 ms for small emails and 10–13 ms for large ones. p99 at this light load moved
too much between repeats on this VM to rank the three fastest (see FAIR.md); Node's was the highest in every scenario.

**All four send the same S3 upload here.** Bun's S3 client always sends an unsigned payload with no checksum. The AWS
SDKs by default hash every upload with SHA-256 and, in Node and Rust, add a CRC32. So Node, Go and Rust run with
`S3_INTEGRITY=off`, which makes them send what Bun sends ([`bench/s3check.ts`](bench/s3check.ts) verifies the headers).
With the SDK defaults back on (3 repeats, compared against the medians above), large emails and batches cost about
5–14% more CPU; on small emails there is no clear difference.

### 2. Production-like (dependency latency, mixed traffic, bursts)

Resend's post says "much of the slow tail is time spent waiting on S3 and the database", and that Node tasks became
unresponsive "during bursts of large requests". This scenario adds both, through toxiproxy: S3 40 ± 20 ms, Postgres
2 ± 1 ms, Redis 1 ms; 200 small + 6 large + 2 batch requests per second, plus a 15-second burst of 40 large emails
per second every 50 seconds. 10 repeats of 150 s each after a 15 s warmup.

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| CPU used (same traffic) | 53% | 29% | 31% | **24%** |
| CPU vs Node, paired | 1.00× | 0.53× [0.51–0.55] | 0.59× [0.56–0.62] | 0.45× [0.43–0.47] |
| Memory, typical | 214 MB | 76 MB | 72 MB | **56 MB** |
| Memory, peak (container) | 219 MB | 185 MB (120–232) | 92 MB | **74 MB** |
| Small email latency, median | 61 ms | 54 ms | 52 ms | **51 ms** |
| Small email latency, p99 | 171 ms (141–215) | 102 ms (85–160) | 92 ms (86–166) | **84 ms** (79–107) |
| Burst large email latency, p99 | 276 ms | 147 ms | 148 ms | **119 ms** |
| Failed requests | 0 | 0 | 0 | 0 |

**With a 512 MB limit instead of 2 GB** (3 repeats) nothing was killed and nothing failed, but Node paid for the
smaller heap: it used 66% of the core instead of 53% and its small-email p99 rose to 591 ms (350–737). Bun, Go and
Rust were unchanged, at 102–111 ms.

### 3. Many large requests in flight (memory per in-flight request)

Large emails at 40 per second with S3 holding each upload for 2 seconds, so every server has about 80 large requests
in flight at once. The in-flight count is set by the test, not by how fast each server reads, so this is a
like-for-like look at how much memory each runtime holds per request. 3 repeats of 90 s.

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| Memory, typical | 519 MB | 508 MB | 198 MB | **154 MB** |
| Memory, peak | 559 MB | 751 MB | 205 MB | **160 MB** |

**Why the JavaScript runtimes are heavier here:** most large emails carry an attachment as a serialized Node `Buffer`,
a JSON array of up to several hundred thousand numbers. `JSON.parse` turns it into a real JS array, and the body, HTML
and base64 output become JS strings. Go and Rust decode the same request into compact byte slices. Bun's higher peak
comes from when its garbage collector runs.

### 4. Sustainable capacity per task (one run, treat as rough)

[`bench/capacity.ts`](bench/capacity.ts) scales the production-like mix until a 30-second step breaks p99 ≤ 500 ms or
fails a request, then bisects. One run per server, in steps of half the base mix at best:

| | Node | Bun | Go | Rust |
|---|---:|---:|---:|---:|
| Requests per second held | 624 | 832 | 1,040 | 1,040 |
| Server CPU at that load | 86% | 45% | 73% | 57% |

Node's limit is its core. Bun and Rust stopped passing well below a full core, while the load generator's core was
71–88% busy and the VM was taking CPU time from every core, so their figures are a lower bound rather than a
measurement of the server. Go and Rust are not separated at this resolution.

## What each request does

All four servers implement the same pipeline, in the same order ([SPEC.md](SPEC.md) is the contract):

1. **Auth**: `Authorization: Bearer <key>`
2. **Rate limit in Redis *before* reading the body.** Resend's post says Node parsed large bodies even for requests
   the rate limiter was about to reject, which could make a whole task unresponsive
3. **Size cap** of 40 MB
4. **Idempotency**: `Idempotency-Key` lookup in Redis (same key + same body replays the response; different body → 409)
5. **JSON parsing + validation** with Resend-style error messages
6. **Attachments**: lenient base64 *and* serialized Node `Buffer` objects (`{"type":"Buffer","data":[...]}`), decoded
   with JavaScript's coercion rules, the exact problem Resend describes
7. **HTML → plain text** when `text` is missing, skipping `data-skip-in-text="true"` elements
8. **S3 `PutObject`** of the rendered `.eml` with a 5 s timeout
9. **Postgres insert** (batch: one multi-row insert)
10. **Redis `LPUSH`** onto a send queue
11. Respond with `{"id": "..."}`

| | Stack | Lines of code |
|---|---|---:|
| Node | Node 26.13, `node:http`, ioredis, pg, `@aws-sdk/client-s3` | 754 |
| Bun | Bun 1.4.5, `Bun.serve`, `Bun.SQL`, Bun's `RedisClient` and `S3Client` | 717 |
| Go | Go 1.27.4, `net/http`, `encoding/json/v2`, go-redis, pgx, aws-sdk-go-v2 | 1,751 |
| Rust | Rust 1.100, axum + tokio, serde_json, redis-rs, tokio-postgres + deadpool, aws-sdk-s3 | 1,643 |

Node and Bun share 628 lines of request handling, validation, `.eml` building and HTML → text
([`servers/ts/src/app.ts`](servers/ts/src/app.ts) and friends); each runtime only has its own server and dependency
clients. Base images are pinned by tag and digest, and library versions by lockfile. The TypeScript versions are less than half the size of the ports, mostly because `JSON.parse` plus `typeof`
checks get JavaScript's lenient behaviour for free, and both ports spend a lot of code reproducing it.

## Making them identical first (the parity harness)

Resend's most useful idea was a harness that sends the same request to the old and new service and compares
**everything**, not just the HTTP response. [`bench/parity.ts`](bench/parity.ts) does the same: 164 fixtures sent to
all four servers, comparing status code, response body, the Postgres row and the S3 object byte for byte. 68 are
hand-written edge cases and 96 are every request body the benchmark sends.

**Result: 163/164 identical** ([`results/parity.txt`](results/parity.txt)). `bash bench/parity.sh` starts the four
servers and runs it, and CI runs it on every push. It caught exactly the kind of bugs Resend described:

- **`Buffer.from([[5]])` is `5` in Node.** `[5]` becomes `"5"` becomes `5`. Both ports first returned `0`.
- **Node's base64 decoder is forgiving.** It skips invalid characters, accepts the URL-safe alphabet and stops at the
  first `=`. Go's and Rust's standard decoders are strict, so both needed a hand-written decoder.
- **Go's classic `encoding/json` matches keys case-insensitively** (`{"From": ...}` would be accepted) and escapes
  `<` and `>` in output. Go 1.27's `encoding/json/v2` fixes both.
- **serde rejects duplicate keys; `JSON.parse` keeps the last one.** The Rust port visits JSON objects by hand.
- **The one remaining difference:** a number like `1e400` inside the JSON. JavaScript reads it as `Infinity`;
  `serde_json` rejects the whole request. It's left in: it's the "strict vs lenient" gap in one line.

## The "best version" of each

Every server was CPU-profiled under the same load ([`bench/profile.sh`](bench/profile.sh), profiles in
[`results/profiles/`](results/profiles/)), and every change below was measured. Changes that didn't help were dropped.
The profiles and the tuning were done on the laptop setup with the earlier toolchain versions; they were not redone
for this run. The committed Bun profile was taken from the Node-compatibility server by mistake (the script is fixed).

| | Kept | Tried and dropped |
|---|---|---|
| **Node** | Named prepared statement for the insert; S3 agent allowed 256 sockets | Larger V8 young generation (`--max-semi-space-size`): within noise. Remaining cost is mostly the AWS SDK (~16% on small emails), GC and `JSON.parse` |
| **Bun** | Native `Bun.serve`, `Bun.SQL`, `RedisClient` and `S3Client` instead of Node's server and clients through Bun's compatibility layer (where profiling showed 35% of time in socket writes) | `--smol` (smaller heap): no memory change |
| **Go** | Fast path for all-integer Buffer arrays; `GOMAXPROCS=1`; `GODEBUG=adaptivestackstart=1` (17% of CPU was going to goroutine stack growth through the AWS SDK's middleware chain); AWS SDK idle pool 10 → 1024; Redis pool 10 → 128 (it queued under Redis latency); profile-guided optimisation | PGO itself: within noise, kept because it's free |
| **Rust** | Fat LTO, `codegen-units = 1`, `panic = "abort"`; glibc `mmap_threshold` pinned at 128 KB (peak memory on large payloads ~235 MB → ~24 MB); `str::from_utf8` before falling back to lossy decoding | mimalloc: no CPU gain, ~70% more memory. A hand-written integer-array fast path: no gain, because serde validating the array costs as much as parsing it. Half of Rust's large-email CPU is `serde_json`; going further would need a SIMD JSON parser |

## Things learned along the way

**Profile every language, not just the one that looks slow.** The first Go port was *slower than Node* on large
payloads (84% of its CPU decoding the Buffer array one token at a time). Later, profiling found 17% of Go's CPU in
goroutine stack growth and 35% of Bun's time in its Node-compatibility socket layer. None of these were visible from
the benchmark numbers alone.

**Bun's numbers depend on whether you use Bun or Node-on-Bun.** In the laptop runs, the same TypeScript running Node's `node:http`, `pg`,
`ioredis` and AWS SDK on Bun used about 0.75× Node's CPU on small emails. Switching just the server and the three
clients to Bun's native ones brought it to about 0.38× Node's CPU, roughly half of what it was.

**Connection pools matter once there's latency.** Go's Redis client defaults to 10 connections. With 1 ms of Redis
latency and ~3 round trips per request, Go failed a capacity step at 59% CPU while requests waited for a connection.
Node, Bun and Rust multiplex one connection and never wait.

**Go's default `GOMAXPROCS` hurts on a 1-vCPU task.** Go never sets it below 2, so two threads burn through a 1-CPU
quota and get throttled (90–150 ms p99 at light load). `GOMAXPROCS=1` fixed it.

**glibc can hold onto memory for Rust.** After freeing large buffers glibc raises its mmap threshold, so later ~700 KB
request bodies stayed on the heap. Pinning the threshold was a one-line environment variable.

**Check your test dependencies, your test machine and your own images.** The local S3 server (versitygw) closed
every connection by default, which invalidated the first full run. The laptop's mix of fast and slow cores moved
absolute CPU numbers by up to 2× between runs. And moving to a newer Rust toolchain made the Docker build ship the
dependency-caching placeholder binary, which exited at once; the Dockerfile now checks the binary's size.

**A CPU quota is not a core.** The laptop runs used Docker's `--cpus=1`, a quota that Node's extra threads can exhaust
inside a scheduling period. Node was throttled for 3–24 seconds per run there and showed multi-second p99s. Pinned to
a real core, under a similar mix, it shows 171 ms. The seconds-long tail most likely came from the quota.

**Compare what the clients send, not just which client you used.** Bun's S3 client skips the payload hash that the AWS
SDKs compute by default. It is worth 5–14% of CPU on large emails and batches, so it has to be equal before runtimes are compared.

**Open-file limits differ by runtime.** Node, Bun and Go raise their own soft limit; Rust does not, and stalled at
Docker's default of 1,024 when the load generator opened more connections. Every server now gets the same limit.

## Methodology

- **Hardware:** a 4-vCPU AMD EPYC cloud VM (x86-64, 8 GB, Linux 6.18, Docker 29.8). The server is pinned to core 3
  with `--cpuset-cpus`, the load generator to core 2, and Redis 8.12, Postgres 19.0, versitygw v1.11 and toxiproxy
  2.13 to cores 0–1. Each server: one core, 2 GB (512 MB in the low-memory set), open-file limit 65,536.
- **Load generator:** [k6](https://k6.io) 2.4, open loop: requests are sent at a fixed arrival rate whether or not
  earlier ones have been answered, so a stalled server shows up as latency or as requests not sent in time (zero
  outside the capacity search). Latency includes time spent waiting for a connection.
- **Payloads** ([`bench/payloads.ts`](bench/payloads.ts), deterministic): 64 small emails of 2.0–2.8 KB (HTML only,
  so HTML → text runs); 16 large emails of 366–889 KB, mean 707 KB, 12 with an attachment as a serialized Node Buffer
  and 4 with base64 only; 16 batches of 10–100 small emails. They are sent round-robin.
- **Idempotency:** every tenth single-email request carries an `Idempotency-Key`, and every fifth of those replays an
  earlier key and body.
- **Scenarios** ([`bench/fair.sh`](bench/fair.sh), all run by [`bench/scenario.ts`](bench/scenario.ts)): same load
  (10 repeats), the same with SDK-default S3 integrity (3), production-like (10), production-like at 512 MB (3),
  in flight (3), capacity (1).
- **Measurements:** CPU = the server cgroup's `cpu.stat` usage over the measured window divided by requests; time the
  hypervisor takes from the core is not counted in it. Memory = process RSS (`VmRSS` sampled each second, `VmHWM`
  for the peak) and the container's cgroup `memory.peak`, which also counts kernel socket buffers.
- **Repeats:** every run uses a fresh container, freshly wiped Redis, Postgres and S3, and a warmup that is not
  measured. Each repeat shuffles the server order with a logged seed.
- **Statistics** ([`bench/aggregate.ts`](bench/aggregate.ts)): medians with min–max; ratios are the geometric mean of
  the per-repeat ratios with a seeded bootstrap 95% interval.

## Caveats

- **It is a shared VM.** The hypervisor took 10–35% of the server's core at times (FAIR.md lists the worst case per
  set). That time is excluded from CPU per request but lands in latency, so p99 figures, capacity and anything
  measured in wall-clock time are noisier than the CPU ratios. A bare-metal machine would be better still.
- **One machine, one architecture.** These are x86-64 numbers. The earlier Apple-silicon laptop run
  ([`results/archive/2026-11-16-laptop`](results/archive/2026-11-16-laptop)) had the same order for Node, Go and Rust
  but put Bun ahead of Go on large emails, where this run puts Go ahead by 9%. Go's profile-guided optimisation
  profile was also recorded on the laptop.
- **The 3-repeat sets are thinner.** SDK-default integrity, 512 MB and in flight have 3 repeats each, and capacity 1.
- **Local dependencies with injected latency, not real AWS.** Real S3 and RDS behave differently in the tail.
- **Single-core tasks** suit Node's single thread. On bigger tasks Go and Rust would use the extra cores, and Node
  would need clustering.
- **Large payloads are a worst case for JavaScript** (long number arrays). Resend's post says their API accepts
  exactly this, but how common it is in their traffic isn't public.
- **Not Resend's code**, and far smaller than their service. Their absolute numbers (1.3 GB per Node task) reflect a
  much bigger application.

## Run it yourself

Requires Linux with at least 4 cores, Docker, and Node ≥ 23.6 (it runs the TypeScript tooling directly).

```bash
docker build -t mailbench-ts servers/ts
docker build -t mailbench-ts-bun -f servers/ts/Dockerfile.bun servers/ts
docker build -t mailbench-go servers/go
docker build -t mailbench-rust servers/rust

cd bench && npm install
node payloads.ts                                         # generates the payload pools
bash parity.sh                                           # all four servers behave identically
bash fair-all.sh                                         # every set, in passes of 3, 6 and 10 repeats (~6.5 h)
node aggregate.ts && node chart.ts                       # results/fair/FAIR.md, fair-summary.json, chart.svg
```

Runs are resumable: finished runs are skipped, so re-run the same command after an interruption. Each block of
`fair.sh` can run on its own (`bash fair.sh main`, `sdk`, `prodlike`, `lowmem`, `inflight` or `capacity`), and
`REPS=3 bash fair.sh` gives a quicker pass. The core layout is set with `SERVER_CPUS`, `LOADGEN_CPUS` and `DEPS_CPUS`;
set all three to empty strings to fall back to a 1-CPU quota where cores can't be pinned, such as Docker Desktop.

**Profiles:** `bash bench/profile.sh` writes CPU profiles for all four to `results/profiles/`.

When you're done: `docker compose -p mailbench down -v`.

## Repository layout

```
SPEC.md                 the shared contract: pipeline, validation messages, HTML→text rules, .eml format
servers/ts              TypeScript: shared app.ts; server.ts + deps.ts (Node), server-bun.ts + deps-bun.ts (Bun)
servers/go              Go port (+ default.pgo, bench_test.go micro-benchmarks)
servers/rust            Rust port
bench/fair.sh           the fair comparison set; fair-all.sh runs it in passes of 3, 6 and 10 repeats
bench/scenario.ts       runs one set: fixed rates or a mix with bursts, optional latency and memory limit
bench/load.js           the k6 script (open loop, payload pools, idempotency keys)
bench/lib.ts            containers, core pinning, measurements
bench/capacity.ts       sustainable capacity under an SLO
bench/aggregate.ts      medians, spreads and paired ratios -> results/fair/FAIR.md, fair-summary.json
bench/chart.ts          the chart in this README
bench/profile.sh        CPU profiles for all four servers
bench/parity.ts         parity harness (status, body, Postgres row, S3 object); parity.sh starts the servers
bench/s3check.ts        checks that all four send the same S3 upload headers
bench/payloads.ts       deterministic payload generator
results/fair/           the results above: every run, the log, FAIR.md, chart.svg
results/profiles/       CPU profiles (Node .cpuprofile, Bun .md, Go .pprof, Rust perf report)
results/archive/        earlier runs: the first published one (2026-11-14) and the laptop set (2026-11-16)
.github/workflows/      CI: typecheck, build, parity, S3 check, a short harness run
docker-compose.yml      Redis, Postgres, versitygw
```

## Credits

Inspired by and modelled on Resend's engineering post
[Migrating our Email API to Go](https://resend.com/blog/migrating-our-email-api-to-go).
