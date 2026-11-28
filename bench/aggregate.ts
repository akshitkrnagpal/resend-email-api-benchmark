// Combines the runs in results/fair/ (written by scenario.ts and capacity.ts) into
// results/fair/fair-summary.json and a readable results/fair/FAIR.md.
//
// Absolute numbers are medians across repeats with (min–max). Comparisons between languages are
// paired: within one repeat all four servers ran minutes apart on the same machine, so the ratio
// is taken per repeat, then summarised as a geometric mean with a 95% bootstrap interval. An
// interval that does not include 1.00 means the difference held up across the repeats.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'results', 'fair');
const LANGS = ['ts', 'ts-bun', 'go', 'rust'];
const NAMES: Record<string, string> = { ts: 'Node', 'ts-bun': 'Bun', go: 'Go', rust: 'Rust' };
const PAIRS: [string, string][] = [['ts-bun', 'ts'], ['go', 'ts'], ['rust', 'ts'], ['rust', 'go'], ['ts-bun', 'go'], ['ts-bun', 'rust']];

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const finite = (xs: number[]) => xs.filter((x) => Number.isFinite(x));
const median = (xs: number[]) => {
  const s = finite(xs).sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
interface Stat { median: number; min: number; max: number; n: number }
const stat = (xs: number[]): Stat => {
  const f = finite(xs);
  return { median: median(f), min: Math.min(...f), max: Math.max(...f), n: f.length };
};

interface ClassResult { requests: number; ok: number; failed: number; p50ms: number; p95ms: number; p99ms: number; p999ms: number; maxMs: number }
interface Run {
  lang: string; rep: number; requests: number; ok: number; failed: number; dropped: number;
  cpuUtilization: number; cpuMsPerReq: number; throttledMs: number;
  peakRssMb: number; cgroupPeakMb: number; medianRssMb: number; threads: number; oomKilled: boolean; exited: boolean;
  classes: Record<string, ClassResult>;
  hostCpu: Record<string, { busy: number; steal: number }>;
}
interface Config { MIX: { payload: string; rate: number }[]; BURSTS: { payload: string; rate: number; seconds: number; every: number }[]; DURATION: number; REPS: number; MEMORY: string; PIN: { server: string; loadgen: string; deps: string } }

function loadSet(name: string): { config: Config | null; runs: Run[] } {
  const d = join(dir, name);
  if (!existsSync(d)) return { config: null, runs: [] };
  const runs: Run[] = [];
  for (const rep of readdirSync(d).filter((f) => /^r\d+$/.test(f))) {
    for (const f of readdirSync(join(d, rep)).filter((x) => x.endsWith('.json'))) runs.push(readJson<Run>(join(d, rep, f)));
  }
  return { config: existsSync(join(d, 'config.json')) ? readJson<Config>(join(d, 'config.json')) : null, runs };
}

// Geometric mean of per-repeat ratios a/b with a 95% bootstrap interval (seeded, so stable).
interface Ratio { gm: number; lo: number; hi: number; n: number; min: number; max: number }
function ratio(runs: Run[], a: string, b: string, get: (r: Run) => number): Ratio | null {
  const logs: number[] = [];
  for (const rep of new Set(runs.map((r) => r.rep))) {
    const ra = runs.find((r) => r.rep === rep && r.lang === a);
    const rb = runs.find((r) => r.rep === rep && r.lang === b);
    if (ra && rb && get(ra) > 0 && get(rb) > 0) logs.push(Math.log(get(ra) / get(rb)));
  }
  if (logs.length === 0) return null;
  const mean = (xs: number[]) => xs.reduce((x, y) => x + y, 0) / xs.length;
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const boots: number[] = [];
  for (let i = 0; i < 4000; i++) boots.push(mean(logs.map(() => logs[Math.floor(rand() * logs.length)])));
  boots.sort((x, y) => x - y);
  return {
    gm: Math.exp(mean(logs)), lo: Math.exp(boots[Math.floor(boots.length * 0.025)]), hi: Math.exp(boots[Math.ceil(boots.length * 0.975) - 1]),
    n: logs.length, min: Math.exp(Math.min(...logs)), max: Math.exp(Math.max(...logs)),
  };
}
const ratios = (runs: Run[], get: (r: Run) => number) => Object.fromEntries(
  PAIRS.map(([a, b]) => [`${a}/${b}`, ratio(runs, a, b, get)] as const).filter(([, r]) => r !== null));

type Entry = Record<string, Stat | number>;
function summarize(runs: Run[]): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const l of LANGS) {
    const rs = runs.filter((r) => r.lang === l);
    if (rs.length === 0) continue;
    const e: Entry = {
      runs: rs.length,
      failed: rs.reduce((n, r) => n + r.failed, 0),
      dropped: rs.reduce((n, r) => n + r.dropped, 0),
      requests: rs.reduce((n, r) => n + r.requests, 0),
      oomKilled: rs.filter((r) => r.oomKilled || r.exited).length,
      cpuMsPerReq: stat(rs.map((r) => r.cpuMsPerReq)),
      cpuUtilization: stat(rs.map((r) => r.cpuUtilization)),
      throttledMs: stat(rs.map((r) => r.throttledMs)),
      typicalRssMb: stat(rs.map((r) => r.medianRssMb)),
      peakRssMb: stat(rs.map((r) => r.peakRssMb)),
      cgroupPeakMb: stat(rs.map((r) => r.cgroupPeakMb)),
    };
    for (const cls of Object.keys(rs[0].classes)) {
      e[`${cls}.p50ms`] = stat(rs.map((r) => r.classes[cls]?.p50ms ?? NaN));
      e[`${cls}.p99ms`] = stat(rs.map((r) => r.classes[cls]?.p99ms ?? NaN));
      e[`${cls}.p999ms`] = stat(rs.map((r) => r.classes[cls]?.p999ms ?? NaN));
    }
    out[l] = e;
  }
  return out;
}
// Busiest the load generator's and the dependencies' cores got in any run, and the most CPU time
// the hypervisor took from the server's core: evidence for whether the environment was the limit.
function environment(runs: Run[], cfg: Config | null) {
  const cores = (spec: string) => spec.split(',').flatMap((p) => {
    const [a, b] = p.split('-').map(Number);
    return Number.isFinite(a) ? Array.from({ length: (b ?? a) - a + 1 }, (_, i) => String(a + i)) : [];
  });
  const max = (ids: string[], k: 'busy' | 'steal') => Math.max(0, ...runs.flatMap((r) => ids.map((c) => r.hostCpu?.[c]?.[k] ?? 0)));
  if (cfg === null) return null;
  return {
    loadgenBusyMax: max(cores(cfg.PIN.loadgen), 'busy'), depsBusyMax: max(cores(cfg.PIN.deps), 'busy'),
    serverStealMax: max(cores(cfg.PIN.server), 'steal'),
  };
}

