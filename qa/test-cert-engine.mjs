// Unit tests for the certificates engine (supabase/functions/_shared/cert/*.mjs): Hebrew calendar, school year,
// eligibility, ID formatting and template rendering. The modules are copied next to this file's node_modules first,
// because Node resolves "@hebcal/core" relative to the importing module (Deno maps it via deno.json instead).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'supabase', 'functions', '_shared', 'cert');
const dst = path.join(here, '.cert-build');
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) if (f.endsWith('.mjs')) fs.copyFileSync(path.join(src, f), path.join(dst, f));

const cal = await import('./.cert-build/calendar.mjs');
const el = await import('./.cert-build/eligibility.mjs');
const tp = await import('./.cert-build/template.mjs');

let n = 0, failed = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { failed++; console.log('FAIL', name, '\n   ', e.message.split('\n').slice(0, 4).join('\n    ')); } };
const at = (iso) => new Date(iso);

// ── Hebrew calendar: known dates (independent of the library's own output) ──
t('Purim 5785 (non-leap) = 14 Adar', () => assert.equal(cal.formatHebrewDate(at('2025-03-14T10:00:00Z')), 'י״ד אדר תשפ״ה'));
t('Purim 5784 (leap) = 14 Adar II', () => assert.equal(cal.formatHebrewDate(at('2024-03-24T10:00:00Z')), 'י״ד אדר ב׳ תשפ״ד'));
t('leap year: 30 Adar I', () => assert.equal(cal.formatHebrewDate(at('2024-03-10T10:00:00Z')), 'ל׳ אדר א׳ תשפ״ד'));
t('leap year: 1 Adar II', () => assert.equal(cal.formatHebrewDate(at('2024-03-11T10:00:00Z')), 'א׳ אדר ב׳ תשפ״ד'));
t('Rosh Hashana 5787 = 12 Sep 2026', () => assert.equal(cal.formatHebrewDate(at('2026-09-12T10:00:00Z')), 'א׳ תשרי תשפ״ז'));
t('no niqqud in output', () => assert.ok(!/[֑-ׇ]/.test(cal.formatHebrewDate(at('2026-12-13T10:00:00Z')))));
t('hebrewDateFromIso', () => assert.equal(cal.hebrewDateFromIso('2025-03-14'), 'י״ד אדר תשפ״ה'));
t('hebrewDateFromIso rejects junk / impossible dates', () => { assert.equal(cal.hebrewDateFromIso('2025-02-30'), ''); assert.equal(cal.hebrewDateFromIso('x'), ''); assert.equal(cal.hebrewDateFromIso(''), ''); });
t('hebrewYearLabel', () => { assert.equal(cal.hebrewYearLabel(5787), 'תשפ״ז'); assert.equal(cal.hebrewYearLabel(5785), 'תשפ״ה'); });
t('parseHebrewYear variants', () => {
  for (const v of ['תשפ״ז', 'תשפ"ז', 'תשפז', 'ה׳תשפ״ז', '5787', 5787]) assert.equal(cal.parseHebrewYear(v), 5787, String(v));
  for (const v of ['', null, 'abc', '12', '9999']) assert.equal(cal.parseHebrewYear(v), null, String(v));
});

// ── school year: switches on 1 Elul, not on Rosh Hashana ──
t('29 Av 5785 (23 Aug 2025) is still תשפ״ה', () => assert.equal(cal.schoolYear(at('2025-08-23T10:00:00Z')).label, 'תשפ״ה'));
t('30 Av 5785 (24 Aug 2025) is still תשפ״ה', () => assert.equal(cal.schoolYear(at('2025-08-24T10:00:00Z')).label, 'תשפ״ה'));
t('1 Elul 5785 (25 Aug 2025) switches to תשפ״ו', () => assert.equal(cal.schoolYear(at('2025-08-25T10:00:00Z')).label, 'תשפ״ו'));
t('Rosh Hashana 5786 stays תשפ״ו', () => assert.equal(cal.schoolYear(at('2025-09-23T10:00:00Z')).label, 'תשפ״ו'));
t('Passover stays in the same school year', () => assert.equal(cal.schoolYear(at('2026-04-02T10:00:00Z')).label, 'תשפ״ו'));
t('the switch follows ISRAEL midnight, not UTC (21:30Z on 24 Aug = 00:30 on 25 Aug in Israel)', () => {
  assert.equal(cal.schoolYear(at('2025-08-24T20:59:00Z')).label, 'תשפ״ה');
  assert.equal(cal.schoolYear(at('2025-08-24T21:30:00Z')).label, 'תשפ״ו');
});
t('winter (UTC+2): 22:30Z is already the next civil day', () => assert.equal(cal.formatHebrewDate(at('2026-01-31T22:30:00Z')), cal.formatHebrewDate(at('2026-02-01T08:00:00Z'))));
t('school year numbers', () => {
  const sy = cal.schoolYear(at('2025-10-01T10:00:00Z'));
  assert.deepEqual([sy.hebYear, sy.prevLabel, sy.twoBackLabel, sy.gregStart, sy.gregEnd], [5786, 'תשפ״ה', 'תשפ״ד', 2025, 2026]);
});
t('override wins (label or number); an invalid override is ignored', () => {
  assert.equal(cal.schoolYear(at('2025-10-01T10:00:00Z'), 'תשפ״ט').label, 'תשפ״ט');
  assert.equal(cal.schoolYear(at('2025-10-01T10:00:00Z'), '5789').hebYear, 5789);
  assert.equal(cal.schoolYear(at('2025-10-01T10:00:00Z'), 'שטויות').label, 'תשפ״ו');
});

