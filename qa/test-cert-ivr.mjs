// Simulated phone calls against the Yemot endpoint logic: a "Yemot" that re-sends every value keyed so far (sticky parameters),
// executes the plain-text command it gets, and the in-memory database + fake Resend behind it.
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
const { createService } = await import('./.cert-build/service.mjs');
const ivr = await import('./.cert-build/ivr.mjs');
const fd = await import('./.cert-build/fonts-data.mjs');

let n = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { failed++; console.log('FAIL', name, '\n   ', String(e.stack || e.message).split('\n').slice(0, 8).join('\n    ')); } };

const KEY = 'secret-key-123';
const NOW = new Date('2026-12-13T10:00:00Z');
const TYPES = [
  { id: 'T1', code: 'bank', name: 'אישור לבנק', active: true, sort_order: 10, ivr_digit: 1, min_age: null, allowed_shiurim: [], blocked_for_scholarship: false, uses_scholarship_text: false, template_html: '# אישור\n\n{{שם}}' },
  { id: 'T2', code: 'arnona', name: 'אישור לארנונה', active: true, sort_order: 20, ivr_digit: 2, min_age: 18, allowed_shiurim: ['ב', 'ג'], blocked_for_scholarship: false, uses_scholarship_text: false, template_html: '# אישור\n\n{{שם}}' },
  { id: 'T3', code: 'noschol', name: 'ללא מלגה', active: true, sort_order: 30, ivr_digit: 3, min_age: null, allowed_shiurim: [], blocked_for_scholarship: true, template_html: 'x' },
  { id: 'T9', code: 'off', name: 'כבוי', active: false, sort_order: 40, ivr_digit: 9, allowed_shiurim: [], template_html: 'x' },
];
const PROMPTS = Object.fromEntries([
  ['שלום', 'שלום'], ['שלום_הקש_מספר', 'שלום, הקש את מספר תעודת הזהות'], ['לא_נמצא', 'המספר לא נמצא, נסה שנית'], ['לא_נמצא_סיום', 'המספר לא נמצא, פנה למזכירות'],
  ['שאלת_סוג_מסמך', 'לתעודת זהות הקש 1, לדרכון הקש 2'], ['תעודת_זהות', 'תעודת זהות'], ['דרכון', 'דרכון'], ['אישור_בחירה', 'לאישור הקש 1, לשינוי הקש 2'],
  ['בחירת_יעד', 'לשליחה למייל המשרד הקש 1, להקשת כתובת מייל הקש 2'], ['הקש_מייל', 'הקש את כתובת המייל'], ['מייל_לא_תקין', 'כתובת המייל אינה תקינה'],
  ['הצלחה', 'האישור יישלח למייל התלמיד'], ['הצלחה_משרד', 'האישור יישלח למייל המשרד'], ['הצלחה_מייל_שהוקש', 'האישור יישלח לכתובת שהוקשה'], ['הצלחה_מזכירות', 'האישור יישלח למזכירות'],
  ['חסום_מלגה', 'חסום מלגה'], ['חסום_טלפון', 'חסום טלפון'], ['חסום_אין_מייל', 'חסום אין מייל'], ['חסום_לא_פעיל', 'לא ניתן להפיק אישור, פנה למזכירות'], ['חסום_לא_זכאי', 'אינך זכאי'],
  ['חסום_מכסה_יומית', 'מכסה יומית'], ['חסום_עומס', 'עומס'], ['שגיאה_כללית', 'אירעה שגיאה'],
  ['תפריט_bank', 'לאישור לבנק הקש 1'], ['תפריט_arnona', 'לאישור לארנונה הקש 2'], ['תפריט_noschol', 'לאישור ללא מלגה הקש 3'],
  ['שם_אישור_bank', 'אישור לבנק'], ['שם_אישור_arnona', 'אישור לארנונה'], ['שם_אישור_noschol', 'ללא מלגה'],
].map(([k, v]) => [k, { key: k, tts_text: v, file_path: null }]));
const settings = { office_email: 'office@example.org', sender_name: 'עזר תורה', daily_limit_per_student: 2, require_active_status: true, phone_match_required: false, provider_daily_limit: 100,
  email_subject: '{{שם_אישור}}', email_body_student: 'שלום', email_body_other: 'משרד {{הערה_אין_מייל}}', email_signature: 'בברכה', ivr_params: {}, no_scholarship_text: '' };
