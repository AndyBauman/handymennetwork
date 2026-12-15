import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dev } from "astro";

// Exercise the real Astro endpoint over HTTP without sending live mail.
process.env.ASTRO_TELEMETRY_DISABLED = "1";
process.env.PUBLIC_AUTH_ENABLED = "false";
process.env.RESEND_API_KEY = "local-test-key";
process.env.BOOKING_FROM_EMAIL = "Bookings <bookings@example.com>";
process.env.BOOKING_NOTIFY_EMAIL = "operator@example.com";
const realFetch = globalThis.fetch;
const attempts = [];
const sent = new Map();
let failKind = "";
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.resend.com") return realFetch(input, init);

  assert.equal(url.pathname, "/emails");
  assert.equal(init.method, "POST");
  const key = new Headers(init.headers).get("idempotency-key");
  const kind = key?.split("/").at(-1);
  assert.ok(kind === "operator" || kind === "receipt");
  const mail = JSON.parse(init.body);
  attempts.push({ kind, key, mail });

  if (kind === failKind) return Response.json({ message: "Mock provider failure" }, { status: 503 });
  if (sent.has(key)) {
    assert.deepEqual(mail, sent.get(key), "An idempotent retry must send the same payload");
  } else {
    sent.set(key, mail);
  }
  return Response.json({ id: `mock-${key}` });
};

let server;
try {
  server = await dev({ logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  const base = `http://127.0.0.1:${server.address.port}`;
  const request = {
    requestId: randomUUID(),
    name: "Test Customer",
    email: "customer@example.com",
    phone: "(503) 555-0100",
    address: "100 Example St, Portland, OR",
    zip: "97204",
    preferredDate: "2027-01-05",
    preferredWindow: "Morning",
    notes: "The front door rubs against the frame.",
    website: "",
    items: [{ id: "door-alignment", type: "item", qty: 2, price: 1 }],
  };
  const send = (body, contentType = "application/json") => fetch(`${base}/api/booking`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

  for (const invalid of [
    { ...request, website: "filled" },
    { ...request, email: "" },
    { ...request, phone: "abc5035550100" },
    { ...request, zip: "abcde" },
    { ...request, preferredDate: "2027-02-31" },
    { ...request, preferredWindow: "" },
    { ...request, items: [] },
    { ...request, items: [{ ...request.items[0], type: "bundle" }] },
    { ...request, items: [{ ...request.items[0], qty: 1.5 }] },
    { ...request, items: [request.items[0], request.items[0]] },
  ]) {
    const response = await send(invalid);
    assert.equal(response.status, 400, JSON.stringify(invalid));
    assert.equal(typeof (await response.json()).error, "string");
  }
  assert.equal((await send("{")).status, 400);
  assert.equal((await send(request, "text/plain")).status, 415);
  assert.equal((await send({ ...request, notes: "x".repeat(17_000) })).status, 413);
  assert.equal(attempts.length, 0, "Invalid requests must not send email");

  failKind = "operator";
  assert.equal((await send(request)).status, 502);
  assert.deepEqual(attempts.map(({ kind }) => kind), ["operator"]);
  assert.equal(sent.size, 0);

  attempts.length = 0;
  failKind = "receipt";
  const partial = await send(request);
  assert.equal(partial.status, 502);
  assert.match((await partial.json()).error, /retry unchanged/i);
  assert.equal(sent.size, 1);
  assert.deepEqual(attempts.map(({ kind }) => kind), ["operator", "receipt"]);

  failKind = "";
  const response = await send(request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { requestId: request.requestId });
  assert.equal(sent.size, 2, "Retry must not send a duplicate operator email");
  assert.equal(attempts[0].key, attempts[2].key);
  assert.equal(attempts[1].key, attempts[3].key);
  assert.deepEqual(attempts[0].mail.to, ["operator@example.com"]);
  assert.match(attempts[0].mail.text, /Menu subtotal: \$190\b/, "Ignore the browser's price");
  assert.deepEqual(attempts[3].mail.to, ["customer@example.com"]);
  assert.match(attempts[3].mail.text, /not a confirmed appointment/i);
  for (const privateValue of [request.address, request.phone, request.notes]) {
    assert.ok(!attempts[3].mail.text.includes(privateValue));
  }

  const bundle = await send({
    ...request, requestId: randomUUID(), items: [{ id: "move-in-ready", type: "bundle", qty: 1 }],
  });
  assert.equal(bundle.status, 200);

  for (const route of ["/signin", "/signup", "/account"]) {
    const page = await fetch(`${base}${route}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Accounts are temporarily unavailable/);
    assert.doesNotMatch(html, /component-url="[^"]*\/(?:AuthForm|AccountView)\./);
  }
  const homepage = await (await fetch(base)).text();
  assert.match(homepage, /Try the tracking demo/);
  assert.doesNotMatch(homepage, /component-url="[^"]*\/AuthNav\./);
  console.log("Booking QA passed: validation, pricing, both emails, retry deduplication, and disabled auth.");
} finally {
  await server?.stop();
  globalThis.fetch = realFetch;
}
