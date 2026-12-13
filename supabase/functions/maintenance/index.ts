// ════════════════════════════════════════════════════════════════
// Edge Function: maintenance  (scheduled jobs; callable ONLY with the service-role key)
//   POST { "action": "ping" }     keep-alive: a trivial database read
//   POST { "action": "backup" }   weekly snapshot into the private `backups` Storage bucket (newest 8 kept)
// Called by pg_cron through pg_net with the service-role key from Vault — see supabase/OPERATIONS.md.
// Nothing here is reachable by a browser user; failures are returned, never silently swallowed.
// ════════════════════════════════════════════════════════════════
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ping, runBackup } from "../_shared/cert/maintenance.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt || !safeEqual(jwt, SERVICE_ROLE)) return json({ error: "forbidden" }, 403);
  let payload: any = {};
  try { payload = await req.json(); } catch { /* empty body = ping */ }
  const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
  const action = String(payload?.action || "ping");
  if (action === "ping") return json(await ping({ db }));
  if (action === "backup") { const r = await runBackup({ db, keep: Math.min(Math.max(Number(payload.keep) || 8, 2), 52) }); return json(r, r.ok ? 200 : 500); }
  return json({ error: "unknown action" }, 400);
});
