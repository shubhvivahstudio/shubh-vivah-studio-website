import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "svs-invitation-media";
const ORIGIN = "https://shubhvivahstudio.github.io";
const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json" },
});
const expectedDesign: Record<string, string> = {
  "card-01": "Royal Red",
  "card-02": "Royal Emerald",
  "card-03": "Ivory Couture",
};

function collectMediaUrls(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    try {
      const u = new URL(value);
      const prefix = "/storage/v1/object/public/" + BUCKET + "/";
      if (u.protocol === "https:" && u.pathname.includes(prefix)) out.add(value);
    } catch { /* Non-URL invitation text is ignored. */ }
  } else if (Array.isArray(value)) {
    for (const item of value) collectMediaUrls(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) collectMediaUrls(item, out);
  }
  return out;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!url || !service) return json({ error: "Media service is not configured" }, 500);
    const body = await req.json();
    const invitationId = String(body.invitationId ?? "").trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(invitationId)) return json({ error: "Invalid invitation ID" }, 400);

    const admin = createClient(url, service);
    const { data: invitation, error: invitationError } = await admin.from("invitations")
      .select("id,user_id,template,data").eq("id", invitationId).maybeSingle();
    if (invitationError || !invitation || !invitation.user_id) return json({ error: "Invitation not found" }, 404);

    const { data: owner } = await admin.from("profiles").select("role")
      .eq("id", invitation.user_id).maybeSingle();
    let allowed = String(owner?.role || "").toLowerCase() === "admin";
    if (!allowed) {
      const design = expectedDesign[invitation.template || ""];
      if (design) {
        const { data: orders, error: orderError } = await admin.from("orders")
          .select("id").eq("invitation_id", invitation.id)
          .eq("customer_id", invitation.user_id).eq("payment_status", "paid")
          .eq("currency", "INR").eq("design_name", design).limit(1);
        if (orderError) return json({ error: "Invitation access could not be verified" }, 500);
        allowed = !!orders?.length;
      }
    }
    if (!allowed) return json({ error: "Verified payment required" }, 403);

    const urls = [...collectMediaUrls(invitation.data)];
    if (urls.length > 40) return json({ error: "Too many media items in this invitation" }, 400);
    const signed: Record<string, string> = {};
    for (const original of urls) {
      const parsed = new URL(original);
      if (parsed.origin !== new URL(url).origin) continue;
      const prefix = "/storage/v1/object/public/" + BUCKET + "/";
      const at = parsed.pathname.indexOf(prefix);
      if (at < 0) continue;
      let path = "";
      try { path = decodeURIComponent(parsed.pathname.slice(at + prefix.length)); } catch { continue; }
      const parts = path.split("/");
      if (parts.length < 3 || parts[0] !== invitation.user_id || parts[1] !== invitation.id) continue;
      const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(path, 3600);
      if (error || !data?.signedUrl) return json({ error: "Invitation media could not be signed" }, 502);
      signed[original] = data.signedUrl;
    }
    return json({ urls: signed, expiresIn: 3600 });
  } catch (error) {
    console.error("get-invitation-media error", error);
    return json({ error: "Unable to prepare invitation media" }, 500);
  }
});
