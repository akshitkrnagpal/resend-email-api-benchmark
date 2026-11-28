// Sustainable capacity per task under an SLO: the fair replacement for "max throughput".
// Each server runs alone on its own core behind production-like dependency latency (toxiproxy).
// Load is the production-like mix scaled by a factor k. Each step runs STEP seconds; a step passes
// when every payload class has p99 <= SLO_P99_MS, no request failed and none was dropped by the
// generator. k doubles until a step fails, then BISECT halving steps narrow the limit.
//
// Usage: node capacity.ts   env: LABEL=fair/capacity LANGS=... STEP=30 SLO_P99_MS=500 BISECT=3 SEED=...
//        MIX=small:200,large:6,batch:2  (+ S3_LATENCY / PG_LATENCY / REDIS_LATENCY ... as in lib.ts)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cgroup, hostCpu, hostCpuDelta, latencyFromEnv, list, load, PIN, procStatus, resetDeps, seededShuffle,
  sleep, startProxy, startServer, stopProxy, stopServer, vusFor,
} from './lib.ts';
import type { LoadOpts, Stream } from './lib.ts';

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const LABEL = env.LABEL ?? 'fair/capacity';
const outDir = join(here, '..', 'results', LABEL);
mkdirSync(outDir, { recursive: true });

const LANGS = list(env.LANGS, 'ts,ts-bun,go,rust');
const STEP = Number(env.STEP ?? '30');
const SLO_P99_MS = Number(env.SLO_P99_MS ?? '500');
const BISECT = Number(env.BISECT ?? '3');
const K_MAX = Number(env.K_MAX ?? '16');
type Payload = Stream['payload'];
const isPayload = (p: string): p is Payload => p === 'small' || p === 'large' || p === 'batch';
const MIX = list(env.MIX, 'small:200,large:6,batch:2').map((p) => {
  const [k, v] = p.split(':');
  if (!isPayload(k)) throw new Error(`unknown payload ${k}`);
  return { payload: k, rate: Number(v) };
});
const LAT = latencyFromEnv(env);
const LOAD: LoadOpts = { idemEvery: Number(env.IDEM_EVERY ?? '10'), replayEvery: Number(env.REPLAY_EVERY ?? '5') };

interface Step {
  k: number;
  pass: boolean;
  reason: string;
  cpuUtilization: number;
  rssMb: number;
  loadgenBusy: number;
  classes: Record<string, { target: number; p50ms: number; p99ms: number; failed: number; requests: number }>;
}

const streams = (k: number, seconds: number): Stream[] => MIX.map((m) => {
  const rate = Math.max(1, Math.round(m.rate * k));
  return { cls: m.payload, payload: m.payload, rate, start: 0, duration: seconds, vus: vusFor(rate, 3) };
});

async function step(k: number): Promise<Step> {
  const h0 = hostCpu();
  const c0 = cgroup();
  const t0 = Date.now();
  const sent = streams(k, STEP);
  const r = await load(sent, LOAD);
  const seconds = (Date.now() - t0) / 1000;
  const c1 = cgroup();
  const host = hostCpuDelta(h0, hostCpu());
  const classes: Step['classes'] = {};
  const reasons: string[] = [];
  for (const s of sent) {
    const c = r.classes[s.cls];
    classes[s.cls] = { target: s.rate, p50ms: c.p50ms, p99ms: c.p99ms, failed: c.failed, requests: c.requests };
    if (c.failed > 0) reasons.push(`${s.cls} ${c.failed} failed`);
    if (!(c.p99ms <= SLO_P99_MS)) reasons.push(`${s.cls} p99 ${c.p99ms.toFixed(0)} ms`);
  }
  if (r.dropped > 0) reasons.push(`${r.dropped} requests not sent in time`);
  return {
    k, pass: reasons.length === 0, reason: reasons.join(', ') || 'ok',
    cpuUtilization: (c1.usage - c0.usage) / 1e6 / seconds, rssMb: procStatus().rssMb,
    loadgenBusy: host[PIN.loadgen]?.busy ?? NaN, classes,
  };
}

async function capacity(lang: string): Promise<{ lang: string; k: number; steps: Step[] }> {
  await resetDeps();
  await startServer({ lang, deps: 'proxy', memory: env.MEMORY ?? '2g', s3Integrity: env.S3_INTEGRITY === 'sdk' ? 'sdk' : 'off' });
  const steps: Step[] = [];
  const run = async (k: number) => {
    const s = await step(k);
    steps.push(s);
    console.log(`  ${lang.padEnd(7)} k=${k.toFixed(3).padStart(6)} ${s.pass ? 'PASS' : 'FAIL'} cpu ${(s.cpuUtilization * 100).toFixed(0).padStart(3)}% ` +
      `loadgen ${(s.loadgenBusy * 100).toFixed(0)}% rss ${s.rssMb.toFixed(0)} MB  ` +
      Object.entries(s.classes).map(([c, v]) => `${c} p99 ${v.p99ms.toFixed(0)}`).join(' | ') + (s.pass ? '' : `  <- ${s.reason}`));
    if (!s.pass) await sleep(8000); // let the backlog drain before the next step
    return s.pass;
  };
  try {
    await load(streams(0.5, 15), LOAD); // warmup (JIT, connection pools), not recorded
    let lo = 0;
    let hi = K_MAX * 2;
    let k = 1;
    if (await run(k)) {
      lo = k;
      while (k < K_MAX) {
        k *= 2;
        if (await run(k)) lo = k;
        else { hi = k; break; }
      }
    } else {
      hi = k;
      while (k > 0.125) {
        k /= 2;
        if (await run(k)) { lo = k; break; }
        hi = k;
      }
    }
    for (let i = 0; i < BISECT && hi <= K_MAX && lo > 0; i++) {
      const mid = (lo + hi) / 2;
      if (await run(mid)) lo = mid;
      else hi = mid;
    }
    return { lang, k: lo, steps };
  } finally {
    stopServer();
  }
}

const config = { LABEL, STEP, SLO_P99_MS, BISECT, K_MAX, MIX, LAT, LANGS, SEED: env.SEED ?? '1', PIN };
console.log('config', JSON.stringify(config));
await startProxy(LAT);
const out: { lang: string; k: number; steps: Step[] }[] = [];
try {
  const order = seededShuffle(Number(env.SEED ?? '1'))(LANGS);
  console.log(`order: ${order.join(' ')}`);
  for (const lang of order) {
    const r = await capacity(lang);
    out.push(r);
    const rps = MIX.reduce((a, b) => a + b.rate, 0) * r.k;
    console.log(`${lang.padEnd(7)} capacity k=${r.k.toFixed(3)}  (~${rps.toFixed(0)} req/s of the mix within p99 <= ${SLO_P99_MS} ms, no failures)`);
  }
} finally {
  stopProxy();
}
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ config, results: out }, null, 2));
console.log(`wrote results/${LABEL}/summary.json`);