const stu = (o) => ({ student_id: 'S1', id_number: '012345678', id_kind: 'id', first_name: 'יוסף', last_name: 'כהן', shiur: 'ג', status: 'פעיל', birth_date: '2000-01-01', email: 'y@example.com', phones: ['0501234567'], has_scholarship: false, ...o });

function world({ params = {}, setts = {}, students, prompts } = {}) {
  const db = fakeDb({
    cert_settings: [{ ...settings, ...setts, ivr_params: { ...params } }], certificate_types: TYPES.map((x) => ({ ...x })), ivr_prompts: Object.values(prompts || PROMPTS).map((x) => ({ ...x })),
    students_index: students || [stu(), stu({ student_id: 'S2', id_number: '000000002', first_name: 'דוד', last_name: 'לוי', status: 'עזב' }), stu({ student_id: 'S3', id_number: '000000003', first_name: 'חיים', last_name: 'פרץ', shiur: 'ד', email: '' }),
      stu({ student_id: 'S4', id_number: '000000004', first_name: 'צבי', last_name: 'שור', has_scholarship: true })],
    certificate_requests: [], cert_audit_log: [], ivr_sessions: [], app_state: [{ id: 'main', data: {} }],
  });
  const sent = []; const pending = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ id: 'e' }) }; };
  const svc = createService({ db, fetchFn, fonts: async () => fd.loadFonts(), now: () => NOW, env: { RESEND_API_KEY: 'k', RESEND_FROM: 'noreply@example.org' } });
  const deps = { svc, db, now: () => NOW, env: { IVR_KEY: KEY }, waitUntil: (p) => pending.push(p) };
  return { db, svc, deps, sent, pending, settle: () => Promise.all(pending.splice(0)) };
}

/** A simulated call: Yemot keeps every keyed value and re-sends it on every request. */
function phoneCall(w, { callId = 'C1', phone = '0501234567' } = {}) {
  const acc = {}; const log = []; let last = null;
  const send = async (extra = {}) => {
    const r = await ivr.handleIvr(w.deps, { key: KEY, ApiCallId: callId, ApiPhone: phone, ApiDID: '0771234567', ApiExtension: '5', ...acc, ...extra });
    log.push(r.body); last = r; return r;
  };
  const readName = (body) => { const m = /^read=[^=]*=([^,]*),/.exec(body || ''); return m ? m[1] : null; };
  return {
    log, acc, get last() { return last; },
    start: () => send(),
    /** key a value for the question that is being asked */
    async key(v) { const nm = readName(last.body); assert.ok(nm, 'no read command to answer: ' + last.body); acc[nm] = v; return send(); },
    hangup: () => send({ hangup: 'yes' }),
    readName: () => readName(last.body),
  };
}
const fields = (body) => body.replace(/^read=[^=]*=/, '').split(',');
const elems = (body) => (body.startsWith('read=') ? body.slice(5, body.indexOf('=', 5)) : body.replace(/^id_list_message=/, '').replace(/&go_to_folder=hangup$/, '')).split('.');
const walkToMenu = async (c, id = '12345678') => { await c.start(); await c.key(id); await c.key('1'); return c.key('1'); };

