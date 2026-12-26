import express, { type Request, type Response, type NextFunction } from 'express';
import { Worker } from 'node:worker_threads';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { connect, migrate, tx, getSettings, DATA_DIR, DEFAULT_SETTINGS, addDemo, deleteDemo } from './db.ts';
import { TYPES, brandKey } from './types.ts';
import { today, nowIso, addDays, addMonths } from './calc.ts';
import { parseNum } from './parse.ts';

const db = connect(); migrate(db);
type Row = Record<string, any>;
type User = { id: number; name: string; username: string; role: 'buyer' | 'head' | 'hod' | 'data' | 'viewer' | 'admin'; head_id: number | null; must_change: number };
type Rq = Request & { user: User; token: string };
const all = (sql: string, ...a: any[]) => db.prepare(sql).all(...a) as Row[];
const get = (sql: string, ...a: any[]) => db.prepare(sql).get(...a) as Row | undefined;
const run = (sql: string, ...a: any[]) => db.prepare(sql).run(...a);
class Err extends Error { code: number; extra?: any; constructor(code: number, m: string, extra?: any) { super(m); this.code = code; this.extra = extra; } }
const audit = (u: User | null, action: string, detail: unknown = null) => run('INSERT INTO audit(at,user_id,action,detail) VALUES(?,?,?,?)', nowIso(), u?.id ?? null, action, detail === null ? null : JSON.stringify(detail));

// ---------- passwords ----------
const hash = (pw: string) => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + crypto.scryptSync(pw, s, 64).toString('hex'); };
const verify = (pw: string, h: string) => { const [s, k] = h.split(':'); return crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); };
const checkPw = (p: any) => { if (typeof p !== 'string' || p.length < 8) throw new Err(400, 'The password must have at least 8 characters'); return p; };
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const DUMMY = hash(crypto.randomUUID());

// ---------- plan rebuild (one at a time, in a worker) ----------
let building: Promise<any> | null = null, again = false;
export function rebuild(): Promise<any> {
  if (building) { again = true; return building; }
  const once = () => new Promise<any>((ok, no) => { const w = new Worker(new URL('./plan-worker.ts', import.meta.url)); w.once('message', ok); w.once('error', no); });
  building = (async () => { let m; do { again = false; m = await once(); } while (again); return m; })().finally(() => { building = null; });
  return building;
}
const planMeta = () => { const r = get("SELECT value FROM settings WHERE key='plan_meta'"); return r ? JSON.parse(r.value) : null; };

