// Real SMTP round trip: the production mailer (createMailer + nodemailer, the same library the Edge Function loads) talks to a local
// SMTP server; the received message is parsed (headers, Hebrew subject, HTML, PDF attachment). No network, no Gmail.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'supabase', 'functions', '_shared', 'cert'), dst = path.join(here, '.cert-build');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) if (f.endsWith('.mjs')) fs.copyFileSync(path.join(src, f), path.join(dst, f));
const { createMailer, toBase64, buildEmailHtml } = await import('./.cert-build/mail.mjs');

let n = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { failed++; console.log('FAIL', name, '\n   ', String(e.stack || e.message).split('\n').slice(0, 8).join('\n    ')); } };

const inbox = [];
let rejectRcpt = null;
const server = new SMTPServer({
  authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'],
  onAuth(auth, _s, cb) { if (auth.username === 'office@gmail.com' && auth.password === 'app-pass') cb(null, { user: 1 }); else cb(Object.assign(new Error('Invalid login'), { responseCode: 535 })); },
  onRcptTo(addr, _s, cb) { if (rejectRcpt && addr.address === rejectRcpt) return cb(Object.assign(new Error('mailbox unavailable'), { responseCode: 550 })); cb(); },
  onData(stream, _s, cb) { simpleParser(stream).then((m) => { inbox.push(m); cb(); }, cb); },
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.server.address().port;
const smtpFor = (pass) => { const tr = nodemailer.createTransport({ host: '127.0.0.1', port, secure: false, ignoreTLS: true, auth: { user: 'office@gmail.com', pass }, connectionTimeout: 3000 }); return (m) => tr.sendMail(m); };

const pdf = new TextEncoder().encode('%PDF-1.7 fake');
const msg = (to = 'student@example.com') => ({ fromName: 'עזר תורה - תושיה תפרח', to, subject: 'אישור לבנק – כהן יוסף', html: buildEmailHtml({ senderName: 'עזר תורה', bodyText: 'שלום יוסף', signature: 'בברכה,\nהמזכירות' }), text: 'שלום יוסף',
  attachments: [{ filename: 'certificate.pdf', content: toBase64(pdf) }] });

await t('a certificate e-mail goes out through SMTP: Hebrew sender name and subject, RTL HTML, PDF attached intact', async () => {
  const mailer = createMailer({ env: { GMAIL_USER: 'office@gmail.com', GMAIL_APP_PASSWORD: 'app-pass' }, smtp: smtpFor('app-pass') });
  assert.equal(mailer.provider, 'gmail');
  const r = await mailer.send(msg()); assert.equal(r.ok, true, JSON.stringify(r));
  const m = inbox[0];
  assert.equal(m.from.value[0].address, 'office@gmail.com'); assert.equal(m.from.value[0].name, 'עזר תורה - תושיה תפרח');
  assert.equal(m.subject, 'אישור לבנק – כהן יוסף'); assert.equal(m.to.value[0].address, 'student@example.com');
  assert.ok(m.html.includes('dir="rtl"') && m.html.includes('שלום יוסף')); assert.equal(m.text.trim(), 'שלום יוסף');
  assert.equal(m.attachments.length, 1); assert.equal(m.attachments[0].filename, 'certificate.pdf'); assert.equal(m.attachments[0].contentType, 'application/pdf');
  assert.equal(Buffer.compare(m.attachments[0].content, Buffer.from(pdf)), 0, 'the attachment is byte-identical');
});
await t('a wrong app password is a permanent error that names the cause', async () => {
  const mailer = createMailer({ env: { GMAIL_USER: 'office@gmail.com', GMAIL_APP_PASSWORD: 'x' }, smtp: smtpFor('wrong') });
  const r = await mailer.send(msg()); assert.equal(r.ok, false); assert.equal(r.retry, false); assert.match(r.error, /EAUTH|535/);
});
await t('a rejected recipient is permanent', async () => {
  rejectRcpt = 'nobody@example.com';
  const mailer = createMailer({ env: { GMAIL_USER: 'office@gmail.com', GMAIL_APP_PASSWORD: 'app-pass' }, smtp: smtpFor('app-pass') });
  const r = await mailer.send(msg('nobody@example.com')); assert.equal(r.ok, false); assert.equal(r.retry, false, JSON.stringify(r)); rejectRcpt = null;
});
await t('an unreachable server is a temporary error (retry)', async () => {
  const tr = nodemailer.createTransport({ host: '127.0.0.1', port: 1, secure: false, ignoreTLS: true, auth: { user: 'a', pass: 'b' }, connectionTimeout: 1500 });
  const mailer = createMailer({ env: { GMAIL_USER: 'office@gmail.com', GMAIL_APP_PASSWORD: 'app-pass' }, smtp: (m) => tr.sendMail(m) });
  const r = await mailer.send(msg()); assert.equal(r.ok, false); assert.equal(r.retry, true, JSON.stringify(r));
});
await t('provider choice: Gmail wins when both are set; Resend alone works; nothing configured is a clear error', async () => {
  assert.equal(createMailer({ env: { GMAIL_USER: 'a@gmail.com', GMAIL_APP_PASSWORD: 'p', RESEND_API_KEY: 'k', RESEND_FROM: 'x@y.org' }, smtp: () => {} }).provider, 'gmail');
  assert.equal(createMailer({ env: { RESEND_API_KEY: 'k', RESEND_FROM: 'x@y.org' }, fetchFn: async () => ({ ok: true, json: async () => ({}) }) }).provider, 'resend');
  assert.equal(createMailer({ env: { GMAIL_USER: 'a@gmail.com' } }).provider, 'none', 'a user without a password is not enough');
  const none = await createMailer({ env: {} }).send(msg()); assert.equal(none.ok, false); assert.equal(none.retry, false);
});

server.close();
fs.rmSync(dst, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED of ${n + failed}` : `ALL ${n} CERT SMTP TESTS PASS`);
process.exit(failed ? 1 : 0);
