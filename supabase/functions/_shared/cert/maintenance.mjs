// Scheduled maintenance, run by pg_cron through the `maintenance` Edge Function (service-role key only):
//   ping    — a trivial read, so a free-tier project is never "inactive" for a week
//   backup  — a weekly snapshot of the whole database blob + the certificate tables into a PRIVATE Storage bucket, newest N kept
// Pure ES module with the database injected, so Deno (the Edge Function) and Node (the tests) share it.

export const BACKUP_BUCKET = 'backups';
export const BACKUP_PREFIX = 'weekly';
const TABLES = ['certificate_types', 'cert_settings', 'ivr_prompts', 'cert_audit_log'];

export async function ping({ db, now = () => new Date() }) {
  const { error } = await db.from('app_state').select('id').eq('id', 'main').limit(1);
  return error ? { ok: false, error: String(error.message || error).slice(0, 200) } : { ok: true, at: now().toISOString() };
}

async function readAll(db, table, pageSize = 1000, maxPages = 40) {
  let out = [];
  for (let p = 0; p < maxPages; p++) {
    const { data, error } = await db.from(table).select('*').range(p * pageSize, p * pageSize + pageSize - 1);
    if (error) throw new Error(`${table}: ${String(error.message || error).slice(0, 120)}`);
    out = out.concat(data || []);
    if (!data || data.length < pageSize) break;
  }
  return out;
}

async function gzip(text) {
  const cs = new CompressionStream('gzip');
  const w = cs.writable.getWriter(); w.write(new TextEncoder().encode(text)); w.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

/** @returns {{ok:boolean, path?:string, bytes?:number, pruned?:number, error?:string}} */
export async function runBackup({ db, now = () => new Date(), keep = 8 }) {
  try {
    const { data: main, error: e1 } = await db.from('app_state').select('*').eq('id', 'main').single();
    if (e1 || !main) return { ok: false, error: 'app_state main unavailable' };
    const snapshot = { format: 1, taken_at: now().toISOString(), app_state: main, tables: {} };
    for (const t of TABLES) snapshot.tables[t] = await readAll(db, t);
    snapshot.tables.certificate_requests = await readAll(db, 'certificate_requests');   // history, never contains full ID numbers
    const bytes = await gzip(JSON.stringify(snapshot));
    const stamp = snapshot.taken_at.replace(/[:.]/g, '-');
    const path = `${BACKUP_PREFIX}/${stamp}.json.gz`;
    const up = await db.storage.from(BACKUP_BUCKET).upload(path, bytes, { contentType: 'application/gzip', upsert: false });
    if (up.error) return { ok: false, error: 'upload: ' + String(up.error.message || up.error).slice(0, 120) };
    // retention: names sort chronologically (ISO stamp), keep the newest `keep`
    let pruned = 0;
    const ls = await db.storage.from(BACKUP_BUCKET).list(BACKUP_PREFIX, { limit: 1000 });
    if (!ls.error && Array.isArray(ls.data)) {
      const names = ls.data.map((f) => f.name).filter((n) => /\.json\.gz$/.test(n)).sort().reverse();
      const old = names.slice(Math.max(1, keep)).map((n) => `${BACKUP_PREFIX}/${n}`);
      if (old.length) { const rm = await db.storage.from(BACKUP_BUCKET).remove(old); if (!rm.error) pruned = old.length; }
    }
    return { ok: true, path, bytes: bytes.length, pruned };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 200) };
  }
}
