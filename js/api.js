// The UI talks to this module exactly as it did to a server, but every call is answered on the device (see local/app.js).
// 401 -> sign in, 423 -> locked, both routed to the shell.
import { handle, reportFor } from './local/app.js';
import { ApiException } from './core/errors.js';

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  get handled() { return this.code === 'locked' || this.code === 'auth_required'; }
}
const handlers = { locked: () => {}, auth: () => {} };
export const onSession = (h) => Object.assign(handlers, h);

export async function api(method, path, body) {
  try { const res = await handle(method, path, body); if (method !== 'GET' && typeof dispatchEvent === 'function') dispatchEvent(new Event('artha-data-changed')); return res; }
  catch (x) {
    const e = new ApiError(x.status ?? 500, x.code ?? 'error', x.message || 'Request failed');
    if (!(x instanceof ApiException)) console.error(x);
    if (e.code === 'locked') handlers.locked(); else if (e.code === 'auth_required') handlers.auth();
    throw e;
  }
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);
export function qs(o) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString(); return s ? '?' + s : '';
}

export function saveBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** Generates /export/xlsx or /export/pdf on the device and hands the file to the browser. */
export async function download(path, fallbackName) {
  const [p, query = ''] = path.split('?');
  await api('GET', '/bootstrap'); // enforces the lock / sign-in (throws 423 / 401 when locked)
  let r;
  try { r = reportFor(query); } catch (x) { throw new ApiError(400, 'validation', x.message); }
  if (p === '/export/xlsx') {
    const { buildXlsx } = await import('./export/xlsx.js');
    const blob = await buildXlsx(r.report, r.snapshot, r.kind);
    saveBlob(blob, `artha-${r.kind}-${r.report.from}_to_${r.report.to}.xlsx`);
  } else if (p === '/export/pdf') {
    const { openPrintReport } = await import('./export/pdf.js');
    await openPrintReport(r.report, r.snapshot);
  } else throw new ApiError(404, 'not_found', 'Unknown export.');
}
