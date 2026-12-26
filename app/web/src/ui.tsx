import { useEffect, useRef, useState, useCallback, type ReactNode, type KeyboardEvent } from 'react';

export type Any = any;
export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s; } }
export async function api(path: string, method = 'GET', body?: Any): Promise<Any> {
  let r: Response;
  try { r = await fetch('/api' + path, { method, headers: { 'x-app': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined }); }
  catch { throw new ApiError('The app server cannot be reached. Check that it is running', 0); }
  const j = await r.json().catch(() => ({ error: 'The server sent an unreadable answer' }));
  if (!r.ok) { if (r.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out')); throw new ApiError(j.error ?? 'Request failed', r.status); }
  return j;
}
export const qs = (o: Any) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v !== null && v !== undefined && v !== false) p.set(k, String(v)); return p.toString(); };
export function toast(m: string, bad = false) { window.dispatchEvent(new CustomEvent('toast', { detail: { m, bad } })); }
export const tryDo = async (f: () => Promise<Any>) => { try { return await f(); } catch (e: Any) { toast(e.message, true); return undefined; } };

export const ND = () => <span className="nd">No data</span>;
const F0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }), F2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = (v: Any) => (v === null || v === undefined ? <ND /> : F0.format(v));
export const money = (v: Any) => (v === null || v === undefined ? <ND /> : F2.format(v));
export const int = (v: Any) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(v ?? 0);
export const compact = (v: Any) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(v ?? 0);
export const dmy = (v: Any) => (v ? String(v).slice(0, 10).split('-').reverse().join('/') : '');
export const dt = (v: Any) => (v ? new Date(v).toLocaleString('en-GB', { timeZone: 'Asia/Qatar', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '') : '');
export const ST: Record<string, [string, string]> = { on_enquiry: ['On enquiry', ''], quoted: ['Quoted', ''], waiting_approval: ['Waiting for approval', 'or'], approved: ['Approved', 'ok'], ready_for_po: ['Ready for SAP PO', 'acc'], po_sent: ['PO sent', 'ok'], part_received: ['Part received', 'ok'], received: ['Received', 'ok'], on_hold: ['On hold', 'or'], cancelled: ['Cancelled', 'bad'] };
export const Status = ({ s }: { s: string }) => <span className={'pill ' + (ST[s]?.[1] ?? '')}>{ST[s]?.[0] ?? s}</span>;

const P: Record<string, string> = { eol: 'M12 4a8 8 0 100 16 8 8 0 000-16M6.5 6.5l11 11', home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', plan: 'M4 5h16v14H4zM4 10h16M10 10v9', enq: 'M5 4h14v12H9l-4 4z', quote: 'M5 20V10M12 20V4M19 20v-7', check: 'M4 12l5 5L20 6', po: 'M7 3h7l4 4v14H7zM10 12h5M10 16h5', up: 'M12 16V4M7 9l5-5 5 5M4 20h16', data: 'M4 6c0-3 16-3 16 0v12c0 3-16 3-16 0zM4 6c0 3 16 3 16 0M4 12c0 3 16 3 16 0', item: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8', sup: 'M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a2 2 0 100-4 2 2 0 000 4M17 19a2 2 0 100-4 2 2 0 000 4', tag: 'M4 4h8l8 8-8 8-8-8zM8 8h.01', tree: 'M12 4v5M6 20v-5h12v5M12 9v6M9 4h6', user: 'M12 11a4 4 0 100-8 4 4 0 000 8M4 21c0-9 16-9 16 0', gear: 'M12 15a3 3 0 100-6 3 3 0 000 6M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1', search: 'M10 17a7 7 0 100-14 7 7 0 000 14M15 15l6 6', plus: 'M12 5v14M5 12h14', sun: 'M12 16a4 4 0 100-8 4 4 0 000 8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19', moon: 'M20 14A8 8 0 0110 4a8 8 0 1010 10z', bell: 'M6 17V11a6 6 0 0112 0v6l2 2H4zM10 21h4', drop: 'M12 3c5 6 7 8 7 11a7 7 0 01-14 0c0-3 2-5 7-11z', menu: 'M4 7h16M4 12h16M4 17h16', bag: 'M5 8h14l-1.5 12h-11zM8.5 8a3.5 3.5 0 017 0' };
export const Icon = ({ n, s = 18 }: { n: string; s?: number }) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n]} /></svg>;

