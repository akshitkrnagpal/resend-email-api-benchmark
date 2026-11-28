// Checks that every server does the same work for an S3 upload. Starts a tiny HTTP server that
// records the headers of each PutObject, points each server image at it and sends one email.
// With S3_INTEGRITY=off all four must send an unsigned payload and no checksum. With =sdk the
// three AWS SDK servers must hash the payload (SHA-256); whether they also add a CRC32 differs by
// SDK over plain HTTP and is only printed. Bun's client has no such option.
//
// Usage: node s3check.ts   (needs the compose services and the four images; Linux host)
import http from 'node:http';
import { sh, sleep, NETWORK } from './lib.ts';

const LANGS = ['ts', 'ts-bun', 'go', 'rust'];
const seen: Record<string, string>[] = [];
const capture = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.method === 'PUT') seen.push(Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])));
    res.writeHead(200, { etag: '"x"' }).end();
  });
});
await new Promise<void>((r) => capture.listen(19555, '0.0.0.0', r));

let bad = 0;
for (const mode of ['off', 'sdk']) {
  for (const lang of LANGS) {
    seen.length = 0;
    sh(['rm', '-f', 'mb-s3check'], true);
    sh(['run', '-d', '--name', 'mb-s3check', '--network', NETWORK, '--add-host', 'host.docker.internal:host-gateway',
      '-p', '127.0.0.1:18091:8080', '-e', `S3_INTEGRITY=${mode}`, '-e', 'REDIS_URL=redis://redis:6379',
      '-e', 'DATABASE_URL=postgres://bench:bench@postgres:5432/bench', '-e', 'S3_ENDPOINT=http://host.docker.internal:19555',
      `mailbench-${lang}`]);
    let status = 0;
    for (let i = 0; i < 100 && status !== 200; i++) {
      await sleep(100);
      try {
        const r = await fetch('http://127.0.0.1:18091/emails', {
          method: 'POST', headers: { authorization: 'Bearer re_bench_key', 'content-type': 'application/json' },
          body: JSON.stringify({ from: 'a@b.co', to: 'c@d.co', subject: 's', text: 't' }),
        });
        status = r.status;
      } catch {
        // not up yet
      }
    }
    sh(['rm', '-f', 'mb-s3check'], true);
    const h = seen[0] ?? {};
    const sha = h['x-amz-content-sha256'] ?? '(none)';
    const unsigned = sha === 'UNSIGNED-PAYLOAD';
    const checksum = Object.keys(h).filter((k) => k.startsWith('x-amz-checksum') || k === 'x-amz-sdk-checksum-algorithm' || k === 'content-md5');
    const wantUnsigned = mode === 'off' || lang === 'ts-bun';
    const ok = status === 200 && unsigned === wantUnsigned && (!wantUnsigned || checksum.length === 0);
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  S3_INTEGRITY=${mode} ${lang.padEnd(7)} status ${status}  payload ${unsigned ? 'unsigned' : 'SHA-256'}  checksum ${checksum.join(',') || 'none'}`);
  }
}
capture.close();
process.exit(bad === 0 ? 0 : 1);
