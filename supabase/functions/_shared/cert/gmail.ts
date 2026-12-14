// Gmail over SMTP for the Edge Functions (Deno). Secrets: GMAIL_USER (the Gmail address) + GMAIL_APP_PASSWORD (a Google "app password", needs 2-step verification).
// nodemailer is imported lazily, so functions that never send mail do not pay for it. Port 465 (implicit TLS): Supabase blocks outbound 25 and 587.
// Returns null when Gmail is not configured (the service then falls back to Resend).
export function makeSmtp(user: string, pass: string): ((message: Record<string, unknown>) => Promise<{ messageId?: string }>) | null {
  if (!user || !pass) return null;
  let transport: any = null;
  return async (message) => {
    if (!transport) {
      const nodemailer = (await import("nodemailer")).default;
      transport = nodemailer.createTransport({
        host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass },
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 25000,
      });
    }
    return await transport.sendMail(message);
  };
}
