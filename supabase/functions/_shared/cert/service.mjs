// Certificates service: request creation (eligibility), queue processing (PDF → Storage → e-mail), preview, signed URLs.
// All I/O is injected (`db` = a service-role supabase-js client, `fetchFn`, `fonts`, `now`), so it runs unchanged
// in the Deno Edge Function and in the Node unit tests.
import { checkEligibility, studentFromRow, certTypeFromRow, settingsFromRow, normStudentId } from './eligibility.mjs';
import { buildVars, renderTemplate, tidyText, usedVars } from './template.mjs';
import { israelDayStart, nextIsraelDayStart } from './calendar.mjs';
import { renderCertificatePdf } from './pdf.mjs';
import { buildEmailHtml, createMailer, toBase64, isEmail } from './mail.mjs';

export const MAX_ATTEMPTS = 5;
const BACKOFF_MIN = [1, 5, 15, 60, 240];
const ADMIN_ROLES = ['admin', 'superadmin'];

/** edited certificate text: no control characters, bounded size (it is printed on the letterhead, so it is kept plain) */
const cleanText = (t) => String(t).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').slice(0, 6000).trim();
const maskId = (v) => { const d = String(v || '').replace(/\s/g, ''); return d ? '*'.repeat(Math.max(0, d.length - 4)) + d.slice(-4) : null; };
const sampleStudent = {
  student_id: 'sample', id_number: '012345678', id_kind: 'id', first_name: 'יוסף', last_name: 'כהן', shiur: 'ג', status: 'פעיל',
  birth_date: '2005-05-05', birth_date_heb: '', has_scholarship: true, street: 'הרב קוק', house_number: '12', city: 'בית שמש',
  neighborhood: 'רמת בית שמש', health_fund: 'מכבי', previous_school: 'ת״ת', email: 'student@example.com', phones: [],
};

/** Father's first name from the donor card linked to the student (same rule as the website's frFatherName). */
export function fatherNameFromBlob(blob, studentId) {
  const donors = (blob && blob.donors) || [];
  const isParent = (d) => {
    const list = Array.isArray(d.affils) && d.affils.length ? d.affils : String(d.affil || '').split(/[,،;]/).map((x) => x.trim());
    return list.some((a) => a === 'הורה תלמיד' || a === 'הורה בוגר');
  };
  const rel = (d) => (d.relations || []).find((r) => r.donorId === 'fr_' + studentId);
  const linked = donors.filter((d) => rel(d));
  const d = linked.find((x) => isParent(x) && rel(x).type === 'בן') || linked.find(isParent);
  return d ? String(d.firstName || '').trim() : '';
}

