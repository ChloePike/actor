/**
 * Payment provider adapters, selected by PAYMENT_PROVIDER: "stripe", or "sandbox" (settles instantly,
 * local development and end-to-end tests only). Anything else disables payments.
 */
import { AppError } from "./errors.ts";
import { safeEqual } from "./tokens.ts";
import type { InvoiceEvent, OrderPaymentEvent, PaymentEvent, PaymentProvider, SubscriptionChange, SubscriptionEvent, SubscriptionMeta } from "./ports.ts";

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
  refund: () => Promise.reject(new Error("payment provider not configured")),
  updateSubscription: () => Promise.reject(new Error("payment provider not configured")),
  billingPortal: () => Promise.reject(new AppError("internal", "payment provider not configured")),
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
// Stripe: Checkout Sessions for payments, subscriptions (memberships) and refunds (payouts are in stablecoins, see
// StablecoinPayouts). Webhook endpoint events: checkout.session.completed, checkout.session.async_payment_succeeded,
// checkout.session.async_payment_failed, checkout.session.expired, charge.refunded, charge.dispute.created,
// charge.dispute.closed, invoice.paid, invoice.payment_failed, customer.subscription.updated,
// customer.subscription.deleted.

const STRIPE_API = "https://api.stripe.com/v1";
/**
 * API version of our own calls, so response shapes stay put (PaymentIntent.invoice, Invoice.payment_intent).
 * Webhook payloads follow the endpoint's version instead; the mapping below reads both the older and the 2025+ shapes.
 */
export const STRIPE_VERSION = "2024-06-20";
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

interface StripeEvent { id: string; type: string; created?: number; data: { object: Record<string, unknown> } }
type Obj = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const toStripeMeta = (m: SubscriptionMeta) => ({ order_id: m.orderId, plan_id: m.planId });
const fromStripeMeta = (m: unknown): SubscriptionMeta => {
  const o = (m ?? {}) as Record<string, unknown>;
  return { orderId: str(o.order_id), planId: str(o.plan_id) };
};

const SUBSCRIPTION_STATUS: Record<string, SubscriptionEvent["status"]> = {
  active: "active",
  trialing: "active",
  past_due: "past_due",
  unpaid: "past_due",
  incomplete: "incomplete",
  canceled: "canceled",
  incomplete_expired: "canceled",
};

const BILLING_REASON: Record<string, InvoiceEvent["reason"]> = { subscription_create: "create", subscription_cycle: "cycle", subscription_update: "update" };

/** Billed period of an invoice: its charged lines (a proration also has a negative credit line) */
function invoicePeriod(o: Obj): { start: number; end: number } {
  const lines = (((o.lines as Obj | undefined)?.data ?? []) as Obj[]).filter((l) => l.period);
  const charged = lines.filter((l) => Number(l.amount) > 0);
  const use = charged.length ? charged : lines;
  if (!use.length) return { start: Number(o.period_start) * 1000, end: Number(o.period_end) * 1000 };
  const p = use.map((l) => l.period as { start: number; end: number });
  return { start: Math.min(...p.map((x) => x.start)) * 1000, end: Math.max(...p.map((x) => x.end)) * 1000 };
}

/** Lookups the caller made through the API: the order behind a charge or dispute, the card of a subscription */
export interface StripeLookup { orderId?: string; invoiceRef?: string; cardLast4?: string }

/**
 * Maps the events we subscribe to; everything else is acknowledged and ignored. A dispute does not carry the
 * PaymentIntent's metadata, and a subscription's charges carry none of ours, so their order (or invoice) is looked up
 * by the caller.
 */
