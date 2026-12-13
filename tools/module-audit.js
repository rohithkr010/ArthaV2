// ES-module dependency audit. Pure functions (no Node or browser APIs) so the same code runs in CI (tools/check-modules.mjs)
// and in the in-browser test suite. It checks, for every .js file of the app:
//   * every relative import/export-from/dynamic import points at a file that exists (exact case);
//   * every NAMED import has a matching export in the target, every DEFAULT import has `export default`;
//   * `export * from` chains are followed;
//   * static import cycles are reported.
// It is a lexical check (comments and strings are skipped); the real browser import in the test suite is the final authority.

/** Remove comments, keep strings and layout, so the regexes below do not match text inside comments. */
export function stripComments(src) {
  let out = '', i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      const q = c; out += c; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') { out += src[i++]; } if (q === '`' && src[i] === '$' && src[i + 1] === '{') { /* template expression: keep as is, strings inside are rare in this code base */ } out += src[i++]; }
      out += q; i++; continue;
    }
    out += c; i++;
  }
  return out;
}

const NAME = '[A-Za-z_$][\\w$]*';

/** What a module exports: { names:Set, hasDefault:boolean, stars:[specifier] } */
export function parseExports(srcRaw) {
  const src = stripComments(srcRaw), names = new Set(), stars = []; let hasDefault = false, m;
  const decl = new RegExp(`(?:^|[\\n;}])\\s*export\\s+(?:async\\s+)?(?:function\\*?|class)\\s+(${NAME})`, 'g');
  while ((m = decl.exec(src))) names.add(m[1]);
  // `export const a = 1, b = [2, 3], c = f(x);` : every declarator at bracket depth 0 is an export
  const vdecl = /(?:^|[\n;}])\s*export\s+(?:const|let|var)\s+(?![{[])/g;
  while ((m = vdecl.exec(src))) {
    let i = m.index + m[0].length, depth = 0, expectName = true, q = '';
    while (i < src.length) {
      const c = src[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; i++; continue; }
      if (c === '\'' || c === '"' || c === '`') { q = c; i++; continue; }
      if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--;
      else if (depth === 0 && c === ';') break;
      else if (depth === 0 && c === ',') { expectName = true; i++; continue; }
      else if (depth === 0 && expectName && /[A-Za-z_$]/.test(c)) { const mm = /^[A-Za-z_$][\w$]*/.exec(src.slice(i)); names.add(mm[0]); i += mm[0].length; expectName = false; continue; }
      i++;
    }
  }
  const destr = /(?:^|[\n;}])\s*export\s+(?:const|let|var)\s*[{[]([^=]*?)[}\]]\s*=/g;
  while ((m = destr.exec(src))) for (const part of m[1].split(',')) { const nm = part.split(':').pop().split('=')[0].trim(); if (nm) names.add(nm); }
  const list = /(?:^|[\n;}])\s*export\s*\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?/g;
  while ((m = list.exec(src))) for (const part of m[1].split(',')) { const p = part.trim(); if (!p) continue; const as = p.split(/\s+as\s+/); const exported = (as[1] || as[0]).trim(); if (exported === 'default') hasDefault = true; else names.add(exported); }
  if (/(?:^|[\n;}])\s*export\s+default\b/.test(src)) hasDefault = true;
  const star = /(?:^|[\n;}])\s*export\s*\*\s*(?:as\s+(\w+)\s*)?from\s*['"]([^'"]+)['"]/g;
  while ((m = star.exec(src))) { if (m[1]) names.add(m[1]); else stars.push(m[2]); }
  return { names, hasDefault, stars };
}

/** Every import of a module: [{ spec, named:[{name,line}], default:bool, namespace:bool, dynamic:bool, line }] */
export function parseImports(srcRaw) {
  const src = stripComments(srcRaw), out = []; const lineAt = (idx) => src.slice(0, idx).split('\n').length; let m;
  const stat = /(?:^|[\n;}])\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g;
  while ((m = stat.exec(src))) {
    const isExport = /export/.test(src.slice(m.index, m.index + m[0].indexOf(m[1]))); const clause = m[1];
    if (isExport) continue;                                         // re-exports are validated through parseExports + resolve
    const rec = { spec: m[2], named: [], default: false, namespace: false, dynamic: false, line: lineAt(m.index + m[0].search(/\S/)) };
    const braces = clause.match(/\{([\s\S]*)\}/); const head = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, ' ').trim();
    if (braces) for (const part of braces[1].split(',')) { const p = part.trim(); if (p) rec.named.push({ name: p.split(/\s+as\s+/)[0].trim(), line: rec.line }); }
    if (/\*\s*as\s+\w+/.test(head)) rec.namespace = true; else if (head && /^[\w$]+$/.test(head.split(/\s+/)[0])) rec.default = true;
    out.push(rec);
  }
  const side = /(?:^|[\n;}])\s*import\s*['"]([^'"]+)['"]/g; while ((m = side.exec(src))) out.push({ spec: m[1], named: [], default: false, namespace: false, dynamic: false, line: lineAt(m.index) });
  const reexp = /(?:^|[\n;}])\s*export\s*(?:\*(?:\s*as\s+\w+)?|\{([^}]*)\})\s*from\s*['"]([^'"]+)['"]/g;
  while ((m = reexp.exec(src))) out.push({ spec: m[2], named: (m[1] || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => ({ name: s.split(/\s+as\s+/)[0].trim(), line: lineAt(m.index) })), default: false, namespace: !m[1], dynamic: false, line: lineAt(m.index), reexport: true });
  const dyn = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g; while ((m = dyn.exec(src))) out.push({ spec: m[1], named: [], default: false, namespace: true, dynamic: true, line: lineAt(m.index) });
  return out;
}

