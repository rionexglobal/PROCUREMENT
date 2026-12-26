import crypto from 'node:crypto'; import fs from 'node:fs'; import { KEY, derive, ask } from './lib.mjs';
console.log('\nChoose the password that locks your pCloud backups (12 or more characters).\nWrite it down and keep it somewhere safe, NOT only on this PC.\nWithout it nobody can open the pCloud backups.\n');
if (fs.existsSync(KEY)) console.log('A password is already set. A new one is used from the next backup on.\nOlder backups still open only with the OLD password, so keep it too.\n');
const a = await ask('Password: '); if (a.length < 12) { console.log('\nToo short. Nothing was changed.'); process.exit(1); }
if (a !== await ask('Same password again: ')) { console.log('\nThe two are different. Nothing was changed.'); process.exit(1); }
const salt = crypto.randomBytes(16); fs.writeFileSync(KEY, JSON.stringify({ salt: salt.toString('hex'), key: derive(a, salt).toString('hex') })); console.log('\nSaved. Making the first locked backup now...\n'); await import('./backup.mjs'); process.exit(process.exitCode ?? 0);