export function stripeEventToPayment(evt: StripeEvent, lookup: StripeLookup = {}): PaymentEvent | null {
  const o = evt.data.object;
  const meta = (o.metadata ?? {}) as Record<string, string>;
  const at = (evt.created ?? 0) * 1000;
  const order = (status: OrderPaymentEvent["status"], amount: unknown, orderId: unknown): PaymentEvent | null => {
    const id = str(orderId) ?? "";
    if (!id && !lookup.invoiceRef) return null;
    const e: OrderPaymentEvent = { kind: "order", eventId: evt.id, orderId: id, status, amountMinor: Number(amount), currency: String(o.currency ?? "").toUpperCase() };
    if (!id) e.invoiceRef = lookup.invoiceRef;
    return e;
  };
  switch (evt.type) {
    case "checkout.session.completed":
      // A subscription checkout is fulfilled by its first invoice (invoice.paid)
      if (o.mode === "subscription") return null;
      // Delayed methods (bank debits) complete unpaid and settle later via async_payment_*
      return o.payment_status === "paid" ? order("paid", o.amount_total, o.client_reference_id) : null;
    case "checkout.session.async_payment_succeeded":
      return order("paid", o.amount_total, o.client_reference_id);
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      return order("failed", o.amount_total, o.client_reference_id);
    case "charge.refunded":
      // Partial refunds are left to the admin; only a full refund revokes the order.
      // The charge carries the PaymentIntent metadata copied at creation; a subscription charge is found by its invoice.
      return o.refunded === true ? order("refunded", o.amount, meta.order_id ?? lookup.orderId) : null;
    case "charge.dispute.created":
      return order("disputed", o.amount, lookup.orderId);
    case "charge.dispute.closed":
      // warning_closed: an inquiry closed without becoming a chargeback; the points were taken back when it opened
      if (o.status === "lost") return order("dispute_lost", o.amount, lookup.orderId);
      return o.status === "won" || o.status === "warning_closed" ? order("dispute_won", o.amount, lookup.orderId) : null;
    case "invoice.paid":
    case "invoice.payment_failed": {
      const parent = ((o.parent as Obj | undefined)?.subscription_details ?? {}) as Obj;
      const sub = o.subscription;
      const subscriptionRef = str(sub) ?? str((sub as Obj | undefined)?.id) ?? str(parent.subscription);
      if (!subscriptionRef || !str(o.id)) return null;
      const period = invoicePeriod(o);
      return {
        kind: "invoice",
        eventId: evt.id,
        status: evt.type === "invoice.paid" ? "paid" : "failed",
        subscriptionRef,
        customerRef: str(o.customer) ?? null,
        invoiceRef: String(o.id),
        reason: BILLING_REASON[String(o.billing_reason)] ?? "other",
        amountMinor: Number(evt.type === "invoice.paid" ? o.amount_paid : o.amount_due) || 0,
        currency: String(o.currency ?? "").toUpperCase(),
        periodStart: period.start,
        periodEnd: period.end,
        meta: fromStripeMeta((o.subscription_details as Obj | undefined)?.metadata ?? parent.metadata),
        ...(lookup.cardLast4 ? { cardLast4: lookup.cardLast4 } : {}),
        at,
      };
    }
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const status = evt.type === "customer.subscription.deleted" ? "canceled" : SUBSCRIPTION_STATUS[String(o.status)];
      if (!status || !str(o.id)) return null;
      const item = (((o.items as Obj | undefined)?.data ?? []) as Obj[])[0];
      const end = Number(o.current_period_end ?? item?.current_period_end ?? 0);
      return {
        kind: "subscription",
        eventId: evt.id,
        subscriptionRef: String(o.id),
        customerRef: str(o.customer) ?? null,
        status,
        cancelAtEnd: o.cancel_at_period_end === true || typeof o.cancel_at === "number",
        currentEnd: end * 1000,
        meta: fromStripeMeta(o.metadata),
        ...(lookup.cardLast4 ? { cardLast4: lookup.cardLast4 } : {}),
        at,
      };
    }
    default:
      return null;
  }
}

class StripeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface StripeSubscription {
  id: string;
  metadata?: Record<string, string>;
  schedule?: string | null;
  items: { data: Array<{ id: string; price: { id: string } }> };
  default_payment_method?: string | { card?: { last4?: string } } | null;
}
interface StripeSchedule { id: string; current_phase?: { start_date: number; end_date: number } | null; phases?: Array<{ start_date: number; end_date: number }> }