/** Resolve a relative specifier against the importing file (posix paths, no leading slash). Returns null for non-relative specifiers. */
export function resolveSpec(fromFile, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  const parts = spec.startsWith('/') ? [] : fromFile.split('/').slice(0, -1);
  for (const seg of spec.split('/')) { if (seg === '' || seg === '.') continue; if (seg === '..') parts.pop(); else parts.push(seg); }
  return parts.join('/');
}

/**
 * files: { 'js/app.js': 'source', ... } (every .js file of the app, exact-case paths).
 * Returns { problems:[{file,line,message}], cycles:[[a,b,...]], modules:n, imports:n }.
 */
export function auditModules(files, { entry = 'js/app.js', extraEntries = ['js/boot.js'] } = {}) {
  const problems = [], parsed = {}; let importCount = 0;
  const names = new Set(Object.keys(files)), lower = new Map([...names].map((f) => [f.toLowerCase(), f]));
  for (const f of names) parsed[f] = { exp: parseExports(files[f]), imp: parseImports(files[f]) };
  const exportsOf = (file, seen = new Set()) => {
    if (seen.has(file)) return { names: new Set(), hasDefault: false }; seen.add(file); const e = parsed[file].exp; const all = new Set(e.names);
    for (const s of e.stars) { const t = resolveSpec(file, s); if (t && parsed[t]) for (const n of exportsOf(t, seen).names) all.add(n); }
    return { names: all, hasDefault: e.hasDefault };
  };
  const graph = {};
  for (const f of names) {
    graph[f] = [];
    for (const imp of parsed[f].imp) {
      importCount++; const target = resolveSpec(f, imp.spec); if (target === null) { problems.push({ file: f, line: imp.line, message: `bare specifier '${imp.spec}' cannot be resolved by a browser without an import map` }); continue; }
      if (!names.has(target)) {
        const near = lower.get(target.toLowerCase());
        problems.push({ file: f, line: imp.line, message: near ? `import '${imp.spec}' differs in letter case from the real file '${near}' (works on Windows, fails on GitHub Pages)` : `import '${imp.spec}' points at a file that does not exist (${target})` });
        continue;
      }
      if (!imp.dynamic) graph[f].push(target);
      if (imp.namespace) continue; const ex = exportsOf(target);
      for (const n of imp.named) if (!ex.names.has(n.name)) problems.push({ file: f, line: n.line, message: `'${n.name}' is imported from '${imp.spec}' but ${target} does not export it` });
      if (imp.default && !ex.hasDefault) problems.push({ file: f, line: imp.line, message: `default import from '${imp.spec}' but ${target} has no default export` });
    }
  }
  // static cycles (dynamic imports are lazy and excluded)
  const cycles = [], state = {}, stack = [];
  const visit = (f) => { state[f] = 1; stack.push(f); for (const t of graph[f] || []) { if (state[t] === 1) cycles.push([...stack.slice(stack.indexOf(t)), t]); else if (!state[t]) visit(t); } stack.pop(); state[f] = 2; };
  for (const f of names) if (!state[f]) visit(f);
  // files nothing reaches (a new module that was never wired in)
  const reach = new Set(), walk = (f) => { if (reach.has(f)) return; reach.add(f); for (const imp of (parsed[f]?.imp || [])) { const t = resolveSpec(f, imp.spec); if (t && parsed[t]) walk(t); } };
  if (parsed[entry]) walk(entry); for (const e of extraEntries) if (parsed[e]) walk(e); const unreachable = [...names].filter((f) => !reach.has(f) && !f.startsWith('tests/') && !f.startsWith('tools/'));
  return { problems, cycles, unreachable, modules: names.size, imports: importCount };
}
