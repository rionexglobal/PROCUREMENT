import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { TYPES } from './types.ts';
import { nowIso } from './calc.ts';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data'));
export type DB = DatabaseSync;

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  week_pct: [50, 10, 10, 30],
  central_warehouse: 'AL ANEES CENTRAL WAREHOUSE BIRKAT AL AWAMER',
  excluded_warehouses: [],
  excluded_confirmed_none: false,
  head_limit_qar: null,
  include_prior_month_additions: true,
  month_value_basis: 'rrp',
  min_price_is_rrp: false,
  in_stock_as_net: false,
  allow_partial_forecast: false,
  open_po_source: 'openpo',
  enquiry_days: 7,
  itr_limits: { fast: null, normal: null, slow: null },
};
export const PLAN_COLS = `item_code TEXT PRIMARY KEY, name TEXT, brand TEXT, brand_key TEXT, category TEXT, f0 REAL, f1 REAL, f2 REAL, forecast3 REAL, additional REAL,
 opening REAL, purchased REAL, corporate REAL, excluded REAL, net REAL, net_source TEXT, current_stock REAL, stock_source TEXT, this_week REAL, next_week REAL,
 open_po REAL, balance REAL, unit_cost REAL, cost_source TEXT, value REAL, status TEXT, urgent INTEGER, rrp REAL, last_price REAL, missing TEXT, demo INTEGER DEFAULT 0`;
export const ITEM_COLS = `item_code TEXT PRIMARY KEY, name TEXT, brand TEXT, brand_key TEXT, category TEXT, in_stock REAL, rrp REAL, last_price REAL, last_purchase_date TEXT, last_supplier TEXT, unit_cost REAL, open_po REAL, demo INTEGER DEFAULT 0`;

export function connect(): DB {
  fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(DATA_DIR, 'procurement.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000; PRAGMA cache_size=-64000;');
  return db;
}
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function getSettings(db: DB): any {
  const s: any = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key,value FROM settings').all() as any[]) s[r.key] = JSON.parse(r.value);
  return s;
}

const TRANSITIONS: Record<string, string[]> = {
  on_enquiry: ['quoted', 'on_hold', 'cancelled'],
  quoted: ['on_enquiry', 'waiting_approval', 'on_hold', 'cancelled'],
  waiting_approval: ['approved', 'quoted', 'on_hold', 'cancelled'],
  approved: ['ready_for_po', 'quoted', 'on_hold', 'cancelled'],
  ready_for_po: ['po_sent', 'approved', 'on_hold', 'cancelled'],
  po_sent: ['ready_for_po', 'part_received', 'received', 'cancelled'],
  part_received: ['received'],
};

