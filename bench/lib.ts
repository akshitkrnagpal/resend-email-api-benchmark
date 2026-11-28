// Shared helpers for the benchmark runners (scenario.ts, capacity.ts): Docker, CPU pinning,
// toxiproxy for dependency latency, server lifecycle, k6 load generation and metrics.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
export const NETWORK = 'mailbench_default';
export const SERVER = 'mb-bench-server';
const PROXY = 'mb-dep-proxy';
const PROXY_API = 'http://127.0.0.1:18474';
// Pinned by tag and digest so a re-run uses the same load generator and proxy.
export const K6 = 'grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276';
const TOXIPROXY = 'ghcr.io/shopify/toxiproxy:2.13.0@sha256:5d3dae09bc185dcc5ff6cf43abf6062a4a720aff0c4306a471e773acdcd107aa';
const DEP_CONTAINERS = ['mailbench-redis-1', 'mailbench-postgres-1', 'mailbench-s3-1'];

// CPU pinning (Linux hosts). With SERVER_CPUS set, the server gets exactly those cores and nothing
// else runs on them: no CFS quota, so no throttling, and the load generator and the dependencies
// cannot take its CPU. Without it (e.g. Docker Desktop on a laptop) the server falls back to a
// 1-CPU quota, which is noisier and throttles multi-threaded runtimes.
export const PIN = {
  server: env.SERVER_CPUS ?? '',
  loadgen: env.LOADGEN_CPUS ?? '',
  deps: env.DEPS_CPUS ?? '',
};

export function sh(args: string[], allowFail = false): string {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (allowFail) return '';
    throw e;
  }
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const list = (v: string | undefined, d: string) => (v ?? d).split(',').map((s) => s.trim()).filter(Boolean);

export function seededShuffle(seed0: number): <T>(xs: T[]) => T[] {
  let seed = seed0;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  return <T>(xs: T[]): T[] => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
}

export const median = (xs: number[]) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ---- dependencies

export interface Latency { s3: [number, number]; pg: [number, number]; redis: [number, number] }

export function latencyFromEnv(e: Record<string, string | undefined>): Latency {
  return {
    s3: [Number(e.S3_LATENCY ?? '40'), Number(e.S3_JITTER ?? '20')],
    pg: [Number(e.PG_LATENCY ?? '2'), Number(e.PG_JITTER ?? '1')],
    redis: [Number(e.REDIS_LATENCY ?? '1'), Number(e.REDIS_JITTER ?? '0')],
  };
}

function pinDeps(): void {
  if (PIN.deps === '') return;
  for (const c of DEP_CONTAINERS) sh(['update', '--cpuset-cpus', PIN.deps, c], true);
}

async function api(method: string, path: string, body?: unknown): Promise<void> {
  const r = await fetch(`${PROXY_API}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok && r.status !== 409) throw new Error(`toxiproxy ${method} ${path}: ${r.status} ${await r.text()}`);
}

// One toxiproxy with three proxies; the server talks to s3proxy / pgproxy / redisproxy.
export async function startProxy(lat: Latency): Promise<void> {
  sh(['rm', '-f', PROXY], true);
  sh(['run', '-d', '--name', PROXY, '--network', NETWORK,
    ...(PIN.deps === '' ? [] : ['--cpuset-cpus', PIN.deps]),
    '--network-alias', 's3proxy', '--network-alias', 'pgproxy', '--network-alias', 'redisproxy',
    '-p', '127.0.0.1:18474:8474', TOXIPROXY]);
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${PROXY_API}/version`)).ok) break;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  const proxies: [string, string, string, [number, number]][] = [
    ['s3', '0.0.0.0:7071', 's3:7070', lat.s3],
    ['pg', '0.0.0.0:5433', 'postgres:5432', lat.pg],
    ['redis', '0.0.0.0:6380', 'redis:6379', lat.redis],
  ];
  for (const [name, listen, upstream, [latency, jitter]] of proxies) {
    await api('POST', '/proxies', { name, listen, upstream, enabled: true });
    if (latency > 0) {
      await api('POST', `/proxies/${name}/toxics`, {
        name: 'latency', type: 'latency', stream: 'downstream', toxicity: 1, attributes: { latency, jitter },
      });
    }
  }
}
export function stopProxy(): void {
  sh(['rm', '-f', PROXY], true);
}