export function useLoad<T = Any>(path: string | null, deps: Any[] = []): { data: T | null; error: string; reload: () => Promise<void>; loading: boolean } {
  const [d, setD] = useState<{ data: T | null; error: string }>({ data: null, error: '' }), [loading, setL] = useState(false), seq = useRef(0);
  const reload = useCallback(async () => { if (!path) return; const n = ++seq.current; setL(true); try { const data = await api(path); if (n === seq.current) setD({ data, error: '' }); } catch (e: Any) { if (n === seq.current) setD(o => ({ ...o, error: e.message })); } finally { if (n === seq.current) setL(false); } }, [path]);
  useEffect(() => { reload(); }, [reload, ...deps]); // eslint-disable-line
  return { ...d, reload, loading };
}
export function useHash(): [string, Record<string, string>, (route: string, q?: Any) => void] {
  const [h, setH] = useState(location.hash); useEffect(() => { const f = () => setH(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const [r, q] = h.replace(/^#\/?/, '').split('?'); return [r || 'home', Object.fromEntries(new URLSearchParams(q ?? '')), go];
}
export const link = (route: string, q: Any = {}) => { const s = qs(q); return `#/${route}${s ? '?' + s : ''}`; };
export const go = (route: string, q: Any = {}) => { location.hash = link(route, q); };
export function useDebounced<T>(v: T, ms = 250) { const [d, s] = useState(v); useEffect(() => { const t = setTimeout(() => s(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }

export function Modal({ title, onClose, children, wide, drawer }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; drawer?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const old = document.activeElement as HTMLElement | null; const el = ref.current!; (el.querySelector<HTMLElement>('input,select,textarea') ?? el).focus(); return () => old?.focus?.(); }, []);
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } if (e.key === 'Tab') { const f = [...ref.current!.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href]')].filter(x => !(x as Any).disabled); if (!f.length) return; if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1)!.focus(); } else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); } } };
  return <div className="ov" onMouseDown={e => e.target === e.currentTarget && onClose()}><div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'} onKeyDown={key} className={`modal ${wide ? 'w' : ''} ${drawer ? 'drawer' : ''}`}><div className="bar2"><h2 className="grow">{title}</h2><button className="btn s" onClick={onClose}>Close</button></div>{children}</div></div>;
}
/** A list of warnings the user must read before continuing. */
export function Confirm({ title, items, yes, onYes, onClose, danger }: { title: string; items: string[]; yes: string; onYes: () => void; onClose: () => void; danger?: boolean }) {
  return <Modal title={title} onClose={onClose}><div className="note or"><ul>{items.slice(0, 40).map((x, i) => <li key={i}>{x}</li>)}</ul>{items.length > 40 && <p>and {items.length - 40} more</p>}</div><div className="end"><button className="btn" onClick={onClose}>Go back</button><button className={'btn ' + (danger ? 'd' : 'p')} onClick={onYes}>{yes}</button></div></Modal>;
}
export type Col = { k: string; label: ReactNode; n?: boolean; w?: number; sort?: boolean; cls?: string; r?: (row: Any, i: number) => ReactNode };
/** Dense table: sticky header and first columns, arrow-key movement, optional row selection and sorting. */
export function Grid({ cols, rows, id = 'id', sel, onSel, sort, dir, onSort, sticky = 0, empty, auto }: { cols: Col[]; rows: Any[]; id?: string; sel?: Set<Any>; onSel?: (s: Set<Any>) => void; sort?: string; dir?: string; onSort?: (k: string, d: string) => void; sticky?: number; empty?: ReactNode; auto?: boolean }) {
  const ref = useRef<HTMLTableElement>(null), lefts: number[] = []; let x = onSel ? 38 : 0; for (let i = 0; i < sticky; i++) { lefts.push(x); x += cols[i].w ?? 100; }
  const st = (i: number) => (i < sticky ? { left: lefts[i], minWidth: cols[i].w, maxWidth: cols[i].w, width: cols[i].w } : cols[i].w ? { minWidth: cols[i].w } : undefined), sc = (i: number) => (i < sticky ? ` st${i === 0 ? ' keep' : ''}${i === sticky - 1 ? ' last' : ''}` : '');
  const key = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement, td = t.closest('td'); if (!td) return; const inField = /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName), type = (t as HTMLInputElement).type;
    if (!inField && e.key === 'Enter' && t === td) { const f = td.querySelector<HTMLElement>('input,select,button,a'); if (f) { e.preventDefault(); f.focus(); (f as HTMLInputElement).select?.(); } return; }
    if (inField && e.key === 'Escape') { td.focus(); return; }
    const d: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }, m = d[e.key === 'Enter' && inField ? 'ArrowDown' : e.key]; if (!m) return;
    if (inField && (t.tagName === 'SELECT' || (m[1] && type !== 'checkbox'))) return;
    const tr = td.parentElement as HTMLTableRowElement, to = (ref.current!.tBodies[0].rows[tr.sectionRowIndex + m[0]])?.cells[(td as HTMLTableCellElement).cellIndex + m[1]]; if (!to) return; e.preventDefault(); const inp = inField ? to.querySelector<HTMLInputElement>('input') : null; if (inp) { inp.focus(); if (inp.type !== 'checkbox') inp.select(); } else to.focus(); to.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const allOn = !!sel && rows.length > 0 && rows.every(r => sel.has(r[id]));
  return <div className={'gridw' + (auto ? ' auto' : '')}><table ref={ref} onKeyDown={key}><thead><tr>{onSel && <th className="st keep" style={{ left: 0, width: 38 }}><input type="checkbox" aria-label="Select all rows on this page" checked={allOn} onChange={() => { const s = new Set(sel); rows.forEach(r => (allOn ? s.delete(r[id]) : s.add(r[id]))); onSel(s); }} /></th>}
    {cols.map((c, i) => <th key={c.k} className={(c.n ? 'n' : '') + sc(i)} style={st(i)} aria-sort={sort === c.k ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>{c.sort && onSort ? <button tabIndex={0} role="button" onKeyDown={e => e.key === 'Enter' && onSort(c.k, sort === c.k && dir === 'desc' ? 'asc' : 'desc')} onClick={() => onSort(c.k, sort === c.k && dir === 'desc' ? 'asc' : 'desc')}>{c.label}{sort === c.k ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}</button> : c.label}</th>)}</tr></thead>
    <tbody>{rows.map((r, ri) => <tr key={r[id] ?? ri} className={sel?.has(r[id]) ? 'sel' : ''}>{onSel && <td className="st keep" style={{ left: 0 }}><input type="checkbox" aria-label={`Select ${r.item_code ?? r[id]}`} checked={sel!.has(r[id])} onChange={() => { const s = new Set(sel); s.has(r[id]) ? s.delete(r[id]) : s.add(r[id]); onSel(s); }} /></td>}
      {cols.map((c, i) => <td key={c.k} tabIndex={ri === 0 && i === 0 ? 0 : -1} className={(c.n ? 'n' : '') + sc(i) + (c.cls ? ' ' + c.cls : '')} style={st(i)} title={c.cls === 'nm' ? r[c.k] ?? '' : undefined}>{c.r ? c.r(r, ri) : c.n ? num(r[c.k]) : (r[c.k] ?? '')}</td>)}</tr>)}</tbody></table>{!rows.length && <div className="empty">{empty ?? 'Nothing to show'}</div>}</div>;
}
export function Pager({ total, page, size, onPage }: { total: number; page: number; size: number; onPage: (p: number) => void }) {
  const last = Math.max(1, Math.ceil(total / size)); return <div className="bar2"><span className="mut">{total ? `${int((page - 1) * size + 1)} to ${int(Math.min(total, page * size))} of ${int(total)}` : '0 rows'}</span><span className="grow" /><button className="btn s" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button><span className="mut">Page {page} of {int(last)}</span><button className="btn s" disabled={page >= last} onClick={() => onPage(page + 1)}>Next</button></div>;
}
export const Head = ({ t, sub, children }: { t: string; sub?: ReactNode; children?: ReactNode }) => <div className="head"><div><h1>{t}</h1>{sub && <p>{sub}</p>}</div>{children}</div>;
export const Tabs = ({ v, set, o }: { v: string; set: (v: string) => void; o: [string, string][] }) => <div className="tabs" role="tablist">{o.map(([k, l]) => <button key={k} role="tab" aria-selected={v === k} className={v === k ? 'on' : ''} onClick={() => set(k)}>{l}</button>)}</div>;
export async function copyText(t: string) { try { await navigator.clipboard.writeText(t); return true; } catch { const a = document.createElement('textarea'); a.value = t; document.body.append(a); a.select(); const ok = document.execCommand('copy'); a.remove(); return ok; } }
