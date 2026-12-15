import { getSecret } from "astro:env/server";
import { SUPPORT_EMAIL } from "@/data/constants";

type BookingEmail = {
  requestId: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  zip: string;
  preferredDate?: string;
  preferredWindow: string;
  notes: string;
  lines: string[];
  subtotal: string;
};

export async function sendBookingEmails(booking: BookingEmail) {
  const apiKey = getSecret("RESEND_API_KEY")?.trim();
  const from = getSecret("BOOKING_FROM_EMAIL")?.trim();
  const operator = getSecret("BOOKING_NOTIFY_EMAIL")?.trim();
  if (!apiKey || !from || !operator) {
    console.error("Booking email is not configured.");
    return "unavailable";
  }

  async function send(kind: "operator" | "receipt", to: string, subject: string, text: string) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "idempotency-key": `booking/${booking.requestId}/${kind}`,
        },
        signal: AbortSignal.timeout(5_000),
        body: JSON.stringify({ from, to: [to], subject, text, reply_to: SUPPORT_EMAIL }),
      });
      if (!response.ok) {
        console.error(`Booking email (${kind}) rejected: HTTP ${response.status}`);
        return false;
      }
      const body = await response.json();
      return typeof body?.id === "string" && body.id.length > 0;
    } catch {
      console.error(`Booking email (${kind}) did not return a confirmation.`);
      return false;
    }
  }

  if (!(await send("operator", operator, `New repair request — ZIP ${booking.zip}`, [
    `Request: ${booking.requestId}`,
    `Name: ${booking.name}`,
    `Phone: ${booking.phone}`,
    `Email: ${booking.email}`,
    `Service address: ${booking.address}`,
    `ZIP: ${booking.zip}`,
    `Preferred date: ${booking.preferredDate || "Flexible"}`,
    `Preferred window: ${booking.preferredWindow} (local time)`,
    "",
    ...booking.lines,
    `Menu subtotal: ${booking.subtotal}`,
    "",
    `Notes: ${booking.notes || "None"}`,
    "",
    "No payment has been taken; an appointment still needs to be confirmed.",
  ].join("\n")))) return "operator-failed";

  // Keep the receipt generic. A mistyped email address shouldn't expose the
  // customer's address, phone, service details, or access notes.
  if (!(await send("receipt", booking.email, "Handymen Network: Repair request received", [
    "We received your repair request. We’ll contact you to confirm availability and timing.",
    "This is not a confirmed appointment. No payment was taken.",
    "",
    `Request reference: ${booking.requestId}`,
    `Questions? Email ${SUPPORT_EMAIL}.`,
  ].join("\n")))) return "receipt-failed";

  return "sent";
}