const SCEN = ['small', 'large', 'batch'];
const main: Record<string, Record<string, Entry>> = {};
const mainRatios: Record<string, Record<string, Ratio | null>> = {};
const mainRate: Record<string, number> = {};
const sdk: Record<string, Record<string, Entry>> = {};
const env: Record<string, ReturnType<typeof environment>> = {};
let total = 0;
let totalFailed = 0;
const count = (runs: Run[]) => { total += runs.reduce((n, r) => n + r.requests, 0); totalFailed += runs.reduce((n, r) => n + r.failed, 0); };
for (const sc of SCEN) {
  const m = loadSet(`main-${sc}`);
  if (m.runs.length > 0) {
    main[sc] = summarize(m.runs);
    mainRatios[sc] = ratios(m.runs, (r) => r.cpuMsPerReq);
    mainRate[sc] = m.config?.MIX[0]?.rate ?? NaN;
    env[`main-${sc}`] = environment(m.runs, m.config);
    count(m.runs);
  }
  const s = loadSet(`sdk-${sc}`);
  if (s.runs.length > 0) { sdk[sc] = summarize(s.runs); count(s.runs); }
}
const sets: Record<string, { config: Config | null; summary: Record<string, Entry>; ratios: Record<string, Ratio | null> }> = {};
for (const name of ['prodlike', 'lowmem', 'inflight']) {
  const s = loadSet(name);
  if (s.runs.length === 0) continue;
  sets[name] = { config: s.config, summary: summarize(s.runs), ratios: ratios(s.runs, (r) => r.cpuUtilization) };
  env[name] = environment(s.runs, s.config);
  count(s.runs);
}

