// Nightly backup. Copies the database safely while the app is in use, checks the copy, keeps the newest 30.
import fs from 'node:fs'; import path from 'node:path'; import { DatabaseSync } from 'node:sqlite'; import { ROOT, HERE, KEY, lock, unlock, check, zip, unzip, writeSafe } from './lib.mjs';
const KEEP = 30, db = path.join(ROOT, 'app', 'data', 'procurement.db'), local = path.join(ROOT, 'backups'), cloud = process.env.BACKUP_CLOUD || 'P:\\Al Anees Procurement Backup';
const n = new Date(), p = x => String(x).padStart(2, '0'), day = `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`, tmp = path.join(local, 'working-copy.db');
const log = m => { const l = `${day} ${p(n.getHours())}:${p(n.getMinutes())}  ${m}`; console.log(l); fs.appendFileSync(path.join(HERE, 'backup-log.txt'), l + '\r\n'); };
const prune = (dir, re) => { for (const f of fs.readdirSync(dir).filter(f => re.test(f)).sort().reverse().slice(KEEP)) fs.rmSync(path.join(dir, f)); };
fs.mkdirSync(local, { recursive: true }); let bad = false;
try {
  if (!fs.existsSync(db)) throw new Error('The database was not found'); fs.rmSync(tmp, { force: true });
  const d = new DatabaseSync(db, { readOnly: true }); d.exec('PRAGMA busy_timeout=30000'); d.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`); d.close();
  const c = check(tmp), data = zip(fs.readFileSync(tmp)); writeSafe(path.join(local, `procurement-${day}.db.gz`), data); prune(local, /^procurement-\d{4}-\d\d-\d\d\.db\.gz$/);
  log(`OK    This PC: ${(data.length / 1048576).toFixed(1)} MB. ${c.plan} plan items, ${c.suppliers} suppliers, ${c.enquiry_lines} enquiry lines`);
  try {
    if (!fs.existsSync(KEY)) throw new Error('No backup password yet, so nothing was sent. Open "1 Set backup password"');
    if (!fs.existsSync(path.parse(cloud).root)) throw new Error('pCloud drive P: was not found. Is pCloud running and signed in?');
    const k = JSON.parse(fs.readFileSync(KEY, 'utf8')), key = { salt: Buffer.from(k.salt, 'hex'), key: Buffer.from(k.key, 'hex') }; fs.mkdirSync(cloud, { recursive: true });
    const f = path.join(cloud, `procurement-${day}.locked`); writeSafe(f, lock(data, key)); if (!unlock(fs.readFileSync(f), () => key.key).equals(data)) throw new Error('The pCloud copy does not match'); prune(cloud, /^procurement-\d{4}-\d\d-\d\d\.locked$/);
    log('OK    pCloud: locked copy saved');
  } catch (e) { bad = true; log('CHECK pCloud: ' + e.message); }
} catch (e) { bad = true; log('FAIL  ' + e.message); } finally { fs.rmSync(tmp, { force: true }); }
process.exitCode = bad ? 1 : 0;
