// ════════════════════════════════════════════════════════════════
// Edge Function: certificates-ivr  — the Yemot HaMashiach extension for student certificates.
//
// Yemot "api" extension:  api_link = https://<PROJECT_REF>.supabase.co/functions/v1/certificates-ivr?key=<IVR_KEY>
// Yemot calls it with GET (ApiCallId, ApiPhone, ApiDID, ApiExtension, hangup=yes … plus every value keyed so far) and
// executes the plain-text command it gets back. Server-to-server: verify_jwt = false; the shared key is the protection.
//
// Secrets (environment only): IVR_KEY (required, ≥ 8 chars; IVR_KEY_NEXT is accepted too, for rotating the key without a gap),
// GMAIL_USER + GMAIL_APP_PASSWORD or RESEND_API_KEY + RESEND_FROM (used to send the certificate right after the call; the cron worker also retries).
// All the call logic is in ../_shared/cert/ivr.mjs (unit-tested with a simulated call).
// ════════════════════════════════════════════════════════════════
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createService } from "../_shared/cert/service.mjs";
import { handleIvr } from "../_shared/cert/ivr.mjs";
import { loadFonts } from "../_shared/cert/fonts-data.mjs";
import { makeSmtp } from "../_shared/cert/gmail.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
const env = {
  IVR_KEY: Deno.env.get("IVR_KEY") || "", IVR_KEY_NEXT: Deno.env.get("IVR_KEY_NEXT") || "",
  RESEND_API_KEY: Deno.env.get("RESEND_API_KEY") || "", RESEND_FROM: Deno.env.get("RESEND_FROM") || "",
  GMAIL_USER: Deno.env.get("GMAIL_USER") || "", GMAIL_APP_PASSWORD: Deno.env.get("GMAIL_APP_PASSWORD") || "",
};
// one service per isolate: it keeps the short settings/prompts cache that makes the phone answer fast
const svc = createService({ db, fetchFn: fetch, fonts: async () => loadFonts(), env, smtp: makeSmtp(env.GMAIL_USER, env.GMAIL_APP_PASSWORD) });
const TEXT = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };

Deno.serve(async (req) => {
  if (req.method !== "GET" && req.method !== "POST") return new Response("method not allowed", { status: 405, headers: TEXT });
  const url = new URL(req.url);
  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => { query[k] = v; });
  if (req.method === "POST") { // Yemot can also be configured to POST form fields
    try { const f = await req.formData(); f.forEach((v, k) => { if (typeof v === "string" && !(k in query)) query[k] = v; }); } catch { /* no body */ }
  }
  try {
    const waitUntil = (p: Promise<unknown>) => { const rt = (globalThis as any).EdgeRuntime; if (rt?.waitUntil) rt.waitUntil(p); };
    const r = await handleIvr({ svc, db, env, now: () => new Date(), waitUntil }, query);
    return new Response(r.body, { status: r.status, headers: TEXT });
  } catch (e) {
    console.error("certificates-ivr error", String((e as Error)?.message || e).slice(0, 200)); // never log the query: it holds ID numbers
    return new Response("id_list_message=t-אירעה שגיאה&go_to_folder=hangup", { status: 200, headers: TEXT });
  }
});
