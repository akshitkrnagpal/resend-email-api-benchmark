#!/usr/bin/env bash
# The fair comparison set (results/fair/). Every run is one server alone on its own core.
#   main      same fixed load, local dependencies, one payload type at a time (small / large / batch):
#             CPU and memory per request. 10 repeats of 60 s.
#   sdk       the same with each AWS SDK's default upload integrity (SHA-256 + CRC32) instead of the
#             unsigned upload Bun's client sends: shows what that costs Node, Go and Rust. 3 repeats.
#   prodlike  dependency latency through toxiproxy (S3 40±20 ms, Postgres 2±1 ms, Redis 1 ms), mixed
#             traffic and a 15 s burst of large emails every 50 s. 10 repeats of 150 s.
#   lowmem    prodlike with a 512 MB memory limit instead of 2 GB: what each runtime needs rather
#             than what it takes when memory is free. 3 repeats.
#   inflight  large emails with S3 held for 2 s, so ~2 s x rate requests are in flight. 3 repeats.
#   capacity  highest load each server holds within p99 <= 500 ms and no failures.
# Runs are resumable: finished runs are skipped, so re-run the same command after an interruption.
# Then: node aggregate.ts && node chart.ts
# Usage: bench/fair.sh [main] [sdk] [prodlike] [lowmem] [inflight] [capacity]   (default: all but capacity)
#
# Core pinning (4 cores here): the server on one core, the load generator on another, Redis,
# Postgres, S3 and toxiproxy on the remaining two. Override for other machines; set all three to
# empty strings to fall back to a 1-CPU quota (Docker Desktop).
set -u
cd "$(dirname "$0")"
export SERVER_CPUS="${SERVER_CPUS-3}" LOADGEN_CPUS="${LOADGEN_CPUS-2}" DEPS_CPUS="${DEPS_CPUS-0-1}"
# Fixed rates: about half of what the slowest server (Node) sustains on one core of this machine.
SMALL_RATE="${SMALL_RATE:-500}" LARGE_RATE="${LARGE_RATE:-40}" BATCH_RATE="${BATCH_RATE:-16}"
MIX="${MIX:-small:200,large:6,batch:2}" BURSTS="${BURSTS:-large:40:15:50}"
REPS="${REPS:-10}" FEW="${FEW:-3}"
WANT="${*:-main sdk prodlike lowmem inflight}"
want() { [[ " $WANT " == *" $1 "* ]]; }
step() { echo; echo "##### $* — $(date '+%H:%M:%S')"; }
run() { node scenario.ts || echo "FAILED $LABEL"; }
LAT=(S3_LATENCY=40 S3_JITTER=20 PG_LATENCY=2 PG_JITTER=1 REDIS_LATENCY=1 REDIS_JITTER=0)

mkdir -p ../results/fair
[ -f payloads/small.pool.json ] || node payloads.ts
docker compose -p mailbench up -d --wait >/dev/null

if want main; then
  for sc in small large batch; do
    rate=$SMALL_RATE; [ $sc = large ] && rate=$LARGE_RATE; [ $sc = batch ] && rate=$BATCH_RATE
    step "main $sc at $rate req/s"
    LABEL=fair/main-$sc MIX=$sc:$rate BURSTS= DEPS=direct REPS=$REPS SEED=11 WARMUP=10 DURATION=60 run
  done
fi
if want sdk; then
  for sc in small large batch; do
    rate=$SMALL_RATE; [ $sc = large ] && rate=$LARGE_RATE; [ $sc = batch ] && rate=$BATCH_RATE
    step "sdk-default integrity $sc at $rate req/s"
    LABEL=fair/sdk-$sc LANGS=ts,go,rust S3_INTEGRITY=sdk MIX=$sc:$rate BURSTS= DEPS=direct REPS=$FEW SEED=12 WARMUP=10 DURATION=60 run
  done
fi
if want prodlike; then
  step "prodlike"
  env "${LAT[@]}" LABEL=fair/prodlike MIX=$MIX BURSTS=$BURSTS DEPS=proxy REPS=$REPS SEED=13 WARMUP=15 DURATION=150 SLOWEST_SECONDS=4 node scenario.ts || echo "FAILED prodlike"
fi
if want lowmem; then
  step "lowmem (512 MB)"
  env "${LAT[@]}" LABEL=fair/lowmem MEMORY=512m MIX=$MIX BURSTS=$BURSTS DEPS=proxy REPS=$FEW SEED=14 WARMUP=15 DURATION=150 SLOWEST_SECONDS=4 node scenario.ts || echo "FAILED lowmem"
fi
if want inflight; then
  step "inflight"
  LABEL=fair/inflight MIX=large:$LARGE_RATE BURSTS= DEPS=proxy S3_LATENCY=2000 S3_JITTER=0 PG_LATENCY=0 REDIS_LATENCY=0 \
    REPS=$FEW SEED=15 WARMUP=10 DURATION=90 SLOWEST_SECONDS=6 node scenario.ts || echo "FAILED inflight"
fi
if want capacity; then
  step "capacity"
  env "${LAT[@]}" LABEL=fair/capacity MIX=$MIX SEED=16 node capacity.ts || echo "FAILED capacity"
fi
step "done"