// ── ID formatting ──
t('ת"ז is zero-padded to 9 digits', () => { assert.equal(el.normStudentId('12345', 'id'), '000012345'); assert.equal(el.normStudentId('012345678', 'id'), '012345678'); });
t('passport is kept as typed', () => assert.equal(el.normStudentId(' ab-12345 ', 'passport'), 'ab-12345'));
t('RTL marks and spaces are stripped', () => assert.equal(el.normStudentId('‏123 456‎', 'id'), '000123456'));
t('normShiur', () => { for (const v of ['א', ' א ', 'א׳', 'וועד א', 'שיעור'.slice(0, 0) + 'א"']) assert.equal(el.normShiur(v), 'א'); });
t('normPhone', () => { assert.equal(el.normPhone('+972-50-123-4567'), '0501234567'); assert.equal(el.normPhone('050-1234567'), '0501234567'); assert.equal(el.normPhone(''), ''); });

// ── age ──
t('age: day before / on the 18th birthday', () => { assert.equal(el.ageOn('2008-01-03', at('2026-01-02T10:00:00Z')), 17); assert.equal(el.ageOn('2008-01-03', at('2026-01-03T10:00:00Z')), 18); });
t('age: 29 Feb birth date', () => { assert.equal(el.ageOn('2008-02-29', at('2026-02-28T10:00:00Z')), 17); assert.equal(el.ageOn('2008-02-29', at('2026-03-01T10:00:00Z')), 18); });
t('age: unknown / invalid birth date → null', () => { assert.equal(el.ageOn(null), null); assert.equal(el.ageOn('2008-02-30'), null); assert.equal(el.ageOn('03/01/2008'), null); });

// ── eligibility ──
const NOW = at('2026-12-13T10:00:00Z');
const S = (o = {}) => ({ status: 'פעיל', shiur: 'ג', birthDate: '2005-05-05', isAdultOverride: null, hasScholarship: false, phones: ['0501234567'], ...o });
const T = (o = {}) => ({ code: 'x', active: true, minAge: null, allowedShiurim: [], blockedForScholarship: false, ...o });
const ST = (o = {}) => ({ requireActiveStatus: true, phoneMatchRequired: false, dailyLimitPerStudent: 5, providerDailyLimit: 100, ...o });
const chk = (s, ty, st, ctx) => el.checkEligibility(s, ty, st, NOW, ctx);

t('open type: active student passes', () => assert.deepEqual(chk(S(), T(), ST()), { ok: true }));
t('inactive type is blocked', () => assert.equal(chk(S(), T({ active: false }), ST()).ok, false));
for (const status of ['עזב', 'בוגר']) t(`status ${status} is blocked with the generic "not active" prompt`, () => {
  const r = chk(S({ status }), T(), ST()); assert.equal(r.ok, false); assert.equal(r.reason, 'not_active'); assert.equal(r.ivrPromptKey, 'חסום_לא_פעיל');
});
t('a student who left gets NO certificate even when require_active_status is off', () => assert.equal(chk(S({ status: 'עזב' }), T(), ST({ requireActiveStatus: false })).ok, false));
t('empty status: blocked when strict, allowed when lenient', () => { assert.equal(chk(S({ status: '' }), T(), ST()).ok, false); assert.equal(chk(S({ status: '' }), T(), ST({ requireActiveStatus: false })).ok, true); });

