import { paymentProvider, type PaymentProvider } from "@app/core";

/** The provider implementations live in @app/core (shared with the jobs worker); this only maps bindings. */
export function apiPaymentProvider(env: Env): PaymentProvider {
  return paymentProvider({ provider: env.PAYMENT_PROVIDER, webhookSecret: env.PAYMENT_WEBHOOK_SECRET, apiKey: env.PAYMENT_API_KEY, publicOrigin: env.PUBLIC_ORIGIN });
}