export function migrate(db: DB) {
  const facts = TYPES.filter(t => !['base', 'supplier'].includes(t.id)).map(t => {
    const cols = t.fields.map(f => `${f.k} ${f.kind === 'n' ? 'REAL' : 'TEXT'}`).join(', ');
    return `CREATE TABLE IF NOT EXISTS f_${t.id}(upload_id INTEGER NOT NULL, ${cols}); CREATE INDEX IF NOT EXISTS ix_${t.id} ON f_${t.id}(upload_id, item_code);`;
  }).join('\n');
  db.exec(`
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL CHECK(role IN('buyer','head','hod','data','viewer','admin')),
  head_id INTEGER REFERENCES users(id), pw TEXT, must_change INTEGER DEFAULT 0, active INTEGER DEFAULT 1, demo INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS brand_handlers(brand_key TEXT PRIMARY KEY, brand TEXT NOT NULL, manager TEXT NOT NULL, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, demo INTEGER DEFAULT 0, updated_at TEXT, updated_by INTEGER);
CREATE TABLE IF NOT EXISTS brand_duplicates(id INTEGER PRIMARY KEY, brand TEXT, brand_key TEXT, kept TEXT, other TEXT);
CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, contact TEXT, phone TEXT, email TEXT, notes TEXT, active INTEGER DEFAULT 1, demo INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS lists(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, pos INTEGER, UNIQUE(kind,value));
CREATE TABLE IF NOT EXISTS uploads(id INTEGER PRIMARY KEY, type TEXT NOT NULL, key TEXT, filename TEXT, sheet TEXT, status TEXT NOT NULL, counts TEXT, undo TEXT, uploaded_by INTEGER, uploaded_at TEXT, undone_by INTEGER, undone_at TEXT);
CREATE TABLE IF NOT EXISTS upload_keys(upload_id INTEGER NOT NULL, type TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(type,key,upload_id));
CREATE VIEW IF NOT EXISTS eff_keys AS SELECT k.type, k.key, MAX(k.upload_id) uid FROM upload_keys k JOIN uploads u ON u.id=k.upload_id WHERE u.status='active' GROUP BY k.type,k.key;
CREATE TABLE IF NOT EXISTS f_addition(upload_id INTEGER NOT NULL, item_code TEXT, add_date TEXT, qty REAL, value REAL);
CREATE INDEX IF NOT EXISTS ix_addition ON f_addition(upload_id,item_code);
CREATE TABLE IF NOT EXISTS mappings(type TEXT, signature TEXT, mapping TEXT, PRIMARY KEY(type,signature));
CREATE TABLE IF NOT EXISTS plan(${PLAN_COLS});
CREATE TABLE IF NOT EXISTS items(${ITEM_COLS});
CREATE TABLE IF NOT EXISTS demo_inputs(item_code TEXT PRIMARY KEY, name TEXT, brand TEXT, f0 REAL, f1 REAL, f2 REAL, additional REAL, opening REAL, purchased REAL, corporate REAL, excluded REAL, current REAL, open_po REAL, cost REAL, rrp REAL);
CREATE TABLE IF NOT EXISTS item_remarks(item_code TEXT PRIMARY KEY, remark TEXT, user_id INTEGER, at TEXT);
CREATE TABLE IF NOT EXISTS eol_changes(item_code TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN('EOL','MD-EOL','NONE')), user_id INTEGER, at TEXT);
CREATE TABLE IF NOT EXISTS enquiries(id INTEGER PRIMARY KEY, created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS enquiry_lines(id INTEGER PRIMARY KEY, enquiry_id INTEGER NOT NULL REFERENCES enquiries(id), item_code TEXT NOT NULL, item_name TEXT, brand TEXT, buyer_id INTEGER NOT NULL REFERENCES users(id),
  enquiry_date TEXT NOT NULL, qty REAL NOT NULL CHECK(qty>0), stock REAL, last_price REAL, rrp REAL, forecast_qty REAL, status TEXT NOT NULL, hold_prev TEXT,
  final_price REAL CHECK(final_price IS NULL OR final_price>0), supplier_id INTEGER REFERENCES suppliers(id), po_number TEXT, po_qty REAL, po_date TEXT, new_arrival TEXT, daily_remark TEXT, additional_remarks TEXT,
  approval_note TEXT, approved_by INTEGER REFERENCES users(id), approved_at TEXT, added_at TEXT NOT NULL, last_quote_at TEXT, decision_at TEXT, submitted_at TEXT, po_logged_at TEXT, updated_at TEXT, demo INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_lines_item ON enquiry_lines(item_code); CREATE INDEX IF NOT EXISTS ix_lines_buyer ON enquiry_lines(buyer_id,status);
CREATE TABLE IF NOT EXISTS quotes(id INTEGER PRIMARY KEY, line_id INTEGER NOT NULL REFERENCES enquiry_lines(id) ON DELETE CASCADE, supplier_id INTEGER NOT NULL REFERENCES suppliers(id), reply TEXT NOT NULL CHECK(reply IN('price','available','not_available')),
  price REAL, at TEXT NOT NULL, user_id INTEGER, UNIQUE(line_id,supplier_id), CHECK((reply='price')=(price IS NOT NULL)), CHECK(price IS NULL OR price>0));
CREATE TABLE IF NOT EXISTS line_history(id INTEGER PRIMARY KEY, line_id INTEGER NOT NULL, at TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL, detail TEXT);
CREATE INDEX IF NOT EXISTS ix_hist ON line_history(line_id);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT, user_id INTEGER, action TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS transitions(a TEXT, b TEXT, PRIMARY KEY(a,b));
${facts}

-- Rules enforced by the database itself, whatever the server code does.
CREATE TRIGGER IF NOT EXISTS line_insert BEFORE INSERT ON enquiry_lines WHEN NEW.status<>'on_enquiry' OR NEW.approved_by IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'RULE: new enquiry lines must start On enquiry'); END;
CREATE TRIGGER IF NOT EXISTS line_flow BEFORE UPDATE OF status ON enquiry_lines WHEN NEW.status<>OLD.status AND NOT (
   (OLD.status='on_hold' AND (NEW.status=OLD.hold_prev OR NEW.status='cancelled')) OR EXISTS(SELECT 1 FROM transitions WHERE a=OLD.status AND b=NEW.status))
 BEGIN SELECT RAISE(ABORT,'RULE: this status change is not allowed'); END;
CREATE TRIGGER IF NOT EXISTS line_submit BEFORE UPDATE OF status ON enquiry_lines WHEN NEW.status='waiting_approval' AND OLD.status<>'on_hold' AND (NEW.supplier_id IS NULL OR NEW.final_price IS NULL)
 BEGIN SELECT RAISE(ABORT,'RULE: choose a supplier and final price before sending for approval'); END;
CREATE TRIGGER IF NOT EXISTS line_approve BEFORE UPDATE OF status ON enquiry_lines WHEN NEW.status='approved' AND OLD.status='waiting_approval' AND NOT EXISTS(
   SELECT 1 FROM users a JOIN users b ON b.id=NEW.buyer_id WHERE a.id=NEW.approved_by AND a.active=1 AND a.id<>NEW.buyer_id AND (a.role='hod' OR (a.role='head' AND b.head_id=a.id
     AND NEW.qty*NEW.final_price <= COALESCE((SELECT CAST(value AS REAL) FROM settings WHERE key='head_limit_qar' AND value<>'null'),1e15))))
 BEGIN SELECT RAISE(ABORT,'RULE: only the buyer''s own head (within the limit) or the HOD can approve'); END;
CREATE TRIGGER IF NOT EXISTS line_locked BEFORE UPDATE OF qty,final_price,supplier_id,item_code ON enquiry_lines WHEN OLD.status NOT IN('on_enquiry','quoted')
   AND (NEW.qty<>OLD.qty OR NEW.final_price IS NOT OLD.final_price OR NEW.supplier_id IS NOT OLD.supplier_id OR NEW.item_code<>OLD.item_code)
 BEGIN SELECT RAISE(ABORT,'RULE: quantity, price and supplier are locked after sending for approval'); END;
CREATE TRIGGER IF NOT EXISTS line_po BEFORE UPDATE OF status ON enquiry_lines WHEN NEW.status='po_sent' AND COALESCE(NEW.po_number,'')=''
 BEGIN SELECT RAISE(ABORT,'RULE: a PO number is needed'); END;
CREATE TRIGGER IF NOT EXISTS line_delete BEFORE DELETE ON enquiry_lines WHEN OLD.demo=0 BEGIN SELECT RAISE(ABORT,'RULE: enquiry lines are cancelled, never deleted'); END;
CREATE TRIGGER IF NOT EXISTS hist_u BEFORE UPDATE ON line_history BEGIN SELECT RAISE(ABORT,'RULE: history cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS hist_d BEFORE DELETE ON line_history WHEN NOT EXISTS(SELECT 1 FROM enquiry_lines WHERE id=OLD.line_id AND demo=1) BEGIN SELECT RAISE(ABORT,'RULE: history cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS quote_demo BEFORE INSERT ON quotes WHEN (SELECT demo FROM suppliers WHERE id=NEW.supplier_id)<>(SELECT demo FROM enquiry_lines WHERE id=NEW.line_id)
 BEGIN SELECT RAISE(ABORT,'RULE: DEMO suppliers can only be used on DEMO items, and real suppliers on real items'); END;
`);
  // Columns added to an upload type later on: older databases get them empty.
  for (const t of TYPES) { const have = new Set((db.prepare(`PRAGMA table_info(f_${t.id})`).all() as any[]).map(c => c.name)); if (have.size) for (const f of t.fields) if (!have.has(f.k)) db.exec(`ALTER TABLE f_${t.id} ADD COLUMN ${f.k} ${f.kind === 'n' ? 'REAL' : 'TEXT'}`); }
  if (!(db.prepare('PRAGMA table_info(suppliers)').all() as any[]).some(c => c.name === 'code')) db.exec('ALTER TABLE suppliers ADD COLUMN code TEXT COLLATE NOCASE');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ix_supplier_code ON suppliers(code) WHERE code IS NOT NULL');
  tx(db, () => {
    db.exec('DELETE FROM transitions');
    const t = db.prepare('INSERT INTO transitions VALUES(?,?)');
    for (const [a, bs] of Object.entries(TRANSITIONS)) for (const b of bs) t.run(a, b);
    if (!db.prepare("SELECT 1 FROM settings WHERE key='seeded'").get()) seed(db);
    // uploads interrupted by a crash or power cut were never made active: clear them
    for (const u of db.prepare("SELECT id,type FROM uploads WHERE status='committing'").all() as any[]) dropUpload(db, u.id, u.type);
  });
}
export function dropUpload(db: DB, id: number, type: string) {
  if (!['base', 'supplier'].includes(type)) db.prepare(`DELETE FROM f_${type} WHERE upload_id=?`).run(id);
  db.prepare('DELETE FROM f_addition WHERE upload_id=?').run(id);
  db.prepare("UPDATE uploads SET status='failed' WHERE id=?").run(id);
}

