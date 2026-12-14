// Student-certificates screens: manual production, request log, types/wording editor (live preview), settings.
// Supabase is replaced by an in-page stub (tables + a scriptable `certificates` function).
const { chromium } = require('playwright');
const fs = require('fs');
const STUB = `
window.__cert = { calls: [], updates: [], inserts: [], uploads: [], tables: {}, fn: {}, fnLog: [], errors: {} };
window.supabase = { createClient: () => {
  const S = window.__cert;
  class Q { constructor(t){ this.t=t; this.op='select'; this.eqs=[]; }
    select(){ return this; } order(k,o){ this.ord=[k,o]; return this; } limit(){ return this; }
    eq(k,v){ this.eqs.push([k,v]); return this; }
    gte(k,v){ (this.rng=this.rng||[]).push([k,'>=',v]); return this; } lte(k,v){ (this.rng=this.rng||[]).push([k,'<=',v]); return this; } range(a,b){ this.sl=[a,b]; return this; }
    update(p){ this.op='update'; this.p=p; return this; } insert(p){ this.op='insert'; this.p=p; return this; }
    upsert(p,o){ this.op='upsert'; this.p=p; this.o=o; (S.upserts=S.upserts||[]).push({ t: this.t, p, o }); return this; } delete(){ this.op='delete'; return this; }
    single(){ this.sg=1; return this; } maybeSingle(){ this.sg=2; return this; }
    then(res, rej){
      const t = S.tables[this.t];
      if (this.op === 'update') S.updates.push({ t: this.t, p: this.p, eqs: this.eqs });
      if (this.op === 'insert') S.inserts.push({ t: this.t, p: this.p });
      let r;
      if (S.errors[this.t + ':' + this.op]) r = { data: null, error: { message: S.errors[this.t + ':' + this.op] } };
      else if (this.op !== 'select') r = { data: null, error: null };
      else if (this.t.startsWith('cert') && t === undefined) r = { data: null, error: { message: 'relation does not exist' } };
      else if (this.t === 'app_state') r = { data: null, error: null };
      else { let rows = (t || []).slice(); (this.rng||[]).forEach(([k,o,v]) => { rows = rows.filter(r => o === '>=' ? new Date(r[k]) >= new Date(v) : new Date(r[k]) <= new Date(v)); }); if (this.sl) rows = rows.slice(this.sl[0], this.sl[1]+1); r = this.sg ? { data: rows[0] || null, error: null } : { data: rows, error: null }; }
      return Promise.resolve(r).then(res, rej);
    } }
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id:'U1', email:'a@a.com' } } } }), getUser: async () => ({ data: { user: { id:'U1', email:'a@a.com' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe(){} } } }), signOut: async () => ({}), signInWithPassword: async () => ({ data: { user: { id:'U1', email:'a@a.com' } } }) },
    from: t => new Q(t),
    channel: () => ({ on(){ return this; }, subscribe(){ return this; }, send: async()=>({}), unsubscribe: async()=>({}) }), removeChannel: async()=>({}),
    functions: { invoke: async (name, o) => { S.calls.push({ name, body: o.body }); const f = S.fn[o.body.action]; const v = typeof f === 'function' ? f(o.body) : f; if (v && v.__err) return { data: null, error: { message: v.__err, context: { json: async () => ({ error: v.__err }) } } }; return { data: v || { ok: false, error: 'no stub' }, error: null }; } },
    storage: { from: b => ({ upload: async (p, f, o) => { S.uploads.push({ b, p, type: f.type }); return { data: {}, error: null }; } }) },
    rpc: async () => ({ data: null, error: null }),
  };
}};`;

