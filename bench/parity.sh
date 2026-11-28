#!/usr/bin/env bash
# Runs the parity harness end to end: starts the four server images on the ports parity.ts
# expects, runs it, and stops them. Exits non-zero if any fixture differs other than the one
# documented difference (a JSON number outside the double range, see README).
# Usage: bench/parity.sh   (needs the compose services up and the four images built)
set -u
cd "$(dirname "$0")"
declare -A PORT=([ts]=18081 [go]=18082 [rust]=18083 [ts-bun]=18084)
stop() { for l in "${!PORT[@]}"; do docker rm -f "mb-parity-$l" >/dev/null 2>&1; done; }
trap stop EXIT
stop
for l in "${!PORT[@]}"; do
  docker run -d --name "mb-parity-$l" --network mailbench_default -p "127.0.0.1:${PORT[$l]}:8080" \
    -e S3_INTEGRITY="${S3_INTEGRITY:-off}" -e REDIS_URL=redis://redis:6379 \
    -e DATABASE_URL=postgres://bench:bench@postgres:5432/bench -e S3_ENDPOINT=http://s3:7070 "mailbench-$l" >/dev/null || exit 1
done
for l in "${!PORT[@]}"; do
  for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:${PORT[$l]}/health" >/dev/null && break; sleep 0.1; done
done
out=$(node parity.ts); echo "$out"
fails=$(grep -c '^FAIL' <<<"$out")
known=$(grep -c '^FAIL  json number out of range' <<<"$out")
if [ "$fails" -eq "$known" ] && [ "$known" -le 1 ] && grep -q 'fixtures identical' <<<"$out"; then
  echo "parity OK ($fails known difference)"; exit 0
fi
echo "parity FAILED: $fails differing fixtures, $known of them the known one"; exit 1
