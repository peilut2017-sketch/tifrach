// Minimal in-memory stand-in for a service-role supabase-js client (tables + storage) — only what the certificates
// service uses: select/insert/update/delete with eq/in/gte/lte/order/limit/single/maybeSingle, and storage upload/download/createSignedUrl.
export function fakeDb(seed = {}) {
  const tables = {}; for (const [k, v] of Object.entries(seed)) tables[k] = v.map((r) => ({ ...r }));
  const files = {}; let seq = 0; const calls = { signed: [] };
  const uuid = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  function from(name) {
    tables[name] = tables[name] || [];
    const st = { op: 'select', filters: [], order: null, limit: null, payload: null, single: null, returning: false };
    const run = () => {
      const T = tables[name];
      const pass = (r) => st.filters.every(([op, k, v]) => {
        const x = r[k];
        if (op === 'eq') return x === v || (x == null && v == null) || String(x) === String(v);
        if (op === 'in') return v.includes(x);
        if (op === 'gte') return x != null && String(x) >= String(v);
        if (op === 'lte') return x != null && String(x) <= String(v);
        return true;
      });
      let out = [];
      if (st.op === 'insert') {
        const rows = (Array.isArray(st.payload) ? st.payload : [st.payload]).map((p) => {
          const r = { id: p.id || (name === 'cert_audit_log' ? ++seq : uuid()), requested_at: new Date().toISOString(), at: new Date().toISOString(), attempts: 0, next_attempt_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...p };
          T.push(r); return r;
        }); out = rows;
      } else if (st.op === 'update') {
        T.filter(pass).forEach((r) => { Object.assign(r, st.payload); if (!('updated_at' in st.payload)) r.updated_at = new Date().toISOString(); out.push(r); });
      } else if (st.op === 'upsert') {
        const pk = name === 'ivr_sessions' ? 'call_id' : 'id'; const p = st.payload; const ex = T.find((r) => r[pk] === p[pk]);
        if (ex) Object.assign(ex, p); else T.push({ ...p }); out = [ex || p];
      } else if (st.op === 'delete') { out = T.filter(pass); out.forEach((r) => T.splice(T.indexOf(r), 1)); }
      else out = T.filter(pass);
      if (st.order) out = [...out].sort((a, b) => (st.order.asc ? 1 : -1) * cmp(a[st.order.k], b[st.order.k]));
      if (st.limit != null) out = out.slice(0, st.limit);
      if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
      out = JSON.parse(JSON.stringify(out));
      if (st.single === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: 'expected one row, got ' + out.length } };
      if (st.single === 'maybe') return out.length > 1 ? { data: null, error: { message: 'multiple rows' } } : { data: out[0] || null, error: null };
      return { data: st.op === 'select' || st.returning ? out : null, error: null };
    };
    const b = {
      select() { if (st.op !== 'select') st.returning = true; return b; },
      insert(p) { st.op = 'insert'; st.payload = p; return b; },
      update(p) { st.op = 'update'; st.payload = p; return b; },
      upsert(p) { st.op = 'upsert'; st.payload = p; return b; },
      delete() { st.op = 'delete'; return b; },
      eq(k, v) { st.filters.push(['eq', k, v]); return b; },
      in(k, v) { st.filters.push(['in', k, v]); return b; },
      gte(k, v) { st.filters.push(['gte', k, v]); return b; },
      lte(k, v) { st.filters.push(['lte', k, v]); return b; },
      order(k, o) { st.order = { k, asc: !o || o.ascending !== false }; return b; },
      limit(n) { st.limit = n; return b; },
      range(a, z) { st.range = [a, z]; return b; },
      single() { st.single = 'single'; return b; },
      maybeSingle() { st.single = 'maybe'; return b; },
      then(res, rej) { try { return Promise.resolve(run()).then(res, rej); } catch (e) { return Promise.reject(e); } },
    };
    return b;
  }
  const storage = { from(bucket) {
    return {
      async upload(path, bytes) { files[bucket + '/' + path] = Uint8Array.from(bytes); return { data: { path }, error: null }; },
      async download(path) { const f = files[bucket + '/' + path]; return f ? { data: new Blob([f]), error: null } : { data: null, error: { message: 'not found' } }; },
      async list(prefix) { const pre = bucket + '/' + prefix + '/'; return { data: Object.keys(files).filter((k) => k.startsWith(pre)).map((k) => ({ name: k.slice(pre.length) })), error: null }; },
      async remove(paths) { paths.forEach((p) => { delete files[bucket + '/' + p]; }); return { data: paths.map((p) => ({ name: p })), error: null }; },
      async createSignedUrl(path, secs) { if (!files[bucket + '/' + path]) return { data: null, error: { message: 'not found' } }; calls.signed.push({ path, secs }); return { data: { signedUrl: `https://x.supabase.co/sign/${bucket}/${path}?t=1&e=${secs}` }, error: null }; },
    };
  } };
  return { from, storage, tables, files, calls };
}
