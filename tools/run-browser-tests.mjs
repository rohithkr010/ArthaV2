// CI: serves the app on localhost, opens tests/index.html in headless Chromium (Playwright) and fails unless every test passes.
// The suite itself loads every module and runs the real app (index.html + boot.js + app.js) through every page, so a broken import fails here.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(root, p)); if (!file.startsWith(root + sep) && file !== root) { res.writeHead(403).end(); return; }
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(await readFile(file));
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;

const browser = await chromium.launch();
let code = 1;
try {
  const page = await browser.newPage();
  const problems = []; page.on('pageerror', (e) => problems.push('page error: ' + e.message)); page.on('requestfailed', (r) => problems.push('request failed: ' + r.url()));
  await page.goto(`${base}/tests/index.html`);
  await page.waitForFunction(() => window.__results, null, { timeout: 5 * 60 * 1000 });
  const res = await page.evaluate(() => window.__results);
  console.log(`${res.pass} / ${res.total} tests passed`);
  for (const f of res.failed) console.error(`FAILED: ${f.name}\n${f.error}\n`);
  for (const p of problems) console.error(p);
  code = res.failed.length === 0 && res.total > 80 ? 0 : 1;
  if (res.total <= 80) console.error('Too few tests ran; the suite did not load completely.');
} finally { await browser.close(); server.close(); }
process.exit(code);
