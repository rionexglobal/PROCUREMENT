import { parentPort } from 'node:worker_threads';
import { connect, tx, dropUpload } from './db.ts';
import { TYPES, typeById, brandKey } from './types.ts';
import * as P from './parse.ts';
import { nowIso, today } from './calc.ts';

const db = connect(), port = parentPort!;
let sheets: { name: string; grid: P.Grid }[] = [], filename = '';
const breathe = () => new Promise(r => setTimeout(r, 2));
const signature = (type: string, header: any[]) => type + '|' + header.map(P.norm).filter(h => h && !h.startsWith('additional ')).join(',');

function describe(name: string, type?: string) {
  const g = sheets.find(s => s.name === name)!.grid, d = P.detect(name, filename, g, type || undefined);
  if (type && !d.type) { d.type = type; d.headerRow = Math.max(0, g.findIndex(r => r?.filter(x => x !== null && x !== '').length > 1)); }
  const t = typeById(d.type), header = d.headerRow >= 0 ? g[d.headerRow] ?? [] : []; let remembered = false;
  if (t) {
    const m = db.prepare('SELECT mapping FROM mappings WHERE type=? AND signature=?').get(t.id, signature(t.id, header)) as any;
    if (m) { const names = JSON.parse(m.mapping), H = header.map(P.norm), auto = d.mapping; d.mapping = {}; for (const [k, h] of Object.entries(names)) { const i = H.indexOf(h as string); if (i >= 0) d.mapping[k] = i; }
      // The person, date, mail and notes columns were added later, so choices remembered before that do not have them.
      if (t.id === 'eol') for (const [k, i] of Object.entries(auto)) if (!(k in d.mapping) && !Object.values(d.mapping).includes(i)) d.mapping[k] = i;
      remembered = true; }
  }
  return { sheet: name, type: d.type, headerRow: d.headerRow, header: header.map(h => (h === null ? '' : String(h))), mapping: d.mapping, remembered, rowCount: Math.max(0, g.length - d.headerRow - 1),
    key: t ? P.guessKey(t, filename, g, d.headerRow, d.mapping) : '', keyKind: t?.key ?? 'none', hasDateCol: d.mapping.date !== undefined };
}
/** Match by code, then by name, so contacts and past quotes stay with the same supplier. */
function matchSuppliers(list: { code: string; name: string }[]) {
  const all = db.prepare('SELECT id,name,code FROM suppliers WHERE demo=0').all() as any[], byCode = new Map(all.filter(s => s.code).map(s => [s.code.toUpperCase(), s])), byName = new Map(all.map(s => [s.name.toUpperCase(), s])), res = { add: [] as any[], change: [] as any[], clash: [] as string[], same: 0 }, taken = new Set<string>();
  for (const x of list) {
    const N = x.name.toUpperCase(), c = byCode.get(x.code), n = byName.get(N);
    if (taken.has(N) || (c && n && c.id !== n.id) || (!c && n?.code)) { res.clash.push(`${x.code} ${x.name}: this name is already used by another supplier code`); continue; } taken.add(N);
    const s = c ?? n; if (!s) res.add.push(x); else if (s.code?.toUpperCase() === x.code && s.name === x.name) res.same++; else res.change.push({ ...x, id: s.id });
  }
  return res;
}
/** Reasons to leave a sheet unticked, so one wrong guess cannot replace good data. The user can still tick it. */
function holds(list: any[]) {
  const label = (id: string) => typeById(id)!.label;
  for (const s of list) {
    if (!s.type) continue;
    if (s.type === 'itemmaster' && !['rrp', 'cost', 'category'].some(k => k in s.mapping)) s.hold = 'This list has no price, cost or category, so it does not look like an Item Master.';
    if (s.type === 'plansheet') {
      const cur = db.prepare("SELECT uid FROM eff_keys WHERE type='plansheet' ORDER BY key DESC LIMIT 1").get() as any, n = cur ? (db.prepare('SELECT COUNT(*) n FROM f_plansheet WHERE upload_id=?').get(cur.uid) as any).n : 0;
      if (n && s.rowCount < n / 2) s.hold = `This sheet has only ${s.rowCount.toLocaleString('en-US')} rows. Importing it would replace the ${n.toLocaleString('en-US')} plan rows now in use.`;
    }
  }
  // Two sheets of one type for the same date would replace each other: keep the one with more rows.
  for (const s of list) { const big = list.find(o => o !== s && o.type && o.type === s.type && o.type !== 'base' && o.keyKind !== 'rowdate' && !o.hold && (o.rowCount > s.rowCount || (o.rowCount === s.rowCount && list.indexOf(o) < list.indexOf(s)))); if (big && !s.hold) s.dup = `"${big.sheet}" is also ${label(s.type)} and has more rows. Import only one of them, or the second replaces the first.`; }
  for (const s of list) if (s.dup) { s.hold = s.dup; delete s.dup; }
  return list;
}
function preview(cfg: P.SheetCfg) {
  const t = typeById(cfg.type)!, s = sheets.find(x => x.name === cfg.sheet)!, c = P.check(s.grid, cfg, today());
  let neu = 0, upd = 0; let before = new Set<string>(); let replaces: any = null;
  if (t.id === 'base') { before = new Set((db.prepare('SELECT brand_key k FROM brand_handlers').all() as any[]).map(r => r.k)); for (const k of new Set(c.codes)) before.has(k) ? upd++ : neu++; }
  else if (t.id === 'supplier') { const m = matchSuppliers(c.suppliers!); neu = m.add.length; upd = m.change.length + m.same; for (const reason of m.clash) { c.failedCount++; c.failed.push({ row: 0, reason }); } }
  else if (t.key === 'rowdate') {
    const old = new Set((db.prepare('SELECT key FROM eff_keys WHERE type=?').all(t.id) as any[]).map(r => r.key)), di = t.fields.findIndex(f => f.k === 'date');
    for (const r of c.rows) old.has(r[di]) ? upd++ : neu++; const same = c.keys.filter(k => old.has(k)); if (same.length) replaces = `${same.length} day(s) already uploaded will be replaced`;
  } else {
    const same = c.keys.length ? (db.prepare('SELECT uid FROM eff_keys WHERE type=? AND key=?').get(t.id, c.keys[0]) as any) : null, last = same ?? (db.prepare('SELECT uid FROM eff_keys WHERE type=? ORDER BY key DESC LIMIT 1').get(t.id) as any);
    if (last) before = new Set((db.prepare(`SELECT DISTINCT item_code c FROM f_${t.id} WHERE upload_id=?`).all(last.uid) as any[]).map(r => r.c));
    for (const k of c.codes) before.has(k) ? upd++ : neu++; if (same) replaces = `${c.keys[0].split('-').reverse().join('/')} is already uploaded and will be replaced, not added`;
  }
  const res: any = { counts: { new: neu, updated: upd, skipped: c.skipped, failed: c.failedCount, total: neu + upd }, failed: c.failed, warnings: c.warnings, recon: c.recon, replaces, dates: c.keys,
    columns: t.fields.filter(f => cfg.mapping[f.k] >= 0).map(f => f.label) };
  if (t.id === 'base') {
    const users = new Set((db.prepare('SELECT name FROM users WHERE active=1').all() as any[]).map(u => u.name.toUpperCase())), cur = new Map((db.prepare('SELECT brand_key k,manager m FROM brand_handlers').all() as any[]).map(r => [r.k, r.m]));
    const by = new Map<string, Set<string>>(); for (const p of c.pairs!) { const k = brandKey(p.brand); by.set(k, (by.get(k) ?? new Set()).add(p.manager.toUpperCase())); }
    res.base = { unknown: [...new Set(c.pairs!.map(p => p.manager).filter(m => !users.has(m.toUpperCase())))], duplicates: c.pairs!.length - by.size, conflicts: [...by].filter(([, s]) => s.size > 1).map(([k, s]) => ({ brand: k, managers: [...s] })),
      differs: [...by].filter(([k, s]) => cur.has(k) && ![...s].includes(cur.get(k)!.toUpperCase())).map(([k, s]) => ({ brand: k, app: cur.get(k), file: [...s][0] })) };
    res.rows = c.pairs!.slice(0, 20).map(p => [p.brand, p.manager]);
  } else res.rows = c.rows.slice(0, 20).map(r => r.filter((_, i) => cfg.mapping[t.fields[i].k] >= 0));
  return res;
}
async function commit(cfg: P.SheetCfg & { baseMode?: string }, user: number, progress: (n: number, total: number) => void) {
  const t = typeById(cfg.type)!, s = sheets.find(x => x.name === cfg.sheet)!, pv = preview(cfg), c = P.check(s.grid, cfg, today()), at = nowIso();
  if (!pv.counts.total) throw new Error(`${cfg.sheet}: there are no valid rows to import`);
  const names: Record<string, string> = {}; for (const [k, i] of Object.entries(cfg.mapping)) if (i >= 0) names[k] = P.norm(s.grid[cfg.headerRow][i]);
  const newUpload = (status: string, undo: string | null) => Number(db.prepare('INSERT INTO uploads(type,key,filename,sheet,status,counts,undo,uploaded_by,uploaded_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(t.id, c.keys.length > 1 ? `${c.keys[0]}..${c.keys.at(-1)}` : c.keys[0] ?? null, filename, cfg.sheet, status, JSON.stringify({ ...pv.counts, recon: pv.recon ? { q: pv.recon.qtyMismatch, v: pv.recon.valueMismatch } : undefined }), undo, user, at).lastInsertRowid);
  if (t.id === 'base') {
    tx(db, () => {
      newUpload('active', JSON.stringify(db.prepare('SELECT * FROM brand_handlers').all()));
      db.exec('DELETE FROM brand_duplicates');
      const users = new Map((db.prepare('SELECT id,name FROM users').all() as any[]).map(u => [u.name.toUpperCase(), u.id])), seen = new Map<string, string>();
      const ins = db.prepare(`INSERT INTO brand_handlers(brand_key,brand,manager,user_id,updated_at,updated_by) VALUES(?,?,?,?,?,?) ON CONFLICT(brand_key) DO ${cfg.baseMode === 'overwrite' ? 'UPDATE SET manager=excluded.manager,user_id=excluded.user_id,updated_at=excluded.updated_at,updated_by=excluded.updated_by' : 'NOTHING'}`);
      for (const p of c.pairs!) { const k = brandKey(p.brand); if (seen.has(k)) { db.prepare('INSERT INTO brand_duplicates(brand,brand_key,kept,other) VALUES(?,?,?,?)').run(p.brand, k, seen.get(k)!, p.manager); continue; } seen.set(k, p.manager); ins.run(k, p.brand, p.manager, users.get(p.manager.toUpperCase()) ?? null, at, user); }
    });
    progress(pv.counts.total, pv.counts.total); return pv.counts;
  }
  if (t.id === 'supplier') {
    tx(db, () => {
      const m = matchSuppliers(c.suppliers!), ins = db.prepare('INSERT INTO suppliers(name,code) VALUES(?,?)'), up = db.prepare('UPDATE suppliers SET name=?,code=? WHERE id=?');
      for (const x of m.change) up.run(x.name, x.code, x.id); for (const x of m.add) ins.run(x.name, x.code); newUpload('active', null);
    });
    progress(pv.counts.total, pv.counts.total); return pv.counts;
  }
  const id = newUpload('committing', null);
  try {
    const cols = t.fields.map(f => f.k), ins = db.prepare(`INSERT INTO f_${t.id}(upload_id,${cols.join(',')}) VALUES(?${',?'.repeat(cols.length)})`), insA = db.prepare('INSERT INTO f_addition VALUES(?,?,?,?,?)');
    const total = c.rows.length + c.additions.length;
    for (let i = 0; i < c.rows.length; i += 2000) { tx(db, () => { for (const r of c.rows.slice(i, i + 2000)) ins.run(id, ...r); }); progress(Math.min(i + 2000, c.rows.length), total); await breathe(); }
    for (let i = 0; i < c.additions.length; i += 2000) { tx(db, () => { for (const r of c.additions.slice(i, i + 2000)) insA.run(id, ...(r as [any])); }); await breathe(); }
    // Rows only count from this point: the switch from the old upload to the new one is a single step.
    tx(db, () => {
      for (const k of c.keys) db.prepare('INSERT INTO upload_keys VALUES(?,?,?)').run(id, t.id, k);
      db.prepare("UPDATE uploads SET status='active' WHERE id=?").run(id);
      db.prepare('INSERT INTO mappings VALUES(?,?,?) ON CONFLICT(type,signature) DO UPDATE SET mapping=excluded.mapping').run(t.id, signature(t.id, s.grid[cfg.headerRow]), JSON.stringify(names));
    });
    progress(total, total); return pv.counts;
  } catch (e) { tx(db, () => dropUpload(db, id, t.id)); throw e; }
}
port.on('message', async (m: any) => {
  try {
    let result: any;
    if (m.op === 'parse') { filename = m.filename; sheets = P.readBook(m.path, filename); result = holds(sheets.filter(s => s.grid.length).map(s => describe(s.name))); }
    else if (m.op === 'describe') result = describe(m.sheet, m.type);
    else if (m.op === 'preview') result = preview(m.cfg);
    else if (m.op === 'commit') { result = []; const used = new Map<string, string>();
      for (const c of m.cfgs) { if (typeById(c.type)?.key === 'rowdate') continue; const k = c.type + '|' + (c.type === 'base' ? '' : c.key); if (used.has(k)) throw new Error(`"${used.get(k)}" and "${c.sheet}" are both ${typeById(c.type)!.label} for the same date. Tick only one of them`); used.set(k, c.sheet); }
      for (const cfg of m.cfgs) { port.postMessage({ progress: { sheet: cfg.sheet, done: 0, total: 1 } }); result.push({ sheet: cfg.sheet, type: cfg.type, counts: await commit(cfg, m.user, (done, total) => port.postMessage({ progress: { sheet: cfg.sheet, done, total } })) }); } }
    port.postMessage({ id: m.id, result });
  } catch (e: any) { port.postMessage({ id: m.id, error: /rejected|Unsupported|password/i.test(e.message) ? `This file could not be opened: ${e.message}` : e.message }); }
});
void TYPES;