interface Cap { lang: string; k: number; steps: { k: number; pass: boolean; cpuUtilization: number; rssMb: number; loadgenBusy: number }[] }
const capFile = join(dir, 'capacity', 'summary.json');
const capCfg = existsSync(capFile) ? readJson<{ config: { MIX: { rate: number }[]; SLO_P99_MS: number }; results: Cap[] }>(capFile) : null;
const mixRps = capCfg ? capCfg.config.MIX.reduce((a, b) => a + b.rate, 0) : NaN;
const capacity = Object.fromEntries((capCfg?.results ?? []).map((r) => [r.lang, {
  k: r.k, mixReqPerSec: r.k * mixRps,
  cpuAtCapacity: r.steps.find((s) => s.k === r.k)?.cpuUtilization ?? NaN,
  loadgenBusyMax: Math.max(...r.steps.map((s) => s.loadgenBusy)),
}]));

writeFileSync(join(dir, 'fair-summary.json'), JSON.stringify({
  totals: { requests: total, failed: totalFailed }, mainRate, main, mainRatios, sdk,
  prodlike: sets.prodlike ?? null, lowmem: sets.lowmem ?? null, inflight: sets.inflight ?? null, capacity, environment: env,
}, null, 2));

// ---- markdown
const f = (s: Stat | number | undefined, d = 1) => {
  if (s === undefined) return '–';
  if (typeof s === 'number') return Number.isFinite(s) ? s.toFixed(d) : '–';
  if (!Number.isFinite(s.median)) return '–';
  return s.n > 1 ? `${s.median.toFixed(d)} (${s.min.toFixed(d)}–${s.max.toFixed(d)})` : s.median.toFixed(d);
};
const fr = (r: Ratio | null | undefined) => (r ? `${r.gm.toFixed(2)}× [${r.lo.toFixed(2)}–${r.hi.toFixed(2)}]` : '–');
const row = (label: string, cells: string[]) => `| ${label} | ${cells.join(' | ')} |`;
const head = `| | ${LANGS.map((l) => NAMES[l]).join(' | ')} |\n|---|${LANGS.map(() => '---:').join('|')}|`;
const pairHead = `| | ${PAIRS.map(([a, b]) => `${NAMES[a]} / ${NAMES[b]}`).join(' | ')} |\n|---|${PAIRS.map(() => '---:').join('|')}|`;
const pairRow = (label: string, rs: Record<string, Ratio | null>) => row(label, PAIRS.map(([a, b]) => fr(rs[`${a}/${b}`])));
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

const md: string[] = ['# Fair comparison (results/fair)', '',
  'Medians across repeats, (min–max) in brackets. Ratios are geometric means of per-repeat ratios with a 95% bootstrap interval in square brackets.',
  `${total.toLocaleString('en-US')} measured requests in total, ${totalFailed} failed.`, ''];

