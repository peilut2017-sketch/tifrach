// The single eligibility engine, shared by the website (manual production) and the phone line.
// Pure: no I/O, no clock of its own, no business constants — every rule comes from certType / settings
// (i.e. from the database, editable in the admin screens).
import { israelCivilDate } from './calendar.mjs';

/** "וועד א" / "א׳" / ' א ' → "א" (mirrors normShiur() in the website). */
export function normShiur(v) {
  return String(v == null ? '' : v).replace(/^\s*וועד\s*/, '').replace(/["'׳״\s]/g, '');
}

/** digits only, +972… / 972… → 0… (mirrors norm_phone() in the database). */
export function normPhone(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '').replace(/^972/, '0');
  return d || '';
}

/** ת"ז is zero-padded to 9 digits; a passport is kept as typed (mirrors normStudentId() in the website). */
export function normStudentId(v, kind = 'id') {
  v = String(v == null ? '' : v).trim().replace(/[‎‏‪-‮\s]/g, '');
  if (!v) return '';
  if (kind === 'passport') return v;
  const d = v.replace(/\D/g, '');
  return d ? (d.length < 9 ? d.padStart(9, '0') : d) : '';
}

/** Full years between a YYYY-MM-DD birth date and the Israel civil date of `now`; null when unknown/invalid. */
export function ageOn(birthDate, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(birthDate || ''));
  if (!m) return null;
  const by = +m[1], bm = +m[2], bd = +m[3];
  const probe = new Date(by, bm - 1, bd);
  if (probe.getFullYear() !== by || probe.getMonth() !== bm - 1 || probe.getDate() !== bd) return null;
  const t = israelCivilDate(now);
  let age = t.y - by;
  if (t.m < bm || (t.m === bm && t.d < bd)) age--;
  return age;
}

/** students_index row (snake_case) → the camelCase shape the engine reads. */
export function studentFromRow(r) {
  return {
    id: r.student_id, idNumber: r.id_number, idKind: r.id_kind || 'id',
    firstName: r.first_name || '', lastName: r.last_name || '',
    shiur: r.shiur, status: r.status, birthDate: r.birth_date,
    isAdultOverride: r.is_adult_override, email: r.email, phones: r.phones || [],
    hasScholarship: !!r.has_scholarship,
  };
}
/** certificate_types row → engine shape. */
export function certTypeFromRow(r) {
  return {
    code: r.code, name: r.name, active: r.active !== false, minAge: r.min_age,
    allowedShiurim: r.allowed_shiurim || [], blockedForScholarship: !!r.blocked_for_scholarship,
  };
}
/** cert_settings row → engine shape. */
export function settingsFromRow(r) {
  return {
    requireActiveStatus: r.require_active_status !== false, phoneMatchRequired: !!r.phone_match_required,
    dailyLimitPerStudent: r.daily_limit_per_student, providerDailyLimit: r.provider_daily_limit,
    schoolYearOverride: r.school_year_override,
  };
}

const block = (reason, ivrPromptKey, detail) => ({ ok: false, reason, ivrPromptKey, detail });

/**
 * checkEligibility(student, certType, settings, now, ctx) → { ok:true } | { ok:false, reason, ivrPromptKey, detail }
 *
 * `reason` is the INTERNAL code (stored in certificate_requests.block_reason, shown to staff).
 * `ivrPromptKey` is the only thing the phone ever says — always a generic sentence, never a detail.
 *
 * Order (as specified): status → shiur → age → scholarship → phone match → daily quota → provider quota.
 * ctx (all optional): { channel:'phone'|'web', callerPhone, requestsToday, providerSentToday, noMail (a download: the e-mail quota does not apply), override }
 *   - requestsToday: certificates already produced for this student today (the caller counts them in the DB)
 *   - providerSentToday: e-mails already sent today by the whole system
 *   - override (web only, admin): skip every block; the result is { ok:true, overridden:true, wouldBlock } so
 *     the caller can write it to the audit log.
 */
export function checkEligibility(student, certType, settings, now = new Date(), ctx = {}) {
  const res = evaluate(student || {}, certType || {}, settings || {}, now, ctx || {});
  if (!res.ok && ctx && ctx.override === true) {
    return { ok: true, overridden: true, wouldBlock: { reason: res.reason, detail: res.detail } };
  }
  return res;
}

function evaluate(student, certType, settings, now, ctx) {
  if (certType.active === false) return block('type_inactive', 'חסום_לא_זכאי', certType.code);

  // 1. active student. (A student who left is never active, so he can't get any certificate — Bituach Leumi included.)
  const status = String(student.status == null ? '' : student.status).trim();
  const strict = settings.requireActiveStatus !== false;
  const activeOk = strict ? status === 'פעיל' : (status === '' || status === 'פעיל');
  if (!activeOk) return block('not_active', 'חסום_לא_פעיל', status || '(ריק)');

  // 2. shiur
  const allowed = (certType.allowedShiurim || []).map(normShiur).filter(Boolean);
  if (allowed.length) {
    const sh = normShiur(student.shiur);
    if (!sh) return block('shiur_missing', 'חסום_לא_זכאי');
    if (!allowed.includes(sh)) return block('shiur_not_allowed', 'חסום_לא_זכאי', sh);
  }

  // 3. age
  if (certType.minAge != null && Number.isFinite(+certType.minAge)) {
    const min = +certType.minAge;
    const age = ageOn(student.birthDate, now);
    if (age == null) {
      // no (valid) birth date: allowed only with an explicit "adult" flag, and only for a threshold of 18 or less
      if (!(student.isAdultOverride === true && min <= 18)) return block('birth_date_missing', 'חסום_לא_זכאי');
    } else if (age < min) {
      return block('under_age', 'חסום_לא_זכאי', `${age}<${min}`);
    }
  }

  // 4. scholarship
  if (certType.blockedForScholarship && student.hasScholarship) return block('scholarship', 'חסום_מלגה');

  // 5. caller phone must match one of the student's phones (phone channel only, when enabled)
  if (settings.phoneMatchRequired && ctx.channel === 'phone') {
    const caller = normPhone(ctx.callerPhone);
    const phones = (student.phones || []).map(normPhone).filter(Boolean);
    if (!caller || !phones.includes(caller)) return block('phone_mismatch', 'חסום_טלפון');
  }

  // 6. quotas
  const dl = settings.dailyLimitPerStudent;
  if (dl != null && Number.isFinite(+dl) && Number(ctx.requestsToday || 0) >= +dl) {
    return block('daily_limit', 'חסום_מכסה_יומית', `${ctx.requestsToday || 0}/${dl}`);
  }
  const pl = settings.providerDailyLimit;
  if (!ctx.noMail && pl != null && Number.isFinite(+pl) && Number(ctx.providerSentToday || 0) >= +pl) {
    return block('provider_limit', 'חסום_עומס', `${ctx.providerSentToday || 0}/${pl}`);
  }
  return { ok: true };
}

/** Which student fields are missing for this certificate (feeds the "missing data" screen). */
export function missingForType(student, certType) {
  const m = [];
  if (!student.idNumber) m.push('idNumber');
  if ((certType.allowedShiurim || []).length && !normShiur(student.shiur)) m.push('shiur');
  if (certType.minAge != null && ageOn(student.birthDate) == null && student.isAdultOverride !== true) m.push('birthDate');
  return m;
}
