// ════════════════════════════════════════════════════════════════
// Edge Function: certificates  (website side of the student-certificates module)
//
// POST { action, ... } with the signed-in user's JWT (verify_jwt = true).
//   preview  { typeId|typeCode, template?, studentId?, withPdf? }      staff   → text (+ PDF as base64)
//   issue    { studentId, typeId|typeCode, idLabel?, deliveryKind (student|office|typed|download), deliveryEmail?, textOverride?, override?, bypassReason? }
//                                                                      staff   (override: admin only, needs a reason)
//   resend   { requestId, deliveryKind?, deliveryEmail? }              staff
//   url      { requestId }                                             staff   → signed URL valid for 60 seconds
//   process  {}                                                        the service-role key only (pg_cron / manual)
//
// Staff = editor / admin / superadmin in the app's user list (the same list the website uses).
// Secrets live in the environment: GMAIL_USER + GMAIL_APP_PASSWORD (Gmail over SMTP) or RESEND_API_KEY + RESEND_FROM. The service role is used only here.
// All the business rules are in the database; the logic is in ../_shared/cert (unit-tested).
// ════════════════════════════════════════════════════════════════
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isServiceCall } from "../_shared/cert/auth.mjs";
import { createService } from "../_shared/cert/service.mjs";
import { loadFonts } from "../_shared/cert/fonts-data.mjs";
import { makeSmtp } from "../_shared/cert/gmail.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GMAIL_USER = Deno.env.get("GMAIL_USER") || "", GMAIL_PASS = Deno.env.get("GMAIL_APP_PASSWORD") || "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });


const STAFF = ["editor", "admin", "superadmin"];
// "certs" = a user whose only permission is producing student certificates: preview, issue, and the PDF of what they issued.
const ISSUER_ONLY = "certs";
const ISSUER_ACTIONS = ["preview", "issue", "url"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "unauthorized" }, 401);
  let payload: any;
  try { payload = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const action = String(payload?.action || "");

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
  const svc = createService({
    db: admin, fetchFn: fetch, fonts: async () => loadFonts(),
    env: { RESEND_API_KEY: Deno.env.get("RESEND_API_KEY") || "", RESEND_FROM: Deno.env.get("RESEND_FROM") || "", GMAIL_USER: GMAIL_USER, GMAIL_APP_PASSWORD: GMAIL_PASS },
    smtp: makeSmtp(GMAIL_USER, GMAIL_PASS),
  });

  // queue worker: only the service-role key (pg_cron / an operator), never a browser user
  if (action === "process") {
    if (!isServiceCall(jwt, SERVICE_ROLE)) return json({ error: "forbidden" }, 403);
    const results = await svc.processQueue({ limit: Math.min(Number(payload.limit) || 10, 25) });
    return json({ ok: true, processed: results.length, results: results.map((r: any) => ({ id: r.id, status: r.status })) });
  }

  // who is calling?
  const asUser = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });
  const { data: me, error: meErr } = await asUser.auth.getUser();
  if (meErr || !me?.user?.email) return json({ error: "unauthorized" }, 401);
  const email = me.user.email.toLowerCase();
  const { data: st, error: stErr } = await admin.from("app_state").select("data").eq("id", "main").single();
  if (stErr || !st) return json({ error: "state unavailable" }, 500);
  const profile = ((st.data && st.data.users) || []).find((u: any) => String(u.email || u.username || "").toLowerCase() === email);
  if (!profile || ![...STAFF, ISSUER_ONLY].includes(profile.role)) return json({ error: "forbidden" }, 403);
  if (profile.role === ISSUER_ONLY && !ISSUER_ACTIONS.includes(action)) return json({ error: "forbidden" }, 403);
  const actor = { id: me.user.id, email, role: profile.role };

  try {
    if (action === "preview") {
      return json(await svc.preview({ typeId: payload.typeId, typeCode: payload.typeCode, template: typeof payload.template === "string" && profile.role !== ISSUER_ONLY ? payload.template.slice(0, 20000) : undefined, studentId: payload.studentId, withPdf: !!payload.withPdf, idLabel: payload.idLabel === "passport" ? "passport" : payload.idLabel === "id" ? "id" : undefined, textOverride: typeof payload.textOverride === "string" ? payload.textOverride.slice(0, 20000) : undefined, draft: payload.draft && typeof payload.draft === "object" && profile.role !== ISSUER_ONLY ? payload.draft : undefined }));
    }
    if (action === "issue") {
      const r: any = await svc.createRequest({
        source: "web", studentId: String(payload.studentId || ""), typeId: payload.typeId, typeCode: payload.typeCode,
        idLabel: payload.idLabel === "passport" ? "passport" : "id",
        deliveryKind: ["student", "office", "typed", "download"].includes(payload.deliveryKind) ? payload.deliveryKind : "student",
        deliveryEmail: payload.deliveryEmail, actor, override: payload.override === true,
        textOverride: typeof payload.textOverride === "string" ? payload.textOverride.slice(0, 20000) : undefined, bypassReason: payload.bypassReason,
      });
      if (r.ok) await svc.processQueue({ limit: 1, onlyId: r.request.id }); // deliver now; the cron picks it up if this fails
      const row = r.request ? (await admin.from("certificate_requests").select("id,status,block_reason,error_message,delivery_email,pdf_path").eq("id", r.request.id).single()).data : null;
      return json({ ok: !!r.ok, code: r.code || null, reason: r.reason || null, request: row });
    }
    if (action === "resend") {
      const r: any = await svc.resend(String(payload.requestId || ""), { deliveryKind: payload.deliveryKind, deliveryEmail: payload.deliveryEmail, actor });
      if (r.ok) await svc.processQueue({ limit: 1, onlyId: String(payload.requestId) });
      return json(r);
    }
    if (action === "url") return json(await svc.signedUrl(String(payload.requestId || ""), actor));
  } catch (e) {
    console.error("certificates error", String((e as Error)?.message || e).slice(0, 300)); // never log payloads (they hold ID numbers)
    return json({ error: "server error" }, 500);
  }
  return json({ error: "unknown action" }, 400);
});
