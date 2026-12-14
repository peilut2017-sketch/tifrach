// Who is calling a server-only action (queue worker, maintenance)?  pg_cron sends the project's service-role key from Vault.
// The key the function sees in SUPABASE_SERVICE_ROLE_KEY is not always byte-identical to the legacy JWT kept in Vault
// (Supabase issues keys in more than one format), so an exact match alone refused a perfectly valid caller.
// Both functions run with verify_jwt = true, i.e. the platform gateway has ALREADY verified the token's signature before
// our code runs; therefore the `role` claim of a token that reaches us can be trusted. A browser user's token has
// role "authenticated" and the public key has role "anon" — neither is accepted.

/** constant-time string compare */
export function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

export function jwtClaims(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0))));
  } catch { return null; }
}

/** @param {string} token bearer token  @param {string} serviceRole the key from the function's environment  @param {number} [nowSec] */
export function isServiceCall(token, serviceRole, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token) return false;
  if (serviceRole && safeEqual(token, serviceRole)) return true;
  const c = jwtClaims(token);
  return !!c && c.role === 'service_role' && (c.exp == null || Number(c.exp) > nowSec);
}
