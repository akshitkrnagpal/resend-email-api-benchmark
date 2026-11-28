// The benchmark runner. One scenario = a traffic mix (plus optional bursts) sent at fixed rates to
// each server in turn, each alone in its own container, against real Redis, Postgres and S3.
//
// For every repeat the servers run in a freshly shuffled order (seeded per repeat). Each run gets
// a fresh container and freshly wiped dependencies, a warmup at the same steady rates that is not
// measured, then the measured window. Results are written per run, and an existing result file is
// skipped, so an interrupted set can be resumed by running the same command again.
//
// Measured per run: CPU time (cgroup cpu.stat delta over the measured window, divided by answered
// requests), memory (VmRSS sampled every second, VmHWM, cgroup memory.peak), and latency per
// traffic class from k6 (open loop, so queueing is included).
//
// Usage: node scenario.ts
//   env: LABEL=fair/prodlike LANGS=ts,ts-bun,go,rust REPS=10 SEED=1 WARMUP=15 DURATION=150
//        MIX=small:300,large:10,batch:3     steady rates (req/s) per payload
//        BURSTS=large:60:15:50              payload:rate:seconds:every (optional, comma-separated)
//        DEPS=direct|proxy                  proxy = through toxiproxy with the latencies below
//        S3_LATENCY=40 S3_JITTER=20 PG_LATENCY=2 PG_JITTER=1 REDIS_LATENCY=1 REDIS_JITTER=0   (ms)
//        MEMORY=2g                          container memory limit
//        S3_INTEGRITY=off|sdk               see lib.ts
//        IDEM_EVERY=10 REPLAY_EVERY=5       idempotency keys (see lib.ts LoadOpts)
//        SLOWEST_SECONDS=2                  senders per stream = rate x this (see lib.ts vusFor)
//        SERVER_CPUS / LOADGEN_CPUS / DEPS_CPUS   core pinning (see lib.ts)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cgroup, hostCpu, hostCpuDelta, latencyFromEnv, list, load, median, PIN, procStatus, resetDeps, seededShuffle,
  serverState, sleep, startProxy, startServer, stopProxy, stopServer, vusFor,
} from './lib.ts';
import type { ClassResult, LoadOpts, ServerOpts, Stream } from './lib.ts';

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const LABEL = env.LABEL ?? 'scenario';
const outDir = join(here, '..', 'results', LABEL);

const LANGS = list(env.LANGS, 'ts,ts-bun,go,rust');
const REPS = Number(env.REPS ?? '3');
const SEED = Number(env.SEED ?? '1');
const WARMUP = Number(env.WARMUP ?? '15');
const DURATION = Number(env.DURATION ?? '60');
const SLOWEST = Number(env.SLOWEST_SECONDS ?? '2');
type Payload = Stream['payload'];
const isPayload = (p: string): p is Payload => p === 'small' || p === 'large' || p === 'batch';
const payload = (p: string): Payload => {
  if (!isPayload(p)) throw new Error(`unknown payload ${p}`);
  return p;
};
const MIX = list(env.MIX, 'small:300,large:10,batch:3').map((p) => {
  const [k, v] = p.split(':');
  return { payload: payload(k), rate: Number(v) };
}).filter((m) => m.rate > 0);
const BURSTS = list(env.BURSTS, '').map((p) => {
  const [k, rate, seconds, every] = p.split(':');
  return { payload: payload(k), rate: Number(rate), seconds: Number(seconds), every: Number(every) };
});
const DEPS = env.DEPS === 'proxy' ? 'proxy' : 'direct';
const LAT = latencyFromEnv(env);
const MEMORY = env.MEMORY ?? '2g';
const S3_INTEGRITY = env.S3_INTEGRITY === 'sdk' ? 'sdk' : 'off';
const LOAD: LoadOpts = { idemEvery: Number(env.IDEM_EVERY ?? '10'), replayEvery: Number(env.REPLAY_EVERY ?? '5') };

const steady = (duration: number): Stream[] => MIX.map((m) => ({
  cls: m.payload, payload: m.payload, rate: m.rate, start: 0, duration, vus: vusFor(m.rate, SLOWEST),
}));
const bursts: Stream[] = BURSTS.flatMap((b) => {
  const out: Stream[] = [];
  for (let start = b.every / 2; start + b.seconds <= DURATION; start += b.every) {
    out.push({ cls: `burst-${b.payload}`, payload: b.payload, rate: b.rate, start, duration: b.seconds, vus: vusFor(b.rate, SLOWEST) });
  }
  return out;
});

export interface Run {
  lang: string;
  rep: number;
  position: number; // 0 = ran first in this repeat
  seconds: number;
  requests: number;
  ok: number;
  failed: number;
  dropped: number;
  cpuUtilization: number;
  cpuMsPerReq: number;
  userMsPerReq: number;
  systemMsPerReq: number;
  throttledMs: number;
  peakRssMb: number;
  cgroupPeakMb: number;
  medianRssMb: number;
  endRssMb: number;
  threads: number;
  oomKilled: boolean;
  exited: boolean;
  classes: Record<string, ClassResult>;
  hostCpu: Record<string, { busy: number; steal: number }>;
  samples: { t: number; rssMb: number }[];
}

