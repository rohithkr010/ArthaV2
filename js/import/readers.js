// File readers for the transaction import: CSV and Excel (.xlsx). No libraries: xlsx is a ZIP of XML files.
const dec = new TextDecoder();

// ---------------------------------------------------------------- CSV
export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}

// ---------------------------------------------------------------- XLSX
async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** Returns { name: Uint8Array } for every file in a ZIP (stored or deflated). */
export async function unzip(buf) {
  const b = new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1; for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not a valid .xlsx file (it is not a ZIP archive).');
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true); const files = {};
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('The .xlsx file is damaged.');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nl)); p += 46 + nl + el + cl;
    const lnl = dv.getUint16(off + 26, true), lel = dv.getUint16(off + 28, true), data = b.subarray(off + 30 + lnl + lel, off + 30 + lnl + lel + csize);
    if (!/\.(xml|rels)$/.test(name)) continue;
    files[name] = method === 0 ? data : method === 8 ? await inflateRaw(data) : (() => { throw new Error('Unsupported compression in the .xlsx file.'); })();
  }
  return files;
}
const xml = (u8) => { const d = new DOMParser().parseFromString(dec.decode(u8), 'application/xml'); if (d.querySelector('parsererror')) throw new Error('The .xlsx file contains unreadable XML.'); return d; };
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const DATE_BUILTIN = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const isDateFormat = (code) => /[dmyhs]/i.test(code.replace(/\[[^\]]*\]|"[^"]*"|\\./g, ''));
const serialToIso = (n) => { const dt = new Date(Math.round((n - 25569) * 86400000)); return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`; };

/** Reads the first (or named) worksheet into an array of rows of strings. Date-formatted cells come back as yyyy-MM-dd. */
export async function readXlsx(buf, sheetName) {
  const f = await unzip(buf);
  if (!f['xl/workbook.xml']) throw new Error('This does not look like an Excel workbook.');
  const wb = xml(f['xl/workbook.xml']), rels = f['xl/_rels/workbook.xml.rels'] ? xml(f['xl/_rels/workbook.xml.rels']) : null;
  const sheets = [...wb.querySelectorAll('sheet')].map((s) => ({ name: s.getAttribute('name'), rid: s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') }));
  const pick = sheets.find((s) => s.name === sheetName) || sheets[0]; if (!pick) throw new Error('The workbook has no worksheets.');
  let target = rels ? [...rels.querySelectorAll('Relationship')].find((r) => r.getAttribute('Id') === pick.rid)?.getAttribute('Target') : null;
  target = target ? (target.startsWith('/') ? target.slice(1) : 'xl/' + target) : 'xl/worksheets/sheet1.xml';
  if (!f[target]) throw new Error('Could not find the worksheet data.');
  const shared = f['xl/sharedStrings.xml'] ? [...xml(f['xl/sharedStrings.xml']).querySelectorAll('si')].map((si) => [...si.querySelectorAll('t')].map((t) => t.textContent).join('')) : [];
  const dateXf = new Set();
  if (f['xl/styles.xml']) {
    const st = xml(f['xl/styles.xml']), custom = new Map([...st.querySelectorAll('numFmts > numFmt')].map((n) => [Number(n.getAttribute('numFmtId')), n.getAttribute('formatCode')]));
    [...st.querySelectorAll('cellXfs > xf')].forEach((x, i) => { const id = Number(x.getAttribute('numFmtId') || 0); if (DATE_BUILTIN.has(id) || (custom.has(id) && isDateFormat(custom.get(id)))) dateXf.add(i); });
  }
  const rows = [];
  for (const rowEl of xml(f[target]).querySelectorAll('sheetData > row')) {
    const r = Number(rowEl.getAttribute('r')) - 1, out = [];
    for (const c of rowEl.querySelectorAll('c')) {
      const idx = colIndex(c.getAttribute('r') || 'A1'), t = c.getAttribute('t'), v = c.querySelector('v')?.textContent ?? '';
      let val = '';
      if (t === 's') val = shared[Number(v)] ?? ''; else if (t === 'inlineStr') val = [...c.querySelectorAll('is t')].map((x) => x.textContent).join('');
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE'; else if (t === 'str' || t === 'e') val = v;
      else if (v !== '') val = dateXf.has(Number(c.getAttribute('s') || 0)) ? serialToIso(Number(v)) : v;
      out[idx] = val;
    }
    for (let i = 0; i < out.length; i++) out[i] ??= '';
    while (rows.length < r) rows.push([]); rows[r] = out;
  }
  const clean = rows.map((r) => (r || []).map((x) => String(x ?? '').trim())).filter((r) => r.some((x) => x !== ''));
  return { rows: clean, sheets: sheets.map((s) => s.name) };
}
