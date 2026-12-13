// Maintenance jobs: keep-alive ping and the weekly backup (compression, content, retention, privacy).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { fakeDb } from './fake-pg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '../supabase/functions/_shared/cert'), dst = path.join(here, '.cert-build');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src).filter((x) => x.endsWith('.mjs'))) fs.copyFileSync(path.join(src, f), path.join(dst, f));
const M = await import('./.cert-build/maintenance.mjs');

let n = 0, failed = 0;
async function t(name, fn) { try { await fn(); n++; } catch (e) { failed++; console.log('FAIL', name, '|', e.message.split('\n')[0]); } }
const seed = () => ({
  app_state: [{ id: 'main', data: { donors: [{ id: 'D1', name: 'תורם' }], users: [{ email: 'a@a.com', role: 'admin' }] }, updated_at: '2026-12-13T00:00:00Z' }],
  certificate_types: [{ id: 'T1', code: 'bank', name: 'בנק' }], cert_settings: [{ id: true, office_email: 'o@x.org' }], ivr_prompts: [{ key: 'שלום', tts_text: 'שלום' }],
  cert_audit_log: [], certificate_requests: Array.from({ length: 1500 }, (_, i) => ({ id: 'R' + i, status: 'done', id_number_requested: '*****5678' })),
});
const readBack = (db, p) => JSON.parse(zlib.gunzipSync(Buffer.from(db.files['backups/' + p])).toString('utf8'));

await t('ping reads the database and reports the time', async () => {
  const db = fakeDb(seed()); const r = await M.ping({ db, now: () => new Date('2026-12-13T05:00:00Z') });
  assert.deepEqual(r, { ok: true, at: '2026-12-13T05:00:00.000Z' });
});
await t('backup writes one compressed private file with the whole blob, the certificate tables and ALL paged rows', async () => {
  const db = fakeDb(seed()); const r = await M.runBackup({ db, now: () => new Date('2026-12-13T05:00:00Z') });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.match(r.path, /^weekly\/2026-12-13T05-00-00-000Z\.json\.gz$/);
  const snap = readBack(db, r.path);
  assert.equal(snap.format, 1); assert.equal(snap.app_state.data.donors[0].id, 'D1'); assert.equal(snap.tables.certificate_types[0].code, 'bank');
  assert.equal(snap.tables.certificate_requests.length, 1500, 'rows beyond the first 1000 are included');
  assert.equal(Object.keys(db.files).length, 1);
});
await t('retention keeps only the newest N and never deletes the new file', async () => {
  const db = fakeDb(seed());
  for (let d = 1; d <= 10; d++) await M.runBackup({ db, now: () => new Date(`2026-12-${String(d).padStart(2, '0')}T05:00:00Z`), keep: 4 });
  const names = Object.keys(db.files).sort();
  assert.equal(names.length, 4); assert.match(names[3], /2026-12-10/); assert.match(names[0], /2026-12-07/);
  const r = await M.runBackup({ db, now: () => new Date('2026-12-11T05:00:00Z'), keep: 1 }); assert.equal(Object.keys(db.files).length, 1); assert.equal(r.ok, true);
});
await t('a missing blob fails loudly and uploads nothing', async () => {
  const db = fakeDb({ ...seed(), app_state: [] }); const r = await M.runBackup({ db });
  assert.equal(r.ok, false); assert.equal(Object.keys(db.files).length, 0);
});
await t('an upload error is reported, not swallowed', async () => {
  const db = fakeDb(seed()); db.storage.from = () => ({ upload: async () => ({ error: { message: 'bucket not found' } }) });
  const r = await M.runBackup({ db }); assert.equal(r.ok, false); assert.match(r.error, /bucket not found/);
});
await t('the backup holds no full ID numbers beyond what the database itself holds (requests are masked)', async () => {
  const db = fakeDb(seed()); const r = await M.runBackup({ db }); const txt = JSON.stringify(readBack(db, r.path).tables.certificate_requests);
  assert.ok(!/\b\d{9}\b/.test(txt));
});

fs.rmSync(dst, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED of ${n + failed}` : `ALL ${n} CERT MAINTENANCE TESTS PASS`);
process.exit(failed ? 1 : 0);