await t('wrong or missing key → forbidden (also a rotation key works; a too-short key never authenticates)', async () => {
  const w = world();
  assert.deepEqual(await ivr.handleIvr(w.deps, { ApiCallId: 'x' }), { status: 403, body: 'forbidden' });
  assert.equal((await ivr.handleIvr(w.deps, { key: 'nope', ApiCallId: 'x' })).status, 403);
  assert.equal((await ivr.handleIvr(w.deps, { key: KEY + '!', ApiCallId: 'x' })).status, 403);
  assert.equal((await ivr.handleIvr({ ...w.deps, env: { IVR_KEY: KEY, IVR_KEY_NEXT: 'next-key-456' } }, { key: 'next-key-456', ApiCallId: 'x' })).status, 200);
  assert.equal((await ivr.handleIvr({ ...w.deps, env: { IVR_KEY: 'short' } }, { key: 'short', ApiCallId: 'x' })).status, 403);
  assert.equal((await ivr.handleIvr({ ...w.deps, env: {} }, { key: '', ApiCallId: 'x' })).status, 403, 'unset IVR_KEY must refuse everything');
  assert.equal(w.db.tables.ivr_sessions.length, 1, 'only the authenticated request created a session');
});
await t('first step: greeting + ID question, exact command (15 fields, max 9, min 5, timeout 10, nothing else set)', async () => {
  const c = phoneCall(world()); const r = await c.start();
  assert.equal(r.status, 200); assert.equal(r.body, 'read=t-שלום הקש את מספר תעודת הזהות=id,,9,5,10,,,,,,,,,,');
  const f = fields(r.body); assert.equal(f.length, 15);
});
await t('yes/no questions: display = NO (field 6) and confirm = no (field 15)', async () => {
  const c = phoneCall(world()); await c.start(); const r = await c.key('12345678');
  const f = fields(r.body); assert.equal(f.length, 15); assert.equal(f[0], 'doc'); assert.deepEqual([f[2], f[3]], ['1', '1']); assert.equal(f[5], 'NO'); assert.equal(f[14], 'no');
  assert.ok(r.body.startsWith('read=t-שלום.t-יוסף.t-כהן.t-לתעודת זהות הקש 1 לדרכון הקש 2=doc'), r.body);
});
await t('full successful call: ID → doc type → confirm → menu → destination → success; request queued and e-mailed after the call', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); await c.key('12345678'); await c.key('1');
  let r = await c.key('1'); // confirm the doc type
  assert.equal(c.readName(), 'cert');
  assert.equal(r.body.split('=')[1], 't-לאישור לבנק הקש 1.t-לאישור לארנונה הקש 2.t-לאישור ללא מלגה הקש 3', 'menu in sort order, only active types, fixed digits');
  r = await c.key('1'); assert.equal(c.readName(), 'dest'); assert.ok(r.body.includes('t-לשליחה למייל המשרד הקש 1'));
  r = await c.key('1');
  assert.equal(r.body, 'id_list_message=t-אישור לבנק.t-האישור יישלח למייל המשרד&go_to_folder=hangup');
  const req = w.db.tables.certificate_requests; assert.equal(req.length, 1);
  assert.ok(['pending', 'processing'].includes(req[0].status)); assert.deepEqual([req[0].source, 'x', req[0].delivery_kind, req[0].delivery_email, req[0].id_label, req[0].ivr_call_id, req[0].caller_phone], ['phone', 'x', 'office', 'office@example.org', 'id', 'C1', '0501234567']);
  assert.equal(w.db.tables.ivr_sessions.length, 0, 'state cleared at the end');
  await w.settle(); assert.equal(w.sent.length, 1); assert.deepEqual(w.sent[0].to, ['office@example.org']); assert.equal(w.db.tables.certificate_requests[0].status, 'done');
});
await t('passport + typed e-mail: label is "passport", the typed address is used', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); await c.key('12345678'); await c.key('2'); await c.key('1'); await c.key('1'); await c.key('2');
  assert.equal(c.readName(), 'mail'); const f = fields(c.last.body); assert.equal(f[0], 'mail'); assert.equal(f[2], '0'); assert.equal(f[3], '0'); assert.equal(f[4], '30'); assert.equal(f[5], 'EmailKeyboard'); assert.equal(f[14], '', 'Yemot reads the address back and asks for confirmation itself');
  const r = await c.key(' Me@Site.CO.il ');
  assert.equal(r.body, 'id_list_message=t-אישור לבנק.t-האישור יישלח לכתובת שהוקשה&go_to_folder=hangup');
  const row = w.db.tables.certificate_requests[0]; assert.deepEqual([row.id_label, row.delivery_kind, row.delivery_email], ['passport', 'typed', 'me@site.co.il']);
});
await t('wrong ID ×3: each retry uses a NEW parameter name, every attempt is logged (masked), then a closing message + hang-up', async () => {
  const w = world(); const c = phoneCall(w); await c.start();
  let r = await c.key('99999999'); assert.equal(r.body, 'read=t-המספר לא נמצא נסה שנית=id1,,9,5,10,,,,,,,,,,');
  r = await c.key('88888888'); assert.ok(r.body.includes('=id2,'));
  r = await c.key('77777777'); assert.equal(r.body, 'id_list_message=t-המספר לא נמצא פנה למזכירות&go_to_folder=hangup');
  const rows = w.db.tables.certificate_requests; assert.equal(rows.length, 3); assert.ok(rows.every((x) => x.status === 'not_found'));
  assert.deepEqual(rows.map((x) => x.id_number_requested), ['******99', '******88', '******77'].map((x) => x.replace(/\*+/, '*'.repeat(4)).slice(0, 6)).map((_, i) => ['9999', '8888', '7777'][i] ? '****' + ['9999', '8888', '7777'][i] : _));
  assert.equal(w.db.tables.ivr_sessions.length, 0);
});
await t('a changed mind: choosing 2 on the confirmation asks the document question again with a fresh parameter name', async () => {
  const c = phoneCall(world()); await c.start(); await c.key('12345678'); await c.key('1');
  const r = await c.key('2'); assert.equal(c.readName(), 'doc1'); assert.ok(r.body.startsWith('read=t-לתעודת זהות הקש 1 לדרכון הקש 2=doc1,'));
  await c.key('2'); await c.key('2'); assert.equal(c.readName(), 'doc2');
  await c.key('1'); assert.equal(c.readName(), 'ok2'); // names are never reused
});
await t('no parameter name is ever reused within a call and every response has at most ONE read command', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); await c.key('11111111'); await c.key('12345678'); await c.key('7'); await c.key('1'); await c.key('2'); await c.key('1'); await c.key('1');
  await c.key('2'); await c.key('bad'); await c.key('also bad'); await c.key('a@b.co');
  const names = c.log.map((b) => /^read=/.test(b) ? /^read=[^=]*=([^,]*),/.exec(b)[1] : null).filter(Boolean);
  assert.equal(new Set(names).size, names.length, names.join());
  for (const b of c.log) assert.ok((b.match(/read=/g) || []).length <= 1, b);
});
await t('invalid answers: doc type 5 is asked again; a menu digit that does not exist is asked again; 3 bad tries end the call', async () => {
  const c = phoneCall(world()); await c.start(); await c.key('12345678');
  let r = await c.key('5'); assert.equal(c.readName(), 'doc1');
  await c.key('1'); await c.key('1'); assert.equal(c.readName(), 'cert');
  r = await c.key('9'); assert.equal(c.readName(), 'cert1', 'a digit of an inactive type is not accepted'); await c.key('0'); r = await c.key('4');
  assert.equal(r.body, 'id_list_message=t-אירעה שגיאה&go_to_folder=hangup');
});
await t('invalid e-mail ×3 ends the call; one valid retry is accepted', async () => {
  let w = world(); let c = phoneCall(w); await walkToMenu(c); await c.key('1'); await c.key('2');
  let r = await c.key('nope'); assert.equal(c.readName(), 'mail1'); assert.ok(r.body.startsWith('read=t-כתובת המייל אינה תקינה=mail1,'));
  r = await c.key('a@b'); r = await c.key('x'); assert.ok(r.body.includes('אירעה שגיאה') && r.body.includes('go_to_folder=hangup'));
  assert.equal(w.db.tables.certificate_requests.length, 0);
  w = world(); c = phoneCall(w); await walkToMenu(c); await c.key('1'); await c.key('2'); await c.key('bad'); r = await c.key('ok@mail.com'); assert.ok(r.body.includes('הצלחה') || r.body.includes('יישלח'));
});
await t('inactive student: generic message, call ends, the attempt is logged with the reason', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); const r = await c.key('2');
  assert.equal(r.body, 'id_list_message=t-לא ניתן להפיק אישור פנה למזכירות&go_to_folder=hangup');
  const row = w.db.tables.certificate_requests[0]; assert.deepEqual([row.status, row.block_reason.split(':')[0], row.student_id], ['blocked', 'not_active', 'S2']);
  assert.ok(!r.body.includes('לוי') && !r.body.includes('דוד'), 'no student detail is spoken');
});
await t('shiur not allowed: refused right after the choice (before asking for a destination), generic message', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); await c.key('3'); await c.key('1'); await c.key('1');
  const r = await c.key('2'); // arnona is for ב–ג, this student is in ד
  assert.equal(r.body, 'id_list_message=t-אינך זכאי&go_to_folder=hangup');
  const row = w.db.tables.certificate_requests[0]; assert.equal(row.status, 'blocked'); assert.ok(row.block_reason.startsWith('shiur_not_allowed')); assert.equal(row.certificate_type_id, 'T2');
});
await t('scholarship-blocked type → "חסום_מלגה"', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); await c.key('4'); await c.key('1'); await c.key('1');
  assert.equal((await c.key('3')).body, 'id_list_message=t-חסום מלגה&go_to_folder=hangup');
});
await t('daily quota: the third certificate of the day is refused with the quota message', async () => {
  const w = world();
  for (const id of ['C1', 'C2']) { const c = phoneCall(w, { callId: id }); await walkToMenu(c); await c.key('1'); await c.key('1'); }
  const c = phoneCall(w, { callId: 'C3' }); await walkToMenu(c);
  assert.equal((await c.key('1')).body, 'id_list_message=t-מכסה יומית&go_to_folder=hangup');
});
await t('phone match (when enabled): a different caller is refused with a generic phone message', async () => {
  const w = world({ setts: { phone_match_required: true } });
  const ok = phoneCall(w, { callId: 'A', phone: '+972501234567' }); await walkToMenu(ok); assert.ok((await ok.key('1')).body.startsWith('read='));
  const bad = phoneCall(w, { callId: 'B', phone: '0529999999' }); await walkToMenu(bad); assert.equal((await bad.key('1')).body, 'id_list_message=t-חסום טלפון&go_to_folder=hangup');
});
await t('destination menu switched off: student e-mail if he has one (הצלחה), else the office (הצלחה_מזכירות)', async () => {
  const w = world({ params: { choose_destination: false } });
  let c = phoneCall(w, { callId: 'A' }); await walkToMenu(c); let r = await c.key('1');
  assert.equal(r.body, 'id_list_message=t-אישור לבנק.t-האישור יישלח למייל התלמיד&go_to_folder=hangup'); assert.equal(w.db.tables.certificate_requests[0].delivery_email, 'y@example.com');
  c = phoneCall(w, { callId: 'B' }); await c.start(); await c.key('000000003'); await c.key('1'); await c.key('1'); r = await c.key('1');
  assert.equal(r.body, 'id_list_message=t-אישור לבנק.t-האישור יישלח למזכירות&go_to_folder=hangup'); assert.equal(w.db.tables.certificate_requests[1].delivery_email, 'office@example.org');
});
await t('certificate-choice confirmation (setting on): one extra question, 2 goes back to the menu', async () => {
  const w = world({ params: { confirm_certificate_choice: true } }); const c = phoneCall(w); await walkToMenu(c);
  let r = await c.key('1'); assert.equal(c.readName(), 'cok'); assert.ok(r.body.startsWith('read=t-אישור לבנק.t-לאישור הקש 1 לשינוי הקש 2=cok,'));
  r = await c.key('2'); assert.equal(c.readName(), 'cert1');
  await c.key('2'); r = await c.key('1'); assert.equal(c.readName(), 'dest');
});
await t('the command parameters come from the settings (display / confirm / keyboard / timeouts), not from the code', async () => {
  const w = world({ params: { read_display: 'Digits', read_confirm: 'yes', id_max_digits: 10, id_min_digits: 6, id_timeout: 15, mail_keyboard: 'HebrewKeyboard', mail_timeout: 40, menu_timeout: 9 } });
  const c = phoneCall(w); let r = await c.start(); assert.deepEqual(fields(r.body).slice(2, 5), ['10', '6', '15']);
  r = await c.key('12345678'); const f = fields(r.body); assert.deepEqual([f[4], f[5], f[14]], ['9', 'Digits', 'yes']);
  await c.key('1'); await c.key('1'); await c.key('1'); r = await c.key('2'); assert.equal(fields(r.body)[5], 'HebrewKeyboard'); assert.equal(fields(r.body)[4], '40');
});
await t('recordings: a file path is played with f- (extension stripped, no dots); otherwise the computer voice', async () => {
  const prompts = { ...PROMPTS, שלום_הקש_מספר: { key: 'שלום_הקש_מספר', tts_text: 'x', file_path: '/5/001.wav' }, שלום: { key: 'שלום', tts_text: 'שלום', file_path: ' 7/12 ' } };
  const c = phoneCall(world({ prompts })); let r = await c.start(); assert.ok(r.body.startsWith('read=f-/5/001=id,'), r.body);
  r = await c.key('12345678'); assert.ok(r.body.startsWith('read=f-7/12.t-יוסף.t-כהן.t-'), r.body);
});
await t('spoken text is sanitised: . - " \' & | , = never reach the command', async () => {
  assert.equal(ivr.sanitizeTts('א.ב-ג"ד\'ה&ו|ז,ח=ט'), 'א ב ג ד ה ו ז ח ט');
  const prompts = { ...PROMPTS, שלום_הקש_מספר: { key: 'שלום_הקש_מספר', tts_text: 'שלום, הקש "מספר" - תודה. a=b&c|d', file_path: '' } };
  const r = await phoneCall(world({ prompts })).start(); assert.equal(r.body.split('=')[1], 't-שלום הקש מספר תודה a b c d');
  const w = world({ students: [stu({ first_name: 'יוסף-חיים', last_name: 'בן "דוד"' })] }); const c = phoneCall(w); await c.start();
  const r2 = await c.key('12345678'); assert.ok(r2.body.includes('t-יוסף.t-חיים.t-בן.t-דוד'), r2.body);
});
await t('hang-up: empty string, state cleared; also mid-call', async () => {
  const w = world(); const c = phoneCall(w); await c.start(); await c.key('12345678');
  assert.equal(w.db.tables.ivr_sessions.length, 1); const r = await c.hangup();
  assert.deepEqual(r, { status: 200, body: '' }); assert.equal(w.db.tables.ivr_sessions.length, 0);
});
await t('a repeated request without an answer repeats the same question and does not advance', async () => {
  const w = world(); const c = phoneCall(w); const a = await c.start(); const b = await c.key('12345678'); const again = await ivr.handleIvr(w.deps, { key: KEY, ApiCallId: 'C1', ApiPhone: '0501234567', ...c.acc });
  assert.equal(again.body, b.body); assert.equal(a.body.includes('id'), true);
});
await t('rate limit: a number that opens too many calls is refused; call ids are independent', async () => {
  const w = world({ params: { max_calls_per_phone: 3 } });
  for (let i = 0; i < 3; i++) assert.ok((await phoneCall(w, { callId: 'R' + i, phone: '0501111111' }).start()).body.startsWith('read='));
  assert.equal((await phoneCall(w, { callId: 'R9', phone: '0501111111' }).start()).body, 'id_list_message=t-עומס&go_to_folder=hangup');
  assert.ok((await phoneCall(w, { callId: 'R10', phone: '0502222222' }).start()).body.startsWith('read='));
});
await t('a runaway call (too many steps) is cut off', async () => {
  const w = world({ params: { max_steps: 5 } }); const c = phoneCall(w); await c.start(); let r;
  for (let i = 0; i < 8; i++) { if (!c.readName()) break; r = await c.key('1'); }
  assert.ok(/אירעה שגיאה|עומס/.test(c.last.body) || c.last.body.includes('go_to_folder=hangup'));
});
await t('privacy: the full ID number is never spoken and never stored; e-mail addresses are not spoken', async () => {
  const w = world(); const c = phoneCall(w); await walkToMenu(c, '12345678'); await c.key('1'); await c.key('1');
  const all = c.log.join('\n'); assert.ok(!all.includes('012345678') && !all.includes('y@example.com'));
  const dump = JSON.stringify([w.db.tables.certificate_requests, w.db.tables.cert_audit_log, w.db.tables.ivr_sessions]);
  assert.ok(!dump.includes('012345678') && !dump.includes('12345678'), 'no full ID in requests / audit / session state');
});
await t('a failure inside the call never leaks details: generic error + hang-up', async () => {
  const w = world(); const c = phoneCall(w); await c.start();
  w.svc.lookupStudentByNumber = async () => { throw new Error('boom 012345678'); };
  const r = await c.key('12345678'); assert.equal(r.body, 'id_list_message=t-אירעה שגיאה&go_to_folder=hangup');
});
await t('missing call id is rejected; missing recording keys fall back to a readable default', async () => {
  const w = world(); assert.equal((await ivr.handleIvr(w.deps, { key: KEY })).status, 400);
  const empty = world({ prompts: {} }); const r = await phoneCall(empty).start(); assert.ok(r.body.startsWith('read=t-שלום הקש מספר=id,'), r.body);
});