if (Object.keys(main).length > 0) {
  md.push(`## Same fixed load, local dependencies (${SCEN.filter((s) => main[s]).map((s) => `${mainRate[s]} ${s}`).join(' / ')} req/s)`, '', head);
  for (const sc of SCEN.filter((s) => main[s])) {
    const g = (k: string, d: number) => LANGS.map((l) => f(main[sc][l]?.[k], d));
    md.push(row(`${sc}: CPU ms/req`, g('cpuMsPerReq', 3)), row(`${sc}: CPU used`, LANGS.map((l) => f(main[sc][l]?.cpuUtilization, 2))),
      row(`${sc}: p50 ms`, g(`${sc}.p50ms`, 1)), row(`${sc}: p99 ms`, g(`${sc}.p99ms`, 1)),
      row(`${sc}: typical RSS MB`, g('typicalRssMb', 0)), row(`${sc}: peak RSS MB`, g('peakRssMb', 0)),
      row(`${sc}: container peak MB`, g('cgroupPeakMb', 0)), row(`${sc}: failed`, g('failed', 0)));
  }
  md.push('', '### CPU per request, paired ratios', '', pairHead);
  for (const sc of SCEN.filter((s) => main[s])) md.push(pairRow(sc, mainRatios[sc]));
}
if (Object.keys(sdk).length > 0) {
  md.push('', '## Cost of the AWS SDK default upload integrity (SHA-256 payload hash + CRC32)', '',
    'CPU ms/req with the SDK defaults, and the change against the unsigned upload used everywhere else (ratio of medians). Bun\'s S3 client has no such option.', '',
    `| | ${['ts', 'go', 'rust'].map((l) => NAMES[l]).join(' | ')} |\n|---|---:|---:|---:|`);
  for (const sc of SCEN.filter((s) => sdk[s])) {
    md.push(row(`${sc}: CPU ms/req`, ['ts', 'go', 'rust'].map((l) => f(sdk[sc][l]?.cpuMsPerReq, 3))));
    md.push(row(`${sc}: vs unsigned`, ['ts', 'go', 'rust'].map((l) => {
      const a = sdk[sc][l]?.cpuMsPerReq;
      const b = main[sc]?.[l]?.cpuMsPerReq;
      return a !== undefined && b !== undefined && typeof a !== 'number' && typeof b !== 'number' ? `${a.median >= b.median ? '+' : ''}${((a.median / b.median - 1) * 100).toFixed(1)}%` : '–';
    })));
  }
}
const prodTable = (name: string, title: string) => {
  const s = sets[name];
  if (!s) return;
  const classes = [...new Set(Object.values(s.summary).flatMap((e) => Object.keys(e).filter((k) => k.endsWith('.p50ms')).map((k) => k.slice(0, -6))))];
  md.push('', `## ${title}`, '', head,
    row('CPU used', LANGS.map((l) => f(s.summary[l]?.cpuUtilization, 2))),
    row('typical RSS MB', LANGS.map((l) => f(s.summary[l]?.typicalRssMb, 0))),
    row('peak RSS MB', LANGS.map((l) => f(s.summary[l]?.peakRssMb, 0))),
    row('container peak MB', LANGS.map((l) => f(s.summary[l]?.cgroupPeakMb, 0))));
  for (const c of classes) {
    md.push(row(`${c} p50 ms`, LANGS.map((l) => f(s.summary[l]?.[`${c}.p50ms`], 0))), row(`${c} p99 ms`, LANGS.map((l) => f(s.summary[l]?.[`${c}.p99ms`], 0))));
  }
  md.push(row('failed requests', LANGS.map((l) => f(s.summary[l]?.failed, 0))),
    row('requests not sent in time', LANGS.map((l) => f(s.summary[l]?.dropped, 0))),
    row('runs ending in OOM kill / exit', LANGS.map((l) => `${f(s.summary[l]?.oomKilled, 0)} of ${f(s.summary[l]?.runs, 0)}`)));
  md.push('', '', pairHead, pairRow('CPU used, paired ratio', s.ratios));
};
const mixText = (c: Config | null) => (c ? `${c.MIX.map((m) => `${m.rate} ${m.payload}`).join(' + ')} req/s${c.BURSTS.map((b) => `, plus ${b.seconds} s of ${b.rate} ${b.payload}/s every ${b.every} s`).join('')}; ${c.DURATION} s` : '');
prodTable('prodlike', `Production-like (S3 40±20 ms, PG 2±1 ms, Redis 1 ms; ${mixText(sets.prodlike?.config ?? null)}; 2 GB)`);
prodTable('lowmem', `Production-like with a 512 MB memory limit (${mixText(sets.lowmem?.config ?? null)})`);
prodTable('inflight', `Large emails with S3 held for 2 s (${mixText(sets.inflight?.config ?? null)})`);
if (capCfg) {
  md.push('', `## Sustainable capacity per task (p99 <= ${capCfg.config.SLO_P99_MS} ms, no failures, production-like deps)`, '', head,
    row('load factor k', LANGS.map((l) => f(capacity[l]?.k, 2))),
    row('req/s of the mix', LANGS.map((l) => f(capacity[l]?.mixReqPerSec, 0))),
    row('server CPU at that load', LANGS.map((l) => (capacity[l] ? pct(capacity[l].cpuAtCapacity) : '–'))),
    row('load generator core, busiest step', LANGS.map((l) => (capacity[l] ? pct(capacity[l].loadgenBusyMax) : '–'))),
    row('tasks for the same traffic (Node = 1.00)', LANGS.map((l) => f((capacity.ts?.k ?? NaN) / (capacity[l]?.k ?? NaN), 2))));
}
md.push('', '## Environment check', '', 'Busiest the load generator core and the dependency cores got in any run, and the most CPU time the hypervisor took from the server core.', '',
  '| set | load generator core | dependency cores | steal on server core |', '|---|---:|---:|---:|');
for (const [name, e] of Object.entries(env)) if (e) md.push(`| ${name} | ${pct(e.loadgenBusyMax)} | ${pct(e.depsBusyMax)} | ${(e.serverStealMax * 100).toFixed(1)}% |`);
writeFileSync(join(dir, 'FAIR.md'), md.join('\n') + '\n');
console.log(md.join('\n'));
