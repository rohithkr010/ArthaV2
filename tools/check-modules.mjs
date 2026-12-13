// CI / local check:  node tools/check-modules.mjs
// Fails (exit 1) on any missing file, wrong-case path, missing named/default export, or app module missing from the service worker's offline list.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditModules } from './module-audit.js';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const files = {};
const walk = (dir) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '.git') walk(p); } else if (name.endsWith('.js') || name.endsWith('.mjs')) files[relative(root, p).split(sep).join('/')] = readFileSync(p, 'utf8'); } };
walk(join(root, 'js'));
const appFiles = { ...files }; for (const f of Object.keys(appFiles)) if (!f.startsWith('js/')) delete appFiles[f];
const { problems, cycles, unreachable, modules, imports } = auditModules(appFiles);

const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const cached = new Set([...sw.matchAll(/'\.\/([^']+\.js)'/g)].map((m) => m[1]));
const notCached = Object.keys(appFiles).filter((f) => !cached.has(f));
const cachedMissing = [...cached].filter((f) => !appFiles[f]);

let failed = false; const bad = (msg) => { failed = true; console.error('ERROR ' + msg); };
for (const p of problems) bad(`${p.file}:${p.line} ${p.message}`);
for (const f of notCached) bad(`${f} is not in the service worker SHELL list (it would be missing offline / from the versioned cache)`);
for (const f of cachedMissing) bad(`sw.js lists ${f} but the file does not exist (the service worker install would fail)`);
for (const f of unreachable) console.warn(`warning: ${f} is not imported by anything reachable from js/app.js`);
for (const c of cycles) console.warn('warning: import cycle ' + c.join(' -> '));
if (!/const VERSION = 'artha-v\d+'/.test(sw)) bad('sw.js has no "const VERSION = \'artha-vN\'" line');
console.log(`${modules} modules, ${imports} imports checked, ${problems.length} problems, ${cycles.length} cycles.`);
process.exit(failed ? 1 : 0);
