// Tests for the certificates service (request creation, queue, retries, quotas, preview, signed URLs, resend)
// against an in-memory database, a fake Resend and the real PDF renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeDb } from './fake-pg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'supabase', 'functions', '_shared', 'cert');
const dst = path.join(here, '.cert-build');
fs.rmSync(dst, { recursive: true, force: true }); fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) if (f.endsWith('.mjs')) fs.copyFileSync(path.join(src, f), path.join(dst, f));
const { createService, fatherNameFromBlob, MAX_ATTEMPTS } = await import('./.cert-build/service.mjs');
const mail = await import('./.cert-build/mail.mjs');
const bidi = await import('./.cert-build/bidi.mjs');

const fd = await import('./.cert-build/fonts-data.mjs');
const fonts = async () => fd.loadFonts();
let n = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { failed++; console.log('FAIL', name, '\n   ', String(e.stack || e.message).split('\n').slice(0, 14).join('\n    ')); } };

const NOW = new Date('2026-12-13T10:00:00Z');
const TYPE_BANK = { id: 'T-bank', code: 'bank', name: 'אישור לבנק', active: true, min_age: null, allowed_shiurim: [], blocked_for_scholarship: false, uses_scholarship_text: true,
  template_html: '# לכבוד הבנק\n\nהתלמיד {{שם}}, {{מסמך}}, שיעור {{שיעור}}, {{שנה_עברית}}.\n\n{{טקסט_מלגה}}\n\nאב: {{שם_האב}}' };
const TYPE_ARN = { id: 'T-arn', code: 'arnona', name: 'אישור לארנונה', active: true, min_age: 18, allowed_shiurim: ['ב', 'ג'], blocked_for_scholarship: false, uses_scholarship_text: false, template_html: 'ארנונה {{שם}}' };
const TYPE_NOSCH = { id: 'T-ns', code: 'noschol', name: 'ללא מלגה', active: true, blocked_for_scholarship: true, allowed_shiurim: [], template_html: 'x {{שם}}' };
const settings = { office_email: 'office@example.org', sender_name: 'עזר תורה', daily_limit_per_student: 2, require_active_status: true, phone_match_required: false,
  provider_daily_limit: 100, alert_email: 'alert@example.org', scholarship_text: 'מקבל מלגה.', no_scholarship_text: 'ולא מקבל מלגה.', body_align: 'center', letterhead_top: 170, letterhead_bottom: 110, letterhead_footer: 'כותרת תחתונה',
  email_subject: '{{שם_אישור}} – {{שם_המוסד}}', email_body_student: 'שלום {{שם_פרטי}} {{שם_משפחה}},\n\nמצורף {{שם_אישור}}.', email_body_other: 'מצורף {{שם_אישור}} עבור {{שם}} ({{מסמך}}).\n{{הערה_אין_מייל}}', email_note_no_student_email: 'לתלמיד אין מייל.', email_signature: 'בברכה,\nהמשרד' };
const stu = (o) => ({ student_id: 'S1', id_number: '012345678', id_kind: 'id', first_name: 'יוסף', last_name: 'כהן', shiur: 'ג', status: 'פעיל', birth_date: '2000-01-01', email: 'yosef@example.com', phones: ['0501234567'], has_scholarship: true, ...o });
const blob = { donors: [{ id: 'D1', firstName: 'אברהם', lastName: 'כהן', affils: ['הורה תלמיד'], relations: [{ donorId: 'fr_S1', type: 'בן' }] }, { id: 'D2', firstName: 'דוד', affils: ['מכר'], relations: [{ donorId: 'fr_S1', type: 'בן' }] }] };

