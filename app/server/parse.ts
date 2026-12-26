// Reading and checking uploaded sheets. No database access here, so every rule can be tested on its own.
import * as XLSXns from 'xlsx';
// @ts-ignore no type file
import * as cp from 'xlsx/dist/cpexcel.full.mjs';
import fs from 'node:fs';
import { TYPES, typeById, brandKey, type TypeDef } from './types.ts';
const X: typeof XLSXns = (XLSXns as any).default ?? XLSXns;
(X as any).set_cptable?.(cp);

export type Grid = any[][];
export type SheetCfg = { sheet: string; type: string; headerRow: number; mapping: Record<string, number>; key: string };
export const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function readBook(file: string, filename: string): { name: string; grid: Grid }[] {
  const opt = { dense: true, raw: true, cellFormula: false, cellHTML: false, cellText: false }, buf = fs.readFileSync(file);
  let wb: XLSXns.WorkBook;
  if (/\.csv$/i.test(filename)) { let text: string; try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); } wb = X.read(text, { ...opt, type: 'string' }); }
  else wb = X.read(buf, { ...opt, type: 'buffer' });
  return wb.SheetNames.map(name => ({ name, grid: wb.Sheets[name]['!ref'] ? (X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: true }) as Grid) : [] }));
}
const valid = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };
const MON = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
/** Dates are always read day first (DD/MM/YYYY), as used in Qatar. Returns undefined when unreadable. */
export function parseDate(v: any): string | null | undefined {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) { const n = Number(s); return n > 20000 && n < 80000 ? new Date(Math.round((Math.floor(n) - 25569) * 864e5)).toISOString().slice(0, 10) : undefined; }
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return valid(+m[1], +m[2], +m[3]) ?? undefined;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/); if (m) return valid(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]) ?? undefined;
  m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ ,-]+(\d{4}|\d{2})/); if (m && MON.includes(m[2].toLowerCase())) return valid(+m[3] < 100 ? 2000 + +m[3] : +m[3], MON.indexOf(m[2].toLowerCase()) + 1, +m[1]) ?? undefined;
  return undefined;
}
export function parseNum(v: any): number | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const s = String(v).trim().replace(/,/g, '').replace(/^QAR\s*/i, '');
  if (s === '' || s === '-') return null;
  if (/^\(\d+(\.\d+)?\)$/.test(s)) return -Number(s.slice(1, -1));
  return /^-?\d*\.?\d+(e[+-]?\d+)?$/i.test(s) ? Number(s) : undefined;
}
export function dateFromFilename(fn: string): { date?: string; month?: string } {
  let m = fn.match(/(20\d{2})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/); if (m && valid(+m[1], +m[2], +m[3])) return { date: valid(+m[1], +m[2], +m[3])! };
  m = fn.match(/(?<!\d)(\d{1,2})[-_. ](\d{1,2})[-_. ](20\d{2}|\d{2})(?!\d)/); if (m) { const d = valid(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]); if (d) return { date: d }; }
  m = fn.match(/(20\d{2})[-_.](0[1-9]|1[0-2])(?!\d)/); if (m) return { month: `${m[1]}-${m[2]}` };
  return {};
}
/** Excel errors such as #N/A are treated as empty, so another file can supply the value. */
export const text = (raw: any): string | null => { const s = String(raw ?? '').trim(); return s === '' || /^#(N\/A|REF!|VALUE!|NAME\?|DIV\/0!|NULL!|NUM!)$/i.test(s) ? null : s; };
export const additionCols = (header: any[]) => {
  const out: { date: string; q: number; v: number | null }[] = [];
  header.forEach((h, i) => { const m = String(h ?? '').match(/^Additional qty\s+(.+)$/i); if (!m) return; const date = parseDate(m[1]); if (date) { const v = header.findIndex(x => norm(x) === norm(`Additional value ${m[1]}`)); out.push({ date, q: i, v: v < 0 ? null : v }); } });
  return out;
};
const planCol: Record<string, RegExp> = { f0: /^\w{3} \d{4} Forecast$/i, opening: /^Opening Stock/i };
export function autoMap(t: TypeDef, header: any[]): Record<string, number> {
  const H = header.map(norm), used = new Set<number>(), map: Record<string, number> = {};
  for (const f of t.fields) for (const a of f.a) { const i = H.findIndex((h, j) => h === norm(a) && !used.has(j)); if (i >= 0) { map[f.k] = i; used.add(i); break; } }
  if (t.id === 'plansheet') {
    const f = header.map((h, i) => (planCol.f0.test(String(h ?? '').trim()) ? i : -1)).filter(i => i >= 0); ['f0', 'f1', 'f2'].forEach((k, i) => { if (f[i] !== undefined) map[k] = f[i]; });
    header.forEach((h, i) => { const s = String(h ?? ''); if (/^Opening Stock/i.test(s)) map.opening = i; if (/^Additional Forecast/i.test(s)) map.additional = i; });
  }
  return map;
}
export function detect(name: string, filename: string, grid: Grid, forced?: string) {
  let best = { type: '', headerRow: -1, score: 0, mapping: {} as Record<string, number> };
  for (const t of forced ? TYPES.filter(x => x.id === forced) : TYPES) for (let r = 0; r < Math.min(15, grid.length); r++) {
    if (!grid[r] || grid[r].filter(x => x !== null && x !== '').length < 2) continue;
    const mapping = autoMap(t, grid[r]), hits = Object.keys(mapping).length, req = t.fields.filter(f => f.req), reqOk = req.filter(f => f.k in mapping).length;
    if (!forced && reqOk < req.length) continue;
    const score = hits + (t.hint.test(name) ? 4 : 0) + (t.hint.test(filename) ? 1.5 : 0) - (t.fields.length - hits) * 0.15 + (t.id === 'forecast' && additionCols(grid[r]).length ? 5 : 0) + (t.id === 'supplier' ? 5 : 0);
    if (hits && score > best.score) best = { type: t.id, headerRow: r, score, mapping };
  }
  return best;
}
export function guessKey(t: TypeDef, filename: string, grid: Grid, headerRow: number, mapping: Record<string, number>): string {
  const fn = dateFromFilename(filename);
  if (t.key === 'month') {
    if (fn.month) return fn.month;
    const n: Record<string, number> = {}; for (const a of additionCols(grid[headerRow] ?? [])) n[a.date.slice(0, 7)] = (n[a.date.slice(0, 7)] ?? 0) + 1;
    const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0]; if (top) return top[0];
    if (t.id === 'plansheet') { const m = String(grid[headerRow]?.[mapping.f0] ?? '').match(/^(\w{3}) (\d{4})/); if (m && MON.includes(m[1].toLowerCase())) return `${m[2]}-${String(MON.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}`; }
    return fn.date?.slice(0, 7) ?? '';
  }
  if (t.key === 'date' || t.key === 'rowdate') {
    if (mapping.date !== undefined) { let max = ''; for (let i = headerRow + 1; i < grid.length; i++) { const d = parseDate(grid[i]?.[mapping.date]); if (d && d > max) max = d; } if (max) return max; }
    if (fn.date) return fn.date;
  }
  return '';
}
export type Checked = { rows: any[][]; additions: any[][]; codes: string[]; keys: string[]; skipped: number; failed: { row: number; reason: string }[]; failedCount: number; warnings: string[]; recon?: any; pairs?: { brand: string; manager: string }[]; suppliers?: { code: string; name: string }[] };

