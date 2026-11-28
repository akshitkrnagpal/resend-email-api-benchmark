#!/usr/bin/env bash
# CPU-profile each server under the same fixed load, to see whether any implementation has
# obvious headroom left. Profiles land in results/profiles/.
#   Node: --cpu-prof   Bun: --cpu-prof-md   Go: CPU_PROFILE (pprof)   Rust: perf in a sidecar
# Usage: bench/profile.sh [langs...]   env: SCENARIOS="small large" SECONDS_PER=30
set -u
cd "$(dirname "$0")/.."
OUT="$PWD/results/profiles"; mkdir -p "$OUT"
LANGS="${*:-ts ts-bun go rust}"
SCENARIOS="${SCENARIOS:-small large}"
SECS="${SECONDS_PER:-30}"
NET=mailbench_default
declare -A RATE=([small]=${SMALL_RATE:-500} [large]=${LARGE_RATE:-40} [batch]=${BATCH_RATE:-12})

reset() {
  docker compose -p mailbench rm -sf s3 >/dev/null 2>&1
  docker volume rm -f mailbench_s3data >/dev/null 2>&1
  docker compose -p mailbench up -d --wait s3 >/dev/null 2>&1
  docker exec mailbench-postgres-1 psql -U bench -q -c 'TRUNCATE emails' >/dev/null
  docker exec mailbench-redis-1 redis-cli FLUSHALL >/dev/null
  sleep 1
}
K6='grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276'
load() { # scenario seconds: the same k6 generator and payload pools as the benchmark (lib.ts)
  docker run --rm --network $NET -v "$PWD/bench:/bench:ro" \
    -e CFG="{\"target\":\"http://server:8080\",\"idemEvery\":10,\"replayEvery\":5,\"nonce\":\"p$RANDOM\",\"streams\":[{\"cls\":\"$1\",\"payload\":\"$1\",\"rate\":${RATE[$1]},\"start\":0,\"duration\":$2,\"vus\":200}]}" \
    $K6 run --quiet --no-usage-report /bench/load.js >/dev/null
}
COMMON=(--network $NET --network-alias server --cpus=1 --memory=2g --ulimit nofile=65536:65536 -e S3_INTEGRITY=off -p 127.0.0.1:18090:8080 -v "$OUT:/prof"
  -e MODE=real -e REDIS_URL=redis://redis:6379 -e DATABASE_URL=postgres://bench:bench@postgres:5432/bench -e S3_ENDPOINT=http://s3:7070)

for sc in $SCENARIOS; do
  for lang in $LANGS; do
    echo "== $lang $sc"
    reset
    docker rm -f mb-bench-server >/dev/null 2>&1
    case $lang in
      ts)     docker run -d --name mb-bench-server "${COMMON[@]}" --entrypoint node mailbench-ts \
                --cpu-prof --cpu-prof-dir=/prof --cpu-prof-name=ts-$sc.cpuprofile src/server.ts >/dev/null ;;
      ts-bun) docker run -d --name mb-bench-server "${COMMON[@]}" --entrypoint bun mailbench-ts-bun \
                --cpu-prof-md --cpu-prof-dir=/prof --cpu-prof-name=bun-$sc.md src/server-bun.ts >/dev/null ;;
      go)     docker run -d --name mb-bench-server "${COMMON[@]}" -e CPU_PROFILE=/prof/go-$sc.pprof mailbench-go >/dev/null ;;
      rust)   docker run -d --name mb-bench-server "${COMMON[@]}" mailbench-rust >/dev/null ;;
    esac
    for i in $(seq 1 50); do curl -sf http://127.0.0.1:18090/health >/dev/null && break; sleep 0.2; done
    load $sc 5   # warmup
    if [ "$lang" = rust ]; then
      docker run -d --name mb-perf --privileged --pid=container:mb-bench-server -v "$OUT:/prof" \
        -v /tmp/perfimg/email-api:/usr/local/bin/email-api:ro mb-perf \
        sh -c "perf record -F 999 -g -p 1 -o /prof/rust-$sc.perf.data -- sleep $SECS" >/dev/null
    fi
    load $sc $SECS
    if [ "$lang" = rust ]; then
      docker wait mb-perf >/dev/null; docker logs mb-perf 2>&1 | tail -2
      docker run --rm --privileged -v "$OUT:/prof" -v /tmp/perfimg/email-api:/usr/local/bin/email-api:ro mb-perf \
        sh -c "perf report -i /prof/rust-$sc.perf.data --no-children -g none --sort dso --stdio 2>/dev/null | grep -v '^#' | head -12 > /prof/rust-$sc.txt; perf report -i /prof/rust-$sc.perf.data --no-children -g none --sort dso,symbol --stdio 2>/dev/null | grep -v '^#' | head -60 >> /prof/rust-$sc.txt"
      docker rm -f mb-perf >/dev/null
    fi
    docker stop -t 10 mb-bench-server >/dev/null; docker rm -f mb-bench-server >/dev/null 2>&1
  done
done
ls -la "$OUT"
