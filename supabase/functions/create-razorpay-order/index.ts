import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "https://shubhvivahstudio.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const designs: Record<string, string> = {
  "Royal Red": "cards/card-01/editor.html",
  "Royal Emerald": "cards/card-02/editor.html",
  "Ivory Couture": "cards/card-03/editor.html",
  "Enchanted Garden": "cards/card-04/editor.html",
};
const templates: Record<string, string> = {
  "Royal Red": "card-01",
  "Royal Emerald": "card-02",
  "Ivory Couture": "card-03",
  "Enchanted Garden": "card-04",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json" },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const authorization = req.headers.get("Authorization") ?? "";
    if (!authorization.startsWith("Bearer ")) return json({ error: "Login required" }, 401);
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const keyId = Deno.env.get("RAZORPAY_KEY_ID");
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
    if (!url || !anon || !service || !keyId || !keySecret) return json({ error: "Payment service configuration missing" }, 500);

    const userClient = createClient(url, anon, { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: "Invalid or expired login" }, 401);
    const body = await req.json();
    const action = String(body.action ?? "");
    const admin = createClient(url, service);

    if (action === "customer_create") {
      const invitationId = String(body.invitationId ?? "").trim();
      const designName = String(body.designName ?? "");
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(invitationId) || !designs[designName]) {
        return json({ error: "Invalid invitation or design" }, 400);
      }
      const { data: invitation, error: invitationError } = await admin.from("invitations")
        .select("id,user_id,template").eq("id", invitationId).eq("user_id", user.id).maybeSingle();
      if (invitationError || !invitation || invitation.template !== templates[designName]) {
        return json({ error: "Save your invitation first, then try payment again." }, 404);
      }
      const { data: priorOrders, error: priorError } = await admin.from("orders")
        .select("id,payment_status,status,order_status,razorpay_order_id,package_name,design_name,amount_paise")
        .eq("customer_id", user.id).eq("invitation_id", invitationId)
        .order("created_at", { ascending: false }).limit(10);
      if (priorError) return json({ error: "Existing payment could not be checked" }, 500);
      const paid = (priorOrders || []).find((row) =>
        [row.payment_status,row.status,row.order_status].some((v) =>
          ["paid","captured","verified","completed","confirmed"].includes(String(v || "").toLowerCase())
        )
      );
      if (paid) return json({ alreadyPaid: true, invitationId, designName });
      const pending = (priorOrders || []).find((row) =>
        row.razorpay_order_id && !["failed","refunded"].includes(String(row.payment_status || "").toLowerCase())
      );
      if (pending && Number(pending.amount_paise) !== 99900) {
        return json({ error: "An older payment request exists for this invitation. Please contact Shubh Vivah Studio before paying." }, 409);
      }
      if (pending) return json({ created: true, reused: true, localOrderId: pending.id, amount: pending.amount_paise });
      const amount = 99900;
      const packageName = "Premium Luxury";
      const rpResponse = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: { Authorization: "Basic " + btoa(keyId + ":" + keySecret), "Content-Type": "application/json" },
        body: JSON.stringify({
          amount, currency: "INR",
          receipt: "svs_" + crypto.randomUUID().replaceAll("-", "").slice(0, 24),
          notes: { user_id: user.id, invitation_id: invitationId, package_name: packageName, design_name: designName },
        }),
      });
      const rpOrder = await rpResponse.json();
      if (!rpResponse.ok || !rpOrder.id) {
        console.error("Razorpay order creation failed", rpOrder?.error?.code ?? rpResponse.status);
        return json({ error: "Razorpay order could not be created" }, 502);
      }
      const { data: saved, error: saveError } = await admin.from("orders").insert({
        customer_id: user.id, user_id: user.id, invitation_id: invitationId,
        package_name: packageName, design_name: designName, amount_paise: amount,
        currency: "INR", status: "pending", order_status: "pending",
        payment_status: "unpaid", razorpay_order_id: rpOrder.id,
      }).select("id").single();
      if (saveError || !saved) {
        console.error("Local order save failed", saveError?.message);
        return json({ error: "Payment order could not be linked to your invitation" }, 500);
      }
      return json({ created: true, localOrderId: saved.id, amount });
    }

    if (action === "admin_create") {
      const { data: profile, error: profileError } = await admin.from("profiles")
        .select("role").eq("id", user.id).maybeSingle();
      if (profileError || profile?.role !== "admin") return json({ error: "Owner admin access required" }, 403);

      const customerId = String(body.customerId ?? "");
      const invitationId = String(body.invitationId ?? "").trim();
      const packageName = String(body.packageName ?? "");
      const designName = String(body.designName ?? "");
      const amountRupees = Number(body.amountRupees);
      if (!/^[0-9a-f-]{36}$/i.test(customerId) || !/^[A-Za-z0-9_-]{1,80}$/.test(invitationId) ||
          !["Essential", "Premium", "Luxury", "Custom"].includes(packageName) ||
          !designs[designName] || !Number.isSafeInteger(amountRupees) || amountRupees < 1 || amountRupees > 1000000) {
        return json({ error: "Invalid customer, invitation, package, design or agreed amount" }, 400);
      }
      const { data: customer, error: customerError } = await admin.from("profiles")
        .select("id,role").eq("id", customerId).maybeSingle();
      if (customerError || !customer || customer.role === "admin") return json({ error: "Customer account not found" }, 404);

      const { data: invitation, error: invitationError } = await admin.from("invitations")
        .select("id,user_id,template").eq("id", invitationId).eq("user_id", customerId).maybeSingle();
      if (invitationError || !invitation) return json({ error: "Selected invitation does not belong to this customer" }, 404);
      if (invitation.template !== templates[designName]) return json({ error: "Selected design does not match this invitation" }, 400);

      const { data: priorOrders, error: priorOrderError } = await admin.from("orders")
        .select("id,package_name,design_name,amount_paise,payment_status,status,order_status,razorpay_order_id")
        .eq("customer_id", customerId).eq("invitation_id", invitationId)
        .order("created_at", { ascending: false }).limit(10);
      if (priorOrderError) return json({ error: "Existing payment requests could not be checked" }, 500);
      const paidOrder = (priorOrders || []).find((row) =>
        [row.payment_status, row.status, row.order_status].some((value) =>
          ["paid", "captured", "verified", "completed", "confirmed"].includes(String(value || "").toLowerCase())
        )
      );
      if (paidOrder) return json({ error: "This invitation already has a confirmed payment. Do not create another request." }, 409);
      const pendingOrder = (priorOrders || []).find((row) =>
        row.razorpay_order_id && !["paid", "captured", "verified", "completed", "confirmed"].includes(String(row.payment_status || "").toLowerCase())
      );
      if (pendingOrder) {
        return json({
          created: true, reused: true, localOrderId: pendingOrder.id,
          packageName: pendingOrder.package_name, designName: pendingOrder.design_name,
          amount: pendingOrder.amount_paise,
        });
      }

      const amount = amountRupees * 100;
      const rpResponse = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          Authorization: "Basic " + btoa(keyId + ":" + keySecret),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount, currency: "INR",
          receipt: "svs_" + crypto.randomUUID().replaceAll("-", "").slice(0, 24),
          notes: { user_id: customerId, invitation_id: invitationId, package_name: packageName, design_name: designName },
        }),
      });
      const rpOrder = await rpResponse.json();
      if (!rpResponse.ok || !rpOrder.id) {
        console.error("Razorpay order creation failed", rpOrder?.error?.code ?? rpResponse.status);
        return json({ error: "Razorpay order could not be created" }, 502);
      }
      const { data: saved, error: saveError } = await admin.from("orders").insert({
        customer_id: customerId, user_id: customerId, invitation_id: invitationId,
        package_name: packageName, design_name: designName,
        amount_paise: amount, currency: "INR",
        status: "pending", order_status: "pending", payment_status: "unpaid",
        razorpay_order_id: rpOrder.id,
      }).select("id").single();
      if (saveError || !saved) {
        console.error("Local order save failed", saveError?.message);
        return json({ error: "Payment order could not be linked to the customer invitation" }, 500);
      }
      return json({ created: true, localOrderId: saved.id });
    }

    if (action === "customer_checkout") {
      const localOrderId = String(body.localOrderId ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(localOrderId)) return json({ error: "Invalid payment request" }, 400);
      const { data: order, error: orderError } = await admin.from("orders")
        .select("id,customer_id,invitation_id,package_name,design_name,amount_paise,currency,razorpay_order_id,payment_status")
        .eq("id", localOrderId).eq("customer_id", user.id).maybeSingle();
      if (orderError || !order) return json({ error: "This payment request is not assigned to your account" }, 403);
      if (order.payment_status === "paid") return json({ alreadyPaid: true, designName: order.design_name, invitationId: order.invitation_id });
      if (!order.invitation_id || !order.razorpay_order_id || !designs[order.design_name] || order.currency !== "INR" ||
          !Number.isSafeInteger(order.amount_paise) || order.amount_paise !== 99900) {
        return json({ error: "Payment request is incomplete. Contact the studio." }, 409);
      }

      // A page refresh must not reopen checkout if Razorpay already received
      // money but our database update is still pending.
      const rpCheck = await fetch("https://api.razorpay.com/v1/orders/" + encodeURIComponent(order.razorpay_order_id), {
        headers: { Authorization: "Basic " + btoa(keyId + ":" + keySecret) },
      });
      if (!rpCheck.ok) return json({ error: "Payment status could not be checked. Do not retry; contact the studio." }, 502);
      const rpOrder = await rpCheck.json();
      if (rpOrder.id !== order.razorpay_order_id || rpOrder.amount !== order.amount_paise || rpOrder.currency !== "INR") {
        return json({ error: "Payment request does not match the Razorpay order. Contact the studio." }, 409);
      }
      const paymentsRes = await fetch("https://api.razorpay.com/v1/orders/" + encodeURIComponent(order.razorpay_order_id) + "/payments", {
        headers: { Authorization: "Basic " + btoa(keyId + ":" + keySecret) },
      });
      if (!paymentsRes.ok) return json({ error: "Payment attempts could not be checked. Do not retry; contact the studio." }, 502);
      const paymentsData = await paymentsRes.json();
      const amountPaid = Number(rpOrder.amount_paid || 0);
      const paymentNeedsReview = Array.isArray(paymentsData.items) && paymentsData.items.some((payment: { status?: string }) =>
        ["authorized", "captured", "refunded"].includes(String(payment.status || "").toLowerCase())
      );
      if (rpOrder.status === "paid" || amountPaid > 0 || paymentNeedsReview) {
        return json({
          paymentReviewPending: true,
          message: "A payment may already have been received or authorized. Do not pay again. Contact Shubh Vivah Studio for verification.",
        });
      }

      return json({
        keyId, razorpayOrderId: order.razorpay_order_id, amount: order.amount_paise,
        currency: order.currency, localOrderId: order.id, invitationId: order.invitation_id,
        packageName: order.package_name, designName: order.design_name,
      });
    }
    return json({ error: "Unsupported action" }, 400);
  } catch (error) {
    console.error("create-razorpay-order error", error);
    return json({ error: "Unable to process payment request" }, 500);
  }
});