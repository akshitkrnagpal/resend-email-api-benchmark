#!/usr/bin/env bash
# Runs the whole fair set in passes of increasing repeats (3, 6, 10), so that an interrupted
# session still leaves complete, comparable repeats of every scenario. Finished runs are skipped.
cd "$(dirname "$0")"
for reps in 3 6 10; do
  echo "######## pass: $reps repeats — $(date '+%F %T')"
  REPS=$reps FEW=3 bash fair.sh main sdk prodlike lowmem inflight
done
bash fair.sh capacity
echo "######## all done — $(date '+%F %T')"