/** Spellings in the EOL file that mean an app user. Confirmed by the user on 26/12/2026. */
const SAME_PERSON: Record<string, string> = { YADU: 'YADHU' };
export function check(grid: Grid, cfg: SheetCfg, todayIso: string): Checked {
  const t = typeById(cfg.type)!, M = cfg.mapping, out: Checked = { rows: [], additions: [], codes: [], keys: [], skipped: 0, failed: [], failedCount: 0, warnings: [] };
  const label = (k: string) => t.fields.find(f => f.k === k)!.label;
  const lost = t.fields.filter(f => f.req && (M[f.k] === undefined || M[f.k] < 0)); if (lost.length) throw new Error(`Match a column for: ${lost.map(f => f.label).join(', ')}`);
  if (t.key === 'month' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(cfg.key)) throw new Error('Choose the month this file is for');
  if (t.key === 'date' && !parseDate(cfg.key)) throw new Error('Choose the date this file is for');
  if (t.key === 'rowdate' && M.date === undefined && !parseDate(cfg.key)) throw new Error('This file has no Date column. Choose the date it is for');
  if (['stock', 'sales', 'purchase'].includes(t.id) && cfg.key > todayIso) throw new Error(`The date ${cfg.key.split('-').reverse().join('/')} is in the future`);
  const fail = (row: number, reason: string) => { out.failedCount++; if (out.failed.length < 200) out.failed.push({ row, reason }); };
  const header = grid[cfg.headerRow] ?? [], adds = t.id === 'forecast' ? additionCols(header) : [];
  const single = ['forecast', 'replen', 'itemmaster', 'plansheet'].includes(t.id), seen = new Set<string>(), keys = new Set<string>(); let soft = 0;
  const idCol = t.id === 'base' ? M.brand : M.item_code, recon = { rows: 0, qtyMismatch: 0, valueMismatch: 0, examples: [] as any[], sumQty: 0, sumValue: 0, fileQty: null as any, fileValue: null as any, additions: adds.map(a => a.date) };
  const pairs: { brand: string; manager: string }[] = [];
  if (t.id === 'supplier') {
    // One row per supplier code. Rows without a supplier are normal in a stock report.
    const byCode = new Map<string, string>(), tidy = (v: any) => (text(v) ?? '').replace(/\s+/g, ' ');
    for (let i = cfg.headerRow + 1; i < grid.length; i++) {
      const r = grid[i]; if (!r || r.every(x => x === null || String(x).trim() === '')) continue; const c = tidy(r[M.code]).toUpperCase(), s = tidy(r[M.supplier]);
      if (!c && !s) { out.skipped++; continue; } if (!c || !s) { fail(i + 1, c ? `${c}: no supplier name` : `${s}: no supplier code`); continue; }
      const had = byCode.get(c); if (had === undefined) { byCode.set(c, s); if (/^CASH\b/.test(c)) fail(i + 1, `${c} ${s}: a cash account, not a supplier`); } else if (had.toUpperCase() !== s.toUpperCase()) fail(i + 1, `${c}: has two names, "${had}" kept, "${s}" ignored`);
    }
    out.suppliers = [...byCode].filter(([c]) => !/^CASH\b/.test(c)).map(([code, name]) => ({ code, name })); out.rows = out.suppliers.map(x => [x.code, x.name]); out.codes = out.suppliers.map(x => x.code); return out;
  }
  for (let i = cfg.headerRow + 1; i < grid.length; i++) {
    const r = grid[i], n = i + 1; if (!r || r.every(x => x === null || String(x).trim() === '')) { continue; }
    const code = text(r[idCol]) ?? '';
    if (/^total$/i.test(code) || (code === '' && r.some(x => /^(grand )?total$/i.test(String(x ?? '').trim())))) { out.skipped++; if (t.id === 'forecast') { recon.fileQty = M.total_qty === undefined ? null : parseNum(r[M.total_qty]) ?? null; recon.fileValue = M.total_value === undefined ? null : parseNum(r[M.total_value]) ?? null; } continue; }
    if (norm(code) === norm(header[idCol])) { out.skipped++; continue; }
    if (!code) { fail(n, t.id === 'base' ? 'No brand name' : 'No item code'); continue; }
    if (t.id === 'base') { const m = text(r[M.managed_by]) ?? ''; if (!m) { fail(n, `${code}: no Managed By name`); continue; } pairs.push({ brand: code.replace(/\s+/g, ' '), manager: m.replace(/\s+/g, ' ') }); continue; }
    if (single && seen.has(code)) { fail(n, `${code}: item code is repeated in this file (first one kept)`); continue; }
    const vals: any[] = []; let bad = '';
    for (const f of t.fields) {
      const raw = M[f.k] === undefined || M[f.k] < 0 ? null : r[M[f.k]]; let v: any;
      if (f.kind === 'n') v = parseNum(raw); else if (f.kind === 'd') v = parseDate(raw); else v = text(raw);
      if (f.k === 'updated_by' && v) v = SAME_PERSON[v.toUpperCase()] ?? v;
      if (v === undefined) { if (f.req || f.k === 'date') { bad = `${code}: ${label(f.k)} "${String(raw).slice(0, 30)}" is not a valid ${f.kind === 'n' ? 'number' : 'date'}`; break; } soft++; v = null; }
      if (f.req && v === null) { if (t.id === 'forecast' && f.k === 'month_qty') v = 0; else { bad = `${code}: ${label(f.k)} is empty`; break; } }
      if (f.k === 'date' && t.key === 'rowdate') { v ??= M.date === undefined ? cfg.key : null; if (!v) { bad = `${code}: Date is empty`; break; } if (v > todayIso) { bad = `${code}: date ${v.split('-').reverse().join('/')} is in the future`; break; } keys.add(v); }
      vals.push(v);
    }
    if (bad) { fail(n, bad); continue; }
    if (t.id === 'forecast') {
      const g = (k: string) => vals[t.fields.findIndex(f => f.k === k)]; let q = g('month_qty') ?? 0, v = g('month_value') ?? 0; const ad: any[][] = [];
      for (const a of adds) { const aq = parseNum(r[a.q]), av = a.v === null ? null : parseNum(r[a.v]); if (aq === undefined || av === undefined) { bad = `${code}: addition ${a.date.split('-').reverse().join('/')} is not a number`; break; } if (aq || av) ad.push([code, a.date, aq ?? 0, av ?? 0]); q += aq ?? 0; v += av ?? 0; }
      if (bad) { fail(n, bad); continue; }
      out.additions.push(...ad); recon.rows++; recon.sumQty += q; recon.sumValue += v; const tq = g('total_qty'), tv = g('total_value');
      const qm = tq !== null && Math.abs(tq - q) > 0.001, vm = tv !== null && Math.abs(tv - v) > 0.05; if (qm) recon.qtyMismatch++; if (vm) recon.valueMismatch++;
      if ((qm || vm) && recon.examples.length < 50) recon.examples.push({ item: code, fileQty: tq, qty: q, fileValue: tv, value: Math.round(v * 100) / 100 });
    }
    seen.add(code); out.codes.push(code); out.rows.push(vals);
  }
  if (soft) out.warnings.push(`${soft.toLocaleString('en-US')} optional cells could not be read and will show as "No data"`);
  if (t.id === 'forecast') { recon.sumValue = Math.round(recon.sumValue * 100) / 100; out.recon = recon; }
  if (t.id === 'base') { out.pairs = pairs; out.codes = pairs.map(p => brandKey(p.brand)); }
  out.keys = t.key === 'rowdate' ? [...keys].sort() : t.key === 'none' ? [] : [t.key === 'date' ? parseDate(cfg.key)! : cfg.key];
  return out;
}
