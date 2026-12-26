import { type DB, getSettings, tx, PLAN_COLS, ITEM_COLS } from './db.ts';
import { brandKey } from './types.ts';
import * as C from './calc.ts';

type Row = Record<string, any>;
const wkey = (w: unknown) => String(w ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

/** Rebuilds the Purchase Plan and Items tables from the uploads that are currently in effect. */
export function rebuildPlan(db: DB) {
  const S = getSettings(db), day = C.today(), M = day.slice(0, 7), months = [M, C.addMonths(M, 1), C.addMonths(M, 2)];
  const keyUid = (type: string, key: string): number | null => (db.prepare('SELECT uid FROM eff_keys WHERE type=? AND key=?').get(type, key) as Row)?.uid ?? null;
  const latest = (type: string): { key: string; uid: number } | null => (db.prepare('SELECT key,uid FROM eff_keys WHERE type=? ORDER BY key DESC LIMIT 1').get(type) as any) ?? null;
  const rowsOf = (type: string, uid: number) => db.prepare(`SELECT * FROM f_${type} WHERE upload_id=?`).all(uid) as Row[];
  const mapOf = (type: string, uid: number | null | undefined) => { const m = new Map<string, Row>(); if (uid) for (const r of rowsOf(type, uid)) m.set(r.item_code, r); return m; };
  const sum = (m: Map<string, number>, k: string, v: number | null) => m.set(k, (m.get(k) ?? 0) + (v ?? 0));

  const psUid = keyUid('plansheet', M), ps = mapOf('plansheet', psUid);
  const fUid = months.map(m => keyUid('forecast', m)), fc = fUid.map(u => mapOf('forecast', u));
  const rp = latest('replen'), replen = mapOf('replen', rp?.uid), im = latest('itemmaster'), master = mapOf('itemmaster', im?.uid);
  const missing: string[] = [], src: Row = {};

  // --- forecasts
  const fGet = months.map((m, i) => {
    if (fUid[i]) { src['f' + i] = `Sales Forecast ${m}`; return (c: string): C.N => fc[i].get(c)?.month_qty ?? 0; }
    if (psUid && (ps.values().some(r => r['f' + i] !== null))) { src['f' + i] = `Purchase Request sheet ${M}`; return (c: string): C.N => ps.get(c)?.['f' + i] ?? 0; }
    if (S.allow_partial_forecast && i > 0) { src['f' + i] = `Not uploaded - counted as 0 (setting)`; return (): C.N => 0; }
    missing.push(`Sales forecast for ${m.slice(5)}/${m.slice(0, 4)} is not uploaded`); src['f' + i] = null; return (): C.N => null;
  });
  // --- dated additions
  const add = new Map<string, number>(); let addKnown = false;
  if (fUid[0]) {
    addKnown = true; src.additional = `Sales Forecast ${M}, dated additions`;
    for (const r of db.prepare('SELECT item_code, add_date, qty FROM f_addition WHERE upload_id=?').all(fUid[0]) as Row[])
      if (S.include_prior_month_additions || r.add_date.slice(0, 7) === M) sum(add, r.item_code, r.qty);
  } else if (psUid) { addKnown = true; src.additional = `Purchase Request sheet ${M}`; for (const r of ps.values()) add.set(r.item_code, r.additional ?? 0); }
  else missing.push('Additional forecast is not uploaded');

  // --- stock, by warehouse
  const st = latest('stock'), excl = new Set<string>(S.excluded_warehouses.map(wkey));
  const stock = new Map<string, number>(), exStock = new Map<string, number>(), opening = new Map<string, number>(); let stockHasWh = false;
  if (st) for (const r of rowsOf('stock', st.uid)) {
    if (r.warehouse) stockHasWh = true;
    if (excl.has(wkey(r.warehouse))) { sum(exStock, r.item_code, r.qty); if (!stock.has(r.item_code)) stock.set(r.item_code, 0); } else sum(stock, r.item_code, r.qty);
  }
  const openUid = keyUid('stock', M + '-01') ?? keyUid('stock', C.addDays(M + '-01', -1));
  if (openUid) for (const r of rowsOf('stock', openUid)) sum(opening, r.item_code, r.qty);
  const perMonth = (type: string) => db.prepare(`SELECT f.* FROM f_${type} f JOIN eff_keys e ON e.type='${type}' AND e.uid=f.upload_id AND e.key=f.date WHERE f.date>=? AND f.date<=?`).all(M + '-01', day) as Row[];
  const pr = perMonth('purchase'), sl = perMonth('sales'), purchased = new Map<string, number>(), corp = new Map<string, number>();
  for (const r of pr) sum(purchased, r.item_code, r.qty);
  const cw = wkey(S.central_warehouse), salesHasWh = sl.some(r => r.warehouse);
  for (const r of sl) if (wkey(r.warehouse) === cw) sum(corp, r.item_code, r.qty);
  const exclReady = stockHasWh && (excl.size > 0 || S.excluded_confirmed_none);

  const need: string[] = [];
  if (!openUid) need.push(`Opening stock: upload the Stock file dated 01/${M.slice(5)}/${M.slice(0, 4)}`);
  if (!pr.length) need.push('Purchased this month: upload the Purchase file');
  if (!sl.length || !salesHasWh || !cw) need.push('Corporate sellout: upload the Sales file with a Warehouse column');
  if (!exclReady) need.push(stockHasWh ? 'Excluded warehouses: set the names in Settings' : 'Excluded warehouse stock: upload a Stock file with a Warehouse column');
  type Net = { o: C.N; p: C.N; c: C.N; e: C.N; net: C.N; s: string };
  const none: Net = { o: null, p: null, c: null, e: null, net: null, s: '' };
  let netOf: (c: string) => Net;
  if (!need.length) {
    src.net = 'Stock, Purchase and Sales uploads';
    netOf = c => { const o = opening.get(c) ?? 0, p = purchased.get(c) ?? 0, k = corp.get(c) ?? 0, e = exStock.get(c) ?? 0; return { o, p, c: k, e, net: C.netStockIn(o, p, k, e), s: 'uploads' }; };
  } else if (psUid) {
    src.net = `Purchase Request sheet ${M}`;
    // The sheet stores the finished figure; stock in excluded warehouses is what is left over.
    netOf = c => { const r = ps.get(c); if (!r) return { o: 0, p: 0, c: 0, e: 0, net: 0, s: 'sheet' }; const e = r.opening + r.purchased - r.corporate - r.net; return { o: r.opening, p: r.purchased, c: r.corporate, e, net: C.netStockIn(r.opening, r.purchased, r.corporate, e), s: 'sheet' }; };
  } else if (S.in_stock_as_net && rp) {
    src.net = `45+90 In Stock ${rp.key} (setting: In Stock used as Net Stock In)`;
    netOf = c => ({ ...none, net: replen.get(c)?.in_stock ?? 0, s: 'in_stock' });
  } else { missing.push(...need); src.net = null; netOf = () => none; }

  // --- current stock: newest source wins
  let curOf: (c: string) => C.N = () => null; src.current = null;
  const psDay = psUid ? (db.prepare('SELECT uploaded_at a FROM uploads WHERE id=?').get(psUid) as Row).a.slice(0, 10) : '';
  if (st && (!rp || st.key >= rp.key)) { src.current = `Stock ${st.key}`; curOf = c => stock.get(c) ?? 0; }
  else if (rp) { src.current = `45+90 In Stock ${rp.key}`; curOf = c => replen.get(c)?.in_stock ?? null; }
  else if (psUid && ps.values().some(r => r.current !== null)) { src.current = `Purchase Request sheet ${psDay}`; curOf = c => ps.get(c)?.current ?? 0; }
  else missing.push('Current stock is not uploaded');

  // --- open PO
  const op = latest('openpo'), po = new Map<string, number>(); let poOf: (c: string) => C.N = () => null; src.open_po = null;
  if (op) for (const r of rowsOf('openpo', op.uid)) if (/^(O|OPEN)?$/i.test(String(r.row_status ?? '').trim())) sum(po, r.item_code, r.remaining);
  if (rp && (S.open_po_source === 'replen' || (!op && !psUid))) { src.open_po = `45+90 Open Po Qty ${rp.key}`; poOf = c => replen.get(c)?.open_po_qty ?? 0; }
  else if (op) { src.open_po = `PO Status ${op.key}`; poOf = c => po.get(c) ?? 0; }
  else if (psUid) { src.open_po = `Purchase Request sheet ${M}`; poOf = c => ps.get(c)?.open_po ?? 0; }
  else missing.push('Open PO report is not uploaded');

  const priceOf = (c: string) => {
    const f = fc[0].get(c), fv = f && f.month_qty > 0 && f.month_value > 0 ? Math.round((f.month_value / f.month_qty) * 100) / 100 : null;
    const pos = (x: any): C.N => (x > 0 ? x : null), lp = pos(replen.get(c)?.last_purchase_price);
    const costs: [C.N, string][] = [[pos(ps.get(c)?.cost), 'Purchase Request sheet'], [pos(master.get(c)?.cost), 'Item Master'], [S.month_value_basis === 'cost' ? fv : null, 'Forecast value'], [lp, 'Last purchase price']];
    const cost = costs.find(x => x[0] !== null) ?? [null, null];
    return { lp, cost: cost[0] as C.N, cs: cost[1] as string | null, rrp: pos(master.get(c)?.rrp) ?? (S.min_price_is_rrp ? pos(replen.get(c)?.min_price) : null) ?? (S.month_value_basis === 'rrp' ? fv : null) };
  };
  const week = C.weekIndex(+day.slice(8));
  const planRow = (c: string, name: any, brand: any, cat: any, f: C.N[], a: C.N, n: Net, cur: C.N, o: C.N, cost: C.N, cs: any, rrp: C.N, lp: C.N, demo: number) => {
    const f3 = C.forecast3(f[0], f[1], f[2]), bal = C.balanceToBuy(f3, a, n.net, o), w = C.splitWeeks(f[0], S.week_pct);
    const next = week < 3 ? w[week + 1] : C.splitWeeks(f[1], S.week_pct)[0], urg = C.isUrgent(cur, w[week]);
    return [c, name ?? null, brand ?? null, brandKey(brand), cat ?? null, f[0], f[1], f[2], f3, a, n.o, n.p, n.c, n.e, n.net, n.s, cur, null, w[week], next, o, bal, cost, cs, C.totalValue(bal, cost), C.planStatus(bal), urg === null ? null : +urg, rrp, lp, null, demo];
  };
  const codes = new Set<string>(); for (const m of fc) for (const c of m.keys()) codes.add(c); for (const c of ps.keys()) codes.add(c);
  const plan: any[][] = [], items: any[][] = [];
  const info = (c: string) => { const a = master.get(c), b = fc[0].get(c) ?? fc[1].get(c) ?? fc[2].get(c), r = replen.get(c), p = ps.get(c); return { name: a?.name || b?.name || r?.name || p?.name, brand: a?.brand || b?.brand || r?.brand || p?.brand, cat: b?.category || a?.category || r?.category }; };
  for (const c of codes) { const i = info(c), p = priceOf(c); plan.push(planRow(c, i.name, i.brand, i.cat, fGet.map(g => g(c)), addKnown ? add.get(c) ?? 0 : null, netOf(c), curOf(c), poOf(c), p.cost, p.cs, p.rrp, p.lp, 0)); }
  const itemCodes = new Set([...codes, ...replen.keys(), ...master.keys(), ...stock.keys()]);
  for (const c of itemCodes) { const i = info(c), p = priceOf(c), r = replen.get(c); items.push([c, i.name ?? null, i.brand ?? null, brandKey(i.brand), i.cat ?? null, curOf(c), p.rrp, p.lp, r?.last_purchase_date ?? null, r?.last_supplier ?? null, p.cost, poOf(c), 0]); }
  for (const d of db.prepare('SELECT * FROM demo_inputs').all() as Row[]) {
    plan.push(planRow(d.item_code, d.name, d.brand, 'DEMO', [d.f0, d.f1, d.f2], d.additional, { o: d.opening, p: d.purchased, c: d.corporate, e: d.excluded, net: C.netStockIn(d.opening, d.purchased, d.corporate, d.excluded), s: 'demo' }, d.current, d.open_po, d.cost, 'DEMO', d.rrp, d.cost, 1));
    items.push([d.item_code, d.name, d.brand, brandKey(d.brand), 'DEMO', d.current, d.rrp, d.cost, null, null, d.cost, d.open_po, 1]);
  }
  const put = (t: string, cols: string, rows: any[][]) => {
    db.exec(`DROP TABLE IF EXISTS ${t}_new; CREATE TABLE ${t}_new(${cols})`);
    const n = cols.split(/,(?![^(]*\))/).length, ins = db.prepare(`INSERT INTO ${t}_new VALUES(${Array(n).fill('?').join(',')})`);
    for (let i = 0; i < rows.length; i += 2000) tx(db, () => { for (const r of rows.slice(i, i + 2000)) ins.run(...r); });
  };
  put('plan', PLAN_COLS, plan); put('items', ITEM_COLS, items);
  const meta = { day, month: M, months, built_at: C.nowIso(), week: week + 1, sources: src, missing: codes.size || missing.length < 4 ? missing : ['No data files are uploaded yet'], real_items: codes.size,
    dates: { stock: st?.key ?? null, replen: rp?.key ?? null, openpo: op?.key ?? null } };
  tx(db, () => {
    db.exec('DROP TABLE plan; ALTER TABLE plan_new RENAME TO plan; DROP TABLE items; ALTER TABLE items_new RENAME TO items;');
    db.prepare("INSERT INTO settings VALUES('plan_meta',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(meta));
  });
  return meta;
}
