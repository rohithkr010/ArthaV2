// A small, dependency-free writer for real .xlsx files (OOXML in a ZIP): native numbers and dates, formulas with cached values,
// frozen headers, auto-filters, column widths, number formats, fills, borders and conditional formatting.
const enc = new TextEncoder();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''); // control chars are illegal in XML

// ---------- ZIP (store, no compression) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zip(files) { // files: [{name, data: string|Uint8Array}]
  const parts = [], central = []; let offset = 0;
  const now = new Date(), dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, p) => a + p.length, 0);
  const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------- helpers ----------
export const colLetter = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const EPOCH = Date.UTC(1899, 11, 30);
export const excelDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000); };
const argb = (hex) => 'FF' + hex.replace('#', '').toUpperCase();

class Styles {
  constructor() { this.fonts = ['<font><sz val="11"/><name val="Calibri"/></font>']; this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']; this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>']; this.numFmts = []; this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']; this.cache = new Map(); this.dxfs = []; }
  idx(list, xml) { let i = list.indexOf(xml); if (i < 0) { list.push(xml); i = list.length - 1; } return i; }
  get(st = {}) {
    const key = JSON.stringify(st); if (this.cache.has(key)) return this.cache.get(key);
    const font = (st.bold || st.size || st.color || st.italic) ? this.idx(this.fonts, `<font>${st.bold ? '<b/>' : ''}${st.italic ? '<i/>' : ''}<sz val="${st.size || 11}"/>${st.color ? `<color rgb="${argb(st.color)}"/>` : ''}<name val="Calibri"/></font>`) : 0;
    const fill = st.fill ? this.idx(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${argb(st.fill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const border = st.borderTop ? this.idx(this.borders, '<border><left/><right/><top style="thin"><color rgb="FF94A3B8"/></top><bottom/><diagonal/></border>') : 0;
    let numFmtId = 0;
    if (st.numFmt) { let i = this.numFmts.indexOf(st.numFmt); if (i < 0) { this.numFmts.push(st.numFmt); i = this.numFmts.length - 1; } numFmtId = 164 + i; }
    const align = (st.wrap || st.valign || st.halign) ? `<alignment${st.halign ? ` horizontal="${st.halign}"` : ''}${st.valign ? ` vertical="${st.valign}"` : ''}${st.wrap ? ' wrapText="1"' : ''}/>` : '';
    const xf = `<xf numFmtId="${numFmtId}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''}${align ? ' applyAlignment="1"' : ''}${st.quote ? ' quotePrefix="1"' : ''}>${align}</xf>`;
    const id = this.idx(this.xfs, xf); this.cache.set(key, id); return id;
  }
  dxf(fill, font) { return this.idx(this.dxfs, `<dxf>${font ? `<font><color rgb="${argb(font)}"/></font>` : ''}<fill><patternFill><bgColor rgb="${argb(fill)}"/></patternFill></fill></dxf>`); }
  xml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + (this.numFmts.length ? `<numFmts count="${this.numFmts.length}">${this.numFmts.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts>` : '')
      + `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts><fills count="${this.fills.length}">${this.fills.join('')}</fills><borders count="${this.borders.length}">${this.borders.join('')}</borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`
      + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="${this.dxfs.length}">${this.dxfs.join('')}</dxfs></styleSheet>`;
  }
}

export class Sheet {
  constructor(wb, name) { this.wb = wb; this.name = name; this.cells = new Map(); this.widths = {}; this.freeze = 0; this.filter = null; this.cf = []; this.validations = []; }
  cell(r, c) { const k = r * 16384 + c; let x = this.cells.get(k); if (!x) { x = { r, c, st: {} }; this.cells.set(k, x); } return x; }
  /** Sets a value. Strings are always written as TEXT cells; text that looks like a formula is additionally quote-prefixed. */
  set(r, c, v, st) {
    const x = this.cell(r, c); delete x.f; delete x.v; delete x.s;
    if (v == null || v === '') { x.v = undefined; } else if (typeof v === 'number') { x.v = v; } else { const t = clean(v); x.s = t; if (/^[=+\-@\t\r]/.test(t)) x.st.quote = true; }
    if (st) Object.assign(x.st, st); return x;
  }
  formula(r, c, f, cached, st) { const x = this.cell(r, c); x.f = f; x.v = cached; delete x.s; if (st) Object.assign(x.st, st); return x; }
  style(r1, c1, r2, c2, st) { for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) Object.assign(this.cell(r, c).st, st); }
  width(c, w) { this.widths[c] = w; }
  xml(styles) {
    const cells = [...this.cells.values()].sort((a, b) => a.r - b.r || a.c - b.c);
    const rows = new Map(); for (const x of cells) (rows.get(x.r) ?? rows.set(x.r, []).get(x.r)).push(x);
    let maxR = 1, maxC = 1;
    const data = [...rows].map(([r, cs]) => `<row r="${r}">` + cs.map((x) => {
      maxR = Math.max(maxR, x.r); maxC = Math.max(maxC, x.c);
      const ref = colLetter(x.c) + x.r, sid = styles.get(x.st), sa = sid ? ` s="${sid}"` : '';
      if (x.f !== undefined) return `<c r="${ref}"${sa}><f>${esc(x.f)}</f>${x.v === undefined ? '' : `<v>${x.v}</v>`}</c>`;
      if (x.s !== undefined) return `<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${esc(x.s)}</t></is></c>`;
      if (x.v !== undefined) return `<c r="${ref}"${sa}><v>${x.v}</v></c>`;
      return `<c r="${ref}"${sa}/>`;
    }).join('') + '</row>').join('');
    const cols = Object.keys(this.widths).length ? `<cols>${Object.entries(this.widths).map(([c, w]) => `<col min="${c}" max="${c}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
    const view = this.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${this.freeze}" topLeftCell="A${this.freeze + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${this.freeze + 1}" sqref="A${this.freeze + 1}"/></sheetView></sheetViews>` : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
    let prio = 1;
    const cf = this.cf.map((x) => `<conditionalFormatting sqref="${x.sqref}"><cfRule type="${x.type}" dxfId="${x.dxf}" priority="${prio++}"${x.operator ? ` operator="${x.operator}"` : ''}${x.text ? ` text="${esc(x.text)}"` : ''}><formula>${esc(x.formula)}</formula></cfRule></conditionalFormatting>`).join('');
    // data validation (dropdowns): { sqref, formula, style?: 'stop'|'warning', title, error, prompt }. Element order matters: it comes after conditional formatting.
    const dv = this.validations.length ? `<dataValidations count="${this.validations.length}">${this.validations.map((v) => `<dataValidation type="list"${v.style && v.style !== 'stop' ? ` errorStyle="${v.style}"` : ''} allowBlank="1" showInputMessage="${v.prompt ? 1 : 0}" showErrorMessage="1"${v.title ? ` errorTitle="${esc(String(v.title).slice(0, 32))}"` : ''}${v.error ? ` error="${esc(String(v.error).slice(0, 255))}"` : ''}${v.prompt ? ` promptTitle="${esc(String(v.title || '').slice(0, 32))}" prompt="${esc(String(v.prompt).slice(0, 255))}"` : ''} sqref="${v.sqref}"><formula1>${esc(v.formula)}</formula1></dataValidation>`).join('')}</dataValidations>` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${view}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${data}</sheetData>${this.filter ? `<autoFilter ref="${this.filter}"/>` : ''}${cf}${dv}</worksheet>`;
  }
}

export class Workbook {
  constructor() { this.sheets = []; this.styles = new Styles(); }
  add(name) { const s = new Sheet(this, name); this.sheets.push(s); return s; }
  dxf(fill, font) { return this.styles.dxf(fill, font); }
  save() {
    const sheetXml = this.sheets.map((s) => s.xml(this.styles)); // builds styles first
    const files = [
      { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${this.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
      { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
      { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Artha financial report</dc:title><dc:creator>Artha</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:created></cp:coreProperties>` },
      { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${this.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${this.sheets.some((s) => s.filter) ? `<definedNames>${this.sheets.map((s, i) => s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(s.name.replace(/'/g, "''"))}'!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>` : '').join('')}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${this.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${this.sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      { name: 'xl/styles.xml', data: this.styles.xml() },
      ...sheetXml.map((x, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: x })),
    ];
    return zip(files);
  }
}
