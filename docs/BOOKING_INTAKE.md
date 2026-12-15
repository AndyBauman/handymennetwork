# Phase 0: repair requests by email

`/book` submits a request, not an appointment. The browser sends service IDs and quantities to `/api/booking`; the server looks up current menu prices. Resend sends a detailed email to the operator and a separate, privacy-limited receipt to the customer. Phase 0 uses the operator inbox as its record: it does not write to Supabase, take payment, geocode addresses, dispatch pros, or send SMS.

## Preview setup

Set these on Vercel Preview or in an ignored local `.env`:

- `RESEND_API_KEY`: a server-only Resend sending key.
- `BOOKING_FROM_EMAIL`: a sender on a domain verified in Resend.
- `BOOKING_NOTIFY_EMAIL`: the inbox that will handle requests.
- `PUBLIC_AUTH_ENABLED=false`: account links and forms stay unavailable by default. Keep off until Supabase Auth is ready; this build-time setting requires a rebuild to change.

Do not use a production customer as a test recipient. The API reports success when Resend accepts both sends, not when the mail is delivered. A retry of the unchanged form uses the same two provider idempotency keys while that form remains open. Resend keeps those keys for 24 hours; this is not durable deduplication across reloads or separate devices.

## Verify

Run `npm run build`, `node scripts/qa-linkcheck.mjs`, and `node scripts/qa-booking.mjs`. The booking script runs a local Astro server with fake Resend responses.

On Preview, add a repair and a bundle to the list, open `/book`, and submit with an address and email you control. Verify that:

1. No sign-in or card is requested. Invalid inputs show an error without clearing the list.
2. The operator email has the item list, server-side subtotal, and scheduling details. The customer receipt says the appointment is not confirmed, and does not contain the service address, phone, or notes.
3. The list clears only after the request confirmation appears. `/signin`, `/signup`, and `/account` still resolve and show the account-unavailable message.

## Payment-phase checks (not applicable to Phase 0)

- Use Stripe test mode for a $1 booking with an eligible pro in range. Verify the selected payment mode, job record, and offers.
- Repeat without an eligible pro. Verify “Request a Slot” saves without creating a Checkout Session, SetupIntent, or PaymentIntent.
- For the same $1 subtotal, verify a 15¢ pro-side fee on Free and a 0¢ pro-side fee on an active paid membership. Any customer booking fee is separate.
