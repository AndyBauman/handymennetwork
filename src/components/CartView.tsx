import { useState, useEffect, useRef, type FormEvent } from "react";
import { findBookableLine, PREFERRED_WINDOWS } from "@/data/booking";
import { SUPPORT_EMAIL } from "@/data/constants";
import {
  getCart,
  removeFromCart,
  updateQuantity,
  clearCart,
  cartTotal,
  formatUsd,
  type CartItem,
} from "@/lib/cart";

const fieldClass = "w-full p-3 rounded-lg border-2 border-brand-green/20 text-lg focus:border-brand-green focus:outline-none";

export default function CartView() {
  const [items, setItems] = useState<CartItem[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [requestId, setRequestId] = useState("");
  const inFlight = useRef(false);
  const retry = useRef<{ payload: string; id: string } | null>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    setItems(getCart());
    const handler = (e: Event) => setItems([...(e as CustomEvent).detail]);
    window.addEventListener("cart-updated", handler);
    return () => window.removeEventListener("cart-updated", handler);
  }, []);

  useEffect(() => {
    if (requestId) confirmation.current?.focus();
  }, [requestId]);

  const currentItems = items.map((item) => {
    const entry = findBookableLine(item.id, item.type);
    return entry ? { ...item, name: entry.name, price: entry.price } : item;
  });
  const total = cartTotal(currentItems);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const payload = {
      name: value("name"),
      phone: value("phone"),
      email: value("email"),
      address: value("address"),
      zip: value("zip"),
      preferredDate: value("preferredDate") || undefined,
      preferredWindow: value("preferredWindow"),
      notes: value("notes"),
      website: value("website"),
      items: items.map(({ id, type, quantity }) => ({ id, type, qty: quantity })),
    };
    const serialized = JSON.stringify(payload);
    inFlight.current = true;
    setSending(true);
    setError("");

    try {
      if (retry.current?.payload !== serialized) {
        retry.current = { payload: serialized, id: crypto.randomUUID() };
      }
      const id = retry.current.id;
      const response = await fetch("/api/booking", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, requestId: id }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.requestId !== id) {
        setError(typeof result?.error === "string" ? result.error : `We couldn’t confirm your request. Try again or email ${SUPPORT_EMAIL}.`);
        return;
      }
      setRequestId(id);
      // Another tab may have changed the cart while the request was in flight.
      if (JSON.stringify(getCart()) === JSON.stringify(items)) clearCart();
    } catch {
      setError(`We couldn’t confirm your request. Try again or email ${SUPPORT_EMAIL}.`);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  if (requestId) {
    return (
      <section className="rounded-2xl bg-white border-2 border-brand-green/20 p-8">
        <h2 tabIndex={-1} ref={confirmation} className="font-display text-3xl font-bold text-brand-green">
          Request received
        </h2>
        <p className="mt-4 text-xl">We sent you a confirmation email. We’ll contact you to confirm availability and timing.</p>
        <p className="mt-2 text-lg">This is not a confirmed appointment. No payment was taken.</p>
        <p className="mt-3 text-lg">Request reference: <span className="break-all">{requestId}</span></p>
      </section>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-2xl bg-white border-2 border-brand-green/20 p-8 text-center">
        <p className="text-xl font-semibold text-brand-charcoal">Your list is empty</p>
        <p className="mt-2 text-lg text-brand-charcoal/70">
          Browse our repair menu and add items to get started.
        </p>
        <a
          href="/services"
          className="mt-6 inline-flex min-h-[3.5rem] items-center px-6 rounded-xl bg-brand-amber text-brand-charcoal font-bold text-lg shadow hover:brightness-95"
        >
          Browse repairs
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-white border-2 border-brand-green/20 overflow-hidden">
        <div className="divide-y divide-brand-green/10">
          {currentItems.map((item) => (
            <div
              key={`${item.type}:${item.id}`}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-5"
            >
              <div className="flex-1">
                <p className="font-semibold text-lg text-brand-charcoal">{item.name}</p>
                <p className="text-brand-charcoal/70">
                  ${item.price} each
                  {item.type === "bundle" && (
                    <span className="ml-2 text-sm bg-brand-teal/10 text-brand-teal px-2 py-0.5 rounded-full font-semibold">
                      Bundle
                    </span>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center border-2 border-brand-green/20 rounded-lg overflow-hidden">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => updateQuantity(item.id, item.quantity - 1, item.type)}
                    className="w-10 h-10 flex items-center justify-center text-xl font-bold hover:bg-brand-stone"
                    aria-label={`Decrease quantity of ${item.name}`}
                  >
                    −
                  </button>
                  <span className="w-10 h-10 flex items-center justify-center font-bold text-lg border-x-2 border-brand-green/20">
                    {item.quantity}
                  </span>
                  <button
                    type="button"
                    disabled={sending || item.quantity >= 99}
                    onClick={() => updateQuantity(item.id, item.quantity + 1, item.type)}
                    className="w-10 h-10 flex items-center justify-center text-xl font-bold hover:bg-brand-stone"
                    aria-label={`Increase quantity of ${item.name}`}
                  >
                    +
                  </button>
                </div>
                <span className="font-bold text-lg text-brand-green min-w-[5rem] text-right">
                  {formatUsd(item.price * item.quantity)}
                </span>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => removeFromCart(item.id, item.type)}
                  className="w-10 h-10 flex items-center justify-center text-brand-charcoal/50 hover:text-red-600 rounded-lg"
                  aria-label={`Remove ${item.name}`}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-5 h-5">
                    <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14" />
                  </svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <form method="post" onSubmit={submit} className="rounded-2xl bg-white border-2 border-brand-green/20 p-5 space-y-4">
        <div className="flex justify-between text-xl font-bold">
          <span>Menu subtotal</span>
          <span className="text-brand-green">{formatUsd(total)}</span>
        </div>
        <p className="text-lg">
          Tell us when you’d prefer a visit. We’ll contact you to confirm availability and timing. No payment is taken here.
        </p>

        <fieldset disabled={sending} className="border-t border-brand-green/10 pt-4 space-y-4">
          <legend className="sr-only">Your contact and repair details</legend>
          <div hidden>
            <label htmlFor="book-website">Leave this blank</label>
            <input id="book-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <div>
            <label htmlFor="book-name" className="block font-semibold text-lg mb-1">Your name</label>
            <input id="book-name" name="name" autoComplete="name" required maxLength={120} className={fieldClass} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="book-phone" className="block font-semibold text-lg mb-1">Phone</label>
              <input id="book-phone" name="phone" type="tel" autoComplete="tel" required maxLength={35} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="book-email" className="block font-semibold text-lg mb-1">Email for your confirmation</label>
              <input id="book-email" name="email" type="email" autoComplete="email" required maxLength={254} className={fieldClass} />
            </div>
          </div>
          <div>
            <label htmlFor="address" className="block font-semibold text-lg mb-1">
              Service address
            </label>
            <input
              id="address"
              name="address"
              autoComplete="street-address"
              placeholder="Street address, city, and state"
              required
              maxLength={300}
              className={fieldClass}
            />
          </div>
          <div>
            <label htmlFor="book-zip" className="block font-semibold text-lg mb-1">ZIP code</label>
            <input id="book-zip" name="zip" autoComplete="postal-code" inputMode="numeric" required maxLength={10} className={fieldClass} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="book-date" className="block font-semibold text-lg mb-1">Preferred date (optional)</label>
              <input id="book-date" name="preferredDate" type="date" className={fieldClass} />
            </div>
            <div>
              <label htmlFor="book-window" className="block font-semibold text-lg mb-1">Preferred time (local time)</label>
              <select id="book-window" name="preferredWindow" required className={fieldClass} defaultValue="">
                <option value="" disabled>Choose a time window</option>
                {PREFERRED_WINDOWS.map((window) => <option key={window}>{window}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="notes" className="block font-semibold text-lg mb-1">
              Notes about the repair (optional)
            </label>
            <textarea
              id="notes"
              name="notes"
              rows={3}
              maxLength={2000}
              placeholder="Tell us anything we should know about the repair."
              className={`${fieldClass} resize-y`}
            />
          </div>
        </fieldset>

        {error && <p role="alert" className="text-lg text-red-900">{error}</p>}
        <p role="status" className="sr-only">{sending ? "Sending your repair request." : ""}</p>

        <button
          type="submit"
          disabled={sending}
          className="w-full min-h-[3.5rem] rounded-xl bg-brand-green text-brand-cream font-bold text-xl shadow hover:brightness-110 disabled:opacity-70"
        >
          {sending ? "Sending…" : "Request a repair"}
        </button>

        <div className="flex justify-between items-center pt-2">
          <a href="/services" className="text-brand-green font-semibold underline hover:no-underline">
            Add more repairs
          </a>
          <button
            type="button"
            disabled={sending}
            onClick={() => {
              clearCart();
              setItems([]);
            }}
            className="text-brand-charcoal/50 hover:text-red-600 font-semibold"
          >
            Clear list
          </button>
        </div>
      </form>
    </div>
  );
}
