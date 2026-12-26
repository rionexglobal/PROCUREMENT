import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { DatabaseSync } from 'node:sqlite';
export const HERE = import.meta.dirname, ROOT = path.join(HERE, '..'), KEY = path.join(HERE, 'backup-key.json');
const MAGIC = Buffer.from('AAPBK1');
export const derive = (pw, salt) => crypto.scryptSync(pw.normalize('NFC'), salt, 32, { N: 65536, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
// Locked file: name, salt, iv, check code, then the zipped database. The password alone opens it on any PC.
export function lock(data, { salt, key }) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([c.update(data), c.final()]); return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]); }
export function unlock(buf, getKey) {
  if (!buf.subarray(0, 6).equals(MAGIC)) throw new Error('This is not a locked backup file');
  const salt = buf.subarray(6, 22), d = crypto.createDecipheriv('aes-256-gcm', getKey(salt), buf.subarray(22, 34)); d.setAuthTag(buf.subarray(34, 50));
  try { return Buffer.concat([d.update(buf.subarray(50)), d.final()]); } catch { throw new Error('The password is wrong, or the file is damaged'); }
}
export function check(file) { const d = new DatabaseSync(file, { readOnly: true }); try { const ok = d.prepare('PRAGMA integrity_check').get().integrity_check; if (ok !== 'ok') throw new Error('The copy is damaged: ' + ok); return Object.fromEntries(['users', 'suppliers', 'enquiry_lines', 'plan'].map(t => [t, d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n])); } finally { d.close(); } }
export const unzip = b => zlib.gunzipSync(b), zip = b => zlib.gzipSync(b);
export function writeSafe(file, data) { const t = file + '.part'; fs.writeFileSync(t, data); if (!fs.readFileSync(t).equals(data)) throw new Error('The saved file does not match: ' + file); fs.renameSync(t, file); }
export function ask(q) { return new Promise(ok => { const i = process.stdin; process.stdout.write(q); let s = ''; i.setRawMode?.(true); i.resume(); i.setEncoding('utf8');
  const on = d => { for (const c of d) { if (c === '\r' || c === '\n') { i.off('data', on); i.setRawMode?.(false); i.pause(); process.stdout.write('\n'); ok(s); return; } if (c === '\u0003') process.exit(1); if (c === '\b' || c === '\u007f') { if (s) { s = s.slice(0, -1); process.stdout.write('\b \b'); } } else if (c >= ' ') { s += c; process.stdout.write('*'); } } }; i.on('data', on); }); }