async function runOne(lang: string, rep: number, position: number): Promise<Run> {
  const server: ServerOpts = { lang, deps: DEPS, memory: MEMORY, s3Integrity: S3_INTEGRITY };
  await resetDeps();
  await startServer(server);
  try {
    if (WARMUP > 0) await load(steady(WARMUP), LOAD);
    const samples: { t: number; rssMb: number }[] = [];
    const h0 = hostCpu();
    const c0 = cgroup();
    const t0 = Date.now();
    let done = false;
    const job = load([...steady(DURATION), ...bursts], LOAD).finally(() => { done = true; });
    let last = procStatus();
    while (!done) {
      const ps = procStatus();
      if (Number.isFinite(ps.rssMb)) {
        last = ps;
        samples.push({ t: (Date.now() - t0) / 1000, rssMb: ps.rssMb });
      }
      await sleep(1000);
    }
    const result = await job;
    const seconds = (Date.now() - t0) / 1000;
    const c1 = cgroup();
    const h1 = hostCpu();
    const state = serverState();
    const all = Object.values(result.classes);
    const ok = all.reduce((n, c) => n + c.ok, 0);
    const cpuUsec = c1.usage - c0.usage;
    return {
      lang, rep, position, seconds,
      requests: all.reduce((n, c) => n + c.requests, 0),
      ok,
      failed: all.reduce((n, c) => n + c.failed, 0),
      dropped: result.dropped,
      cpuUtilization: cpuUsec / 1e6 / seconds,
      cpuMsPerReq: cpuUsec / 1000 / Math.max(ok, 1),
      userMsPerReq: (c1.user - c0.user) / 1000 / Math.max(ok, 1),
      systemMsPerReq: (c1.system - c0.system) / 1000 / Math.max(ok, 1),
      throttledMs: (c1.throttled - c0.throttled) / 1000,
      peakRssMb: last.hwmMb,
      cgroupPeakMb: c1.memPeakMb,
      medianRssMb: median(samples.map((s) => s.rssMb)),
      endRssMb: last.rssMb,
      threads: last.threads,
      oomKilled: state.oomKilled,
      exited: !state.running,
      classes: result.classes,
      hostCpu: hostCpuDelta(h0, h1),
      samples,
    };
  } finally {
    stopServer();
  }
}

const config = {
  LABEL, LANGS, REPS, SEED, WARMUP, DURATION, MIX, BURSTS, DEPS, LAT: DEPS === 'proxy' ? LAT : null, MEMORY, S3_INTEGRITY,
  LOAD, PIN, cpu: PIN.server === '' ? '1-CPU quota' : `cores ${PIN.server}`,
};
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'config.json'), JSON.stringify(config, null, 2));
console.log('config', JSON.stringify(config));

if (DEPS === 'proxy') await startProxy(LAT);
try {
  for (let rep = 1; rep <= REPS; rep++) {
    const order = seededShuffle(SEED * 1000 + rep)(LANGS);
    mkdirSync(join(outDir, `r${rep}`), { recursive: true });
    console.log(`rep ${rep} order: ${order.join(' ')}`);
    for (const [position, lang] of order.entries()) {
      const file = join(outDir, `r${rep}`, `${lang}.json`);
      let r: Run;
      let note = '';
      if (existsSync(file)) {
        r = JSON.parse(readFileSync(file, 'utf8')) as Run;
        note = ' (already done)';
      } else {
        r = await runOne(lang, rep, position);
        // A run that took minutes longer than it should means the machine was suspended in the
        // middle of it (laptop sleep, a paused VM): measure it again rather than keep it.
        if (r.seconds > DURATION + 120) {
          console.log(`  ${lang} rep ${rep}: took ${r.seconds.toFixed(0)} s for a ${DURATION} s run, repeating`);
          r = await runOne(lang, rep, position);
        }
        writeFileSync(file, JSON.stringify(r, null, 2));
      }
      const cls = Object.entries(r.classes).map(([k, c]) => `${k} p50 ${c.p50ms.toFixed(1)} p99 ${c.p99ms.toFixed(0)}`).join(' | ');
      console.log(`  ${lang.padEnd(7)} cpu ${(r.cpuUtilization * 100).toFixed(0).padStart(3)}%  ${r.cpuMsPerReq.toFixed(3)} ms/req  ` +
        `rss ${r.medianRssMb.toFixed(0)}/${r.peakRssMb.toFixed(0)} MB (cgroup ${r.cgroupPeakMb.toFixed(0)})  ` +
        `fail ${r.failed} drop ${r.dropped}${r.oomKilled ? ' OOM-KILLED' : ''}${r.exited ? ' EXITED' : ''}  || ${cls}${note}`);
    }
  }
} finally {
  if (DEPS === 'proxy') stopProxy();
}
console.log(`done: results/${LABEL}`);