export function stripePaymentProvider(apiKey: string, webhookSecret: string, fetcher: typeof fetch = fetch): PaymentProvider {
  async function call<T>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<T> {
    const body = method === "POST" ? stripeForm(params).join("&") : undefined;
    const headers: Record<string, string> = { authorization: `Bearer ${apiKey}`, "stripe-version": STRIPE_VERSION };
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const res = await fetcher(`${STRIPE_API}${path}`, { method, headers, body });
    const json = (await res.json()) as T & { error?: { type?: string; code?: string; message?: string } };
    if (!res.ok) throw new StripeError(res.status, `stripe ${method} ${path} ${res.status}: ${json.error?.code ?? json.error?.type ?? ""} ${json.error?.message ?? ""}`);
    return json;
  }

  /** The card a subscription charges; a failed lookup only leaves the label out */
  async function cardOf(o: Obj, subscriptionRef: string | undefined): Promise<string | undefined> {
    try {
      const pm = o.default_payment_method;
      if (typeof pm === "string") return (await call<{ card?: { last4?: string } }>("GET", `/payment_methods/${encodeURIComponent(pm)}`)).card?.last4;
      if (!subscriptionRef) return undefined;
      const sub = await call<StripeSubscription>("GET", `/subscriptions/${encodeURIComponent(subscriptionRef)}?expand[]=default_payment_method`);
      return typeof sub.default_payment_method === "object" ? sub.default_payment_method?.card?.last4 : undefined;
    } catch {
      return undefined;
    }
  }

  /** A pending downgrade lives on a subscription schedule, which owns the subscription until released */
  async function releaseSchedule(sub: StripeSubscription): Promise<void> {
    if (sub.schedule) await call("POST", `/subscription_schedules/${encodeURIComponent(sub.schedule)}/release`);
  }

  async function priceData(change: Extract<SubscriptionChange, { op: "change" }>) {
    // Subscription items take price_data only with an existing product
    const product = await call<{ id: string }>("POST", "/products", { name: change.description });
    return { currency: change.currency.toLowerCase(), product: product.id, unit_amount: change.amountMinor, recurring: { interval: change.interval } };
  }

  return {
    id: "stripe",
    async createCheckout({ orderId, amountMinor, currency, description, returnUrl, subscription }) {
      const price = { currency: currency.toLowerCase(), unit_amount: amountMinor, product_data: { name: description } };
      const common = { client_reference_id: orderId, success_url: returnUrl, cancel_url: returnUrl, metadata: { order_id: orderId } };
      const params = subscription
        ? {
            ...common,
            mode: "subscription",
            line_items: { 0: { quantity: 1, price_data: { ...price, recurring: { interval: subscription.interval } } } },
            subscription_data: {
              metadata: toStripeMeta(subscription.meta),
              trial_end: subscription.trialEnd ? Math.floor(subscription.trialEnd / 1000) : undefined,
            },
          }
        : { ...common, mode: "payment", line_items: { 0: { quantity: 1, price_data: price } }, payment_intent_data: { metadata: { order_id: orderId } } };
      const s = await call<{ id: string; url: string }>("POST", "/checkout/sessions", params, `checkout:${orderId}`);
      return { redirectUrl: s.url, providerRef: s.id };
    },
    async parseWebhook(req) {
      const body = await req.text();
      const ok = await verifyStripeSignature(webhookSecret, req.headers.get("stripe-signature") ?? "", body, Math.floor(Date.now() / 1000));
      if (!ok) throw new AppError("bad_request", "bad signature");
      const evt = JSON.parse(body) as StripeEvent;
      const o = evt.data.object;
      const pi = str(o.payment_intent);
      const charge = evt.type.startsWith("charge.dispute.") || (evt.type === "charge.refunded" && o.refunded === true && !str((o.metadata as Obj | undefined)?.order_id));
      if (charge && pi) {
        const intent = await call<{ metadata?: Record<string, string>; invoice?: string | null }>("GET", `/payment_intents/${encodeURIComponent(pi)}`);
        return stripeEventToPayment(evt, { orderId: intent.metadata?.order_id, invoiceRef: str(intent.invoice) });
      }
      if (evt.type === "invoice.paid") {
        const parent = ((o.parent as Obj | undefined)?.subscription_details ?? {}) as Obj;
        return stripeEventToPayment(evt, { cardLast4: await cardOf({}, str(o.subscription) ?? str(parent.subscription)) });
      }
      if (evt.type === "customer.subscription.updated") return stripeEventToPayment(evt, { cardLast4: await cardOf(o, undefined) });
      return stripeEventToPayment(evt);
    },
    async refund({ orderId, providerRef }) {
      // A subscription order is refunded through its invoice's payment; any other through its Checkout Session.
      // The charge.refunded webhook revokes the order.
      let target: Record<string, string>;
      if (providerRef.startsWith("in_")) {
        const inv = await call<{ payment_intent?: string | null; charge?: string | null }>("GET", `/invoices/${encodeURIComponent(providerRef)}`);
        if (inv.payment_intent) target = { payment_intent: inv.payment_intent };
        else if (inv.charge) target = { charge: inv.charge };
        else throw new Error(`stripe invoice ${providerRef} has no payment`);
      } else {
        const s = await call<{ payment_intent: string | null }>("GET", `/checkout/sessions/${encodeURIComponent(providerRef)}`);
        if (!s.payment_intent) throw new Error(`stripe checkout ${providerRef} has no payment intent`);
        target = { payment_intent: s.payment_intent };
      }
      await call("POST", "/refunds", { ...target, metadata: { order_id: orderId } }, `refund:${orderId}`);
      return null;
    },
    async updateSubscription(ref, change) {
      const path = `/subscriptions/${encodeURIComponent(ref)}`;
      if (change.op === "cancel_now") {
        await call("DELETE", path);
        return [];
      }
      const sub = await call<StripeSubscription>("GET", path);
      if (change.op === "cancel_at_end" || change.op === "resume") {
        if (change.op === "cancel_at_end") await releaseSchedule(sub);
        await call("POST", path, { cancel_at_period_end: change.op === "cancel_at_end" });
        return [];
      }
      const item = sub.items.data[0];
      if (!item) throw new Error(`stripe subscription ${ref} has no item`);
      if (change.when === "now") {
        await releaseSchedule(sub);
        try {
          await call("POST", path, {
            items: { 0: { id: item.id, price_data: await priceData(change) } },
            proration_behavior: "always_invoice",
            // A declined card leaves the subscription as it was instead of upgrading unpaid
            payment_behavior: "error_if_incomplete",
            cancel_at_period_end: false,
            metadata: toStripeMeta(change.meta),
          });
        } catch (e) {
          if (e instanceof StripeError && e.status === 402) throw new AppError("card_declined");
          throw e;
        }
        return [];
      }
      // From the next renewal on: a schedule with the current phase as it is, then the new price
      const schedule = sub.schedule
        ? await call<StripeSchedule>("GET", `/subscription_schedules/${encodeURIComponent(sub.schedule)}`)
        : await call<StripeSchedule>("POST", "/subscription_schedules", { from_subscription: ref });
      const current = schedule.current_phase ?? schedule.phases?.[0];
      if (!current) throw new Error(`stripe schedule ${schedule.id} has no current phase`);
      await call("POST", `/subscription_schedules/${encodeURIComponent(schedule.id)}`, {
        end_behavior: "release",
        phases: {
          0: { items: { 0: { price: item.price.id, quantity: 1 } }, start_date: current.start_date, end_date: current.end_date, metadata: sub.metadata ?? {}, proration_behavior: "none" },
          1: { items: { 0: { price_data: await priceData(change), quantity: 1 } }, iterations: 1, metadata: toStripeMeta(change.meta), proration_behavior: "none" },
        },
      });
      return [];
    },
    async billingPortal({ customerRef, returnUrl }) {
      const s = await call<{ url: string }>("POST", "/billing_portal/sessions", { customer: customerRef, return_url: returnUrl });
      return s.url;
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
    async refund({ orderId, amountMinor, currency }) {
      return { kind: "order", eventId: `sbx_${orderId}_refunded`, orderId, status: "refunded", amountMinor, currency };
    },
    // Subscriptions settle at once: the events Stripe would send are returned to the caller.
    // A downgrade at renewal is only kept by the caller; the sandbox renewal bills the new plan.
    async updateSubscription(ref, change, state) {
      const sub = (status: SubscriptionEvent["status"], cancelAtEnd: boolean, currentEnd: number, meta: SubscriptionMeta = {}): SubscriptionEvent => ({
        kind: "subscription", eventId: `sbx_${crypto.randomUUID()}`, subscriptionRef: ref, customerRef: null, status, cancelAtEnd, currentEnd, meta, at: state.now,
      });
      if (change.op === "cancel_at_end") return [sub("active", true, state.currentEnd)];
      if (change.op === "resume") return [sub("active", false, state.currentEnd)];
      if (change.op === "cancel_now") return [sub("canceled", false, state.currentEnd)];
      if (change.when === "renewal") return [];
      const invoice: InvoiceEvent = {
        kind: "invoice", eventId: `sbx_${crypto.randomUUID()}`, status: "paid", subscriptionRef: ref, customerRef: null, invoiceRef: `sbxin_${crypto.randomUUID()}`,
        reason: "update", amountMinor: change.amountMinor, currency: change.currency, periodStart: state.now, periodEnd: state.changeEnd, meta: change.meta, at: state.now,
      };
      return [sub("active", false, state.changeEnd, change.meta), invoice];
    },
    async billingPortal({ returnUrl }) {
      return returnUrl;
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