// Every run starts from the same state: an empty S3 store, an empty table and an empty Redis.
export async function resetDeps(): Promise<void> {
  sh(['compose', '-p', 'mailbench', 'rm', '-sf', 's3']);
  sh(['volume', 'rm', '-f', 'mailbench_s3data']);
  sh(['compose', '-p', 'mailbench', 'up', '-d', '--wait', 's3']);
  sh(['exec', 'mailbench-postgres-1', 'psql', '-U', 'bench', '-q', '-c', 'TRUNCATE emails']);
  sh(['exec', 'mailbench-postgres-1', 'psql', '-U', 'bench', '-q', '-c', 'CHECKPOINT']);
  sh(['exec', 'mailbench-redis-1', 'redis-cli', 'FLUSHALL']);
  pinDeps();
  await sleep(1500);
}

// ---- server under test

export interface ServerOpts {
  lang: string;
  deps: 'direct' | 'proxy';
  memory: string;
  // 'off': unsigned S3 payload and no checksum in every server (what Bun's client always sends).
  // 'sdk': each AWS SDK's defaults.
  s3Integrity: 'off' | 'sdk';
}

let procDir: string | null = null;
let cgroupDir: string | null = null;

export async function startServer(o: ServerOpts): Promise<void> {
  sh(['rm', '-f', SERVER], true);
  const direct = o.deps === 'direct';
  sh([
    'run', '-d', '--name', SERVER, '--network', NETWORK, '--network-alias', 'server',
    ...(PIN.server === '' ? ['--cpus=1'] : ['--cpuset-cpus', PIN.server]),
    `--memory=${o.memory}`, `--memory-swap=${o.memory}`, '-p', '127.0.0.1:18090:8080',
    // Docker's default soft limit is 1024 open files. Node, Go and Bun raise their own limit at
    // startup and Rust does not, so set it explicitly: the limit is deployment config, not language.
    '--ulimit', 'nofile=65536:65536',
    '-e', 'MODE=real',
    '-e', `S3_INTEGRITY=${o.s3Integrity}`,
    '-e', `REDIS_URL=redis://${direct ? 'redis:6379' : 'redisproxy:6380'}`,
    '-e', `DATABASE_URL=postgres://bench:bench@${direct ? 'postgres:5432' : 'pgproxy:5433'}/bench`,
    '-e', `S3_ENDPOINT=http://${direct ? 's3:7070' : 's3proxy:7071'}`,
    `mailbench-${o.lang}`,
  ]);
  procDir = null;
  cgroupDir = null;
  // On a Linux host, read /proc and the cgroup directly. `docker exec cat` would run inside the
  // server's cgroup and on its core, and so be counted as the server's CPU.
  if (process.platform === 'linux') {
    try {
      const pid = sh(['inspect', '-f', '{{.State.Pid}}', SERVER]).trim();
      const cg = readFileSync(`/proc/${pid}/cgroup`, 'utf8').split('\n').find((l) => l.startsWith('0::'))?.slice(3) ?? '';
      readFileSync(`/sys/fs/cgroup${cg}/cpu.stat`, 'utf8');
      procDir = `/proc/${pid}`;
      cgroupDir = `/sys/fs/cgroup${cg}`;
    } catch {
      // fall back to docker exec
    }
  }
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch('http://127.0.0.1:18090/health')).ok) return;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error(`${o.lang} did not become healthy:\n${sh(['logs', SERVER], true)}`);
}
export function stopServer(): void {
  sh(['rm', '-f', SERVER], true);
}
// Whether the server is still running, and whether the kernel OOM-killed it.
export function serverState(): { running: boolean; oomKilled: boolean } {
  const [running, oom] = sh(['inspect', '-f', '{{.State.Running}} {{.State.OOMKilled}}', SERVER], true).trim().split(' ');
  return { running: running === 'true', oomKilled: oom === 'true' };
}

const procFile = (name: string) => (procDir !== null ? readFileSync(`${procDir}/${name}`, 'utf8') : sh(['exec', SERVER, 'cat', `/proc/1/${name}`], true));
const cgFile = (name: string) => (cgroupDir !== null ? readFileSync(`${cgroupDir}/${name}`, 'utf8') : sh(['exec', SERVER, 'cat', `/sys/fs/cgroup/${name}`], true));

export function procStatus(): { rssMb: number; hwmMb: number; threads: number } {
  let s = '';
  try {
    s = procFile('status');
  } catch {
    // server gone
  }
  const kb = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(s)?.[1] ?? NaN);
  return { rssMb: kb('VmRSS') / 1024, hwmMb: kb('VmHWM') / 1024, threads: kb('Threads') };
}
export interface Cgroup { usage: number; user: number; system: number; throttled: number; memPeakMb: number }
export function cgroup(): Cgroup {
  let stat = '';
  let peak = NaN;
  try {
    stat = cgFile('cpu.stat');
    peak = Number(cgFile('memory.peak').trim());
  } catch {
    // server gone
  }
  const f = (k: string) => Number(new RegExp(`^${k} (\\d+)`, 'm').exec(stat)?.[1] ?? NaN);
  return { usage: f('usage_usec'), user: f('user_usec'), system: f('system_usec'), throttled: f('throttled_usec'), memPeakMb: peak / 1024 / 1024 };
}

