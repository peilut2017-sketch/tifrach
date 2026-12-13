// Yemot HaMashiach phone line for student certificates (the "api" extension: GET with ApiCallId / ApiPhone / … plus every value
// keyed so far). One request = one step of the call; the call's state lives in the `ivr_sessions` table (the server is serverless).
// Responses are plain text commands. This module is pure logic over injected deps, so the whole call can be simulated in tests.
//
// Rules kept here (from the spec): wrong/missing key → forbidden (constant-time compare) · hangup=yes → empty string and the state is
// cleared · never two `read` commands in one response · every retry of a question uses a NEW parameter name (Yemot re-sends everything that
// was keyed before, so an old value would "stick") · spoken text is sanitised · no student detail is spoken except the name in the greeting.
// All command parameters (display / confirm / keyboard / timeouts / attempts) come from cert_settings.ivr_params, so they can be tuned
// without a deploy — Yemot's exact behaviour could not be verified from here.
import { isEmail } from './mail.mjs';

export const DEFAULT_PARAMS = {
  confirm_certificate_choice: false, choose_destination: true,
  id_min_digits: 5, id_max_digits: 9, id_timeout: 10, mail_timeout: 30, mail_keyboard: 'EmailKeyboard', menu_timeout: 7,
  read_display: 'NO', read_confirm: 'no', max_id_attempts: 3, max_mail_attempts: 3, max_menu_attempts: 3, max_steps: 60,
  max_calls_per_phone: 8,
};

/**
 * The parameters are edited by an admin in the browser and end up inside a `read=` command, so they are normalised here, on the server:
 * numbers are clamped to a sane range, flags are real booleans, and text may not contain the command's own separators (`,` `=` `&` `|`).
 */
export const PARAM_LIMITS = {
  id_min_digits: [1, 12], id_max_digits: [1, 20], id_timeout: [3, 60], mail_timeout: [5, 120], menu_timeout: [3, 60],
  max_id_attempts: [1, 10], max_mail_attempts: [1, 10], max_menu_attempts: [1, 10], max_steps: [10, 200], max_calls_per_phone: [1, 100],
};
export function normalizeParams(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const P = { ...DEFAULT_PARAMS };
  for (const k of Object.keys(DEFAULT_PARAMS)) {
    if (!(k in r) || r[k] == null) continue;
    const d = DEFAULT_PARAMS[k];
    if (typeof d === 'boolean') P[k] = r[k] === true || r[k] === 'true' || r[k] === 1;
    else if (typeof d === 'number') { const n = Math.round(Number(r[k])); const [lo, hi] = PARAM_LIMITS[k] || [0, 1e6]; if (Number.isFinite(n)) P[k] = Math.min(hi, Math.max(lo, n)); }
    else { const t = String(r[k]).replace(/[,=&|\r\n\t]/g, '').trim().slice(0, 40); if (t) P[k] = t; }
  }
  if (P.id_min_digits > P.id_max_digits) P.id_min_digits = P.id_max_digits;
  return P;
}

