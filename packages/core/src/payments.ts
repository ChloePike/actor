/**
 * Payment provider selection. The real local provider is not chosen yet; add its adapter here
 * and select it with PAYMENT_PROVIDER. "sandbox" settles everything instantly and exists for
 * local development and end-to-end tests only.
 */
import { AppError } from "./errors.ts";
import { safeEqual } from "./tokens.ts";
import type { PaymentEvent, PaymentProvider } from "./ports.ts";

export interface PaymentConfig {
  /** PAYMENT_PROVIDER: "sandbox" or a real provider id; anything else disables payments */
  provider: string;
  /** PAYMENT_WEBHOOK_SECRET */
  webhookSecret: string;
  /** PAYMENT_API_KEY */
  apiKey: string;
  /** Used to build sandbox checkout links */
  publicOrigin: string;
}

export function paymentProvider(cfg: PaymentConfig): PaymentProvider {
  if (cfg.provider === "sandbox" && cfg.webhookSecret) return sandboxPaymentProvider(cfg.webhookSecret, cfg.publicOrigin);
  return unconfiguredPaymentProvider;
}

export const unconfiguredPaymentProvider: PaymentProvider = {
  id: "none",
  createCheckout: () => Promise.reject(new AppError("internal", "payment provider not configured")),
  parseWebhook: () => Promise.reject(new AppError("not_found", "payment provider not configured")),
  registerPayoutDestination: () => Promise.reject(new AppError("internal", "payment provider not configured")),
  payout: () => Promise.reject(new Error("payment provider not configured")),
};

const enc = new TextEncoder();

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  let s = "";
  for (const b of sig) s += b.toString(16).padStart(2, "0");
  return s;
}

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
    async registerPayoutDestination({ accountId, details }) {
      const last4 = (details.account ?? "").replace(/\s/g, "").slice(-4);
      return { providerRef: `sbx_dest_${accountId}`, masked: last4 };
    },
    async payout({ payoutId }) {
      return { providerRef: `sbx_po_${payoutId}`, status: "paid" };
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
