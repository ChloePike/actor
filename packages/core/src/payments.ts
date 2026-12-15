/**
 * Payment provider adapters, selected by PAYMENT_PROVIDER: "stripe", or "sandbox" (settles instantly,
 * local development and end-to-end tests only). Anything else disables payments.
 */
import { AppError } from "./errors.ts";
import { safeEqual } from "./tokens.ts";
import type { PaymentEvent, PaymentProvider } from "./ports.ts";

export interface PaymentConfig {
  /** PAYMENT_PROVIDER */
  provider: string;
  /** PAYMENT_WEBHOOK_SECRET (Stripe: the endpoint's signing secret, whsec_...) */
  webhookSecret: string;
  /** PAYMENT_API_KEY (Stripe: secret key) */
  apiKey: string;
  /** Used to build sandbox checkout links */
  publicOrigin: string;
}

export function paymentProvider(cfg: PaymentConfig): PaymentProvider {
  if (cfg.provider === "stripe" && cfg.apiKey && cfg.webhookSecret) return stripePaymentProvider(cfg.apiKey, cfg.webhookSecret);
  if (cfg.provider === "sandbox" && cfg.webhookSecret) return sandboxPaymentProvider(cfg.webhookSecret, cfg.publicOrigin);
  return unconfiguredPaymentProvider;
}

export const unconfiguredPaymentProvider: PaymentProvider = {
  id: "none",
  createCheckout: () => Promise.reject(new AppError("internal", "payment provider not configured")),
  parseWebhook: () => Promise.reject(new AppError("not_found", "payment provider not configured")),
  startPayoutOnboarding: () => Promise.reject(new AppError("internal", "payment provider not configured")),
  payoutDestination: () => Promise.reject(new AppError("internal", "payment provider not configured")),
  payout: () => Promise.reject(new Error("payment provider not configured")),
  refund: () => Promise.reject(new Error("payment provider not configured")),
};

const enc = new TextEncoder();

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  let s = "";
  for (const b of sig) s += b.toString(16).padStart(2, "0");
  return s;
}

// ---------------------------------------------------------------------------------------------
// Stripe: Checkout Sessions for payments, Connect Express accounts + transfers for payouts.
// Webhook endpoint events: checkout.session.completed, checkout.session.async_payment_succeeded,
// checkout.session.async_payment_failed, checkout.session.expired, charge.refunded.

const STRIPE_API = "https://api.stripe.com/v1";
/** Stripe rejects signatures older than this by default; same tolerance here */
const STRIPE_TOLERANCE_SEC = 300;

/** Stripe's form encoding for nested params: a[b][c]=v */
export function stripeForm(params: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") out.push(...stripeForm(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export async function verifyStripeSignature(secret: string, header: string, body: string, nowSec: number): Promise<boolean> {
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = v ?? "";
    else if (k === "v1" && v) sigs.push(v);
  }
  if (!t || !sigs.length || Math.abs(nowSec - Number(t)) > STRIPE_TOLERANCE_SEC) return false;
  const expected = await hmacHex(secret, `${t}.${body}`);
  return sigs.some((s) => safeEqual(s, expected));
}

interface StripeEvent { id: string; type: string; data: { object: Record<string, unknown> } }

/** Maps the events we subscribe to; everything else is acknowledged and ignored */
export function stripeEventToPayment(evt: StripeEvent): PaymentEvent | null {
  const o = evt.data.object;
  const meta = (o.metadata ?? {}) as Record<string, string>;
  const order = (status: "paid" | "failed" | "refunded", amount: unknown, orderId: unknown): PaymentEvent | null =>
    typeof orderId === "string" && orderId
      ? { kind: "order", eventId: evt.id, orderId, status, amountMinor: Number(amount), currency: String(o.currency ?? "").toUpperCase() }
      : null;
  switch (evt.type) {
    case "checkout.session.completed":
      // Delayed methods (bank debits) complete unpaid and settle later via async_payment_*
      return o.payment_status === "paid" ? order("paid", o.amount_total, o.client_reference_id) : null;
    case "checkout.session.async_payment_succeeded":
      return order("paid", o.amount_total, o.client_reference_id);
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      return order("failed", o.amount_total, o.client_reference_id);
    case "charge.refunded":
      // Partial refunds are left to the admin; only a full refund revokes the order.
      // The charge carries the PaymentIntent metadata copied at creation.
      return o.refunded === true ? order("refunded", o.amount, meta.order_id) : null;
    default:
      return null;
  }
}