(async () => {
  const src = fs.readFileSync(__dirname + '/../supabase/functions/_shared/cert/template.mjs', 'utf8');
  const serverVars = [...(/TEMPLATE_VARS = \[([\s\S]*?)\];/.exec(src)[1].matchAll(/'([^']+)'/g))].map(m => m[1]);
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('dialog', d => d.accept('typed@example.com'));
  const ivrSrc = await import(require('url').pathToFileURL(__dirname + '/../supabase/functions/_shared/cert/ivr.mjs').href);
  await page.addInitScript(STUB);
  await page.addInitScript('window.__srvIvr = ' + JSON.stringify({ defaults: ivrSrc.DEFAULT_PARAMS, limits: ivrSrc.PARAM_LIMITS }));
  await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const out = await page.evaluate(async (serverVars) => {
    const T = [];
    const ok = (n, c, x) => T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + (typeof x === 'string' ? x : JSON.stringify(x))));
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const S = window.__cert;
    const setRole = r => { currentUser = { id: 'U1', email: 'a@a.com', username: 'a@a.com', displayName: 'בודק', role: r, firstLogin: false }; };
    setRole('superadmin');
    DB.users = [{ email: 'a@a.com', username: 'a@a.com', role: 'superadmin' }]; DB.settings = { shiurim: ['א', 'ב', 'ג'] }; DB.auditLog = []; DB.groups = [];
    DB.fundraisers = [
      { id: 'FR1', code: 'M1', firstName: 'יוסף', lastName: 'כהן', vaad: 'ג', idNumber: '012345678', email: 'y@x.com' },
      { id: 'FR2', code: 'M2', firstName: '<img src=x onerror=window.__xss=1>', lastName: 'לוי', vaad: 'ב', idKind: 'passport', idNumber: 'AB1', status: 'עזב' },
    ];
    document.getElementById('loginScreen').style.display = 'none'; document.getElementById('appWrapper').style.display = 'flex';
    const types = [
      { id: 'T1', code: 'bank', name: 'אישור לבנק', active: true, sort_order: 10, ivr_digit: 1, min_age: null, allowed_shiurim: [], blocked_for_scholarship: false, uses_scholarship_text: true, template_html: '# כותרת\n\n{{שם}}' },
      { id: 'T2', code: 'arnona', name: 'אישור לארנונה', active: true, sort_order: 20, ivr_digit: 2, min_age: 18, allowed_shiurim: ['ב', 'ג'], blocked_for_scholarship: false, uses_scholarship_text: false, template_html: 'ארנונה' },
      { id: 'T3', code: 'off', name: 'כבוי', active: false, sort_order: 30, ivr_digit: null, min_age: null, allowed_shiurim: [], template_html: '' },
    ];
    const settings = { id: true, sender_name: 'עזר תורה', office_email: 'office@x.org', alert_email: null, daily_limit_per_student: 5, provider_daily_limit: 100, require_active_status: true, phone_match_required: false, scholarship_text: 'מלגה', email_subject: 'נושא', email_body_student: 'שלום', email_body_other: 'מצורף', email_signature: 'בברכה', logo_path: null };
    const ago = m => new Date(Date.now() - m * 60000).toISOString();
    const log = [
      { id: 'R1', requested_at: ago(1), email_sent_at: ago(1), source: 'web', student_snapshot: { name: '<b>כהן יוסף</b>', shiur: 'ג' }, certificate_type_id: 'T1', status: 'done', delivery_email: 'y@x.com', pdf_path: '2026/R1.pdf', id_number_requested: '*****5678' },
      { id: 'R2', requested_at: ago(2), source: 'phone', student_snapshot: { name: 'לוי דוד', shiur: 'ב' }, certificate_type_id: 'T2', status: 'blocked', block_reason: 'under_age:17<18', delivery_email: null },
      { id: 'R3', requested_at: ago(3), source: 'web', student_snapshot: { name: 'פרץ' }, certificate_type_id: 'T1', status: 'failed', error_message: 'resend 422', delivery_email: 'p@x.com' },
    ];

    // 0. missing tables → banner (tables not installed yet)
    showPage('certs'); await wait(200);
    ok('banner when the tables are missing', /0004/.test(document.getElementById('certBanner').textContent), document.getElementById('certBanner').textContent);
    S.tables = { certificate_types: types, cert_settings: [settings], certificate_requests: log };
    _ce.loaded = false; await renderCertsPage(); await wait(100);
    ok('no banner once installed', document.getElementById('certBanner').innerHTML === '', '');

    // 1. client list == server list
    ok('variable list matches the server (template.mjs)', JSON.stringify(CERT_VARS) === JSON.stringify(serverVars), [CERT_VARS.filter(v => !serverVars.includes(v)), serverVars.filter(v => !CERT_VARS.includes(v))]);

    // 2. issue tab
    ok('issue tab lists only active types', [...document.querySelectorAll('#ce_type option')].map(o => o.textContent).join('|') === 'אישור לבנק|אישור לארנונה', '');
    ok('admin sees the override box', !!document.getElementById('ce_override'), '');
    document.getElementById('ce_q').value = 'יוסף'; certStudentSearch(); await wait(10);
    ok('student search', document.querySelectorAll('#ce_list button').length === 1, document.getElementById('ce_list').innerHTML);
    document.getElementById('ce_q').value = ''; certStudentSearch();
    ok('nothing typed = no list under the search box', document.querySelectorAll('#ce_list button').length === 0, document.getElementById('ce_list').innerHTML);
    document.getElementById('ce_q').value = 'לוי'; certStudentSearch();
    ok('left student is listed with his status (only when searched)', /עזב/.test(document.getElementById('ce_list').textContent) && !window.__xss, '');
    document.getElementById('ce_q').value = '';  certStudentSearch();
    await certIssue();
    ok('issuing without a student is refused', S.calls.length === 0, S.calls);
    certPickStudent('FR1');
    S.fn.issue = { ok: true, request: { id: 'RX', status: 'done', delivery_email: 'y@x.com' } };
    document.getElementById('ce_type').value = 'T2';
    await certIssue();
    const c = S.calls.find(x => x.body.action === 'issue');
    ok('issue sends student/type/label/delivery', c && c.body.studentId === 'FR1' && c.body.typeId === 'T2' && c.body.idLabel === 'id' && c.body.deliveryKind === 'student' && !c.body.override, c);
    ok('success message with PDF link', /נשלח/.test(document.getElementById('ce_res').textContent) && !!document.querySelector('#ce_res a'), document.getElementById('ce_res').innerHTML);
    S.fn.issue = { ok: false, code: 'blocked', reason: 'under_age', request: { status: 'blocked', block_reason: 'under_age:17<18' } };
    await certIssue();
    ok('blocked → readable Hebrew reason', /מתחת לגיל המינימום/.test(document.getElementById('ce_res').textContent), document.getElementById('ce_res').textContent);
    S.fn.issue = { ok: true, request: { id: 'RY', status: 'pending', error_message: 'resend 503' } };
    await certIssue(); ok('pending result explained', /ממתין/.test(document.getElementById('ce_res').textContent), document.getElementById('ce_res').textContent);
    S.fn.issue = { __err: 'forbidden' }; await certIssue();
    ok('server error shown', /forbidden/.test(document.getElementById('ce_res').textContent), document.getElementById('ce_res').textContent);
    document.getElementById('ce_dkind').value = 'typed'; document.getElementById('ce_dkind').onchange.call(document.getElementById('ce_dkind'));
    document.getElementById('ce_email').value = ' me@site.com ';
    document.getElementById('ce_override').checked = true; document.getElementById('ce_reason').value = '';
    const before = S.calls.length; await certIssue();
    ok('override without a reason is refused client-side', S.calls.length === before, '');
    document.getElementById('ce_reason').value = 'בקשת הרב'; S.fn.issue = { ok: true, request: { id: 'RZ', status: 'done', delivery_email: 'me@site.com' } }; await certIssue();
    const c2 = S.calls[S.calls.length - 1].body;
    ok('override + typed e-mail sent', c2.override === true && c2.bypassReason === 'בקשת הרב' && c2.deliveryKind === 'typed' && c2.deliveryEmail === 'me@site.com', c2);
    certPickStudent('FR2'); ok('passport student preselects passport label', document.getElementById('ce_label').value === 'passport', '');

    // 2b. one screen: live preview + edit + print + download (no e-mail)
    const PDFB64 = btoa('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    S.fn.preview = r => ({ ok: true, text: r.textOverride || 'שורה ראשונה\n\nשורה שנייה', templateText: 'שורה ראשונה\n\nשורה שנייה', edited: !!r.textOverride, missing: [], pdfBase64: PDFB64 });
    ok('preview panel starts empty', document.getElementById('ce_pmain').style.display === 'none' && document.getElementById('ce_pempty').style.display !== 'none', '');
    certPickStudent('FR1'); document.getElementById('ce_type').value = 'T1'; document.getElementById('ce_label').value = 'id';
    S.calls.length = 0; await certIssuePreview(); await wait(50);
    ok('preview appears in the same screen with the PDF', document.getElementById('ce_pmain').style.display !== 'none' && /^blob:/.test(document.getElementById('ce_pdf').src) && document.getElementById('ce_text').value.startsWith('שורה ראשונה'), document.getElementById('ce_pdf').src);
    ok('after "preview" only the document shows — the text editor is closed', getComputedStyle(document.getElementById('ce_edit')).display === 'none' && document.getElementById('ce_pacts').style.display !== 'none', '');
    certToggleEdit(); ok('the pencil opens the text editor', getComputedStyle(document.getElementById('ce_edit')).display !== 'none' && document.getElementById('ce_editbtn').getAttribute('aria-pressed') === 'true', '');
    certToggleEdit(); ok('the pencil closes it again', getComputedStyle(document.getElementById('ce_edit')).display === 'none', '');
    ok('download / print buttons above the preview do not depend on the "send to" choice', /kind: 'download'/.test(document.getElementById('ce_dl').getAttribute('onclick')) && /deliveryKind|kind: 'download'/.test(document.getElementById('ce_print').getAttribute('onclick')), '');
    const pb1 = S.calls.filter(x => x.body.action === 'preview').pop().body;
    ok('preview sends the student, the type and the ID label', pb1.studentId === 'FR1' && pb1.typeId === 'T1' && pb1.idLabel === 'id' && pb1.withPdf === true && pb1.textOverride === undefined, pb1);
    document.getElementById('ce_label').value = 'passport'; document.getElementById('ce_label').dispatchEvent(new Event('change')); await wait(80);
    ok('switching to passport redraws the preview with the passport label', S.calls.filter(x => x.body.action === 'preview').pop().body.idLabel === 'passport', '');
    document.getElementById('ce_label').value = 'id'; document.getElementById('ce_label').dispatchEvent(new Event('change')); await wait(80);
    const eta = document.getElementById('ce_text');
    eta.value = 'נוסח ערוך'; eta.dispatchEvent(new Event('input'));
    ok('editing shows the edited badge at once', document.getElementById('ce_edbadge').style.display !== 'none' && !document.getElementById('ce_reset').disabled, '');
    await wait(1000);
    ok('editing re-renders the PDF with the edited text (debounced)', S.calls.filter(x => x.body.action === 'preview').pop().body.textOverride === 'נוסח ערוך', S.calls.filter(x => x.body.action === 'preview').map(x => x.body.textOverride));
    ok('delivery list offers an on-site download', [...document.querySelectorAll('#ce_dkind option')].some(o => o.value === 'download' && /הורדה באתר/.test(o.textContent)), '');
    document.getElementById('ce_dkind').value = 'download'; document.getElementById('ce_dkind').dispatchEvent(new Event('change'));
    ok('button says "issue and download" for downloads', /הפק והורד/.test(document.getElementById('ce_go').textContent) && document.getElementById('ce_email').style.display === 'none', document.getElementById('ce_go').textContent);
    const opened = []; const realOpen = window.open; window.open = u => { opened.push(u); return null; };
    const realFetch = window.fetch; window.fetch = () => Promise.reject(new Error('blocked'));
    S.fn.issue = { ok: true, request: { id: 'RD', status: 'done', delivery_email: null } }; S.fn.url = { ok: true, url: 'https://files.example/x.pdf' };
    S.calls.length = 0; await certIssue(); await wait(50);
    const di = S.calls.find(x => x.body.action === 'issue').body;
    ok('download issue: kind=download, no e-mail, edited text travels', di.deliveryKind === 'download' && di.textOverride === 'נוסח ערוך' && di.studentId === 'FR1' && di.typeId === 'T1', di);
    ok('download: success message + file requested (falls back to opening the signed URL)', /הופק/.test(document.getElementById('ce_res').textContent) && S.calls.some(x => x.body.action === 'url' && x.body.requestId === 'RD') && opened.includes('https://files.example/x.pdf'), [document.getElementById('ce_res').textContent, opened]);
    let printed = 0; const realPrint = window.certPrintPanel; window.certPrintPanel = () => { printed++; };
    S.calls.length = 0; await certIssue({ kind: 'download', print: true }); await wait(30);
    ok('"issue and print" logs a download and then prints the preview', printed === 1 && S.calls.find(x => x.body.action === 'issue').body.deliveryKind === 'download', S.calls.map(x => x.body.action));
    window.certPrintPanel = realPrint; window.fetch = realFetch; window.open = realOpen;
    certTextReset(); await wait(900);
    ok('reset restores the saved wording and hides the badge', document.getElementById('ce_text').value.startsWith('שורה ראשונה') && document.getElementById('ce_edbadge').style.display === 'none', document.getElementById('ce_text').value);
    eta.value = 'שוב ערוך'; eta.dispatchEvent(new Event('input')); await wait(900);
    document.getElementById('ce_type').value = 'T2'; document.getElementById('ce_type').dispatchEvent(new Event('change')); await wait(100);
    ok('changing the selection drops a manual edit (it belonged to another document)', document.getElementById('ce_text').value.startsWith('שורה ראשונה') && document.getElementById('ce_edbadge').style.display === 'none', '');
    document.getElementById('ce_dkind').value = 'student'; document.getElementById('ce_dkind').dispatchEvent(new Event('change'));
    ok('normal delivery keeps the send button', /הפק ושלח/.test(document.getElementById('ce_go').textContent), '');
    // no e-mail on file → on-site download, and the file name is "ID - name - type - date time"
    document.getElementById('ce_dkind').value = 'student'; certPickStudent('FR2');
    ok('a student without an e-mail: the send button becomes download, with a note', document.getElementById('ce_dkind').value === 'student' && /הפק והורד/.test(document.getElementById('ce_go').textContent) && /אין כתובת מייל/.test(document.getElementById('ce_dnote').textContent), document.getElementById('ce_dnote').textContent);
    S.calls.length = 0; S.fn.issue = { ok: true, request: { id: 'RQX', status: 'done', delivery_kind: 'download' } };
    await certIssue();
    const dcall = S.calls.find(x => x.body.action === 'issue');
    ok('no e-mail on file: issued as a download (not blocked), with a notice', dcall && dcall.body.deliveryKind === 'download' && /לא נשלח/.test(document.getElementById('ce_res').textContent), dcall && dcall.body);
    // server disagrees (the screen believed there was an e-mail): falls back to a download once
    certPickStudent('FR1'); document.getElementById('ce_dkind').value = 'student'; certDkindChanged();
    S.calls.length = 0; S.fn.issue = { ok: false, code: 'blocked', reason: 'no_student_email', request: { status: 'blocked', block_reason: 'no_student_email' } };
    await certIssue();
    const kinds = S.calls.filter(x => x.body.action === 'issue').map(x => x.body.deliveryKind);
    ok('server-side "no e-mail" refusal retries once as a download', kinds.join() === 'student,download', kinds);
    S.fn.issue = { ok: true, request: { id: 'RQY', status: 'done', delivery_kind: 'office', delivery_email: 'o@x.org' } };
    const saveSettings = _ce.settings; _ce.settings = Object.assign({}, saveSettings, { office_email: '' });
    document.getElementById('ce_dkind').value = 'office'; S.calls.length = 0; await certIssue();
    ok('office delivery without an office e-mail: message, nothing issued', !S.calls.some(x => x.body.action === 'issue') && /לא הוגדר מייל למשרד/.test(document.getElementById('ce_res').textContent), document.getElementById('ce_res').textContent);
    _ce.settings = saveSettings;
    document.getElementById('ce_dkind').value = 'typed'; certDkindChanged(); document.getElementById('ce_email').value = ''; S.calls.length = 0; await certIssue();
    ok('typed delivery needs a valid address before anything is issued', !S.calls.some(x => x.body.action === 'issue'), S.calls.map(x => x.body.action));
    document.getElementById('ce_dkind').value = 'download'; S.calls.length = 0; S.fn.issue = { ok: true, request: { id: 'RQZ', status: 'done', delivery_kind: 'download' } };
    await certIssue();
    ok('on-site download issues without any "no e-mail" message or link', S.calls.some(x => x.body.action === 'issue' && x.body.deliveryKind === 'download') && !/אין מייל|אין כתובת/.test(document.getElementById('ce_res').textContent), document.getElementById('ce_res').textContent);
    ok('file name = ID number. student. certificate type date time', _certFileName({ idNumber: '012345678', name: 'כהן יוסף', type: 'אישור לבנק', when: '2026-12-14T18:53:00' }) === '012345678. כהן יוסף. אישור לבנק 2026-12-14 18-53.pdf', _certFileName({ idNumber: '012345678', name: 'כהן יוסף', type: 'אישור לבנק', when: '2026-12-14T18:53:00' }));
    ok('file name drops characters Windows/Android refuse', !/[\\/:*?"<>|]/.test(_certFileName({ idNumber: 'AB/1', name: 'a:b', type: 'x?y', when: Date.now() }).replace(/\.pdf$/, '')), '');
    certPickStudent('FR1'); document.getElementById('ce_dkind').value = 'student'; certDkindChanged();
    // the page is its own sidebar entry, no longer inside the fundraising group
    ok('"אישורי תלמיד" is a top-level sidebar page', !document.getElementById('sbdd-fundraising').contains(document.getElementById('sb-certs')) && !!document.querySelector('#sb-certs .sb-icon i[class^="ic-"]'), '');
    showPage('certs'); ok('current page is marked in the sidebar', document.getElementById('sb-certs').classList.contains('active') && document.getElementById('sb-certs').getAttribute('aria-current') === 'page' && !document.getElementById('sb-fundraising-group').classList.contains('has-active'), '');
    showPage('groups'); ok('a page inside a group lights the group icon', document.getElementById('sb-fundraising-group').classList.contains('has-active') && document.getElementById('sb-groups').classList.contains('active'), '');
    showPage('certs'); await wait(100); switchCertTab('issue'); await wait(50);

    // 3. log
    switchCertTab('log'); await wait(150);
    ok('log shows all rows', document.querySelectorAll('#cl_rows tr').length === 3, document.getElementById('cl_count').textContent);
    ok('log escapes names (no injected <b>)', !document.querySelector('#cl_rows b') && /<b>כהן/.test(document.getElementById('cl_rows').textContent), '');
    ok('blocked reason translated, not raw', /מתחת לגיל המינימום/.test(document.getElementById('cl_rows').textContent) && !/17<18/.test(document.getElementById('cl_rows').textContent), '');
    ok('masked id shown, never a full number', /\*\*\*\*\*5678/.test(document.getElementById('cl_rows').textContent) && !/012345678/.test(document.getElementById('cl_rows').textContent), '');
    document.getElementById('cl_status').value = 'failed'; certLogFilter();
    ok('status filter', document.querySelectorAll('#cl_rows tr').length === 1, '');
    document.getElementById('cl_status').value = ''; document.getElementById('cl_src').value = 'phone'; certLogFilter();
    ok('source filter', document.querySelectorAll('#cl_rows tr').length === 1, '');
    document.getElementById('cl_src').value = '';  certLogFilter();
    ok('only finished requests can be resent; only those with a PDF can be viewed', document.querySelectorAll('#cl_rows button[title="שליחה חוזרת"]').length === 2 && document.querySelectorAll('#cl_rows button[title="צפייה"]').length === 1, '');
    S.fn.resend = { ok: true }; await certResend('R3');
    const rs = S.calls.find(x => x.body.action === 'resend');
    ok('resend with a typed address', rs && rs.body.requestId === 'R3' && rs.body.deliveryKind === 'typed' && rs.body.deliveryEmail === 'typed@example.com', rs);

    // 4. types
    switchCertTab('types'); await wait(50);
    ok('types table', document.querySelectorAll('#ct_rows tr').length === 3, document.querySelectorAll('#ct_rows tr').length + ' / ' + _ce.types.length + ' / tab ' + _ce.tab);
    S.fn.preview = r => ({ ok: true, text: 'תצוגה: ' + (r.template || '').slice(0, 20), unknown: ['אין'], missing: [], sample: !r.studentId });
    openCertType('T1'); await wait(700);
    ok('editor loads the stored wording and the rules', document.getElementById('ct_name').value === 'אישור לבנק' && document.getElementById('ct_tpl').value.includes('{{שם}}') && document.getElementById('ct_code').disabled, '');
    ok('live preview is rendered by the server and warns about unknown variables', /^תצוגה: # כותרת/.test(document.getElementById('ct_prev').textContent) && /אין/.test(document.getElementById('ct_prevWarn').textContent), document.getElementById('ct_prev').textContent);
    const pv = S.calls.filter(x => x.body.action === 'preview').pop().body;
    ok('preview request carries the unsaved text', pv.template.includes('{{שם}}'), pv);
    const ta = document.getElementById('ct_tpl'); ta.value = 'ab'; ta.selectionStart = ta.selectionEnd = 1; certInsertVar('שם_פרטי');
    ok('variable chip inserts at the cursor', ta.value === 'a{{שם_פרטי}}b', ta.value);
    ta.value = 'חדש {{שם}}'; certPreviewSoon(0); await wait(60);
    ok('preview follows typing', /חדש/.test(document.getElementById('ct_prev').textContent), '');
    document.getElementById('ct_minAge').value = '21'; document.getElementById('ct_digit').value = '4';
    document.querySelectorAll('.ct_sh').forEach(c => { c.checked = c.value === 'ב'; });
    document.getElementById('ct_active').checked = false;
    await saveCertType();
    const up = S.updates.find(u => u.t === 'certificate_types' && u.eqs[0][1] === 'T1');
    ok('save writes the rules to the database row', up && up.p.min_age === 21 && up.p.ivr_digit === 4 && up.p.allowed_shiurim.join() === 'ב' && up.p.active === false && up.p.template_html === 'חדש {{שם}}' && !('code' in up.p), up);
    // new type
    openCertType(''); await wait(80); document.getElementById('ct_name').value = 'חדש'; document.getElementById('ct_code').value = 'Bad Code'; await saveCertType();
    ok('bad code refused', !S.inserts.some(i => i.t === 'certificate_types'), S.inserts.map(i => i.t));
    document.getElementById('ct_code').value = 'new_one'; S.errors['certificate_types:insert'] = 'duplicate key value violates unique constraint "certificate_types_ivr_digit_uq"';
    document.getElementById('ct_digit').value = '1'; await saveCertType();
    ok('duplicate phone digit explained', /הספרה כבר בשימוש/.test(document.getElementById('toastMsg').textContent), document.getElementById('toastMsg').textContent);
    delete S.errors['certificate_types:insert']; await saveCertType();
    ok('new type inserted with code and a sort order after the last', S.inserts.some(i => i.t === 'certificate_types' && i.p.code === 'new_one' && i.p.sort_order === 40), S.inserts);
    const up1 = (S.upserts || []).find(u => u.t === 'ivr_prompts' && u.p.some(x => x.key === 'שם_אישור_new_one'));
    ok('a new type gets its spoken name + menu line, never overwriting existing prompts', up1 && up1.o.ignoreDuplicates === true && up1.p.some(x => x.key === 'שם_אישור_new_one') && up1.p.some(x => x.key === 'תפריט_new_one' && /הקש 1/.test(x.tts_text)), up1);
    const dr = S.calls.filter(x => x.body.action === 'preview' && x.body.draft).length; ok('unsaved type previews through a draft', dr > 0, dr);
    // drag & drop reorder
    _ce.types = types.map(t => ({ ...t })); renderCertTypes();
    _certDragId = 'T2'; await certDrop({ preventDefault() {}, currentTarget: { dataset: { id: 'T1' } } });
    const ord = S.updates.filter(u => u.t === 'certificate_types' && 'sort_order' in u.p).slice(-3).map(u => u.eqs[0][1] + ':' + u.p.sort_order).join(',');
    ok('reorder rewrites sort_order', /T2:10/.test(ord) && /T1:20/.test(ord), ord);
    ok('list reflects the new order', document.querySelector('#ct_rows tr').dataset.id === 'T2', '');

    // 5. settings
    switchCertTab('settings');
    document.getElementById('cs_office_email').value = ''; document.getElementById('cs_daily_limit_per_student').value = '3'; document.getElementById('cs_alert_email').value = 'not-an-email';
    const nUp = S.updates.length; await saveCertSettings();
    ok('invalid e-mail refused', S.updates.length === nUp, '');
    ok('date height field is hidden until migration 0009 is applied', !document.getElementById('cs_date_top'), '');
    _ce.settings = Object.assign({}, _ce.settings, { date_top: null }); renderCertSettings();
    ok('date height field appears once the column exists', !!document.getElementById('cs_date_top'), '');
    document.getElementById('cs_office_email').value = ''; document.getElementById('cs_daily_limit_per_student').value = '3'; document.getElementById('cs_date_top').value = '90';
    document.getElementById('cs_alert_email').value = 'al@x.org'; await saveCertSettings();
    const su = S.updates.filter(u => u.t === 'cert_settings').pop();
    ok('settings saved (empty e-mail → null, numbers parsed)', su && su.p.office_email === null && su.p.daily_limit_per_student === 3 && su.p.alert_email === 'al@x.org' && su.p.require_active_status === true && su.p.letterhead_top === 170 && su.p.body_align === 'center' && su.p.date_top === 90, su);
    const f = new File(['x'], 'a.gif', { type: 'image/gif' }); const dt = new DataTransfer(); dt.items.add(f);
    const inp = document.getElementById('cs_file_letterhead'); inp.files = dt.files; await certUpload('letterhead', inp);
    ok('only PNG/JPG accepted for the letterhead', S.uploads.length === 0, S.uploads);
    const png = new File([new Uint8Array(10)], 'l.png', { type: 'image/png' }); const dt2 = new DataTransfer(); dt2.items.add(png); inp.files = dt2.files; await certUpload('letterhead', inp);
    ok('letterhead uploaded to the letterhead bucket and its path saved', S.uploads[0] && S.uploads[0].b === 'letterhead' && S.uploads[0].p === 'letterhead.png' && S.updates.some(u => u.t === 'cert_settings' && u.p.letterhead_path === 'letterhead.png'), S);

    // 5b. overview (dashboard)
    S.tables.certificate_requests.push({ id: 'R0', requested_at: new Date(Date.now() - 40 * 864e5).toISOString(), source: 'web', student_snapshot: { name: '=HYPERLINK("http://evil")', shiur: 'א' }, certificate_type_id: 'T1', status: 'done', delivery_email: 'o@x.com' });
    DB.fundraisers.forEach(f => { f.status = f.status || 'פעיל'; });
    switchCertTab('dash'); await wait(200);
    const dash = document.getElementById('certBody').textContent;
    ok('dashboard: today/month counts (the 40-day-old request is excluded)', /בקשות היום\s*3/.test(dash) && /בקשות החודש\s*3/.test(dash), dash.slice(0, 200));
    ok('dashboard: mail quota counter and failures', /1 \/ 100/.test(dash) && /resend 422/.test(dash) && /נכשלו החודש\s*1/.test(dash), dash.slice(0, 300));
    ok('dashboard: block reason translated', /מתחת לגיל המינימום/.test(dash) && !/17<18/.test(dash), '');
    ok('dashboard: missing-data chips open the existing list', document.querySelectorAll('#certBody button[onclick^="openFRMissing"]').length >= 5, '');
    ok('dashboard shows no raw HTML from names', !document.querySelector('#certBody img, #certBody script'), '');

    // 5c. log: date range, type filter, CSV
    switchCertTab('log'); await wait(150);
    ok('default range = last 30 days (old request hidden)', document.querySelectorAll('#cl_rows tr').length === 3, document.getElementById('cl_count').textContent);
    document.getElementById('cl_from').value = _certIsoDate(Date.now() - 60 * 864e5); await renderCertLog(); await wait(100);
    ok('a wider range loads the older request', document.querySelectorAll('#cl_rows tr').length === 4 && /\=HYPERLINK/.test(document.getElementById('cl_rows').textContent), document.getElementById('cl_count').textContent);
    ok('the chosen dates survive a refresh', document.getElementById('cl_from').value === _certIsoDate(Date.now() - 60 * 864e5), '');
    document.getElementById('cl_type').value = 'T2'; certLogFilter();
    ok('type filter', document.querySelectorAll('#cl_rows tr').length === 1, '');
    document.getElementById('cl_type').value = '';
    let blobText = null; const origCreate = URL.createObjectURL; let bom = false; URL.createObjectURL = b => { b.arrayBuffer().then(ab => { const u = new Uint8Array(ab); bom = u[0] === 0xEF && u[1] === 0xBB && u[2] === 0xBF; blobText = new TextDecoder().decode(ab); }); return 'blob:x'; };
    HTMLAnchorElement.prototype.click = function () { window.__dl = this.download; };
    certLogCsv(); await wait(100); URL.createObjectURL = origCreate;
    ok('CSV: BOM, header, one line per row, filename', blobText && bom && /"זמן","מקור"/.test(blobText) && blobText.split('\r\n').length === 5 && window.__dl === 'certificate-requests.csv', blobText && blobText.slice(0, 120));
    ok('CSV: formula-looking cells are neutralised', /"'=HYPERLINK/.test(blobText) && !/,"=HYPERLINK/.test(blobText), '');
    ok('CSV: no full ID number', !/012345678/.test(blobText) && /\*\*\*\*\*5678/.test(blobText), '');

    // 5d. phone line: parameters + recordings
    const srv = window.__srvIvr;
    ok('client IVR defaults/limits match the server', JSON.stringify(CERT_IVR_DEFAULTS) === JSON.stringify(srv.defaults) && JSON.stringify(CERT_IVR_LIMITS) === JSON.stringify(srv.limits), { c: CERT_IVR_DEFAULTS, s: srv.defaults });
    S.tables.ivr_prompts = [
      { key: 'שלום_הקש_מספר', tts_text: 'שלום, הקש מספר', file_path: '/1/001', description: 'פתיחה', sort_order: 10 },
      { key: 'לא_נמצא', tts_text: 'לא נמצא', file_path: null, description: 'לא נמצא', sort_order: 20 },
      { key: 'דרכון', tts_text: '<b>דרכון</b>', file_path: '', description: 'דרכון', sort_order: 30 },
    ];
    switchCertTab('ivr'); await wait(150);
    ok('recordings table: counts and states', document.querySelectorAll('#ir_rows tr[data-key]').length === 3 && /הוקלטו 1 מתוך 3/.test(document.getElementById('ir_stat').textContent), document.getElementById('ir_stat').textContent);
    ok('prompt text is escaped', !document.querySelector('#ir_rows b') && document.querySelectorAll('#ir_rows .ir_tts')[2].value === '<b>דרכון</b>', '');
    document.getElementById('ir_only').checked = true; renderCertPromptRows();
    ok('"only unrecorded" filter', document.querySelectorAll('#ir_rows tr[data-key]').length === 2, '');
    const list = certRecordList();
    ok('record list = the unrecorded ones, with key and text', /\[לא_נמצא\]/.test(list) && !/שלום_הקש_מספר/.test(list), list);
    document.getElementById('ir_only').checked = false; renderCertPromptRows();
    const rowEl = k => document.querySelector(`#ir_rows tr[data-key="${k}"]`);
    rowEl('לא_נמצא').querySelector('.ir_file').value = '../etc/passwd'; rowEl('דרכון').querySelector('.ir_file').value = '/1/007.wav';
    const nU = S.updates.length; await saveCertPrompts();
    const pu = S.updates.slice(nU).filter(u => u.t === 'ivr_prompts');
    ok('invalid path refused, valid one saved; unchanged rows untouched', pu.length === 1 && pu[0].eqs[0][1] === 'דרכון' && pu[0].p.file_path === '/1/007.wav', pu);
    ok('empty text refused', (() => { rowEl('לא_נמצא').querySelector('.ir_file').value = ''; rowEl('לא_נמצא').querySelector('.ir_tts').value = '  '; return true; })(), '');
    const nU2 = S.updates.length; await saveCertPrompts(); ok('nothing saved for an empty text', S.updates.length === nU2, '');
    document.getElementById('ip_id_timeout').value = '999'; const nU3 = S.updates.length; await saveCertIvrParams();
    ok('out-of-range parameter refused', S.updates.length === nU3, document.getElementById('ip_msg').textContent);
    document.getElementById('ip_id_timeout').value = '12'; document.getElementById('ip_mail_keyboard').value = 'Email,Keyboard=1'; document.getElementById('ip_choose_destination').checked = false;
    await saveCertIvrParams();
    const ipu = S.updates.filter(u => u.t === 'cert_settings' && u.p.ivr_params).pop();
    ok('parameters saved: numbers, booleans, separators stripped', ipu && ipu.p.ivr_params.id_timeout === 12 && ipu.p.ivr_params.choose_destination === false && ipu.p.ivr_params.mail_keyboard === 'EmailKeyboard1' && ipu.p.ivr_params.read_display === 'NO', ipu);
    window.confirm = () => true; await resetCertIvrParams();
    ok('reset writes the defaults', JSON.stringify(S.updates.filter(u => u.t === 'cert_settings' && u.p.ivr_params).pop().p.ivr_params) === JSON.stringify(srv.defaults), '');

    // 5b. the log marks downloads and hand-edited documents and offers a download
    S.tables.certificate_requests = [{ id: 'RD1', requested_at: ago(1), source: 'web', student_snapshot: { name: 'כהן יוסף', shiur: 'ג' }, certificate_type_id: 'T1', status: 'done', delivery_kind: 'download', delivery_email: null, edited: true, pdf_path: '2026/RD1.pdf' }];
    switchCertTab('log'); await wait(150);
    const lg = document.getElementById('cl_rows').textContent;
    ok('log: download target + edited badge', /הורדה באתר/.test(lg) && /נערך ידנית/.test(lg), lg);
    ok('log: a download button for rows that have a file', !!document.querySelector('#cl_rows button[onclick^="certDownloadFromLog"]'), '');
    S.calls.length = 0; const _o = window.open, _f = window.fetch; window.open = () => null; window.fetch = () => Promise.reject(new Error('x')); S.fn.url = { ok: true, url: 'https://files.example/y.pdf' };
    certDownloadFromLog('RD1'); await wait(50); window.open = _o; window.fetch = _f;
    ok('log download asks for a signed URL of that request', S.calls.some(x => x.body.action === 'url' && x.body.requestId === 'RD1'), S.calls);

    // 6. roles
    setRole('editor'); _ce.tab = 'types'; await renderCertsPage();
    ok('editor: admin tabs hidden and a safe tab is shown', document.querySelector('#certTabs [data-tab="types"]').style.display === 'none' && _ce.tab === 'issue' && !document.getElementById('ce_override'), _ce.tab);
    const n0 = S.updates.length + S.inserts.length; openCertType('T1'); await saveCertSettings(); await saveCertType();
    ok('editor cannot edit rules or settings', S.updates.length + S.inserts.length === n0 && !document.getElementById('certTypeModal').classList.contains('open'), '');
    const nE = S.updates.length; await saveCertIvrParams(); await saveCertPrompts(); await resetCertIvrParams();
    ok('editor cannot change phone-line parameters or recordings', S.updates.length === nE && document.querySelector('#certTabs [data-tab="ivr"]').style.display === 'none', '');
    setRole('viewer'); S.calls.length = 0; certPickStudent('FR1'); await certIssue();
    ok('viewer cannot issue', S.calls.filter(x => x.body.action === 'issue').length === 0, '');
    return T;
  }, serverVars);
  let bad = 0;
  out.forEach(l => { if (l.startsWith('FAIL')) { bad++; console.log(l); } });
  errors.forEach(e => { bad++; console.log(e); });
  console.log(bad ? `${bad} problem(s) in qa-certs` : `ALL ${out.length} CERT UI TESTS PASS`);
  await browser.close();
  process.exit(bad ? 1 : 0);
})();