function seed(db: DB) {
  const u = db.prepare('INSERT INTO users(name,username,role,head_id,demo) VALUES(?,?,?,?,?)');
  const add = (n: string, role: string, head: number | null = null) => Number(u.run(n, n.toLowerCase(), role, head, 0).lastInsertRowid);
  add('Hameem', 'hod');
  const team: Record<string, string[]> = { Siraj: ['Harshin', 'Junaid'], Hakheem: ['Yadhu', 'Moiz'], Jubin: ['Mushafique', 'Sadique'], Iyyas: ['Abu'] };
  for (const [h, bs] of Object.entries(team)) { const id = add(h, 'head'); for (const b of bs) add(b, 'buyer', id); }
  const y = db.prepare("SELECT id FROM users WHERE username='yadhu'").get() as any;
  db.prepare("INSERT INTO brand_handlers VALUES('PENN','PENN','YADHU',?,0,?,NULL)").run(y.id, nowIso());
  ['PO Sent', 'Single Supplier', 'No quote received from 3+ suppliers', 'Cost Hiked RRP not matching'].forEach((v, i) => db.prepare("INSERT INTO lists(kind,value,pos) VALUES('daily_remark',?,?)").run(v, i));
  addDemo(db);
  db.prepare("INSERT INTO settings VALUES('seeded','true')").run();
}