// Host CPU counters per core (jiffies): how busy each core was, and how much time the hypervisor
// took away (steal). Shows whether the load generator or the dependencies were the limit.
export type HostCpu = Record<string, { busy: number; steal: number; total: number }>;
export function hostCpu(): HostCpu {
  const out: HostCpu = {};
  if (process.platform !== 'linux') return out;
  for (const line of readFileSync('/proc/stat', 'utf8').split('\n')) {
    const m = /^cpu(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim().split(/\s+/).map(Number);
    const total = v.slice(0, 8).reduce((a, b) => a + b, 0);
    out[m[1]] = { busy: total - v[3] - v[4], steal: v[7] ?? 0, total };
  }
  return out;
}
export function hostCpuDelta(a: HostCpu, b: HostCpu): Record<string, { busy: number; steal: number }> {
  const out: Record<string, { busy: number; steal: number }> = {};
  for (const k of Object.keys(b)) {
    if (!(k in a)) continue;
    const total = b[k].total - a[k].total;
    if (total <= 0) continue;
    out[k] = { busy: (b[k].busy - a[k].busy) / total, steal: (b[k].steal - a[k].steal) / total };
  }
  return out;
}

// ---- load generation (k6, open loop)

// One constant-arrival-rate stream: `rate` requests per second of bodies drawn from the payload
// pool, from `start` for `duration` seconds. Streams with the same `cls` share latency metrics.
export interface Stream { cls: string; payload: 'small' | 'large' | 'batch'; rate: number; start: number; duration: number; vus: number }
export interface LoadOpts {
  // Every Nth single-email request carries an Idempotency-Key (0 = never); every `replayEvery`th
  // of those re-sends the previous key with the same body, so the stored response is replayed.
  idemEvery: number;
  replayEvery: number;
}
export interface ClassResult {
  requests: number; ok: number; failed: number;
  p50ms: number; p90ms: number; p95ms: number; p99ms: number; p999ms: number; maxMs: number;
}
export interface LoadResult { classes: Record<string, ClassResult>; dropped: number }

interface K6Trend { med?: number; max?: number; 'p(90)'?: number; 'p(95)'?: number; 'p(99)'?: number; 'p(99.9)'?: number }
interface K6Summary { dropped: number; classes: Record<string, { lat: K6Trend | null; ok: number; fail: number }> }

export function load(streams: Stream[], opts: LoadOpts): Promise<LoadResult> {
  const cfg = { target: 'http://server:8080', streams, ...opts, nonce: Date.now().toString(36) };
  const args = [
    'run', '--rm', '--network', NETWORK, ...(PIN.loadgen === '' ? [] : ['--cpuset-cpus', PIN.loadgen]),
    '-v', `${here}:/bench:ro`, '-e', `CFG=${JSON.stringify(cfg)}`,
    K6, 'run', '--quiet', '--no-usage-report', '/bench/load.js',
  ];
  return new Promise((resolve, reject) => {
    const p = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('close', (code) => {
      const line = out.split('\n').find((l) => l.startsWith('K6SUMMARY '));
      if (line === undefined) {
        reject(new Error(`k6 exited ${code} without a summary: ${err.slice(-800)}`));
        return;
      }
      const s = JSON.parse(line.slice('K6SUMMARY '.length)) as K6Summary;
      const classes: Record<string, ClassResult> = {};
      for (const [cls, c] of Object.entries(s.classes)) {
        const l = c.lat ?? {};
        classes[cls] = {
          requests: c.ok + c.fail, ok: c.ok, failed: c.fail,
          p50ms: l.med ?? NaN, p90ms: l['p(90)'] ?? NaN, p95ms: l['p(95)'] ?? NaN, p99ms: l['p(99)'] ?? NaN,
          p999ms: l['p(99.9)'] ?? NaN, maxMs: l.max ?? NaN,
        };
      }
      resolve({ classes, dropped: s.dropped });
    });
  });
}

// Senders (k6 virtual users) for a stream: enough for `rate` requests per second each taking up to
// `seconds` to answer. Each sender keeps one connection open, so this is also the number of client
// connections the server sees. When every sender is busy the request is not sent and is reported
// as dropped, so a stalled server is never hidden.
export const vusFor = (rate: number, seconds: number) => Math.min(2000, Math.max(50, Math.ceil(rate * seconds)));