/** constant-time string compare (length is not leaked beyond the loop bound) */
export function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a == null ? '' : a)), y = new TextEncoder().encode(String(b == null ? '' : b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

/** Text for the computerised voice: `. - " ' & | , =` (and line breaks) are Yemot syntax, so they are replaced by a space. */
export function sanitizeTts(s) {
  return String(s == null ? '' : s).replace(/[.\-"'&|,=׳״\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The 15 fields of `read=`: name, send_prev, max, min, timeout, display, block_star, block_zero, key_replace, allowed, repeat, ok_if_empty, empty_value, kb_block, confirm. */
export function buildRead(elements, name, f = {}) {
  const fields = [name, f.sendPrev ?? '', f.max ?? '', f.min ?? '', f.timeout ?? '', f.display ?? '', f.blockStar ?? '', f.blockZero ?? '',
    f.keyReplace ?? '', f.allowed ?? '', f.repeat ?? '', f.okIfEmpty ?? '', f.emptyValue ?? '', f.kbBlock ?? '', f.confirm ?? ''];
  return `read=${elements.join('.')}=${fields.join(',')}`;
}
/** Play and hang up. */
export function buildPlayHangup(elements) { return `id_list_message=${elements.join('.')}&go_to_folder=hangup`; }

const digitsOnly = (v) => String(v == null ? '' : v).replace(/\D/g, '');

/**
 * @param deps { svc, db, now(), env:{IVR_KEY, IVR_KEY_NEXT?}, waitUntil?(promise) }
 * @param query  the request's query parameters as a plain object
 * @returns { status:number, body:string }  (always text/plain; charset=utf-8)
 */
export async function handleIvr(deps, query) {
  const { svc, db, env } = deps; const now = deps.now || (() => new Date());
  const q = query || {};
  // 1. authentication (a rotation key is accepted too, so the key can be changed without a gap)
  const keys = [env.IVR_KEY, env.IVR_KEY_NEXT].filter((k) => k && String(k).length >= 8);
  let authed = false; for (const k of keys) if (safeEqual(q.key, k)) authed = true; // no early exit: constant work
  if (!authed) return { status: 403, body: 'forbidden' };

  const callId = String(q.ApiCallId || '').slice(0, 80);
  if (!callId) return { status: 400, body: 'missing call id' };
  const sessions = db.from.bind(db);
  const dropSession = async () => { await sessions('ivr_sessions').delete().eq('call_id', callId); };

  // 2. hang-up: nothing to say, forget the call
  if (String(q.hangup || '').toLowerCase() === 'yes') { await dropSession(); return { status: 200, body: '' }; }

  let ctx;
  try { ctx = await svc.ivrContext(); } catch { return { status: 200, body: buildPlayHangup(['t-' + sanitizeTts('אירעה שגיאה, נסה שוב מאוחר יותר')]) }; }
  const P = normalizeParams(ctx.settings && ctx.settings.ivr_params);
  const phone = digitsOnly(q.ApiPhone).slice(0, 20) || null;

  // spoken element for a prompt key: a recording (file path, without extension — a dot would be the element separator) or the computer voice
  const el = (key, fallback) => {
    const p = ctx.prompts[key];
    if (p && p.file_path && String(p.file_path).trim()) return 'f-' + String(p.file_path).trim().replace(/\.(wav|mp3|ogg|m4a)$/i, '').replace(/\./g, '');
    const text = sanitizeTts((p && p.tts_text) || fallback || String(key).replace(/_/g, ' '));
    return 't-' + (text || 'שגיאה');
  };
  const typeEl = (code) => el('שם_אישור_' + code, ((ctx.types || []).find((t) => t.code === code) || {}).name);   // a type added later has no prompt row yet → its name
  const say = (keys) => keys.map((k) => (typeof k === 'string' && /^[tf]-/.test(k) ? k : el(k)));
  const end = async (elements) => { await dropSession(); return { status: 200, body: buildPlayHangup(elements) }; };
  const fail = (key = 'שגיאה_כללית') => end(say([key]));

  // 3. load or start the call's state
  const { data: row } = await sessions('ivr_sessions').select('*').eq('call_id', callId).maybeSingle();
  let S = row && row.data && row.data.v === 1 ? row.data : null;
  const save = async () => { await sessions('ivr_sessions').upsert({ call_id: callId, data: S, phone, updated_at: now().toISOString() }); };
  // ask: a read with a FRESH parameter name each time (id, id1, id2 …)
  const ask = async (step, base, elements, spec) => {
    S.seq[base] = (S.seq[base] || 0) + 1;
    const name = base + (S.seq[base] > 1 ? S.seq[base] - 1 : '');
    S.await = { step, name };
    S.last = buildRead(elements, name, spec);
    await save();
    return { status: 200, body: S.last };
  };
  const spec = {
    id: () => ({ max: P.id_max_digits, min: P.id_min_digits, timeout: P.id_timeout }),                       // Yemot reads the number back and asks to confirm
    pick: (max = 1) => ({ max, min: 1, timeout: P.menu_timeout, display: P.read_display, confirm: P.read_confirm }),
    mail: () => ({ max: 0, min: 0, timeout: P.mail_timeout, display: P.mail_keyboard }),                     // Yemot reads the address back and asks to confirm
  };
  const askId = (prefix = []) => ask('id', 'id', say(prefix.length ? prefix : ['שלום_הקש_מספר']), spec.id());
  const askDoc = (prefix = []) => ask('doc', 'doc', [...prefix, ...say(['שאלת_סוג_מסמך'])], spec.pick());
  const askMenu = () => {
    const els = ctx.types.map((t) => el('תפריט_' + t.code, `ל${t.name} הקש ${t.ivr_digit}`));
    return ask('cert', 'cert', els, spec.pick());
  };

  if (!S) {
    // rate limit: a number that opens many calls in a short time is refused (the table is purged after an hour)
    if (phone) {
      const since = new Date(now().getTime() - 10 * 60000).toISOString();
      const { data: recent } = await sessions('ivr_sessions').select('call_id').eq('phone', phone).gte('updated_at', since);
      if ((recent || []).length >= Number(P.max_calls_per_phone)) return fail('חסום_עומס');
    }
    S = { v: 1, n: 0, seq: {}, att: {}, await: null, last: '' };
    return askId();
  }
  if (++S.n > Number(P.max_steps)) return fail();

  // 4. the answer to the question that was asked. Missing = the caller's keypad produced nothing / a duplicate request: repeat the question.
  const cur = S.await || {};
  if (!(cur.name in q)) { return { status: 200, body: S.last }; }
  const val = String(q[cur.name] == null ? '' : q[cur.name]).trim();
  const bump = (k) => { S.att[k] = (S.att[k] || 0) + 1; return S.att[k]; };

  try {
    switch (cur.step) {
      case 'id': {
        const student = val ? await svc.lookupStudentByNumber(val) : null;
        if (!student) {
          await svc.logAttempt({ kind: 'not_found', idNumber: digitsOnly(val), callId, callerPhone: phone, reason: 'student_not_found' });
          if (bump('id') >= Number(P.max_id_attempts)) return end(say(['לא_נמצא_סיום']));
          return askId(['לא_נמצא']);
        }
        const st = await svc.statusCheck(student);
        if (!st.ok) {
          await svc.logAttempt({ kind: 'blocked', student, reason: st.reason + (st.detail ? ':' + st.detail : ''), callId, callerPhone: phone });
          return end(say([st.ivrPromptKey]));
        }
        S.studentId = student.student_id;
        const words = [student.first_name, student.last_name].flatMap((x) => sanitizeTts(x).split(' ')).filter(Boolean).map((w) => 't-' + w);
        return askDoc([el('שלום'), ...words]);
      }
      case 'doc': {
        if (val !== '1' && val !== '2') { if (bump('doc') >= Number(P.max_menu_attempts)) return fail(); return askDoc(); }
        S.idLabel = val === '2' ? 'passport' : 'id';
        return ask('docok', 'ok', say([S.idLabel === 'passport' ? 'דרכון' : 'תעודת_זהות', 'אישור_בחירה']), spec.pick());
      }
      case 'docok': {
        if (val === '2') { S.idLabel = null; return askDoc(); }
        if (val !== '1') { if (bump('docok') >= Number(P.max_menu_attempts)) return fail(); return ask('docok', 'ok', say([S.idLabel === 'passport' ? 'דרכון' : 'תעודת_זהות', 'אישור_בחירה']), spec.pick()); }
        if (!ctx.types.length) return fail();
        return askMenu();
      }
      case 'cert': {
        const type = ctx.types.find((t) => String(t.ivr_digit) === val);
        if (!type) { if (bump('cert') >= Number(P.max_menu_attempts)) return fail(); return askMenu(); }
        S.typeId = type.id; S.typeCode = type.code;
        if (P.confirm_certificate_choice === true) return ask('certok', 'cok', [typeEl(type.code), ...say(['אישור_בחירה'])], spec.pick());
        return afterChoice();
      }
      case 'certok': {
        if (val === '2') return askMenu();
        if (val !== '1') { if (bump('certok') >= Number(P.max_menu_attempts)) return fail(); return ask('certok', 'cok', [typeEl(S.typeCode), ...say(['אישור_בחירה'])], spec.pick()); }
        return afterChoice();
      }
      case 'dest': {
        if (val === '1') return finish('office');
        if (val === '2') return ask('mail', 'mail', say(['הקש_מייל']), spec.mail());
        if (bump('dest') >= Number(P.max_menu_attempts)) return fail();
        return ask('dest', 'dest', say(['בחירת_יעד']), spec.pick());
      }
      case 'mail': {
        const email = val.toLowerCase();
        if (!isEmail(email)) { if (bump('mail') >= Number(P.max_mail_attempts)) return fail(); return ask('mail', 'mail', say(['מייל_לא_תקין']), spec.mail()); }
        return finish('typed', email);
      }
      default: return fail();
    }
  } catch (e) {
    return fail(); // never leak anything; the cause is in the function logs without personal data
  }

  // after the certificate is chosen: full eligibility check first (so the caller is not asked to key an e-mail that would be refused)
  async function afterChoice() {
    const pre = await svc.precheck({ studentId: S.studentId, typeId: S.typeId, callerPhone: phone });
    if (!pre.ok) {
      await svc.logAttempt({ kind: 'blocked', student: await svc.getStudentRow(S.studentId), typeId: S.typeId, idLabel: S.idLabel, reason: pre.reason + (pre.detail ? ':' + pre.detail : ''), callId, callerPhone: phone });
      return end(say([pre.ivrPromptKey]));
    }
    if (P.choose_destination === false) return finish(null);
    return ask('dest', 'dest', say(['בחירת_יעד']), spec.pick());
  }

  // create the request (it is e-mailed by the queue — the PDF is never made inside the call)
  async function finish(kind, typedEmail) {
    let deliveryKind = kind, fallback = false;
    if (!kind) {   // destination menu switched off: the student's own e-mail, else the office
      const stu = await svc.getStudentRow(S.studentId);
      if (stu && isEmail(stu.email)) deliveryKind = 'student'; else { deliveryKind = 'office'; fallback = true; }
    }
    const r = await svc.createRequest({ source: 'phone', studentId: S.studentId, typeId: S.typeId, idLabel: S.idLabel || 'id', deliveryKind, deliveryEmail: typedEmail, callId, callerPhone: phone });
    if (!r.ok) return end(say([r.ivrPromptKey || 'שגיאה_כללית']));
    if (deps.waitUntil) deps.waitUntil(svc.processQueue({ limit: 1, onlyId: r.request.id }).catch(() => {}));
    const success = deliveryKind === 'typed' ? 'הצלחה_מייל_שהוקש' : deliveryKind === 'office' ? (fallback ? 'הצלחה_מזכירות' : 'הצלחה_משרד') : 'הצלחה';
    return end([typeEl(S.typeCode), ...say([success])]);
  }
}
