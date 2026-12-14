// E-mail: RTL HTML wrapper + Resend client. Server side only (the API key is an environment secret).
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const EMAIL_RE = /^[^@\s,;<>()"']+@[^@\s,;<>()"']+\.[^@\s,;<>()"']{2,}$/;
export const isEmail = (s) => EMAIL_RE.test(String(s || '').trim());

/** Clean RTL layout: dark header bar with the sender name, body, signature. Plain text in → safe HTML out. */
export function buildEmailHtml({ senderName, bodyText, signature }) {
  const para = (t) => esc(t).replace(/\n/g, '<br>');
  const body = String(bodyText || '').split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${para(p)}</p>`).join('');
  return `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"></head>
<body style="margin:0;background:#f3f4f8;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="rtl"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" dir="rtl" style="max-width:560px;width:100%;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="background:#1f2a44;color:#fff;padding:18px 24px;font-size:18px;font-weight:bold;text-align:right">${esc(senderName)}</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.7;color:#222;text-align:right" dir="rtl">${body}
<p style="margin:18px 0 0;color:#444">${para(signature || '')}</p></td></tr>
</table></td></tr></table></body></html>`;
}

/** Resend: POST /emails. `fetchFn` is injected for tests. Never logs the key or the attachment. */
export async function sendViaResend(fetchFn, { apiKey, from, to, subject, html, text, attachments }) {
  if (!apiKey) return { ok: false, error: 'RESEND_API_KEY missing', retry: false };
  let res;
  try {
    res = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html, text, attachments }),
    });
  } catch (e) {
    return { ok: false, error: 'network: ' + String(e && e.message || e).slice(0, 160), retry: true };
  }
  if (res.ok) { let id = null; try { id = (await res.json()).id; } catch { /* ignore */ } return { ok: true, id }; }
  let msg = ''; try { msg = (await res.json()).message || ''; } catch { /* ignore */ }
  // 4xx (except 429) = our request is wrong (bad address, unverified domain…): retrying will not help
  return { ok: false, status: res.status, error: `resend ${res.status}: ${String(msg).slice(0, 160)}`, retry: res.status === 429 || res.status >= 500 };
}

/**
 * SMTP (Gmail with an app password). `smtp(message)` is injected: in the Edge Function it is nodemailer's sendMail, in the tests a local SMTP server.
 * The message has the nodemailer shape; the attachment is base64.
 */
export async function sendViaSmtp(smtp, { from, to, subject, html, text, attachments }) {
  try {
    const info = await smtp({
      from, to, subject, html, text,
      attachments: (attachments || []).map((a) => ({ filename: a.filename, content: a.content, encoding: 'base64', contentType: 'application/pdf' })),
    });
    return { ok: true, id: (info && info.messageId) || null };
  } catch (e) {
    const code = e && e.code, rc = e && e.responseCode;
    // a wrong app password / a rejected recipient will not fix itself; network trouble and 4xx (temporary) will
    const permanent = code === 'EAUTH' || code === 'EENVELOPE' || (rc >= 500 && rc < 600);
    return { ok: false, error: `smtp ${code || rc || 'error'}: ${String((e && e.message) || e).slice(0, 160)}`, retry: !permanent };
  }
}

/**
 * Chooses the mail provider from the environment: Gmail (GMAIL_USER + GMAIL_APP_PASSWORD, needs an `smtp` function) wins, otherwise Resend.
 * Returns { provider, send({ fromName, to, subject, html, text, attachments }) }.
 */
export function createMailer({ env = {}, fetchFn, smtp }) {
  if (env.GMAIL_USER && env.GMAIL_APP_PASSWORD && typeof smtp === 'function') {
    return { provider: 'gmail', configured: true, send: (m) => sendViaSmtp(smtp, { ...m, from: { name: m.fromName, address: env.GMAIL_USER } }) };
  }
  if (env.RESEND_API_KEY) {
    return { provider: 'resend', configured: true, send: (m) => sendViaResend(fetchFn, { apiKey: env.RESEND_API_KEY, ...m, from: `${m.fromName} <${env.RESEND_FROM}>` }) };
  }
  return { provider: 'none', configured: false, send: async () => ({ ok: false, error: 'no mail provider configured (set GMAIL_USER + GMAIL_APP_PASSWORD, or RESEND_API_KEY + RESEND_FROM)', retry: false }) };
}

export function toBase64(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
