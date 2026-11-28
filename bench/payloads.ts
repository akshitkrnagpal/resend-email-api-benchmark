// Generates deterministic benchmark payloads into bench/payloads/.
//   small.json  typical transactional email (2 KB, HTML only, so HTML->text runs)
//   large.json  newsletter HTML (~60 KB) + a 150 KB attachment sent as a serialized Node
//               Buffer and a 100 KB base64 attachment wrapped at 76 columns (732 KB body)
//   batch.json  50 small emails for POST /emails/batch
// and, for the load generator, pools of varied request bodies (JSON arrays of body strings) that
// it sends round-robin, so no server is measured on one repeated request:
//   small.pool.json  64 transactional emails, 2.0-2.8 KB: different recipients and lengths, a
//                    quarter with their own `text` (no HTML->text), a fifth with cc and reply_to
//   large.pool.json  16 newsletters, 366-889 KB (707 KB on average): 30-90 KB of HTML, and either
//                    a 75-225 KB serialized-Buffer attachment plus a base64 one (12 of 16) or two
//                    base64 attachments (4 of 16)
//   batch.pool.json  16 batches of 10-100 small emails (50 on average, 117 KB)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), 'payloads');
mkdirSync(outDir, { recursive: true });

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomBytes(n: number, seed: number): Buffer {
  const rnd = mulberry32(seed);
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = Math.floor(rnd() * 256);
  return b;
}

