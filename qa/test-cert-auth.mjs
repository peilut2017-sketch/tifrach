// Server-only actions (queue worker / maintenance) accept only the service role — never a user, never the public key.
import { isServiceCall, jwtClaims } from '../supabase/functions/_shared/cert/auth.mjs';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tok = (claims) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.sig`;
const now = 1_800_000_000;
let bad = 0, n = 0;
const ok = (name, c) => { n++; if (!c) { bad++; console.log('FAIL ' + name); } };
const svc = tok({ role: 'service_role', iss: 'supabase', exp: now + 1000 });
ok('exact match with the key in the environment', isServiceCall('sb_secret_abc', 'sb_secret_abc', now));
ok('a service_role JWT is accepted even if the environment holds the key in another format', isServiceCall(svc, 'sb_secret_abc', now));
ok('a service_role JWT without expiry is accepted', isServiceCall(tok({ role: 'service_role' }), 'x', now));
ok('an expired service_role JWT is refused', !isServiceCall(tok({ role: 'service_role', exp: now - 1 }), 'x', now));
ok('the public (anon) key is refused', !isServiceCall(tok({ role: 'anon', exp: now + 1000 }), 'x', now));
ok('a signed-in user token is refused', !isServiceCall(tok({ role: 'authenticated', sub: 'u1', exp: now + 1000 }), 'x', now));
ok('empty / garbage tokens are refused', !isServiceCall('', 'x', now) && !isServiceCall('abc', 'x', now) && !isServiceCall('a.b.c', 'x', now) && !isServiceCall(undefined, 'x', now));
ok('an empty environment key never matches an empty token', !isServiceCall('', '', now));
ok('claims decode (base64url, no padding)', jwtClaims(tok({ role: 'service_role', n: 'שלום' })).n === 'שלום');
// regression: the issue action must pass "download" through (it was silently turned into "student", which then
// failed with "no student e-mail" and sent mail from the download buttons)
import fs from 'node:fs';
{
  const src = fs.readFileSync(new URL('../supabase/functions/certificates/index.ts', import.meta.url), 'utf8');
  const m = /deliveryKind:\s*\[([^\]]*)\]\.includes\(payload\.deliveryKind\)/.exec(src);
  ok('issue action accepts deliveryKind=download (and office/typed)', !!m && /"download"/.test(m[1]) && /"office"/.test(m[1]) && /"typed"/.test(m[1]));
  const issue = /action === "issue"[\s\S]*?createRequest\(\{([\s\S]*?)\}\);/.exec(src);
  ok('issue action passes the on-screen edited text (textOverride) to the engine', !!issue && /textOverride/.test(issue[1]));
  ok('the certificates-only role is limited to preview / issue / url', /ISSUER_ACTIONS\s*=\s*\["preview", "issue", "url"\]/.test(src) && /profile\.role === ISSUER_ONLY && !ISSUER_ACTIONS\.includes\(action\)/.test(src));
  ok('the certificates-only role cannot send its own wording template', /profile\.role !== ISSUER_ONLY \? payload\.template|payload\.template === "string" && profile\.role !== ISSUER_ONLY/.test(src));
}
console.log(bad ? `${bad} problem(s) in test-cert-auth` : `ALL ${n} CERT AUTH TESTS PASS`);
process.exit(bad ? 1 : 0);
