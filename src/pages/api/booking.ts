import type { APIRoute } from "astro";
import { z } from "zod";
import { findBookableLine, MAX_BOOKING_LINES, PREFERRED_WINDOWS } from "@/data/booking";
import { SUPPORT_EMAIL } from "@/data/constants";
import { formatUsd } from "@/lib/cart";
import { sendBookingEmails } from "@/lib/server/booking-email";

export const prerender = false;

const MAX_BODY_BYTES = 16_384;
const schema = z.object({
  requestId: z.uuidv4({ error: "Please reload the page and try again." }),
  website: z.string().trim().max(0, "We couldn’t submit this request.").optional(),
  name: z.string().trim().min(1, "Enter your name.").max(120),
  phone: z.string().trim().max(35).regex(/^\+?[\d(). -]+$/, "Enter a valid phone number.")
    .transform((value) => value.replace(/\D/g, ""))
    .pipe(z.string().regex(/^\d{10,15}$/, "Enter a phone number with 10 to 15 digits.")),
  email: z.string().trim().max(254).pipe(z.email({ error: "Enter a valid email address." })),
  address: z.string().trim().min(1, "Enter the full service address.").max(300),
  zip: z.string().trim().regex(/^\d{5}(?:-\d{4})?$/, "Enter a valid ZIP code."),
  preferredDate: z.iso.date({ error: "Enter a valid preferred date." }).optional(),
  preferredWindow: z.enum(PREFERRED_WINDOWS, { error: "Choose a preferred time window." }),
  notes: z.string().trim().max(2_000).default(""),
  items: z.array(z.object({
    id: z.string().min(1).max(80),
    type: z.enum(["item", "bundle"]),
    qty: z.number().int().min(1).max(99),
  })).min(1, "Add at least one repair to your list.").max(MAX_BOOKING_LINES),
});

function json(body: object, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function readJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new RangeError();
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

export const POST: APIRoute = async ({ request }) => {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "Send the request using the booking form." }, 415);
  }

  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    if (error instanceof RangeError) return json({ error: "That request is too large." }, 413);
    return json({ error: "We couldn’t read the form. Please try again." }, 400);
  }

  const result = schema.safeParse(body);
  if (!result.success) {
    return json({ error: result.error.issues[0]?.message ?? "Check your booking details." }, 400);
  }

  const booking = result.data;
  let subtotalCents = 0;
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const { id, type, qty } of booking.items) {
    const entry = findBookableLine(id, type);
    const key = `${type}:${id}`;
    if (!entry || seen.has(key)) {
      return json({ error: "Check your repair list. An item appears twice or is no longer available." }, 400);
    }
    seen.add(key);
    const lineCents = Math.round(entry.price * 100) * qty;
    subtotalCents += lineCents;
    lines.push(`${qty} × ${entry.name} — ${formatUsd(lineCents / 100)}`);
  }

  const delivery = await sendBookingEmails({ ...booking, lines, subtotal: formatUsd(subtotalCents / 100) });
  if (delivery === "receipt-failed") {
    return json({ error: `We received your request but couldn’t send the confirmation email. Retry unchanged, or email ${SUPPORT_EMAIL} with reference ${booking.requestId}.` }, 502);
  }
  if (delivery !== "sent") {
    return json({ error: `We couldn’t send your request. Try again or email ${SUPPORT_EMAIL}.` }, delivery === "unavailable" ? 503 : 502);
  }
  return json({ requestId: booking.requestId });
};
