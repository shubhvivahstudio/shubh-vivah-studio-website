/* Shubh Vivah Studio — fixed-price customer checkout helper. */
(function () {
  "use strict";
  window.SVS_startCheckout = async function (options) {
    const { db, invitationId, getInvitationId, designName, saveDraft, button, setStatus } = options || {};
    if (!db || typeof saveDraft !== "function") {
      if (setStatus) setStatus("Pehle login karke invitation save karein.");
      return;
    }
    const originalButtonText = button ? button.textContent : "";\n    if (button) { button.disabled = true; button.textContent = "Preparing secure payment…"; }
    try {
      const saved = await saveDraft();
      if (saved !== true) throw new Error("Invitation save nahi hua. Pehle save karke dobara try karein.");
      const finalInvitationId = typeof getInvitationId === "function" ? getInvitationId() : invitationId;
      if (!finalInvitationId) throw new Error("Invitation ID nahi mila. Pehle save karke dobara try karein.");
      const { data: authData, error: authError } = await db.auth.getUser();
      if (authError || !authData?.user) throw new Error("Payment se pehle login karein.");
      const { data, error } = await db.functions.invoke("create-razorpay-order", {
        body: { action: "customer_create", invitationId: finalInvitationId, designName }
      });
      if (error || !data) throw new Error(data?.error || error?.message || "Payment request create nahi hui.");
      if (data.alreadyPaid) {
        if (setStatus) setStatus("Is invitation ka payment pehle hi verify ho chuka hai. Guest link unlock ho jayega.");
        location.reload();
        return;
      }
      if (!data.localOrderId) throw new Error(data.error || "Secure payment order nahi mila.");
      location.href = "../../pay.html?order=" + encodeURIComponent(data.localOrderId);
    } catch (err) {
      if (setStatus) setStatus(err.message || "Payment start nahi ho paya.");
      if (button) { button.disabled = false; button.textContent = originalButtonText || "Continue to secure payment"; }
    }
  };
})();