function transactionalHtml(name: string, code: string, extra = 0): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Confirm your account</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f6f9fc; }
    .container { max-width: 560px; margin: 0 auto; padding: 32px; background: #ffffff; }
    .button { background: #000; color: #fff; padding: 12px 20px; border-radius: 6px; text-decoration: none; }
    .muted { color: #8898aa; font-size: 12px; }
  </style>
</head>
<body>
  <div style="display:none" data-skip-in-text="true">Your Acme verification code is ${code} &mdash; preview text</div>
  <table class="container" role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td>
      <img src="https://cdn.acme.dev/logo.png" alt="Acme" width="96" height="32">
      <h1>Welcome to Acme, ${name}!</h1>
      <p>Thanks for signing up. Please confirm your email address to finish creating your account.
         Your verification code is <strong>${code}</strong>.</p>
      <p><a class="button" href="https://acme.dev/verify?code=${code}&amp;utm_source=email">Confirm email address</a></p>
      <p>Or copy and paste this link into your browser:<br>
         https://acme.dev/verify?code=${code}</p>
      <ul>
        <li>Invite your team &amp; collaborators</li>
        <li>Connect your domain</li>
        <li>Send your first email in &lt;5 minutes</li>
      </ul>
${Array.from({ length: extra }, (_, k) => `      <p>Tip ${k + 1}: you can verify a domain, create an API key and send a test email from the dashboard.
         Need help? Reply to this message or read the docs at https://acme.dev/docs/getting-started#step-${k + 1}.</p>
`).join('')}      <hr>
      <p class="muted">If you didn&#39;t create an account, you can safely ignore this email.<br>
         &copy; 2026 Acme Inc. &middot; 2261 Market Street #5039, San Francisco, CA 94114</p>
    </td></tr>
  </table>
  <!-- tracking pixel -->
  <img src="https://t.acme.dev/open/${code}.gif" width="1" height="1" alt="">
</body>
</html>`;
}

function smallEmail(i: number): Record<string, unknown> {
  const code = String(100000 + ((i * 7919) % 900000));
  return {
    from: 'Acme <onboarding@acme.dev>',
    to: [`user${i}@example.com`],
    subject: `Confirm your Acme account (${code})`,
    html: transactionalHtml(`User ${i}`, code),
    tags: [
      { name: 'category', value: 'confirm_email' },
      { name: 'env', value: 'production' },
    ],
  };
}

function newsletterHtml(sections = 60, seed = 42): string {
  const rnd = mulberry32(seed);
  const words = ['email', 'deliverability', 'domain', 'DKIM', 'SPF', 'API', 'webhook', 'broadcast',
    'audience', 'template', 'React', 'latency', 'inbox', 'open-rate', 'bounce', 'Go', 'Node'];
  const sentence = () => {
    const n = 8 + Math.floor(rnd() * 14);
    const w: string[] = [];
    for (let i = 0; i < n; i++) w.push(words[Math.floor(rnd() * words.length)]);
    return w.join(' ') + '.';
  };
  const parts: string[] = ['<html><head><title>Weekly</title><style>p{margin:0 0 12px}</style></head><body>'];
  parts.push('<div data-skip-in-text="true"><div>preheader</div> hidden &amp; nested</div>');
  for (let s = 0; s < sections; s++) {
    parts.push(`<h2>Section ${s + 1}: ${sentence()}</h2>`);
    parts.push(`<p>${sentence()} ${sentence()} <a href="https://acme.dev/blog/${s}">Read more &rarr;</a></p>`);
    parts.push(`<table><tr><td>${sentence()}</td><td><b>${sentence()}</b></td></tr></table>`);
    parts.push(`<ul><li>${sentence()}</li><li>${sentence()} &amp; ${sentence()}</li></ul>`);
  }
  parts.push('<p>Unsubscribe &#183; Preferences &#x2014; caf&eacute; &#127881;</p></body></html>');
  return parts.join('\n');
}

const report = randomBytes(150 * 1024, 7);
const logo = randomBytes(100 * 1024, 11);
const logoB64 = (logo.toString('base64').match(/.{1,76}/g) ?? []).join('\n');

const large = {
  from: 'Acme Weekly <newsletter@acme.dev>',
  to: ['reader@example.com'],
  cc: ['archive@acme.dev'],
  subject: 'This week at Acme',
  html: newsletterHtml(),
  attachments: [
    // What the Node SDK sends for a Buffer: JSON.stringify(buffer).
    { filename: 'report.pdf', content: JSON.parse(JSON.stringify(report)) },
    { filename: 'logo.png', content: logoB64 },
  ],
  tags: [{ name: 'category', value: 'newsletter' }],
};

const batch = Array.from({ length: 50 }, (_, i) => smallEmail(i));

const write = (name: string, v: unknown) => {
  const s = JSON.stringify(v);
  writeFileSync(join(outDir, name), s);
  console.log(`${name}: ${(Buffer.byteLength(s) / 1024).toFixed(1)} KB`);
};
write('small.json', smallEmail(1));
write('large.json', large);
write('batch.json', batch);

// ---- pools for the load generator

function smallVariant(i: number): Record<string, unknown> {
  const e = smallEmail(1000 + i);
  const code = String(100000 + (((1000 + i) * 7919) % 900000));
  e.html = transactionalHtml(`User ${1000 + i}`, code, i % 4);
  if (i % 4 === 3) e.text = `Welcome to Acme, User ${1000 + i}! Your verification code is ${code}.`;
  if (i % 5 === 2) {
    e.cc = ['billing@example.com'];
    e.reply_to = 'Acme Support <support@acme.dev>';
  }
  return e;
}

const wrap76 = (b: Buffer) => (b.toString('base64').match(/.{1,76}/g) ?? []).join('\n');

function largeVariant(i: number): Record<string, unknown> {
  const kb = 1024;
  const html = newsletterHtml(30 + ((i * 37) % 61), 100 + i);
  const attachments = i % 4 === 3
    // No number array: both attachments are base64 strings, as most HTTP clients send them.
    ? [
      { filename: 'report.pdf', content: wrap76(randomBytes((300 + ((i * 53) % 200)) * kb, 200 + i)) },
      { filename: 'logo.png', content: randomBytes((50 + ((i * 29) % 100)) * kb, 300 + i).toString('base64') },
    ]
    : [
      { filename: 'report.pdf', content: JSON.parse(JSON.stringify(randomBytes((75 + ((i * 41) % 151)) * kb, 200 + i))) as unknown },
      { filename: 'logo.png', content: wrap76(randomBytes((50 + ((i * 29) % 100)) * kb, 300 + i)) },
    ];
  return {
    from: 'Acme Weekly <newsletter@acme.dev>',
    to: [`reader${i}@example.com`],
    cc: ['archive@acme.dev'],
    subject: `This week at Acme #${i}`,
    html,
    attachments,
    tags: [{ name: 'category', value: 'newsletter' }],
  };
}

const BATCH_SIZES = [50, 10, 100, 25, 75, 40, 60, 30, 70, 20, 80, 45, 55, 35, 65, 40];
function batchVariant(i: number): Record<string, unknown>[] {
  return Array.from({ length: BATCH_SIZES[i] }, (_, k) => smallVariant(i * 7 + k));
}

const writePool = (name: string, items: unknown[]) => {
  const bodies = items.map((v) => JSON.stringify(v));
  writeFileSync(join(outDir, name), JSON.stringify(bodies));
  const sizes = bodies.map((b) => Buffer.byteLength(b) / 1024);
  const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
  console.log(`${name}: ${bodies.length} bodies, ${Math.min(...sizes).toFixed(1)}-${Math.max(...sizes).toFixed(1)} KB (mean ${mean.toFixed(1)} KB)`);
};
writePool('small.pool.json', Array.from({ length: 64 }, (_, i) => smallVariant(i)));
writePool('large.pool.json', Array.from({ length: 16 }, (_, i) => largeVariant(i)));
writePool('batch.pool.json', Array.from({ length: 16 }, (_, i) => batchVariant(i)));