const app = express();
app.disable('x-powered-by');
app.use((_q, s, n) => { s.setHeader('X-Content-Type-Options', 'nosniff'); s.setHeader('X-Frame-Options', 'DENY'); s.setHeader('Referrer-Policy', 'same-origin');
  s.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"); n(); });
const api = express.Router();
app.use('/api', (q, s, n) => { s.setHeader('Cache-Control', 'no-store'); if (q.method !== 'GET' && q.headers['x-app'] !== '1') { s.status(403).json({ error: 'Request blocked' }); return; } n(); }, api);
api.use(express.json({ limit: '5mb' }));

const cookie = (q: Request) => /(?:^|; )sid=([\w-]+)/.exec(q.headers.cookie ?? '')?.[1];
const start = (s: Response, uid: number) => { const t = crypto.randomBytes(32).toString('base64url'); run('DELETE FROM sessions WHERE expires<?', nowIso()); run('INSERT INTO sessions VALUES(?,?,?)', sha(t), uid, new Date(Date.now() + 12 * 36e5).toISOString()); s.setHeader('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`); };
const needsSetup = () => !get('SELECT 1 FROM users WHERE pw IS NOT NULL');
const local = (q: Request) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(q.socket.remoteAddress ?? '');
const tries = new Map<string, { n: number; t: number }>();

api.get('/session', (q, s) => { const t = cookie(q); const u = t && get('SELECT u.id,u.name,u.username,u.role,u.must_change FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1', sha(t), nowIso()); s.json({ setup: needsSetup(), user: u || null }); });
api.post('/setup', (q, s) => {
  if (!needsSetup()) throw new Err(403, 'Setup is already done'); if (!local(q)) throw new Err(403, 'Do the first setup on the computer that runs the app');
  const name = String(q.body.name ?? '').trim(), username = String(q.body.username ?? '').trim(); checkPw(q.body.password); if (!name || !/^[\w.@-]{3,60}$/.test(username)) throw new Err(400, 'Enter a name and a login name (3 or more letters or numbers, no spaces)');
  if (get('SELECT 1 FROM users WHERE username=?', username)) throw new Err(400, 'That login name belongs to a team member. Choose another one for the admin');
  const id = run("INSERT INTO users(name,username,role,pw) VALUES(?,?,'admin',?)", name, username, hash(q.body.password)).lastInsertRowid; start(s, Number(id)); s.json({ ok: true });
});
api.post('/login', (q, s) => {
  const name = String(q.body.username ?? '').trim(), k = name.toLowerCase() + '|' + q.socket.remoteAddress, t = tries.get(k);
  if (t && t.n >= 8 && Date.now() - t.t < 5 * 60e3) throw new Err(429, 'Too many attempts. Wait 5 minutes and try again');
  const u = get('SELECT * FROM users WHERE username=? AND active=1', name), ok = verify(String(q.body.password ?? ''), u?.pw ?? DUMMY);
  if (!u?.pw || !ok) { tries.set(k, { n: (t && Date.now() - t.t < 5 * 60e3 ? t.n : 0) + 1, t: Date.now() }); throw new Err(401, 'Login name or password is wrong'); }
  tries.delete(k); start(s, u.id); s.json({ ok: true });
});
api.post('/logout', (q, s) => { const t = cookie(q); if (t) run('DELETE FROM sessions WHERE token=?', sha(t)); s.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); s.json({ ok: true }); });

// ---------- everything below needs a login ----------
api.use((q0, _s, n) => {
  const q = q0 as Rq, t = cookie(q); const u = t && get('SELECT u.id,u.name,u.username,u.role,u.head_id,u.must_change FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1', sha(t), nowIso());
  if (!u) throw new Err(401, 'Please sign in'); q.user = u as User; q.token = sha(t as string);
  if (u.must_change && q.path !== '/password') throw new Err(403, 'Change your temporary password first'); n();
});
const role = (...r: string[]) => (q: Request, _s: Response, n: NextFunction) => { if (!r.includes((q as Rq).user.role)) throw new Err(403, 'Your role does not allow this'); n(); };
const noData = role('buyer', 'head', 'hod', 'viewer', 'admin');
const work = role('buyer', 'head', 'hod');
type H = (q: Rq, s: Response) => any;
const h = (fn: H) => async (q: Request, s: Response) => { const r = await fn(q as Rq, s); if (r !== undefined && !s.headersSent) s.json(r); };

api.post('/password', h(q => { const u = get('SELECT pw FROM users WHERE id=?', q.user.id)!; if (!verify(String(q.body.current ?? ''), u.pw)) throw new Err(400, 'The current password is wrong'); checkPw(q.body.password); if (q.body.password === q.body.current) throw new Err(400, 'Choose a different password');
  run('UPDATE users SET pw=?,must_change=0 WHERE id=?', hash(q.body.password), q.user.id); run('DELETE FROM sessions WHERE user_id=? AND token<>?', q.user.id, q.token); return { ok: true }; }));

/** SQL limiting rows to what this user may see. `col` is the buyer's user id column. */
const scope = (u: User, col: string): [string, any[]] => u.role === 'buyer' ? [`${col}=?`, [u.id]] : u.role === 'head' ? [`${col} IN(SELECT id FROM users WHERE head_id=? OR id=?)`, [u.id, u.id]] : u.role === 'data' ? ['0', []] : ['1', []];
const ENQ = `CASE WHEN e.status IS NULL THEN 'Not enquired' WHEN e.status IN('on_enquiry','on_hold') THEN 'On enquiry' WHEN e.status IN('po_sent','part_received','received') THEN 'PO sent' ELSE 'Quoted' END`;
const PLAN_FROM = `FROM plan p LEFT JOIN brand_handlers b ON b.brand_key=p.brand_key LEFT JOIN users u ON u.id=b.user_id LEFT JOIN users hd ON hd.id=u.head_id
 LEFT JOIN (SELECT item_code,status,MAX(id) id FROM enquiry_lines WHERE status<>'cancelled' AND (enquiry_date>=@since OR po_date>=@since) GROUP BY item_code) e ON e.item_code=p.item_code
 LEFT JOIN item_remarks r ON r.item_code=p.item_code`;
/** Label only: the EOL list never changes a quantity. A change made in the app wins over the uploaded file. */
const EOL = (col: string) => `NULLIF(COALESCE((SELECT x.status FROM eol_changes x WHERE x.item_code=${col}),(SELECT MAX(z.history) FROM f_eol z WHERE z.upload_id=(SELECT uid FROM eff_keys WHERE type='eol' ORDER BY key DESC LIMIT 1) AND z.item_code=${col} AND z.history LIKE '%EOL%')),'NONE')`;
const since = () => addDays(today(), -(getSettings(db).enquiry_days - 1));
const planFrom = () => PLAN_FROM.replaceAll('@since', `'${since()}'`);
const like = (s: string) => '%' + s.replace(/[\\%_]/g, '\\$&') + '%';
const words = (q: string, cols: string[], w: string[], a: any[]) => { for (const t of q.trim().split(/\s+/).filter(Boolean).slice(0, 8)) { w.push('(' + cols.map(c => `${c} LIKE ? ESCAPE '\\'`).join(' OR ') + ')'); cols.forEach(() => a.push(like(t))); } };
const str = (v: any) => (typeof v === 'string' ? v : '');
const page = (q: Request) => { const size = Math.min(500, Math.max(1, +str(q.query.size) || 100)), p = Math.max(1, Math.floor(+str(q.query.page)) || 1); return { size, off: (p - 1) * size, p }; };
const fresh = async () => { const m = planMeta(); if (!m || m.day !== today()) await rebuild(); };

api.get('/bootstrap', h(async q => {
  await fresh(); const u = q.user, S = getSettings(db), [w, a] = scope(u, 'l.buyer_id'); delete S.seeded; delete S.plan_meta;
  const n = Object.fromEntries(all(`SELECT l.status s, COUNT(*) n FROM enquiry_lines l WHERE ${w} GROUP BY l.status`, ...a).map(r => [r.s, r.n]));
  const mine = u.role === 'head' ? get("SELECT COUNT(*) n FROM enquiry_lines l JOIN users b ON b.id=l.buyer_id WHERE l.status='waiting_approval' AND b.head_id=?", u.id)!.n : u.role === 'hod' ? n.waiting_approval ?? 0 : 0;
  const notes: Row[] = [], returned = u.role === 'buyer' ? get("SELECT COUNT(*) n FROM enquiry_lines WHERE buyer_id=? AND status='quoted' AND approval_note IS NOT NULL", u.id)!.n : 0;
  if (mine) notes.push({ text: `${mine} line(s) waiting for your approval`, to: 'approvals' }); if (returned) notes.push({ text: `${returned} line(s) sent back by your head`, to: 'enquiries' });
  if (n.approved && u.role === 'buyer') notes.push({ text: `${n.approved} line(s) approved: confirm for SAP PO`, to: 'po' });
  if (['admin', 'hod', 'data'].includes(u.role)) for (const m of planMeta()?.missing ?? []) notes.push({ text: m, to: 'import' });
  return { user: u, settings: S, counts: { ...n, approvals: mine }, notes, today: today(), meta: planMeta(), users: all('SELECT id,name,role,head_id,active,demo FROM users ORDER BY id'), remarks: all("SELECT value FROM lists WHERE kind='daily_remark' ORDER BY pos,id").map(r => r.value),
    types: TYPES.map(t => ({ id: t.id, label: t.label, key: t.key, fields: t.fields.map(f => ({ k: f.k, label: f.label, req: !!f.req })) })), demo: !!get('SELECT 1 FROM demo_inputs') };
}));

// ---------- purchase plan ----------
const SORT: Record<string, string> = Object.fromEntries('item_code name brand f0 forecast3 additional current_stock this_week next_week open_po balance value unit_cost net'.split(' ').map(k => [k, 'p.' + k])); SORT.buyer = 'COALESCE(u.name,b.manager)'; SORT.enq = ENQ; SORT.remark = 'r.remark';
api.get('/plan', noData, h(async q => {
  await fresh(); const [sw, a] = scope(q.user, 'b.user_id'), w = [sw], Q = q.query, { size, off } = page(q);
  words(str(Q.q), ['p.item_code', 'p.name', 'p.brand'], w, a);
  if (Q.brand) { w.push('p.brand_key=?'); a.push(brandKey(Q.brand)); }
  if (Q.buyer === 'none') w.push('b.user_id IS NULL'); else if (Q.buyer) { w.push('b.user_id=?'); a.push(+str(Q.buyer)); }
  if (Q.head) { w.push('(u.head_id=? OR u.id=?)'); a.push(+str(Q.head), +str(Q.head)); }
  if (Q.status) { w.push('p.status=?'); a.push(str(Q.status)); } if (Q.urgent === '1') w.push('p.urgent=1'); if (Q.eol === '1') w.push(EOL('p.item_code') + ' IS NOT NULL');
  if (Q.nocost === '1') w.push('p.balance>0 AND p.value IS NULL' + (get('SELECT 1 FROM plan WHERE demo=0') ? ' AND p.demo=0' : '')); // same rule as the Home count
  if (Q.enq) { w.push(ENQ + '=?'); a.push(str(Q.enq)); }
  const where = 'WHERE ' + w.join(' AND '), from = planFrom(), sort = SORT[str(Q.sort)] ?? 'p.value', dir = Q.dir === 'asc' ? 'ASC' : 'DESC';
  const real = get('SELECT 1 FROM plan WHERE demo=0') ? 'p.demo=0' : '1', t = get(`SELECT COUNT(*) n, SUM(p.demo) demo, SUM(CASE WHEN ${real} THEN p.balance END) balance, SUM(CASE WHEN ${real} THEN p.value END) value ${from} ${where}`, ...a)!;
  return { total: t.n, sums: t, rows: all(`SELECT p.item_code,p.name,p.brand,p.f0,p.forecast3,p.additional,p.current_stock,p.this_week,p.next_week,p.open_po,p.balance,p.unit_cost,p.value,p.status,p.urgent,p.demo,p.rrp,${EOL('p.item_code')} eol,COALESCE(u.name,b.manager) buyer,hd.name head,${ENQ} enq,r.remark ${from} ${where} ORDER BY ${sort} IS NULL, ${sort} ${dir}, p.item_code LIMIT ? OFFSET ?`, ...a, size, off) };
}));
api.get('/plan/brands', noData, h(q => { const [w, a] = scope(q.user, 'b.user_id'); return all(`SELECT DISTINCT p.brand FROM plan p LEFT JOIN brand_handlers b ON b.brand_key=p.brand_key WHERE p.brand IS NOT NULL AND ${w} ORDER BY p.brand COLLATE NOCASE`, ...a).map(r => r.brand); }));
api.post('/plan/refresh', noData, h(async () => rebuild()));
const canItem = (u: User, code: string) => { const [w, a] = scope(u, 'b.user_id'); return get(`SELECT i.*, b.user_id buyer_id, COALESCE(u.name,b.manager) buyer FROM items i LEFT JOIN brand_handlers b ON b.brand_key=i.brand_key LEFT JOIN users u ON u.id=b.user_id WHERE i.item_code=? AND ${w}`, code, ...a); };
api.get('/plan/breakdown', noData, h(q => {
  const c = str(q.query.code), i = canItem(q.user, c), p = get('SELECT * FROM plan WHERE item_code=?', c); if (!i || !p) throw new Err(404, 'Item not found in your brands');
  const m = planMeta(), uid = get("SELECT uid FROM eff_keys WHERE type='forecast' AND key=?", m.month)?.uid;
  return { row: p, eol: get(`SELECT ${EOL('?1')} e`, c)!.e, buyer: i.buyer, meta: m, additions: uid && !p.demo ? all('SELECT add_date,qty FROM f_addition WHERE upload_id=? AND item_code=? AND qty<>0 ORDER BY add_date', uid, c) : [],
    pos: p.demo ? [] : all("SELECT f.doc_num,f.posting_date,f.vendor,f.remaining FROM f_openpo f WHERE f.upload_id=(SELECT uid FROM eff_keys WHERE type='openpo' ORDER BY key DESC LIMIT 1) AND f.item_code=? AND f.remaining>0 AND UPPER(COALESCE(f.row_status,'O')) IN('O','OPEN')", c),
    lines: all('SELECT l.id,l.enquiry_date,l.qty,l.status,l.po_number FROM enquiry_lines l WHERE l.item_code=? ORDER BY l.id DESC LIMIT 10', c) };
}));
const setRemark = (code: string, remark: string | null, u: User) => remark ? run('INSERT INTO item_remarks VALUES(?,?,?,?) ON CONFLICT(item_code) DO UPDATE SET remark=excluded.remark,user_id=excluded.user_id,at=excluded.at', code, remark, u.id, nowIso()) : run('DELETE FROM item_remarks WHERE item_code=?', code);
const okRemark = (r: any) => { if (r === null || r === '') return null; if (!get("SELECT 1 FROM lists WHERE kind='daily_remark' AND value=?", String(r))) throw new Err(400, 'Choose a remark from the list'); return String(r); };
api.post('/plan/remark', work, h(q => {
  const c = str(q.body.code), r = okRemark(q.body.remark); if (!canItem(q.user, c)) throw new Err(404, 'Item not found in your brands');
  tx(db, () => { setRemark(c, r, q.user); const l = get("SELECT id FROM enquiry_lines WHERE item_code=? AND status NOT IN('received','cancelled') ORDER BY id DESC LIMIT 1", c); if (l) { run('UPDATE enquiry_lines SET daily_remark=?,updated_at=? WHERE id=?', r, nowIso(), l.id); hist(l.id, q.user, 'Daily remark', r ?? 'cleared'); } }); return { ok: true };
}));

// ---------- enquiries ----------
const hist = (line: number, u: User, action: string, detail: unknown = null) => run('INSERT INTO line_history(line_id,at,user_id,action,detail) VALUES(?,?,?,?,?)', line, nowIso(), u.id, action, detail === null ? null : String(detail));
const LINE = `SELECT l.*, b.name buyer, b.head_id, hd.name head, s.name supplier, i.open_po, i.in_stock stock_now, ap.name approver,
 (SELECT COUNT(*) FROM quotes q WHERE q.line_id=l.id) quotes, (SELECT MIN(price) FROM quotes q WHERE q.line_id=l.id) best_price, (SELECT s2.name FROM quotes q JOIN suppliers s2 ON s2.id=q.supplier_id WHERE q.line_id=l.id AND q.price IS NOT NULL ORDER BY q.price LIMIT 1) best_supplier,
 (SELECT q.reply FROM quotes q WHERE q.line_id=l.id AND q.supplier_id=l.supplier_id) chosen_reply
 FROM enquiry_lines l JOIN users b ON b.id=l.buyer_id LEFT JOIN users hd ON hd.id=b.head_id LEFT JOIN suppliers s ON s.id=l.supplier_id LEFT JOIN items i ON i.item_code=l.item_code LEFT JOIN users ap ON ap.id=l.approved_by`;
const warn = (l: Row) => { const w: string[] = [], m = (n: number) => 'QAR ' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (l.final_price && l.last_price && l.final_price > l.last_price) w.push(`Price ${m(l.final_price)} is above last purchase price ${m(l.last_price)}`);
  if (l.final_price && l.rrp && l.final_price >= l.rrp) w.push(`Price ${m(l.final_price)} is at or above RRP ${m(l.rrp)}`);
  if (l.open_po > 0 && !l.po_number) w.push(`Item already has ${l.open_po} on an open PO`); if (l.chosen_reply === 'not_available') w.push('The chosen supplier replied "Not available"'); return w; };
const seeLine = (u: User, id: any) => { const [w, a] = scope(u, 'l.buyer_id'), l = get(`${LINE} WHERE l.id=? AND ${w}`, +id || 0, ...a); if (!l) throw new Err(404, 'Enquiry line not found, or it belongs to another buyer'); return l; };
const pub = (l: Row) => ({ ...l, code: 'ENQ-' + String(l.enquiry_id).padStart(3, '0'), warnings: warn(l) });
api.post('/enquiries', work, h(q => {
  const want: { code: string; qty: any }[] = Array.isArray(q.body.items) ? q.body.items.slice(0, 500) : []; if (!want.length) throw new Err(400, 'Choose at least one item');
  const lines: Row[] = [], warns: string[] = [];
  for (const it of want) {
    const i = canItem(q.user, String(it.code)); if (!i) throw new Err(403, `${it.code}: not in your brands`);
    if (!i.buyer_id) throw new Err(400, `${it.code}: brand "${i.brand ?? 'blank'}" has no buyer. Add it in Admin, Brand Handlers`);
    const p = get('SELECT balance,f0,rrp FROM plan WHERE item_code=?', it.code), qty = parseNum(it.qty) ?? p?.balance; if (!(qty! > 0)) throw new Err(400, `${it.code}: enter a quantity above zero`);
    const eol = get(`SELECT ${EOL('?1')} e`, it.code)!.e; if (eol) warns.push(`${it.code}: ${eol}, end of life. Stop ordering this item`);
    if (i.open_po > 0) warns.push(`${it.code}: already has ${i.open_po} on an open PO`);
    const o = get("SELECT enquiry_id,status FROM enquiry_lines WHERE item_code=? AND status NOT IN('cancelled','received','po_sent','part_received') LIMIT 1", it.code); if (o) warns.push(`${it.code}: already in ENQ-${String(o.enquiry_id).padStart(3, '0')}`);
    lines.push({ ...i, qty, f0: p?.f0 ?? null });
  }
  if (warns.length && !q.body.confirm) return { needConfirm: warns };
  const id = tx(db, () => {
    const e = Number(run('INSERT INTO enquiries(created_by,created_at) VALUES(?,?)', q.user.id, nowIso()).lastInsertRowid), at = nowIso();
    for (const l of lines) { const rm = get('SELECT remark FROM item_remarks WHERE item_code=?', l.item_code)?.remark ?? null;
      const n = run("INSERT INTO enquiry_lines(enquiry_id,item_code,item_name,brand,buyer_id,enquiry_date,qty,stock,last_price,rrp,forecast_qty,status,added_at,updated_at,daily_remark,demo) VALUES(?,?,?,?,?,?,?,?,?,?,?,'on_enquiry',?,?,?,?)", e, l.item_code, l.name, l.brand, l.buyer_id, today(), l.qty, l.in_stock, l.last_price, l.rrp, l.f0, at, at, rm, l.demo).lastInsertRowid;
      hist(Number(n), q.user, 'Enquiry created', `Qty ${l.qty}`); }
    return e;
  });
  return { id, code: 'ENQ-' + String(id).padStart(3, '0'), lines: lines.length };
}));
api.get('/lines', noData, h(q => {
  const [sw, a] = scope(q.user, 'l.buyer_id'), w = [sw], Q = q.query, { size, off } = page(q);
  words(str(Q.q), ['l.item_code', 'l.item_name', 'l.brand', "COALESCE(l.po_number,'')", "COALESCE(s.name,'')"], w, a);
  if (Q.status) { const st = str(Q.status).split(','); w.push(`l.status IN(${st.map(() => '?')})`); a.push(...st); }
  if (Q.buyer) { w.push('l.buyer_id=?'); a.push(+str(Q.buyer)); } if (Q.supplier) { w.push('l.supplier_id=?'); a.push(+str(Q.supplier)); }
  if (Q.approver === '1' && q.user.role === 'head') { w.push('b.head_id=?'); a.push(q.user.id); }
  const where = ' WHERE ' + w.join(' AND ');
  return { total: get(`SELECT COUNT(*) n FROM enquiry_lines l JOIN users b ON b.id=l.buyer_id LEFT JOIN suppliers s ON s.id=l.supplier_id${where}`, ...a)!.n, rows: all(`${LINE}${where} ORDER BY l.id DESC LIMIT ? OFFSET ?`, ...a, size, off).map(pub) };
}));
api.get('/lines/:id', noData, h(q => { const l = seeLine(q.user, q.params.id); return { line: pub(l), quotes: all('SELECT q.*,s.name supplier,u.name by FROM quotes q JOIN suppliers s ON s.id=q.supplier_id LEFT JOIN users u ON u.id=q.user_id WHERE q.line_id=? ORDER BY q.price IS NULL,q.price,s.name', l.id), history: all('SELECT h.*,u.name user FROM line_history h LEFT JOIN users u ON u.id=h.user_id WHERE h.line_id=? ORDER BY h.id DESC', l.id) }; }));

const canWrite = (u: User, l: Row) => { if (!['buyer', 'head', 'hod'].includes(u.role)) throw new Err(403, 'Your role does not allow this'); return l; };
/** Keeps On enquiry / Quoted in step with the replies that exist. */
const syncQuoted = (id: number, u: User) => { const l = get('SELECT status FROM enquiry_lines WHERE id=?', id)!, has = !!get("SELECT 1 FROM quotes WHERE line_id=? AND reply<>'not_available'", id); const to = has ? 'quoted' : 'on_enquiry'; if (['on_enquiry', 'quoted'].includes(l.status) && l.status !== to) { run('UPDATE enquiry_lines SET status=? WHERE id=?', to, id); hist(id, u, 'Status', `${l.status} > ${to}`); } };
const saveQuote = (line: number, sup: number, reply: string, price: number | null, u: User) => {
  const at = nowIso(); run('INSERT INTO quotes(line_id,supplier_id,reply,price,at,user_id) VALUES(?,?,?,?,?,?) ON CONFLICT(line_id,supplier_id) DO UPDATE SET reply=excluded.reply,price=excluded.price,at=excluded.at,user_id=excluded.user_id', line, sup, reply, price, at, u.id);
  run('UPDATE enquiry_lines SET last_quote_at=?,updated_at=? WHERE id=?', at, at, line); hist(line, u, 'Supplier reply', `${get('SELECT name FROM suppliers WHERE id=?', sup)?.name}: ${reply === 'price' ? 'QAR ' + price : reply === 'available' ? 'Available' : 'Not available'}`); syncQuoted(line, u);
};
api.patch('/lines/:id', work, h(q => {
  const l = canWrite(q.user, seeLine(q.user, q.params.id)), B = q.body, set: Row = {}, notes: string[] = [];
  if ('qty' in B) { const n = parseNum(B.qty); if (!(n! > 0)) throw new Err(400, 'Quantity must be above zero'); set.qty = n; }
  if ('final_price' in B) { const n = parseNum(B.final_price); if (n === undefined || (n !== null && n <= 0)) throw new Err(400, 'Final price must be a number above zero'); set.final_price = n; }
  if ('supplier_id' in B) { if (B.supplier_id && !get('SELECT 1 FROM suppliers WHERE id=? AND demo=?', +B.supplier_id, l.demo)) throw new Err(400, l.demo ? 'Use a DEMO supplier for DEMO items' : 'Use a real supplier for real items'); set.supplier_id = +B.supplier_id || null; }
  if ('daily_remark' in B) set.daily_remark = okRemark(B.daily_remark);
  for (const k of ['additional_remarks', 'new_arrival']) if (k in B) set[k] = String(B[k] ?? '').slice(0, 500) || null;
  for (const k of Object.keys(set)) { if (set[k] === l[k]) delete set[k]; else notes.push(`${k.replaceAll('_', ' ')}: ${k === 'supplier_id' ? (l.supplier ?? '-') + ' > ' + (get('SELECT name FROM suppliers WHERE id=?', set[k])?.name ?? '-') : `${l[k] ?? '-'} > ${set[k] ?? '-'}`}`); }
  if (!notes.length) return pub(l);
  tx(db, () => {
    const price = 'final_price' in set ? set.final_price : l.final_price, sup = 'supplier_id' in set ? set.supplier_id : l.supplier_id;
    if ('final_price' in set || 'supplier_id' in set) set.decision_at = price && sup ? nowIso() : null;
    set.updated_at = nowIso(); const ks = Object.keys(set); run(`UPDATE enquiry_lines SET ${ks.map(k => k + '=?').join(',')} WHERE id=?`, ...ks.map(k => set[k]), l.id); hist(l.id, q.user, 'Edited', notes.join('; '));
    if ('daily_remark' in set) setRemark(l.item_code, set.daily_remark, q.user);
    if (price && sup && ['on_enquiry', 'quoted'].includes(l.status) && !get("SELECT 1 FROM quotes WHERE line_id=? AND supplier_id=?", l.id, sup)) saveQuote(l.id, sup, 'price', price, q.user);
  });
  return pub(seeLine(q.user, l.id));
}));
export const parseReply = (raw: any): { reply: string; price: number | null } | null | undefined => {
  const s = String(raw ?? '').trim(); if (!s) return null; const n = parseNum(s.replace(/\s*(qar|qr)\.?$/i, '')); if (n) return n > 0 ? { reply: 'price', price: n } : undefined;
  const k = s.toUpperCase().replace(/[^A-Z]/g, ''); if (['NO', 'NA', 'NOTAVAILABLE', 'OUTOFSTOCK', 'NOSTOCK'].includes(k)) return { reply: 'not_available', price: null }; if (['AVAILABLE', 'YES', 'AVL', 'INSTOCK'].includes(k)) return { reply: 'available', price: null }; return undefined;
};
api.post('/quotes', work, h(q => {
  const sup = get('SELECT * FROM suppliers WHERE id=? AND active=1', +q.body.supplier_id || 0); if (!sup) throw new Err(400, 'Choose a supplier'); const R: Row[] = Array.isArray(q.body.replies) ? q.body.replies.slice(0, 1000) : [], bad: Row[] = []; let saved = 0;
  const ready = R.flatMap(r => { try { const l = canWrite(q.user, seeLine(q.user, r.line_id)); if (!['on_enquiry', 'quoted'].includes(l.status)) throw new Err(400, 'Already sent for approval'); if (l.demo !== sup.demo) throw new Err(400, l.demo ? 'Use a DEMO supplier for DEMO items' : 'Use a real supplier for real items'); const p = parseReply(r.raw); if (p === undefined) throw new Err(400, `"${String(r.raw).slice(0, 30)}" is not a price, Available, NO or NA`); return p ? [{ id: l.id, ...p }] : []; } catch (e: any) { bad.push({ line_id: r.line_id, error: e.message }); return []; } });
  tx(db, () => { for (const r of ready) { saveQuote(r.id, sup.id, r.reply, r.price, q.user); saved++; } }); return { saved, failed: bad };
}));
api.delete('/quotes/:id', work, h(q => { const r = get('SELECT * FROM quotes WHERE id=?', +q.params.id || 0); if (!r) throw new Err(404, 'Reply not found'); const l = canWrite(q.user, seeLine(q.user, r.line_id)); if (!['on_enquiry', 'quoted'].includes(l.status)) throw new Err(400, 'Already sent for approval'); if (l.supplier_id === r.supplier_id) throw new Err(400, 'This supplier is chosen. Choose another supplier first');
  tx(db, () => { run('DELETE FROM quotes WHERE id=?', r.id); hist(l.id, q.user, 'Supplier reply removed', get('SELECT name FROM suppliers WHERE id=?', r.supplier_id)?.name); syncQuoted(l.id, q.user); }); return { ok: true }; }));

const ACT: Record<string, { to?: string; label: string }> = { submit: { to: 'waiting_approval', label: 'Sent for approval' }, recall: { to: 'quoted', label: 'Taken back from approval' }, approve: { to: 'approved', label: 'Approved' }, reject: { to: 'quoted', label: 'Sent back' }, ready: { to: 'ready_for_po', label: 'Ready for SAP PO' }, unready: { to: 'approved', label: 'Moved back to Approved' },
  log_po: { to: 'po_sent', label: 'PO logged' }, unlog_po: { to: 'ready_for_po', label: 'PO log removed' }, hold: { to: 'on_hold', label: 'On hold' }, resume: { label: 'Resumed' }, cancel: { to: 'cancelled', label: 'Cancelled' }, reassign: { label: 'Reassigned' } };
api.post('/lines/action', work, h(q => {
  const u = q.user, A = String(q.body.action), act = ACT[A], ids: number[] = [...new Set<number>((q.body.ids ?? []).map(Number))].slice(0, 500), note = String(q.body.note ?? '').trim().slice(0, 500) || null; if (!act || !ids.length) throw new Err(400, 'Choose at least one line');
  if (['approve', 'reject'].includes(A) && !['head', 'hod'].includes(u.role)) throw new Err(403, 'Only the buyer\'s head or the HOD can approve'); if (A === 'reassign' && u.role !== 'hod') throw new Err(403, 'Only the HOD can reassign');
  if (['reject', 'cancel'].includes(A) && !note) throw new Err(400, 'Write a reason'); const po = String(q.body.po_number ?? '').trim().slice(0, 40), date = str(q.body.po_date) || today(); if (A === 'log_po' && (!po || !/^\d{4}-\d\d-\d\d$/.test(date) || date > today())) throw new Err(400, 'Enter the SAP PO number and a date that is not in the future');
  const to = A === 'reassign' ? get("SELECT * FROM users WHERE id=? AND active=1 AND role IN('buyer','head')", +q.body.buyer_id || 0) : null; if (A === 'reassign' && !to) throw new Err(400, 'Choose a buyer');
  const ls = ids.map(i => canWrite(u, seeLine(u, i)));
  if (A === 'submit' && !q.body.confirm) { const w = ls.flatMap(l => warn(l).map(x => `${l.item_code}: ${x}`)); if (w.length) return { needConfirm: w }; }
  const done: number[] = [], failed: Row[] = [];
  for (const l of ls) try { tx(db, () => {
    const at = nowIso(), set: Row = { updated_at: at }; let detail = note;
    const from: Record<string, string[]> = { submit: ['quoted'], recall: ['waiting_approval'], approve: ['waiting_approval'], reject: ['waiting_approval', 'approved'], ready: ['approved'], unready: ['ready_for_po'], log_po: ['ready_for_po'], unlog_po: ['po_sent'], resume: ['on_hold'] };
    if (from[A] && !from[A].includes(l.status)) throw new Err(400, `Not possible while the line is "${l.status.replaceAll('_', ' ')}"`);
    if (['approve', 'reject'].includes(A) && (l.buyer_id === u.id || (u.role === 'head' && l.head_id !== u.id))) throw new Err(403, 'Only this buyer\'s own head or the HOD can do this');
    if (act.to) set.status = act.to; if (A === 'resume') set.status = l.hold_prev; if (A === 'hold') set.hold_prev = l.status;
    if (A === 'submit') { set.submitted_at = at; set.approval_note = null; } if (A === 'approve') { set.approved_by = u.id; set.approved_at = at; set.approval_note = note; } if (A === 'reject') { set.approval_note = note; set.approved_by = null; set.approved_at = null; }
    if (A === 'log_po') { const n = parseNum(q.body.po_qty); set.po_number = po; set.po_qty = ls.length === 1 && n! > 0 ? n : l.qty; set.po_date = date; set.po_logged_at = at; detail = `PO ${po}, qty ${set.po_qty}, ${date.split('-').reverse().join('/')}`; }
    if (A === 'unlog_po') { detail = `PO ${l.po_number} removed`; set.po_number = null; set.po_qty = null; set.po_date = null; set.po_logged_at = null; }
    if (A === 'reassign') { set.buyer_id = to!.id; detail = `${l.buyer} > ${to!.name}`; }
    const ks = Object.keys(set); run(`UPDATE enquiry_lines SET ${ks.map(k => k + '=?').join(',')} WHERE id=?`, ...ks.map(k => set[k]), l.id); hist(l.id, u, act.label, detail); }); done.push(l.id);
  } catch (e: any) { failed.push({ id: l.id, item: l.item_code, error: String(e.message).replace(/^RULE: /, '') }); }
  return { done, failed, label: act.label };
}));

// ---------- home ----------
api.get('/home', noData, h(async q => {
  await fresh(); const [pw, pa] = scope(q.user, 'b.user_id'), [lw, la] = scope(q.user, 'l.buyer_id'), J = 'FROM plan p LEFT JOIN brand_handlers b ON b.brand_key=p.brand_key LEFT JOIN users u ON u.id=b.user_id';
  const hasReal = !!get('SELECT 1 FROM plan WHERE demo=0'), d = hasReal ? ' AND p.demo=0' : '';
  return { demoOnly: !hasReal, meta: planMeta(), plan: get(`SELECT COUNT(*) items, SUM(p.status='To buy') tobuy, SUM(p.balance) qty, SUM(p.value) value, SUM(p.urgent) urgent, SUM(p.status='Covered') covered, SUM(p.status='No data') nodata, SUM(p.balance>0 AND p.value IS NULL) nocost, SUM(p.urgent IS NULL) nourgent ${J} WHERE ${pw}${d}`, ...pa),
    status: Object.fromEntries(all(`SELECT l.status s,COUNT(*) n FROM enquiry_lines l WHERE ${lw} GROUP BY 1`, ...la).map(r => [r.s, r.n])),
    enquired: get(`SELECT COUNT(*) n ${planFrom()} WHERE ${pw}${d} AND p.status='To buy' AND e.id IS NOT NULL`, ...pa)!.n,
    buyers: all(`SELECT COALESCE(u.name,b.manager,'No buyer') name, b.user_id id, SUM(p.status='To buy') items, SUM(p.value) value ${J} WHERE ${pw}${d} GROUP BY 1,2 HAVING items>0 ORDER BY items DESC LIMIT 12`, ...pa),
    brands: all(`SELECT p.brand name, SUM(p.status='To buy') items, SUM(p.value) value ${J} WHERE ${pw}${d} GROUP BY p.brand_key HAVING value>0 ORDER BY value DESC LIMIT 10`, ...pa),
    heads: all(`SELECT COALESCE(hd.name,'No head') name, COUNT(*) n, SUM(l.qty*l.final_price) value, MIN(l.submitted_at) oldest FROM enquiry_lines l JOIN users b ON b.id=l.buyer_id LEFT JOIN users hd ON hd.id=b.head_id WHERE l.status='waiting_approval' AND ${lw} GROUP BY 1 ORDER BY n DESC`, ...la),
    pending: all(`${LINE} WHERE l.status='waiting_approval' AND ${lw} ORDER BY l.submitted_at LIMIT 8`, ...la).map(pub) };
}));

// ---------- items, suppliers ----------
api.get('/items', noData, h(q => {
  const [sw, a] = scope(q.user, 'b.user_id'), w = [sw], { size, off } = page(q); words(str(q.query.q), ['i.item_code', 'i.name', 'i.brand'], w, a); if (q.query.brand) { w.push('i.brand_key=?'); a.push(brandKey(q.query.brand)); }
  const J = `FROM items i LEFT JOIN brand_handlers b ON b.brand_key=i.brand_key LEFT JOIN users u ON u.id=b.user_id WHERE ${w.join(' AND ')}`, S: Row = { item_code: 'i.item_code', name: 'i.name', brand: 'i.brand', in_stock: 'i.in_stock', last_price: 'i.last_price', rrp: 'i.rrp', open_po: 'i.open_po', last_purchase_date: 'i.last_purchase_date' }, s = S[str(q.query.sort)] ?? 'i.item_code', d = q.query.dir === 'desc' ? 'DESC' : 'ASC';
  return { total: get(`SELECT COUNT(*) n ${J}`, ...a)!.n, rows: all(`SELECT i.*,COALESCE(u.name,b.manager) buyer ${J} ORDER BY ${s} IS NULL, ${s} ${d} LIMIT ? OFFSET ?`, ...a, size, off) };
}));
api.get('/suppliers', noData, h(q => { const w: string[] = ['1'], a: any[] = []; words(str(q.query.q), ['s.name', "COALESCE(s.code,'')", "COALESCE(s.contact,'')"], w, a); return all(`SELECT s.*,(SELECT COUNT(*) FROM quotes q WHERE q.supplier_id=s.id) replies,(SELECT COUNT(*) FROM enquiry_lines l WHERE l.supplier_id=s.id AND l.po_number IS NOT NULL) pos FROM suppliers s WHERE ${w.join(' AND ')} ORDER BY s.demo, s.name COLLATE NOCASE LIMIT 3000`, ...a); }));
const supWrite = role('buyer', 'head', 'hod', 'admin'), supVals = (b: Row) => { const n = String(b.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 150); if (!n) throw new Err(400, 'Enter the supplier name'); return [n, ...['contact', 'phone', 'email', 'notes', 'code'].map(k => String(b[k] ?? '').trim().slice(0, 300) || null)]; };
const uniq = <T>(m: string, f: () => T) => { try { return f(); } catch (e: any) { if (/UNIQUE/.test(e.message)) throw new Err(400, m); throw e; } };
api.post('/suppliers', supWrite, h(q => { const id = Number(uniq('This supplier name or code already exists', () => run('INSERT INTO suppliers(name,contact,phone,email,notes,code) VALUES(?,?,?,?,?,?)', ...supVals(q.body))).lastInsertRowid); audit(q.user, 'Supplier added', q.body.name); return { id }; }));
api.put('/suppliers/:id', supWrite, h(q => { uniq('This supplier name or code already exists', () => run('UPDATE suppliers SET name=?,contact=?,phone=?,email=?,notes=?,code=?,active=? WHERE id=?', ...supVals(q.body), q.body.active === 0 ? 0 : 1, +q.params.id)); audit(q.user, 'Supplier edited', q.body.name); return { ok: true }; }));
api.post('/suppliers/from-uploads', role('hod', 'admin'), h(q => { const r = run("INSERT OR IGNORE INTO suppliers(name) SELECT DISTINCT TRIM(v) FROM (SELECT vendor v FROM f_openpo WHERE upload_id=(SELECT uid FROM eff_keys WHERE type='openpo' ORDER BY key DESC LIMIT 1) UNION SELECT last_supplier FROM f_replen WHERE upload_id=(SELECT uid FROM eff_keys WHERE type='replen' ORDER BY key DESC LIMIT 1)) WHERE TRIM(COALESCE(v,''))<>''"); audit(q.user, 'Suppliers added from uploads', Number(r.changes)); return { added: Number(r.changes) }; }));

// ---------- imports ----------
const importer = role('data', 'admin', 'hod'), LIMIT = 200 * 1024 * 1024;
type Job = { id: string; user: number; filename: string; worker: Worker; wait: Map<number, [(v: any) => void, (e: any) => void]>; n: number; used: number; state: string; progress: any; result: any; error?: string };
const jobs = new Map<string, Job>();
const ask = (j: Job, op: string, m: Row = {}) => new Promise<any>((ok, no) => { j.used = Date.now(); const id = ++j.n; j.wait.set(id, [ok, no]); j.worker.postMessage({ id, op, ...m }); });
const close = (j: Job) => { jobs.delete(j.id); j.worker.terminate(); };
setInterval(() => { for (const j of jobs.values()) if (j.state !== 'committing' && Date.now() - j.used > 30 * 60e3) close(j); }, 60e3).unref();
const job = (q: Rq) => { const j = jobs.get(String(q.params.id)); if (!j || j.user !== q.user.id) throw new Err(404, 'This upload has expired. Choose the file again'); return j; };
api.post('/imports', importer, h(async q => {
  const filename = path.basename(decodeURIComponent(String(q.headers['x-filename'] ?? ''))).slice(0, 200); if (!/\.(xlsx|xls|csv)$/i.test(filename)) throw new Err(400, 'Only XLSX, XLS and CSV files can be uploaded'); if (+(q.headers['content-length'] ?? 0) > LIMIT) throw new Err(413, 'The file is larger than 200 MB'); if (jobs.size >= 20) { const old = [...jobs.values()].filter(j => j.state === 'done').sort((x, y) => x.used - y.used)[0]; if (old) close(old); } // finished uploads make room
  if (jobs.size >= 20) throw new Err(429, 'Too many files are open. Import or remove some first');
  const id = crypto.randomUUID(), file = path.join(DATA_DIR, 'uploads', id); let size = 0;
  try {
    const out = fs.createWriteStream(file); for await (const c of q) { size += c.length; if (size > LIMIT) { out.destroy(); throw new Err(413, 'The file is larger than 200 MB'); } if (!out.write(c)) await new Promise(r => out.once('drain', r)); } await new Promise<void>((r, x) => { out.once('error', x); out.end(() => r()); });
    if (!size) throw new Err(400, 'The file is empty');
    const worker = new Worker(new URL('./import-worker.ts', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 6144 } }), j: Job = { id, user: q.user.id, filename, worker, wait: new Map(), n: 0, used: Date.now(), state: 'open', progress: null, result: null }; jobs.set(id, j);
    worker.on('message', (m: any) => { if (m.progress) { j.progress = m.progress; return; } const w = j.wait.get(m.id); j.wait.delete(m.id); if (m.error) w?.[1](new Err(400, m.error)); else w?.[0](m.result); });
    worker.on("error", (e: any) => { for (const w of j.wait.values()) w[1](new Err(400, /memory/i.test(e.message) ? 'This file is too large to open. Save it as CSV or split it' : e.message)); jobs.delete(id); });
    try { return { id, filename, size, sheets: await ask(j, 'parse', { path: file, filename }) }; } catch (e) { close(j); throw e; }
  } finally { fs.rm(file, { force: true }, () => {}); }
}));
const cfgOf = (b: Row) => ({ sheet: String(b.sheet), type: String(b.type), headerRow: Math.max(0, +b.headerRow || 0), key: String(b.key ?? ''), baseMode: b.baseMode === 'overwrite' ? 'overwrite' : 'missing', mapping: Object.fromEntries(Object.entries(b.mapping ?? {}).filter(([k, v]) => TYPES.find(t => t.id === b.type)?.fields.some(f => f.k === k) && Number.isInteger(v) && (v as number) >= 0)) });
const knownType = (t: any) => { if (!TYPES.some(x => x.id === t)) throw new Err(400, 'Choose what this sheet contains'); };
api.post('/imports/:id/describe', importer, h(q => { knownType(q.body.type); return ask(job(q), 'describe', { sheet: String(q.body.sheet), type: q.body.type }); }));
api.post('/imports/:id/preview', importer, h(q => { knownType(q.body.type); return ask(job(q), 'preview', { cfg: cfgOf(q.body) }); }));
api.post('/imports/:id/commit', importer, h(q => {
  const j = job(q); if (j.state !== 'open') throw new Err(400, 'This file is already being imported'); const cfgs = (q.body.sheets ?? []).map(cfgOf); if (!cfgs.length) throw new Err(400, 'Choose at least one sheet'); cfgs.forEach((c: Row) => knownType(c.type));
  if (cfgs.some((c: Row) => c.type === 'base') && !q.body.confirmBase) throw new Err(400, 'Confirm that you want to apply the Brand Handlers sheet'); if (cfgs.some((c: Row) => c.type === 'base') && q.user.role === 'data') throw new Err(403, 'Only the admin or HOD can apply Brand Handlers');
  j.state = 'committing'; ask(j, 'commit', { cfgs, user: q.user.id }).then(async r => { j.state = 'recalculating'; await rebuild(); j.result = r; j.state = 'done'; audit(q.user, 'Import', { file: j.filename, r }); }).catch(async e => { j.error = e.message; j.state = 'failed'; await rebuild().catch(() => {}); }).finally(() => { j.worker.terminate(); j.used = Date.now(); }); return { ok: true };
}));
api.get('/imports/:id', importer, h(q => { const j = job(q); return { state: j.state, progress: j.progress, result: j.result, error: j.error }; }));
api.delete('/imports/:id', importer, h(q => { const j = job(q); if (['committing', 'recalculating'].includes(j.state)) throw new Err(400, 'The import is running'); close(j); return { ok: true }; }));
api.get('/data-status', role('data', 'admin', 'hod', 'head', 'viewer', 'buyer'), h(() => {
  const d = today(), y = addDays(d, -1), next = addMonths(d.slice(0, 7), 1); const rows = TYPES.filter(t => t.id !== 'supplier').map(t => {
    const k = get('SELECT MAX(key) k FROM eff_keys WHERE type=?', t.id)?.k ?? null, u = get("SELECT u.*,x.name by FROM uploads u LEFT JOIN users x ON x.id=u.uploaded_by WHERE u.type=? AND u.status='active' ORDER BY u.id DESC LIMIT 1", t.id);
    const need = t.id === 'itemmaster' ? addDays(d, -7) : t.id === 'eol' ? addDays(d, -30) : t.id === 'forecast' ? next : t.id === 'plansheet' ? d.slice(0, 7) : y;
    return { id: t.id, label: t.label, latest: t.id === 'base' ? null : k, last_upload: u?.uploaded_at ?? null, by: u?.by ?? null, file: u?.filename ?? null, need: t.id === 'base' ? null : need, ok: t.id === 'base' ? true : k !== null && k >= need, inapp: t.id === 'base' ? get('SELECT COUNT(*) n FROM brand_handlers WHERE demo=0')!.n : undefined };
  });
  const uid = (t: string) => get('SELECT uid,key FROM eff_keys WHERE type=? ORDER BY key DESC LIMIT 1', t), a = uid('replen'), b = uid('openpo');
  return { rows, recon: a && b ? { replen: get('SELECT SUM(open_po_qty) n FROM f_replen WHERE upload_id=?', a.uid)!.n ?? 0, openpo: get("SELECT SUM(remaining) n FROM f_openpo WHERE upload_id=? AND UPPER(COALESCE(row_status,'O')) IN('O','OPEN')", b.uid)!.n ?? 0, rdate: a.key, odate: b.key } : null,
    uploads: all('SELECT u.id,u.type,u.key,u.filename,u.sheet,u.status,u.counts,u.uploaded_at,u.undone_at,x.name by,y.name undone_by FROM uploads u LEFT JOIN users x ON x.id=u.uploaded_by LEFT JOIN users y ON y.id=u.undone_by ORDER BY u.id DESC LIMIT 100').map(r => ({ ...r, counts: JSON.parse(r.counts), label: TYPES.find(t => t.id === r.type)?.label })), meta: planMeta() };
}));
api.post('/uploads/:id/undo', role('admin'), h(async q => {
  const u = get("SELECT * FROM uploads WHERE id=? AND status='active'", +q.params.id || 0); if (!u) throw new Err(404, 'This upload is not active'); if (u.type === 'supplier') throw new Err(400, 'Supplier names may already be used in enquiries. Change them on the Suppliers page'); if (u.type === 'base' && get("SELECT 1 FROM uploads WHERE type='base' AND status='active' AND id>?", u.id)) throw new Err(400, 'Undo the newest Brand Handlers upload first');
  tx(db, () => { if (u.type === 'base') { run('DELETE FROM brand_handlers'); run('DELETE FROM brand_duplicates'); for (const r of JSON.parse(u.undo)) run('INSERT INTO brand_handlers(brand_key,brand,manager,user_id,demo,updated_at,updated_by) VALUES(?,?,?,(SELECT id FROM users WHERE id=?),?,?,?)', r.brand_key, r.brand, r.manager, r.user_id, r.demo, r.updated_at, r.updated_by); } run("UPDATE uploads SET status='undone',undone_by=?,undone_at=? WHERE id=?", q.user.id, nowIso(), u.id); }); audit(q.user, 'Upload undone', { id: u.id, file: u.filename }); await rebuild(); return { ok: true };
}));

// ---------- admin ----------
const admin = role('admin'), manage = role('admin', 'hod');
api.get('/brand-handlers', noData, h(q => { const w = ['1'], a: any[] = []; words(str(q.query.q), ['b.brand', 'b.manager', "COALESCE(u.name,'')"], w, a); const { size, off } = page(q), J = `FROM brand_handlers b LEFT JOIN users u ON u.id=b.user_id LEFT JOIN users hd ON hd.id=u.head_id WHERE ${w.join(' AND ')}`;
  return { total: get(`SELECT COUNT(*) n ${J}`, ...a)!.n, rows: all(`SELECT b.*,u.name user,hd.name head,(SELECT COUNT(*) FROM items i WHERE i.brand_key=b.brand_key) items ${J} ORDER BY b.brand COLLATE NOCASE LIMIT ? OFFSET ?`, ...a, size, off), duplicates: all('SELECT * FROM brand_duplicates ORDER BY brand'), noUser: get('SELECT COUNT(*) n FROM brand_handlers WHERE user_id IS NULL')!.n,
    unmapped: all("SELECT COALESCE(NULLIF(i.brand,''),'(blank)') brand, i.brand_key, COUNT(*) items, SUM(p.status='To buy') tobuy FROM items i LEFT JOIN plan p ON p.item_code=i.item_code WHERE NOT EXISTS(SELECT 1 FROM brand_handlers b WHERE b.brand_key=i.brand_key) GROUP BY i.brand_key ORDER BY tobuy DESC, items DESC LIMIT 1000") }; }));
api.post('/brand-handlers', manage, h(q => { const brand = String(q.body.brand ?? '').trim().replace(/\s+/g, ' '), k = brandKey(brand), u = get("SELECT * FROM users WHERE id=? AND role IN('buyer','head')", +q.body.user_id || 0); if (!k) throw new Err(400, 'Enter the brand'); if (!u) throw new Err(400, 'Choose who manages this brand');
  const old = get('SELECT * FROM brand_handlers WHERE brand_key=?', k); if (old && !q.body.edit) throw new Err(400, `${brand} is already managed by ${old.manager}`); if (old && !!old.demo !== !!u.demo) throw new Err(400, 'DEMO buyers can only have DEMO brands'); if (!old && u.demo) throw new Err(400, 'DEMO buyers can only have DEMO brands');
  run('INSERT INTO brand_handlers VALUES(?,?,?,?,0,?,?) ON CONFLICT(brand_key) DO UPDATE SET manager=excluded.manager,user_id=excluded.user_id,updated_at=excluded.updated_at,updated_by=excluded.updated_by', k, brand, u.name.toUpperCase(), u.id, nowIso(), q.user.id); run('DELETE FROM brand_duplicates WHERE brand_key=?', k); audit(q.user, 'Brand handler', { brand, from: old?.manager, to: u.name }); return { ok: true }; }));
api.delete('/brand-handlers/:key', manage, h(q => { const k = String(q.params.key); run('DELETE FROM brand_handlers WHERE brand_key=?', k); run('DELETE FROM brand_duplicates WHERE brand_key=?', k); audit(q.user, 'Brand handler deleted', k); return { ok: true }; }));
const EOL_FILE = "SELECT item_code,MAX(history) h,MAX(name) name,MAX(brand) brand FROM f_eol WHERE upload_id=(SELECT uid FROM eff_keys WHERE type='eol' ORDER BY key DESC LIMIT 1) AND history LIKE '%EOL%' GROUP BY item_code", EOL_DIFF = "x.status IS NOT NULL AND x.status<>COALESCE(z.h,'NONE')";
// Who marked the item, from the newest file that says so. It never follows the brand to another buyer.
const EOL_SRC = "LEFT JOIN f_eol s ON s.rowid=(SELECT f.rowid FROM upload_keys k CROSS JOIN uploads v ON v.id=k.upload_id AND v.status='active' CROSS JOIN f_eol f ON f.upload_id=k.upload_id AND f.item_code=c.item_code WHERE k.type='eol' AND f.history LIKE '%EOL%' AND (f.updated_by IS NOT NULL OR f.updated_on IS NOT NULL) ORDER BY k.key DESC,k.upload_id DESC LIMIT 1)", PERSON = (c: string) => `COALESCE((SELECT y.name FROM users y WHERE y.demo=0 AND UPPER(y.name)=UPPER(TRIM(${c})) LIMIT 1),${c})`;
const eolSql = () => {
  const now = "COALESCE(x.status,z.h)", J = `WITH z AS(${EOL_FILE}), c AS(SELECT item_code FROM z UNION SELECT item_code FROM eol_changes) `, F = `FROM c LEFT JOIN z ON z.item_code=c.item_code LEFT JOIN eol_changes x ON x.item_code=c.item_code LEFT JOIN items i ON i.item_code=c.item_code LEFT JOIN plan p ON p.item_code=c.item_code LEFT JOIN brand_handlers b ON b.brand_key=COALESCE(NULLIF(i.brand_key,''),UPPER(TRIM(z.brand))) LEFT JOIN users u ON u.id=b.user_id LEFT JOIN users cu ON cu.id=x.user_id ${EOL_SRC}`;
  return { now, J, F, COLS: `c.item_code,COALESCE(i.name,z.name) name,COALESCE(i.brand,z.brand) brand,COALESCE(u.name,b.manager) buyer,p.balance,${now} status,COALESCE(z.h,'NONE') file,x.status app,CASE WHEN x.status IS NULL THEN s.updated_on ELSE x.at END at,CASE WHEN x.status IS NULL THEN ${PERSON('s.updated_by')} ELSE cu.name END by` };
};
api.get('/eol', noData, h(q => {
  const [sw, a] = scope(q.user, 'b.user_id'), w = [sw], Q = q.query, { size, off } = page(q), { now, J, F, COLS } = eolSql();
  const count = (s: string) => get(`${J}SELECT COUNT(*) n ${F} WHERE ${sw} AND ${s}`, ...a)!.n, counts = { list: count(now + "<>'NONE'"), diff: count(EOL_DIFF) };
  w.push(Q.tab === 'diff' ? EOL_DIFF : now + "<>'NONE'"); if (Q.status) { w.push(now + '=?'); a.push(str(Q.status)); } if (Q.tobuy === '1') w.push('p.balance>0'); words(str(Q.q), ['c.item_code', "COALESCE(i.name,z.name,'')", "COALESCE(i.brand,z.brand,'')", "COALESCE(CASE WHEN x.status IS NULL THEN s.updated_by ELSE cu.name END,'')"], w, a);
  const W = ' WHERE ' + w.join(' AND ');
  return { counts, total: get(`${J}SELECT COUNT(*) n ${F}${W}`, ...a)!.n, rows: all(`${J}SELECT ${COLS} ${F}${W} ORDER BY COALESCE(p.balance,0) DESC,c.item_code LIMIT ? OFFSET ?`, ...a, size, off) };
}));
api.get('/eol/history', noData, h(q => {
  const [sw, a] = scope(q.user, 'b.user_id'), { J, F, COLS } = eolSql(), row = get(`${J}SELECT ${COLS} ${F} WHERE ${sw} AND c.item_code=?`, ...a, str(q.query.code)); if (!row) throw new Err(404, 'This item is not on the EOL list for your brands');
  return { row, file: all(`SELECT f.history,${PERSON('f.updated_by')} by,f.updated_on,f.mail,f.notes,MIN(k.key) first FROM upload_keys k JOIN uploads v ON v.id=k.upload_id AND v.status='active' CROSS JOIN f_eol f ON f.upload_id=k.upload_id AND f.item_code=? WHERE k.type='eol' AND f.history LIKE '%EOL%' AND COALESCE(f.updated_by,f.updated_on,f.mail,f.notes) IS NOT NULL GROUP BY 1,2,3,4,5 ORDER BY f.updated_on IS NULL,f.updated_on DESC`, row.item_code),
    changes: all("SELECT t.at,y.name by,json_extract(t.detail,'$.from') was,json_extract(t.detail,'$.to') now FROM audit t LEFT JOIN users y ON y.id=t.user_id WHERE t.action='EOL changed' AND json_extract(t.detail,'$.code')=? ORDER BY t.id DESC", row.item_code) };
}));
api.post('/eol', manage, h(q => {
  const c = String(q.body.code ?? '').trim(), s = String(q.body.status ?? ''); if (!c) throw new Err(400, 'Choose an item'); if (!['EOL', 'MD-EOL', 'NONE'].includes(s)) throw new Err(400, 'Choose EOL or MD-EOL');
  const code = (get('SELECT item_code c FROM items WHERE demo=0 AND item_code=? COLLATE NOCASE', c) ?? get(`SELECT item_code c FROM (${EOL_FILE}) WHERE item_code=? COLLATE NOCASE`, c))?.c; if (!code) throw new Err(400, `${c} is not in your items. Check the item code`);
  const from = get(`SELECT ${EOL('?1')} e`, code)!.e, file = get(`SELECT h FROM (${EOL_FILE}) WHERE item_code=?`, code)?.h ?? 'NONE';
  if (q.body.add && from) throw new Err(400, `${code} is already on the list as ${from}. Use Change on the list`);
  // Same as the file: nothing to remember, the file already says so.
  if (s === file) run('DELETE FROM eol_changes WHERE item_code=?', code); else run('INSERT INTO eol_changes VALUES(?,?,?,?) ON CONFLICT(item_code) DO UPDATE SET status=excluded.status,user_id=excluded.user_id,at=excluded.at', code, s, q.user.id, nowIso());
  audit(q.user, 'EOL changed', { code, from: from ?? 'Not EOL', to: s === 'NONE' ? 'Not EOL' : s }); return { ok: true, code };
}));
api.get('/users', noData, h(() => all('SELECT u.id,u.name,u.username,u.role,u.head_id,u.active,u.demo,u.must_change,(u.pw IS NOT NULL) has_pw,(SELECT COUNT(*) FROM brand_handlers b WHERE b.user_id=u.id) brands FROM users u ORDER BY u.demo,CASE u.role WHEN \'hod\' THEN 0 WHEN \'head\' THEN 1 WHEN \'buyer\' THEN 2 ELSE 3 END,u.id')));
api.post('/buyer-head', manage, h(q => { const b = get("SELECT * FROM users WHERE id=? AND role='buyer'", +q.body.buyer_id || 0), hd = q.body.head_id ? get("SELECT * FROM users WHERE id=? AND role='head' AND active=1", +q.body.head_id) : null; if (!b || (q.body.head_id && !hd)) throw new Err(400, 'Choose a buyer and a head'); run('UPDATE users SET head_id=? WHERE id=?', hd?.id ?? null, b.id); audit(q.user, 'Buyer head', { buyer: b.name, head: hd?.name ?? null }); return { ok: true }; }));
const ROLES = ['buyer', 'head', 'hod', 'data', 'viewer', 'admin'];
const lastAdmin = (id: number) => !get("SELECT 1 FROM users WHERE role='admin' AND active=1 AND pw IS NOT NULL AND id<>?", id);
api.post('/users', admin, h(q => { const n = String(q.body.name ?? '').trim(), l = String(q.body.username ?? '').trim(); if (!n || !/^[\w.@-]{3,60}$/.test(l) || !ROLES.includes(q.body.role)) throw new Err(400, 'Enter a name, a login name without spaces, and a role'); const id = uniq('That login name is already used', () => run('INSERT INTO users(name,username,role) VALUES(?,?,?)', n, l, q.body.role)).lastInsertRowid; run('UPDATE brand_handlers SET user_id=? WHERE user_id IS NULL AND UPPER(manager)=?', id, n.toUpperCase()); audit(q.user, 'User added', { n, role: q.body.role }); return { id: Number(id) }; }));
api.put('/users/:id', admin, h(q => { const u = get('SELECT * FROM users WHERE id=?', +q.params.id || 0); if (!u) throw new Err(404, 'User not found'); const B = q.body, n = String(B.name ?? u.name).trim(), l = String(B.username ?? u.username).trim(), r = B.role ?? u.role, a = B.active === undefined ? u.active : B.active ? 1 : 0; if (!n || !/^[\w.@-]{3,60}$/.test(l) || !ROLES.includes(r)) throw new Err(400, 'Enter a name, a login name without spaces, and a role');
  if (u.role === 'admin' && (r !== 'admin' || !a) && lastAdmin(u.id)) throw new Err(400, 'There must be at least one active admin'); if (u.role === 'head' && r !== 'head' && get('SELECT 1 FROM users WHERE head_id=?', u.id)) throw new Err(400, 'Move this head\'s buyers to another head first');
  uniq('That login name is already used', () => run('UPDATE users SET name=?,username=?,role=?,active=?,head_id=CASE WHEN ?=\'buyer\' THEN head_id END WHERE id=?', n, l, r, a, r, u.id)); if (!a) run('DELETE FROM sessions WHERE user_id=?', u.id); audit(q.user, 'User edited', { id: u.id, n, r, a }); return { ok: true }; }));
api.post('/users/:id/password', admin, h(q => { const u = get('SELECT * FROM users WHERE id=?', +q.params.id || 0); if (!u) throw new Err(404, 'User not found'); if (u.id === q.user.id) throw new Err(400, 'Use Change password in your own profile'); const A = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789', pw = Array.from({ length: 10 }, () => A[crypto.randomInt(A.length)]).join(''); run('UPDATE users SET pw=?,must_change=1 WHERE id=?', hash(pw), u.id); run('DELETE FROM sessions WHERE user_id=?', u.id); audit(q.user, 'Temporary password set', { user: u.name }); return { password: pw }; }));
api.put('/settings', admin, h(async q => { const B = q.body, ok: Row = {}, bad = (m: string) => { throw new Err(400, m); };
  for (const [k, v] of Object.entries(B) as [string, any][]) { if (!(k in DEFAULT_SETTINGS)) bad(`Unknown setting ${k}`);
    if (k === 'week_pct' && !(Array.isArray(v) && v.length === 4 && v.every(x => typeof x === 'number' && x >= 0) && Math.abs(v.reduce((a, b) => a + b, 0) - 100) < 1e-6)) bad('The four weekly percentages must add up to 100');
    if (typeof DEFAULT_SETTINGS[k] === 'boolean' && typeof v !== 'boolean') bad(`${k} must be on or off`); if (k === 'excluded_warehouses' && !(Array.isArray(v) && v.every(x => typeof x === 'string'))) bad('Enter one warehouse per line'); if (k === 'central_warehouse' && typeof v !== 'string') bad('Enter the warehouse name');
    if (k === 'head_limit_qar' && !(v === null || (typeof v === 'number' && v > 0))) bad('The approval limit must be above zero, or empty for no limit'); if (k === 'enquiry_days' && !(Number.isInteger(v) && v >= 1 && v <= 60)) bad('Days must be from 1 to 60'); if (k === 'month_value_basis' && !['unconfirmed', 'rrp', 'cost'].includes(v)) bad('Choose RRP, cost or not confirmed'); if (k === 'open_po_source' && !['openpo', 'replen'].includes(v)) bad('Choose the open PO source');
    if (k === 'itr_limits' && !(v && ['fast', 'normal', 'slow'].every(x => v[x] === null || typeof v[x] === 'number'))) bad('ITR limits must be numbers'); ok[k] = v; }
  tx(db, () => { for (const [k, v] of Object.entries(ok)) run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v)); }); audit(q.user, 'Settings', ok); await rebuild(); return { ok: true }; }));
api.get('/warehouses', manage, h(() => all('SELECT DISTINCT warehouse w FROM f_stock WHERE warehouse IS NOT NULL UNION SELECT DISTINCT warehouse FROM f_sales WHERE warehouse IS NOT NULL ORDER BY 1').map(r => r.w)));
api.put('/remarks', admin, h(q => { const v: string[] = [...new Set<string>((q.body.values ?? []).map((x: any) => String(x).trim()).filter(Boolean))]; if (!v.length) throw new Err(400, 'Keep at least one remark'); tx(db, () => { run("DELETE FROM lists WHERE kind='daily_remark'"); v.forEach((x, i) => run("INSERT INTO lists(kind,value,pos) VALUES('daily_remark',?,?)", x, i)); }); audit(q.user, 'Daily remark list', v); return { ok: true }; }));
api.post('/demo', admin, h(async q => { tx(db, () => addDemo(db)); audit(q.user, 'Demo data added'); await rebuild(); return { ok: true }; }));
api.delete('/demo', admin, h(async q => { deleteDemo(db); audit(q.user, 'Demo data deleted'); await rebuild(); return { ok: true }; }));

api.use((_q, _s) => { throw new Err(404, 'Not found'); });
app.use(express.static(path.join(import.meta.dirname, '..', 'dist')));
app.use((e: any, _q: Request, s: Response, _n: NextFunction) => { if (s.headersSent) return; const rule = /^RULE: /.test(e.message ?? ''); if (!(e instanceof Err) && !rule && !(e.status < 500)) console.error(e); s.status(e.code > 0 && Number.isInteger(e.code) ? e.code : rule ? 400 : e.status ?? 500).json({ error: e instanceof Err ? e.message : rule ? e.message.slice(6) : 'Something went wrong on the server. Nothing was saved' }); });
const port = +(process.env.PORT || 4600), host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, () => console.log(`Al Anees Procurement: http://${host === '127.0.0.1' ? 'localhost' : host}:${(server.address() as any).port}`));
