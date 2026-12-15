# Handymen Network — implementation handoff

Read [DISPATCH.md](DISPATCH.md) for product dispatch rules. The two completed implementation slices below are intentionally smaller than the full marketplace. Do not start the next slice until the owner confirms this one.

## What exists

- **Stack:** Astro 5.18.1 with `output: "static"`, React islands, Tailwind, and the `@astrojs/vercel` adapter. Marketing, service-area, and booking pages are prerendered; individual API endpoints can opt into Vercel Functions. The app uses Supabase JS directly (no ORM). The Supabase project ref is `kplbhqybbqmxxgclrkky`; hosted project health and migration history were not verified.
- **Phase 0 — booking intake** ([draft PR #1](https://github.com/AndyBauman/handymennetwork/pull/1)): `/book` keeps the cart locally and submits a validated request to `POST /api/booking`. The server validates the menu and prices, then sends a Resend notification to the operator and confirmation to the customer. The form clears the cart only after success. No job row, payment authorization, live tracking, or dispatch is created. Sign-in is disabled by default with `PUBLIC_AUTH_ENABLED=false`; the account route also honors the flag.
- **Phase 1 — dispatch foundation** ([draft PR #2](https://github.com/AndyBauman/handymennetwork/pull/2)): the migrations add `pros`, `jobs`, `job_offers`, PostGIS coordinates, explicit grants, RLS, and a private admin roster. The matching and acceptance RPCs have typed server wrappers in `src/lib/server/dispatch.ts`. No page calls them yet. `/handyman`, `/book`, Stripe, SEO, sitemap, and city pages are unchanged by this slice.
- **Not built:** onboarding and approval UI, pro/admin dashboards, public pro profiles, live geocoding or ZIP supply checks, slot notifications beyond Phase 0's ordinary request email, offer email and signed links, automated follow-ups, payments, Connect, subscriptions, referrals, and the organizer. Don't describe these to customers as live.

### Separate local audit work

The original checkout has a separate, unmerged implementation from the October site audit, described in the local `phase-1-handoff-for-claude.md`: DB-backed request intake (`/api/booking-request`), a five-market launch list with waitlist, city noindex and sitemap filtering, a recruiting page with a pro application, and a founding-customer block replacing placeholder testimonials. Those changes and their `booking_requests`, `waitlist`, and `pro_applications` migrations are **not** in either PR. Review them separately before porting them so the site does not end up with two booking endpoints, conflicting coverage claims, or conflicting commission copy.

## How dispatch works

`findEligiblePros(lat, lng, categories)` returns IDs and distances in miles. It requires admin approval, current availability, all required menu categories, a verified background check, verified current insurance, a completed license review, coverage within the pro's own radius, and no active job (`matched`, `on_the_way`, `arrived`, `working`). Radius defaults to 15 miles, capped at 50. Ordering is active membership first, then rating descending, distance ascending, and ID for exact ties. A rating of 5 with no reviews is an internal default, not a public review score.

Approval/licensing are admin decisions for the approved skills and service area, including relevant rules when a radius crosses a jurisdiction. `not_required` means reviewed, not unchecked. There is no nationwide rules engine. Re-review material changes to approved skills or the service area before relying on an existing approval. Keep proof-of-insurance documents in private storage; store a private reference rather than a public link.

`acceptJobOffer(jobId, proId)` returns `true` only for the transaction that assigns the job. It checks for a pending, unexpired offer after acquiring locks, rechecks eligibility, then changes a still-unassigned `searching` job to `matched`. Other pending offers become `expired`. A database constraint blocks concurrent assignments of one pro to multiple active jobs. A future endpoint must resolve the pro from authenticated ownership or a verified signed offer token; it must not trust a browser-supplied pro ID. When adding an offer writer, lock the job and confirm it is still searching before writing offers. Deliver email outside the assignment transaction.

Authenticated pros can read their own profile, their offers and their assigned jobs; an offer alone does not grant access to customer records. An authenticated admin in `dispatch_private.admin_users` can read all three tables. Neither role can write through the browser or call the dispatch RPCs directly. A future public-profile endpoint should explicitly select public fields rather than expose the `pros` table.

Familiar-pro preference, hold windows, widening waves, TTL choice and escalation from `DISPATCH.md` belong to a later orchestration slice. A ZIP-centroid lookup can indicate possible coverage; use the actual job coordinates when making a precise radius decision.

## Setup and verification

1. **Phase 0 mail:** reuse the existing Resend account. Verify a sender domain for Handymen Network and use a send-only API key scoped to that domain if available. On a Vercel preview, set `RESEND_API_KEY`, `BOOKING_FROM_EMAIL` (on the verified domain), and `BOOKING_NOTIFY_EMAIL` (the inbox receiving requests). Submit `/book` using a controlled test address; check that both emails arrive, the success message appears, and the cart clears only on success. No separate Resend account is required.
2. **Phase 1 database:** before any hosted rollout, confirm the target is the intended Supabase project and check its migration history and PostGIS schema. The migrations install PostGIS in `extensions` if needed and stop if it already lives elsewhere; do not move a live extension without checking its dependencies. Test on a disposable database before applying to any shared project. No hosted database changes are part of this phase.
3. **Dispatch runtime env:** no new env vars are needed for the current site. When a server API starts calling the wrappers, set `PUBLIC_SUPABASE_URL` and server-only `SUPABASE_SECRET_KEY` for the same project. Never put the secret in a `PUBLIC_` variable. `PUBLIC_SUPABASE_ANON_KEY` remains the browser auth key and does not grant dispatch access.
4. **CI:** the `dispatch` job creates a disposable PostgreSQL 16/PostGIS database, applies both migrations and verifies rankings, geographic and licensing gates, access restrictions, acceptance and expiry, including two competing simultaneous acceptance cases. `build` checks the prerendered site and internal links. The SQL test bootstrap simulates the Supabase roles and Auth UID lookup; it must not run against a hosted Supabase project.

## Later end-to-end checks (not implemented yet)

- Use Stripe **Test Mode** and a test-only $1 menu item or fixture. With an approved, vetted, available pro in range, confirm fixed-price checkout, the test authorization, exactly one `searching` job, pending offers, and exactly one successful assignment. Do not add a $1 item to the public menu.
- Repeat with an address out of range (or all pros unavailable): the checkout should switch to **Request a Slot**, save `requested_slot`, notify the operator, and create no Stripe authorization.
- For a $100 subtotal and $5 customer fee, a free pro should receive $85 and an active `pro`/`pro_website` pro $100, before payment processing charges and any separate taxes. The customer should see $105 in either case. Cross-check the application ledger and Stripe test records.
- Decide the seller of record before building payments. A charge on an individual pro's connected account at checkout requires knowing which pro to charge; if the pro is unknown, the choice is to save the payment method and charge after matching, or use a platform charge with a later transfer. Neither path is implemented here.