export function stripePaymentProvider(apiKey: string, webhookSecret: string, fetcher: typeof fetch = fetch): PaymentProvider {
  async function call<T>(method: "GET" | "POST", path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<T> {
    const body = method === "POST" ? stripeForm(params).join("&") : undefined;
    const headers: Record<string, string> = { authorization: `Bearer ${apiKey}` };
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const res = await fetcher(`${STRIPE_API}${path}`, { method, headers, body });
    const json = (await res.json()) as T & { error?: { type?: string; code?: string; message?: string } };
    if (!res.ok) throw new Error(`stripe ${method} ${path} ${res.status}: ${json.error?.code ?? json.error?.type ?? ""} ${json.error?.message ?? ""}`);
    return json;
  }

  return {
    id: "stripe",
    async createCheckout({ orderId, amountMinor, currency, description, returnUrl }) {
      const s = await call<{ id: string; url: string }>(
        "POST",
        "/checkout/sessions",
        {
          mode: "payment",
          client_reference_id: orderId,
          success_url: returnUrl,
          cancel_url: returnUrl,
          line_items: { 0: { quantity: 1, price_data: { currency: currency.toLowerCase(), unit_amount: amountMinor, product_data: { name: description } } } },
          metadata: { order_id: orderId },
          payment_intent_data: { metadata: { order_id: orderId } },
        },
        `checkout:${orderId}`,
      );
      return { redirectUrl: s.url, providerRef: s.id };
    },
    async parseWebhook(req) {
      const body = await req.text();
      const ok = await verifyStripeSignature(webhookSecret, req.headers.get("stripe-signature") ?? "", body, Math.floor(Date.now() / 1000));
      if (!ok) throw new AppError("bad_request", "bad signature");
      return stripeEventToPayment(JSON.parse(body) as StripeEvent);
    },
    async startPayoutOnboarding({ accountId, providerRef, returnUrl }) {
      const acct =
        providerRef ??
        (await call<{ id: string }>("POST", "/accounts", { type: "express", capabilities: { transfers: { requested: true } }, metadata: { account_id: accountId } }, `connect:${accountId}`)).id;
      const link = await call<{ url: string }>("POST", "/account_links", { account: acct, type: "account_onboarding", refresh_url: returnUrl, return_url: returnUrl });
      return { providerRef: acct, redirectUrl: link.url };
    },
    async payoutDestination(providerRef) {
      const a = await call<{ payouts_enabled?: boolean; external_accounts?: { data?: Array<{ object?: string; last4?: string }> } }>("GET", `/accounts/${encodeURIComponent(providerRef)}`);
      // The platform may not see an Express account's bank details; the label then falls back to the method
      const ext = a.external_accounts?.data?.[0];
      return { ready: !!a.payouts_enabled, method: ext?.object === "card" ? "card" : "bank_account", masked: ext?.last4 ?? "" };
    },
    async payout({ payoutId, amountMinor, currency, destinationRef }) {
      // A transfer lands in the connected account's Stripe balance at once; Stripe pays it out to the bank on its schedule
      const tr = await call<{ id: string }>(
        "POST",
        "/transfers",
        { amount: amountMinor, currency: currency.toLowerCase(), destination: destinationRef, transfer_group: payoutId, metadata: { payout_id: payoutId } },
        `payout:${payoutId}`,
      );
      return { providerRef: tr.id, status: "paid" };
    },
    async refund({ orderId, providerRef }) {
      // providerRef is the Checkout Session; the refund goes against its PaymentIntent. The charge.refunded webhook revokes the order.
      const s = await call<{ payment_intent: string | null }>("GET", `/checkout/sessions/${encodeURIComponent(providerRef)}`);
      if (!s.payment_intent) throw new Error(`stripe checkout ${providerRef} has no payment intent`);
      await call("POST", "/refunds", { payment_intent: s.payment_intent, metadata: { order_id: orderId } }, `refund:${orderId}`);
      return null;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Sandbox

export const SANDBOX_SIGNATURE_HEADER = "x-sandbox-signature";
export const SANDBOX_CHECKOUT_PATH = "/api/v1/payments/sandbox/checkout";

/** Query string of a sandbox checkout link, without the signature */
function checkoutPayload(orderId: string, returnUrl: string): string {
  return new URLSearchParams({ order: orderId, return: returnUrl }).toString();
}

export function sandboxPaymentProvider(secret: string, publicOrigin: string): PaymentProvider {
  return {
    id: "sandbox",
    async createCheckout({ orderId, returnUrl }) {
      const payload = checkoutPayload(orderId, returnUrl);
      return { redirectUrl: `${publicOrigin}${SANDBOX_CHECKOUT_PATH}?${payload}&sig=${await hmacHex(secret, payload)}`, providerRef: `sbx_${orderId}` };
    },
    async parseWebhook(req) {
      const body = await req.text();
      const sig = req.headers.get(SANDBOX_SIGNATURE_HEADER) ?? "";
      if (!safeEqual(sig, await hmacHex(secret, body))) throw new AppError("bad_request", "bad signature");
      return JSON.parse(body) as PaymentEvent;
    },
    async startPayoutOnboarding({ accountId, returnUrl }) {
      return { providerRef: `sbx_dest_${accountId}`, redirectUrl: returnUrl };
    },
    async payoutDestination() {
      return { ready: true, method: "bank_account", masked: "4242" };
    },
    async payout({ payoutId }) {
      return { providerRef: `sbx_po_${payoutId}`, status: "paid" };
    },
    async refund({ orderId, amountMinor, currency }) {
      return { kind: "order", eventId: `sbx_${orderId}_refunded`, orderId, status: "refunded", amountMinor, currency };
    },
  };
}

/** Sandbox only: check a checkout link and build the signed webhook the provider would have sent */
export async function sandboxSettle(secret: string, url: URL, event: (orderId: string) => PaymentEvent): Promise<{ webhook: Request; returnUrl: string } | null> {
  const orderId = url.searchParams.get("order") ?? "";
  const returnUrl = url.searchParams.get("return") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!safeEqual(sig, await hmacHex(secret, checkoutPayload(orderId, returnUrl)))) return null;
  const body = JSON.stringify(event(orderId));
  const webhook = new Request(url.origin, { method: "POST", body, headers: { [SANDBOX_SIGNATURE_HEADER]: await hmacHex(secret, body) } });
  return { webhook, returnUrl };
}