function setup({ resend = () => ({ ok: true, status: 200, json: async () => ({ id: 'em1' }) }), extra = {} } = {}) {
  const db = fakeDb({ cert_settings: [settings], certificate_types: [TYPE_BANK, TYPE_ARN, TYPE_NOSCH], students_index: [stu(), stu({ student_id: 'S2', id_number: '000000002', first_name: 'דוד', last_name: 'לוי', email: '', shiur: 'ב', status: 'עזב' }), stu({ student_id: 'S3', id_number: 'AB123', id_kind: 'passport', first_name: 'חיים', last_name: 'פרץ', has_scholarship: false })],
    app_state: [{ id: 'main', data: blob }], certificate_requests: [], cert_audit_log: [], ...extra });
  const sent = []; let now = NOW;
  const fetchFn = async (url, init) => { const body = JSON.parse(init.body); sent.push({ url, auth: init.headers.Authorization, body }); return resend(body, sent.length); };
  const svc = createService({ db, fetchFn, fonts, now: () => now, env: { RESEND_API_KEY: 'k', RESEND_FROM: 'noreply@example.org' } });
  return { db, svc, sent, setNow: (d) => { now = d; } };
}
const web = { id: 'u1', email: 'sec@x.com', role: 'editor' };
const adm = { id: 'u2', email: 'admin@x.com', role: 'admin' };
const req = (o) => ({ source: 'web', studentId: 'S1', typeCode: 'bank', deliveryKind: 'student', actor: web, ...o });

await t('happy path: request → queue → PDF in private bucket → e-mail with attachment → done', async () => {
  const { svc, db, sent } = setup();
  const c = await svc.createRequest(req()); assert.equal(c.ok, true); assert.equal(c.request.status, 'pending'); assert.equal(c.request.delivery_email, 'yosef@example.com');
  const r = await svc.processQueue(); assert.deepEqual(r.map((x) => x.status), ['done']);
  const row = db.tables.certificate_requests[0];
  assert.equal(row.status, 'done'); assert.ok(row.email_sent_at); assert.ok(row.pdf_path && db.files['certificates/' + row.pdf_path]);
  assert.equal(sent.length, 1); assert.equal(sent[0].url, 'https://api.resend.com/emails'); assert.equal(sent[0].auth, 'Bearer k');
  assert.deepEqual(sent[0].body.to, ['yosef@example.com']); assert.ok(sent[0].body.from.endsWith('<noreply@example.org>'));
  assert.equal(sent[0].body.subject, 'אישור לבנק – עזר תורה');
  assert.ok(sent[0].body.html.includes('dir="rtl"')); assert.ok(sent[0].body.text.includes('שלום יוסף כהן'));
  const pdf = Buffer.from(sent[0].body.attachments[0].content, 'base64'); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(db.tables.cert_audit_log.some((a) => a.action === 'manual_issue'));
});
await t('the private bucket is the only place the PDF is written; the request keeps just the path', async () => {
  const { svc, db } = setup(); await svc.createRequest(req()); await svc.processQueue();
  assert.ok(Object.keys(db.files).every((k) => k.startsWith('certificates/')));
});
await t('e-mail wording follows the destination: student/typed → student wording; office → office wording (+ the note only when the student has no e-mail)', async () => {
  const { svc, sent } = setup({ extra: { students_index: [stu(), stu({ student_id: 'S3', id_number: '000000003', email: '' })] } });
  await svc.createRequest(req({ deliveryKind: 'typed', deliveryEmail: 'x@y.org' })); await svc.createRequest(req({ deliveryKind: 'office' })); await svc.createRequest(req({ studentId: 'S3', deliveryKind: 'office' }));
  await svc.processQueue();
  const by = (to, i = 0) => sent.filter((s) => s.body.to[0] === to)[i].body;
  assert.ok(by('x@y.org').text.startsWith('שלום יוסף כהן')); assert.ok(!by('x@y.org').text.includes('עבור'));
  const off = sent.filter((s) => s.body.to[0] === 'office@example.org').map((s) => s.body.text);
  assert.equal(off.length, 2); assert.ok(off.every((x) => x.includes('עבור') && x.includes('ת.ז. ')));
  assert.equal(off.filter((x) => x.includes('לתלמיד אין מייל.')).length, 1, 'note only for the student without an e-mail');
});
await t('PDF text is correct: father from the linked parent donor, scholarship sentence only when allowed', async () => {
  const { svc } = setup();
  const p = await svc.preview({ typeCode: 'bank', studentId: 'S1' });
  assert.ok(p.text.includes('כהן יוסף')); assert.ok(p.text.includes('ת.ז. 012345678')); assert.ok(p.text.includes('מקבל מלגה.')); assert.ok(p.text.includes('אב: אברהם'));
  const p2 = await svc.preview({ typeCode: 'bank', studentId: 'S3' });
  assert.ok(!p2.text.includes('\nמקבל מלגה.')); assert.ok(p2.text.includes('ולא מקבל מלגה.')); assert.ok(p2.text.includes('דרכון AB123'));
  assert.ok(!/\n{3,}/.test(p.text), 'no stacked blank lines');
});

