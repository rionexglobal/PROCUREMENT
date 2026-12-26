// Opens a backup into the "restored" folder. It never touches the app's own data.
import fs from 'node:fs'; import path from 'node:path'; import { ROOT, unlock, unzip, derive, check, ask } from './lib.mjs';
const f = process.argv[2]; if (!f) { console.log('Drag a backup file onto "3 Open a backup".'); process.exit(1); }
try { let b = fs.readFileSync(f); if (/\.locked$/.test(f)) { const pw = await ask('Backup password: '); b = unlock(b, s => derive(pw, s)); }
  const dir = path.join(ROOT, 'restored'), out = path.join(dir, path.basename(f).replace(/\.(locked|db\.gz)$/, '') + `-${Date.now()}.db`); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(out, unzip(b)); const c = check(out);
  console.log(`\nThe backup is good: ${c.plan} plan items, ${c.suppliers} suppliers, ${c.enquiry_lines} enquiry lines, ${c.users} users.\nSaved as: ${out}\nThe app was not changed.`);
} catch (e) { console.log('\n' + e.message); process.exitCode = 1; }
process.exit(process.exitCode ?? 0);
