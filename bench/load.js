// k6 load script used by lib.ts. Open loop: every stream sends at a fixed arrival rate whether or
// not earlier requests have been answered, so a stalled server shows up as latency (or as dropped
// iterations when all senders are busy) instead of slowing the generator down.
//
// CFG (env, JSON): { target, streams: [{ cls, payload, rate, start, duration, vus }],
//                    idemEvery, replayEvery, nonce }
// Bodies come from bench/payloads/<payload>.pool.json (an array of request bodies, see payloads.ts)
// and are used round-robin, so servers see many different requests rather than one repeated body.
import http from 'k6/http';
import exec from 'k6/execution';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const cfg = JSON.parse(__ENV.CFG);
const PATHS = { small: '/emails', large: '/emails', batch: '/emails/batch' };

const pools = {};
for (const p of [...new Set(cfg.streams.map((s) => s.payload))]) {
  pools[p] = new SharedArray(p, () => JSON.parse(open(`/bench/payloads/${p}.pool.json`)));
}

const classes = [...new Set(cfg.streams.map((s) => s.cls))];
const metric = (c) => c.replace(/[^a-zA-Z0-9]/g, '_');
const lat = {};
const ok = {};
const fail = {};
for (const c of classes) {
  lat[c] = new Trend(`lat_${metric(c)}`, true);
  ok[c] = new Counter(`ok_${metric(c)}`);
  fail[c] = new Counter(`fail_${metric(c)}`);
}

export const options = {
  discardResponseBodies: true,
  summaryTrendStats: ['med', 'p(90)', 'p(95)', 'p(99)', 'p(99.9)', 'max'],
  scenarios: Object.fromEntries(cfg.streams.map((s, i) => [`s${i}_${metric(s.cls)}`, {
    executor: 'constant-arrival-rate',
    rate: s.rate,
    timeUnit: '1s',
    duration: `${s.duration}s`,
    startTime: `${s.start}s`,
    preAllocatedVUs: s.vus,
    maxVUs: s.vus,
    gracefulStop: '35s',
    exec: 'send',
    env: { STREAM: String(i) },
  }])),
};

let last = null; // this sender's previous idempotency key and body, for replays

export function send() {
  const s = cfg.streams[Number(__ENV.STREAM)];
  const pool = pools[s.payload];
  const n = exec.scenario.iterationInTest;
  let idx = n % pool.length;
  const headers = { Authorization: 'Bearer re_bench_key', 'Content-Type': 'application/json' };
  if (cfg.idemEvery > 0 && s.payload !== 'batch' && n % cfg.idemEvery === 0) {
    if (last !== null && cfg.replayEvery > 0 && n % (cfg.idemEvery * cfg.replayEvery) === 0) {
      idx = last.idx;
      headers['Idempotency-Key'] = last.key;
    } else {
      last = { key: `${cfg.nonce}-${s.cls}-${n}`, idx };
      headers['Idempotency-Key'] = last.key;
    }
  }
  const res = http.post(cfg.target + PATHS[s.payload], pool[idx], { headers, timeout: '30s' });
  // blocked = waiting for / opening a connection; duration = send + wait + receive.
  lat[s.cls].add(res.timings.blocked + res.timings.duration);
  if (res.status === 200) ok[s.cls].add(1);
  else fail[s.cls].add(1);
}

export function handleSummary(data) {
  const count = (name) => (data.metrics[name] ? data.metrics[name].values.count : 0);
  const out = { dropped: count('dropped_iterations'), classes: {} };
  for (const c of classes) {
    const m = metric(c);
    out.classes[c] = {
      lat: data.metrics[`lat_${m}`] ? data.metrics[`lat_${m}`].values : null,
      ok: count(`ok_${m}`),
      fail: count(`fail_${m}`),
    };
  }
  return { stdout: `\nK6SUMMARY ${JSON.stringify(out)}\n` };
}