export function createService({ db, fetchFn, env = {}, fonts, now = () => new Date(), smtp }) {
  const mailer = createMailer({ env, fetchFn, smtp });
  const q = async (p) => { const r = await p; if (r.error) throw new Error(r.error.message || String(r.error)); return r.data; };

  const getSettings = async () => (await q(db.from('cert_settings').select('*').maybeSingle())) || {};
  const getType = async ({ id, code }) => (await q(db.from('certificate_types').select('*').eq(id ? 'id' : 'code', id || code).maybeSingle()));
  const getStudent = async (studentId) => (await q(db.from('students_index').select('*').eq('student_id', studentId).maybeSingle()));
  const audit = (actor, action, entityId, details) =>
    db.from('cert_audit_log').insert({ actor: actor || 'system', action, entity: 'certificate_requests', entity_id: entityId || null, details: details || null });

  async function countToday(studentId) {
    const start = israelDayStart(now()).toISOString();
    const rows = await q(db.from('certificate_requests').select('id').eq('student_id', studentId).gte('requested_at', start).in('status', ['pending', 'processing', 'done']));
    return rows.length;
  }
  async function sentToday() {
    const rows = await q(db.from('certificate_requests').select('id').gte('email_sent_at', israelDayStart(now()).toISOString()));
    return rows.length;
  }

  async function findStudentByIdNumber(idNumber, kind) {
    const rows = await q(db.from('students_index').select('*').eq('id_number', normStudentId(idNumber, kind === 'passport' ? 'passport' : 'id')));
    return rows.length === 1 ? rows[0] : null; // ambiguous (duplicate) = treated as not found, never guess
  }

  /** The eligibility engine with the live counters (today's requests for this student, e-mails sent today). */
  async function decide(student, type, settings, t, ctx) {
    return checkEligibility(studentFromRow(student), certTypeFromRow(type), settingsFromRow(settings), t, {
      ...ctx, requestsToday: await countToday(student.student_id), providerSentToday: ctx.noMail ? 0 : await sentToday(),   // a download sends no e-mail, so the e-mail quota does not apply
    });
  }

  function resolveDelivery(kind, typed, student, settings) {
    if (kind === 'download') return { email: null };   // produced for the website only: nothing is sent
    if (kind === 'office') return isEmail(settings.office_email) ? { email: settings.office_email.trim() } : { error: 'no_office_email' };
    if (kind === 'typed') return isEmail(typed) ? { email: typed.trim() } : { error: 'bad_typed_email' };
    return isEmail(student.email) ? { email: student.email.trim() } : { error: 'no_student_email' };
  }

  // ── phone line helpers (no request is created until the caller has chosen everything) ──
  /** ת"ז (padded to 9 digits) or a passport typed on the keypad. Several matches = treated as not found, never guess. */
  async function lookupStudentByNumber(number) {
    const raw = String(number || '').replace(/\D/g, '');
    if (!raw) return null;
    const vals = [...new Set([normStudentId(raw, 'id'), raw])];
    const rows = await q(db.from('students_index').select('*').in('id_number', vals));
    return rows.length && new Set(rows.map((r) => r.student_id)).size === 1 ? rows[0] : null;
  }
  /** Same checks as createRequest, without creating anything. Never returns details meant for the caller. */
  async function precheck({ studentId, typeId, callerPhone }) {
    const [settings, type, student] = await Promise.all([getSettings(), getType({ id: typeId }), getStudent(studentId)]);
    if (!type || !student) return { ok: false, reason: 'not_found', ivrPromptKey: 'שגיאה_כללית' };
    return decide(student, type, settings, now(), { channel: 'phone', callerPhone });
  }
  /** The generic status check done right after the ID is found (no certificate chosen yet). */
  async function statusCheck(student) {
    const settings = await getSettings();
    return checkEligibility(studentFromRow(student), { active: true, minAge: null, allowedShiurim: [], blockedForScholarship: false }, settingsFromRow(settings), now(), {}); // status only: the phone / quota checks come after a certificate is chosen
  }
  /** Every attempt is logged (masked id only). kind: 'not_found' | 'blocked'. */
  async function logAttempt({ kind, idNumber, student, typeId, reason, callId, callerPhone, idLabel }) {
    return q(db.from('certificate_requests').insert({
      requested_at: now().toISOString(), next_attempt_at: now().toISOString(), source: 'phone', status: kind,
      student_id: student ? student.student_id : null,
      student_snapshot: student ? { name: `${student.last_name} ${student.first_name}`.trim(), shiur: student.shiur || null } : null,
      id_number_requested: maskId(student ? student.id_number : idNumber), certificate_type_id: typeId || null, id_label: idLabel || null,
      block_reason: reason || null, ivr_call_id: callId || null, caller_phone: callerPhone || null,
    }).select().single());
  }
  /** Settings + active types (with a phone digit) + prompts, cached for a few seconds: the phone line must answer fast. */
  const ctxCache = { at: 0, v: null };
  async function ivrContext() {
    if (ctxCache.v && now().getTime() - ctxCache.at < 20000) return ctxCache.v;
    const [settings, types, prompts] = await Promise.all([
      getSettings(),
      q(db.from('certificate_types').select('*').eq('active', true).order('sort_order', { ascending: true })),
      q(db.from('ivr_prompts').select('*')),
    ]);
    ctxCache.v = { settings, types: types.filter((x) => x.ivr_digit != null), prompts: Object.fromEntries(prompts.map((p) => [p.key, p])) };
    ctxCache.at = now().getTime();
    return ctxCache.v;
  }

  /**
   * Creates a request row after the eligibility checks. Blocked/not-found attempts are logged too.
   * input: { source, studentId | idNumber, idLabel, typeId | typeCode, deliveryKind, deliveryEmail,
   *          actor:{id,email,role}, override, bypassReason, callId, callerPhone }
   */
  async function createRequest(input) {
    const settings = await getSettings();
    const type = await getType({ id: input.typeId, code: input.typeCode });
    if (!type) return { ok: false, code: 'type_not_found' };
    const t = now();
    const base = {
      requested_at: t.toISOString(), next_attempt_at: t.toISOString(),
      source: input.source, certificate_type_id: type.id, id_label: input.idLabel || null,
      delivery_kind: input.deliveryKind || 'student', ivr_call_id: input.callId || null, caller_phone: input.callerPhone || null,
      requested_by: (input.actor && input.actor.id) || null, requested_by_email: (input.actor && input.actor.email) || null,
    };
    const student = input.studentId ? await getStudent(input.studentId) : await findStudentByIdNumber(input.idNumber, input.idLabel);
    if (!student) {
      const row = await q(db.from('certificate_requests').insert({ ...base, status: 'not_found', id_number_requested: maskId(input.idNumber), block_reason: 'student_not_found' }).select().single());
      return { ok: false, code: 'not_found', ivrPromptKey: 'לא_נמצא', request: row };
    }
    const snap = { name: `${student.last_name} ${student.first_name}`.trim(), shiur: student.shiur || null };
    const withStudent = { ...base, student_id: student.student_id, student_snapshot: snap, id_number_requested: maskId(student.id_number) };

    const canOverride = input.override === true && input.actor && ADMIN_ROLES.includes(input.actor.role) && String(input.bypassReason || '').trim().length >= 3;
    if (input.override === true && !canOverride) return { ok: false, code: 'override_forbidden' };

    const decision = await decide(student, type, settings, t, { channel: input.source, callerPhone: input.callerPhone, override: canOverride, noMail: withStudent.delivery_kind === 'download' });
    if (!decision.ok) {
      const row = await q(db.from('certificate_requests').insert({ ...withStudent, status: 'blocked', block_reason: decision.reason + (decision.detail ? ':' + decision.detail : '') }).select().single());
      return { ok: false, code: 'blocked', reason: decision.reason, ivrPromptKey: decision.ivrPromptKey, request: row };
    }

    const editedText = input.source === 'web' && typeof input.textOverride === 'string' && input.textOverride.trim() ? cleanText(input.textOverride) : '';
    const dest = resolveDelivery(withStudent.delivery_kind, input.deliveryEmail, student, settings);
    if (dest.error) {
      const row = await q(db.from('certificate_requests').insert({ ...withStudent, status: 'blocked', block_reason: dest.error }).select().single());
      return { ok: false, code: 'blocked', reason: dest.error, ivrPromptKey: 'חסום_אין_מייל', request: row };
    }
    const row = await q(db.from('certificate_requests').insert({
      ...withStudent, delivery_email: dest.email, status: 'pending', bypass_reason: decision.overridden ? String(input.bypassReason).trim() : null,
      // the text as edited on the screen before issuing (web only); the request is flagged so the log shows it was hand-edited
      ...(editedText ? { text_override: editedText, edited: true } : {}),
    }).select().single());
    if (decision.overridden) await audit(input.actor.email, 'override_eligibility', row.id, { reason: input.bypassReason, wouldBlock: decision.wouldBlock, type: type.code });
    if (input.source === 'web') await audit(input.actor && input.actor.email, 'manual_issue', row.id, { type: type.code, student: student.student_id, delivery: withStudent.delivery_kind, edited: !!editedText });
    return { ok: true, request: row };
  }

  async function loadAsset(bucket, path) {
    if (!path) return null;
    try {
      const { data, error } = await db.storage.from(bucket).download(path);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    } catch { return null; }
  }

  /** text + pdf for a student/type. `template` overrides the stored wording (live preview of unsaved edits). */
  async function buildDocument({ type, studentRow, settings, idLabel, template, textOverride }) {
    const tpl = template != null ? template : (type.template_html || '');
    let fatherName = '';
    if (usedVars(tpl).includes('שם_האב') && studentRow.student_id !== 'sample') {
      const st = await q(db.from('app_state').select('data').eq('id', 'main').maybeSingle());
      fatherName = fatherNameFromBlob(st && st.data, studentRow.student_id);
    }
    const student = { ...studentFromRow(studentRow), street: studentRow.street, houseNumber: studentRow.house_number, city: studentRow.city,
      neighborhood: studentRow.neighborhood, healthFund: studentRow.health_fund, previousSchool: studentRow.previous_school, birthDateHeb: studentRow.birth_date_heb };
    const { vars, missing } = buildVars(student, { schoolYearOverride: settings.school_year_override, orgName: settings.sender_name, scholarshipText: settings.scholarship_text, noScholarshipText: settings.no_scholarship_text },
      now(), { idLabel: idLabel || studentRow.id_kind, fatherName, usesScholarshipText: type.uses_scholarship_text, certName: type.name });
    const { text, unknown } = renderTemplate(tpl, vars, { html: false });
    const edited = typeof textOverride === 'string' && textOverride.trim() ? cleanText(textOverride) : null;
    return { text: edited != null ? edited : tidyText(text), unknown: edited != null ? [] : unknown, missing: missing.filter((k) => usedVars(tpl).includes(k)), vars, student, edited: edited != null, template_text: tidyText(text) };
  }

  async function makePdf({ type, doc, settings }) {
    const [background, logo, signature, stamp, f] = await Promise.all([
      loadAsset('letterhead', settings.letterhead_path), loadAsset('letterhead', settings.logo_path), loadAsset('letterhead', settings.signature_path), loadAsset('letterhead', settings.stamp_path), fonts(),
    ]);
    return renderCertificatePdf({ docTitle: type.name, body: doc.text, orgName: settings.sender_name, footer: settings.letterhead_footer, background, logo, signature, stamp, fonts: f,
      align: settings.body_align, topMargin: settings.letterhead_top, bottomMargin: settings.letterhead_bottom,
      dateTop: settings.date_top, dateText: doc.vars && doc.vars['תאריך'] });
  }

  async function preview({ typeId, typeCode, template, studentId, withPdf, draft, idLabel, textOverride }) {
    const settings = await getSettings();
    // `draft` = a type that is not saved yet (the editor's "new type"): only its display fields matter for the wording
    const type = draft ? { code: 'draft', name: String(draft.name || 'אישור').slice(0, 120), uses_scholarship_text: draft.uses_scholarship_text === true, template_html: '' } : await getType({ id: typeId, code: typeCode });
    if (!type) return { ok: false, code: 'type_not_found' };
    const studentRow = studentId ? await getStudent(studentId) : sampleStudent;
    if (!studentRow) return { ok: false, code: 'student_not_found' };
    const doc = await buildDocument({ type, studentRow, settings, template, idLabel, textOverride });
    const out = { ok: true, text: doc.text, templateText: doc.template_text, edited: doc.edited, unknown: doc.unknown, missing: doc.missing, sample: !studentId };
    if (withPdf) { const r = await makePdf({ type: { ...type, name: type.name }, doc, settings }); out.truncated = r.truncated; out.pdfBase64 = toBase64(r.bytes); }
    return out;
  }

  async function sendAlert(settings, subject, text) {
    if (!isEmail(settings.alert_email) || !mailer.configured) return;
    await mailer.send({ fromName: settings.sender_name, to: settings.alert_email.trim(), subject, html: buildEmailHtml({ senderName: settings.sender_name, bodyText: text, signature: '' }), text });
  }

  async function processRow(row) {
    const settings = await getSettings();
    const fail = async (msg, permanent) => {
      const attempts = (row.attempts || 0) + 1;
      const dead = permanent || attempts >= MAX_ATTEMPTS;
      await db.from('certificate_requests').update({
        status: dead ? 'failed' : 'pending', attempts, error_message: String(msg).slice(0, 300),
        next_attempt_at: new Date(now().getTime() + BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60000).toISOString(),
      }).eq('id', row.id);
      return { id: row.id, status: dead ? 'failed' : 'retry', error: msg };
    };
    try {
      const type = await getType({ id: row.certificate_type_id });
      const studentRow = row.student_id ? await getStudent(row.student_id) : null;
      if (!type || !studentRow) return await fail('type or student no longer exists', true);

      const doc = await buildDocument({ type, studentRow, settings, idLabel: row.id_label, textOverride: row.text_override });
      let pdfBytes = null, pdfPath = row.pdf_path;
      if (pdfPath) pdfBytes = await loadAsset('certificates', pdfPath);
      if (!pdfBytes) {
        const r = await makePdf({ type, doc, settings });
        pdfBytes = r.bytes;
        pdfPath = `${now().getUTCFullYear()}/${row.id}.pdf`;
        const up = await db.storage.from('certificates').upload(pdfPath, pdfBytes, { contentType: 'application/pdf', upsert: true });
        if (up.error) return await fail('storage: ' + up.error.message, false);
        await db.from('certificate_requests').update({ pdf_path: pdfPath }).eq('id', row.id);
      }

      // "download": the document is for the website only (Storage + a signed link) — no e-mail, no provider quota
      if (row.delivery_kind === 'download') {
        await db.from('certificate_requests').update({ status: 'done', error_message: null, attempts: (row.attempts || 0) + 1 }).eq('id', row.id);
        return { id: row.id, status: 'done' };
      }

      // provider's daily quota: keep the request, retry after midnight, alert once a day
      if (settings.provider_daily_limit != null && (await sentToday()) >= settings.provider_daily_limit) {
        await db.from('certificate_requests').update({ status: 'pending', next_attempt_at: nextIsraelDayStart(now()).toISOString(), error_message: 'provider_daily_limit' }).eq('id', row.id);
        const since = israelDayStart(now()).toISOString();
        const seen = await q(db.from('cert_audit_log').select('id').eq('action', 'quota_alert').gte('at', since));
        if (!seen.length) {
          await db.from('cert_audit_log').insert({ actor: 'system', action: 'quota_alert', entity: 'certificate_requests', details: { limit: settings.provider_daily_limit } });
          await sendAlert(settings, 'מכסת המיילים היומית הסתיימה', 'מכסת השליחה היומית של ספק המייל הסתיימה. בקשות ממתינות יישלחו מחר אוטומטית.');
        }
        return { id: row.id, status: 'deferred' };
      }

      const vars = { ...doc.vars };
      // student or a typed address → the student wording; the office mailbox → its own wording (+ a note when the student has no e-mail)
      const toOffice = row.delivery_kind === 'office';
      vars['הערה_אין_מייל'] = toOffice && !isEmail(studentRow.email) ? (settings.email_note_no_student_email || '') : '';
      const bodyTpl = toOffice ? (settings.email_body_other || '') : (settings.email_body_student || '');
      const body = tidyText(renderTemplate(bodyTpl, vars, { html: false }).text);
      const subject = tidyText(renderTemplate(settings.email_subject || '{{שם_אישור}}', vars, { html: false }).text).replace(/\n/g, ' ');
      const signature = renderTemplate(settings.email_signature || '', vars, { html: false }).text;
      const res = await mailer.send({
        fromName: settings.sender_name, to: row.delivery_email, subject,
        html: buildEmailHtml({ senderName: settings.sender_name, bodyText: body, signature }), text: body + '\n\n' + signature,
        attachments: [{ filename: 'certificate.pdf', content: toBase64(pdfBytes) }],
      });
      if (!res.ok) return await fail(res.error, !res.retry);
      await db.from('certificate_requests').update({ status: 'done', email_sent_at: now().toISOString(), error_message: null, attempts: (row.attempts || 0) + 1 }).eq('id', row.id);
      return { id: row.id, status: 'done' };
    } catch (e) {
      return await fail(String((e && e.message) || e), false);
    }
  }

  /** Claims due requests (pending → processing, optimistic) and processes them. */
  async function processQueue({ limit = 10, onlyId } = {}) {
    let due = await q(db.from('certificate_requests').select('*').eq('status', 'pending').lte('next_attempt_at', now().toISOString()).order('next_attempt_at', { ascending: true }).limit(limit));
    if (onlyId) due = due.filter((r) => r.id === onlyId);
    const results = [];
    for (const r of due) {
      const claimed = await q(db.from('certificate_requests').update({ status: 'processing' }).eq('id', r.id).eq('status', 'pending').select());
      if (!claimed.length) continue; // another worker took it
      results.push(await processRow(claimed[0]));
    }
    // a worker that died mid-way leaves "processing": return those to the queue after 10 minutes
    const stale = new Date(now().getTime() - 10 * 60000).toISOString();
    await db.from('certificate_requests').update({ status: 'pending' }).eq('status', 'processing').lte('updated_at', stale);
    return results;
  }

  async function signedUrl(requestId, actor) {
    const row = await q(db.from('certificate_requests').select('id,pdf_path,requested_by_email').eq('id', requestId).maybeSingle());
    if (!row || !row.pdf_path) return { ok: false, code: 'no_pdf' };
    // a certificate-issuer-only user opens only what they issued themselves
    if (actor && actor.role === 'certs' && String(row.requested_by_email || '').toLowerCase() !== String(actor.email || '').toLowerCase()) return { ok: false, code: 'no_pdf' };
    const { data, error } = await db.storage.from('certificates').createSignedUrl(row.pdf_path, 60);
    if (error || !data) return { ok: false, code: 'sign_failed' };
    await audit(actor && actor.email, 'view_pdf', requestId, null);
    return { ok: true, url: data.signedUrl, expiresIn: 60 };
  }

  async function resend(requestId, { deliveryKind, deliveryEmail, actor }) {
    const row = await q(db.from('certificate_requests').select('*').eq('id', requestId).maybeSingle());
    if (!row) return { ok: false, code: 'not_found' };
    if (!['done', 'failed'].includes(row.status)) return { ok: false, code: 'not_resendable' };
    const settings = await getSettings();
    const student = row.student_id ? await getStudent(row.student_id) : null;
    const dest = resolveDelivery(deliveryKind || row.delivery_kind, deliveryEmail, student || {}, settings);
    if (dest.error) return { ok: false, code: dest.error };
    await db.from('certificate_requests').update({ status: 'pending', attempts: 0, error_message: null, delivery_kind: deliveryKind || row.delivery_kind, delivery_email: dest.email, next_attempt_at: now().toISOString() }).eq('id', requestId);
    await audit(actor && actor.email, 'resend', requestId, { kind: deliveryKind || row.delivery_kind });
    return { ok: true };
  }

  return { createRequest, getStudentRow: getStudent, lookupStudentByNumber, precheck, statusCheck, logAttempt, ivrContext, processQueue, processRow, preview, signedUrl, resend, getSettings };
}