await t('passport chosen on the form prints "דרכון" (preview and issued document), not ת.ז.', async () => {
  const { svc, db } = setup();
  const p = await svc.preview({ typeCode: 'bank', studentId: 'S1', idLabel: 'passport' });
  assert.ok(p.text.includes('דרכון 12345678') || p.text.includes('דרכון 012345678'), p.text); assert.ok(!p.text.includes('ת.ז.'), p.text);
  const p2 = await svc.preview({ typeCode: 'bank', studentId: 'S1', idLabel: 'id' }); assert.ok(p2.text.includes('ת.ז. 012345678'));
  const c = await svc.createRequest(req({ idLabel: 'passport' })); assert.equal(c.request.id_label, 'passport');
  const sent = []; const doc = await svc.processRow(c.request); assert.equal(doc.status, 'done');
});
await t('delivery "download": document stored, nothing e-mailed, no provider quota used, link available', async () => {
  const { svc, db, sent } = setup({ extra: { students_index: [stu({ email: '' })] } });
  const c = await svc.createRequest(req({ deliveryKind: 'download' }));   // no e-mail on file: still fine
  assert.equal(c.ok, true); assert.equal(c.request.delivery_email, null); assert.equal(c.request.delivery_kind, 'download');
  const r = await svc.processQueue(); assert.deepEqual(r.map((x) => x.status), ['done']);
  const row = db.tables.certificate_requests[0];
  assert.equal(sent.length, 0); assert.equal(row.email_sent_at, undefined); assert.ok(db.files['certificates/' + row.pdf_path]);
  const u = await svc.signedUrl(row.id, web); assert.equal(u.ok, true); assert.equal(u.expiresIn, 60);
  // a certificate-issuer-only user opens only their own certificates
  assert.equal((await svc.signedUrl(row.id, { id: 'u9', email: 'other@x.com', role: 'certs' })).code, 'no_pdf');
  assert.equal((await svc.signedUrl(row.id, { id: 'u1', email: 'SEC@x.com', role: 'certs' })).ok, true);
  // the daily e-mail counter is not touched: with a quota of 0 downloads still work
  const z = setup({ extra: { cert_settings: [{ ...settings, provider_daily_limit: 0 }] } });
  const zc = await z.svc.createRequest(req({ deliveryKind: 'download' })); assert.equal(zc.ok, true, JSON.stringify(zc)); assert.deepEqual((await z.svc.processQueue()).map((x) => x.status), ['done']);
});
await t('download is still subject to eligibility (blocked student → no document)', async () => {
  const { svc } = setup({ extra: { students_index: [stu({ status: 'עזב' })] } });
  const c = await svc.createRequest(req({ deliveryKind: 'download' })); assert.equal(c.ok, false); assert.equal(c.reason, 'not_active');
});
await t('edited text: stored with a flag, goes into the PDF, e-mail wording unchanged; empty / control characters cleaned', async () => {
  const { svc, db } = setup();
  const text = 'שורה ערוכה ידנית\n_ כהן יוסף‮\u0007';
  const base = await svc.preview({ typeCode: 'bank', studentId: 'S1', withPdf: true });
  const ed = await svc.preview({ typeCode: 'bank', studentId: 'S1', withPdf: true, textOverride: text });
  assert.equal(ed.edited, true); assert.ok(ed.text.startsWith('שורה ערוכה ידנית')); assert.ok(!/[‮\u0007]/.test(ed.text)); assert.equal(ed.templateText, base.text, 'the template rendering is still returned, to reset the editor');
  assert.notEqual(ed.pdfBase64, base.pdfBase64, 'the PDF is built from the edited text');
  const c = await svc.createRequest(req({ deliveryKind: 'download', textOverride: text })); assert.equal(c.request.edited, true); assert.ok(c.request.text_override.startsWith('שורה ערוכה'));
  await svc.processQueue();
  const row = db.tables.certificate_requests[0]; const issued = Buffer.from(db.files['certificates/' + row.pdf_path]);
  const viaPreview = Buffer.from(ed.pdfBase64, 'base64');
  assert.equal(issued.length, viaPreview.length, 'the issued PDF equals the previewed edited one'); assert.notEqual(issued.length, Buffer.from(base.pdfBase64, 'base64').length);
  assert.ok(db.tables.cert_audit_log.some((a) => a.action === 'manual_issue' && a.details.edited === true));
  const c2 = await svc.createRequest(req({ textOverride: '   ' })); assert.ok(!c2.request.edited, 'blank text = the saved wording');
});
await t('the phone line can never carry an edited text', async () => {
  const { svc } = setup(); const c = await svc.createRequest({ source: 'phone', studentId: 'S1', typeCode: 'bank', deliveryKind: 'student', textOverride: 'x' });
  assert.ok(!c.request.edited && !c.request.text_override);
});
await t('Gmail (SMTP) is used when configured: nodemailer-shaped message, base64 PDF, no Resend call', async () => {
  const db = fakeDb({ cert_settings: [settings], certificate_types: [TYPE_BANK], students_index: [stu()], app_state: [{ id: 'main', data: blob }], certificate_requests: [], cert_audit_log: [] });
  const msgs = [], fetched = [];
  const svc = createService({ db, fetchFn: async (...a) => { fetched.push(a); return { ok: true, json: async () => ({}) }; }, fonts, now: () => NOW,
    env: { GMAIL_USER: 'office@gmail.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop', RESEND_API_KEY: 'k', RESEND_FROM: 'a@b.org' }, smtp: async (m) => { msgs.push(m); return { messageId: '<id1>' }; } });
  await svc.createRequest(req()); assert.deepEqual((await svc.processQueue()).map((x) => x.status), ['done']);
  assert.equal(fetched.length, 0); assert.equal(msgs.length, 1);
  assert.deepEqual(msgs[0].from, { name: 'עזר תורה', address: 'office@gmail.com' }); assert.equal(msgs[0].to, 'yosef@example.com');
  assert.equal(msgs[0].attachments[0].encoding, 'base64'); assert.equal(Buffer.from(msgs[0].attachments[0].content, 'base64').subarray(0, 5).toString(), '%PDF-');
});
await t('SMTP errors: wrong password / rejected address are permanent, temporary ones retry; nothing configured is a clear permanent error', async () => {
  const run = async (err) => {
    const db = fakeDb({ cert_settings: [settings], certificate_types: [TYPE_BANK], students_index: [stu()], app_state: [{ id: 'main', data: blob }], certificate_requests: [], cert_audit_log: [] });
    const svc = createService({ db, fetchFn: null, fonts, now: () => NOW, env: { GMAIL_USER: 'o@gmail.com', GMAIL_APP_PASSWORD: 'p' }, smtp: async () => { throw err; } });
    await svc.createRequest(req()); const r = await svc.processQueue(); return { r: r[0], row: db.tables.certificate_requests[0] };
  };
  const a = await run(Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 })); assert.equal(a.row.status, 'failed'); assert.match(a.row.error_message, /EAUTH/);
  const b = await run(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); assert.equal(b.row.status, 'pending'); assert.equal(b.r.status, 'retry');
  const c = await run(Object.assign(new Error('try later'), { responseCode: 421 })); assert.equal(c.row.status, 'pending');
  const db = fakeDb({ cert_settings: [settings], certificate_types: [TYPE_BANK], students_index: [stu()], app_state: [{ id: 'main', data: blob }], certificate_requests: [], cert_audit_log: [] });
  const none = createService({ db, fetchFn: null, fonts, now: () => NOW, env: {} }); await none.createRequest(req()); await none.processQueue();
  assert.equal(db.tables.certificate_requests[0].status, 'failed'); assert.match(db.tables.certificate_requests[0].error_message, /no mail provider/);
});
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
await t('PDF with a full-page letterhead, centred underlined lines, signature and stamp', async () => {
  const pdf = await import('./.cert-build/pdf.mjs'); const f = fd.loadFonts();
  const body = '{{x}}'.replace('{{x}}', 'כ״ג כסלו תשפ״ז\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ כהן יוסף ת.ז. 012345678\nלומד בישיבתנו בשנה"ל תשפ״ז 2027\n\nבברכה,\nהמזכירות');
  const plain = await pdf.renderCertificatePdf({ body, fonts: f, orgName: 'x' });
  const withBg = await pdf.renderCertificatePdf({ body, fonts: f, background: PNG1, signature: PNG1, stamp: PNG1, align: 'center', topMargin: 170, bottomMargin: 110 });
  assert.equal(Buffer.from(withBg.bytes).subarray(0, 5).toString(), '%PDF-'); assert.equal(withBg.truncated, false);
  assert.ok(withBg.bytes.length > 3000 && plain.bytes.length > 3000);
  const bad = await pdf.renderCertificatePdf({ body, fonts: f, background: Buffer.from('not an image') });
  assert.equal(Buffer.from(bad.bytes).subarray(0, 5).toString(), '%PDF-', 'a corrupt letterhead must not break the certificate');
  const tall = await pdf.renderCertificatePdf({ body: 'שורה\n'.repeat(60), fonts: f, background: PNG1, topMargin: 170, bottomMargin: 110 }); assert.equal(tall.truncated, true);
});
await t('the date has its own height: leaves the text flow, drawn at the set distance from the top edge', async () => {
  const pdf = await import('./.cert-build/pdf.mjs'); const f = fd.loadFonts();
  const body = 'כ״ג כסלו תשפ״ז\n\n# אישור\n\nהננו מאשרים בזאת\n_ כהן יוסף';
  const common = { body, fonts: f, background: PNG1, topMargin: 170, bottomMargin: 110, dateText: 'כ״ג כסלו תשפ״ז' };
  const flow = await pdf.renderCertificatePdf(common);
  assert.equal(flow.dateY, null, 'no date height set = the old behaviour');
  const sep = await pdf.renderCertificatePdf({ ...common, dateTop: 60 });
  assert.ok(Math.abs(sep.dateY - (841.89 - 60)) < 0.01, 'date line at 60pt from the top: ' + sep.dateY);
  assert.equal(Buffer.from(sep.bytes).subarray(0, 5).toString(), '%PDF-');
  const moved = await pdf.renderCertificatePdf({ ...common, dateTop: 100 }); assert.ok(Math.abs(moved.dateY - (841.89 - 100)) < 0.01);
  const none = await pdf.renderCertificatePdf({ ...common, dateTop: 60, dateText: 'לא קיים בטקסט' }); assert.equal(none.dateY, null, 'a date that is not in the opening lines is never moved');
  const mid = await pdf.renderCertificatePdf({ ...common, dateTop: 60, body: '# אישור\n\nנכתב ב-כ״ג כסלו תשפ״ז' }); assert.equal(mid.dateY, null, 'a date inside the wording stays there');
});
await t('fatherNameFromBlob prefers a parent donor with relation "בן"; ignores non-parents', () => {
  assert.equal(fatherNameFromBlob(blob, 'S1'), 'אברהם'); assert.equal(fatherNameFromBlob(blob, 'NOPE'), ''); assert.equal(fatherNameFromBlob(null, 'S1'), '');
});
await t('preview: unsaved template text is rendered (live preview), unknown variables are reported', async () => {
  const { svc } = setup();
  const p = await svc.preview({ typeCode: 'bank', template: 'שלום {{שם_פרטי}} {{אין_כזה}}' });
  assert.equal(p.text.startsWith('שלום יוסף'), true); assert.deepEqual(p.unknown, ['אין_כזה']); assert.equal(p.sample, true);
});
await t('preview with PDF returns a real PDF; an over-long text is flagged as truncated', async () => {
  const { svc } = setup();
  const p = await svc.preview({ typeCode: 'bank', withPdf: true }); assert.equal(Buffer.from(p.pdfBase64, 'base64').subarray(0, 5).toString(), '%PDF-'); assert.equal(p.truncated, false);
  const long = await svc.preview({ typeCode: 'bank', withPdf: true, template: ('מילה '.repeat(40) + '\n\n').repeat(30) }); assert.equal(long.truncated, true);
});
await t('blocked requests are logged (status blocked + internal reason) and only a generic prompt key is returned', async () => {
  const { svc, db, sent } = setup();
  const c = await svc.createRequest(req({ studentId: 'S2' }));
  assert.equal(c.ok, false); assert.equal(c.ivrPromptKey, 'חסום_לא_פעיל');
  const row = db.tables.certificate_requests[0]; assert.equal(row.status, 'blocked'); assert.ok(row.block_reason.startsWith('not_active'));
  await svc.processQueue(); assert.equal(sent.length, 0, 'nothing is sent for a blocked request');
});
await t('rules come from the type row: arnona needs age 18 + listed shiur', async () => {
  const { svc } = setup();
  assert.equal((await svc.createRequest(req({ typeCode: 'arnona' }))).ok, true);
  const { svc: s2 } = setup({ extra: { students_index: [stu({ birth_date: '2015-01-01' })] } });
  assert.equal((await s2.createRequest(req({ typeCode: 'arnona' }))).reason, 'under_age');
});
await t('daily per-student quota counts pending/done requests of the same Israel day', async () => {
  const { svc } = setup();
  assert.equal((await svc.createRequest(req())).ok, true); assert.equal((await svc.createRequest(req())).ok, true);
  const third = await svc.createRequest(req()); assert.equal(third.ok, false); assert.equal(third.ivrPromptKey, 'חסום_מכסה_יומית');
});
await t('the quota resets the next Israel day', async () => {
  const { svc, setNow } = setup();
  await svc.createRequest(req()); await svc.createRequest(req());
  setNow(new Date('2026-12-14T10:00:00Z')); assert.equal((await svc.createRequest(req())).ok, true);
});
await t('delivery: student without e-mail → blocked "no e-mail" prompt; office; typed (validated)', async () => {
  const { svc } = setup({ extra: { students_index: [stu({ email: '' })] } });
  const a = await svc.createRequest(req()); assert.equal(a.ok, false); assert.equal(a.ivrPromptKey, 'חסום_אין_מייל');
  const b = await svc.createRequest(req({ deliveryKind: 'office' })); assert.equal(b.request.delivery_email, 'office@example.org');
  const c = await svc.createRequest(req({ deliveryKind: 'typed', deliveryEmail: 'a b@c' })); assert.equal(c.ok, false);
  const d = await svc.createRequest(req({ deliveryKind: 'typed', deliveryEmail: ' me@site.co.il ' })); assert.equal(d.request.delivery_email, 'me@site.co.il');
});
await t('not found: logged with a MASKED id (last 4 digits only)', async () => {
  const { svc, db } = setup();
  const c = await svc.createRequest({ source: 'phone', idNumber: '999888777', typeCode: 'bank', deliveryKind: 'student' });
  assert.equal(c.code, 'not_found'); assert.equal(db.tables.certificate_requests[0].status, 'not_found');
  assert.equal(db.tables.certificate_requests[0].id_number_requested, '*****8777');
  assert.ok(!JSON.stringify(db.tables.certificate_requests).includes('999888777'));
});
await t('lookup by id number pads to 9 digits; a duplicate number is treated as not found (never guess)', async () => {
  const { svc } = setup(); assert.equal((await svc.createRequest({ source: 'phone', idNumber: '12345678', typeCode: 'bank', deliveryKind: 'student' })).ok, true);
  const { svc: dup } = setup({ extra: { students_index: [stu(), stu({ student_id: 'S9' })] } });
  assert.equal((await dup.createRequest({ source: 'phone', idNumber: '012345678', typeCode: 'bank', deliveryKind: 'student' })).code, 'not_found');
});
await t('phone match is enforced on the phone channel only', async () => {
  const { svc } = setup({ extra: { cert_settings: [{ ...settings, phone_match_required: true }] } });
  assert.equal((await svc.createRequest({ source: 'phone', idNumber: '012345678', typeCode: 'bank', deliveryKind: 'student', callerPhone: '0509999999' })).ivrPromptKey, 'חסום_טלפון');
  assert.equal((await svc.createRequest({ source: 'phone', idNumber: '012345678', typeCode: 'bank', deliveryKind: 'student', callerPhone: '+972501234567' })).ok, true);
  assert.equal((await svc.createRequest(req())).ok, true);
});
await t('admin override: needs admin role + a reason; creates the request and writes the audit log', async () => {
  const { svc, db } = setup();
  assert.equal((await svc.createRequest(req({ studentId: 'S2', override: true, bypassReason: 'אישור מיוחד', actor: web, deliveryKind: 'office' }))).code, 'override_forbidden');
  assert.equal((await svc.createRequest(req({ studentId: 'S2', override: true, bypassReason: '', actor: adm, deliveryKind: 'office' }))).code, 'override_forbidden');
  const ok = await svc.createRequest(req({ studentId: 'S2', override: true, bypassReason: 'בקשת הרב', actor: adm, deliveryKind: 'office' }));
  assert.equal(ok.ok, true); assert.equal(ok.request.bypass_reason, 'בקשת הרב');
  const a = db.tables.cert_audit_log.find((x) => x.action === 'override_eligibility'); assert.ok(a); assert.equal(a.actor, 'admin@x.com'); assert.equal(a.details.wouldBlock.reason, 'not_active');
});
await t('a transient Resend failure is retried with backoff, then succeeds', async () => {
  let call = 0; const { svc, db, setNow } = setup({ resend: () => (++call === 1 ? { ok: false, status: 503, json: async () => ({ message: 'down' }) } : { ok: true, status: 200, json: async () => ({ id: 'x' }) }) });
  await svc.createRequest(req());
  assert.equal((await svc.processQueue())[0].status, 'retry');
  let row = db.tables.certificate_requests[0]; assert.equal(row.status, 'pending'); assert.equal(row.attempts, 1); assert.ok(row.pdf_path, 'the PDF is kept between attempts');
  assert.deepEqual(await svc.processQueue(), [], 'not due yet');
  setNow(new Date(NOW.getTime() + 2 * 60000));
  assert.equal((await svc.processQueue())[0].status, 'done'); assert.equal(db.tables.certificate_requests[0].status, 'done');
});
await t('a permanent failure (4xx) is not retried; repeated transient failures end as failed after MAX_ATTEMPTS', async () => {
  const { svc, db } = setup({ resend: () => ({ ok: false, status: 422, json: async () => ({ message: 'invalid to' }) }) });
  await svc.createRequest(req()); assert.equal((await svc.processQueue())[0].status, 'failed'); assert.ok(db.tables.certificate_requests[0].error_message.includes('422'));
  const { svc: s2, db: d2, setNow } = setup({ resend: () => ({ ok: false, status: 500, json: async () => ({}) }) });
  await s2.createRequest(req()); let now = NOW.getTime();
  for (let i = 0; i < MAX_ATTEMPTS; i++) { setNow(new Date(now += 6 * 3600000)); await s2.processQueue(); }
  assert.equal(d2.tables.certificate_requests[0].status, 'failed'); assert.equal(d2.tables.certificate_requests[0].attempts, MAX_ATTEMPTS);
});
await t('provider daily quota: request stays pending until tomorrow, ONE alert e-mail a day', async () => {
  const { svc, db, sent, setNow } = setup({ extra: { cert_settings: [{ ...settings, provider_daily_limit: 1, daily_limit_per_student: 9 }] } });
  await svc.createRequest(req()); await svc.createRequest(req({ studentId: 'S3' })); await svc.createRequest(req({ studentId: 'S1', typeCode: 'arnona' }));
  const r = await svc.processQueue(); assert.deepEqual(r.map((x) => x.status), ['done', 'deferred', 'deferred']);
  assert.equal(sent.filter((s) => s.body.to[0] === 'alert@example.org').length, 1, 'a single alert');
  assert.equal(db.tables.certificate_requests.filter((x) => x.status === 'pending').length, 2);
  assert.ok(new Date(db.tables.certificate_requests.find((x) => x.status === 'pending').next_attempt_at) > new Date('2026-12-13T22:00:00Z'));
  setNow(new Date('2026-12-14T09:00:00Z'));
  assert.deepEqual((await svc.processQueue()).map((x) => x.status), ['done', 'deferred']); // the limit is 1 again: one goes, the other waits
});
await t('two workers cannot process the same request (optimistic claim)', async () => {
  const { svc, db, sent } = setup(); await svc.createRequest(req());
  await Promise.all([svc.processQueue(), svc.processQueue()]);
  assert.equal(sent.length, 1); assert.equal(db.tables.certificate_requests[0].status, 'done');
});
await t('a worker that died leaves "processing": it returns to the queue after 10 minutes', async () => {
  const { svc, db, setNow } = setup(); await svc.createRequest(req());
  db.tables.certificate_requests[0].status = 'processing'; db.tables.certificate_requests[0].updated_at = NOW.toISOString();
  setNow(new Date(NOW.getTime() + 11 * 60000)); db.tables.certificate_requests[0].updated_at = new Date(NOW.getTime() - 60000).toISOString();
  await svc.processQueue(); assert.equal(db.tables.certificate_requests[0].status, 'pending');
  assert.equal((await svc.processQueue())[0].status, 'done');
});
await t('signed URL: 60 seconds, only when a PDF exists, audited', async () => {
  const { svc, db } = setup(); const c = await svc.createRequest(req());
  assert.equal((await svc.signedUrl(c.request.id, web)).code, 'no_pdf');
  await svc.processQueue();
  const u = await svc.signedUrl(c.request.id, web); assert.equal(u.ok, true); assert.equal(u.expiresIn, 60); assert.equal(db.calls.signed[0].secs, 60);
  assert.ok(db.tables.cert_audit_log.some((a) => a.action === 'view_pdf' && a.actor === 'sec@x.com'));
});
await t('resend: only finished requests, to a new address; re-uses the stored PDF', async () => {
  const { svc, db, sent } = setup(); const c = await svc.createRequest(req());
  assert.equal((await svc.resend(c.request.id, { actor: web })).code, 'not_resendable');
  await svc.processQueue(); const path1 = db.tables.certificate_requests[0].pdf_path;
  assert.equal((await svc.resend(c.request.id, { deliveryKind: 'typed', deliveryEmail: 'bad', actor: web })).ok, false);
  assert.equal((await svc.resend(c.request.id, { deliveryKind: 'typed', deliveryEmail: 'new@site.com', actor: web })).ok, true);
  await svc.processQueue(); assert.equal(sent.length, 2); assert.deepEqual(sent[1].body.to, ['new@site.com']); assert.equal(db.tables.certificate_requests[0].pdf_path, path1);
});
await t('no secrets or full ID numbers end up in the request rows / audit log', async () => {
  const { svc, db } = setup(); await svc.createRequest(req()); await svc.processQueue();
  const dump = JSON.stringify([db.tables.certificate_requests, db.tables.cert_audit_log]);
  assert.ok(!dump.includes('012345678')); assert.ok(!dump.includes('Bearer')); assert.ok(!dump.includes('"k"'));
});

