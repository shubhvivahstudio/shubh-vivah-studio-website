import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const allowedOrigin = "https://shubhvivahstudio.github.io";
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-invite-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
const safeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const expectedSecret = Deno.env.get("INVITE_WEBHOOK_SECRET") ?? "";
    const suppliedSecret = req.headers.get("x-invite-secret") ?? "";
    if (expectedSecret.length < 32 || !safeEqual(suppliedSecret, expectedSecret)) {
      return json({ error: "Unauthorized" }, 401);
    }

    const { toEmail, toName, coupleName, inviteUrl } = await req.json();
    const email = String(toEmail ?? "").trim();
    const name = String(toName ?? email).trim();
    const couple = String(coupleName ?? "Shubh Vivah Studio").trim();
    const url = String(inviteUrl ?? "").trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "Valid recipient email is required" }, 400);
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return json({ error: "Valid invitation URL is required" }, 400);
    }
    if (parsedUrl.protocol !== "https:" ||
        parsedUrl.hostname !== "shubhvivahstudio.github.io" ||
        !parsedUrl.pathname.startsWith("/shubh-vivah-studio-website/cards/")) {
      return json({ error: "Invitation URL must be a Shubh Vivah Studio guest card URL" }, 400);
    }

    const apiKey = Deno.env.get("BREVO_API_KEY");
    const senderEmail = Deno.env.get("SENDER_EMAIL") || "invites@shubhvivahstudio.in";
    const senderName = Deno.env.get("SENDER_NAME") || "Shubh Vivah Studio";
    if (!apiKey) return json({ error: "Missing BREVO_API_KEY" }, 500);

    const safeUrl = escapeHtml(parsedUrl.toString());
    const safeName = escapeHtml(name || email);
    const safeCouple = escapeHtml(couple);
    const safeSender = escapeHtml(senderName);

    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "accept": "application/json",
        "api-key": apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email, name: name || email }],
        subject: `Digital Wedding Invitation — ${couple || "Shubh Vivah Studio"}`,
        htmlContent: `<p>Namaste ${safeName},</p><p>Your digital wedding invitation for ${safeCouple} is ready: <a href="${safeUrl}">Open invitation</a></p><p>— ${safeSender}</p>`,
      }),
    });
    const data = await res.json();
    return json({ ok: res.ok, data }, res.ok ? 200 : res.status);
  } catch (error) {
    console.error("send-invite error:", error);
    return json({ error: "Unable to send invitation email" }, 500);
  }
});