t('shiur: listed passes, unlisted blocked, formatting normalised', () => {
  const ty = T({ allowedShiurim: ['ב', 'ג'] });
  assert.equal(chk(S({ shiur: 'ג' }), ty, ST()).ok, true);
  assert.equal(chk(S({ shiur: 'וועד ג׳' }), ty, ST()).ok, true);
  assert.equal(chk(S({ shiur: 'ד' }), ty, ST()).reason, 'shiur_not_allowed');
  assert.equal(chk(S({ shiur: '' }), ty, ST()).reason, 'shiur_missing');
  assert.equal(chk(S({ shiur: 'ד' }), T({ allowedShiurim: [] }), ST()).ok, true, 'empty list = everyone');
});
t('age: 18 passes on the birthday, 17 blocked', () => {
  const ty = T({ minAge: 18 });
  assert.equal(chk(S({ birthDate: '2008-12-13' }), ty, ST()).ok, true);
  assert.equal(chk(S({ birthDate: '2008-12-14' }), ty, ST()).reason, 'under_age');
});
t('age: no birth date → blocked unless adult override (and threshold ≤ 18)', () => {
  assert.equal(chk(S({ birthDate: null }), T({ minAge: 18 }), ST()).reason, 'birth_date_missing');
  assert.equal(chk(S({ birthDate: null, isAdultOverride: false }), T({ minAge: 18 }), ST()).ok, false);
  assert.equal(chk(S({ birthDate: null, isAdultOverride: true }), T({ minAge: 18 }), ST()).ok, true);
  assert.equal(chk(S({ birthDate: null, isAdultOverride: true }), T({ minAge: 21 }), ST()).ok, false, 'override cannot satisfy a threshold above 18');
});
t('age: a real birth date beats the override', () => assert.equal(chk(S({ birthDate: '2015-01-01', isAdultOverride: true }), T({ minAge: 18 }), ST()).reason, 'under_age'));
t('age: no min_age ignores the birth date entirely', () => assert.equal(chk(S({ birthDate: null }), T(), ST()).ok, true));
t('scholarship', () => {
  assert.equal(chk(S({ hasScholarship: true }), T({ blockedForScholarship: true }), ST()).ivrPromptKey, 'חסום_מלגה');
  assert.equal(chk(S({ hasScholarship: true }), T({ blockedForScholarship: false }), ST()).ok, true);
});
t('phone match: only on the phone channel, only when enabled', () => {
  const st = ST({ phoneMatchRequired: true });
  assert.equal(chk(S(), T(), st, { channel: 'phone', callerPhone: '+972501234567' }).ok, true);
  assert.equal(chk(S(), T(), st, { channel: 'phone', callerPhone: '0509999999' }).ivrPromptKey, 'חסום_טלפון');
  assert.equal(chk(S(), T(), st, { channel: 'phone' }).reason, 'phone_mismatch');
  assert.equal(chk(S(), T(), st, { channel: 'web' }).ok, true);
  assert.equal(chk(S(), T(), ST(), { channel: 'phone', callerPhone: '0509999999' }).ok, true);
  assert.equal(chk(S({ phones: [] }), T(), st, { channel: 'phone', callerPhone: '0501234567' }).ok, false);
});
t('phone match: any of the student phones counts', () => assert.equal(chk(S({ phones: ['0521111111', '0502222222'] }), T(), ST({ phoneMatchRequired: true }), { channel: 'phone', callerPhone: '050-222-2222' }).ok, true));
t('quotas', () => {
  assert.equal(chk(S(), T(), ST(), { requestsToday: 4 }).ok, true);
  assert.equal(chk(S(), T(), ST(), { requestsToday: 5 }).ivrPromptKey, 'חסום_מכסה_יומית');
  assert.equal(chk(S(), T(), ST(), { providerSentToday: 100 }).ivrPromptKey, 'חסום_עומס');
  assert.equal(chk(S(), T(), ST({ dailyLimitPerStudent: 0 }), {}).ok, false);
  assert.equal(chk(S(), T(), ST({ dailyLimitPerStudent: null, providerDailyLimit: null }), { requestsToday: 99, providerSentToday: 999 }).ok, true);
});
t('check order: status is reported before shiur/age', () => assert.equal(chk(S({ status: 'עזב', shiur: 'ד', birthDate: null }), T({ allowedShiurim: ['ב'], minAge: 18 }), ST()).reason, 'not_active'));
t('every block returns only a generic prompt key (no detail for the phone)', () => {
  const r = chk(S({ status: 'עזב' }), T(), ST());
  assert.ok(/^חסום_/.test(r.ivrPromptKey)); assert.ok(!('hasScholarship' in r));
});
t('admin override: ok, flagged, and keeps what it overrode (for the audit log)', () => {
  const r = chk(S({ status: 'עזב' }), T(), ST(), { override: true });
  assert.equal(r.ok, true); assert.equal(r.overridden, true); assert.equal(r.wouldBlock.reason, 'not_active');
  assert.deepEqual(chk(S(), T(), ST(), { override: true }), { ok: true }, 'no override flag when nothing was blocked');
});
t('engine never mutates its inputs', () => { const s = S(), ty = T({ minAge: 18 }); const a = JSON.stringify([s, ty]); chk(s, ty, ST()); assert.equal(JSON.stringify([s, ty]), a); });
t('the engine contains no business constants (rules come from the type/settings)', () => {
  const code = fs.readFileSync(path.join(src, 'eligibility.mjs'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/\b(18|21|65)\b[^\n]*(age|min)/i.test(code.replace(/min <= 18/g, '')), 'unexpected hard-coded age');
});
t('DB-row adapters', () => {
  const s = el.studentFromRow({ student_id: 'a', id_number: '1', first_name: 'י', last_name: 'כ', shiur: 'ב', status: 'פעיל', birth_date: '2000-01-01', is_adult_override: null, phones: null, has_scholarship: null });
  assert.deepEqual([s.hasScholarship, s.phones, s.idKind], [false, [], 'id']);
  assert.equal(el.certTypeFromRow({ code: 'c', name: 'n', min_age: 18, allowed_shiurim: ['ב'] }).minAge, 18);
  assert.equal(el.settingsFromRow({ require_active_status: false }).requireActiveStatus, false);
});
t('missingForType', () => {
  assert.deepEqual(el.missingForType(S({ idNumber: '', birthDate: null, shiur: '' }), T({ minAge: 18, allowedShiurim: ['ב'] })).sort(), ['birthDate', 'idNumber', 'shiur']);
  assert.deepEqual(el.missingForType(S({ idNumber: '1', birthDate: null, isAdultOverride: true }), T({ minAge: 18 })), []);
});

// ── template variables & rendering ──
const stu = { firstName: 'יוסף', lastName: 'כהן', idNumber: '12345678', idKind: 'id', shiur: 'ג', birthDate: '2005-05-05', street: 'הרב קוק', houseNumber: '12', city: 'בית שמש', neighborhood: 'רמת בית שמש', healthFund: 'מכבי', previousSchool: 'ת״ת' };
t('vars: name order, padded id, label', () => {
  const { vars } = tp.buildVars(stu, {}, NOW);
  assert.equal(vars['שם'], 'כהן יוסף'); assert.equal(vars['תז'], '012345678'); assert.equal(vars['מסמך'], 'ת.ז. 012345678'); assert.equal(vars['שיעור'], 'ג');
});
t('vars: passport request prints "דרכון X" even for a student stored with an ID', () => {
  const { vars } = tp.buildVars({ ...stu, idNumber: 'ab123' }, {}, NOW, { idLabel: 'passport' });
  assert.equal(vars['מסמך'], 'דרכון ab123'); assert.equal(vars['תווית_מסמך'], 'דרכון');
});
t('vars: school-year family', () => {
  const { vars } = tp.buildVars(stu, {}, NOW);
  assert.deepEqual([vars['שנה_עברית'], vars['שנה_קודמת'], vars['שנתיים_אחורה'], vars['שנה_לועזית'], vars['שנת_תחילת']], ['תשפ״ז', 'תשפ״ו', 'תשפ״ה', '2027', '2026']);
});
t('vars: school_year_override applies', () => assert.equal(tp.buildVars(stu, { schoolYearOverride: 'תשפ״ט' }, NOW).vars['שנה_עברית'], 'תשפ״ט'));
t('vars: derived Hebrew birth date, address, missing list', () => {
  const { vars, missing } = tp.buildVars(stu, {}, NOW, {});
  assert.equal(vars['תאריך_לידה_עברי'], cal.hebrewDateFromIso('2005-05-05'));
  assert.equal(vars['כתובת'], 'הרב קוק 12, רמת בית שמש, בית שמש');
  assert.ok(missing.includes('שם_האב')); assert.ok(!missing.includes('שם'));
});
t('render: fills, tolerates spaces, escapes HTML, reports unknown variables', () => {
  const { vars } = tp.buildVars({ ...stu, firstName: '<b>x</b>' }, {}, NOW);
  const r = tp.renderTemplate('אישור ל{{ שם_פרטי }} ({{מסמך}}) {{לא_קיים}}', vars);
  assert.ok(r.text.includes('&lt;b&gt;x&lt;/b&gt;')); assert.ok(!r.text.includes('<b>')); assert.deepEqual(r.unknown, ['לא_קיים']); assert.ok(r.text.includes('{{לא_קיים}}'));
  assert.equal(tp.renderTemplate('{{שם_פרטי}}', vars, { html: false }).text, '<b>x</b>');
});
t('render: usedVars', () => assert.deepEqual(tp.usedVars('{{שם}} {{ תז }} {{שם}}').sort(), ['שם', 'תז']));
t('every variable the editor offers is produced by buildVars', () => { const { vars } = tp.buildVars(stu, {}, NOW); for (const k of tp.TEMPLATE_VARS) assert.ok(k in vars, k); });

fs.rmSync(dst, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED of ${n + failed}` : `ALL ${n} CERT ENGINE TESTS PASS`);
process.exit(failed ? 1 : 0);