export function addDemo(db: DB) {
  if (db.prepare('SELECT 1 FROM demo_inputs').get()) throw new Error('Demo data already exists');
  const head = db.prepare("SELECT id FROM users WHERE role='head' ORDER BY id").get() as any;
  const brands = ['DEMO AUDIO', 'DEMO MOBILE', 'DEMO HOME'];
  brands.forEach((b, i) => {
    const id = db.prepare("INSERT INTO users(name,username,role,head_id,demo) VALUES(?,?,'buyer',?,1)").run(`DEMO Buyer ${i + 1}`, `demo-buyer-${i + 1}`, head?.id ?? null).lastInsertRowid;
    db.prepare('INSERT INTO brand_handlers VALUES(?,?,?,?,1,?,NULL)').run(b, b, `DEMO BUYER ${i + 1}`, id, nowIso());
  });
  for (let i = 1; i <= 5; i++) db.prepare('INSERT INTO suppliers(name,notes,demo) VALUES(?,?,1)').run(`DEMO Supplier ${i}`, 'Demo record, not a real supplier');
  const kinds = [['Wireless Earbuds', 'Bluetooth Speaker', 'Headphones', 'Soundbar', 'Microphone Kit'], ['Phone 128GB', 'Phone 256GB', 'Tablet 11 inch', 'Fast Charger 45W', 'Power Bank 20000mAh'], ['Air Fryer 5L', 'Coffee Maker', 'Hand Blender', 'Steam Iron', 'Vacuum Cleaner']];
  // the first four demo items are the four agreed test examples
  const fixed = [[101, 100, 100, 0, 2, 0, 0, 0, 0], [30, 25, 24, 110, 60, 40, 8, 3, 6], [40, 32, 30, 58, 50, 25, 5, 3, 21], [60, 56, 56, 86, 90, 40, 10, 5, 70]];
  for (let i = 0; i < 30; i++) {
    const f = fixed[i] ?? [12 + (i * 7) % 60, 10 + (i * 5) % 50, 8 + (i * 3) % 40, i % 4 ? 0 : 15, 5 + (i * 11) % 90, (i * 9) % 50, i % 5, i % 3, i % 6 ? 0 : 12];
    const cost = 20 + (i * 137) % 900, b = i % 3;
    db.prepare('INSERT INTO demo_inputs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(`DEMO-${String(i + 1).padStart(3, '0')}`, `DEMO ${kinds[b][Math.floor(i / 3) % 5]} ${i < 15 ? 'Black' : 'White'}`, brands[b],
      f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], (i * 5) % 28, f[8], cost, Math.round(cost * 1.35));
  }
}
export function deleteDemo(db: DB) {
  tx(db, () => db.exec(`
   DELETE FROM quotes WHERE line_id IN(SELECT id FROM enquiry_lines WHERE demo=1);
   DELETE FROM line_history WHERE line_id IN(SELECT id FROM enquiry_lines WHERE demo=1);
   DELETE FROM enquiry_lines WHERE demo=1; DELETE FROM enquiries WHERE id NOT IN(SELECT enquiry_id FROM enquiry_lines);
   DELETE FROM item_remarks WHERE item_code IN(SELECT item_code FROM demo_inputs);
   DELETE FROM demo_inputs; DELETE FROM plan WHERE demo=1; DELETE FROM items WHERE demo=1; DELETE FROM suppliers WHERE demo=1; DELETE FROM brand_handlers WHERE demo=1;
   UPDATE users SET head_id=NULL WHERE head_id IN(SELECT id FROM users WHERE demo=1); DELETE FROM users WHERE demo=1 AND id NOT IN(SELECT buyer_id FROM enquiry_lines);`));
}