await t('a type without its own prompt rows is still spoken by its name (not by a machine key)', async () => {
  const w = world({ params: { choose_destination: false } });
  w.db.tables.ivr_prompts = w.db.tables.ivr_prompts.filter((p) => !p.key.startsWith('שם_אישור_') && !p.key.startsWith('תפריט_'));
  const c = phoneCall(w); const m = await walkToMenu(c); assert.ok(m.body.includes('t-לאישור לבנק הקש 1'), m.body);
  const r = await c.key('1'); assert.equal(r.body, 'id_list_message=t-אישור לבנק.t-האישור יישלח למייל התלמיד&go_to_folder=hangup');
});
await t('admin-edited parameters are normalised on the server (ranges, booleans, no command separators)', async () => {
  const P = ivr.normalizeParams({ id_max_digits: 999, id_min_digits: 0, id_timeout: 'abc', mail_timeout: -5, choose_destination: 'false', confirm_certificate_choice: 'true',
    read_display: 'NO,evil=1&x|y', mail_keyboard: '', max_id_attempts: 2.6, bogus: 1 });
  assert.equal(P.id_max_digits, 20); assert.equal(P.id_min_digits, 1); assert.equal(P.id_timeout, 10, 'garbage keeps the default'); assert.equal(P.mail_timeout, 5);
  assert.equal(P.choose_destination, false); assert.equal(P.confirm_certificate_choice, true);
  assert.equal(P.read_display, 'NOevil1xy'); assert.equal(P.mail_keyboard, 'EmailKeyboard'); assert.equal(P.max_id_attempts, 3); assert.ok(!('bogus' in P));
  assert.deepEqual(ivr.normalizeParams(null), ivr.DEFAULT_PARAMS);
  assert.ok(ivr.normalizeParams({ id_min_digits: 9, id_max_digits: 5 }).id_min_digits <= 5);
  const w = world({ params: { read_display: 'NO,1,2,3=4' } }); const r = await phoneCall(w).start();
  assert.equal(r.body.split('=').length, 3, r.body); assert.equal(r.body.split(',').length, 15, r.body);
});

fs.rmSync(dst, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED of ${n + failed}` : `ALL ${n} CERT IVR TESTS PASS`);
process.exit(failed ? 1 : 0);