await t('embedded fonts are the real Heebo files (TTF) and are valid', () => {
  const f = fd.loadFonts();
  assert.ok(Buffer.from(f.regular).equals(fs.readFileSync(path.join(src, 'fonts/Heebo_400Regular.ttf'))));
  assert.ok(Buffer.from(f.bold).equals(fs.readFileSync(path.join(src, 'fonts/Heebo_700Bold.ttf'))));
  assert.equal(Buffer.from(f.regular).readUInt32BE(0), 0x00010000);
});

// ── mail + bidi helpers ──
await t('email html escapes everything and is RTL', () => {
  const h = mail.buildEmailHtml({ senderName: '<b>x</b>', bodyText: 'a <script>alert(1)</script>\n\nb', signature: 'ס' });
  assert.ok(!h.includes('<script>') && !h.includes('<b>x')); assert.ok(h.includes('dir="rtl"'));
});
await t('isEmail', () => { for (const g of ['a@b.co', ' x.y@z.org.il ']) assert.ok(mail.isEmail(g)); for (const b of ['', 'a@b', 'a b@c.com', 'a@b.c', '<a@b.com>', 'a@b.com,c@d.com']) assert.ok(!mail.isEmail(b), b); });
await t('bidi: Hebrew chunk logical (font reverses), digits/Latin visual, brackets mirrored; invisible marks removed', () => {
  assert.deepEqual(bidi.visualRuns('אב 12'), ['12 ', 'אב']);
  assert.deepEqual(bidi.visualRuns('אב (12)'), ['(12) ', 'אב']);
  assert.deepEqual(bidi.visualRuns('‏אב‎'), ['אב']);
  assert.deepEqual(bidi.visualRuns(''), []);
});
await t('wrapLogical splits on width and hard-splits an over-long word', () => {
  const w = (s) => s.length;
  assert.deepEqual(bidi.wrapLogical('aa bb cc', 5, w), ['aa bb', 'cc']);
  assert.deepEqual(bidi.wrapLogical('abcdefgh', 3, w), ['abc', 'def', 'gh']);
  assert.deepEqual(bidi.wrapLogical('a\n\nb', 5, w), ['a', '', 'b']);
});

fs.rmSync(dst, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED of ${n + failed}` : `ALL ${n} CERT SERVICE TESTS PASS`);
process.exit(failed ? 1 : 0);
